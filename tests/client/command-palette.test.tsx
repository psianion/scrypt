// tests/client/command-palette.test.tsx
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { CommandPalette } from "../../src/client/components/CommandPalette";
import { useStore } from "../../src/client/store";

const __mockFetch = (async (url: string) => {
  if (url.includes("/api/graph/search")) {
    return new Response(JSON.stringify({ hits: [
      {
        path: "notes/test.md", title: "Test Note", score: 1,
        fts_rank: 1, sem_rank: null, hop_distance: null,
        passage: { text: "\n## Where it starts\nThe second line.", start_line: 0, end_line: 2 },
      },
    ] }));
  }
  return new Response(JSON.stringify([]));
}) as any;

function Where() {
  const location = useLocation();
  return <span data-testid="where">{location.pathname + location.search}</span>;
}
beforeEach(() => { globalThis.fetch = __mockFetch; });

beforeEach(() => {
  useStore.setState({ commandPaletteOpen: true, notes: [
    { path: "notes/recent.md", title: "Recent Note", tags: [], created: "", modified: "2026-04-11", aliases: [], domain: null, subdomain: null, identifierTags: [], topicTags: [] },
  ]});
});

afterEach(() => cleanup());

function renderPalette() {
  return render(
    <MemoryRouter>
      <CommandPalette />
    </MemoryRouter>
  );
}

describe("CommandPalette", () => {
  test("renders with search input focused", () => {
    renderPalette();
    const input = screen.getByPlaceholderText("Search notes...");
    expect(input).toBeDefined();
    expect(document.activeElement).toBe(input);
  });

  test("shows recent notes when empty", () => {
    renderPalette();
    expect(screen.getByText("Recent Note")).toBeDefined();
  });

  test("Escape closes palette", () => {
    renderPalette();
    fireEvent.keyDown(screen.getByPlaceholderText("Search notes..."), { key: "Escape" });
    expect(useStore.getState().commandPaletteOpen).toBe(false);
  });

  test("loads the notes list itself when the store has none", async () => {
    useStore.setState({ notes: [] });
    globalThis.fetch = (async (url: string) =>
      new Response(
        JSON.stringify(
          url === "/api/notes" ? [{ path: "notes/loaded.md", title: "Loaded Note", tags: [] }] : [],
        ),
      )) as any;
    renderPalette();
    expect(await screen.findByText("Loaded Note")).toBeDefined();
  });

  test("a typed query runs the hybrid search and shows each passage's first line", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      return __mockFetch(url);
    }) as any;
    renderPalette();
    fireEvent.change(screen.getByPlaceholderText("Search notes..."), {
      target: { value: "starts" },
    });
    expect(await screen.findByText("Test Note")).toBeDefined();
    expect(screen.getByText("Where it starts")).toBeDefined();
    expect(
      urls.some((u) => u.startsWith("/api/graph/search?q=starts") && u.includes("passages=1")),
    ).toBe(true);
    expect(urls.some((u) => u.startsWith("/api/search"))).toBe(false);
  });

  test("See all results opens the search screen with the query", async () => {
    render(
      <MemoryRouter>
        <CommandPalette />
        <Where />
      </MemoryRouter>,
    );
    expect(screen.queryByText("See all results")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Search notes..."), {
      target: { value: "two words" },
    });
    await screen.findByText("Test Note");
    fireEvent.click(screen.getByText("See all results"));
    expect(screen.getByTestId("where").textContent).toBe("/search?q=two%20words");
    expect(useStore.getState().commandPaletteOpen).toBe(false);
  });
});

describe("CommandPalette — Move to project action", () => {
  test("shows 'Move to project…' when currentPath is a projects/ path", () => {
    render(
      <MemoryRouter>
        <CommandPalette currentPath="projects/_inbox/research/x.md" />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Move to project/i)).toBeDefined();
  });

  test("falls back to /note/:path in the URL when currentPath is omitted", () => {
    // App.tsx renders <CommandPalette /> without props, so the palette must
    // pick up the current note from the route.
    render(
      <MemoryRouter initialEntries={["/note/projects/demo/spec/vtt.md"]}>
        <CommandPalette />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Move to project/i)).toBeDefined();
  });

  test("Move action POSTs to /api/notes/<path>/move and calls onNavigate", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url: String(url), body });
      return new Response(
        JSON.stringify({ ok: true, new_path: "projects/dbtmg/research/x.md" }),
        { status: 200 },
      );
    }) as typeof fetch;

    const navs: string[] = [];
    render(
      <MemoryRouter>
        <CommandPalette
          currentPath="projects/_inbox/research/x.md"
          onNavigate={(p) => navs.push(p)}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByText(/Move to project/i));
    fireEvent.change(screen.getByLabelText("Project"), {
      target: { value: "dbtmg" },
    });
    fireEvent.change(screen.getByLabelText("Doc type"), {
      target: { value: "research" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));

    await waitFor(() => {
      const call = calls.find((c) => c.url.includes("/move"));
      expect(call).toBeDefined();
      expect(call!.url).toContain(
        "/api/notes/projects/_inbox/research/x.md/move",
      );
      expect(call!.body).toEqual({
        project: "dbtmg",
        doc_type: "research",
      });
    });
    await waitFor(() =>
      expect(navs).toEqual(["projects/dbtmg/research/x.md"]),
    );
  });

  test("Move action rejects empty project / doc_type (no request fires)", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: unknown) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ ok: true }));
    }) as typeof fetch;

    render(
      <MemoryRouter>
        <CommandPalette currentPath="projects/_inbox/research/x.md" />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText(/Move to project/i));
    // Clear the (pre-filled) project field, then submit — must not fire.
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.some((u) => u.includes("/move"))).toBe(false);
  });

  test("Move action surfaces server error (e.g. 409 collision)", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "target exists" }), {
        status: 409,
      })) as unknown as typeof fetch;

    render(
      <MemoryRouter>
        <CommandPalette currentPath="projects/_inbox/research/x.md" />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText(/Move to project/i));
    fireEvent.change(screen.getByLabelText("Project"), {
      target: { value: "dbtmg" },
    });
    fireEvent.change(screen.getByLabelText("Doc type"), {
      target: { value: "research" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(
      await screen.findByText(/target exists|failed|error/i),
    ).toBeDefined();
  });

  test("does NOT show Move action when no currentPath", () => {
    render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/Move to project/i)).toBeNull();
  });
});
