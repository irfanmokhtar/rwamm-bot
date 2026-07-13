// Responsibility: calendar module surface — market-state computation + static data loading.

import type { CalendarState } from "../types/index.js";

export interface CatalystSource {
  /** ISO dates of catalyst events (earnings, etc.) for a ticker. Manual JSON in v1; fetcher later. */
  eventsFor(ticker: string): string[];
}

export type { CalendarState };
export { computeCalendarState, type CalendarData } from "./market.js";
export { loadCalendarData } from "./data.js";
