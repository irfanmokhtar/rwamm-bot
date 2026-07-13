// Responsibility: OBSERVE executor — describe the action the bot WOULD take, execute nothing.

import type { DecisionResult, ExecutionResult, MarketSnapshot, PositionState } from "../types/index.js";
import type { Executor } from "./index.js";

function describe(decision: DecisionResult): string {
  const t = decision.target;
  if (!t) return "no position change";
  const parts: string[] = [];
  if (t.sizeFraction !== undefined) parts.push(`size=${(t.sizeFraction * 100).toFixed(0)}%`);
  if (t.range) parts.push(`range=[${t.range.lowerBinId}..${t.range.upperBinId}] center=${t.range.centerBinId}`);
  if (t.biasBins !== undefined && t.biasBins !== 0) parts.push(`bias=${t.biasBins > 0 ? "+" : ""}${t.biasBins} bins`);
  return parts.length > 0 ? parts.join(" ") : "no position change";
}

export class ObserveExecutor implements Executor {
  readonly mode = "OBSERVE" as const;

  async execute(
    decision: DecisionResult,
    _snapshot: MarketSnapshot,
    _position: PositionState,
  ): Promise<ExecutionResult> {
    return {
      mode: this.mode,
      decision: decision.decision,
      applied: false,
      note: `would ${decision.decision}: ${describe(decision)}`,
    };
  }
}
