# rwamm — Meteora DLMM LP bot (tokenized equities)

Liquidity-management bot for Backpack/Sunrise tokenized equities (e.g. MU/USDC) on Meteora DLMM.

**Ships inert.** Default `executionMode` is `OBSERVE` (no wallet, no transactions). PAPER runs a
virtual position with honest PnL. LIVE is **triple-gated** and its on-chain write path is
**unverified** (see [`docs/verification.md`](docs/verification.md)) — it aborts before signing.

## Commands

```
rwamm status  --config <path>              read-only price/pool/position snapshot
rwamm pools   <MINT> --config <path>       discover candidate DLMM pools for a mint
rwamm run     --config <path>              run the tick loop (OBSERVE | PAPER | LIVE-gated)
rwamm pnl     --config <path>              per-epoch PnL report (PAPER/LIVE ledger)
rwamm kill    --config <path> [--clear]    engage / clear the kill switch
```

`npm run cli -- <command> ...` in dev; `rwamm` after `npm run build`.

## Modes

- **OBSERVE** — computes the decision each tick and logs the action it *would* take. No wallet.
- **PAPER** — virtual position + USDC in SQLite; simulated fills at reference ± `paper.slippageBps`;
  fees modeled at `paper.assumedFeeAprBps` (an assumption); honest per-epoch IL/fees/swap/net.
- **LIVE** — real execution. Requires the triple gate (below) AND completing the unverified DLMM
  write path first. Not runnable as shipped.

## ACTIVATION CHECKLIST

Do these **in order**. Do not skip a stage.

### 1. OBSERVE — until the data looks sane
- `rwamm status` returns a live reference price, pool active bin, and `pin=PASS` (mint safety).
- `rwamm run` in OBSERVE for a few sessions across market open **and** weekend/off-hours.
- **Go/no-go:** reference price tracks the real quote; off-hours ticks are not all `invalid`
  (if they are, raise `oracle.maxOffHoursStalenessSec` — the off-hours anchor is a thin venue).
  Inspect the `decisions` table: the rule traces should match your intent.

### 2. PAPER — minimum 2 weeks
- Set `executionMode: "PAPER"`, pick `paper.initialUsdc`, run continuously (see Ops).
- Review `rwamm pnl` regularly: per-epoch fees vs IL vs swap costs vs net, and cumulative net.
- **Tune from observed data (see below).** Re-run PAPER after each change.
- **Go/no-go:** cumulative net is acceptable across at least one full weekend cycle; no runaway
  rebalancing (`rebalancesToday` staying under `maxRebalancesPerDay`); exits fire when expected.

### 3. LIVE-small — behind the triple gate
- **Blocker:** implement + verify `RealDlmmClient` against the SDK on devnet first
  (`docs/verification.md` M4). Until then LIVE aborts at the first write.
- Start with a small `risk.maxPositionNotionalUsdc`. Fund a dedicated wallet only.
- Arm all three gates (below), watch the first rebalances, keep `rwamm kill` ready.

## Tuning thresholds (from the decisions + PnL tables)

The `decisions` SQLite table (rule traces per tick) and `rwamm pnl` are your tuning inputs.

- **`engine.offHoursPolicy`** — the biggest choice for this asset class. Observe weekend
  **spread** (`spreadBps`) and **venue divergence** (`divBps`) in OBSERVE/PAPER logs:
  - divergence/spread stay small off-hours → `hold` (keep the position, 24/7 fees).
  - they blow out on weekends → `reduce` (shrink + widen) or `exit` (flatten Friday, re-enter Monday).
  Pick from *your* observed weekend data, not a guess.
- **`risk.depegExitBps` / `depegConfirmTicks`** — raise if benign Friday-close vs live-venue gaps
  trip EMERGENCY_EXIT; the confirm-tick counter should absorb transient spikes.
- **`risk.maxVenueDivergenceBps` / `venueDivergenceConfirmTicks`** — same, for cross-venue divergence.
- **`oracle.maxReferenceStalenessSec` / `maxOffHoursStalenessSec`** — intraday tight; off-hours must be
  hours-scale (thin venue) or every weekend tick is invalid → HOLD.
- **`risk.maxRebalancesPerDay`, `maxPositionNotionalUsdc`, `dailyLossLimitUsdc`** — protective caps;
  a breach forces `EXIT_TO_STABLE`.

## LIVE triple gate

LIVE requires **all three**, evaluated once at startup (any failure → OBSERVE, loud warning):
1. `executionMode: "LIVE"` in config,
2. `--i-understand-live-trading` CLI flag,
3. env `LIVE_CONFIRMATION_PHRASE` non-empty and equal to `config.liveConfirmationPhrase`.

The wallet keypair (`WALLET_KEYPAIR_PATH`) is loaded **only** when all three pass, held only inside the
executor, never logged or persisted. A 3-consecutive-failure circuit breaker flips the executor inert.

## Kill switch

`rwamm kill` writes the `risk.killSwitchFile` (`.KILL`). While it exists the engine emits
`EMERGENCY_EXIT` every tick — OBSERVE logs the would-be exit, PAPER/LIVE flatten to stable.
`rwamm kill --clear` removes it.

## Ops

Environment: `RPC_URL` (set a private RPC — the public endpoint rate-limits), `WALLET_PUBKEY`
(OBSERVE/PAPER read-only), `WALLET_KEYPAIR_PATH` (LIVE only), `LIVE_CONFIRMATION_PHRASE`,
`TELEGRAM_BOT_TOKEN` (if alerts enabled).

Alerts: Telegram, off by default. Enable via `alerts.telegramEnabled` + `alerts.telegramChatId` +
env token; `alerts.minLevel` filters; repeats are deduped on a cooldown.

**pm2:**
```
npm run build
pm2 start dist/cli/index.js --name rwamm -- run --config ./configs/mu.observe.example.json
pm2 logs rwamm
```

**systemd** (`/etc/systemd/system/rwamm.service`):
```ini
[Unit]
Description=rwamm DLMM LP bot
After=network-online.target

[Service]
WorkingDirectory=/opt/rwamm
Environment=RPC_URL=https://your-private-rpc
ExecStart=/usr/bin/node dist/cli/index.js run --config /opt/rwamm/configs/mu.observe.example.json
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
```

## Development

```
npm run typecheck && npm run lint && npm test
```

Design specs: [`docs/superpowers/specs/`](docs/superpowers/specs). Verification findings +
open blockers: [`docs/verification.md`](docs/verification.md).
