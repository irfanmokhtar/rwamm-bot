# M4 — Live Path (written, gated, never run) — Design

Status: approved 2026-07-13. Implements PLAN.md milestone **M4**: LiveExecutor complete
(remove/swap/add, Token-2022 handling, priority fees, retries, slippage caps), triple gate, circuit
breaker. **Mocked-connection unit tests only. Never invoked during this build.**

## Goal

Write the complete LIVE execution path so it is ready to run later, while guaranteeing it cannot run
now: a triple gate forces OBSERVE unless all three independent confirmations are present. All logic
is unit-tested against fakes; no test and no `run` in this build touches a real `Connection`, the
DLMM SDK write methods, or a wallet key.

## Non-goals

- No on-chain execution, no devnet/mainnet transactions, no real key loading in tests.
- The real SDK write adapter (`RealDlmmClient`) exists and wires in, but every write method **fails
  loudly** (throws) rather than constructing an unverified transaction. M1 never exercised DLMM write
  methods, so fabricating plausible tx construction would give false confidence and could sign a
  malformed LIVE tx. This is flagged as an M4 on-chain verification task in `docs/verification.md`.
  A gated LIVE run therefore aborts at the first write instead of transacting.
- No changes to OBSERVE/PAPER behavior.

## 1. Module layout

- `src/executor/gate.ts` — pure `resolveGate(GateInputs): GateResult` (moved out of `index.ts` stub).
- `src/executor/live.ts` — `LiveExecutor implements Executor`, depending on injected `DlmmClient` +
  `TxExecutor` + `Keypair` + `RiskTracker` + config + alert sink.
- `src/executor/dlmm-client.ts` — `DlmmClient` interface + `RealDlmmClient` (SDK adapter, untested seam).
- `src/executor/tx-executor.ts` — `TxExecutor` interface + `RealTxExecutor` (priority fee, sign,
  send, confirm, retries; wraps `Connection`; untested seam).
- `src/executor/keypair.ts` — `loadKeypair(path)` from `WALLET_KEYPAIR_PATH`; called only when the
  gate resolves LIVE.
- Wiring: `src/runtime/index.ts` (gate → executor selection + gated keypair load),
  `src/cli/args.ts`/`run.ts` (surface the `--i-understand-live-trading` flag to the gate).

## 2. Testability seam

`LiveExecutor` imports no `@solana/web3.js` runtime calls and no SDK. It receives:

```ts
interface DlmmClient {
  createPosition(range, ...): Promise<TxBundle>;
  addLiquidityByStrategy(range, amounts, ...): Promise<TxBundle>;
  removeLiquidity(fraction, ...): Promise<TxBundle>;
  claimFees(...): Promise<TxBundle>;
  swapQuote(inMint, amountIn, ...): Promise<{ amountOut; minOut; impliedPrice }>;
  swap(quote, ...): Promise<TxBundle>;
  closePosition(...): Promise<TxBundle>;
}
interface TxExecutor {
  send(bundle: TxBundle, label: string): Promise<string>; // returns confirmed signature; throws on failure
}
```

`TxBundle` is an opaque `{ description: string; /* unsigned tx payload */ }` in tests. Fakes record
calls and return canned quotes/signatures or throw to simulate failures. The real adapters
(`RealDlmmClient`, `RealTxExecutor`) build actual transactions but are excluded from unit tests.

## 3. Triple gate (`resolveGate`)

Pure. Inputs already defined in `executor/index.ts` (`GateInputs`/`GateResult`).

```
liveRequested = configMode === "LIVE"
gate1 = configMode === "LIVE"
gate2 = cliLiveFlag === true
gate3 = envConfirmationPhrase != null && envConfirmationPhrase !== "" &&
        envConfirmationPhrase === configConfirmationPhrase
effectiveMode = (gate1 && gate2 && gate3) ? "LIVE" : (configMode === "PAPER" ? "PAPER" : "OBSERVE")
liveDenied = liveRequested && effectiveMode !== "LIVE"
reasons = [...]  // human-readable per failed gate, for the loud warning
```

OBSERVE/PAPER (not LIVE-requested) pass through unchanged, `liveDenied=false`.

**Test:** enumerate the 8 combinations of (gate2, gate3, phrase-match) with `configMode=LIVE`; exactly
one (all true) yields LIVE; the other 7 yield OBSERVE with `liveDenied=true`. Plus PAPER/OBSERVE
pass-through.

## 4. LiveExecutor per-decision flows

`execute(decision, snapshot, position)`; each op goes through `guardedSwap`/`send`:

| Decision | Sequence |
|---|---|
| `ENTER` | `createPosition(target.range)` → `addLiquidityByStrategy(range, sizedAmounts)`. |
| `RECENTER` / `SHIFT_ASYMMETRIC` | `removeLiquidity(1.0)` → `claimFees` → `guardedSwap(to target ratio)` → `addLiquidityByStrategy(new range)`. |
| `REDUCE_OFFHOURS` | `removeLiquidity(1 - sizeFraction)` → `guardedSwap` (rebalance freed side). |
| `EXIT_TO_STABLE` / `EMERGENCY_EXIT` | `removeLiquidity(1.0)` → `claimFees` → `guardedSwap(base→quote)` → `closePosition`. |
| `HOLD` | no-op, `applied=false`. |

Token-2022: the `DlmmClient` adapter is responsible for using the Token-2022 program and the correct
associated-token accounts; `LiveExecutor` is program-agnostic. Every sent tx's signature is appended
to `ExecutionResult.txSignatures`.

## 5. Slippage cap, priority fee, retries

- **Slippage cap** (`guardedSwap`): call `swapQuote`; compute implied price; if it deviates from the
  snapshot reference by more than `risk.maxSlippageBps`, **abort the action** (no `swap` sent),
  return `applied=false` with an explanatory note. This is a hard cap, evaluated before sending.
- **Priority fee**: `RealTxExecutor` applies `execution.priorityFeeMicroLamports` (`fixed`) or the
  recent median from `getRecentPrioritizationFees` (`recent-median`). Fakeable; not unit-tested.
- **Retries**: `RealTxExecutor` retries send/confirm up to `execution.maxRetries` with
  `execution.retryBackoffMs`, `execution.confirmTimeoutMs`. In tests, the fake `TxExecutor` simulates
  success/failure directly.

## 6. Circuit breaker

`LiveExecutor` holds `consecutiveFailures`. A `TxExecutor.send` that throws (retries already
exhausted inside it) counts as one failure:

- increment `consecutiveFailures`; a successful action resets it to 0.
- On reaching `risk.circuitBreakerFailures` (default 3): call `risk.tripCircuitBreaker()`, emit a
  **critical** alert, set an internal `tripped` flag. While `tripped`, `execute` performs no chain
  ops and returns `applied=false` (behaves like OBSERVE) for the rest of the process.

## 7. Security (PLAN §11)

- `loadKeypair(WALLET_KEYPAIR_PATH)` is called **only** after `resolveGate` returns LIVE. The
  `Keypair` lives only inside `LiveExecutor`.
- Never logged (no key material in any `logger`/`ExecutionResult`/alert), never persisted, never in
  SQLite. A unit test asserts no serialized executor output contains secret bytes.
- OBSERVE/PAPER never call `loadKeypair`.

## 8. Runtime / CLI wiring

- `buildContext`: build `GateInputs` from `config.executionMode`, the CLI `--i-understand-live-trading`
  flag, env `LIVE_CONFIRMATION_PHRASE`, and `config.liveConfirmationPhrase`; call `resolveGate`.
  - `effectiveMode==="LIVE"` → load keypair, construct `RealDlmmClient` + `RealTxExecutor` +
    `LiveExecutor`. (Not reachable in this build's tests.)
  - `effectiveMode==="PAPER"` → `PaperExecutor` (M3).
  - else → `ObserveExecutor`; if `liveDenied`, log the loud repeated warning with `reasons`.
- The CLI flag must reach `buildContext` (thread through `runRun`).

## 9. Tests (mock only)

- `test/gate.test.ts` — the 8 LIVE combinations + PAPER/OBSERVE pass-through.
- `test/live-executor.test.ts` — with fake `DlmmClient`/`TxExecutor`/`RiskTracker`:
  - each decision issues the correct client calls in the correct order and returns their signatures;
  - `guardedSwap` aborts when the quote exceeds `maxSlippageBps` (no `swap` call);
  - a `send` failure increments failures; 3 consecutive trips the breaker → `tripCircuitBreaker`
    called + subsequent `execute` inert;
  - a success resets the failure counter;
  - no `ExecutionResult` / alert / log payload contains key bytes.
- `test/runtime-gate.test.ts` (or extend runtime tests) — LIVE-denied path selects OBSERVE and does
  not load a keypair.

## 10. Acceptance (PLAN M4)

LiveExecutor complete with remove/swap/add, priority fees, retries, slippage caps; triple gate with
the 7-combination unreachability test; circuit breaker. All green under `typecheck`/`lint`/`test`.
No real transaction is ever sent; `run` under a non-passing gate loudly forces OBSERVE.
