// Long-running realized-fee sampler. Appends one JSONL record per interval so the pool's fee rate can
// be bucketed by market session — the off-hours rate is what decides whether holding liquidity
// overnight (engine.offHoursPolicy "reduce") earns enough to justify the IL it takes on.
//
// Usage: npx tsx scripts/sample-fees.ts <config> [intervalMin] [outFile]

import { Connection } from "@solana/web3.js";
import { appendFileSync } from "node:fs";
import { loadConfig } from "../src/config/loader.js";
import { computeCalendarState, loadCalendarData } from "../src/calendar/index.js";
import { sampleReferencePositions, computeFeeApr, type FeeSample } from "../src/pool/fee-sampler.js";

const configPath = process.argv[2] ?? "configs/mu.paper.json";
const intervalMin = Number(process.argv[3] ?? 10);
const outFile = process.argv[4] ?? "data/fee-samples.jsonl";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const { config, secrets } = loadConfig(configPath);
  const conn = new Connection(secrets.rpcUrl ?? config.rpc.url, config.rpc.commitment);
  const calData = loadCalendarData(new URL("../calendar/", import.meta.url).pathname, config.ticker);

  // The reference price only values base-side liquidity and fees; the active-bin price is close
  // enough for that and avoids a second oracle dependency in a standalone script.
  const priceOf = async (): Promise<number> => {
    const { loadDlmm } = await import("../src/pool/sdk.js");
    const { PublicKey } = await import("@solana/web3.js");
    const DLMM = loadDlmm();
    const d = await DLMM.create(conn, new PublicKey(config.pool.address));
    return Number((await d.getActiveBin()).pricePerToken);
  };

  const take = async (): Promise<FeeSample> =>
    sampleReferencePositions(
      conn,
      config.pool.address,
      await priceOf(),
      config.mint.decimals,
      config.pool.quoteDecimals,
    );

  let prev = await take();
  process.stdout.write(`sampling every ${intervalMin}min -> ${outFile}\n`);

  for (;;) {
    await sleep(intervalMin * 60_000);
    let curr: FeeSample;
    try {
      curr = await take();
    } catch (e) {
      process.stdout.write(`sample failed: ${(e as Error).message}\n`);
      continue; // transient RPC failure: keep the previous anchor and retry next interval
    }
    const cal = computeCalendarState(curr.tsMs, calData, config.engine.catalystExitHours);
    const all = computeFeeApr(prev, curr);
    const inRange = computeFeeApr(prev, curr, { inRangeOnly: true });
    appendFileSync(
      outFile,
      JSON.stringify({
        tsMs: curr.tsMs,
        utc: new Date(curr.tsMs).toISOString(),
        marketOpen: cal.marketOpen,
        elapsedSec: Math.round(all.elapsedSec),
        aprBpsAll: all.aprBps ?? null,
        aprBpsInRange: inRange.aprBps ?? null,
        feesUsdc: all.feesUsdc,
        capitalUsdc: all.capitalUsdc,
        countedPositions: all.countedPositions,
        skippedClaimed: all.skippedClaimed,
      }) + "\n",
    );
    const pct = (v: number | undefined) => (v === undefined ? "n/a" : (v / 100).toFixed(1) + "%");
    process.stdout.write(
      `${new Date(curr.tsMs).toISOString()} open=${cal.marketOpen ? 1 : 0} ` +
        `all=${pct(all.aprBps)} inRange=${pct(inRange.aprBps)} ` +
        `fees=$${all.feesUsdc.toFixed(2)} claimed=${all.skippedClaimed}\n`,
    );
    prev = curr;
  }
}

void main();
