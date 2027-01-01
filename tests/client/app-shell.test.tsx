// tests/client/app-shell.test.tsx
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { render, screen, fireEvent, within, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { AppContent } from "../../src/client/App";
import { useStore } from "../../src/client/store";
// App.tsx code-splits /graph via React.lazy. Pre-importing the module here
// pre-fills Bun's module cache so the dynamic import in App resolves
// synchronously inside happy-dom, sidestepping the Suspense fallback during
// the nav-routing test.
import "../../src/client/views/UniverseView";

// Mock fetch for API calls. Saved/restored per-test so the full-suite run does
// not leak into unrelated test files. Most endpoints return an empty array, but
// the journal day-bundle endpoints (/api/journal/today and /api/journal/:date)
// return an object { date, entries, tasks_due, related }, so JournalView gets
// a well-formed empty bundle instead of []. The universe endpoint likewise
// gets an empty sky.
const mockFetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input.toString();
  const isJournalBundle =
    /\/api\/journal\/(today|\d{4}-\d{2}-\d{2})(\?|$)/.test(url);
  const body = isJournalBundle
    ? { date: "1970-01-01", entries: [], tasks_due: [], related: [] }
    : url.startsWith("/api/universe")
      ? { model: "", galaxies: [], constellations: [], stars: [], links: [] }
      : [];
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
}) as any;

let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  useStore.setState({
    tabs: [],
    activeTab: null,
    notes: [],
    commandPaletteOpen: false,
    sidebarCollapsed: false,
  });
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

describe("App Shell", () => {
  test("renders the top bar with the place links on every route", () => {
    for (const path of ["/journal", "/notes", "/settings"]) {
      render(<MemoryRouter initialEntries={[path]}><AppContent /></MemoryRouter>);
      const topBar = screen.getByTestId("top-bar");
      expect(within(topBar).getByText("Universe")).toBeDefined();
      expect(within(topBar).getByText("Notes")).toBeDefined();
      expect(within(topBar).getByText("Today")).toBeDefined();
      cleanup();
    }
  });

  test("renders the sidebar only on the notes routes", () => {
    for (const path of ["/notes", "/note/a.md"]) {
      render(<MemoryRouter initialEntries={[path]}><AppContent /></MemoryRouter>);
      expect(screen.getByTestId("sidebar")).toBeDefined();
      cleanup();
    }
    for (const path of ["/journal", "/settings"]) {
      render(<MemoryRouter initialEntries={[path]}><AppContent /></MemoryRouter>);
      expect(screen.queryByTestId("sidebar")).toBeNull();
      cleanup();
    }
  });

  test("clicking a place link routes to its view", async () => {
    render(<MemoryRouter initialEntries={["/journal"]}><AppContent /></MemoryRouter>);
    fireEvent.click(within(screen.getByTestId("top-bar")).getByText("Notes"));
    await waitFor(() => {
      expect(screen.getByTestId("notes-list")).toBeDefined();
    });
  });

  test("an open note sits between the tree and the panel about it", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input) === "/api/notes/a.md"
        ? new Response(JSON.stringify({
            path: "a.md", title: "A", content: "# A", tags: [], created: "", modified: "",
            aliases: [], frontmatter: {}, backlinks: [],
          }))
        : mockFetch(input)) as any;
    render(<MemoryRouter initialEntries={["/note/a.md"]}><AppContent /></MemoryRouter>);
    await waitFor(() => {
      expect(screen.getByTestId("editor").querySelector(".cm-editor")).not.toBeNull();
    });
    const columns = [...screen.getByTestId("sidebar").parentElement!.children];
    expect(columns.map((el) => el.tagName)).toEqual(["NAV", "MAIN", "ASIDE"]);
    expect(columns[2]!.getAttribute("aria-label")).toBe("About this note");
  });

  test("the notes list has no panel beside it", () => {
    render(<MemoryRouter initialEntries={["/notes"]}><AppContent /></MemoryRouter>);
    const layout = screen.getByTestId("sidebar").parentElement!;
    expect(layout.querySelector("aside")).toBeNull();
    expect(within(layout).getByTestId("notes-list")).toBeDefined();
  });

  test("Cmd+K opens command palette", () => {
    render(<MemoryRouter initialEntries={["/journal"]}><AppContent /></MemoryRouter>);
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(useStore.getState().commandPaletteOpen).toBe(true);
  });

  test("root route / redirects to /graph", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppContent />
      </MemoryRouter>,
    );
    await waitFor(() => {
      // The module is pre-imported above, so React.lazy should resolve fast;
      // the fallback testid proves the redirect either way.
      expect(
        screen.queryByTestId("universe-view") ??
          screen.queryByTestId("universe-loading"),
      ).not.toBeNull();
    });
    const universe = within(screen.getByTestId("top-bar")).getByText("Universe");
    expect(universe.getAttribute("aria-current")).toBe("page");
  });
});
