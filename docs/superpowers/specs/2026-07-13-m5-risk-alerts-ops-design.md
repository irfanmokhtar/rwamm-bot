# M5 — Risk, Alerts, Ops — Design

Status: approved 2026-07-13. Final milestone. Implements PLAN.md **M5**: kill switch, limits,
Telegram alerts (flagged), pm2/systemd notes, README with ACTIVATION CHECKLIST.

## Context

Most risk machinery already exists (M2 `RiskTracker`: kill-switch file check, depeg + venue-divergence
confirm counters, staleness counter, day counts; the pure engine already consumes the full
`RiskState`). M5 fills the remaining gaps and adds alerting + operator docs. No new engine architecture.

## Gaps M5 closes

1. `RiskState.dailyPnlUsdc` is hardcoded `0` — wire it from the M3 PnL ledger.
2. `risk.maxPositionNotionalUsdc` is unenforced — add a pure engine exit rule.
3. `rwamm kill` is a stub — implement create/clear of the kill-switch file.
4. No alert delivery — add a flagged Telegram notifier + a filtering/dedup wrapper, wired into the
   tick loop and the LiveExecutor alert sink.
5. No operator docs — add `README.md` (ACTIVATION CHECKLIST + threshold tuning + pm2/systemd).

## 1. Daily PnL wiring

`Ledger.dailyRealizedPnl(sinceMs): number` — sum the latest `pnl_snapshots.net` per epoch, over
epochs **active today**: `opened_ts >= sinceMs OR closed_ts >= sinceMs OR closed_ts IS NULL`.

`RiskTracker.update` sets `dailyPnlUsdc = this.ledger.dailyRealizedPnl(startOfEtDayMs(nowMs))`. The
engine's existing daily-loss rule (`dailyPnlUsdc <= -dailyLossLimitUsdc`) then fires.

**Design choice (approved):** realized PnL only. Open-position unrealized IL is *not* marked to market
each tick for the loss limit — that avoids flapping, and open-position risk is already covered by the
depeg / divergence / notional rules. **Known limitation:** an epoch open across midnight contributes
its cumulative (prior-day-inclusive) net; acceptable for a coarse protective rail.

## 2. Notional cap (pure engine rule)

Add to `engine/index.ts`, in the protective-limits block (with daily-loss / rebalances-today), a rule:

```
EXIT_TO_STABLE when risk.positionNotionalUsdc > riskCfg.maxPositionNotionalUsdc
```

Emitted with `sizeFraction: 0`, a rule-trace entry, and a clear reason. Priority: after the
emergency-exit detectors, alongside the other limit breaches. Pure and unit-tested on mock RiskState.

## 3. Kill switch CLI

`src/cli/kill.ts`:
- `writeKillSwitch(path, reason)` — write `{ ts, reason }` (human line) to `path`.
- `clearKillSwitch(path)` — remove `path` if present.
- `runKill(configPath, { clear })` — resolve `config.risk.killSwitchFile`, call the helper, print
  confirmation.

`cli/args.ts` already has no `--clear`; add a `clear` boolean (parse `--clear`). `cli/index.ts` routes
`kill` → `runKill`. The engine already emits `EMERGENCY_EXIT` while the file exists (OBSERVE logs the
would-be exit; PAPER/LIVE act) — no engine change needed.

## 4. Alerts

`src/alerts/index.ts` (currently interface-only):

- `NoopNotifier` — used when `alerts.telegramEnabled === false`. Does nothing.
- `TelegramNotifier(botToken, chatId)` — `notify` POSTs to
  `https://api.telegram.org/bot<token>/sendMessage` with `{ chat_id, text }` via `fetch`. Token from
  env `TELEGRAM_BOT_TOKEN` (never from config/SQLite). Network failure is swallowed + logged (alerts
  must never crash the loop).
- `FilterNotifier(inner, { minLevel, cooldownMs })` — drops messages below `minLevel`
  (`info<warn<critical`) and suppresses a repeat of the **same** `(level,message)` within `cooldownMs`
  (so an active kill switch doesn't alert every tick). Wraps the real notifier.

`buildNotifier(config, secrets, logger)` returns `FilterNotifier(telegramEnabled ? Telegram : Noop)`.

**Wiring:**
- `RuntimeContext` gains `notifier: Notifier`.
- `runTick`: after the decision, if `decision ∈ {EMERGENCY_EXIT, EXIT_TO_STABLE}` → `notifier.notify`
  at `critical`/`warn` with the reason; the loop `await`s but ignores notifier errors.
- `makeLive`'s `alert` sink routes through `notifier.notify` instead of the inline logger.

`notify` is `async` and best-effort; `runTick` must not fail if it throws.

## 5. Ops / README

`README.md` (new), docs only:
- **ACTIVATION CHECKLIST** — ordered: (1) OBSERVE until data looks sane; (2) PAPER ≥ 2 weeks;
  (3) LIVE-small behind the triple gate. Each step: what to watch, go/no-go.
- **Threshold tuning** — how to read `rwamm pnl` + the decisions table to tune `offHoursPolicy`,
  `depegExitBps`, `maxVenueDivergenceBps`, staleness allowances; explicit guidance for choosing
  `offHoursPolicy` from observed weekend spread/divergence.
- **Ops** — pm2 (`pm2 start`) and systemd unit snippets; env vars; kill-switch usage; the LIVE triple
  gate recap and the unverified-DLMM-write blocker (`docs/verification.md`).

## 6. Tests (TDD)

- `test/engine.test.ts` (extend) — notional breach → `EXIT_TO_STABLE`; below cap → unaffected.
- `test/ledger-pnl.test.ts` (extend) — `dailyRealizedPnl` sums active-today epochs, excludes older.
- `test/kill.test.ts` — `writeKillSwitch` then `existsSync`; `clearKillSwitch` removes.
- `test/alerts.test.ts` — `FilterNotifier` drops below `minLevel`, dedups within cooldown, passes after;
  `TelegramNotifier` calls a mocked `fetch` with the right URL/body and swallows failures.
- `test/risk` (extend or new) — `RiskTracker.update` reports ledger `dailyPnlUsdc`.

## 7. Acceptance (PLAN M5)

Kill switch (file + `cli kill`), limits (notional now enforced; daily-loss now fed real PnL), Telegram
alerts flagged off by default, pm2/systemd notes, README ACTIVATION CHECKLIST. `typecheck`/`lint`/`test`
green. This completes the milestone set (M0–M5); the bot still ships inert (OBSERVE default, LIVE
triple-gated and write-unverified).
