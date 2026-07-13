import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger/index.js";
import { RiskTracker } from "../src/risk/index.js";
import { makeConfig, makeSnapshot, makePosition } from "./helpers.js";

let dir: string;
let ledger: Ledger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rwamm-risk-"));
  ledger = new Ledger(join(dir, "t.sqlite"));
});
afterEach(() => {
  ledger.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("RiskTracker daily PnL wiring", () => {
  test("update reports the ledger's realized daily PnL (not hardcoded 0)", () => {
    const snap = makeSnapshot();
    const epoch = ledger.openEpoch({ ts: snap.timestampMs, entryPrice: 980, entryBase: 1, entryQuote: 100 });
    ledger.recordPnlSnapshot({ ts: snap.timestampMs, epoch, feesClaimed: 0, ilRealized: -42, swapCosts: 0, priorityFees: 0, net: -42 });

    const risk = new RiskTracker(makeConfig(), ledger);
    const state = risk.update(snap, makePosition());
    expect(state.dailyPnlUsdc).toBeCloseTo(-42, 6);
  });
});
