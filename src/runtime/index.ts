// Responsibility: the tick loop — gather (oracle/pool/calendar) -> signals -> risk -> engine -> executor
// -> persist. OBSERVE-complete in M2; PAPER/LIVE executors slot into the same loop in M3/M4.

import type { Logger } from "pino";
import type { Connection } from "@solana/web3.js";
import { createConnection } from "../solana/connection.js";
import { createLogger } from "../logging.js";
import type { Config } from "../config/schema.js";
import type { Secrets } from "../config/loader.js";
import { MeteoraPoolReader, inspectMint, readMintSafety, assertPinnedMint } from "../pool/index.js";
import {
  PythEquityProvider,
  BackpackExchangeProvider,
  CompositeReferencePrice,
} from "../oracle/index.js";
import { computeCalendarState, loadCalendarData, type CalendarData } from "../calendar/index.js";
import { computeSignals, type HistorySample } from "../signals/index.js";
import { decide } from "../engine/index.js";
import { RiskTracker } from "../risk/index.js";
import { Ledger } from "../ledger/index.js";
import {
  PaperExecutor,
  LiveExecutor,
  RealDlmmClient,
  RealTxExecutor,
  loadKeypair,
  resolveGate,
} from "../executor/index.js";
import type { Executor } from "../executor/index.js";
import { selectExecutor } from "./select-executor.js";
import { FilterNotifier, TelegramNotifier, NoopNotifier, type Notifier } from "../alerts/index.js";

const ALERT_COOLDOWN_MS = 5 * 60 * 1000;

function buildNotifier(config: Config, secrets: Secrets): Notifier {
  const inner: Notifier =
    config.alerts.telegramEnabled && secrets.telegramBotToken && config.alerts.telegramChatId
      ? new TelegramNotifier(secrets.telegramBotToken, config.alerts.telegramChatId)
      : new NoopNotifier();
  return new FilterNotifier(inner, { minLevel: config.alerts.minLevel, cooldownMs: ALERT_COOLDOWN_MS });
}
import type { MarketSnapshot, PositionState, Economics, Decision } from "../types/index.js";

export interface RuntimeContext {
  config: Config;
  logger: Logger;
  conn: Connection;
  ledger: Ledger;
  reader: MeteoraPoolReader;
  composite: CompositeReferencePrice;
  risk: RiskTracker;
  executor: Executor;
  notifier: Notifier;
  calData: CalendarData;
  owner: string | undefined;
  mintAddress: string;
}

interface LoopState {
  tickSeq: number;
  history: HistorySample[];
  offHoursMode: boolean;
  lastFeeUsdc: number | undefined;
  lastFeeTsMs: number | undefined;
}

const HISTORY_CAP = 2000;

export async function buildContext(
  config: Config,
  secrets: Secrets,
  cliLiveFlag = false,
): Promise<RuntimeContext> {
  const logger = createLogger({ level: config.logging.level, pretty: true });
  const conn = createConnection(config);

  // Startup mint-safety assertion: reject any mint that is not the pinned canonical one.
  const mintInfo = await inspectMint(conn, config.mint.address);
  assertPinnedMint(mintInfo, {
    address: config.mint.address,
    decimals: config.mint.decimals,
    pinnedExtensions: config.mint.pinnedExtensions,
  });

  const reader = await MeteoraPoolReader.create(conn, config.pool.address);
  const composite = new CompositeReferencePrice(
    new PythEquityProvider(
      config.oracle.pyth.hermesUrl,
      config.oracle.pyth.feedId ?? "",
      config.rpc.requestTimeoutMs,
    ),
    new BackpackExchangeProvider(
      config.oracle.backpack.restUrl,
      config.oracle.backpack.symbol,
      config.rpc.requestTimeoutMs,
      {
        maxSpreadBps: config.oracle.backpack.maxSpreadBps,
        minDepthUsdc: config.oracle.backpack.minDepthUsdc,
        depthBandBps: config.oracle.backpack.depthBandBps,
      },
    ),
    {
      maxStalenessSec: config.oracle.maxReferenceStalenessSec,
      maxOffHoursStalenessSec: config.oracle.maxOffHoursStalenessSec,
      maxConfidenceBps: config.oracle.pyth.maxConfidenceBps,
    },
  );
  const ledger = new Ledger(config.ledger.dbPath);
  const risk = new RiskTracker(config, ledger);
  const calDir = new URL("../../calendar/", import.meta.url).pathname;
  const calData = loadCalendarData(calDir, config.ticker);

  // Triple gate → executor. LIVE requires config+CLI flag+matching env phrase; any failure forces
  // OBSERVE. The keypair is loaded ONLY inside the LIVE builder, so a denied LIVE never touches it.
  const notifier = buildNotifier(config, secrets);
  const gate = resolveGate({
    configMode: config.executionMode,
    cliLiveFlag,
    envConfirmationPhrase: secrets.liveConfirmationPhrase,
    configConfirmationPhrase: config.liveConfirmationPhrase,
  });
  const executor: Executor = selectExecutor(gate, {
    makePaper: () => new PaperExecutor(ledger, config.paper),
    makeLive: () => {
      if (!secrets.walletKeypairPath) {
        throw new Error("LIVE requires WALLET_KEYPAIR_PATH");
      }
      const keypair = loadKeypair(secrets.walletKeypairPath);
      const client = new RealDlmmClient(reader.writeInstance, keypair.publicKey, conn);
      const tx = new RealTxExecutor(conn, keypair, config.execution);
      logger.warn("LIVE gate PASSED — LiveExecutor armed. (DLMM write path is unverified; see docs/verification.md.)");
      return new LiveExecutor({
        client,
        tx,
        keypairSecret: keypair.secretKey,
        risk,
        alert: (level, message) => {
          if (level === "critical") logger.error(message);
          else logger.warn(message);
          void notifier.notify(level, message);
        },
        maxSlippageBps: config.risk.maxSlippageBps,
        circuitBreakerFailures: config.risk.circuitBreakerFailures,
      });
    },
    warn: (message) => logger.warn(message),
  });

  return {
    config,
    logger,
    conn,
    ledger,
    reader,
    composite,
    risk,
    executor,
    notifier,
    calData,
    owner: config.wallet.pubkey ?? secrets.walletPubkey,
    mintAddress: config.mint.address,
  };
}

/** Run one tick end-to-end. Returns the decision so callers/tests can inspect it. */
export async function runTick(ctx: RuntimeContext, state: LoopState): Promise<Decision> {
  const { config, reader, composite, calData } = ctx;
  const nowMs = Date.now();
  state.tickSeq += 1;

  const cal = computeCalendarState(nowMs, calData, config.engine.catalystExitHours);
  const [refResult, pool, safety] = await Promise.all([
    composite.getReference(cal.marketOpen),
    reader.getPoolState(),
    readMintSafety(ctx.conn, ctx.mintAddress),
  ]);
  const reference = refResult.reference;

  // Position source: PAPER supplies a virtual position (mark phase); OBSERVE reads the chain.
  const rawPosition =
    ctx.executor instanceof PaperExecutor
      ? ctx.executor.mark(pool, reference, nowMs)
      : await reader.getPositionState(ctx.owner);
  const position: PositionState = { ...rawPosition, offHoursMode: state.offHoursMode };

  const staleLimit = reference.offHours
    ? config.oracle.maxOffHoursStalenessSec
    : config.oracle.maxReferenceStalenessSec;
  const valid = reference.value > 0 && reference.stalenessSec <= staleLimit;

  if (valid) {
    state.history.push({ value: reference.value, tsMs: nowMs });
    if (state.history.length > HISTORY_CAP) state.history.shift();
  }

  const signals = valid
    ? computeSignals({
        reference,
        pool,
        position,
        scaledUiMultiplier: safety.scaledUiMultiplier,
        venueDivergenceBps: refResult.venueDivergenceBps,
        rangeHalfWidthBins: config.engine.rangeHalfWidthBins,
        history: state.history,
        trendWindowSec: config.engine.trendWindowSec,
      })
    : undefined;

  // Economics for the recenter cost-benefit gate.
  const positionValueUsdc = position.baseAmount * reference.value + position.quoteAmount;
  const feeUsdc =
    position.unclaimedFeesBaseAmount * reference.value + position.unclaimedFeesQuoteAmount;
  let trailingFeePerSecUsdc = 0;
  if (state.lastFeeUsdc !== undefined && state.lastFeeTsMs !== undefined) {
    const dt = (nowMs - state.lastFeeTsMs) / 1000;
    if (dt > 0 && feeUsdc >= state.lastFeeUsdc) {
      trailingFeePerSecUsdc = (feeUsdc - state.lastFeeUsdc) / dt;
    }
  }
  state.lastFeeUsdc = feeUsdc;
  state.lastFeeTsMs = nowMs;
  const estRebalanceCostUsdc = positionValueUsdc * (config.risk.maxSlippageBps / 10_000) + 0.05;
  const economics: Economics = { trailingFeePerSecUsdc, estRebalanceCostUsdc, positionValueUsdc };

  const snapshot: MarketSnapshot = {
    tickSeq: state.tickSeq,
    timestampMs: nowMs,
    valid,
    reference,
    pool,
    signals,
    calendar: cal,
    economics,
    ...(valid
      ? {}
      : { invalidReason: `reference stale (${reference.stalenessSec.toFixed(0)}s > ${staleLimit}s)` }),
  };

  const riskState = ctx.risk.update(snapshot, position);
  const decision = decide(snapshot, position, riskState, config);
  const exec = await ctx.executor.execute(decision, snapshot, position);
  ctx.ledger.recordDecision(decision, snapshot, ctx.executor.mode);

  // Alert on protective exits. notifier is best-effort (never throws) and deduped by cooldown.
  if (decision.decision === "EMERGENCY_EXIT") {
    void ctx.notifier.notify("critical", `EMERGENCY_EXIT (${ctx.executor.mode}): ${decision.reason}`);
  } else if (decision.decision === "EXIT_TO_STABLE") {
    void ctx.notifier.notify("warn", `EXIT_TO_STABLE (${ctx.executor.mode}): ${decision.reason}`);
  }

  // Track virtual off-hours mode from the decision (matters once a real position exists).
  if (decision.decision === "REDUCE_OFFHOURS") state.offHoursMode = true;
  else if (["RECENTER", "ENTER", "EXIT_TO_STABLE", "EMERGENCY_EXIT"].includes(decision.decision)) {
    state.offHoursMode = false;
  }

  ctx.logger.info(
    {
      tick: state.tickSeq,
      decision: decision.decision,
      reason: decision.reason,
      ref: Number(reference.value.toFixed(4)),
      src: reference.source,
      offHours: reference.offHours,
      spreadBps: signals ? Number(signals.spreadBps.toFixed(1)) : null,
      divBps: refResult.venueDivergenceBps ? Number(refResult.venueDivergenceBps.toFixed(1)) : null,
      marketOpen: cal.marketOpen,
      note: exec.note,
    },
    `tick ${state.tickSeq}: ${decision.decision}`,
  );
  return decision.decision;
}

export async function runLoop(ctx: RuntimeContext, opts: { maxTicks?: number } = {}): Promise<void> {
  const state: LoopState = {
    tickSeq: 0,
    history: [],
    offHoursMode: false,
    lastFeeUsdc: undefined,
    lastFeeTsMs: undefined,
  };
  const intervalMs = ctx.config.engine.tickIntervalSec * 1000;
  ctx.logger.info(
    {
      mode: ctx.executor.mode,
      ticker: ctx.config.ticker,
      intervalSec: ctx.config.engine.tickIntervalSec,
    },
    `starting ${ctx.executor.mode} loop`,
  );

  let stopped = false;
  const stop = (): void => {
    stopped = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  while (!stopped) {
    const started = Date.now();
    try {
      await runTick(ctx, state);
    } catch (err) {
      ctx.logger.error({ err: (err as Error).message }, "tick failed");
    }
    if (opts.maxTicks !== undefined && state.tickSeq >= opts.maxTicks) break;
    const elapsed = Date.now() - started;
    await new Promise((r) => setTimeout(r, Math.max(0, intervalMs - elapsed)));
  }

  ctx.logger.info({ ticks: state.tickSeq }, "loop stopped");
  ctx.ledger.close();
}
