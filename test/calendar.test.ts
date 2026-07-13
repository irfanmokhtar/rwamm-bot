import { describe, it, expect } from "vitest";
import { DateTime } from "luxon";
import { computeCalendarState, type CalendarData } from "../src/calendar/index.js";

const ET = "America/New_York";

function et(y: number, mo: number, d: number, h: number, mi: number): number {
  return DateTime.fromObject({ year: y, month: mo, day: d, hour: h, minute: mi }, { zone: ET }).toMillis();
}

function data(over: Partial<CalendarData> = {}): CalendarData {
  return {
    fullClose: new Set(["2026-07-03"]),
    earlyClose: new Set(["2026-11-27"]),
    earnings: [],
    ...over,
  };
}

describe("calendar — regular sessions", () => {
  it("open mid-session on a summer weekday (EDT)", () => {
    // 2026-07-13 is a Monday
    const s = computeCalendarState(et(2026, 7, 13, 10, 0), data(), 24);
    expect(s.marketOpen).toBe(true);
    expect(s.minutesToClose).toBeGreaterThan(0);
  });

  it("open mid-session on a winter weekday (EST) — DST-correct", () => {
    // 2026-01-05 is a Monday, EST
    const s = computeCalendarState(et(2026, 1, 5, 9, 31), data(), 24);
    expect(s.marketOpen).toBe(true);
  });

  it("closed just before the 09:30 open", () => {
    const s = computeCalendarState(et(2026, 7, 13, 9, 15), data(), 24);
    expect(s.marketOpen).toBe(false);
    expect(s.minutesToOpen).toBeGreaterThan(0);
    expect(s.minutesToOpen).toBeLessThan(20);
  });

  it("closed after the 16:00 close", () => {
    const s = computeCalendarState(et(2026, 7, 13, 16, 30), data(), 24);
    expect(s.marketOpen).toBe(false);
  });

  it("exactly at 09:30 is open; exactly at 16:00 is closed", () => {
    expect(computeCalendarState(et(2026, 7, 13, 9, 30), data(), 24).marketOpen).toBe(true);
    expect(computeCalendarState(et(2026, 7, 13, 16, 0), data(), 24).marketOpen).toBe(false);
  });
});

describe("calendar — weekends & holidays", () => {
  it("weekend is closed but not a holiday", () => {
    // 2026-07-11 is a Saturday
    const s = computeCalendarState(et(2026, 7, 11, 12, 0), data(), 24);
    expect(s.marketOpen).toBe(false);
    expect(s.isHoliday).toBe(false);
  });

  it("full-close holiday is closed and flagged", () => {
    const s = computeCalendarState(et(2026, 7, 3, 11, 0), data(), 24);
    expect(s.marketOpen).toBe(false);
    expect(s.isHoliday).toBe(true);
  });

  it("early-close day is closed at 14:00 (13:00 ET close)", () => {
    const s = computeCalendarState(et(2026, 11, 27, 14, 0), data(), 24);
    expect(s.marketOpen).toBe(false);
  });

  it("early-close day is open at 12:00", () => {
    const s = computeCalendarState(et(2026, 11, 27, 12, 0), data(), 24);
    expect(s.marketOpen).toBe(true);
  });
});

describe("calendar — pre-weekend & catalyst", () => {
  it("Friday session flags isPreWeekend", () => {
    // 2026-07-17 is a Friday
    const s = computeCalendarState(et(2026, 7, 17, 15, 0), data(), 24);
    expect(s.marketOpen).toBe(true);
    expect(s.isPreWeekend).toBe(true);
  });

  it("non-Friday session does not flag isPreWeekend", () => {
    const s = computeCalendarState(et(2026, 7, 13, 15, 0), data(), 24);
    expect(s.isPreWeekend).toBe(false);
  });

  it("catalyst within window is flagged", () => {
    const now = et(2026, 7, 13, 12, 0);
    const eventIso = DateTime.fromMillis(now, { zone: ET }).plus({ hours: 12 }).toFormat("yyyy-MM-dd");
    const s = computeCalendarState(now, data({ earnings: [eventIso] }), 24);
    expect(s.withinCatalystWindow).toBe(true);
  });

  it("catalyst outside window is not flagged", () => {
    const now = et(2026, 7, 13, 12, 0);
    const s = computeCalendarState(now, data({ earnings: ["2026-08-01"] }), 24);
    expect(s.withinCatalystWindow).toBe(false);
    expect(s.nextEventIso).toBe("2026-08-01");
  });
});
