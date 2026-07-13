import { describe, expect, test } from "vitest";
import { liquidityForDeposit, amountsAt, positionValueUsdc } from "../src/paper/liquidity.js";

const pa = 900;
const pb = 1060;
const entry = 980;
const deposit = 10_000;

describe("concentrated-liquidity math", () => {
  test("deposit round-trips: value at entry price equals the deposit", () => {
    const L = liquidityForDeposit(deposit, entry, pa, pb);
    expect(positionValueUsdc(L, entry, pa, pb)).toBeCloseTo(deposit, 6);
  });

  test("in-range deposit holds both base and quote", () => {
    const L = liquidityForDeposit(deposit, entry, pa, pb);
    const { base, quote } = amountsAt(L, entry, pa, pb);
    expect(base).toBeGreaterThan(0);
    expect(quote).toBeGreaterThan(0);
  });

  test("at or below lower bound: all base, zero quote", () => {
    const L = liquidityForDeposit(deposit, entry, pa, pb);
    const { base, quote } = amountsAt(L, pa, pa, pb);
    expect(quote).toBeCloseTo(0, 9);
    expect(base).toBeGreaterThan(0);
  });

  test("at or above upper bound: all quote, zero base", () => {
    const L = liquidityForDeposit(deposit, entry, pa, pb);
    const { base, quote } = amountsAt(L, pb, pa, pb);
    expect(base).toBeCloseTo(0, 9);
    expect(quote).toBeGreaterThan(0);
  });

  test("value is continuous across the lower boundary", () => {
    const L = liquidityForDeposit(deposit, entry, pa, pb);
    const eps = 1e-7;
    const below = positionValueUsdc(L, pa - eps, pa, pb);
    const inside = positionValueUsdc(L, pa + eps, pa, pb);
    expect(below).toBeCloseTo(inside, 3);
  });

  test("impermanent loss: LP value below hold value once price moves", () => {
    const L = liquidityForDeposit(deposit, entry, pa, pb);
    const entryAmts = amountsAt(L, entry, pa, pb);
    const p1 = 1030; // price rose but still in range
    const lpValue = positionValueUsdc(L, p1, pa, pb);
    const holdValue = entryAmts.base * p1 + entryAmts.quote;
    expect(lpValue).toBeLessThan(holdValue);
  });
});
