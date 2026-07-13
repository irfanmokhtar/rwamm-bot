// Responsibility: pure concentrated-liquidity math (Uniswap-v3-style closed form) for the paper
// trader's virtual position over a bin range [pa, pb]. No I/O, no state. Prices are quote-per-base.

export interface Amounts {
  base: number;
  quote: number;
}

/** Value (quote units) held per unit of liquidity L at `price`, given range [pa, pb], pa < pb. */
function valuePerL(price: number, pa: number, pb: number): number {
  const sp = Math.sqrt(Math.min(Math.max(price, pa), pb));
  const spa = Math.sqrt(pa);
  const spb = Math.sqrt(pb);
  // base·price + quote, with base = 1/sp - 1/spb, quote = sp - spa (clamped to range endpoints).
  const base = 1 / sp - 1 / spb;
  const quote = sp - spa;
  return base * price + quote;
}

/** Liquidity L such that a deposit worth `valueUsdc` at `priceEntry` fills range [pa, pb]. */
export function liquidityForDeposit(
  valueUsdc: number,
  priceEntry: number,
  pa: number,
  pb: number,
): number {
  const perL = valuePerL(priceEntry, pa, pb);
  return perL > 0 ? valueUsdc / perL : 0;
}

/** Base/quote amounts held by liquidity L at `price` within range [pa, pb]. */
export function amountsAt(L: number, price: number, pa: number, pb: number): Amounts {
  const sp = Math.sqrt(Math.min(Math.max(price, pa), pb));
  const spa = Math.sqrt(pa);
  const spb = Math.sqrt(pb);
  return {
    base: L * (1 / sp - 1 / spb),
    quote: L * (sp - spa),
  };
}

/** Position value in quote units for liquidity L at `price` within range [pa, pb]. */
export function positionValueUsdc(L: number, price: number, pa: number, pb: number): number {
  const { base, quote } = amountsAt(L, price, pa, pb);
  return base * price + quote;
}
