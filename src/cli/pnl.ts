// Responsibility: `rwamm pnl` — read-only per-epoch PnL report from the ledger. No RPC, no transactions.
// Fees are ASSUMED at paper.assumedFeeAprBps (see M3 spec §5); the header states this.

import { loadConfig } from "../config/loader.js";
import { Ledger } from "../ledger/index.js";
import { num } from "./format.js";

function isoShort(ms: number | undefined): string {
  return ms === undefined ? "OPEN" : new Date(ms).toISOString().slice(0, 16).replace("T", " ");
}

export async function runPnl(configPath: string): Promise<void> {
  const { config } = loadConfig(configPath);
  const ledger = new Ledger(config.ledger.dbPath);
  const out = (s: string): void => void process.stdout.write(s + "\n");

  try {
    out(`\n  rwamm pnl — ${config.ticker}  (mode: ${config.executionMode})`);
    out(`  fees ASSUMED at ${config.paper.assumedFeeAprBps} bps APR — paper estimate, not realized revenue`);
    out(`  ${"─".repeat(78)}`);
    out(
      `  ${"epoch".padStart(5)}  ${"opened".padEnd(16)}  ${"closed".padEnd(16)}  ` +
        `${"entry".padStart(9)}  ${"fees".padStart(9)}  ${"IL".padStart(9)}  ${"swap".padStart(8)}  ${"net".padStart(9)}`,
    );

    const rows = ledger.pnlByEpoch();
    let cumNet = 0;
    for (const r of rows) {
      cumNet += r.net;
      out(
        `  ${String(r.epochId).padStart(5)}  ${isoShort(r.openedTs).padEnd(16)}  ${isoShort(r.closedTs).padEnd(16)}  ` +
          `${num(r.entryPrice).padStart(9)}  ${num(r.feesClaimed).padStart(9)}  ${num(r.ilRealized).padStart(9)}  ` +
          `${num(r.swapCosts).padStart(8)}  ${num(r.net).padStart(9)}`,
      );
    }
    if (rows.length === 0) out("  (no epochs yet — run PAPER to generate fills)");

    out(`  ${"─".repeat(78)}`);
    const usdc = ledger.virtualUsdc();
    const openRow = ledger.openEpochRow();
    out(`  cumulative net: ${num(cumNet)} USDC   virtual USDC balance: ${usdc === undefined ? "n/a" : num(usdc)}` +
      (openRow ? `   (epoch ${openRow.id} OPEN)` : ""));
  } finally {
    ledger.close();
  }
}
