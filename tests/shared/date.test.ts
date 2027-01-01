// tests/shared/date.test.ts
import { test, expect } from "bun:test";
import {
  isValidDayKey,
  nowIso,
  formatTime,
  formatEntryDateTime,
  formatLocalTime,
  formatLocalEntryDateTime,
} from "../../src/shared/date";

test("isValidDayKey accepts YYYY-MM-DD only", () => {
  expect(isValidDayKey("2026-06-09")).toBe(true);
  expect(isValidDayKey("2026-6-9")).toBe(false);
  expect(isValidDayKey("nope")).toBe(false);
});

test("formatTime renders 12h UTC time from an ISO", () => {
  expect(formatTime("2026-06-09T15:00:23.000Z")).toBe("3:00 PM");
  expect(formatTime("2026-06-09T00:05:00.000Z")).toBe("12:05 AM");
});

test("formatEntryDateTime renders day + 12h time in UTC", () => {
  expect(formatEntryDateTime("2026-05-12T15:00:00.000Z")).toBe("2026-05-12 · 3:00 PM");
});

test("formatLocalTime and formatLocalEntryDateTime render in the viewer's time zone", () => {
  const zone = process.env.TZ;
  process.env.TZ = "Asia/Kolkata";
  try {
    expect(formatLocalTime("2026-06-09T14:48:00.000Z")).toBe("8:18 PM");
    expect(formatLocalEntryDateTime("2026-06-09T20:00:00.000Z")).toBe("2026-06-10 · 1:30 AM");
  } finally {
    // Unset, the tests run in UTC; only naming a zone puts the clock back.
    process.env.TZ = zone ?? "UTC";
  }
});

test("nowIso returns a Z-suffixed UTC ISO", () => {
  expect(nowIso()).toMatch(/Z$/);
});
