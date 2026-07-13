# Verification Findings

Living document. M0 records the dependency/version matrix. M1 fills the on-chain and oracle facts
(mint address, Pyth feed id, Backpack symbol, pool address) — those are **not** hardcoded until verified
from official sources.

## M0 — Version matrix (verified 2026-07-12 against npm registry)

| Package | Installed line | Why this version |
|---|---|---|
| `@meteora-ag/dlmm` | `^1.9.13` | Latest. Depends on `@solana/web3.js ^1.91.6` and `@solana/spl-token ^0.4.6` (both v1-era). |
| `@solana/web3.js` | `^1.98.4` | Satisfies the DLMM peer range `^1.91.6`. **web3.js v1 line**, not the v2 `@solana/kit` rewrite — DLMM SDK is built on v1. Do not upgrade to v2. |
| `@solana/spl-token` | `^0.4.15` | Satisfies DLMM peer `^0.4.6`. Token-2022 support (`TOKEN_2022_PROGRAM_ID`, `getMint(conn, mint, commitment, programId)`, extension helpers `getMintLen`, `getExtensionData`, `getTransferFeeConfig`, etc.) lives in the `0.4.x` line. |
| `typescript` | `^5.9.3` | Pinned to the TS 5 line deliberately. Registry `latest` is `7.0.2` (the native/`tsgo` preview); `typescript-eslint@8` peer caps TS at `<6.1.0`, and the wider toolchain (vitest, tsx) targets TS 5. TS 7 native is not adopted here. |
| `zod` | `^3.25.76` | Pinned to zod 3. Registry `latest` is `4.4.3`; zod 4 changed the object-strictness API (`z.strictObject` preferred, `.strict()` deprecated). The config schema in PLAN uses `.strict()`; zod 3 keeps that API stable. |
| `pino` | `^10.3.1` | Latest. Structured logging + redaction. |
| `pino-pretty` | `^13.1.3` | Dev-time human-readable logs. |
| `node-cron` | `^4.6.0` | Latest. Tick scheduling. |
| `luxon` | `^3.7.2` | Latest. DST-correct ET market hours. |
| `better-sqlite3` | `^12.11.1` | Latest. Synchronous SQLite, native addon (prebuilt binaries for Node 20+). |
| `vitest` | `^4.1.10` | Latest. Test runner. |
| `tsx` | `^4.23.0` | Latest. Run TS CLI without a build step. |
| `eslint` | `^9.17.0` | eslint 9 flat config. Registry `latest` is `10.x`; typescript-eslint peer allows 8/9/10 but 9 has the broadest plugin ecosystem support today. |
| `typescript-eslint` | `^8.63.0` | Latest. Peer: `eslint ^8.57 \|\| ^9 \|\| ^10`, `typescript >=4.8.4 <6.1.0`. |

### DLMM SDK Token-2022 support — to confirm hands-on in M1
The DLMM program supports Token-2022 mints at the protocol level and the SDK depends on `@solana/spl-token@^0.4`.
M1 must confirm empirically against the real MU/USDC pool that:
- the SDK reads pool/position state where the base mint is a Token-2022 mint without throwing,
- add/remove-liquidity instruction builders attach the correct token program id and (if present) `TransferFee`/`TransferHook` accounts.
This is why M4's LiveExecutor stays mock-tested only until the M1 read path proves Token-2022 handling.

## M1 — On-chain / oracle facts (VERIFIED 2026-07-12 against mainnet)

### Canonical MU mint — PINNED
- **Address:** `MUxEsUKSMACyw5fZf68wxf5FLnZVhtU9CwH8uNNGay1`
- **Token program:** Token-2022 (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`) ✓
- **Decimals:** 6 (corrected the M0 placeholder of 8).
- **On-chain TokenMetadata:** name `"Micron Technology - Backpack Securities"`, symbol `MU`, uri `https://trek-labs.github.io/heart-metadata/stocks/mu.us.json` (Trek Labs / Backpack "heart" tokenization infra). This self-identification + being the base of the operator-supplied pool + price agreement with Pyth `Equity.US.MU/USD` = conclusive. Cross-check against Backpack's official published mint list as a final belt-and-suspenders step before funding.
- **Authorities:** mint authority `6XPofT3JgdoZAkUxqAbYZLNbsDvBCkDqrEWeaTiQKRBD` (also the ScaledUiAmount authority); freeze / pause / transfer-hook / **permanent-delegate** authority all = `2cVYpagTt7ZGc3mmTXBa7fAznUtx5DUu6aCq8uVDaf4a`. Issuer control is concentrated → feeds the risk module.
- **Extension set (pinned, sorted):** ConfidentialTransferMint, DefaultAccountState, MetadataPointer, PausableConfig, PermanentDelegate, ScaledUiAmountConfig, TokenMetadata, TransferHook.

### Extension implications for execution (read LIVE every tick — all are mutable)
- **DefaultAccountState = Initialized** (not Frozen): new token accounts hold MU **without a thaw** — no whitelist step for LP. (If the issuer flips this to Frozen, LiveExecutor must handle thaw/abort.)
- **TransferHook program = `1111…1111`** (zero): hook slot present but **inactive** today, so transfers invoke no hook. If the authority sets a real hook, the DLMM add/remove instructions must carry the hook's extra accounts. `readMintSafety.hookActive` surfaces this.
- **ScaledUiAmountConfig multiplier = 1**: pool prices are in raw-token terms; real share price = poolPrice / multiplier. Multiplier is mutable, so the bot reads it live and `computeSignals` divides by it — do **not** assume 1.
- **PausableConfig paused = false**: issuer can halt transfers → depeg/halt risk signal.
- **PermanentDelegate** set: issuer can move/burn from any account (clawback risk). Risk-module input.
- **ConfidentialTransferMint** present: not used by LP.

### Meteora pool — CONFIRMED
- Pinned pool `13MEx6gjRadJNUdmToaGSzgeWHLH7FzScUQS9Mc5nYF5` is a DLMM LbPair (owner = DLMM program), base = MU (Token-2022), quote = USDC, **binStep 20 bps**, active bin ≈ $981.5.
- `cli pools` (on-chain enumeration) ranks it **#1 by TVL (~$4.0M USDC)** among 9 MU pools; next candidate `9JP6Tavze8innkv5sQHaNFpEF4WQZyQQcZY97hYM8BgA` (binStep 50, ~$2.66M). Operator's choice is the deepest pool. ✓
- Meteora's public indexer (`dlmm-api.meteora.ag`) returns 404 for these Sunrise-seeded pools, so discovery is **on-chain** via `getProgramAccounts` memcmp at LbPair mint offsets 88 (tokenX) / 120 (tokenY). **24h volume needs an off-chain indexer and is shown `n/a`**; ranking falls back to TVL.

### Canonical USDC — CONFIRMED
- Quote mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (classic SPL Token program), 6 decimals.

### Pyth feed — VERIFIED, ACTIVELY PUBLISHED (intraday)
- `Equity.US.MU/USD` feed id `152244dc24665ca7dd3f257b8f442dc449b6346f48235b7b229268cb770dda2d`. Live read: $979.70, confidence 6.3 bps.
- **Off-hours behavior confirmed on real data:** last publish Fri 2026-07-10 16:00 ET (US close); ~43h stale by Sunday. **Pyth equity feed does not publish outside US market hours** — this is exactly why the composite switches to Backpack off-hours.
- Extended-hours variants exist and could refine off-hours anchoring later: `Equity.US.MU/USD.PRE` (pre-market) and `Equity.US.MU/USD.ON` (overnight).

### Backpack Exchange — VERIFIED
- Spot symbol `MU.US_USDC` (base `MU.US` / USDC), market state Open, 24/7. Live: $976.52; **thin** (24h quote volume ≈ $1.5k, last trade ~11.7h old on a Sunday).
- REST: `GET /api/v1/ticker?symbol=` (price), `GET /api/v1/trades?symbol=&limit=1` (last-trade time for staleness).

### Price level & peg
- All three sources agree at ≈ $977–981 (Pyth $979.70 Fri-close, Backpack $976.52 live, pool $981.53). The M0 assumption "MU ≈ $120" was stale; today's cross-venue reference is ≈ $980. Peg holds; the 32.5 bps venue divergence is benign (Friday-close Pyth vs live-Sunday Backpack).

### ⚠️ Calibration finding for M2 (from real data)
`maxReferenceStalenessSec = 30` is right for Pyth intraday but **far too tight off-hours**: Backpack is a thin venue and can go many hours between trades (11.7h observed on a Sunday). Under the current rule, every weekend tick would be marked invalid → HOLD, and off-hours the composite falls back to the 43h-stale Pyth. **M2 should add a regime-aware staleness allowance** (e.g. `maxOffHoursStalenessSec`, hours-scale) so the off-hours anchor is usable. This is precisely the kind of threshold the decisions log is meant to tune.

### Tooling note — ESM/CJS interop
`@meteora-ag/dlmm` is CJS built on anchor and cannot be `import`ed under pure Node ESM (anchor directory imports). It is loaded via `createRequire` isolated in `src/pool/sdk.ts`; the rest of the codebase stays clean ESM. web3.js and spl-token import natively.

### Ops note — RPC
The public `api.mainnet-beta.solana.com` rate-limits (429) during `getProgramAccounts`-heavy discovery; the SDK retries and completes, but operators should set a private `RPC_URL`.

## M4 — LIVE write path — NOT YET VERIFIED (blocker for enabling LIVE)

The LIVE execution logic (orchestration, triple gate, slippage cap, retries, circuit breaker) is
complete and unit-tested against fakes (`test/live-executor.test.ts`, `test/gate.test.ts`). The
**on-chain write binding is deliberately unverified and fails loudly**:

- `src/executor/dlmm-client-real.ts` (`RealDlmmClient`) throws on every write. M1 exercised READ paths
  only; the DLMM SDK's write method names, param shapes, and multi-tx semantics
  (`initializePositionAndAddLiquidityByStrategy` / `addLiquidityByStrategy` / `removeLiquidity` /
  `claimSwapFee` / `swap` / `closePosition`), plus Token-2022 ATA handling on the write side, are
  **unconfirmed**. Provisional shapes live in `src/pool/sdk.ts` (`DlmmWriteInstance`).
- `src/executor/tx-executor-real.ts` (`RealTxExecutor`) priority-fee / retry / confirm loop is written
  but never run against a validator.

**Before any LIVE run:** implement each `RealDlmmClient` method against the verified SDK surface,
confirm on devnet with a throwaway position, and record findings here. Until then a gated LIVE run
aborts at the first write instead of signing a malformed transaction.
