import { describe, it, expect } from "vitest";
import { computeSignals, priceToBinId, type HistorySample } from "../src/signals/index.js";
import { makePool, makeReference, makePosition, makePositionOut } from "./helpers.js";

function inputs(over: {
  refValue?: number;
  history?: HistorySample[];
  mult?: number;
  inPool?: boolean;
}) {
  const pool = makePool({ activeBinId: 3448, activeBinPrice: 980, binStep: 20 });
  return {
    reference: makeReference({ value: over.refValue ?? 980 }),
    pool,
    position: over.inPool === false ? makePositionOut() : makePosition(),
    scaledUiMultiplier: over.mult ?? 1,
    venueDivergenceBps: 10,
    rangeHalfWidthBins: 20,
    history: over.history ?? [{ value: over.refValue ?? 980, tsMs: 1000 }],
    trendWindowSec: 1800,
  };
}

describe("signals", () => {
  it("reference at active price maps to the active bin", () => {
    const s = computeSignals(inputs({ refValue: 980 }));
    expect(Math.round(s.referenceBinId)).toBe(3448);
    expect(s.spreadBps).toBeCloseTo(0, 5);
  });

  it("one bin-step higher maps ~one bin up", () => {
    expect(priceToBinId(980 * 1.002, makePool({ activeBinId: 3448, activeBinPrice: 980, binStep: 20 }))).toBeCloseTo(3449, 3);
  });

  it("spread reflects reference vs pool share price", () => {
    const s = computeSignals(inputs({ refValue: 990 }));
    expect(s.spreadBps).toBeGreaterThan(90);
    expect(s.spreadBps).toBeLessThan(110);
  });

  it("scaled multiplier shifts the pool share price", () => {
    // multiplier 2 => pool share price = 980/2 = 490; ref 490 => zero spread
    const s = computeSignals(inputs({ refValue: 490, mult: 2 }));
    expect(s.spreadBps).toBeCloseTo(0, 2);
  });

  it("flat history => zero volatility and trend", () => {
    const hist = Array.from({ length: 10 }, (_, i) => ({ value: 980, tsMs: i * 20_000 }));
    const s = computeSignals(inputs({ history: hist, refValue: 980 }));
    expect(s.volatilityBps).toBeCloseTo(0, 5);
    expect(s.trendBps).toBeCloseTo(0, 5);
  });

  it("ascending history => positive trend; descending => negative", () => {
    const now = 200_000;
    const up = Array.from({ length: 10 }, (_, i) => ({ value: 980 + i, tsMs: now - (9 - i) * 1000 }));
    const down = Array.from({ length: 10 }, (_, i) => ({ value: 980 - i, tsMs: now - (9 - i) * 1000 }));
    expect(computeSignals({ ...inputs({ refValue: 989 }), history: up }).trendBps).toBeGreaterThan(0);
    expect(computeSignals({ ...inputs({ refValue: 971 }), history: down }).trendBps).toBeLessThan(0);
  });

  it("out of pool => zero drift", () => {
    const s = computeSignals(inputs({ refValue: 990, inPool: false }));
    expect(s.driftBins).toBe(0);
  });
});
