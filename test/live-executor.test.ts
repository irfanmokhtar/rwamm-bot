import { describe, expect, test, vi } from "vitest";
import { LiveExecutor } from "../src/executor/live.js";
import type { DlmmClient, TxBundle, SwapQuote } from "../src/executor/dlmm-client.js";
import type { TxExecutor } from "../src/executor/tx-executor.js";
import { makePool, makeReference, makeSnapshot, makePosition } from "./helpers.js";
import type { DecisionResult, PositionRange } from "../src/types/index.js";

const range: PositionRange = { lowerBinId: 3428, upperBinId: 3468, centerBinId: 3448 };
const SECRET = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

class FakeClient implements DlmmClient {
  calls: string[] = [];
  quote: SwapQuote = { inMint: "X", amountIn: 1, amountOut: 980, minOut: 979, impliedPrice: 980 };
  async createPosition(_r: PositionRange): Promise<TxBundle> { this.calls.push("createPosition"); return { description: "create" }; }
  async addLiquidity(_r: PositionRange, _f: number): Promise<TxBundle> { this.calls.push("addLiquidity"); return { description: "add" }; }
  async removeLiquidity(_f: number): Promise<TxBundle> { this.calls.push("removeLiquidity"); return { description: "remove" }; }
  async claimFees(): Promise<TxBundle> { this.calls.push("claimFees"); return { description: "claim" }; }
  async swapQuote(inMint: string, amountIn: number): Promise<SwapQuote> { this.calls.push("swapQuote"); return { ...this.quote, inMint, amountIn }; }
  async swap(_q: SwapQuote): Promise<TxBundle> { this.calls.push("swap"); return { description: "swap" }; }
  async closePosition(): Promise<TxBundle> { this.calls.push("closePosition"); return { description: "close" }; }
}

class FakeTx implements TxExecutor {
  sent: string[] = [];
  failLabels = new Set<string>();
  failAll = false;
  async send(bundle: TxBundle, label: string): Promise<string> {
    if (this.failAll || this.failLabels.has(label)) throw new Error(`send failed: ${label}`);
    this.sent.push(bundle.description);
    return `sig-${bundle.description}`;
  }
}

function build(over: { client?: FakeClient; tx?: FakeTx; maxSlippageBps?: number; alert?: (l: string, m: string) => void } = {}) {
  const client = over.client ?? new FakeClient();
  const tx = over.tx ?? new FakeTx();
  const trip = vi.fn();
  const alert = over.alert ?? ((): void => {});
  const exec = new LiveExecutor({
    client, tx, keypairSecret: SECRET,
    risk: { tripCircuitBreaker: trip },
    alert,
    maxSlippageBps: over.maxSlippageBps ?? 30,
    circuitBreakerFailures: 3,
  });
  return { exec, client, tx, trip };
}

const snap = (over = {}) => makeSnapshot({ pool: makePool(), reference: makeReference({ value: 980 }), ...over });
const dec = (decision: string, target?: object): DecisionResult =>
  ({ decision, reason: "t", trace: [], ...(target ? { target } : {}) }) as DecisionResult;

describe("LiveExecutor", () => {
  test("ENTER creates a position then adds liquidity", async () => {
    const { exec, client } = build();
    const r = await exec.execute(dec("ENTER", { range, sizeFraction: 1 }), snap(), makePosition({ inPool: false }));
    expect(r.applied).toBe(true);
    expect(client.calls).toEqual(["createPosition", "addLiquidity"]);
    expect(r.txSignatures?.length).toBe(2);
  });

  test("EXIT removes, claims, swaps base->quote, closes", async () => {
    const { exec, client } = build();
    const r = await exec.execute(dec("EXIT_TO_STABLE", { sizeFraction: 0 }), snap(), makePosition());
    expect(r.applied).toBe(true);
    expect(client.calls).toEqual(["removeLiquidity", "claimFees", "swapQuote", "swap", "closePosition"]);
  });

  test("guardedSwap aborts (no swap sent) when quote exceeds maxSlippageBps", async () => {
    const client = new FakeClient();
    client.quote = { inMint: "X", amountIn: 1, amountOut: 900, minOut: 899, impliedPrice: 900 }; // ~816 bps off 980
    const { exec, tx } = build({ client, maxSlippageBps: 30 });
    const r = await exec.execute(dec("EXIT_TO_STABLE", { sizeFraction: 0 }), snap(), makePosition());
    expect(r.applied).toBe(false);
    expect(client.calls).toContain("swapQuote");
    expect(client.calls).not.toContain("swap");
    expect(tx.sent).not.toContain("swap");
  });

  test("HOLD does nothing", async () => {
    const { exec, client } = build();
    const r = await exec.execute(dec("HOLD"), snap(), makePosition());
    expect(r.applied).toBe(false);
    expect(client.calls).toEqual([]);
  });

  test("three consecutive send failures trip the circuit breaker; then inert", async () => {
    const tx = new FakeTx();
    tx.failAll = true;
    const { exec, trip, client } = build({ tx });
    for (let i = 0; i < 3; i++) {
      const r = await exec.execute(dec("ENTER", { range, sizeFraction: 1 }), snap(), makePosition({ inPool: false }));
      expect(r.applied).toBe(false);
    }
    expect(trip).toHaveBeenCalledOnce();
    // After trip, executor is inert: no further client calls.
    client.calls.length = 0;
    const r = await exec.execute(dec("ENTER", { range, sizeFraction: 1 }), snap(), makePosition({ inPool: false }));
    expect(r.applied).toBe(false);
    expect(client.calls).toEqual([]);
  });

  test("a success resets the failure counter", async () => {
    const tx = new FakeTx();
    tx.failLabels.add("ENTER"); // first ENTER fails
    const { exec, trip } = build({ tx });
    await exec.execute(dec("ENTER", { range, sizeFraction: 1 }), snap(), makePosition({ inPool: false })); // fail 1
    await exec.execute(dec("ENTER", { range, sizeFraction: 1 }), snap(), makePosition({ inPool: false })); // fail 2
    tx.failLabels.clear();
    await exec.execute(dec("ENTER", { range, sizeFraction: 1 }), snap(), makePosition({ inPool: false })); // success -> reset
    tx.failAll = true;
    await exec.execute(dec("ENTER", { range, sizeFraction: 1 }), snap(), makePosition({ inPool: false })); // fail 1 again
    expect(trip).not.toHaveBeenCalled();
  });

  test("keypair secret never appears in result, notes, or alerts", async () => {
    const alerts: string[] = [];
    const tx = new FakeTx();
    tx.failAll = true;
    const { exec } = build({ tx, alert: (l, m) => alerts.push(`${l}:${m}`) });
    const results: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      results.push(await exec.execute(dec("ENTER", { range, sizeFraction: 1 }), snap(), makePosition({ inPool: false })));
    }
    const haystack = JSON.stringify(results) + alerts.join("|");
    expect(haystack).not.toContain(SECRET.join(",")); // "1,2,3,4,5,6,7,8"
    expect(haystack).not.toContain(Buffer.from(SECRET).toString("base64"));
    expect(haystack).not.toContain(Buffer.from(SECRET).toString("hex"));
  });
});
