// Responsibility: derive signals (spread, drift-in-bins, reference bin, volatility, trend, venue divergence)
// from reference + pool + position values and recent reference history. Pure.

import type { Signals, ReferencePrice, PoolState, PositionState } from "../types/index.js";

export type { Signals };

export interface HistorySample {
  value: number;
  tsMs: number;
}

export interface SignalInputs {
  reference: ReferencePrice;
  pool: PoolState;
  position: PositionState;
  scaledUiMultiplier: number; // pool prices RAW tokens; real share price = poolPrice / multiplier
  venueDivergenceBps: number | undefined;
  rangeHalfWidthBins: number;
  history: HistorySample[]; // chronological reference values (oldest first), incl. the current tick
  trendWindowSec: number;
}

/**
 * Map a target price to a (fractional) bin id relative to the pool's active bin.
 * price(bin) = activePrice * (1 + binStep/1e4)^(bin - activeBin).
 */
export function priceToBinId(price: number, pool: PoolState): number {
  const factor = 1 + pool.binStep / 10_000;
  const offset = Math.log(price / pool.activeBinPrice) / Math.log(factor);
  return pool.activeBinId + offset;
}

/** stddev of consecutive relative returns, in bps. */
function volatility(window: HistorySample[]): number {
  if (window.length < 2) return 0;
  const returns: number[] = [];
  for (let i = 1; i < window.length; i++) {
    const prev = window[i - 1]!.value;
    const cur = window[i]!.value;
    if (prev > 0) returns.push((cur - prev) / prev);
  }
  if (returns.length === 0) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((a, r) => a + (r - mean) ** 2, 0) / returns.length;
  return Math.sqrt(variance) * 10_000;
}

/**
 * Sustained-trend proxy: signed relative difference between the second-half mean and the first-half
 * mean of the window, in bps. Robust to tick noise, trivially testable, and monotonic in a real trend.
 */
function trend(window: HistorySample[]): number {
  if (window.length < 2) return 0;
  const mid = Math.floor(window.length / 2);
  const first = window.slice(0, mid);
  const second = window.slice(mid);
  if (first.length === 0 || second.length === 0) return 0;
  const avg = (xs: HistorySample[]): number => xs.reduce((a, s) => a + s.value, 0) / xs.length;
  const a = avg(first);
  const b = avg(second);
  return a > 0 ? ((b - a) / a) * 10_000 : 0;
}

export function computeSignals(input: SignalInputs): Signals {
  const mult = input.scaledUiMultiplier || 1;
  const poolSharePrice = input.pool.activeBinPrice / mult; // real share terms
  const ref = input.reference.value;

  const spreadBps =
    ref > 0 ? (Math.abs(ref - poolSharePrice) / ref) * 10_000 : Number.POSITIVE_INFINITY;

  // Reference position in pool (raw) bin space — the target center for enter/recenter.
  const refRawPrice = ref * mult;
  const referenceBinId = ref > 0 ? priceToBinId(refRawPrice, input.pool) : input.pool.activeBinId;

  // Drift vs our range center. Zero when out of pool.
  let driftBins = 0;
  let driftFracOfHalfWidth = 0;
  if (input.position.inPool && input.position.range) {
    driftBins = referenceBinId - input.position.range.centerBinId;
    driftFracOfHalfWidth =
      input.rangeHalfWidthBins > 0 ? Math.abs(driftBins) / input.rangeHalfWidthBins : 0;
  }

  const nowMs = input.history.at(-1)?.tsMs ?? Date.now();
  const cutoff = nowMs - input.trendWindowSec * 1000;
  const window = input.history.filter((h) => h.tsMs >= cutoff);

  return {
    spreadBps,
    driftBins,
    driftFracOfHalfWidth,
    referenceBinId,
    volatilityBps: volatility(window),
    trendBps: trend(window),
    venueDivergenceBps: input.venueDivergenceBps,
  };
}
