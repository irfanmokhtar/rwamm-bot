// Responsibility: `rwamm status` — read-only snapshot of reference price, pool, spread, divergence,
// bin step, position, mint safety, and market state. No transactions; runs against mainnet RPC.

import { loadConfig } from "../config/loader.js";
import { createConnection } from "../solana/connection.js";
import { MeteoraPoolReader, inspectMint, readMintSafety, assertPinnedMint } from "../pool/index.js";
import {
  PythEquityProvider,
  BackpackExchangeProvider,
  CompositeReferencePrice,
} from "../oracle/index.js";
import { computeCalendarState, loadCalendarData } from "../calendar/index.js";
import { computeSignals } from "../signals/index.js";
import { addr, num, bps, age } from "./format.js";

export async function runStatus(configPath: string): Promise<void> {
  const { config, secrets } = loadConfig(configPath);
  const redact = config.logging.redactAddresses;
  const conn = createConnection(config);
  const out = (s: string): void => void process.stdout.write(s + "\n");

  out(`\n  rwamm status — ${config.ticker}  (mode: ${config.executionMode})`);
  out(`  ${"─".repeat(58)}`);

  // --- Mint safety (Token-2022) ---
  const mintInfo = await inspectMint(conn, config.mint.address);
  const safety = await readMintSafety(conn, config.mint.address);
  let pinVerdict = "PASS";
  try {
    assertPinnedMint(mintInfo, {
      address: config.mint.address,
      decimals: config.mint.decimals,
      pinnedExtensions: config.mint.pinnedExtensions,
    });
  } catch (e) {
    pinVerdict = `FAIL — ${(e as Error).message}`;
  }
  out(`  MINT   ${addr(mintInfo.address, redact)}  "${mintInfo.metadataName ?? "?"}" [${mintInfo.metadataSymbol ?? "?"}]`);
  out(`         program=Token-2022  decimals=${mintInfo.decimals}  pin=${pinVerdict}`);
  out(`         extensions: ${mintInfo.extensions.join(", ")}`);
  out(
    `         live: scaleMult=${safety.scaledUiMultiplier}  paused=${safety.paused}  ` +
      `hookActive=${safety.hookActive}  defaultFrozen=${safety.defaultAccountFrozen}`,
  );
  if (safety.permanentDelegate) {
    out(`         permanentDelegate=${addr(safety.permanentDelegate, redact)} (issuer can move/burn)`);
  }

  // --- Calendar / market state ---
  const calDir = new URL("../../calendar/", import.meta.url).pathname;
  const calData = loadCalendarData(calDir, config.ticker);
  const cal = computeCalendarState(Date.now(), calData, config.engine.catalystExitHours);
  out(`  ${"─".repeat(58)}`);
  out(
    `  MARKET open=${cal.marketOpen}  holiday=${cal.isHoliday}  ` +
      `${cal.marketOpen ? `closesIn=${num(cal.minutesToClose, 0)}m` : `opensIn=${num(cal.minutesToOpen, 0)}m`}`,
  );
  out(`         catalystWindow=${cal.withinCatalystWindow}  nextEvent=${cal.nextEventIso ?? "none"}`);

  // --- Reference price (composite) ---
  const pyth = new PythEquityProvider(
    config.oracle.pyth.hermesUrl,
    config.oracle.pyth.feedId ?? "",
    config.rpc.requestTimeoutMs,
  );
  const backpack = new BackpackExchangeProvider(
    config.oracle.backpack.restUrl,
    config.oracle.backpack.symbol,
    config.rpc.requestTimeoutMs,
  );
  const composite = new CompositeReferencePrice(pyth, backpack, {
    maxStalenessSec: config.oracle.maxReferenceStalenessSec,
    maxOffHoursStalenessSec: config.oracle.maxOffHoursStalenessSec,
    maxConfidenceBps: config.oracle.pyth.maxConfidenceBps,
  });
  const ref = await composite.getReference(cal.marketOpen);
  out(`  ${"─".repeat(58)}`);
  out(
    `  REF    $${num(ref.reference.value, 4)}  source=${ref.reference.source}  ` +
      `offHours=${ref.reference.offHours}  fallback=${ref.reference.fallback}  stale=${age(ref.reference.stalenessSec)}`,
  );
  out(
    `         pyth=${ref.pyth ? `$${num(ref.pyth.value, 4)} (conf ${bps(ref.pyth.confidenceBps)}, stale ${age(ref.pyth.stalenessSec)})` : "unavailable"}`,
  );
  out(
    `         backpack=${ref.backpack ? `$${num(ref.backpack.value, 4)} (stale ${age(ref.backpack.stalenessSec)})` : "unavailable"}`,
  );
  out(`         venueDivergence=${bps(ref.venueDivergenceBps)}`);

  // --- Pool + position ---
  const reader = await MeteoraPoolReader.create(conn, config.pool.address);
  const pool = await reader.getPoolState();
  const position = await reader.getPositionState(config.wallet.pubkey ?? secrets.walletPubkey);
  const signals = computeSignals({
    reference: ref.reference,
    pool,
    position,
    scaledUiMultiplier: safety.scaledUiMultiplier,
    venueDivergenceBps: ref.venueDivergenceBps,
    rangeHalfWidthBins: config.engine.rangeHalfWidthBins,
    history: [{ value: ref.reference.value, tsMs: ref.reference.timestampMs }],
    trendWindowSec: config.engine.trendWindowSec,
  });
  out(`  ${"─".repeat(58)}`);
  out(`  POOL   ${addr(pool.poolAddress, redact)}  binStep=${pool.binStep}bps  activeBin=${pool.activeBinId}`);
  out(`         activeBinPrice=$${num(pool.activeBinPrice, 4)}  spread=${bps(signals.spreadBps)}`);
  out(
    `  POS    inPool=${position.inPool}` +
      (position.inPool && position.range
        ? `  range=[${position.range.lowerBinId}..${position.range.upperBinId}] center=${position.range.centerBinId}  drift=${num(signals.driftBins, 1)} bins`
        : "  (no position)"),
  );
  if (position.inPool) {
    out(
      `         base=${num(position.baseAmount, 4)}  quote=${num(position.quoteAmount, 2)}  ` +
        `fees: base=${num(position.unclaimedFeesBaseAmount, 6)} quote=${num(position.unclaimedFeesQuoteAmount, 6)}`,
    );
  }
  out("");
}
