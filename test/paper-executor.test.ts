import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger/index.js";
import { PaperExecutor } from "../src/executor/paper.js";
import { makePool, makeReference, makeSnapshot } from "./helpers.js";
import type { DecisionResult, PositionState } from "../src/types/index.js";

const INITIAL = 10_000;
const SECONDS_PER_YEAR = 365 * 24 * 3600;

let dir: string;
let ledger: Ledger;
let exec: PaperExecutor;

const pool = makePool({ activeBinId: 3448, activeBinPrice: 980, binStep: 20 });
const range = { lowerBinId: 3428, upperBinId: 3468, centerBinId: 3448 };

function enterDecision(sizeFraction = 1): DecisionResult {
  return { decision: "ENTER", reason: "test enter", trace: [], target: { range, sizeFraction } };
}

function snap(over = {}) {
  return makeSnapshot({ pool, reference: makeReference({ value: 980 }), ...over });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rwamm-paper-"));
  ledger = new Ledger(join(dir, "test.sqlite"));
  exec = new PaperExecutor(ledger, { slippageBps: 10, initialUsdc: INITIAL, assumedFeeAprBps: 5000 });
});

afterEach(() => {
  ledger.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("PaperExecutor", () => {
  test("starts flat with the initial virtual USDC balance", () => {
    expect(ledger.virtualUsdc()).toBeCloseTo(INITIAL, 6);
    const pos = exec.mark(pool, makeReference({ value: 980 }), 0);
    expect(pos.inPool).toBe(false);
  });

  test("ENTER opens an epoch, deploys capital, records a buy fill", async () => {
    const r = await exec.execute(enterDecision(), snap(), exec.mark(pool, makeReference({ value: 980 }), 0));
    expect(r.applied).toBe(true);
    const open = ledger.openEpochRow();
    expect(open).toBeDefined();
    // Most of the 10k USDC is now deployed as LP.
    expect(ledger.virtualUsdc()!).toBeLessThan(INITIAL * 0.05);
    const pos = exec.mark(pool, makeReference({ value: 980 }), 0);
    expect(pos.inPool).toBe(true);
    expect(pos.baseAmount).toBeGreaterThan(0);
    expect(pos.quoteAmount).toBeGreaterThan(0);
  });

  test("mark accrues fees over time while in range", async () => {
    await exec.execute(enterDecision(), snap(), exec.mark(pool, makeReference({ value: 980 }), 0));
    const ref = makeReference({ value: 980 });
    exec.mark(pool, ref, 0); // reset mark clock at t=0
    const pos = exec.mark(pool, ref, SECONDS_PER_YEAR * 1000); // one year later
    // ~50% APR on ~10k position ≈ ~5000 in fees.
    expect(pos.unclaimedFeesQuoteAmount).toBeGreaterThan(3000);
  });

  test("mark shows impermanent loss after the price rises", async () => {
    await exec.execute(enterDecision(), snap(), exec.mark(pool, makeReference({ value: 980 }), 0));
    const posUp = exec.mark(pool, makeReference({ value: 1010 }), 0);
    const lpValue = posUp.baseAmount * 1010 + posUp.quoteAmount;
    // Hold baseline uses the entry composition; LP must lag it once price moves.
    const entry = exec.mark(pool, makeReference({ value: 980 }), 0);
    const holdValue = entry.baseAmount * 1010 + entry.quoteAmount;
    expect(lpValue).toBeLessThan(holdValue);
  });

  test("RECENTER writes a rebalance + pnl snapshot within the same epoch", async () => {
    await exec.execute(enterDecision(), snap(), exec.mark(pool, makeReference({ value: 980 }), 0));
    const epochId = ledger.openEpochRow()!.id;
    const newRange = { lowerBinId: 3438, upperBinId: 3478, centerBinId: 3458 };
    const pos = exec.mark(pool, makeReference({ value: 990 }), 1000);
    const dec: DecisionResult = {
      decision: "RECENTER", reason: "drift", trace: [], target: { range: newRange, sizeFraction: 1 },
    };
    await exec.execute(dec, snap({ reference: makeReference({ value: 990 }) }), pos);
    expect(ledger.openEpochRow()!.id).toBe(epochId); // same epoch
    const rows = ledger.pnlByEpoch();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.swapCosts).toBeGreaterThan(0);
  });

  test("EXIT closes the epoch; USDC reconciles (value conservation)", async () => {
    const enterRef = makeReference({ value: 980 });
    await exec.execute(enterDecision(), snap(), exec.mark(pool, enterRef, 1_000_000));
    const capital = INITIAL - ledger.virtualUsdc()!; // deployed at ENTER

    const exitPrice = 1005;
    const pos: PositionState = exec.mark(pool, makeReference({ value: exitPrice }), 1_000_000);
    const lpValue = pos.baseAmount * exitPrice + pos.quoteAmount;
    const dec: DecisionResult = {
      decision: "EXIT_TO_STABLE", reason: "exit", trace: [], target: { sizeFraction: 0 },
    };
    await exec.execute(dec, snap({ reference: makeReference({ value: exitPrice }) }), pos);
    expect(ledger.openEpochRow()).toBeUndefined();
    expect(exec.mark(pool, makeReference({ value: exitPrice }), 2_000_000).inPool).toBe(false);

    const row = ledger.pnlByEpoch()[0]!;
    // Value conservation: final USDC change == LP market gain + fees claimed - swap costs.
    const expectedDelta = lpValue - capital + row.feesClaimed - row.swapCosts;
    expect(ledger.virtualUsdc()! - INITIAL).toBeCloseTo(expectedDelta, 2);
    expect(row.swapCosts).toBeGreaterThan(0);
  });
});
