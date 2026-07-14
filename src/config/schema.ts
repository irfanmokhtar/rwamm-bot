// Responsibility: the single source of truth for bot configuration — a strict zod schema.
// Secrets (keypair path, live phrase, telegram token, rpc override) are env-only and NOT in this file.

import { z } from "zod";

// Every nested object is `.strict()`: an unknown/misspelled key is a hard error, never silently ignored.

export const RpcSchema = z
  .object({
    url: z.string().url().default("https://api.mainnet-beta.solana.com"), // env RPC_URL overrides at load time
    commitment: z.enum(["processed", "confirmed", "finalized"]).default("confirmed"),
    requestTimeoutMs: z.number().int().positive().default(10_000),
  })
  .strict();

export const WalletSchema = z
  .object({
    // OBSERVE/PAPER: optional read-only pubkey. LIVE keypair comes from env WALLET_KEYPAIR_PATH only.
    pubkey: z.string().optional(),
  })
  .strict();

export const MintSchema = z
  .object({
    address: z.string().min(32), // pinned canonical Sunrise/Backpack mint (verified in M1)
    tokenProgram: z.literal("token-2022"),
    decimals: z.number().int().nonnegative(),
    pinnedExtensions: z.array(z.string()), // extension set recorded at pin time; startup asserts equality
  })
  .strict();

export const PoolSchema = z
  .object({
    address: z.string().min(32), // Meteora DLMM pool, operator-supplied
    quoteMint: z.string().min(32), // canonical USDC mint
    quoteDecimals: z.number().int().nonnegative().default(6),
  })
  .strict();

export const PythSchema = z
  .object({
    hermesUrl: z.string().url().default("https://hermes.pyth.network"),
    feedId: z.string().optional(), // Equity.US.MU/USD hex id — existence verified in M1
    maxConfidenceBps: z.number().positive().default(50),
  })
  .strict();

export const BackpackSchema = z
  .object({
    restUrl: z.string().url().default("https://api.backpack.exchange"),
    wsUrl: z.string().url().default("wss://ws.backpack.exchange"),
    symbol: z.string().min(1), // tokenized-MU spot symbol, verified in M1
    useWebsocket: z.boolean().default(false),
    // Structural guards on the live orderbook mid (the CEX trade tape is near-dead; the mid is the
    // only 24/7 signal, and a thin book is cheap to skew). Defaults sit ~7-10x off healthy
    // (measured: 21-30bps spread, ~$40-50k/side depth), so normal thin-book widening never
    // false-rejects but a gutted or dust-only book is rejected.
    maxSpreadBps: z.number().positive().default(200),
    minDepthUsdc: z.number().positive().default(5_000),
    depthBandBps: z.number().positive().default(500),
  })
  .strict();

export const OracleSchema = z
  .object({
    pyth: PythSchema,
    backpack: BackpackSchema,
    maxReferenceStalenessSec: z.number().positive().default(30), // intraday (Pyth) tolerance
    maxOffHoursStalenessSec: z.number().positive().default(14_400), // off-hours (thin Backpack venue): hours-scale
    staleTicksToExit: z.number().int().positive().default(15),
  })
  .strict();

export const EngineSchema = z
  .object({
    tickIntervalSec: z.number().positive().default(20),
    rangeHalfWidthBins: z.number().int().positive().default(20),
    recenterThresholdFrac: z.number().min(0).max(1).default(0.6), // fraction of range half-width
    rebalanceCooldownSec: z.number().nonnegative().default(900),
    enterCooldownSec: z.number().nonnegative().default(300),
    trendWindowSec: z.number().positive().default(1800),
    trendThresholdBps: z.number().positive().default(25),
    asymmetryBins: z.number().int().nonnegative().default(6),
    catalystExitHours: z.number().positive().default(24),
    offHoursPolicy: z.enum(["exit", "reduce", "hold"]).default("reduce"),
    offHoursSizeFraction: z.number().min(0).max(1).default(0.25),
    offHoursRangeMultiplier: z.number().min(1).default(2),
    feeEstimateWindowSec: z.number().positive().default(3600),
    expectedFeePeriodSec: z.number().positive().default(3600),
  })
  .strict();

export const RiskSchema = z
  .object({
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
  })
  .strict();

export const ExecutionSchema = z
  .object({
    priorityFeeMicroLamports: z.number().int().nonnegative().default(50_000),
    priorityFeeMode: z.enum(["fixed", "recent-median"]).default("recent-median"),
    maxRetries: z.number().int().nonnegative().default(3),
    retryBackoffMs: z.number().int().positive().default(2_000),
    confirmTimeoutMs: z.number().int().positive().default(60_000),
  })
  .strict();

export const PaperSchema = z
  .object({
    slippageBps: z.number().nonnegative().default(10), // virtual fill = reference ± this
    initialUsdc: z.number().positive().default(10_000),
    assumedFeeAprBps: z.number().int().nonnegative().default(5000), // ASSUMED fee APR (bps) — see M3 spec §5

  })
  .strict();

export const LedgerSchema = z
  .object({
    dbPath: z.string().default("./data/{ticker}.sqlite"), // {ticker} substituted at load
  })
  .strict();

export const AlertsSchema = z
  .object({
    telegramEnabled: z.boolean().default(false), // token from env TELEGRAM_BOT_TOKEN
    telegramChatId: z.string().optional(),
    minLevel: z.enum(["info", "warn", "critical"]).default("warn"),
  })
  .strict();

export const LoggingSchema = z
  .object({
    level: z.enum(["debug", "info", "warn", "error"]).default("info"),
    redactAddresses: z.boolean().default(true), // print first4…last4 only
  })
  .strict();

export const ConfigSchema = z
  .object({
    ticker: z.string().min(1),
    executionMode: z.enum(["OBSERVE", "PAPER", "LIVE"]).default("OBSERVE"),
    liveConfirmationPhrase: z.string().optional(), // LIVE gate #3 compares this to env LIVE_CONFIRMATION_PHRASE

    rpc: RpcSchema.default({}),
    wallet: WalletSchema.default({}),
    mint: MintSchema,
    pool: PoolSchema,
    oracle: OracleSchema,
    engine: EngineSchema.default({}),
    risk: RiskSchema,
    execution: ExecutionSchema.default({}),
    paper: PaperSchema.default({}),
    ledger: LedgerSchema.default({}),
    alerts: AlertsSchema.default({}),
    logging: LoggingSchema.default({}),
  })
  .strict();

export type Config = z.infer<typeof ConfigSchema>;
export type ExecutionMode = Config["executionMode"];
export type OffHoursPolicy = Config["engine"]["offHoursPolicy"];
