# Design: Backpack off-hours reference from live book mid

Date: 2026-07-14
Status: Approved, ready for implementation

## Problem

The composite oracle's off-hours reference comes from `BackpackExchangeProvider`
(`src/oracle/backpack.ts`), which reads `lastPrice` from the ticker and derives
`stalenessSec` from the **age of the last executed trade**. On the Backpack CEX,
the three Open tokenized equities (MU, SPCX, SNDK) have near-dead trade tapes —
6–16 trades/24h, last trade routinely 10–15h old — while their **orderbooks quote
live 24/7** (~$40–50k depth per side, 21–30 bps spread; market makers reprice
continuously).

Consequence in the 28h OBSERVE shadow run (ledger `data/MU.sqlite`): off-hours the
last-trade age exceeds `maxOffHoursStalenessSec` (4h) → `usableBackpack` false →
oracle falls to Pyth → the Pyth equity feed is frozen at session close → its
staleness climbs past the limit → snapshot invalid → **EXIT_TO_STABLE every tick**
(947 of 4166 decisions). Meanwhile the on-chain DLMM pool moved ~3.8% overnight —
real price discovery was happening, just not on the Backpack trade tape.

Measured 2026-07-14 ~05:52 UTC (off-hours): MU last-trade price 932.17 (14.4h old)
vs **live book mid 956.63** vs on-chain pool 950.65 vs Pyth frozen-close 937.34.
The book mid tracks the pool within ~0.6%; last-trade and frozen-Pyth are ~20 pts
stale. The provider reads the dead fields.

"Sunrise 24/7 trading" is true — it refers to the on-chain DLMM market. What is
not 24/7 is *executed volume on the Backpack CEX orderbook*.

## Approach

Rewrite `backpack.ts` to derive the reference from the **live orderbook mid**
(`/api/v1/depth`) instead of `lastPrice` + trade age. Robustness against a
thin-book manipulation (fake quote skews the mid) is enforced by explicit
**structural guards**, not by baking smoothing into the value and not by a
cross-venue sanity band.

Rejected alternatives:
- **Pool cross-check** (reject mid if it deviates from the DLMM pool): circular.
  The reference exists to be an *independent* check on the pool; sanity-checking
  it against the pool destroys that independence.
- **Pyth-close sanity band**: re-introduces the frozen-anchor trap. A real
  overnight move (measured 3.8%, and an earnings gap could be far larger) would
  falsely trip a band against the frozen session close — the exact failure we are
  fixing.

## Design

### 1. Value + fetch (`src/oracle/backpack.ts`)

`getPrice()` makes **one** request to `/api/v1/depth?symbol=<symbol>` (the
`/trades` call is removed entirely — last-trade age was the bug):

- Parse `bids` / `asks`, each an array of `[price, qty]` string tuples.
- `bestBid = max(bid price)`, `bestAsk = min(ask price)`, `mid = (bestBid + bestAsk)/2`.
- Return `{ value: mid, source: "backpack", timestampMs: Date.now(), stalenessSec: 0 }`.

The book is live as of the fetch, so `stalenessSec` is 0 — there is no meaningful
recency gradient for a quote book (no quote timestamp is exposed). The provider
contract stays binary (per `ReferencePriceProvider`): return a fresh mid, or
**throw**. The composite already tolerates a throw and falls back.

### 2. Guards (throw on failure, in `backpack.ts`)

Evaluated after parsing; the first failing guard throws with a descriptive message.

| Guard | Rule | Default |
|---|---|---|
| Empty / crossed | no bids or no asks, or `bestBid >= bestAsk` | always on |
| Spread | `(bestAsk − bestBid) / mid * 10_000 > maxSpreadBps` | 200 bps |
| Near-mid depth | throw if **either** side's near-mid notional `< minDepthUsdc`, where a side's notional = Σ (`price*qty`) of bids within `depthBandBps` **below** mid (bid side) / asks within `depthBandBps` **above** mid (ask side) | $5,000 / 500 bps |

Healthy measured values (all 3 symbols): spread 21–30 bps, per-side depth
~$40–50k. Defaults sit ~7–10× off healthy, so ordinary thin-book widening never
false-rejects, while a gutted or dust-only book throws → composite falls to Pyth →
staleness escalates → exit. That escalation is now *correct*: a genuinely broken
book plus a frozen Pyth means we truly have no price.

Depth is summed only within `depthBandBps` of the mid so that far-away junk quotes
cannot inflate the depth measurement — the guard asks "is there real liquidity
*near* the price."

### 3. Config (`src/config/schema.ts`, `BackpackSchema`)

Three new optional, defaulted knobs (tunable per-symbol):

```
maxSpreadBps:  z.number().positive().default(200)
minDepthUsdc:  z.number().positive().default(5_000)
depthBandBps:  z.number().positive().default(500)
```

`BackpackExchangeProvider`'s constructor gains these (with the same defaults) so
it can be unit-tested without a full config, and `runtime/index.ts` passes them
from `config.oracle.backpack`.

### 4. Unchanged by design

- **`composite.ts`** — untouched. `usableBackpack` sees `stalenessSec: 0` → usable
  whenever the provider returns; a throw → `undefined` → fallback. The
  divergence gate (commit `85fda79`) now compares book-mid vs Pyth, which is more
  meaningful than trade-tape vs Pyth.
- **runtime validity** (`value > 0 && stalenessSec <= staleLimit`) — untouched.
  `maxOffHoursStalenessSec` now correctly governs only how long to tolerate a
  frozen Pyth when Backpack is *also* down (book broken).

## Testing (TDD)

New `test/backpack.test.ts`, mocking `fetch`:

1. Healthy book → returns mid `(bestBid+bestAsk)/2`, `source: "backpack"`,
   `stalenessSec: 0`.
2. Only `/api/v1/depth` is fetched — no `/trades` call.
3. Empty book (no bids or no asks) → throws.
4. Crossed book (`bestBid >= bestAsk`) → throws.
5. Spread wider than `maxSpreadBps` → throws.
6. Near-mid depth below `minDepthUsdc` (dust quotes, or all real depth outside
   `depthBandBps`) → throws.
7. Depth-band math: liquidity just inside the band counts, just outside does not.
8. HTTP non-200 → throws.

Existing `test/composite.test.ts` and the full suite must stay green.

## Scope

One file rewritten (`src/oracle/backpack.ts`), 3 config lines + constructor
wiring, one new test file. `composite.ts` untouched.
