// Responsibility: `rwamm pools <MINT>` — discover candidate DLMM pools for a mint, sorted by TVL then
// 24h volume. Volume needs an off-chain indexer; shown as "n/a" when unavailable.

import { loadConfig } from "../config/loader.js";
import { createConnection } from "../solana/connection.js";
import { discoverPools } from "../pool/index.js";
import { addr, num } from "./format.js";

export async function runPools(configPath: string, mint: string): Promise<void> {
  const { config } = loadConfig(configPath);
  const redact = config.logging.redactAddresses;
  const conn = createConnection(config);
  const out = (s: string): void => void process.stdout.write(s + "\n");

  out(`\n  DLMM pool discovery for mint ${addr(mint, redact)}`);
  out(`  (on-chain enumeration; TVL from live reserves in quote units, 24h volume needs an indexer)\n`);

  const pools = await discoverPools(conn, mint);
  if (pools.length === 0) {
    out("  no DLMM pools found for this mint\n");
    return;
  }

  out(`  ${"POOL".padEnd(redact ? 12 : 44)}  ${"binStep".padStart(7)}  ${"TVL(quote)".padStart(14)}  ${"vol24h".padStart(10)}  quote`);
  out(`  ${"─".repeat(redact ? 60 : 92)}`);
  for (const p of pools) {
    out(
      `  ${addr(p.address, redact).padEnd(redact ? 12 : 44)}  ${String(p.binStep).padStart(7)}  ` +
        `${num(p.tvlUsd, 0).padStart(14)}  ${(Number.isNaN(p.volume24hUsd) ? "n/a" : num(p.volume24hUsd, 0)).padStart(10)}  ${addr(p.quoteMint, redact)}`,
    );
  }
  out("");
}
