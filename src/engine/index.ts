// Responsibility: THE PURE DECISION ENGINE. (MarketSnapshot, PositionState, RiskState, Config) -> DecisionResult.
// No I/O, no clock, no randomness. Imports only types + the Config type. Priority-ordered rules; one
// decision per tick; every rule evaluated is recorded in the trace for later threshold tuning.

import type {
  MarketSnapshot,
  PositionState,
  RiskState,
  DecisionResult,
  RuleTraceEntry,
  PositionRange,
  Decision,
} from "../types/index.js";
import type { Config } from "../config/schema.js";

function range(centerBinId: number, halfWidth: number): PositionRange {
  const c = Math.round(centerBinId);
  const hw = Math.round(halfWidth);
  return { lowerBinId: c - hw, upperBinId: c + hw, centerBinId: c };
}

/** Accumulates the ordered rule trace and produces the final result at the first firing rule. */
class Evaluator {
  private readonly trace: RuleTraceEntry[] = [];

  record(rule: string, fired: boolean, detail: string): boolean {
    this.trace.push({ rule, fired, detail });
    return fired;
  }

  result(decision: Decision, reason: string, target?: DecisionResult["target"]): DecisionResult {
    return target === undefined
      ? { decision, reason, trace: this.trace }
      : { decision, reason, trace: this.trace, target };
  }
}

/**
 * Note on RECENTER vs SHIFT_ASYMMETRIC: they are one family. When a recenter is warranted (drift past
 * threshold) OR a sustained trend is present, we rebalance — biased toward the trend (SHIFT_ASYMMETRIC)
 * if the trend is strong, otherwise symmetric (RECENTER). Both share the cooldown + cost-benefit gate.
 */
export function decide(
  snapshot: MarketSnapshot,
  position: PositionState,
  risk: RiskState,
  config: Config,
): DecisionResult {
  const e = new Evaluator();
  const { engine, risk: riskCfg, oracle } = config;
  const cal = snapshot.calendar;
  const sig = snapshot.signals;
  const ref = snapshot.reference;

  // 0. Kill switch — highest priority, independent of data validity.
  if (e.record("EMERGENCY_EXIT.killSwitch", risk.killSwitchActive, `active=${risk.killSwitchActive}`)) {
    return e.result("EMERGENCY_EXIT", "kill switch engaged", { sizeFraction: 0 });
  }

  // 1. Invalid snapshot (stale/missing reference): escalate to exit after repeated staleness, else HOLD.
  if (!snapshot.valid) {
    const escalate = risk.staleTickCount >= oracle.staleTicksToExit;
    e.record(
      "EXIT_TO_STABLE.staleEscalation",
      escalate,
      `staleTicks=${risk.staleTickCount} >= ${oracle.staleTicksToExit}`,
    );
    if (escalate) {
      return e.result("EXIT_TO_STABLE", "reference stale beyond escalation limit", { sizeFraction: 0 });
    }
    return e.result("HOLD", `invalid snapshot: ${snapshot.invalidReason ?? "reference unavailable"}`);
  }

  // From here the snapshot is valid, so signals + reference are present.
  const signals = sig!;
  const reference = ref!;

  // 2. EMERGENCY_EXIT — depeg, oracle confidence, venue divergence (all confirm-tick gated in risk).
  if (
    e.record(
      "EMERGENCY_EXIT.depeg",
      risk.depegConfirmCount >= riskCfg.depegConfirmTicks,
      `spread=${signals.spreadBps.toFixed(1)}bps depegConfirm=${risk.depegConfirmCount}/${riskCfg.depegConfirmTicks} (limit ${riskCfg.depegExitBps}bps)`,
    )
  ) {
    return e.result("EMERGENCY_EXIT", "reference-pool depeg confirmed", { sizeFraction: 0 });
  }
  const confBps = reference.confidenceBps;
  if (
    e.record(
      "EMERGENCY_EXIT.oracleConfidence",
      confBps !== undefined && confBps > oracle.pyth.maxConfidenceBps,
      `confidence=${confBps?.toFixed(1) ?? "n/a"}bps (limit ${oracle.pyth.maxConfidenceBps}bps)`,
    )
  ) {
    return e.result("EMERGENCY_EXIT", "oracle confidence too wide", { sizeFraction: 0 });
  }
  if (
    e.record(
      "EMERGENCY_EXIT.venueDivergence",
      risk.divergenceConfirmCount >= riskCfg.venueDivergenceConfirmTicks,
      `divergence=${signals.venueDivergenceBps?.toFixed(1) ?? "n/a"}bps confirm=${risk.divergenceConfirmCount}/${riskCfg.venueDivergenceConfirmTicks} (limit ${riskCfg.maxVenueDivergenceBps}bps)`,
    )
  ) {
    return e.result("EMERGENCY_EXIT", "venue divergence confirmed", { sizeFraction: 0 });
  }

  // 3. EXIT_TO_STABLE — catalyst window, exit-policy off-hours, daily loss, rebalance-count breach.
  if (e.record("EXIT_TO_STABLE.catalyst", cal.withinCatalystWindow, `nextEvent=${cal.nextEventIso ?? "none"}`)) {
    return e.result("EXIT_TO_STABLE", "within catalyst window", { sizeFraction: 0 });
  }
  if (
    e.record(
      "EXIT_TO_STABLE.offHoursExitPolicy",
      engine.offHoursPolicy === "exit" && !cal.marketOpen,
      `policy=${engine.offHoursPolicy} marketOpen=${cal.marketOpen}`,
    )
  ) {
    return e.result("EXIT_TO_STABLE", "off-hours exit policy, market closed", { sizeFraction: 0 });
  }
  if (
    e.record(
      "EXIT_TO_STABLE.dailyLoss",
      risk.dailyPnlUsdc <= -riskCfg.dailyLossLimitUsdc,
      `dailyPnl=${risk.dailyPnlUsdc.toFixed(2)} limit=-${riskCfg.dailyLossLimitUsdc}`,
    )
  ) {
    return e.result("EXIT_TO_STABLE", "daily loss limit breached", { sizeFraction: 0 });
  }
  if (
    e.record(
      "EXIT_TO_STABLE.rebalanceLimit",
      risk.rebalancesToday >= riskCfg.maxRebalancesPerDay,
      `rebalancesToday=${risk.rebalancesToday} >= ${riskCfg.maxRebalancesPerDay}`,
    )
  ) {
    return e.result("EXIT_TO_STABLE", "max rebalances/day exceeded", { sizeFraction: 0 });
  }
  if (
    e.record(
      "EXIT_TO_STABLE.notionalCap",
      risk.positionNotionalUsdc > riskCfg.maxPositionNotionalUsdc,
      `notional=${risk.positionNotionalUsdc.toFixed(2)} > ${riskCfg.maxPositionNotionalUsdc}`,
    )
  ) {
    return e.result("EXIT_TO_STABLE", "position notional over cap", { sizeFraction: 0 });
  }

  const normalHw = engine.rangeHalfWidthBins;
  const offHw = Math.round(engine.rangeHalfWidthBins * engine.offHoursRangeMultiplier);

  // 4. Reverse the off-hours reduction when the market reopens (state correction; not cost-gated).
  if (
    e.record(
      "RECENTER.reverseOffHours",
      position.inPool && position.offHoursMode && cal.marketOpen,
      `inPool=${position.inPool} offHoursMode=${position.offHoursMode} marketOpen=${cal.marketOpen}`,
    )
  ) {
    return e.result("RECENTER", "restore full size on market open", {
      range: range(signals.referenceBinId, normalHw),
      sizeFraction: 1,
    });
  }

  // 5. REDUCE_OFFHOURS — shrink + widen when the market closes under the reduce policy.
  if (
    e.record(
      "REDUCE_OFFHOURS",
      engine.offHoursPolicy === "reduce" && !cal.marketOpen && position.inPool && !position.offHoursMode,
      `policy=${engine.offHoursPolicy} marketOpen=${cal.marketOpen} inPool=${position.inPool} offHoursMode=${position.offHoursMode}`,
    )
  ) {
    return e.result("REDUCE_OFFHOURS", "reduce + widen for off-hours gap risk", {
      range: range(signals.referenceBinId, offHw),
      sizeFraction: engine.offHoursSizeFraction,
    });
  }

  // 6. ENTER — out of pool, tradeable regime, no catalyst, spread sane, cooldown elapsed.
  if (!position.inPool) {
    const offHoursReduce = !cal.marketOpen && engine.offHoursPolicy === "reduce";
    const regimeOk = cal.marketOpen || offHoursReduce;
    const spreadOk = signals.spreadBps < riskCfg.depegExitBps;
    const cooldownOk =
      risk.secsSinceLastEnter === undefined || risk.secsSinceLastEnter >= engine.enterCooldownSec;
    const canEnter = regimeOk && spreadOk && cooldownOk;
    if (
      e.record(
        "ENTER",
        canEnter,
        `regimeOk=${regimeOk} spread=${signals.spreadBps.toFixed(1)}bps(<${riskCfg.depegExitBps}) cooldownOk=${cooldownOk}`,
      )
    ) {
      return e.result("ENTER", offHoursReduce ? "enter (off-hours reduced size)" : "enter", {
        range: range(signals.referenceBinId, offHoursReduce ? offHw : normalHw),
        sizeFraction: offHoursReduce ? engine.offHoursSizeFraction : 1,
      });
    }
    return e.result("HOLD", "out of pool; enter conditions not met");
  }

  // 7. RECENTER / SHIFT_ASYMMETRIC — drift- or trend-driven, cooldown + cost-benefit gated.
  const driftTrig = signals.driftFracOfHalfWidth > engine.recenterThresholdFrac;
  const trendSign =
    signals.trendBps > engine.trendThresholdBps ? 1 : signals.trendBps < -engine.trendThresholdBps ? -1 : 0;
  e.record(
    "REBALANCE.trigger",
    driftTrig || trendSign !== 0,
    `driftFrac=${signals.driftFracOfHalfWidth.toFixed(3)}(>${engine.recenterThresholdFrac}) trend=${signals.trendBps.toFixed(1)}bps(±${engine.trendThresholdBps})`,
  );
  if (driftTrig || trendSign !== 0) {
    const cooldownOk =
      risk.secsSinceLastRebalance === undefined ||
      risk.secsSinceLastRebalance >= engine.rebalanceCooldownSec;
    if (
      !e.record(
        "REBALANCE.cooldown",
        cooldownOk,
        `secsSinceLastRebalance=${risk.secsSinceLastRebalance ?? "never"} need ${engine.rebalanceCooldownSec}`,
      )
    ) {
      return e.result("HOLD", "rebalance warranted but cooldown not elapsed");
    }
    const expectedFees = snapshot.economics.trailingFeePerSecUsdc * engine.expectedFeePeriodSec;
    const cost = snapshot.economics.estRebalanceCostUsdc;
    const gate = expectedFees - cost;
    if (
      !e.record(
        "REBALANCE.costBenefit",
        gate > 0,
        `expectedFees=${expectedFees.toFixed(4)} - cost=${cost.toFixed(4)} = ${gate.toFixed(4)}`,
      )
    ) {
      return e.result(
        "HOLD",
        `rebalance warranted but cost-benefit negative (expectedFees ${expectedFees.toFixed(4)} < cost ${cost.toFixed(4)})`,
      );
    }
    if (trendSign !== 0) {
      const center = signals.referenceBinId + trendSign * engine.asymmetryBins;
      return e.result(
        "SHIFT_ASYMMETRIC",
        `rebalance biased ${trendSign > 0 ? "up" : "down"} into trend`,
        {
          range: range(center, normalHw),
          sizeFraction: 1,
          biasBins: trendSign * engine.asymmetryBins,
        },
      );
    }
    return e.result("RECENTER", "drift past threshold; recenter symmetric", {
      range: range(signals.referenceBinId, normalHw),
      sizeFraction: 1,
    });
  }

  // 8. Default.
  return e.result("HOLD", "no rule fired");
}
