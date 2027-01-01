// src/client/components/JournalCalendar.tsx
import { todayKey, dayKey, formatDayHeading } from "../../shared/date";
import "./JournalCalendar.css";

interface Props {
  counts: { date: string; count: number }[];
  selected: string;
  onSelect: (date: string) => void;
}

const DAY = 86_400_000;
const DAYS = 35;
const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];

/** How strongly a day is filled, 0 to 3, from the number of its entries. */
function level(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  return 3;
}

/** The last five weeks as a grid of days that ends today. Pressing a day selects it. */
export function JournalCalendar({ counts, selected, onSelect }: Props) {
  const byDate = new Map(counts.map((c) => [c.date, c.count]));
  // Anchor on the UTC day key (matches `selected`) so the last cell is always
  // "today" with no local/UTC off-by-one.
  const today = todayKey();
  const end = Date.parse(`${today}T00:00:00Z`);
  const cells = Array.from({ length: DAYS }, (_, i) => {
    const date = dayKey(end - (DAYS - 1 - i) * DAY);
    return { date, count: byDate.get(date) ?? 0 };
  });
  // A column holds the same weekday in every row, so the first week names them.
  const firstWeekday = new Date(end - (DAYS - 1) * DAY).getUTCDay();

  return (
    <div
      className="journal-calendar"
      data-testid="journal-calendar"
      role="group"
      aria-label="Entries per day over the last five weeks"
    >
      {WEEKDAYS.map((_, i) => (
        <span key={i} className="journal-calendar-weekday" aria-hidden="true">
          {WEEKDAYS[(firstWeekday + i) % 7]}
        </span>
      ))}
      {cells.map((c) => (
        <button
          key={c.date}
          type="button"
          data-testid={`cal-${c.date}`}
          data-level={level(c.count)}
          aria-label={`${formatDayHeading(c.date)}, ${c.count} ${c.count === 1 ? "entry" : "entries"}`}
          aria-pressed={c.date === selected}
          aria-current={c.date === today ? "date" : undefined}
          className="journal-calendar-day"
          onClick={() => onSelect(c.date)}
        />
      ))}
    </div>
  );
}
