// Responsibility: pick the reference by market state (Pyth primary when Nasdaq open, Backpack 24/7 off-hours),
// compute venue divergence when both are live, and tag every reference with offHours/fallback + validity.

import type { ReferencePrice } from "../types/index.js";
import type { ProviderPrice, ReferencePriceProvider } from "./index.js";

export interface CompositeResult {
  reference: ReferencePrice; // the chosen anchor
  pyth: ProviderPrice | undefined;
  backpack: ProviderPrice | undefined;
  venueDivergenceBps: number | undefined; // |pyth - backpack| when both available
}

export interface CompositeOptions {
  maxStalenessSec: number; // intraday tolerance (applies to Pyth)
  maxOffHoursStalenessSec: number; // off-hours tolerance (thin Backpack venue trades sparsely)
  maxConfidenceBps: number;
}

export class CompositeReferencePrice {
  constructor(
    private readonly pyth: ReferencePriceProvider,
    private readonly backpack: ReferencePriceProvider,
    private readonly opts: CompositeOptions,
  ) {}

  private async safe(p: ReferencePriceProvider): Promise<ProviderPrice | undefined> {
    try {
      return await p.getPrice();
    } catch {
      return undefined;
    }
  }

  private usablePyth(px: ProviderPrice | undefined): boolean {
    if (!px) return false;
    if (px.stalenessSec > this.opts.maxStalenessSec) return false;
    if ((px.confidenceBps ?? Number.POSITIVE_INFINITY) > this.opts.maxConfidenceBps) return false;
    return true;
  }

  private usableBackpack(px: ProviderPrice | undefined, marketOpen: boolean): boolean {
    const limit = marketOpen ? this.opts.maxStalenessSec : this.opts.maxOffHoursStalenessSec;
    return !!px && px.stalenessSec <= limit;
  }

  /** Fetch both venues (tolerating a failure) and select the reference for the given market state. */
  async getReference(marketOpen: boolean): Promise<CompositeResult> {
    const [pyth, backpack] = await Promise.all([this.safe(this.pyth), this.safe(this.backpack)]);

    // Only measure divergence when BOTH venues are usable (fresh + confident). Off-hours the Pyth
    // equity feed is frozen at the last session close, so a raw pyth-vs-backpack diff would report a
    // large phantom divergence against a dead feed and trip EMERGENCY_EXIT. Gating on usablePyth
    // (intraday staleness) makes the stale off-hours Pyth ineligible, so divergence stays undefined
    // and the risk confirm counter resets.
    let venueDivergenceBps: number | undefined;
    if (
      this.usablePyth(pyth) &&
      this.usableBackpack(backpack, marketOpen) &&
      pyth!.value > 0 &&
      backpack!.value > 0
    ) {
      const mid = (pyth!.value + backpack!.value) / 2;
      venueDivergenceBps = (Math.abs(pyth!.value - backpack!.value) / mid) * 10_000;
    }

    // Choose primary by market state; fall back to the other venue when the primary is unusable.
    let chosen: ProviderPrice | undefined;
    let fallback = false;
    if (marketOpen) {
      if (this.usablePyth(pyth)) {
        chosen = pyth;
      } else {
        chosen = backpack;
        fallback = true;
      }
    } else {
      if (this.usableBackpack(backpack, marketOpen)) {
        chosen = backpack;
      } else {
        chosen = pyth;
        fallback = true;
      }
    }

    const reference: ReferencePrice = chosen
      ? {
          value: chosen.value,
          source: chosen.source,
          timestampMs: chosen.timestampMs,
          stalenessSec: chosen.stalenessSec,
          offHours: !marketOpen,
          fallback,
          ...(chosen.confidenceBps !== undefined ? { confidenceBps: chosen.confidenceBps } : {}),
        }
      : {
          // both venues down: emit a zero-value, maximally-stale reference so the tick is marked invalid
          value: 0,
          source: marketOpen ? "pyth" : "backpack",
          timestampMs: 0,
          stalenessSec: Number.POSITIVE_INFINITY,
          offHours: !marketOpen,
          fallback: true,
        };

    return { reference, pyth, backpack, venueDivergenceBps };
  }
}
