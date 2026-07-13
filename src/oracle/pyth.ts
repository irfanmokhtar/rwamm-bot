// Responsibility: Pyth equity reference price via Hermes HTTP (Equity.US.MU/USD).
// Note verified in M1: this feed stops publishing after the Friday US close and is ~stale all weekend —
// exactly why the composite falls back to the 24/7 Backpack venue off-hours.

import type { ReferencePriceProvider, ProviderPrice } from "./index.js";

export class PythEquityProvider implements ReferencePriceProvider {
  readonly source = "pyth" as const;

  constructor(
    private readonly hermesUrl: string,
    private readonly feedId: string,
    private readonly timeoutMs = 10_000,
  ) {}

  async getPrice(): Promise<ProviderPrice> {
    const url = `${this.hermesUrl.replace(/\/$/, "")}/v2/updates/price/latest?ids[]=${this.feedId}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new Error(`Hermes HTTP ${res.status}`);
    const body = (await res.json()) as {
      parsed?: Array<{ price: { price: string; conf: string; expo: number; publish_time: number } }>;
    };
    const p = body.parsed?.[0]?.price;
    if (!p) throw new Error("Hermes returned no parsed price");

    const scale = 10 ** p.expo;
    const value = Number(p.price) * scale;
    const conf = Number(p.conf) * scale;
    const timestampMs = p.publish_time * 1000;
    const stalenessSec = Math.max(0, (Date.now() - timestampMs) / 1000);

    return {
      value,
      source: this.source,
      timestampMs,
      stalenessSec,
      confidenceBps: value > 0 ? (conf / value) * 10_000 : Number.POSITIVE_INFINITY,
    };
  }
}
