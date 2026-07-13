// Responsibility: compute US equity market state in ET (DST-correct via luxon) from static holiday +
// earnings data. The core is a pure function over (nowMs, CalendarData) so M2 can test DST boundaries.

import { DateTime } from "luxon";
import type { CalendarState } from "../types/index.js";

const ET = "America/New_York";
const REGULAR_OPEN = { hour: 9, minute: 30 };
const REGULAR_CLOSE = { hour: 16, minute: 0 };
const EARLY_CLOSE = { hour: 13, minute: 0 };

export interface CalendarData {
  fullClose: Set<string>; // yyyy-MM-dd full market closures
  earlyClose: Set<string>; // yyyy-MM-dd half days (close 13:00 ET)
  earnings: string[]; // ISO dates (yyyy-MM-dd) of catalyst events for the ticker
}

function ymd(dt: DateTime): string {
  return dt.toFormat("yyyy-MM-dd");
}

function isTradingDay(dt: DateTime, data: CalendarData): boolean {
  if (dt.weekday >= 6) return false; // Sat/Sun
  return !data.fullClose.has(ymd(dt));
}

function closeTimeFor(dt: DateTime, data: CalendarData): DateTime {
  const t = data.earlyClose.has(ymd(dt)) ? EARLY_CLOSE : REGULAR_CLOSE;
  return dt.set({ ...t, second: 0, millisecond: 0 });
}

function openTimeFor(dt: DateTime): DateTime {
  return dt.set({ ...REGULAR_OPEN, second: 0, millisecond: 0 });
}

/** Next session open at-or-after `from`. Bounded search over the next ~10 calendar days. */
function nextOpen(from: DateTime, data: CalendarData): DateTime | undefined {
  for (let i = 0; i < 10; i++) {
    const day = from.plus({ days: i }).startOf("day");
    if (!isTradingDay(day, data)) continue;
    const open = openTimeFor(day);
    if (open >= from) return open;
  }
  return undefined;
}

/** Pure: derive full CalendarState for a given instant. */
export function computeCalendarState(
  nowMs: number,
  data: CalendarData,
  catalystExitHours: number,
): CalendarState {
  const now = DateTime.fromMillis(nowMs, { zone: ET });
  const tradingDay = isTradingDay(now, data);
  const isHoliday = now.weekday <= 5 && data.fullClose.has(ymd(now));

  let marketOpen = false;
  let minutesToClose: number | undefined;
  if (tradingDay) {
    const open = openTimeFor(now);
    const close = closeTimeFor(now, data);
    if (now >= open && now < close) {
      marketOpen = true;
      minutesToClose = close.diff(now, "minutes").minutes;
    }
  }

  let minutesToOpen: number | undefined;
  if (!marketOpen) {
    const open = nextOpen(now, data);
    if (open) minutesToOpen = open.diff(now, "minutes").minutes;
  }

  const isPreWeekend = marketOpen && now.weekday === 5; // Friday session

  // Catalyst window: any earnings date whose ET midnight is within +/- catalystExitHours of now.
  let withinCatalystWindow = false;
  let nextEventIso: string | undefined;
  let nearestFutureMs = Number.POSITIVE_INFINITY;
  const windowMs = catalystExitHours * 3_600_000;
  for (const iso of data.earnings) {
    const ev = DateTime.fromISO(iso, { zone: ET });
    if (!ev.isValid) continue;
    const evMs = ev.toMillis();
    if (Math.abs(evMs - nowMs) <= windowMs) withinCatalystWindow = true;
    if (evMs >= nowMs && evMs < nearestFutureMs) {
      nearestFutureMs = evMs;
      nextEventIso = iso;
    }
  }

  return {
    marketOpen,
    isHoliday,
    minutesToClose,
    minutesToOpen,
    isPreWeekend,
    withinCatalystWindow,
    nextEventIso,
  };
}
