import { describe, it, expect } from "vitest";
import { decide } from "../src/engine/index.js";
import {
  makeConfig,
  makeSnapshot,
  makePosition,
  makePositionOut,
  makeRisk,
  makeSignals,
  makeReference,
  makeCalendar,
  makeEconomics,
} from "./helpers.js";

const cfg = makeConfig();

describe("engine — emergency + validity priority", () => {
  it("kill switch => EMERGENCY_EXIT even on an invalid snapshot", () => {
    const r = decide(
      makeSnapshot({ valid: false, signals: undefined, invalidReason: "stale" }),
      makePosition(),
      makeRisk({ killSwitchActive: true }),
      cfg,
    );
    expect(r.decision).toBe("EMERGENCY_EXIT");
    expect(r.reason).toMatch(/kill switch/);
    expect(r.target?.sizeFraction).toBe(0);
  });

  it("invalid snapshot below escalation => HOLD", () => {
    const r = decide(
      makeSnapshot({ valid: false, signals: undefined, invalidReason: "stale" }),
      makePosition(),
      makeRisk({ staleTickCount: 5 }),
      cfg,
    );
    expect(r.decision).toBe("HOLD");
  });

  it("invalid snapshot past escalation => EXIT_TO_STABLE", () => {
    const r = decide(
      makeSnapshot({ valid: false, signals: undefined }),
      makePosition(),
      makeRisk({ staleTickCount: 15 }),
      cfg,
    );
    expect(r.decision).toBe("EXIT_TO_STABLE");
  });

  it("confirmed depeg => EMERGENCY_EXIT", () => {
    const r = decide(makeSnapshot(), makePosition(), makeRisk({ depegConfirmCount: 3 }), cfg);
    expect(r.decision).toBe("EMERGENCY_EXIT");
    expect(r.reason).toMatch(/depeg/);
  });

  it("oracle confidence too wide => EMERGENCY_EXIT", () => {
    const r = decide(
      makeSnapshot({ reference: makeReference({ confidenceBps: 60 }) }),
      makePosition(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("EMERGENCY_EXIT");
    expect(r.reason).toMatch(/confidence/);
  });

  it("confirmed venue divergence => EMERGENCY_EXIT", () => {
    const r = decide(makeSnapshot(), makePosition(), makeRisk({ divergenceConfirmCount: 5 }), cfg);
    expect(r.decision).toBe("EMERGENCY_EXIT");
    expect(r.reason).toMatch(/divergence/);
  });

  it("emergency beats exit-to-stable when both apply", () => {
    const r = decide(
      makeSnapshot({ calendar: makeCalendar({ withinCatalystWindow: true }) }),
      makePosition(),
      makeRisk({ depegConfirmCount: 3 }),
      cfg,
    );
    expect(r.decision).toBe("EMERGENCY_EXIT");
  });
});

describe("engine — exit-to-stable rules", () => {
  it("catalyst window => EXIT_TO_STABLE", () => {
    const r = decide(
      makeSnapshot({ calendar: makeCalendar({ withinCatalystWindow: true, nextEventIso: "2026-07-14" }) }),
      makePosition(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("EXIT_TO_STABLE");
    expect(r.reason).toMatch(/catalyst/);
  });

  it("offHoursPolicy=exit and market closed => EXIT_TO_STABLE", () => {
    const c = makeConfig();
    c.engine.offHoursPolicy = "exit";
    const r = decide(
      makeSnapshot({ calendar: makeCalendar({ marketOpen: false }), reference: makeReference({ offHours: true }) }),
      makePosition(),
      makeRisk(),
      c,
    );
    expect(r.decision).toBe("EXIT_TO_STABLE");
    expect(r.reason).toMatch(/off-hours exit/);
  });

  it("daily loss limit => EXIT_TO_STABLE", () => {
    const r = decide(makeSnapshot(), makePosition(), makeRisk({ dailyPnlUsdc: -300 }), cfg);
    expect(r.decision).toBe("EXIT_TO_STABLE");
    expect(r.reason).toMatch(/loss/);
  });

  it("max rebalances/day => EXIT_TO_STABLE", () => {
    const r = decide(makeSnapshot(), makePosition(), makeRisk({ rebalancesToday: 6 }), cfg);
    expect(r.decision).toBe("EXIT_TO_STABLE");
    expect(r.reason).toMatch(/rebalances/);
  });

  it("position notional over cap => EXIT_TO_STABLE", () => {
    // makeConfig sets maxPositionNotionalUsdc = 5000.
    const r = decide(makeSnapshot(), makePosition(), makeRisk({ positionNotionalUsdc: 6000 }), cfg);
    expect(r.decision).toBe("EXIT_TO_STABLE");
    expect(r.reason).toMatch(/notional/);
  });

  it("position notional under cap => not forced to exit", () => {
    const r = decide(makeSnapshot(), makePosition(), makeRisk({ positionNotionalUsdc: 1000 }), cfg);
    expect(r.decision).not.toBe("EXIT_TO_STABLE");
  });
});

describe("engine — off-hours policy branches", () => {
  it("reduce policy + market closed + full position => REDUCE_OFFHOURS (reduced + widened)", () => {
    const r = decide(
      makeSnapshot({
        calendar: makeCalendar({ marketOpen: false }),
        reference: makeReference({ offHours: true }),
        signals: makeSignals({ referenceBinId: 3450 }),
      }),
      makePosition({ offHoursMode: false }),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("REDUCE_OFFHOURS");
    expect(r.target?.sizeFraction).toBe(0.25);
    // widened: half-width = 20 * 2 = 40 bins
    expect((r.target!.range!.upperBinId - r.target!.range!.lowerBinId) / 2).toBe(40);
  });

  it("reduce policy dominates a drift-recenter when off-hours", () => {
    const r = decide(
      makeSnapshot({
        calendar: makeCalendar({ marketOpen: false }),
        reference: makeReference({ offHours: true }),
        signals: makeSignals({ driftFracOfHalfWidth: 0.9 }),
      }),
      makePosition({ offHoursMode: false }),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("REDUCE_OFFHOURS");
  });

  it("market reopens while in off-hours mode => RECENTER restore full", () => {
    const r = decide(
      makeSnapshot({ calendar: makeCalendar({ marketOpen: true }) }),
      makePosition({ offHoursMode: true }),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("RECENTER");
    expect(r.reason).toMatch(/restore full/);
    expect(r.target?.sizeFraction).toBe(1);
  });

  it("hold policy + market closed => does not reduce (falls through to HOLD)", () => {
    const c = makeConfig();
    c.engine.offHoursPolicy = "hold";
    const r = decide(
      makeSnapshot({
        calendar: makeCalendar({ marketOpen: false }),
        reference: makeReference({ offHours: true }),
      }),
      makePosition({ offHoursMode: false }),
      makeRisk(),
      c,
    );
    expect(r.decision).toBe("HOLD");
  });
});

describe("engine — enter", () => {
  it("out of pool, market open => ENTER full", () => {
    const r = decide(
      makeSnapshot(),
      makePositionOut(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("ENTER");
    expect(r.target?.sizeFraction).toBe(1);
    expect((r.target!.range!.upperBinId - r.target!.range!.lowerBinId) / 2).toBe(20);
  });

  it("out of pool, off-hours reduce => ENTER at reduced size + widened", () => {
    const r = decide(
      makeSnapshot({
        calendar: makeCalendar({ marketOpen: false }),
        reference: makeReference({ offHours: true }),
      }),
      makePositionOut(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("ENTER");
    expect(r.target?.sizeFraction).toBe(0.25);
  });

  it("enter blocked by cooldown => HOLD", () => {
    const r = decide(
      makeSnapshot(),
      makePositionOut(),
      makeRisk({ secsSinceLastEnter: 100 }),
      cfg,
    );
    expect(r.decision).toBe("HOLD");
  });

  it("enter blocked by wide spread (no confirmed depeg) => HOLD", () => {
    const r = decide(
      makeSnapshot({ signals: makeSignals({ spreadBps: 200 }) }),
      makePositionOut(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("HOLD");
  });

  it("exit policy closed while out of pool => EXIT_TO_STABLE (no re-enter)", () => {
    const c = makeConfig();
    c.engine.offHoursPolicy = "exit";
    const r = decide(
      makeSnapshot({
        calendar: makeCalendar({ marketOpen: false }),
        reference: makeReference({ offHours: true }),
      }),
      makePositionOut(),
      makeRisk(),
      c,
    );
    expect(r.decision).toBe("EXIT_TO_STABLE");
  });
});

describe("engine — recenter / shift family", () => {
  const feesPass = makeEconomics({ trailingFeePerSecUsdc: 0.01, estRebalanceCostUsdc: 1 });

  it("drift past threshold with fees > cost => RECENTER symmetric", () => {
    const r = decide(
      makeSnapshot({ signals: makeSignals({ driftFracOfHalfWidth: 0.7 }), economics: feesPass }),
      makePosition(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("RECENTER");
  });

  it("cost-benefit negative => HOLD with reason", () => {
    const r = decide(
      makeSnapshot({
        signals: makeSignals({ driftFracOfHalfWidth: 0.7 }),
        economics: makeEconomics({ trailingFeePerSecUsdc: 0, estRebalanceCostUsdc: 1 }),
      }),
      makePosition(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("HOLD");
    expect(r.reason).toMatch(/cost-benefit/);
  });

  it("cooldown not elapsed => HOLD", () => {
    const r = decide(
      makeSnapshot({ signals: makeSignals({ driftFracOfHalfWidth: 0.7 }), economics: feesPass }),
      makePosition(),
      makeRisk({ secsSinceLastRebalance: 100 }),
      cfg,
    );
    expect(r.decision).toBe("HOLD");
    expect(r.reason).toMatch(/cooldown/);
  });

  it("strong up-trend => SHIFT_ASYMMETRIC biased up", () => {
    const r = decide(
      makeSnapshot({ signals: makeSignals({ trendBps: 50 }), economics: feesPass }),
      makePosition(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("SHIFT_ASYMMETRIC");
    expect(r.target?.biasBins).toBe(6);
  });

  it("strong down-trend => SHIFT_ASYMMETRIC biased down", () => {
    const r = decide(
      makeSnapshot({ signals: makeSignals({ trendBps: -50 }), economics: feesPass }),
      makePosition(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("SHIFT_ASYMMETRIC");
    expect(r.target?.biasBins).toBe(-6);
  });

  it("drift + strong trend => SHIFT wins within the family", () => {
    const r = decide(
      makeSnapshot({
        signals: makeSignals({ driftFracOfHalfWidth: 0.7, trendBps: 50 }),
        economics: feesPass,
      }),
      makePosition(),
      makeRisk(),
      cfg,
    );
    expect(r.decision).toBe("SHIFT_ASYMMETRIC");
  });

  it("no drift, no trend => HOLD", () => {
    const r = decide(makeSnapshot(), makePosition(), makeRisk(), cfg);
    expect(r.decision).toBe("HOLD");
    expect(r.trace.length).toBeGreaterThan(0);
  });
});
