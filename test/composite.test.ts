import { describe, expect, it } from "vitest";
import {
  CompositeReferencePrice,
  type CompositeOptions,
  type ProviderPrice,
  type ReferencePriceProvider,
} from "../src/oracle/index.js";

const OPTS: CompositeOptions = {
  maxStalenessSec: 30,
  maxOffHoursStalenessSec: 3600,
  maxConfidenceBps: 200,
};

function provider(source: ProviderPrice["source"], px: ProviderPrice | Error): ReferencePriceProvider {
  return {
    source,
    getPrice: async () => {
      if (px instanceof Error) throw px;
      return px;
    },
  };
}

function pythPrice(over: Partial<ProviderPrice> = {}): ProviderPrice {
  return { value: 913, source: "pyth", timestampMs: 1, stalenessSec: 2, confidenceBps: 10, ...over };
}
function backpackPrice(over: Partial<ProviderPrice> = {}): ProviderPrice {
  return { value: 946, source: "backpack", timestampMs: 1, stalenessSec: 2, ...over };
}

describe("CompositeReferencePrice venue divergence", () => {
  it("computes divergence when both venues are usable (intraday)", async () => {
    const c = new CompositeReferencePrice(
      provider("pyth", pythPrice()),
      provider("backpack", backpackPrice()),
      OPTS,
    );
    const { venueDivergenceBps } = await c.getReference(true);
    // |913-946|/929.5 * 1e4 ≈ 355bps
    expect(venueDivergenceBps).toBeGreaterThan(300);
  });

  it("suppresses divergence off-hours when Pyth is stale (frozen at session close)", async () => {
    // Off-hours: Nasdaq closed, Pyth frozen (very stale), Backpack live.
    const c = new CompositeReferencePrice(
      provider("pyth", pythPrice({ stalenessSec: 60_000 })),
      provider("backpack", backpackPrice({ stalenessSec: 5 })),
      OPTS,
    );
    const { reference, venueDivergenceBps } = await c.getReference(false);
    expect(reference.source).toBe("backpack"); // Backpack primary off-hours
    expect(venueDivergenceBps).toBeUndefined(); // no phantom divergence against dead feed
  });

  it("suppresses divergence when Pyth confidence is too wide", async () => {
    const c = new CompositeReferencePrice(
      provider("pyth", pythPrice({ confidenceBps: 5000 })),
      provider("backpack", backpackPrice()),
      OPTS,
    );
    const { venueDivergenceBps } = await c.getReference(true);
    expect(venueDivergenceBps).toBeUndefined();
  });

  it("suppresses divergence when a venue is down", async () => {
    const c = new CompositeReferencePrice(
      provider("pyth", new Error("rpc down")),
      provider("backpack", backpackPrice()),
      OPTS,
    );
    const { venueDivergenceBps } = await c.getReference(true);
    expect(venueDivergenceBps).toBeUndefined();
  });
});
