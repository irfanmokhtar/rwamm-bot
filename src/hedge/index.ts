// Responsibility: v1 STUB ONLY. Perp/hedge leg is out of scope for v1 — interface reserved, nothing imports it.

export interface HedgeProvider {
  /** Target hedge notional (USDC) for a given base exposure. v1: unimplemented. */
  targetHedgeNotional(baseExposure: number): number;
}
