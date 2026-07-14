import { afterEach, describe, expect, it, vi } from "vitest";
import { BackpackExchangeProvider } from "../src/oracle/backpack.js";

function depthResponse(bids: [string, string][], asks: [string, string][], status = 200): Response {
  return new Response(JSON.stringify({ bids, asks }), { status });
}

const URL = "https://api.backpack.exchange";
const SYM = "MU.US_USDC";

afterEach(() => vi.unstubAllGlobals());

describe("BackpackExchangeProvider book mid", () => {
  it("returns the orderbook mid with zero staleness", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => depthResponse([["955", "10"], ["954", "20"]], [["957", "10"], ["958", "20"]])),
    );
    const px = await new BackpackExchangeProvider(URL, SYM, 10_000).getPrice();
    expect(px.value).toBe(956); // (955 + 957) / 2
    expect(px.source).toBe("backpack");
    expect(px.stalenessSec).toBe(0);
  });

  it("fetches only the depth endpoint (no trades call)", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      depthResponse([["955", "10"]], [["957", "10"]]),
    );
    vi.stubGlobal("fetch", fetchMock);
    await new BackpackExchangeProvider(URL, SYM, 10_000).getPrice();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0]![0])).toContain("/api/v1/depth");
  });
});

const GUARDS = { maxSpreadBps: 200, minDepthUsdc: 5_000, depthBandBps: 500 };

describe("BackpackExchangeProvider guards", () => {
  const provider = () => new BackpackExchangeProvider(URL, SYM, 10_000, GUARDS);

  it("throws on an empty book (no asks)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => depthResponse([["955", "10"]], [])));
    await expect(provider().getPrice()).rejects.toThrow();
  });

  it("throws on a crossed book (bestBid >= bestAsk)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => depthResponse([["958", "10"]], [["957", "10"]])));
    await expect(provider().getPrice()).rejects.toThrow();
  });

  it("throws when the spread exceeds maxSpreadBps", async () => {
    // mid 925, spread (950-900)/925*1e4 ≈ 540bps > 200; depth is ample.
    vi.stubGlobal("fetch", vi.fn(async () => depthResponse([["900", "100"]], [["950", "100"]])));
    await expect(provider().getPrice()).rejects.toThrow();
  });

  it("throws when near-mid depth is below minDepthUsdc (dust quotes)", async () => {
    // Each side ~ $955 / $957 notional, both under $5,000.
    vi.stubGlobal("fetch", vi.fn(async () => depthResponse([["955", "1"]], [["957", "1"]])));
    await expect(provider().getPrice()).rejects.toThrow();
  });

  it("ignores liquidity outside the depth band (far quotes don't rescue a thin near book)", async () => {
    // Near-mid bid is dust ($955); huge depth sits at 800, outside the 500bps band → excluded → throws.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => depthResponse([["955", "1"], ["800", "1000"]], [["957", "100"]])),
    );
    await expect(provider().getPrice()).rejects.toThrow();
  });

  it("throws on a non-200 response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => depthResponse([["955", "10"]], [["957", "10"]], 503)));
    await expect(provider().getPrice()).rejects.toThrow();
  });

  it("returns the mid when the book is healthy (guards pass)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => depthResponse([["955", "10"], ["954", "20"]], [["957", "10"], ["958", "20"]])),
    );
    const px = await provider().getPrice();
    expect(px.value).toBe(956);
  });
});
