// tests/client/journal-calendar.test.tsx
import { test, expect, afterEach } from "bun:test";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { JournalCalendar } from "../../src/client/components/JournalCalendar";
import { todayKey, dayKey } from "../../src/shared/date";

afterEach(cleanup);

const DAY = 86_400_000;
const today = todayKey();
const daysAgo = (n: number) => dayKey(Date.parse(`${today}T00:00:00Z`) - n * DAY);

test("shows the 35 days that end today, filled by their number of entries", () => {
  const counts = [
    { date: today, count: 5 },
    { date: daysAgo(1), count: 1 },
    { date: daysAgo(2), count: 2 },
  ];
  const { container } = render(
    <JournalCalendar counts={counts} selected={today} onSelect={() => {}} />,
  );
  const cells = [...container.querySelectorAll("[data-testid^='cal-']")];
  expect(cells.length).toBe(35);
  expect(cells[0]!.getAttribute("data-testid")).toBe(`cal-${daysAgo(34)}`);
  expect(cells[34]!.getAttribute("data-testid")).toBe(`cal-${today}`);
  expect(screen.getByTestId(`cal-${today}`).getAttribute("data-level")).toBe("3");
  expect(screen.getByTestId(`cal-${daysAgo(1)}`).getAttribute("data-level")).toBe("1");
  expect(screen.getByTestId(`cal-${daysAgo(2)}`).getAttribute("data-level")).toBe("2");
  expect(screen.getByTestId(`cal-${daysAgo(3)}`).getAttribute("data-level")).toBe("0");
});

test("marks today and the day being shown, and names each day for the keyboard", () => {
  render(<JournalCalendar counts={[{ date: daysAgo(3), count: 1 }]} selected={daysAgo(3)} onSelect={() => {}} />);
  const shown = screen.getByTestId(`cal-${daysAgo(3)}`);
  expect(shown.tagName).toBe("BUTTON");
  expect(shown.getAttribute("aria-pressed")).toBe("true");
  expect(shown.getAttribute("aria-label")).toMatch(/^\w+, \d{1,2} \w+, 1 entry$/);
  expect(shown.getAttribute("aria-current")).toBeNull();
  const todayCell = screen.getByTestId(`cal-${today}`);
  expect(todayCell.getAttribute("aria-current")).toBe("date");
  expect(todayCell.getAttribute("aria-pressed")).toBe("false");
  expect(todayCell.getAttribute("aria-label")).toMatch(/, 0 entries$/);
});

test("pressing a day selects it", () => {
  const picked: string[] = [];
  render(<JournalCalendar counts={[]} selected={today} onSelect={(d) => picked.push(d)} />);
  fireEvent.click(screen.getByTestId(`cal-${daysAgo(6)}`));
  expect(picked).toEqual([daysAgo(6)]);
});
