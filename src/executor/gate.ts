// Responsibility: the LIVE triple gate — pure. Evaluated once at startup; result immutable for the
// process. LIVE requires ALL THREE independent confirmations; any failure forces OBSERVE with a
// loud, itemized reason list. OBSERVE/PAPER pass through unchanged.

import type { GateInputs, GateResult } from "./index.js";

export function resolveGate(inputs: GateInputs): GateResult {
  const { configMode, cliLiveFlag, envConfirmationPhrase, configConfirmationPhrase } = inputs;

  if (configMode !== "LIVE") {
    return { effectiveMode: configMode, liveDenied: false, reasons: [] };
  }

  const reasons: string[] = [];
  if (!cliLiveFlag) reasons.push("missing --i-understand-live-trading flag");
  if (!envConfirmationPhrase) {
    reasons.push("env LIVE_CONFIRMATION_PHRASE is empty");
  } else if (!configConfirmationPhrase) {
    reasons.push("config.liveConfirmationPhrase is not set");
  } else if (envConfirmationPhrase !== configConfirmationPhrase) {
    reasons.push("LIVE_CONFIRMATION_PHRASE does not match config.liveConfirmationPhrase");
  }

  if (reasons.length === 0) {
    return { effectiveMode: "LIVE", liveDenied: false, reasons: [] };
  }
  return { effectiveMode: "OBSERVE", liveDenied: true, reasons };
}
