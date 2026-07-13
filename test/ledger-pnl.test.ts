import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger/index.js";

let dir: string;
let ledger: Ledger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rwamm-ledger-"));
  ledger = new Ledger(join(dir, "test.sqlite"));
});

afterEach(() => {
  ledger.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("ledger PnL extensions", () => {
  test("virtual USDC balance persists", () => {
    expect(ledger.virtualUsdc()).toBeUndefined();
    ledger.setVirtualUsdc(9500);
    expect(ledger.virtualUsdc()).toBeCloseTo(9500, 6);
  });

  test("open epoch is reconstructable until closed", () => {
    const id = ledger.openEpoch({ ts: 100, entryPrice: 980, entryBase: 5, entryQuote: 5100 });
    const open = ledger.openEpochRow();
    expect(open?.id).toBe(id);
    expect(open?.entryPrice).toBeCloseTo(980, 6);
    expect(open?.entryBase).toBeCloseTo(5, 6);

    ledger.closeEpoch(id, { ts: 200, reason: "EXIT_TO_STABLE" });
    expect(ledger.openEpochRow()).toBeUndefined();
  });

  test("pnlByEpoch reports the latest snapshot per epoch", () => {
    const id = ledger.openEpoch({ ts: 100, entryPrice: 980, entryBase: 5, entryQuote: 5100 });
    ledger.recordFill({
      ts: 100, epoch: id, mode: "PAPER", side: "BUY", qty: 5, price: 980, slippageBps: 10, feeUsdc: 0,
    });
    ledger.recordRebalance({
      ts: 150, epoch: id, fromRange: "3428..3468", toRange: "3438..3478", costEst: 5, costActual: 5,
    });
    ledger.recordPnlSnapshot({
      ts: 150, epoch: id, feesClaimed: 2, ilRealized: -3, swapCosts: 5, priorityFees: 0, net: -6,
    });
    ledger.recordPnlSnapshot({
      ts: 200, epoch: id, feesClaimed: 4, ilRealized: -1, swapCosts: 5, priorityFees: 0, net: -2,
    });
    ledger.closeEpoch(id, { ts: 200, reason: "EXIT_TO_STABLE" });

    const rows = ledger.pnlByEpoch();
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    expect(r.epochId).toBe(id);
    expect(r.closedTs).toBe(200);
    expect(r.feesClaimed).toBeCloseTo(4, 6); // latest, not first
    expect(r.net).toBeCloseTo(-2, 6);
  });

  test("dailyRealizedPnl sums active-today epochs and excludes older ones", () => {
    const since = 10_000; // ET-day start
    // Old, closed before today -> excluded.
    const old = ledger.openEpoch({ ts: 1_000, entryPrice: 980, entryBase: 1, entryQuote: 100 });
    ledger.recordPnlSnapshot({ ts: 1_500, epoch: old, feesClaimed: 0, ilRealized: 0, swapCosts: 0, priorityFees: 0, net: -50 });
    ledger.closeEpoch(old, { ts: 2_000, reason: "EXIT_TO_STABLE" });
    // Closed today -> included.
    const today = ledger.openEpoch({ ts: 1_000, entryPrice: 980, entryBase: 1, entryQuote: 100 });
    ledger.recordPnlSnapshot({ ts: 11_000, epoch: today, feesClaimed: 5, ilRealized: -2, swapCosts: 1, priorityFees: 0, net: 2 });
    ledger.closeEpoch(today, { ts: 11_500, reason: "EXIT_TO_STABLE" });
    // Still open -> included (latest snapshot).
    const open = ledger.openEpoch({ ts: 12_000, entryPrice: 980, entryBase: 1, entryQuote: 100 });
    ledger.recordPnlSnapshot({ ts: 12_500, epoch: open, feesClaimed: 0, ilRealized: -3, swapCosts: 0, priorityFees: 0, net: -3 });

    expect(ledger.dailyRealizedPnl(since)).toBeCloseTo(2 + -3, 6); // old -50 excluded
  });

  test("pnlByEpoch shows zeros for an epoch with no snapshot yet", () => {
    ledger.openEpoch({ ts: 100, entryPrice: 980, entryBase: 5, entryQuote: 5100 });
    const rows = ledger.pnlByEpoch();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.net).toBeCloseTo(0, 6);
    expect(rows[0]!.closedTs).toBeUndefined();
  });
});
