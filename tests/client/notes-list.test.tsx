import { describe, test, expect, afterEach, beforeEach } from "bun:test";
import { render, screen, cleanup, fireEvent, waitFor, act, within } from "@testing-library/react";
import { useStore } from "../../src/client/store";
import { BrowserRouter } from "react-router";
import { NotesList } from "../../src/client/views/NotesList";

const mockFetch = (async (url: string) => {
  if (url.startsWith("/api/notes")) {
    return new Response(
      JSON.stringify([
        {
          path: "notes/a.md",
          title: "A Note",
          tags: ["intro"],
          modified: "2026-04-12T10:00:00Z",
          created: "2026-04-10T10:00:00Z",
          aliases: [],
        },
        {
          path: "notes/b.md",
          title: "B Note",
          tags: ["project"],
          modified: "2026-04-11T10:00:00Z",
          created: "2026-04-11T10:00:00Z",
          aliases: [],
        },
      ]),
    );
  }
  return new Response("[]");
}) as any;

let originalFetch: typeof globalThis.fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

describe("NotesList", () => {
  test("loads the list again when a note changes in the vault", async () => {
    let lists = 0;
    globalThis.fetch = (async (url: string) => {
      if (url.startsWith("/api/notes")) lists++;
      return mockFetch(url);
    }) as any;
    render(
      <BrowserRouter>
        <NotesList />
      </BrowserRouter>,
    );
    await screen.findByText("A Note");
    const before = lists;
    act(() => {
      useStore.getState().noteEvent({ type: "noteCreated", path: "notes/c.md" });
    });
    await waitFor(() => expect(lists).toBe(before + 1));
  });

  test("renders all notes with titles", async () => {
    render(
      <BrowserRouter>
        <NotesList />
      </BrowserRouter>,
    );
    expect(await screen.findByText("A Note")).toBeDefined();
    expect(screen.getByText("B Note")).toBeDefined();
  });

  test("a row links to its note and shows where it is filed and when it changed", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify([
          {
            path: "projects/homelab/guide/restore-drill.md",
            title: "Restore drill",
            tags: [],
            modified: "2026-04-12T10:00:00Z",
            created: "2026-04-10T10:00:00Z",
            aliases: [],
            project: "homelab",
            doc_type: "guide",
          },
        ]),
      )) as any;
    render(
      <BrowserRouter>
        <NotesList />
      </BrowserRouter>,
    );
    const row = await screen.findByTestId("note-row");
    expect(row.getAttribute("href")).toBe("/note/projects/homelab/guide/restore-drill.md");
    expect(within(row).getByText("Restore drill")).toBeDefined();
    expect(within(row).getByText("homelab / guide")).toBeDefined();
    expect(within(row).getByText("2026-04-12")).toBeDefined();
  });

  test("leaves generated files out of the list and its count", async () => {
    const file = (path: string, title: string) => ({
      path, title, tags: [], modified: "2026-04-12T10:00:00Z", created: "2026-04-10T10:00:00Z", aliases: [],
    });
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify([
          file("SCHEMA.md", "Schema"),
          file("projects/homelab/_index.md", "homelab"),
          file("projects/homelab/guide/restore-drill.md", "Restore drill"),
        ]),
      )) as any;
    render(
      <BrowserRouter>
        <NotesList />
      </BrowserRouter>,
    );
    expect(await screen.findByText("Restore drill")).toBeDefined();
    expect(screen.getAllByTestId("note-row")).toHaveLength(1);
    expect(screen.getByText("1 notes")).toBeDefined();
  });

  test("sorts by modified desc by default", async () => {
    render(
      <BrowserRouter>
        <NotesList />
      </BrowserRouter>,
    );
    const rows = await screen.findAllByTestId("note-row");
    expect(rows[0].textContent).toContain("A Note");
    expect(rows[1].textContent).toContain("B Note");
  });

  test("filter by tag narrows the list", async () => {
    render(
      <BrowserRouter>
        <NotesList />
      </BrowserRouter>,
    );
    await screen.findByText("A Note");
    const filterInput = screen.getByPlaceholderText(/filter by tag/i);
    fireEvent.change(filterInput, { target: { value: "intro" } });
    expect(screen.queryByText("B Note")).toBeNull();
    expect(screen.getByText("A Note")).toBeDefined();
  });
});
