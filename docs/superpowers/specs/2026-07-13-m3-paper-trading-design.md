# M3 — Paper Trading — Design

Status: approved 2026-07-13. Implements PLAN.md milestone **M3 — Paper trading**:
virtual ledger, simulated fills, full PnL accounting, `cli pnl`.

## Goal

Run the existing tick loop with a **virtual** LP position instead of a real on-chain one.
Simulate fills, model fees and impermanent loss honestly, and record honest per-epoch PnL to
SQLite so M5 can tune `offHoursPolicy` from observed PAPER results. Zero transactions, zero wallet.

The pure decision engine is unchanged: it consumes a `PositionState` and emits a `DecisionResult`
regardless of whether that position is real (OBSERVE/LIVE) or virtual (PAPER).

## Non-goals

- No bin-by-bin liquidity distribution simulation. The virtual position is modeled as a single
  concentrated-liquidity range (Uniswap-v3-style closed form) spanning `[lowerBinId, upperBinId]`.
- No perfect fee prediction. Fees are a documented, tunable assumption (see §5). This is the single
  largest approximation in PAPER and is labeled as such in output.
- No LIVE executor and no triple gate (both land in M4). Until M4, `executionMode=LIVE` continues to
  warn and force OBSERVE.

## 1. Module layout

- `src/paper/liquidity.ts` — **pure** concentrated-liquidity math. No I/O, no classes with state.
  Fully unit-testable. Exposes:
  - `liquidityForDeposit(valueUsdc, priceEntry, pa, pb)` → `L`
  - `amountsAt(L, price, pa, pb)` → `{ base, quote }`
  - `positionValueUsdc(L, price, pa, pb)` → number
  where `pa`/`pb` are the range's lower/upper prices (quote per base) and `price` the current price.
- `src/executor/paper.ts` — `PaperExecutor implements Executor`. Owns virtual state; two phases
  `mark()` and `execute()` (§3).
- `src/ledger/index.ts` — extend with epoch/fills/rebalance/pnl-snapshot writes, PnL queries, and
  virtual-USDC balance in `meta` (§6).
- `src/cli/pnl.ts` — `rwamm pnl` report (§7).
- Wiring: `src/runtime/index.ts` (position source + executor selection + mark phase),
  `src/cli/index.ts` and `src/cli/run.ts` (enable PAPER, add `pnl`).

## 2. Position source

Runtime selects the position source by effective mode:

- **OBSERVE** → `reader.getPositionState(owner)` — on-chain, unchanged.
- **PAPER** → `paperExec.mark(pool, reference, nowMs)` — virtual `PositionState`.

`reader.getPoolState()` (real active bin, bin step, active-bin price) is read in **both** modes and
feeds signals/economics as today. Only the *position* differs.

The virtual position is ledger-owned and deterministic: reconstructed from SQLite on startup and
updated only by `PaperExecutor`.

## 3. Two-phase PaperExecutor

Per tick:

```
pool = reader.getPoolState()                       // real bins/price
pos  = paperExec.mark(pool, reference, nowMs)       // PAPER only; passive update
snapshot = build(pool, pos, ...)
decision = decide(snapshot, pos, riskState, config) // engine unchanged
exec = paperExec.execute(decision, snapshot, pos)   // apply action, write ledger
ledger.recordDecision(decision, snapshot, "PAPER")
```

**mark(pool, reference, nowMs)** — no-op if flat (no open epoch): returns an empty
`PositionState` and records nothing. If an epoch is open:
1. Recompute virtual `{ base, quote }` from stored `L` + range at current price via
   `amountsAt` — this is where passive IL appears as price moves.
2. Accrue fees for the elapsed interval when the active bin is within range (§5); add to
   `unclaimedFeesQuoteAmount`.
3. Return the `PositionState` (`inPool`, `range`, amounts, unclaimed fees, `epochId`).
   `offHoursMode` is overlaid by the runtime, as today.

`mark` mutates in-memory virtual state and persists accrued fees; it does **not** open/close epochs
or write fills.

**execute(decision, snapshot, pos)** applies the decision:

| Decision | Action |
|---|---|
| `HOLD` | nothing; `applied=false`. |
| `ENTER` | open epoch: deploy `min(virtualUsdc, initialUsdc·sizeFraction)` at `target.range`; compute `L` at reference price; write buy `fill`(s); record `epochs` row (entry price + entry base/quote). |
| `RECENTER` / `SHIFT_ASYMMETRIC` / `REDUCE_OFFHOURS` | rebalance **within** the epoch: claim fees (→ virtual USDC), tear down current LP to USDC, virtual swap at `reference ± slippageBps`, redeploy at new `target.range`/`sizeFraction`; write `fills`, one `rebalances` row (`from_range`,`to_range`,cost), one `pnl_snapshots` row. |
| `EXIT_TO_STABLE` / `EMERGENCY_EXIT` | close epoch: claim fees, convert entire LP to USDC at `reference ± slippageBps`; set `epochs.closed_ts`/`close_reason`; write final `pnl_snapshots` row + `fills`. |

Virtual swaps: fill price = `reference ± slippageBps`; sign by side. `swap_cost` for a swap of
`notionalUsdc` is `notionalUsdc · slippageBps / 1e4`. `priority_fees = 0` in PAPER.

**Deployed capital / `sizeFraction`.** ENTER deploys `initialUsdc · sizeFraction` from virtual USDC
(capped at available). On rebalance the capital base is the epoch's current total value after
teardown + fee claim (`LPvalue + fees + any idle epoch USDC`); redeploy `capital · sizeFraction`
into the new range and keep the remainder `capital · (1 − sizeFraction)` as idle virtual USDC. So
`REDUCE_OFFHOURS` (`sizeFraction≈0.25`) parks ~75% in USDC; a later `RECENTER`/re-widen
(`sizeFraction=1`) redeploys it. `sizeFraction=0` degenerates to an epoch close.

## 4. Concentrated-liquidity model

Range prices from bin ids using the pool's price/bin relation (`price(binId)` derived from
`activeBinId`/`activeBinPrice`/`binStep`). With `L` and current price `p`, `pa < pb`:

- `p ≤ pa`: `base = L·(1/√pa − 1/√pb)`, `quote = 0`
- `p ≥ pb`: `base = 0`, `quote = L·(√pb − √pa)`
- `pa < p < pb`: `base = L·(1/√p − 1/√pb)`, `quote = L·(√p − √pa)`

`value = base·p + quote`. At ENTER, `L` is solved from the deployed USDC value at the entry price
(closed form, inverse of the above). This yields honest passive IL as the active bin drifts.

## 5. Fee model

New config: `paper.assumedFeeAprBps` (nonnegative int, default `5000` = 50% APR). Clearly an
assumption; surfaced in `cli pnl` output with an "ASSUMED" tag.

Per `mark`, when active bin within `[lowerBinId, upperBinId]`:

```
dFee = positionValueUsdc · (assumedFeeAprBps / 1e4) · (dtSec / SECONDS_PER_YEAR)
```

`SECONDS_PER_YEAR = 365 · 24 · 3600`. `dtSec` = elapsed since last mark (clamped ≥ 0). Out of range
→ no accrual. Fees credited entirely as quote (USDC-equivalent); `unclaimedFeesBaseAmount` stays 0
(documented simplification). Fees are "claimed" (moved to virtual USDC) at each rebalance and at
epoch close.

## 6. Ledger extensions

Reuse existing tables (`epochs`, `fills`, `pnl_snapshots`, `rebalances`, `meta`). Add methods:

- `openEpoch({ ts, entryPrice, entryBase, entryQuote })` → `epochId`
- `closeEpoch(epochId, { ts, reason })`
- `openEpochRow()` → current open epoch or undefined (startup reconstruction)
- `recordFill({ ts, epoch, mode, side, qty, price, slippageBps, feeUsdc })`
- `recordRebalance({ ts, epoch, fromRange, toRange, costEst, costActual })`
- `recordPnlSnapshot({ ts, epoch, feesClaimed, ilRealized, swapCosts, priorityFees, net })`
- `virtualUsdc()` / `setVirtualUsdc(x)` — via `meta` key `paper_usdc` (initialized to
  `paper.initialUsdc` on first PAPER run).
- `pnlByEpoch()` — per-epoch aggregate rows for `cli pnl`.

PnL per snapshot, baseline = epoch entry:
- `fees_claimed` — cumulative fees claimed in epoch.
- `il_realized = LPvalue(now) − (entryBase·price + entryQuote)`.
- `swap_costs` — cumulative virtual swap slippage cost in epoch.
- `priority_fees = 0`.
- `net = fees_claimed + il_realized − swap_costs − priority_fees`.

**Known limitation (label blur across rebalances).** The IL baseline stays the epoch entry per
PLAN §9. After a RECENTER redeploys claimed fees + directional gains as new liquidity, the
`fees_claimed` vs `il_realized` *split* in later snapshots conflates reinvested-fee growth with
divergence loss. `net` remains sound (cash conservation is unit-tested in §10); only the per-component
attribution within a multi-rebalance epoch is approximate. Acceptable for M3 (net PnL drives M5
policy tuning); revisit if per-component attribution is needed.

## 7. `cli pnl`

`rwamm pnl --config <path>`: read-only. Per-epoch rows:

```
epoch  opened            closed/OPEN       entry_px   fees     IL       swap    net
```

Footer: cumulative net across epochs, current virtual USDC balance, and current open-position
value (if any). Header note: fees are ASSUMED at `assumedFeeAprBps`.

## 8. Persistence / restart

- Virtual USDC balance in `meta.paper_usdc`.
- Open epoch reconstructed from `epochs WHERE closed_ts IS NULL` (at most one) on startup; `L`,
  range, and last-mark timestamp recomputed from the epoch row + config. Restart-safe.

## 9. Runtime / CLI wiring

- `buildContext`: choose executor by effective mode — `OBSERVE→ObserveExecutor`,
  `PAPER→PaperExecutor(ledger, config)`. `LIVE` still warns + forces OBSERVE until M4.
- `runTick`: when mode is PAPER, source position via `paperExec.mark(...)` instead of the chain
  reader; otherwise unchanged. The `offHoursMode` overlay and fee-economics computation stay.
- `cli/run.ts`: drop the "PAPER arrives in M3" warning for PAPER; keep it for LIVE.
- `cli/index.ts`: route `pnl` to `runPnl(...)`; keep `kill` as later-milestone stub.

## 10. Tests (TDD)

- `test/paper-liquidity.test.ts` — closed-form invariants: all-base below range, all-quote above
  range, in-range split, `value` continuity across boundaries, `L` round-trip
  (`liquidityForDeposit` then `positionValueUsdc` returns the deposit at entry price), IL sign
  (value < hold when price leaves entry).
- `test/paper-executor.test.ts` — ENTER → mark(price move) → RECENTER → EXIT sequence on a mock
  ledger/pool; assert fills written, epoch opened/closed, PnL signs, virtual-USDC conservation
  (USDC out + LP value + fees ≈ USDC in, minus swap costs).
- `test/ledger-pnl.test.ts` — snapshot/rebalance/epoch write + `pnlByEpoch` round-trip against a
  temp SQLite file.

## 11. Acceptance (PLAN M3)

Virtual ledger + simulated fills + full PnL accounting present; `rwamm run` in PAPER writes fills /
epochs / pnl snapshots per action; `rwamm pnl` prints per-epoch rows + cumulative footer;
`typecheck`, `lint`, `test` green.
