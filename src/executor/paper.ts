// Responsibility: PAPER executor — a virtual DLMM LP position with honest fee/IL accounting.
// Two phases per tick: mark() updates the position passively (composition + fee accrual) and
// execute() applies the engine's decision (enter/rebalance/exit), writing fills/epochs/PnL to SQLite.
// Single price model: the composite reference is used for composition, valuation, and fills; the pool
// supplies only the bin geometry (binId -> price). See docs/superpowers/specs M3 §3–5.

import type { Ledger } from "../ledger/index.js";
import type {
  DecisionResult,
  ExecutionResult,
  MarketSnapshot,
  PoolState,
  PositionState,
  PositionRange,
  ReferencePrice,
  Decision,
} from "../types/index.js";
import type { Executor } from "./index.js";
import { liquidityForDeposit, amountsAt, positionValueUsdc } from "../paper/liquidity.js";

const SECONDS_PER_YEAR = 365 * 24 * 3600;
const STATE_KEY = "paper_state";
const REBALANCE: Decision[] = ["RECENTER", "SHIFT_ASYMMETRIC", "REDUCE_OFFHOURS"];
const EXIT: Decision[] = ["EXIT_TO_STABLE", "EMERGENCY_EXIT"];

export interface PaperConfig {
  slippageBps: number;
  initialUsdc: number;
  assumedFeeAprBps: number;
}

interface VirtualState {
  epochId: number;
  L: number;
  lowerBinId: number;
  upperBinId: number;
  entryBase: number;
  entryQuote: number;
  feesClaimed: number; // cumulative, this epoch
  swapCosts: number; // cumulative, this epoch
  unclaimedFeeUsdc: number; // accrued, not yet claimed
  lastMarkMs: number;
}

/** price(binId) in the pool's geometry, anchored at the active bin. */
function binPrice(pool: PoolState, binId: number): number {
  return pool.activeBinPrice * (1 + pool.binStep / 10_000) ** (binId - pool.activeBinId);
}

export class PaperExecutor implements Executor {
  readonly mode = "PAPER" as const;
  private state: VirtualState | undefined;

  constructor(
    private readonly ledger: Ledger,
    private readonly cfg: PaperConfig,
  ) {
    if (this.ledger.virtualUsdc() === undefined) this.ledger.setVirtualUsdc(cfg.initialUsdc);
    this.state = this.loadState();
  }

  private loadState(): VirtualState | undefined {
    const raw = this.ledger.getMeta(STATE_KEY);
    if (!raw) return undefined;
    return JSON.parse(raw) as VirtualState;
  }

  private saveState(): void {
    if (this.state) this.ledger.setMeta(STATE_KEY, JSON.stringify(this.state));
    else this.ledger.deleteMeta(STATE_KEY);
  }

  private rangePrices(pool: PoolState, s: VirtualState): { pa: number; pb: number } {
    return { pa: binPrice(pool, s.lowerBinId), pb: binPrice(pool, s.upperBinId) };
  }

  private flat(): PositionState {
    return {
      inPool: false,
      baseAmount: 0,
      quoteAmount: 0,
      unclaimedFeesBaseAmount: 0,
      unclaimedFeesQuoteAmount: 0,
      epochId: undefined,
      offHoursMode: false,
    };
  }

  /** Passive update: recompute composition at the current price and accrue fees for the interval. */
  mark(pool: PoolState, reference: ReferencePrice, nowMs: number): PositionState {
    const s = this.state;
    if (!s) return this.flat();

    const { pa, pb } = this.rangePrices(pool, s);
    const p = reference.value;
    const { base, quote } = amountsAt(s.L, p, pa, pb);
    const value = base * p + quote;

    const dtSec = Math.max(0, (nowMs - s.lastMarkMs) / 1000);
    const inRange = p >= pa && p <= pb;
    if (inRange && dtSec > 0) {
      s.unclaimedFeeUsdc += value * (this.cfg.assumedFeeAprBps / 10_000) * (dtSec / SECONDS_PER_YEAR);
    }
    s.lastMarkMs = nowMs;
    this.saveState();

    const range: PositionRange = {
      lowerBinId: s.lowerBinId,
      upperBinId: s.upperBinId,
      centerBinId: Math.round((s.lowerBinId + s.upperBinId) / 2),
    };
    return {
      inPool: true,
      range,
      baseAmount: base,
      quoteAmount: quote,
      unclaimedFeesBaseAmount: 0,
      unclaimedFeesQuoteAmount: s.unclaimedFeeUsdc,
      epochId: s.epochId,
      offHoursMode: false,
    };
  }

  async execute(
    decision: DecisionResult,
    snapshot: MarketSnapshot,
    _position: PositionState,
  ): Promise<ExecutionResult> {
    const d = decision.decision;
    const pool = snapshot.pool;
    const reference = snapshot.reference;
    if (!pool || !reference) {
      return { mode: this.mode, decision: d, applied: false, note: "no pool/reference; held" };
    }
    const p = reference.value;
    const ts = snapshot.timestampMs;

    if (d === "ENTER") return this.doEnter(decision, pool, p, ts);
    if (this.state && REBALANCE.includes(d)) return this.doRebalance(decision, pool, p, ts);
    if (this.state && EXIT.includes(d)) return this.doExit(d, pool, p, ts);
    return { mode: this.mode, decision: d, applied: false, note: `no paper action for ${d}` };
  }

  private doEnter(decision: DecisionResult, pool: PoolState, p: number, ts: number): ExecutionResult {
    const target = decision.target;
    if (!target?.range) {
      return { mode: this.mode, decision: "ENTER", applied: false, note: "ENTER without target range" };
    }
    const sizeFraction = target.sizeFraction ?? 1;
    const available = this.ledger.virtualUsdc() ?? 0;
    const capital = Math.min(available, this.cfg.initialUsdc * sizeFraction);
    const pa = binPrice(pool, target.range.lowerBinId);
    const pb = binPrice(pool, target.range.upperBinId);
    const L = liquidityForDeposit(capital, p, pa, pb);
    const { base, quote } = amountsAt(L, p, pa, pb);

    const epochId = this.ledger.openEpoch({ ts, entryPrice: p, entryBase: base, entryQuote: quote });
    this.ledger.setVirtualUsdc(available - capital);
    this.ledger.recordFill({
      ts, epoch: epochId, mode: this.mode, side: "BUY", qty: base, price: p, slippageBps: this.cfg.slippageBps, feeUsdc: 0,
    });

    this.state = {
      epochId, L,
      lowerBinId: target.range.lowerBinId, upperBinId: target.range.upperBinId,
      entryBase: base, entryQuote: quote,
      feesClaimed: 0, swapCosts: 0, unclaimedFeeUsdc: 0, lastMarkMs: ts,
    };
    this.saveState();
    return {
      mode: this.mode, decision: "ENTER", applied: true,
      note: `entered epoch ${epochId}: deployed ${capital.toFixed(2)} USDC (base=${base.toFixed(4)})`,
    };
  }

  /** Claim accrued fees, tear the LP down to USDC. Returns proceeds; mutates virtualUsdc + state accumulators. */
  private teardown(s: VirtualState, pool: PoolState, p: number, ts: number, epochId: number): number {
    // Claim fees.
    s.feesClaimed += s.unclaimedFeeUsdc;
    const usdcAfterFees = (this.ledger.virtualUsdc() ?? 0) + s.unclaimedFeeUsdc;
    s.unclaimedFeeUsdc = 0;

    const { pa, pb } = this.rangePrices(pool, s);
    const { base, quote } = amountsAt(s.L, p, pa, pb);
    const slip = this.cfg.slippageBps / 10_000;
    const swapCost = base * p * slip;
    s.swapCosts += swapCost;
    const proceeds = quote + base * p - swapCost; // sell base at p*(1-slip)
    this.ledger.setVirtualUsdc(usdcAfterFees + proceeds);
    if (base > 0) {
      this.ledger.recordFill({
        ts, epoch: epochId, mode: this.mode, side: "SELL", qty: base, price: p, slippageBps: this.cfg.slippageBps, feeUsdc: 0,
      });
    }
    return positionValueUsdc(s.L, p, pa, pb); // gross LP value before swap cost, for IL
  }

  private doRebalance(decision: DecisionResult, pool: PoolState, p: number, ts: number): ExecutionResult {
    const s = this.state!;
    const target = decision.target;
    if (!target?.range) {
      return { mode: this.mode, decision: decision.decision, applied: false, note: "rebalance without target range" };
    }
    const fromRange = `${s.lowerBinId}..${s.upperBinId}`;
    const lpValue = this.teardown(s, pool, p, ts, s.epochId);

    // Redeploy capital*sizeFraction into the new range; keep the remainder idle.
    const sizeFraction = target.sizeFraction ?? 1;
    const capital = (this.ledger.virtualUsdc() ?? 0) * sizeFraction;
    const pa = binPrice(pool, target.range.lowerBinId);
    const pb = binPrice(pool, target.range.upperBinId);
    const L = liquidityForDeposit(capital, p, pa, pb);
    const { base } = amountsAt(L, p, pa, pb);
    const buyCost = base * p * (this.cfg.slippageBps / 10_000);
    s.swapCosts += buyCost;
    this.ledger.setVirtualUsdc((this.ledger.virtualUsdc() ?? 0) - capital);
    if (base > 0) {
      this.ledger.recordFill({
        ts, epoch: s.epochId, mode: this.mode, side: "BUY", qty: base, price: p, slippageBps: this.cfg.slippageBps, feeUsdc: 0,
      });
    }

    s.L = L;
    s.lowerBinId = target.range.lowerBinId;
    s.upperBinId = target.range.upperBinId;

    const ilRealized = lpValue - (s.entryBase * p + s.entryQuote);
    const net = s.feesClaimed + ilRealized - s.swapCosts;
    this.ledger.recordRebalance({
      ts, epoch: s.epochId, fromRange, toRange: `${s.lowerBinId}..${s.upperBinId}`,
      costEst: buyCost, costActual: buyCost,
    });
    this.ledger.recordPnlSnapshot({
      ts, epoch: s.epochId, feesClaimed: s.feesClaimed, ilRealized, swapCosts: s.swapCosts, priorityFees: 0, net,
    });
    this.saveState();
    return {
      mode: this.mode, decision: decision.decision, applied: true,
      note: `rebalanced epoch ${s.epochId} ${fromRange} -> ${s.lowerBinId}..${s.upperBinId}`,
    };
  }

  private doExit(d: Decision, pool: PoolState, p: number, ts: number): ExecutionResult {
    const s = this.state!;
    const { pa, pb } = this.rangePrices(pool, s);
    const lpValue = positionValueUsdc(s.L, p, pa, pb);
    this.teardown(s, pool, p, ts, s.epochId);

    const ilRealized = lpValue - (s.entryBase * p + s.entryQuote);
    const net = s.feesClaimed + ilRealized - s.swapCosts;
    this.ledger.recordPnlSnapshot({
      ts, epoch: s.epochId, feesClaimed: s.feesClaimed, ilRealized, swapCosts: s.swapCosts, priorityFees: 0, net,
    });
    this.ledger.closeEpoch(s.epochId, { ts, reason: d });
    const epochId = s.epochId;
    this.state = undefined;
    this.saveState();
    return { mode: this.mode, decision: d, applied: true, note: `exited epoch ${epochId} to stable` };
  }
}
