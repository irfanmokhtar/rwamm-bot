// Responsibility: Executor interface + Observe/Paper/Live implementations, plus the LIVE triple-gate.
// ObserveExecutor here in spirit for M2; PaperExecutor in M3; LiveExecutor (gated, mock-tested) in M4.

import type { DecisionResult, ExecutionResult, MarketSnapshot, PositionState } from "../types/index.js";

export interface Executor {
  readonly mode: "OBSERVE" | "PAPER" | "LIVE";
  execute(
    decision: DecisionResult,
    snapshot: MarketSnapshot,
    position: PositionState,
  ): Promise<ExecutionResult>;
}

// The triple gate. Evaluated once at startup; result immutable for process life.
export interface GateInputs {
  configMode: "OBSERVE" | "PAPER" | "LIVE";
  cliLiveFlag: boolean; // --i-understand-live-trading
  envConfirmationPhrase: string | undefined; // LIVE_CONFIRMATION_PHRASE
  configConfirmationPhrase: string | undefined; // config.liveConfirmationPhrase
}

export interface GateResult {
  effectiveMode: "OBSERVE" | "PAPER" | "LIVE";
  liveDenied: boolean; // true when LIVE was requested but a gate failed -> forced OBSERVE
  reasons: string[];
}

export { resolveGate } from "./gate.js";
export { ObserveExecutor } from "./observe.js";
export { PaperExecutor } from "./paper.js";
export { LiveExecutor } from "./live.js";
export type { LiveDeps, AlertSink } from "./live.js";
export type { DlmmClient, TxBundle, SwapQuote } from "./dlmm-client.js";
export type { TxExecutor } from "./tx-executor.js";
export { RealDlmmClient } from "./dlmm-client-real.js";
export { RealTxExecutor } from "./tx-executor-real.js";
export { loadKeypair } from "./keypair.js";
