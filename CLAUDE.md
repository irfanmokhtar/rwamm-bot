# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`rwamm` — a Meteora DLMM liquidity-management bot for Backpack/Sunrise **tokenized equities** (canonical asset: MU/USDC). It runs a tick loop that reads price + pool + calendar state, runs a pure decision engine, and (depending on mode) observes, paper-trades, or executes on-chain.

**The bot ships inert.** Default `executionMode` is `OBSERVE` (no wallet, no transactions). LIVE is triple-gated *and* its on-chain write path (`RealDlmmClient` / `RealTxExecutor`) is unverified — it aborts before signing. Treat LIVE as non-runnable until `docs/verification.md` M4 is complete.

## Commands

```
npm run cli -- <cmd> ...   # dev, runs TS directly via tsx (no build)
rwamm <cmd> ...            # after `npm run build`, uses dist/cli/index.js

npm run build              # tsc -> dist/
npm run typecheck          # tsc --noEmit
npm test                   # vitest run (all)
npm run test:watch         # vitest watch
npx vitest run test/engine.test.ts          # single file
npx vitest run -t "kill switch"             # single test by name
npm run lint               # eslint (flat config, eslint 9)
```

CLI subcommands: `status` (read-only snapshot), `pools <MINT>` (on-chain DLMM pool discovery), `run` (tick loop), `pnl` (per-epoch PnL), `kill [--clear]` (kill switch). All take `--config <path>`. LIVE also needs `--i-understand-live-trading`. Example configs in `configs/*.example.json`.

## Architecture

Pipeline per tick (`src/runtime/index.ts` → `runTick`): **gather** (oracle + pool + calendar) → **signals** → **risk** → **engine (decide)** → **executor** → **persist (ledger)**.

- **`src/engine/index.ts`** — THE PURE DECISION ENGINE. `decide(snapshot, position, risk, config) -> DecisionResult`. No I/O, no clock, no randomness; imports only types + Config. Priority-ordered rules; the first firing rule produces the decision, but **every rule evaluated is recorded in the trace** (`RuleTraceEntry[]`) — that trace is the tuning/audit substrate. Keep it pure (see `test/engine-purity.test.ts`).
- **`src/types/index.ts`** — shared serializable domain contracts (plain data, no methods). Central types: `MarketSnapshot`, `PositionState`, `RiskState`, `Signals`, `Economics`, `DecisionResult`, the `Decision` union (`HOLD | RECENTER | SHIFT_ASYMMETRIC | REDUCE_OFFHOURS | EXIT_TO_STABLE | ENTER | EMERGENCY_EXIT`), `ExecutionResult`.
- **`src/config/schema.ts`** — zod (v3) config schema; `Config` is `z.infer`. All thresholds live here with defaults. `src/config/loader.ts` loads config + `Secrets` (env). Config is the single source of tunable knobs.
- **`src/oracle/`** — reference price. `composite.ts` picks **Pyth primary when Nasdaq is open, Backpack 24/7 off-hours**, computes cross-venue divergence, and tags each price with `offHours`/`fallback`/validity + staleness.
- **`src/pool/`** — Meteora DLMM reads via `@meteora-ag/dlmm` SDK; `mint.ts` does Token-2022 mint-safety inspection. Pool discovery is **on-chain** (`getProgramAccounts` memcmp) — Meteora's public indexer 404s these Sunrise pools, so 24h volume is `n/a` and ranking falls back to TVL.
- **`src/executor/`** — the `Executor` interface + `ObserveExecutor` / `PaperExecutor` / `LiveExecutor`. `gate.ts` is the pure LIVE triple gate. `dlmm-client-real.ts` + `tx-executor-real.ts` are the **unverified** on-chain write path. `keypair.ts` loads the wallet **only** when the gate resolves LIVE.
- **`src/runtime/select-executor.ts`** — chooses the executor from the resolved gate; `makeLive` is a thunk so a denied LIVE never touches the keypair. OBSERVE is the safe fallback.
- **`src/risk/index.ts`** — `RiskTracker` resolves persisted counters (rebalances today, depeg/divergence confirm counts, daily PnL, circuit breaker) into the `RiskState` handed to the pure engine.
- **`src/ledger/index.ts`** — synchronous SQLite (`better-sqlite3`). Tables: `decisions` (rule trace per tick), `epochs`, `fills`, `pnl_snapshots`, `rebalances`, meta. The `decisions` table + `rwamm pnl` are the primary tuning inputs.
- **`src/calendar/`** — DST-correct Nasdaq/NYSE session hours (luxon) + holidays/earnings from `calendar/*.json`.
- **`src/alerts/index.ts`** — Telegram notifier, off by default, wrapped in a `FilterNotifier` (min-level + cooldown dedupe).

## Execution modes

- **OBSERVE** — computes the decision each tick, logs the action it *would* take. No wallet, `applied` always false.
- **PAPER** — virtual position + USDC in SQLite; simulated fills at reference ± `paper.slippageBps`; fees modeled from `paper.assumedFeeAprBps`. Honest per-epoch IL/fees/swap/net.
- **LIVE** — real execution. Requires the triple gate AND the (currently unverified) DLMM write path. Not runnable as shipped.

**LIVE triple gate** (all three, evaluated once at startup; any failure → forced OBSERVE with loud reasons): (1) `executionMode: "LIVE"` in config, (2) `--i-understand-live-trading` CLI flag, (3) env `LIVE_CONFIRMATION_PHRASE` non-empty and equal to `config.liveConfirmationPhrase`. A 3-consecutive-failure circuit breaker flips the executor inert.

**Kill switch** — `rwamm kill` writes `risk.killSwitchFile` (`.KILL`). While present, the engine emits `EMERGENCY_EXIT` every tick (highest-priority rule, independent of data validity). `rwamm kill --clear` removes it.

## Conventions & constraints

- ESM throughout (`"type": "module"`); **imports use `.js` extensions** even for `.ts` sources.
- Node >= 20. TypeScript pinned to the **5.x** line (not TS 7 native); zod pinned to **v3**; `@solana/web3.js` pinned to the **v1** line (DLMM SDK is built on v1 — do **not** upgrade to v2 / `@solana/kit`). See `docs/verification.md` M0 for the full version-lock rationale before bumping any dependency.
- The canonical MU mint is **PINNED** (`MUxEsUKSMACyw5fZf68wxf5FLnZVhtU9CwH8uNNGay1`, Token-2022, 6 decimals). Startup asserts the pinned mint and rejects any other. MU carries live-mutable Token-2022 extensions (PermanentDelegate, PausableConfig, TransferHook, ScaledUiAmountConfig, etc.) — these are read **every tick** and feed the risk module; never assume defaults (e.g. ScaledUiAmount multiplier is read live, not assumed 1).
- Keep the engine pure and additive: new rules append to the priority chain and record a trace entry; new tunables go in `config/schema.ts` with a default.
- `docs/verification.md` is a living log of verified on-chain/oracle/SDK facts — consult it before hardcoding any address, feed id, or SDK behavior. Milestone design specs live in `docs/superpowers/specs/`.

## Secrets / env

`RPC_URL` (use a private RPC), `WALLET_PUBKEY` (OBSERVE/PAPER read-only), `WALLET_KEYPAIR_PATH` (LIVE only), `LIVE_CONFIRMATION_PHRASE`, `TELEGRAM_BOT_TOKEN`. See `.env.example`. The keypair is held only inside the executor, never logged or persisted.
