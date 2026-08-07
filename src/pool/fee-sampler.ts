// Responsibility: measure the pool's REALIZED fee APR from third-party liquidity positions, so paper
// PnL can use an observed number instead of the `paper.assumedFeeAprBps` guess.
//
// Why third-party positions: the DLMM SDK decodes each position's accrued fees (feeX/feeY) and its
// deployed amounts into token units, so sampling any existing position over time yields real fee
// income per unit of capital — no wallet, no capital, and none of the fixed-point scaling that the
// raw per-bin `feeAmountXPerTokenStored` accumulators would require.
//
// Sampling is PER POSITION, not aggregate. `feeX`/`feeY` are UNCLAIMED balances, so they reset to ~0
// whenever that position's owner claims. Aggregating first and differencing after would let a single
// owner's claim either void the whole window or — worse — silently understate it. Pairing positions
// across the two samples lets a claimed position be dropped (capital and all) while the rest stand.

import { PublicKey, type Connection } from "@solana/web3.js";
import { loadDlmm } from "./sdk.js";
import { DLMM_PROGRAM } from "../solana/connection.js";

const YEAR_SEC = 365 * 24 * 60 * 60;

export interface PositionFees {
  key: string; // position pubkey
  capitalUsdc: number; // quote-valued liquidity deployed
  feesUsdc: number; // quote-valued UNCLAIMED fees accrued so far
  inRange: boolean; // active bin lies within the position's range (out-of-range earns nothing)
}

export interface FeeSample {
  tsMs: number;
  positions: PositionFees[];
}

export interface FeeAprResult {
  aprBps: number | undefined; // undefined when the window yields nothing measurable
  capitalUsdc: number; // capital of the positions actually counted
  feesUsdc: number; // fee delta actually counted
  countedPositions: number;
  skippedClaimed: number; // positions dropped because their unclaimed fees fell (owner claimed)
  elapsedSec: number;
}

export interface FeeAprOptions {
  inRangeOnly?: boolean; // count only positions spanning the active bin
}

/**
 * Annualized realized fee rate between two samples of the same pool.
 *
 * Positions are paired by pubkey. A position is excluded — from both the fee delta and the capital
 * denominator — when its unclaimed fees fell (its owner claimed mid-window, so its true earnings are
 * unknown), or when it is missing from either sample (opened or closed mid-window).
 */
export function computeFeeApr(
  prev: FeeSample,
  curr: FeeSample,
  opts: FeeAprOptions = {},
): FeeAprResult {
  const elapsedSec = (curr.tsMs - prev.tsMs) / 1000;
  const before = new Map(prev.positions.map((p) => [p.key, p]));

  let capitalUsdc = 0;
  let feesUsdc = 0;
  let countedPositions = 0;
  let skippedClaimed = 0;

  for (const now of curr.positions) {
    const then = before.get(now.key);
    if (!then) continue; // opened mid-window
    if (opts.inRangeOnly && !(then.inRange && now.inRange)) continue;
    const delta = now.feesUsdc - then.feesUsdc;
    if (delta < 0) {
      skippedClaimed++; // claimed mid-window: earnings unknowable, drop it entirely
      continue;
    }
    capitalUsdc += then.capitalUsdc;
    feesUsdc += delta;
    countedPositions++;
  }

  const usable = elapsedSec > 0 && capitalUsdc > 0 && countedPositions > 0;
  const aprBps = usable ? (feesUsdc / capitalUsdc) * (YEAR_SEC / elapsedSec) * 10_000 : undefined;
  return { aprBps, capitalUsdc, feesUsdc, countedPositions, skippedClaimed, elapsedSec };
}

interface RawPositionData {
  lowerBinId: number;
  upperBinId: number;
  totalXAmount: string;
  totalYAmount: string;
  feeX: { toString(): string };
  feeY: { toString(): string };
}

/**
 * Read every position in `poolAddress`, valuing deployed liquidity and accrued fees in quote units.
 * Accounts the SDK cannot decode as positions (bin arrays, etc.) are skipped.
 *
 * `referencePrice` values the base side; omit it to use the pool's active-bin price. Omitting is the
 * cheaper path — loading a DLMM instance costs several RPC calls, so a caller that only wants a price
 * to pass back in here should let this derive it rather than build a second instance.
 */
export async function sampleReferencePositions(
  connection: Connection,
  poolAddress: string,
  referencePrice: number | undefined,
  baseDecimals: number,
  quoteDecimals: number,
): Promise<FeeSample> {
  const DLMM = loadDlmm() as unknown as {
    create(
      c: Connection,
      p: PublicKey,
    ): Promise<{
      lbPair: { activeId: number };
      getActiveBin(): Promise<{ pricePerToken: string }>;
      getPosition(k: PublicKey): Promise<unknown>;
    }>;
  };
  const dlmm = await DLMM.create(connection, new PublicKey(poolAddress));
  const activeId = dlmm.lbPair.activeId;
  const price = referencePrice ?? Number((await dlmm.getActiveBin()).pricePerToken);

  // Position accounts carry their lbPair immediately after the 8-byte anchor discriminator.
  const accounts = await connection.getProgramAccounts(new PublicKey(DLMM_PROGRAM), {
    filters: [{ memcmp: { offset: 8, bytes: poolAddress } }],
    dataSlice: { offset: 0, length: 0 },
  });

  const baseDiv = 10 ** baseDecimals;
  const quoteDiv = 10 ** quoteDecimals;
  const positions: PositionFees[] = [];

  for (const acc of accounts) {
    let d: RawPositionData;
    try {
      const pos = (await dlmm.getPosition(acc.pubkey)) as { positionData?: RawPositionData };
      d = (pos.positionData ?? pos) as RawPositionData;
    } catch {
      continue; // not a position account
    }
    const base = Number(d.totalXAmount) / baseDiv;
    const quote = Number(d.totalYAmount) / quoteDiv;
    const feeBase = Number(d.feeX.toString()) / baseDiv;
    const feeQuote = Number(d.feeY.toString()) / quoteDiv;
    positions.push({
      key: acc.pubkey.toBase58(),
      capitalUsdc: base * price + quote,
      feesUsdc: feeBase * price + feeQuote,
      inRange: activeId >= d.lowerBinId && activeId <= d.upperBinId,
    });
  }

  return { tsMs: Date.now(), positions };
}
