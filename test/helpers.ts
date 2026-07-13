// Shared builders for engine tests: a valid Config + snapshot/position/risk with sane defaults + overrides.

import { ConfigSchema, type Config } from "../src/config/schema.js";
import type {
  MarketSnapshot,
  PositionState,
  RiskState,
  Signals,
  ReferencePrice,
  PoolState,
  CalendarState,
  Economics,
} from "../src/types/index.js";

const A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 44-char placeholder address

export function makeConfig(): Config {
  return ConfigSchema.parse({
    ticker: "MU",
    mint: { address: A, tokenProgram: "token-2022", decimals: 6, pinnedExtensions: [] },
    pool: { address: A, quoteMint: A },
    oracle: { pyth: {}, backpack: { symbol: "MU.US_USDC" } },
    risk: { maxPositionNotionalUsdc: 5000, dailyLossLimitUsdc: 250 },
  });
}

export function makeCalendar(over: Partial<CalendarState> = {}): CalendarState {
  return {
    marketOpen: true,
    isHoliday: false,
    minutesToClose: 120,
    minutesToOpen: undefined,
    isPreWeekend: false,
    withinCatalystWindow: false,
    nextEventIso: undefined,
    ...over,
  };
}

export function makeReference(over: Partial<ReferencePrice> = {}): ReferencePrice {
  return {
    value: 980,
    source: "pyth",
    timestampMs: 1_000_000,
    stalenessSec: 2,
    confidenceBps: 6,
    offHours: false,
    fallback: false,
    ...over,
  };
}

export function makePool(over: Partial<PoolState> = {}): PoolState {
  return {
    poolAddress: A,
    binStep: 20,
    activeBinId: 3448,
    activeBinPrice: 980,
    baseMint: A,
    quoteMint: A,
    ...over,
  };
}

export function makeSignals(over: Partial<Signals> = {}): Signals {
  return {
    spreadBps: 10,
    driftBins: 0,
    driftFracOfHalfWidth: 0,
    referenceBinId: 3448,
    volatilityBps: 5,
    trendBps: 0,
    venueDivergenceBps: 10,
    ...over,
  };
}

export function makeEconomics(over: Partial<Economics> = {}): Economics {
  return { trailingFeePerSecUsdc: 0, estRebalanceCostUsdc: 1, positionValueUsdc: 1000, ...over };
}

export function makeSnapshot(over: Partial<MarketSnapshot> = {}): MarketSnapshot {
  return {
    tickSeq: 1,
    timestampMs: 1_000_000,
    valid: true,
    reference: makeReference(),
    pool: makePool(),
    signals: makeSignals(),
    calendar: makeCalendar(),
    economics: makeEconomics(),
    ...over,
  };
}

export function makePosition(over: Partial<PositionState> = {}): PositionState {
  return {
    inPool: true,
    range: { lowerBinId: 3428, upperBinId: 3468, centerBinId: 3448 },
    baseAmount: 1,
    quoteAmount: 1000,
    unclaimedFeesBaseAmount: 0,
    unclaimedFeesQuoteAmount: 0,
    epochId: 1,
    offHoursMode: false,
    ...over,
  };
}

/** Out-of-pool position (no `range` key at all, per exactOptionalPropertyTypes). */
export function makePositionOut(over: Partial<PositionState> = {}): PositionState {
  return {
    inPool: false,
    baseAmount: 0,
    quoteAmount: 0,
    unclaimedFeesBaseAmount: 0,
    unclaimedFeesQuoteAmount: 0,
    epochId: undefined,
    offHoursMode: false,
    ...over,
  };
}

export function makeRisk(over: Partial<RiskState> = {}): RiskState {
  return {
    killSwitchActive: false,
    depegConfirmCount: 0,
    divergenceConfirmCount: 0,
    staleTickCount: 0,
    rebalancesToday: 0,
    dailyPnlUsdc: 0,
    circuitBreakerTripped: false,
    positionNotionalUsdc: 1000,
    secsSinceLastRebalance: undefined,
    secsSinceLastEnter: undefined,
    ...over,
  };
}
