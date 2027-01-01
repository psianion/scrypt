// tests/client/journal-view.test.tsx
import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { JournalView } from "../../src/client/views/JournalView";
import { api, type JournalDay } from "../../src/client/api";
import { todayKey, dayKey, formatDayHeading } from "../../src/shared/date";

const DAY = 86_400_000;
const today = todayKey();
const yesterday = dayKey(Date.parse(`${today}T00:00:00Z`) - DAY);

function bundle(over: Partial<JournalDay> = {}): JournalDay {
  return {
    date: today,
    entries: [
      { id: `${today}T15:00:00.000Z`, displayTime: "3:00 PM", body: "Ran the **restore drill**.\n\n- Prune old snapshots" },
      { id: `${today}T09:20:00.000Z`, displayTime: "9:20 AM", body: "Sowed the peppers." },
    ],
    tasks_due: [{ id: 1, title: "do laundry", status: "open" } as JournalDay["tasks_due"][number]],
    related: [{ path: "projects/homelab/guide/restore-drill.md", title: "Restore drill checklist", score: 0.5 }],
    ...over,
  };
}

const original = { journal: { ...api.journal }, tasks: { ...api.tasks } };

/** Replaces the journal and task calls the screen makes; `day` is what every day loads as. */
function stubApi(day: JournalDay = bundle()) {
  api.journal.today = mock(async () => day) as any;
  api.journal.day = mock(async () => day) as any;
  api.journal.calendar = mock(async () => [{ date: today, count: day.entries.length }]) as any;
  api.journal.addEntry = mock(async () => day) as any;
  api.tasks.update = mock(async () => ({})) as any;
}

function renderView() {
  return render(
    <MemoryRouter>
      <JournalView />
    </MemoryRouter>,
  );
}

beforeEach(() => stubApi());

afterEach(() => {
  cleanup();
  Object.assign(api.journal, original.journal);
  Object.assign(api.tasks, original.tasks);
});

describe("Today", () => {
  test("heads the day with its date and the number of entries", async () => {
    renderView();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe(formatDayHeading(today));
    expect(heading.textContent).toMatch(/^\w+, \d{1,2} \w+$/);
    expect(await screen.findByText("2 entries today")).toBeDefined();
  });

  test("says so when nothing was written yet", async () => {
    stubApi(bundle({ entries: [] }));
    renderView();
    expect(await screen.findByText("No entries yet")).toBeDefined();
  });

  test("shows each entry with its time and its markdown rendered", async () => {
    renderView();
    const entry = await screen.findByTestId(`entry-${today}T15:00:00.000Z`);
    expect(within(entry).getByText("3:00 PM")).toBeDefined();
    expect(entry.querySelector("strong")!.textContent).toBe("restore drill");
    expect(entry.querySelector("li")!.textContent).toBe("Prune old snapshots");
    expect(entry.textContent).not.toContain("**");
  });

  test("shows an entry's time in the viewer's own time zone", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "Asia/Kolkata";
    try {
      renderView();
      const entry = await screen.findByTestId(`entry-${today}T15:00:00.000Z`);
      const time = entry.querySelector("time")!;
      expect(time.textContent).toBe("8:30 PM");
      expect(time.getAttribute("title")).toBe(`${today} · 8:30 PM`);
      expect(time.getAttribute("datetime")).toBe(`${today}T15:00:00.000Z`);
    } finally {
      // Unset, the tests run in UTC; only naming a zone puts the clock back.
      process.env.TZ = zone ?? "UTC";
    }
  });

  test("Ctrl+Enter in the composer adds the entry", async () => {
    renderView();
    const composer = screen.getByLabelText("New entry");
    fireEvent.change(composer, { target: { value: "new thought" } });
    fireEvent.keyDown(composer, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(api.journal.addEntry).toHaveBeenCalledWith(today, "new thought"));
    await waitFor(() => expect((composer as HTMLTextAreaElement).value).toBe(""));
  });

  test("Enter alone does not add the entry, the Add entry button does", async () => {
    renderView();
    const composer = screen.getByLabelText("New entry");
    fireEvent.change(composer, { target: { value: "new thought" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(api.journal.addEntry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Add entry"));
    await waitFor(() => expect(api.journal.addEntry).toHaveBeenCalledWith(today, "new thought"));
  });

  test("pressing a day in the grid loads that day", async () => {
    renderView();
    await screen.findByText("2 entries today");
    expect(screen.queryByRole("button", { name: "Today" })).toBeNull();

    fireEvent.click(screen.getByTestId(`cal-${yesterday}`));
    await waitFor(() => expect(api.journal.day).toHaveBeenCalledWith(yesterday));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(formatDayHeading(yesterday));
    expect(await screen.findByText("2 entries")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(formatDayHeading(today));
  });

  test("the previous and next buttons step a day at a time", async () => {
    renderView();
    fireEvent.click(screen.getByLabelText("Previous day"));
    await waitFor(() => expect(api.journal.day).toHaveBeenCalledWith(yesterday));
    fireEvent.click(screen.getByLabelText("Next day"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(formatDayHeading(today));
  });

  test("ticking a task completes it through the task update", async () => {
    renderView();
    const box = (await screen.findByLabelText("do laundry")) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(api.tasks.update).toHaveBeenCalledWith(1, { status: "closed" }));
    expect(screen.getByText("All tasks").getAttribute("href")).toBe("/tasks");
  });

  test("links the notes close to the day's entries", async () => {
    renderView();
    const link = (await screen.findByText("Restore drill checklist")).closest("a")!;
    expect(link.getAttribute("href")).toBe("/note/projects/homelab/guide/restore-drill.md");
    expect(within(link).getByText("homelab")).toBeDefined();
    expect(screen.getByText("Close to what you wrote today")).toBeDefined();
  });

  test("hides the card of close notes when there are none", async () => {
    stubApi(bundle({ related: [] }));
    renderView();
    await screen.findByText("2 entries today");
    expect(screen.queryByTestId("journal-related")).toBeNull();
    expect(screen.queryByText(/Close to what you wrote/)).toBeNull();
  });
});
