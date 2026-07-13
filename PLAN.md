# PLAN.md — Meteora DLMM Liquidity Management Bot for Backpack/Sunrise Tokenized Equities

**Target:** MU/USDC on a Meteora DLMM pool (Solana mainnet). Ticker-agnostic by config — SPCX/SNDK are a config file away, one ticker per process.

**Prime directive:** every line of the live execution path is written in this build, but the bot ships inert. `EXECUTION_MODE=OBSERVE` is the default; LIVE requires a triple gate (config value + CLI flag + env confirmation phrase). No real transaction is executed, simulated against mainnet, or dry-run during development.

---

## 1. Architecture Diagram

```
                                   ┌──────────────────────────────────────────┐
                                   │                 CLI (src/cli)            │
                                   │  run · status · pnl · kill · pools      │
                                   └───────┬──────────────────────────┬───────┘
                                           │                          │
                                    ┌──────▼──────┐            ┌──────▼──────┐
                                    │   Config    │            │   Ledger    │
                                    │ (zod schema │            │  (SQLite)   │
                                    │  + loader)  │            │ read paths  │
                                    └──────┬──────┘            └─────────────┘
                                           │ validated Config
                     ┌─────────────────────▼─────────────────────────┐
                     │              Runtime tick loop                │
                     │        (node-cron / interval, default 20s)    │
                     └──┬───────────┬───────────┬───────────┬────────┘
                        │           │           │           │
        ┌───────────────▼──┐  ┌─────▼─────┐ ┌───▼───────┐ ┌─▼──────────────┐
        │      Oracle      │  │   Pool    │ │ Calendar  │ │  Position/     │
        │ ┌──────────────┐ │  │  Meteora  │ │ ET hours, │ │  Ledger state  │
        │ │ PythEquity   │ │  │  DLMM     │ │ NYSE      │ │  (last rebal,  │
        │ │ Provider     │ │  │  reader   │ │ holidays, │ │  epoch, counts)│
        │ └──────┬───────┘ │  │ (Token-   │ │ earnings  │ └─┬──────────────┘
        │ ┌──────▼───────┐ │  │  2022     │ │ JSON      │   │
        │ │ Backpack     │ │  │  aware)   │ └───┬───────┘   │
        │ │ Exchange     │ │  └─────┬─────┘     │           │
        │ │ Provider     │ │        │           │           │
        │ └──────┬───────┘ │        │           │           │
        │ ┌──────▼───────┐ │        │           │           │
        │ │ Composite    │ │        │           │           │
        │ │ Reference    │ │        │           │           │
        │ │ Price        │ │        │           │           │
        │ └──────────────┘ │        │           │           │
        └────────┬─────────┘        │           │           │
                 │                  │           │           │
                 └─────────┬────────┴─────┬─────┴───────────┘
                           │              │
                    ┌──────▼──────────────▼──────┐
                    │         Signals            │
                    │ spread bps · drift-in-bins │
                    │ volatility · trend (EMA)   │
                    │ venue divergence bps       │
                    └──────────────┬─────────────┘
                                   │ MarketSnapshot
                    ┌──────────────▼─────────────┐
                    │       Risk pre-checks      │
                    │ kill switch · depeg ·      │
                    │ divergence · limits ·      │
                    │ circuit breaker state      │
                    └──────────────┬─────────────┘
                                   │ RiskState
                    ┌──────────────▼─────────────┐
                    │      Decision Engine       │   PURE FUNCTION
                    │ (MarketSnapshot,           │   no I/O, no clock,
                    │  PositionState, RiskState, │   no randomness
                    │  Config) -> Decision       │
                    └──────────────┬─────────────┘
                                   │ Decision (+ full input snapshot)
              ┌────────────────────┼────────────────────┐
              │                    │                    │
       ┌──────▼──────┐      ┌──────▼──────┐      ┌──────▼──────┐
       │  Observe    │      │   Paper     │      │    Live     │
       │  Executor   │      │  Executor   │      │  Executor   │
       │ (log only)  │      │ (virtual    │      │ (DLMM SDK,  │
       │             │      │  fills)     │      │ TRIPLE-GATED│
       └──────┬──────┘      └──────┬──────┘      └──────┬──────┘
              │                    │                    │
              └─────────┬──────────┴──────────┬─────────┘
                        │                     │
                 ┌──────▼──────┐       ┌──────▼──────┐
                 │   Ledger    │       │   Alerts    │
                 │  (SQLite)   │       │ (Telegram,  │
                 │ decisions · │       │  flagged,   │
                 │ fills · PnL │       │  off by     │
                 │ · rebalance │       │  default)   │
                 └─────────────┘       └─────────────┘
```

## 2. Module Dependency Graph

Arrows point at dependencies. `types/` (shared interfaces: MarketSnapshot, PositionState, Decision, Config types) is depended on by everything and omitted for readability.

```
cli ────────────► config
cli ────────────► runtime (run) · ledger (status/pnl) · risk (kill) · pool (pools)

runtime ────────► oracle · pool · signals · calendar · risk · engine · executor · ledger · alerts · config

oracle ─────────► (HTTP/WS clients only; no internal deps)
pool ───────────► @meteora-ag/dlmm · @solana/web3.js · @solana/spl-token (Token-2022)
signals ────────► (pure; consumes oracle + pool outputs as values)
calendar ───────► luxon · static JSON (holidays, earnings)
engine ─────────► NOTHING but types.  Pure. Unit-testable. Replayable.
risk ───────────► ledger (read counters) · fs (.KILL check)
executor ───────► pool (write paths, LIVE only) · ledger · alerts
ledger ─────────► better-sqlite3
alerts ─────────► (HTTP client only)
hedge ──────────► stub: interface + README, nothing imports it
```

Hard rules enforced by convention and lint:
- `engine/` imports zero I/O modules. Its only inputs are plain objects.
- `executor/live.ts` is the only file that ever touches a keypair, and only after the triple gate.
- `oracle/`, `pool/`, `calendar/` never import `engine/` or `executor/` (data flows one way).

## 3. Data Flow (one tick)

1. **Gather** (parallel, each with its own timeout):
   - Oracle: Pyth Hermes HTTP price for the underlying equity feed; Backpack Exchange price for the tokenized asset (REST poll or last WS tick). CompositeReferencePrice picks primary by market state (see §5), computes staleness, confidence, `venueDivergenceBps`, `offHours` flag.
   - Pool: active bin ID + price, bin step, our position (bin range, amounts, unclaimed fees), pool liquidity around active bin.
   - Calendar: market open/closed (ET, DST-correct), holiday state, minutes-to-close/open, catalyst window state from earnings JSON.
   - Ledger: last rebalance time, rebalances today, position epoch, daily PnL, circuit-breaker counters.
2. **Derive signals**: reference↔pool spread (bps), drift from range center (bins and % of half-width), rolling volatility, EMA trend, venue divergence.
3. **Assemble `MarketSnapshot`** — a plain serializable object. Any fetch failure or staleness beyond `maxReferenceStalenessSec` marks the snapshot invalid (engine will HOLD + warn; repeated invalid ticks escalate per policy).
4. **Risk pre-check** produces `RiskState` (kill switch, depeg confirm counters, divergence confirm counters, limits, breaker state).
5. **Engine** (pure): `(MarketSnapshot, PositionState, RiskState, Config) -> Decision` with reason string and full rule trace.
6. **Executor** (mode-selected at startup):
   - Observe: no-op, decision logged with `wouldHaveDone` detail.
   - Paper: virtual fills at reference price ± `paperSlippageBps`, virtual ledger updated, PnL accounted.
   - Live: real transactions via DLMM SDK (only reachable when all three gates passed at startup).
7. **Persist**: every decision — including HOLD — written to SQLite with the full input snapshot (JSON column) for later threshold tuning and replay.
8. **Alert** (if enabled and decision/risk event warrants it).

Replay property: because the engine is pure and every snapshot is persisted, `snapshot rows × engine` can be re-run offline with different thresholds. This is the tuning workflow the README will document.

## 4. Config Schema (zod, complete)

Secrets never live in config files: `WALLET_KEYPAIR_PATH`, `LIVE_CONFIRMATION_PHRASE`, `TELEGRAM_BOT_TOKEN`, `RPC_URL` (optional override) are env-only. Config below is the JSON file (`configs/mu.observe.json` etc.), validated by zod with `.strict()` at every level — unknown keys are errors.

```ts
const ConfigSchema = z.object({
  ticker: z.string().min(1),                          // "MU"
  executionMode: z.enum(["OBSERVE", "PAPER", "LIVE"]).default("OBSERVE"),
  liveConfirmationPhrase: z.string().optional(),      // LIVE gate #3 must match env LIVE_CONFIRMATION_PHRASE

  rpc: z.object({
    url: z.string().url().default("https://api.mainnet-beta.solana.com"), // env RPC_URL overrides
    commitment: z.enum(["processed", "confirmed", "finalized"]).default("confirmed"),
    requestTimeoutMs: z.number().int().positive().default(10_000),
  }),

  wallet: z.object({
    pubkey: z.string().optional(),                    // OBSERVE/PAPER: optional read-only pubkey
    // keypair path is env-only (WALLET_KEYPAIR_PATH), read only when mode === LIVE
  }),

  mint: z.object({
    address: z.string(),                              // pinned canonical Sunrise/Backpack mint — verified in M1
    tokenProgram: z.literal("token-2022"),
    decimals: z.number().int().nonnegative(),
    pinnedExtensions: z.array(z.string()),            // extension set recorded at pin time; startup asserts match
  }),

  pool: z.object({
    address: z.string(),                              // Meteora DLMM pool, user-supplied
    quoteMint: z.string(),                            // canonical USDC mint
    quoteDecimals: z.number().int().default(6),
  }),

  oracle: z.object({
    pyth: z.object({
      hermesUrl: z.string().url().default("https://hermes.pyth.network"),
      feedId: z.string().optional(),                  // Equity.US.MU/USD hex id — existence verified in M1
      maxConfidenceBps: z.number().positive().default(50),
    }),
    backpack: z.object({
      restUrl: z.string().url().default("https://api.backpack.exchange"),
      wsUrl: z.string().url().default("wss://ws.backpack.exchange"),
      symbol: z.string(),                             // e.g. tokenized-MU spot symbol, verified in M1
      useWebsocket: z.boolean().default(false),       // REST polling default; WS optional
    }),
    maxReferenceStalenessSec: z.number().positive().default(30),
    staleTicksToExit: z.number().int().positive().default(15), // repeated staleness escalates to EXIT_TO_STABLE
  }),

  engine: z.object({
    tickIntervalSec: z.number().positive().default(20),
    rangeHalfWidthBins: z.number().int().positive().default(20),
    recenterThresholdFrac: z.number().min(0).max(1).default(0.6),  // of range half-width
    rebalanceCooldownSec: z.number().nonnegative().default(900),
    enterCooldownSec: z.number().nonnegative().default(300),
    trendWindowSec: z.number().positive().default(1800),
    trendThresholdBps: z.number().positive().default(25),          // EMA slope trigger for SHIFT_ASYMMETRIC
    asymmetryBins: z.number().int().nonnegative().default(6),
    catalystExitHours: z.number().positive().default(24),
    offHoursPolicy: z.enum(["exit", "reduce", "hold"]).default("reduce"),
    offHoursSizeFraction: z.number().min(0).max(1).default(0.25),
    offHoursRangeMultiplier: z.number().min(1).default(2),
    feeEstimateWindowSec: z.number().positive().default(3600),     // trailing window for expectedFees estimate
    expectedFeePeriodSec: z.number().positive().default(3600),     // horizon for the cost-benefit gate
  }),

  risk: z.object({
    depegExitBps: z.number().positive().default(150),
    depegConfirmTicks: z.number().int().positive().default(3),
    maxVenueDivergenceBps: z.number().positive().default(100),
    venueDivergenceConfirmTicks: z.number().int().positive().default(5),
    maxRebalancesPerDay: z.number().int().positive().default(6),
    maxPositionNotionalUsdc: z.number().positive(),
    maxSlippageBps: z.number().positive().default(30),
    dailyLossLimitUsdc: z.number().positive(),
    circuitBreakerFailures: z.number().int().positive().default(3),
    killSwitchFile: z.string().default(".KILL"),
  }),

  execution: z.object({
    priorityFeeMicroLamports: z.number().int().nonnegative().default(50_000),
    priorityFeeMode: z.enum(["fixed", "recent-median"]).default("recent-median"),
    maxRetries: z.number().int().nonnegative().default(3),
    retryBackoffMs: z.number().int().positive().default(2_000),
    confirmTimeoutMs: z.number().int().positive().default(60_000),
  }),

  paper: z.object({
    slippageBps: z.number().nonnegative().default(10),  // virtual fill = reference ± this
    initialUsdc: z.number().positive().default(10_000),
  }),

  ledger: z.object({
    dbPath: z.string().default("./data/{ticker}.sqlite"),
  }),

  alerts: z.object({
    telegramEnabled: z.boolean().default(false),        // token from env TELEGRAM_BOT_TOKEN
    telegramChatId: z.string().optional(),
    minLevel: z.enum(["info", "warn", "critical"]).default("warn"),
  }),

  logging: z.object({
    level: z.enum(["debug", "info", "warn", "error"]).default("info"),
    redactAddresses: z.boolean().default(true),         // show first4…last4 only
  }),
}).strict();
```

Example configs shipped: `configs/mu.observe.example.json`, `configs/spcx.observe.example.json` (mint/pool/symbol/feedId fields present but marked `FILL_ME` where M1 verification is required).

## 5. Oracle / Composite Reference Price

`ReferencePriceProvider` interface: `getPrice(): Promise<ReferencePrice>` where `ReferencePrice = { value, source: "pyth" | "backpack", timestamp, stalenessSec, confidenceBps? }`.

Selection logic (CompositeReferencePrice):
- **Market open** (per calendar): primary Pyth equity feed; if feed missing/stale/over-confidence-cap → fall back to Backpack, flag `fallback=true`.
- **Market closed** (nights/weekends/holidays): primary Backpack 24/7 tokenized-equity price, tagged `offHours=true` — engine treats it as a softer anchor (reduce/exit policies, wider ranges), because Nasdaq reopen can gap away from it.
- When both sources available, compute and persist `venueDivergenceBps = |pyth − backpack| / mid × 10⁴` every tick. Sustained divergence beyond `maxVenueDivergenceBps` for confirm ticks → EMERGENCY_EXIT path via risk module.
- Staleness beyond `maxReferenceStalenessSec` → tick invalid → HOLD + warning; `staleTicksToExit` consecutive invalid ticks → EXIT_TO_STABLE.
- Which source was used is recorded on every persisted snapshot.

**M1 verification tasks (documented in `docs/verification.md` as findings):** confirm the Pyth `Equity.US.MU/USD` feed id exists on Hermes and is actively published (and its publish schedule off-hours); confirm Backpack Exchange's spot symbol for tokenized MU and its public API endpoints; confirm the canonical Sunrise/Backpack MU mint address from official Sunrise/Backpack sources and record its Token-2022 extension set into `mint.pinnedExtensions`.

## 6. Decision Engine

Pure function; enum `Decision`: `HOLD | RECENTER | SHIFT_ASYMMETRIC | REDUCE_OFFHOURS | EXIT_TO_STABLE | ENTER | EMERGENCY_EXIT`. One decision per tick, with `reason` and a machine-readable rule trace. Priority order (first match wins):

1. **EMERGENCY_EXIT** — spread > `depegExitBps` for `depegConfirmTicks`; or Pyth confidence > `maxConfidenceBps`; or venue divergence > `maxVenueDivergenceBps` for confirm ticks; or kill-switch file exists (checked every tick).
2. **EXIT_TO_STABLE** — inside `catalystExitHours` of an earnings/calendar event; or `offHoursPolicy=exit` and market closed (includes exiting at Friday close before the weekend); or daily loss limit breached; or rebalances/day limit exceeded; or staleness escalation.
3. **REDUCE_OFFHOURS** — `offHoursPolicy=reduce` and market just closed → shrink to `offHoursSizeFraction`, widen range by `offHoursRangeMultiplier`; reversed (scale back up) on market open.
4. **ENTER** — out of pool, market open (or off-hours with policy=reduce), no catalyst window, spread normal, enter-cooldown elapsed.
5. **RECENTER** — drift > `recenterThresholdFrac` of half-width AND cooldown elapsed AND cost-benefit gate: `expectedFeesNextPeriod(newRange) − rebalanceCost > 0`, where `rebalanceCost = swapFee + slippage + priorityFee` and expected fees come from the trailing fee-accrual rate. Gate failure → HOLD with the arithmetic logged.
6. **SHIFT_ASYMMETRIC** — sustained EMA trend beyond `trendThresholdBps` → recenter biased `asymmetryBins` toward the trend (same cooldown + cost gate).
7. **HOLD** — default; also the forced output for invalid snapshots.

Every decision including HOLD persists with full input snapshot.

## 7. Executors

`Executor` interface: `execute(decision, snapshot, position): Promise<ExecutionResult>`.
- **ObserveExecutor** — logs the fully-resolved action it would have taken (amounts, bin ranges, estimated costs). Zero transactions, zero wallet needed.
- **PaperExecutor** — virtual fills at composite reference ± `paper.slippageBps`; maintains virtual position + USDC balance in SQLite; identical PnL accounting to live.
- **LiveExecutor** — remove/claim/swap/add via `@meteora-ag/dlmm`, Token-2022-aware token accounts, priority fees, bounded retries, slippage caps (abort > `maxSlippageBps`). Written completely, unit-tested against mocked `Connection`/SDK only. **Never invoked during this build.**

**Triple gate** (evaluated once at startup, result immutable for process lifetime):
1. `executionMode === "LIVE"` in config,
2. `--i-understand-live-trading` CLI flag present,
3. env `LIVE_CONFIRMATION_PHRASE` non-empty and equal to `config.liveConfirmationPhrase`.

Any gate fails → mode forced to OBSERVE with a loud, repeated warning (log + optional alert). A unit test asserts LiveExecutor is unreachable under every 7 non-passing gate combinations.

**Circuit breaker:** 3 consecutive failed LIVE transactions → executor swaps itself to Observe for the rest of the process, critical alert.

## 8. Risk Module

- Kill switch: `.KILL` file or `cli kill` → EXIT_TO_STABLE in PAPER/LIVE; in OBSERVE, logs the would-be exit and keeps observing.
- Limits: max rebalances/day (breach → EXIT_TO_STABLE + alert), max position notional (USDC), max slippage/swap, daily loss limit.
- Depeg + venue-divergence detectors with confirm-tick counters (state kept across ticks in risk module, not the pure engine — engine receives resolved counters in RiskState).
- Mint safety at startup: configured mint must equal pinned canonical mint; fetch mint account, assert owner = Token-2022 program and extension set equals `pinnedExtensions`; abort on any mismatch.

## 9. Ledger & PnL

SQLite tables:
- `decisions(id, ts, tick_seq, decision, reason, rule_trace, snapshot_json, mode)`
- `virtual_fills(id, ts, epoch, side, qty, price, slippage_bps, fee_usdc)` (PAPER)
- `live_fills(...)` same shape (LIVE, written but unused in this build)
- `epochs(id, opened_ts, closed_ts, entry_price, entry_amounts, close_reason)`
- `pnl_snapshots(id, ts, epoch, fees_claimed, il_realized, swap_costs, priority_fees, net)`
- `rebalances(id, ts, epoch, from_range, to_range, cost_est, cost_actual)`
- `meta(key, value)` — schema version, circuit-breaker counters, daily counters.

PnL is honest and separated per epoch: fees claimed vs IL realized at each rebalance (position value vs hold-the-entry baseline) vs swap costs vs priority fees vs net. `cli pnl` prints per-epoch rows + cumulative footer. Identical code path for PAPER and LIVE ledgers.

## 10. Calendar

- luxon, `America/New_York`, DST-correct; regular session 09:30–16:00 ET. (Half-days included in holiday JSON with early-close times.)
- `calendar/nyse-holidays.json`: real 2026 + 2027 dates, `TODO(annual): refresh` comment.
- `calendar/earnings.json`: `{ "MU": ["2026-06-25", ...], "SPCX": [...] }`, user-maintained; loaded behind a `CatalystSource` interface so an automated fetcher can slot in later without engine changes.

## 11. Security

- Private key: only from env `WALLET_KEYPAIR_PATH` file, loaded only when triple gate passed, held only in LiveExecutor, never logged, never persisted, never in SQLite.
- OBSERVE/PAPER run with `WALLET_PUBKEY` or nothing.
- pino redaction: addresses printed as `Ab3d…9fQx` when `redactAddresses` (default on); serializer strips any field named like key/secret/seed as defense-in-depth.
- All endpoints from env with public defaults; no secrets in config files or repo.

## 12. Tech Stack & Version Verification

TypeScript strict, Node ≥20, ESM (`"type": "module"`, NodeNext resolution). Dependencies: `@meteora-ag/dlmm`, `@solana/web3.js` (version matched to the SDK's peer requirement — checked before install in M0), `@solana/spl-token` (Token-2022), `zod`, `pino`, `node-cron`, `luxon`, `better-sqlite3`. Dev: `vitest`, `eslint` (+boundary rule for engine purity), `tsx`. M0 records the resolved version matrix and the DLMM SDK's Token-2022 support status in `docs/verification.md`.

## 13. What Is Explicitly Out (v1)

No web UI, no Docker, no multi-ticker portfolio logic, no perp hedge (only `src/hedge/` stub: `HedgeProvider` interface + README note), no automated earnings scraping, no LIVE-mode execution of any kind during development.

## 14. Milestones & Acceptance Criteria

- **M0 — Plan + scaffold.** This PLAN.md approved; repo scaffold with module skeletons + one-line responsibility headers; zod config schema + `mu.observe.example.json` + `spcx.observe.example.json`; npm scripts `typecheck`, `test`, `lint`; version matrix verified and recorded.
  *Accept:* `npm run typecheck && npm test` green; PLAN.md approved by you.
- **M1 — Data layer (read-only).** Pyth provider (MU feed existence verified, findings documented), Backpack provider, composite selector; Meteora DLMM pool reader (active bin, bin step, position, fees) against the real MU/USDC pool you supply; `cli pools <MINT>` discovery helper (candidate DLMM pools sorted by TVL, 24h volume); Token-2022 mint inspection + pin assertion.
  *Accept:* `cli status` prints live reference price + source, pool active-bin price, spread bps, venue divergence, bin step, position state — read-only against mainnet RPC.
- **M2 — Engine + calendar + signals (OBSERVE).** Pure engine, unit tests covering every rule, the priority ordering, and all off-hours policy branches on mock snapshots; calendar tests incl. DST boundaries and Friday-close; `cli run` in OBSERVE writes one decision/tick to SQLite.
  *Accept:* all engine branches covered by tests; a 1-hour observe run produces a sane, inspectable decisions log.
- **M3 — Paper trading.** Virtual ledger, simulated fills, full PnL accounting, `cli pnl`.
  *Accept:* scripted scenario test (price ramp + weekend ending in Monday gap, run under `offHoursPolicy=exit` and `=reduce`) produces hand-verifiable PnL splits showing the policy difference.
- **M4 — Live path (written, gated, never run).** LiveExecutor complete (remove/swap/add, Token-2022 handling, priority fees, retries, slippage caps), triple gate, circuit breaker. Mocked-connection unit tests only.
  *Accept:* code review pass + tests proving the executor is unreachable and mode falls back to OBSERVE under every failed-gate combination.
- **M5 — Risk, alerts, ops.** Kill switch, limits, Telegram alerts (flagged), pm2/systemd notes, README with ACTIVATION CHECKLIST: ordered OBSERVE → PAPER (≥2 weeks) → LIVE-small steps, which thresholds to tune from the decisions table and how — with specific guidance on choosing `offHoursPolicy` from observed weekend spread/divergence data (the biggest strategy choice for this asset class).

Stop at the end of each milestone; show a verification summary; wait before continuing.
