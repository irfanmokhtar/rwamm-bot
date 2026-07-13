// Responsibility: Backpack Exchange 24/7 reference price for the tokenized equity (e.g. MU.US_USDC).
// Uses the public REST ticker for price + the last trade's timestamp for honest staleness, since a thin
// off-hours book can leave `lastPrice` hours old.

import type { ReferencePriceProvider, ProviderPrice } from "./index.js";

export class BackpackExchangeProvider implements ReferencePriceProvider {
  readonly source = "backpack" as const;

  constructor(
    private readonly restUrl: string,
    private readonly symbol: string,
    private readonly timeoutMs = 10_000,
  ) {}

  private base(): string {
    return this.restUrl.replace(/\/$/, "");
  }

  async getPrice(): Promise<ProviderPrice> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    const tickerRes = await fetch(`${this.base()}/api/v1/ticker?symbol=${this.symbol}`, { signal });
    if (!tickerRes.ok) throw new Error(`Backpack ticker HTTP ${tickerRes.status}`);
    const ticker = (await tickerRes.json()) as { lastPrice?: string };
    const value = Number(ticker.lastPrice);
    if (!Number.isFinite(value) || value <= 0) throw new Error("Backpack lastPrice invalid");

    // Last trade time for real staleness (best-effort; falls back to fetch time).
    let timestampMs = Date.now();
    try {
      const tRes = await fetch(`${this.base()}/api/v1/trades?symbol=${this.symbol}&limit=1`, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (tRes.ok) {
        const trades = (await tRes.json()) as Array<{ timestamp?: number }>;
        const ts = trades[0]?.timestamp;
        if (typeof ts === "number" && ts > 0) timestampMs = ts;
      }
    } catch {
      // keep fetch-time fallback
    }

    return {
      value,
      source: this.source,
      timestampMs,
      stalenessSec: Math.max(0, (Date.now() - timestampMs) / 1000),
    };
  }
}
