// Responsibility: LIVE executor — orchestrates remove/claim/swap/add/close via an injected DlmmClient
// and TxExecutor, with a hard slippage cap, per-action tx receipts, and a self-tripping circuit
// breaker. Holds the wallet secret and never emits it. NEVER invoked in this build (gated to OBSERVE).
// All logic here is exercised by test/live-executor.test.ts against fakes — no chain, no real key.

import type {
  DecisionResult,
  ExecutionResult,
  MarketSnapshot,
  PositionState,
  PoolState,
  ReferencePrice,
} from "../types/index.js";
import type { Executor } from "./index.js";
import type { DlmmClient, TxBundle } from "./dlmm-client.js";
import type { TxExecutor } from "./tx-executor.js";

export type AlertSink = (level: "info" | "warn" | "critical", message: string) => void;

export interface LiveDeps {
  client: DlmmClient;
  tx: TxExecutor;
  keypairSecret: Uint8Array; // held here only; never logged/persisted/returned
  risk: { tripCircuitBreaker(): void };
  alert: AlertSink;
  maxSlippageBps: number;
  circuitBreakerFailures: number;
}

/** Thrown to abort an action on the slippage cap. NOT a transaction failure (does not trip breaker). */
class SlippageAbort extends Error {}

type Step =
  | { kind: "bundle"; label: string; make: () => Promise<TxBundle> }
  | { kind: "swap"; inMint: string; amountIn: number };

/** Swap intent to rebalance a position toward 50/50 value at `price`, or null if already balanced. */
export function computeRebalanceSwap(
  position: PositionState,
  price: number,
  pool: PoolState,
): { inMint: string; amountIn: number } | null {
  const baseVal = position.baseAmount * price;
  const quoteVal = position.quoteAmount;
  const diff = baseVal - quoteVal;
  if (Math.abs(diff) < 1e-9) return null;
  if (diff > 0) return { inMint: pool.baseMint, amountIn: diff / (2 * price) };
  return { inMint: pool.quoteMint, amountIn: -diff / 2 };
}

export class LiveExecutor implements Executor {
  readonly mode = "LIVE" as const;
  private consecutiveFailures = 0;
  private tripped = false;

  constructor(private readonly deps: LiveDeps) {}

  async execute(
    decision: DecisionResult,
    snapshot: MarketSnapshot,
    position: PositionState,
  ): Promise<ExecutionResult> {
    const d = decision.decision;
    if (this.tripped) {
      return { mode: this.mode, decision: d, applied: false, note: "circuit breaker tripped — inert" };
    }
    const pool = snapshot.pool;
    const reference = snapshot.reference;
    if (d === "HOLD" || !pool || !reference) {
      return { mode: this.mode, decision: d, applied: false, note: "no live action" };
    }

    const steps = this.plan(decision, position, pool, reference.value);
    if (steps.length === 0) {
      return { mode: this.mode, decision: d, applied: false, note: `no live plan for ${d}` };
    }

    const signatures: string[] = [];
    try {
      for (const step of steps) {
        if (step.kind === "bundle") {
          signatures.push(await this.deps.tx.send(await step.make(), step.label));
        } else {
          const sig = await this.guardedSwap(step.inMint, step.amountIn, reference);
          if (sig) signatures.push(sig);
        }
      }
      this.consecutiveFailures = 0;
      return { mode: this.mode, decision: d, applied: true, note: `executed ${d}`, txSignatures: signatures };
    } catch (err) {
      if (err instanceof SlippageAbort) {
        return { mode: this.mode, decision: d, applied: false, note: `aborted: ${err.message}`, txSignatures: signatures };
      }
      return this.recordFailure(d, (err as Error).message, signatures);
    }
  }

  private plan(
    decision: DecisionResult,
    position: PositionState,
    pool: PoolState,
    price: number,
  ): Step[] {
    const d = decision.decision;
    const range = decision.target?.range;
    const sizeFraction = decision.target?.sizeFraction ?? 1;
    const c = this.deps.client;

    if (d === "ENTER" && range) {
      return [
        { kind: "bundle", label: "createPosition", make: () => c.createPosition(range) },
        { kind: "bundle", label: "addLiquidity", make: () => c.addLiquidity(range, sizeFraction) },
      ];
    }
    if ((d === "RECENTER" || d === "SHIFT_ASYMMETRIC") && range) {
      const steps: Step[] = [
        { kind: "bundle", label: "removeLiquidity", make: () => c.removeLiquidity(1) },
        { kind: "bundle", label: "claimFees", make: () => c.claimFees() },
      ];
      const swap = computeRebalanceSwap(position, price, pool);
      if (swap) steps.push({ kind: "swap", inMint: swap.inMint, amountIn: swap.amountIn });
      steps.push({ kind: "bundle", label: "addLiquidity", make: () => c.addLiquidity(range, sizeFraction) });
      return steps;
    }
    if (d === "REDUCE_OFFHOURS") {
      const steps: Step[] = [
        { kind: "bundle", label: "removeLiquidity", make: () => c.removeLiquidity(1 - sizeFraction) },
      ];
      const swap = computeRebalanceSwap(position, price, pool);
      if (swap) steps.push({ kind: "swap", inMint: swap.inMint, amountIn: swap.amountIn });
      return steps;
    }
    if (d === "EXIT_TO_STABLE" || d === "EMERGENCY_EXIT") {
      const steps: Step[] = [
        { kind: "bundle", label: "removeLiquidity", make: () => c.removeLiquidity(1) },
        { kind: "bundle", label: "claimFees", make: () => c.claimFees() },
      ];
      if (position.baseAmount > 0) {
        steps.push({ kind: "swap", inMint: pool.baseMint, amountIn: position.baseAmount });
      }
      steps.push({ kind: "bundle", label: "closePosition", make: () => c.closePosition() });
      return steps;
    }
    return [];
  }

  /** Quote, enforce the slippage cap, then send. Aborts (throws SlippageAbort) if over the cap. */
  private async guardedSwap(inMint: string, amountIn: number, reference: ReferencePrice): Promise<string | undefined> {
    const quote = await this.deps.client.swapQuote(inMint, amountIn);
    const slipBps = (Math.abs(quote.impliedPrice - reference.value) / reference.value) * 10_000;
    if (slipBps > this.deps.maxSlippageBps) {
      throw new SlippageAbort(
        `swap slippage ${slipBps.toFixed(1)} bps > cap ${this.deps.maxSlippageBps} bps`,
      );
    }
    return this.deps.tx.send(await this.deps.client.swap(quote), "swap");
  }

  private recordFailure(decision: string, message: string, signatures: string[]): ExecutionResult {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.deps.circuitBreakerFailures) {
      this.tripped = true;
      this.deps.risk.tripCircuitBreaker();
      this.deps.alert("critical", `LIVE circuit breaker tripped after ${this.consecutiveFailures} consecutive failures`);
    }
    return {
      mode: this.mode,
      decision: decision as ExecutionResult["decision"],
      applied: false,
      note: `tx failed (${this.consecutiveFailures}/${this.deps.circuitBreakerFailures})`,
      error: message,
      txSignatures: signatures,
    };
  }
}
