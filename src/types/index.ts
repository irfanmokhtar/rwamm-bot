// Responsibility: shared, serializable domain contracts. Plain data only — no classes, no I/O, no methods.
// The pure engine consumes these; the ledger persists them; replay re-runs the engine over stored snapshots.

// ---------- Oracle ----------

export type ReferenceSource = "pyth" | "backpack";

export interface ReferencePrice {
  value: number;
  source: ReferenceSource;
  timestampMs: number;
  stalenessSec: number;
  confidenceBps?: number; // Pyth only
  offHours: boolean; // true when the anchor is the 24/7 Backpack venue with Nasdaq closed
  fallback: boolean; // true when Pyth was primary but we fell back to Backpack
}

// ---------- Pool ----------

export interface PoolState {
  poolAddress: string;
  binStep: number; // bps between adjacent bins
  activeBinId: number;
  activeBinPrice: number; // quote per base at the active bin
  baseMint: string;
  quoteMint: string;
}

export interface PositionRange {
  lowerBinId: number;
  upperBinId: number;
  centerBinId: number;
}

export interface PositionState {
  inPool: boolean;
  range?: PositionRange;
  baseAmount: number; // in whole tokens
  quoteAmount: number;
  unclaimedFeesBaseAmount: number;
  unclaimedFeesQuoteAmount: number;
  epochId: number | undefined; // current position epoch, if any
  offHoursMode: boolean; // true when the position is currently in the reduced/widened off-hours config
}

// ---------- Calendar ----------

export interface CalendarState {
  marketOpen: boolean; // Nasdaq/NYSE regular session, ET, DST-correct
  isHoliday: boolean;
  minutesToClose: number | undefined; // when open
  minutesToOpen: number | undefined; // when closed
  isPreWeekend: boolean; // Friday session, near close
  withinCatalystWindow: boolean; // inside catalystExitHours of an earnings/calendar event
  nextEventIso: string | undefined;
}

// ---------- Signals ----------

export interface Signals {
  spreadBps: number; // |reference - poolActiveBinPrice| / reference * 1e4
  driftBins: number; // signed distance of reference from range center, in bins
  driftFracOfHalfWidth: number; // |driftBins| / rangeHalfWidthBins
  referenceBinId: number; // fractional bin id of the reference price in pool space (target center source)
  volatilityBps: number; // rolling stddev of reference returns
  trendBps: number; // signed sustained-trend proxy over trendWindowSec
  venueDivergenceBps: number | undefined; // |pyth - backpack| when both available
}

// ---------- Risk (resolved counters handed to the pure engine) ----------

export interface RiskState {
  killSwitchActive: boolean;
  depegConfirmCount: number; // consecutive ticks spread > depegExitBps
  divergenceConfirmCount: number; // consecutive ticks venueDivergence > threshold
  staleTickCount: number; // consecutive invalid/stale ticks
  rebalancesToday: number;
  dailyPnlUsdc: number;
  circuitBreakerTripped: boolean;
  positionNotionalUsdc: number;
  secsSinceLastRebalance: number | undefined;
  secsSinceLastEnter: number | undefined;
}

// ---------- Snapshot handed to the engine ----------

/** Economics inputs for the recenter cost-benefit gate (computed by the runtime from ledger + config). */
export interface Economics {
  trailingFeePerSecUsdc: number; // trailing fee-accrual rate
  estRebalanceCostUsdc: number; // swap fee + slippage + priority fee
  positionValueUsdc: number;
}

export interface MarketSnapshot {
  tickSeq: number;
  timestampMs: number;
  valid: boolean; // false when reference is stale/missing; engine forces HOLD
  invalidReason?: string;
  reference: ReferencePrice | undefined;
  pool: PoolState | undefined;
  signals: Signals | undefined;
  calendar: CalendarState;
  economics: Economics;
}

// ---------- Decision ----------

export type Decision =
  | "HOLD"
  | "RECENTER"
  | "SHIFT_ASYMMETRIC"
  | "REDUCE_OFFHOURS"
  | "EXIT_TO_STABLE"
  | "ENTER"
  | "EMERGENCY_EXIT";

export interface RuleTraceEntry {
  rule: string; // e.g. "EMERGENCY_EXIT.depeg"
  fired: boolean;
  detail: string;
}

export interface DecisionResult {
  decision: Decision;
  reason: string; // human-readable primary cause
  trace: RuleTraceEntry[]; // ordered evaluation trace, for tuning + audit
  // resolved target the executor would act on (amounts/range); populated for action decisions
  target?: {
    range?: PositionRange;
    sizeFraction?: number; // 1.0 full, 0.25 off-hours reduce, 0 exit
    biasBins?: number; // asymmetric shift
  };
}

// ---------- Execution ----------

export type ExecutionMode = "OBSERVE" | "PAPER" | "LIVE";

export interface ExecutionResult {
  mode: ExecutionMode;
  decision: Decision;
  applied: boolean; // OBSERVE always false; PAPER/LIVE true when it acted
  note: string;
  txSignatures?: string[]; // LIVE only
  error?: string;
}
