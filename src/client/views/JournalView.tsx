// src/client/views/JournalView.tsx
import { useEffect, useState, useCallback } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api, type JournalDay } from "../api";
import { JournalCalendar } from "../components/JournalCalendar";
import { ActivityStrip } from "../components/ActivityStrip";
import { deriveProjectDocType } from "../components/FolderTree.helpers";
import { Markdown } from "../ui/Markdown";
import { todayKey, dayKey, formatLocalTime, formatLocalEntryDateTime, formatDayHeading } from "../../shared/date";
import "./JournalView.css";

const DAY = 86_400_000;

/** The day key `days` after `date`, or before it when `days` is negative. */
function shiftDay(date: string, days: number): string {
  return dayKey(Date.parse(`${date}T00:00:00Z`) + days * DAY);
}

export function JournalView() {
  const [date, setDate] = useState(todayKey());
  const [day, setDay] = useState<JournalDay | null>(null);
  const [counts, setCounts] = useState<{ date: string; count: number }[]>([]);
  const [draft, setDraft] = useState("");
  const [todo, setTodo] = useState("");

  const load = useCallback(async (d: string) => {
    const bundle = d === todayKey() ? await api.journal.today() : await api.journal.day(d);
    setDay(bundle);
  }, []);

  useEffect(() => {
    load(date).catch(() => setDay(null));
  }, [date, load]);

  useEffect(() => {
    // The grid in the rail shows the 35 days that end today.
    const to = todayKey();
    api.journal.calendar(shiftDay(to, -34), to).then(setCounts).catch(() => setCounts([]));
  }, [day]);

  async function saveEntry() {
    if (!draft.trim()) return;
    const updated = await api.journal.addEntry(date, draft);
    setDraft("");
    setDay(updated);
  }
  async function addTask() {
    if (!todo.trim()) return;
    await api.tasks.create({
      title: todo,
      type: "CUSTOM",
      due_date: date,
      note_path: `journal/${date}.md`,
      client_tag: `ui-${date}-${Date.now()}`,
    });
    setTodo("");
    load(date);
  }
  async function toggleTask(id: number, status: string) {
    await api.tasks.update(id, { status: status === "closed" ? "open" : "closed" });
    load(date);
  }

  const isToday = date === todayKey();
  const entries = day?.entries ?? [];
  const related = day?.related ?? [];
  const countLine =
    entries.length === 0
      ? isToday ? "No entries yet" : "No entries"
      : `${entries.length} ${entries.length === 1 ? "entry" : "entries"}${isToday ? " today" : ""}`;

  return (
    <div data-testid="journal-view" className="today">
      <div className="today-layout">
        <div className="today-day">
          <div className="today-head">
            <h1 className="today-title">{formatDayHeading(date)}</h1>
            <div className="today-nav">
              {!isToday && (
                <button
                  type="button"
                  className="atlas-press atlas-pill"
                  onClick={() => setDate(todayKey())}
                >
                  Today
                </button>
              )}
              <button
                type="button"
                className="atlas-press atlas-pill today-nav-round"
                aria-label="Previous day"
                title="Previous day"
                onClick={() => setDate(shiftDay(date, -1))}
              >
                <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="atlas-press atlas-pill today-nav-round"
                aria-label="Next day"
                title="Next day"
                onClick={() => setDate(shiftDay(date, 1))}
              >
                <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          </div>
          <p className="today-count">{countLine}</p>

          <form
            className="today-composer"
            onSubmit={(ev) => {
              ev.preventDefault();
              saveEntry();
            }}
          >
            <label htmlFor="today-entry" className="atlas-label">
              New entry
            </label>
            <textarea
              id="today-entry"
              data-testid="journal-composer"
              value={draft}
              onChange={(ev) => setDraft(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
                  ev.preventDefault();
                  saveEntry();
                }
              }}
              placeholder="What happened, what did you learn"
              rows={3}
            />
            <div className="today-composer-foot">
              <span className="atlas-label">Markdown works here. Ctrl Enter saves.</span>
              <button
                type="submit"
                data-testid="journal-composer-save"
                className="atlas-press atlas-pill atlas-pill--solid"
              >
                Add entry
              </button>
            </div>
          </form>

          {entries.map((e) => (
            <article key={e.id} data-testid={`entry-${e.id}`} className="today-entry">
              <time dateTime={e.id} title={formatLocalEntryDateTime(e.id)}>
                {formatLocalTime(e.id)}
              </time>
              <Markdown source={e.body} className="today-entry-body" notePath={`journal/${date}.md`} />
            </article>
          ))}
        </div>

        <aside className="today-rail" data-testid="journal-aside" aria-label="Around this day">
          <section className="today-card">
            <h2 className="atlas-label">Last five weeks</h2>
            <JournalCalendar counts={counts} selected={date} onSelect={setDate} />
          </section>

          <section className="today-card">
            <div className="today-card-head">
              <h2 className="atlas-label">{isToday ? "Due today" : "Due that day"}</h2>
              <Link to="/tasks" className="today-link">
                All tasks
              </Link>
            </div>
            {day?.tasks_due.map((t) => (
              <label
                key={t.id}
                className="today-task"
                data-done={t.status === "closed" ? "" : undefined}
              >
                <input
                  type="checkbox"
                  checked={t.status === "closed"}
                  onChange={() => toggleTask(t.id, t.status)}
                />
                <span>{t.title}</span>
              </label>
            ))}
            <form
              onSubmit={(ev) => {
                ev.preventDefault();
                addTask();
              }}
            >
              <input
                data-testid="journal-todo"
                aria-label="Add a task for this day"
                value={todo}
                onChange={(ev) => setTodo(ev.target.value)}
                placeholder="Add a task"
                className="today-field"
              />
            </form>
          </section>

          {related.length > 0 && (
            <section className="today-card" data-testid="journal-related">
              <h2 className="atlas-label">
                Close to what you wrote {isToday ? "today" : "that day"}
              </h2>
              {related.map((r) => (
                <Link
                  key={r.path}
                  to={`/note/${r.path}`}
                  title={r.score.toFixed(2)}
                  className="atlas-press atlas-row"
                >
                  <span className="atlas-row-name">{r.title}</span>
                  <span className="atlas-row-note">{deriveProjectDocType(r.path).project}</span>
                </Link>
              ))}
            </section>
          )}

          <ActivityStrip />
        </aside>
      </div>
    </div>
  );
}
