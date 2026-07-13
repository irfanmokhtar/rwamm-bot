// Responsibility: reference-price providers (Pyth equity, Backpack 24/7 venue) behind one interface,
// plus the composite selector that picks primary by market state and computes venue divergence.

import type { ReferencePrice } from "../types/index.js";

// What a provider returns: everything except the composite-assigned flags (offHours/fallback).
export type ProviderPrice = Omit<ReferencePrice, "offHours" | "fallback">;

export interface ReferencePriceProvider {
  readonly source: ReferencePrice["source"];
  /** Fetch the latest price. Throws on failure; the composite tolerates that and may fall back. */
  getPrice(): Promise<ProviderPrice>;
}

export { PythEquityProvider } from "./pyth.js";
export { BackpackExchangeProvider } from "./backpack.js";
export {
  CompositeReferencePrice,
  type CompositeResult,
  type CompositeOptions,
} from "./composite.js";
