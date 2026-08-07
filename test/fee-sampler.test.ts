import { describe, expect, it } from "vitest";
import { computeFeeApr, type FeeSample, type PositionFees } from "../src/pool/fee-sampler.js";

const DAY_MS = 86_400_000;

function pos(key: string, capitalUsdc: number, feesUsdc: number, inRange = true): PositionFees {
  return { key, capitalUsdc, feesUsdc, inRange };
}
function at(tsMs: number, positions: PositionFees[]): FeeSample {
  return { tsMs, positions };
}

describe("computeFeeApr", () => {
  it("annualizes the fee delta against deployed capital", () => {
    // 1 USDC earned on 1,000 USDC over 1 day -> 0.1%/day -> 36.5%/yr -> 3650 bps
    const prev = at(0, [pos("a", 1_000, 10)]);
    const curr = at(DAY_MS, [pos("a", 1_000, 11)]);
    expect(computeFeeApr(prev, curr).aprBps).toBeCloseTo(3650, 0);
  });

  it("scales with the elapsed window (half the time, double the APR)", () => {
    const prev = at(0, [pos("a", 1_000, 10)]);
    const curr = at(DAY_MS / 2, [pos("a", 1_000, 11)]);
    expect(computeFeeApr(prev, curr).aprBps).toBeCloseTo(7300, 0);
  });

  it("sums across positions", () => {
    const prev = at(0, [pos("a", 1_000, 10), pos("b", 1_000, 5)]);
    const curr = at(DAY_MS, [pos("a", 1_000, 11), pos("b", 1_000, 6)]);
    // 2 USDC on 2,000 capital == same rate as 1 on 1,000
    expect(computeFeeApr(prev, curr).aprBps).toBeCloseTo(3650, 0);
  });

  it("excludes a position that claimed mid-window, without discarding the whole sample", () => {
    // "b" claimed (fees dropped). Its capital must leave the denominator too, or the APR is diluted.
    const prev = at(0, [pos("a", 1_000, 10), pos("b", 1_000, 50)]);
    const curr = at(DAY_MS, [pos("a", 1_000, 11), pos("b", 1_000, 2)]);
    const r = computeFeeApr(prev, curr);
    expect(r.aprBps).toBeCloseTo(3650, 0); // exactly "a"'s rate — "b" fully excluded
    expect(r.skippedClaimed).toBe(1);
    expect(r.countedPositions).toBe(1);
    expect(r.capitalUsdc).toBe(1_000);
  });

  it("ignores positions absent from either sample (opened or closed mid-window)", () => {
    const prev = at(0, [pos("a", 1_000, 10), pos("gone", 5_000, 3)]);
    const curr = at(DAY_MS, [pos("a", 1_000, 11), pos("new", 9_000, 4)]);
    const r = computeFeeApr(prev, curr);
    expect(r.aprBps).toBeCloseTo(3650, 0);
    expect(r.countedPositions).toBe(1);
  });

  it("restricts to in-range liquidity when asked", () => {
    // Out-of-range capital earns nothing; including it dilutes the measured rate.
    const prev = at(0, [pos("a", 1_000, 10), pos("out", 9_000, 7, false)]);
    const curr = at(DAY_MS, [pos("a", 1_000, 11), pos("out", 9_000, 7, false)]);
    expect(computeFeeApr(prev, curr, { inRangeOnly: true }).aprBps).toBeCloseTo(3650, 0);
    expect(computeFeeApr(prev, curr).aprBps).toBeCloseTo(365, 0); // diluted 10x
  });

  it("reports zero when no fees accrued", () => {
    const prev = at(0, [pos("a", 1_000, 10)]);
    const curr = at(DAY_MS, [pos("a", 1_000, 10)]);
    expect(computeFeeApr(prev, curr).aprBps).toBe(0);
  });

  it("returns undefined when the window is not positive", () => {
    const prev = at(DAY_MS, [pos("a", 1_000, 10)]);
    const curr = at(DAY_MS, [pos("a", 1_000, 11)]);
    expect(computeFeeApr(prev, curr).aprBps).toBeUndefined();
  });

  it("returns undefined when every position claimed", () => {
    const prev = at(0, [pos("a", 1_000, 50)]);
    const curr = at(DAY_MS, [pos("a", 1_000, 1)]);
    const r = computeFeeApr(prev, curr);
    expect(r.aprBps).toBeUndefined();
    expect(r.skippedClaimed).toBe(1);
  });

  it("returns undefined when there is no deployed capital", () => {
    const prev = at(0, [pos("a", 0, 0)]);
    const curr = at(DAY_MS, [pos("a", 0, 1)]);
    expect(computeFeeApr(prev, curr).aprBps).toBeUndefined();
  });
});
