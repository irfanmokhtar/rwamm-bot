// Responsibility: load static NYSE holiday + per-ticker earnings JSON into the CalendarData the
// market-hours function consumes. v1 is manual JSON; a fetcher can replace this without engine changes.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CalendarData } from "./market.js";

interface HolidaysFile {
  fullClose: Record<string, string[]>;
  earlyClose: Record<string, string[]>;
}

function flatten(byYear: Record<string, string[]>): string[] {
  return Object.entries(byYear)
    .filter(([k]) => /^\d{4}$/.test(k)) // ignore "_note" keys
    .flatMap(([, dates]) => dates);
}

export function loadCalendarData(calendarDir: string, ticker: string): CalendarData {
  const holidays = JSON.parse(
    readFileSync(resolve(calendarDir, "nyse-holidays.json"), "utf8"),
  ) as HolidaysFile;
  const earnings = JSON.parse(
    readFileSync(resolve(calendarDir, "earnings.json"), "utf8"),
  ) as Record<string, string[]>;

  return {
    fullClose: new Set(flatten(holidays.fullClose)),
    earlyClose: new Set(flatten(holidays.earlyClose)),
    earnings: earnings[ticker] ?? [],
  };
}
