// Responsibility: Backpack Exchange 24/7 reference price for the tokenized equity (e.g. MU.US_USDC).
// Uses the live orderbook MID from /api/v1/depth, not lastPrice: the CEX trade tape for these thin
// tokenized-equity books is near-dead (6-16 trades/day, last trade hours old) while market makers
// quote continuously, so the mid is the only live 24/7 signal. The last-trade age is meaningless here.
// A thin book is cheap to skew, so the mid is only trusted when the book passes structural guards
// (uncrossed, spread within bound, real near-mid depth on both sides); otherwise getPrice throws and
// the composite falls back.

import type { ReferencePriceProvider, ProviderPrice } from "./index.js";

type Level = [string, string]; // [price, qty]

export interface BackpackGuards {
  maxSpreadBps: number; // reject if (ask-bid)/mid exceeds this (gutted / one-sided book)
  minDepthUsdc: number; // reject if either side's near-mid notional is below this (dust book)
  depthBandBps: number; // only count liquidity within this band of the mid toward depth
}

const DEFAULT_GUARDS: BackpackGuards = { maxSpreadBps: 200, minDepthUsdc: 5_000, depthBandBps: 500 };

export class BackpackExchangeProvider implements ReferencePriceProvider {
  readonly source = "backpack" as const;
  private readonly guards: BackpackGuards;

  constructor(
    private readonly restUrl: string,
    private readonly symbol: string,
    private readonly timeoutMs = 10_000,
    guards: Partial<BackpackGuards> = {},
  ) {
    this.guards = { ...DEFAULT_GUARDS, ...guards };
  }

  private base(): string {
    return this.restUrl.replace(/\/$/, "");
  }

  async getPrice(): Promise<ProviderPrice> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    const res = await fetch(`${this.base()}/api/v1/depth?symbol=${this.symbol}`, { signal });
    if (!res.ok) throw new Error(`Backpack depth HTTP ${res.status}`);
    const book = (await res.json()) as { bids?: Level[]; asks?: Level[] };

    const bids = book.bids ?? [];
    const asks = book.asks ?? [];
    if (bids.length === 0 || asks.length === 0) throw new Error("Backpack book empty");

    const bestBid = Math.max(...bids.map(([p]) => Number(p)));
    const bestAsk = Math.min(...asks.map(([p]) => Number(p)));
    if (!(bestBid > 0) || !(bestAsk > 0)) throw new Error("Backpack book price invalid");
    if (bestBid >= bestAsk) throw new Error(`Backpack book crossed (${bestBid} >= ${bestAsk})`);

    const mid = (bestBid + bestAsk) / 2;

    const spreadBps = ((bestAsk - bestBid) / mid) * 10_000;
    if (spreadBps > this.guards.maxSpreadBps) {
      throw new Error(`Backpack spread ${spreadBps.toFixed(0)}bps > ${this.guards.maxSpreadBps}bps`);
    }

    // Only liquidity within depthBandBps of the mid counts, so far-away junk quotes can't inflate depth.
    const band = mid * (this.guards.depthBandBps / 10_000);
    const notional = (levels: Level[], keep: (price: number) => boolean): number =>
      levels.reduce((sum, [p, q]) => (keep(Number(p)) ? sum + Number(p) * Number(q) : sum), 0);
    const bidDepth = notional(bids, (p) => p >= mid - band);
    const askDepth = notional(asks, (p) => p <= mid + band);
    if (bidDepth < this.guards.minDepthUsdc || askDepth < this.guards.minDepthUsdc) {
      throw new Error(
        `Backpack near-mid depth too thin (bid $${bidDepth.toFixed(0)}, ask $${askDepth.toFixed(0)}, min $${this.guards.minDepthUsdc})`,
      );
    }

    // Book is live as of this fetch; there is no quote timestamp to age.
    return { value: mid, source: this.source, timestampMs: Date.now(), stalenessSec: 0 };
  }
}
