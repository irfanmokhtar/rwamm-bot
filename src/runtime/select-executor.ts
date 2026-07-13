// Responsibility: choose the runtime Executor from the resolved gate. The LIVE builder is a thunk so
// the wallet keypair is loaded ONLY when the gate actually resolves LIVE — a denied LIVE never touches
// the key. OBSERVE is the safe fallback; a denied LIVE emits a loud warning.

import type { GateResult } from "../executor/index.js";
import { ObserveExecutor } from "../executor/index.js";
import type { Executor } from "../executor/index.js";

export interface ExecutorBuilders {
  makePaper: () => Executor;
  makeLive: () => Executor; // builds LiveExecutor + loads keypair; invoked ONLY when effectiveMode==="LIVE"
  warn: (message: string) => void;
}

export function selectExecutor(gate: GateResult, b: ExecutorBuilders): Executor {
  if (gate.liveDenied) {
    b.warn(`LIVE requested but denied — forcing OBSERVE. Reasons: ${gate.reasons.join("; ")}`);
  }
  switch (gate.effectiveMode) {
    case "LIVE":
      return b.makeLive();
    case "PAPER":
      return b.makePaper();
    default:
      return new ObserveExecutor();
  }
}
