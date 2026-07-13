// Responsibility: stateful risk tracking across ticks -> resolved RiskState for the pure engine.
// Kill switch (.KILL file), depeg + venue-divergence confirm counters, staleness counter, day counts.
// Full limits/circuit breaker wiring completes in M5; the engine already consumes this shape.

import { existsSync } from "node:fs";
import { DateTime } from "luxon";
import type { RiskState, MarketSnapshot, PositionState } from "../types/index.js";
import type { Config } from "../config/schema.js";
import type { Ledger } from "../ledger/index.js";

export type { RiskState };

const ET = "America/New_York";

export class RiskTracker {
  private depegConfirmCount = 0;
  private divergenceConfirmCount = 0;
  private staleTickCount = 0;
  private circuitBreakerTripped = false;

  constructor(
    private readonly config: Config,
    private readonly ledger: Ledger,
  ) {}

  killSwitchActive(): boolean {
    return existsSync(this.config.risk.killSwitchFile);
  }

  /** Record that the circuit breaker tripped (3 consecutive failed LIVE txns; M4/M5 wiring). */
  tripCircuitBreaker(): void {
    this.circuitBreakerTripped = true;
  }

  private startOfEtDayMs(nowMs: number): number {
    return DateTime.fromMillis(nowMs, { zone: ET }).startOf("day").toMillis();
  }

  update(snapshot: MarketSnapshot, position: PositionState): RiskState {
    const { risk } = this.config;
    const nowMs = snapshot.timestampMs;

    if (snapshot.valid && snapshot.signals) {
      const sig = snapshot.signals;
      this.staleTickCount = 0;
      this.depegConfirmCount = sig.spreadBps > risk.depegExitBps ? this.depegConfirmCount + 1 : 0;
      if (sig.venueDivergenceBps !== undefined) {
        this.divergenceConfirmCount =
          sig.venueDivergenceBps > risk.maxVenueDivergenceBps ? this.divergenceConfirmCount + 1 : 0;
      } else {
        this.divergenceConfirmCount = 0; // can't measure divergence with one venue
      }
    } else {
      this.staleTickCount += 1;
      this.depegConfirmCount = 0;
      this.divergenceConfirmCount = 0;
    }

    const refPrice = snapshot.reference?.value ?? 0;
    const positionNotionalUsdc = position.baseAmount * refPrice + position.quoteAmount;

    const lastRebalance = this.ledger.lastRebalanceTs();
    const lastEnter = this.ledger.lastEnterTs();

    return {
      killSwitchActive: this.killSwitchActive(),
      depegConfirmCount: this.depegConfirmCount,
      divergenceConfirmCount: this.divergenceConfirmCount,
      staleTickCount: this.staleTickCount,
      rebalancesToday: this.ledger.rebalancesSince(this.startOfEtDayMs(nowMs)),
      dailyPnlUsdc: this.ledger.dailyRealizedPnl(this.startOfEtDayMs(nowMs)),
      circuitBreakerTripped: this.circuitBreakerTripped,
      positionNotionalUsdc,
      secsSinceLastRebalance:
        lastRebalance === undefined ? undefined : (nowMs - lastRebalance) / 1000,
      secsSinceLastEnter: lastEnter === undefined ? undefined : (nowMs - lastEnter) / 1000,
    };
  }
}
