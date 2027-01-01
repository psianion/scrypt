import { describe, test, expect, afterEach, beforeEach } from "bun:test";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { SearchView } from "../../src/client/views/SearchView";
import { useStore } from "../../src/client/store";
import type { SearchHit } from "../../src/client/api";

function hit(over: Partial<SearchHit> & { path: string; title: string }): SearchHit {
  return { score: 1, fts_rank: 1, sem_rank: null, hop_distance: null, ...over };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

interface Answers {
  /** Answer of /api/graph/search: the hits, or a function for anything else. */
  search?: SearchHit[] | ((url: string) => Response);
  /** The whole notes list (/api/notes). */
  notes?: unknown[];
  /** Notes carrying the tag (/api/notes?tag=). */
  tagged?: unknown[];
  /** Note bodies by path (/api/notes/<path>). */
  bodies?: Record<string, string>;
}

function installFetch(answers: Answers = {}): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("/api/graph/search")) {
      const { search = [] } = answers;
      return typeof search === "function" ? search(url) : json({ hits: search });
    }
    if (url.startsWith("/api/notes?tag=")) return json(answers.tagged ?? []);
    if (url === "/api/notes") return json(answers.notes ?? []);
    if (url.startsWith("/api/notes/")) {
      const body = answers.bodies?.[url.slice("/api/notes/".length)];
      return body === undefined ? json({ error: "Not found" }, 404) : json({ content: body });
    }
    return json({});
  }) as typeof fetch;
  return calls;
}

function Where() {
  const location = useLocation();
  return <span data-testid="where">{location.pathname + location.search}</span>;
}

function renderSearch(entry = "/search") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <SearchView />
      <Where />
    </MemoryRouter>,
  );
}

const searches = (calls: string[]) => calls.filter((c) => c.startsWith("/api/graph/search"));

async function rows(count: number): Promise<HTMLElement[]> {
  await waitFor(() =>
    expect(document.querySelectorAll("[data-result-row]").length).toBe(count),
  );
  return [...document.querySelectorAll<HTMLElement>("[data-result-row]")];
}

const BEDS = hit({
  path: "projects/garden/guide/beds.md",
  title: "Raised beds",
  project: "garden",
  doc_type: "guide",
  fts_rank: 1,
  sem_rank: 2,
  passage: { text: "Fill the **beds** with compost.", start_line: 2, end_line: 3 },
});
const HEAP = hit({
  path: "loose/heap.md",
  title: "Compost heap",
  project: null,
  doc_type: null,
  fts_rank: 2,
  sem_rank: null,
  passage: { text: "Turn the heap monthly.", start_line: null, end_line: null },
});
const WORMS = hit({
  path: "projects/garden/research/worms.md",
  title: "Worms",
  project: "garden",
  doc_type: "research",
  fts_rank: null,
  sem_rank: 1,
  passage: { text: "Worms break scraps down.", start_line: 3, end_line: 8 },
});

describe("SearchView", () => {
  beforeEach(() => {
    useStore.setState({ notes: [], tabs: [], activeTab: null });
    installFetch();
  });

  afterEach(() => {
    cleanup();
    useStore.setState({ notes: [], tabs: [], activeTab: null });
  });

  test("before a query it asks for one and searches nothing", async () => {
    const calls = installFetch();
    renderSearch();
    expect(screen.getByRole("searchbox")).toBeDefined();
    expect(screen.getByText("Type to search your notes.")).toBeDefined();
    await new Promise((r) => setTimeout(r, 250));
    expect(searches(calls).length).toBe(0);
  });

  test("?q= fills the search box and runs the search with passages", async () => {
    const calls = installFetch({ search: [BEDS] });
    renderSearch("/search?q=compost");
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("compost");
    const [row] = await rows(1);
    expect(within(row!).getByText("Raised beds")).toBeDefined();
    expect(within(row!).getByText("garden / guide")).toBeDefined();
    expect(screen.getByText("1 note")).toBeDefined();
    expect(searches(calls)[0]).toBe("/api/graph/search?q=compost&passages=1");
  });

  test("a typed query is written to the URL and searched", async () => {
    const calls = installFetch({ search: [BEDS, HEAP] });
    renderSearch();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "compost" } });
    await rows(2);
    expect(screen.getByTestId("where").textContent).toBe("/search?q=compost");
    expect(screen.getByText("2 notes")).toBeDefined();
    expect(searches(calls).length).toBe(1);
  });

  test("the passage is rendered as Markdown with the query's words marked", async () => {
    installFetch({
      search: [
        hit({
          path: "a.md",
          title: "Drill",
          passage: {
            text: "**Restore** it to the spare disk, then open three `files`.",
            start_line: 0,
            end_line: 0,
          },
        }),
      ],
    });
    renderSearch("/search?q=how do I restore my files after a disk dies");
    const [row] = await rows(1);
    const marked = [...row!.querySelectorAll("mark")].map((m) => m.textContent);
    expect(marked).toEqual(["Restore", "disk", "files"]);
    // The marks sit inside what the Markdown produced.
    expect(row!.querySelector("strong mark")?.textContent).toBe("Restore");
    expect(row!.querySelector("code mark")?.textContent).toBe("files");
    expect(row!.textContent).not.toContain("**");
  });

  test("the line under a passage says where it is and how it matched", async () => {
    installFetch({ search: [BEDS, HEAP, WORMS] });
    renderSearch("/search?q=compost");
    const [beds, heap, worms] = await rows(3);
    expect(
      within(beds!).getByText("Lines 3 to 4. Matched by words and by meaning."),
    ).toBeDefined();
    expect(within(heap!).getByText("Matched by words.")).toBeDefined();
    expect(within(heap!).getByText("loose/heap.md")).toBeDefined();
    expect(within(worms!).getByText("Lines 4 to 9. Matched by meaning.")).toBeDefined();
    expect(screen.getByText("Arrow keys move, Enter opens, Esc closes.")).toBeDefined();
  });

  test("the pills and the select narrow the search by project and kind of note", async () => {
    const calls = installFetch({
      search: [BEDS],
      notes: [
        { path: "projects/garden/guide/beds.md", title: "Raised beds", project: "garden", doc_type: "guide" },
        { path: "projects/homelab/plan/nas.md", title: "NAS", project: "homelab", doc_type: "plan" },
        { path: "loose/heap.md", title: "Compost heap", project: null, doc_type: null },
      ],
    });
    renderSearch("/search?q=compost");
    const pill = (name: string) => screen.getByRole("button", { name });
    fireEvent.click(await screen.findByRole("button", { name: "garden" }));
    expect(pill("homelab")).toBeDefined();
    expect(pill("garden").getAttribute("aria-pressed")).toBe("true");
    expect(pill("Everywhere").getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => expect(searches(calls).at(-1)).toContain("project=garden"));

    fireEvent.change(screen.getByLabelText("Kind of note"), { target: { value: "guide" } });
    await waitFor(() => {
      expect(searches(calls).at(-1)).toContain("project=garden");
      expect(searches(calls).at(-1)).toContain("doc_type=guide");
    });

    fireEvent.click(pill("Everywhere"));
    await waitFor(() => {
      expect(searches(calls).at(-1)).not.toContain("project=");
      expect(searches(calls).at(-1)).toContain("doc_type=guide");
    });
  });

  test("the preview shows the current result's passage in its context", async () => {
    const body = ["# Raised beds", "Build them first.", "## Filling", "Fill the beds with compost.", "## Planting", "Plant in spring."].join("\n");
    installFetch({ search: [BEDS], bodies: { [BEDS.path]: body } });
    renderSearch("/search?q=compost");
    const preview = within(await screen.findByLabelText("Preview"));
    expect(preview.getByText("garden / guide / beds")).toBeDefined();
    expect(preview.getByRole("heading", { level: 2, name: "Raised beds" })).toBeDefined();

    const block = within(await screen.findByTestId("search-hit"));
    await waitFor(() => expect(block.getByText("Filling")).toBeDefined());
    expect(block.getByText("Fill the beds with compost.")).toBeDefined();
    expect(block.queryByText("Build them first.")).toBeNull();
    expect(block.queryByText("Plant in spring.")).toBeNull();
    expect(preview.getByText("Build them first.")).toBeDefined();
    expect(preview.getByText("Plant in spring.")).toBeDefined();
  });

  test("Open note opens the note and its tab", async () => {
    installFetch({ search: [BEDS] });
    renderSearch("/search?q=compost");
    fireEvent.click(await screen.findByRole("link", { name: "Open note" }));
    expect(screen.getByTestId("where").textContent).toBe(`/note/${BEDS.path}`);
    expect(useStore.getState().activeTab).toBe(BEDS.path);
  });

  test("Down and Up move the current result and Enter opens it", async () => {
    installFetch({ search: [BEDS, HEAP, WORMS] });
    renderSearch("/search?q=compost");
    const [beds, heap] = await rows(3);
    const box = screen.getByRole("searchbox");
    expect(beds!.getAttribute("aria-current")).toBe("true");

    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(heap!.getAttribute("aria-current")).toBe("true");
    expect(beds!.hasAttribute("aria-current")).toBe(false);
    expect(
      within(screen.getByLabelText("Preview")).getByRole("heading", { name: "Compost heap" }),
    ).toBeDefined();

    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(beds!.getAttribute("aria-current")).toBe("true");

    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.getByTestId("where").textContent).toBe(`/note/${HEAP.path}`);
    expect(useStore.getState().activeTab).toBe(HEAP.path);
  });

  test("Esc clears the query", async () => {
    installFetch({ search: [BEDS] });
    renderSearch("/search?q=compost");
    await rows(1);
    const box = screen.getByRole("searchbox") as HTMLInputElement;
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box.value).toBe("");
    expect(await screen.findByText("Type to search your notes.")).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/search");
  });

  test("a search that finds nothing says so", async () => {
    installFetch({ search: [] });
    renderSearch("/search?q=zebra");
    expect(await screen.findByText("Nothing matched. Try other words.")).toBeDefined();
    expect(screen.getByText("0 notes")).toBeDefined();
  });

  test("says so when every result only shares some of the words", async () => {
    const text = "Nothing matches closely. These notes only share some of the words.";
    installFetch({ search: [{ ...BEDS, weak: true }] });
    renderSearch("/search?q=zebra");
    await rows(1);
    expect(screen.getByText(text)).toBeDefined();
    cleanup();
    installFetch({ search: [BEDS, { ...BEDS, path: "other.md", weak: true }] });
    renderSearch("/search?q=zebra");
    await rows(2);
    expect(screen.queryByText(text)).toBeNull();
  });

  test("a relative link in a passage starts at the note it comes from", async () => {
    installFetch({
      search: [hit({ path: "projects/garden/plan/beds.md", title: "Beds", passage: { text: "See [soil](../research/soil.md).", start_line: null, end_line: null } })],
    });
    renderSearch("/search?q=soil");
    await rows(1);
    const links = [...document.querySelectorAll(".markdown a")].map((l) => l.getAttribute("href"));
    expect(links.length).toBeGreaterThan(0);
    expect(new Set(links)).toEqual(new Set(["/note/projects/garden/research/soil.md"]));
  });

  test("a failed search says so and can be tried again", async () => {
    let fail = true;
    installFetch({
      search: () => (fail ? json({ error: "hybrid search failed" }, 500) : json({ hits: [BEDS] })),
    });
    renderSearch("/search?q=compost");
    expect(await screen.findByText("The search failed.")).toBeDefined();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await rows(1);
    expect(screen.queryByText("The search failed.")).toBeNull();
  });

  test("?tag= lists the notes with that tag and shows a tag chip", async () => {
    installFetch({
      tagged: [
        { path: "projects/garden/research/tomatoes.md", title: "Tomatoes", tags: ["idea"], project: "garden", doc_type: "research" },
      ],
    });
    renderSearch("/search?tag=idea");
    const [row] = await rows(1);
    expect(within(row!).getByText("Tomatoes")).toBeDefined();
    expect(screen.getByRole("button", { name: /tag: idea/i })).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /tag: idea/i }));
    await rows(0);
    expect(screen.queryByRole("button", { name: /tag: idea/i })).toBeNull();
  });

  test("a typed query narrows the tagged notes to the search hits", async () => {
    installFetch({
      tagged: [
        { path: "a/tomatoes.md", title: "Tomatoes", tags: ["idea"] },
        { path: "a/peppers.md", title: "Peppers", tags: ["idea"] },
      ],
      search: [
        hit({ path: "a/peppers.md", title: "Peppers" }),
        hit({ path: "a/untagged.md", title: "Untagged" }),
      ],
    });
    renderSearch("/search?tag=idea");
    await rows(2);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "pep" } });
    const [row] = await rows(1);
    expect(within(row!).getByText("Peppers")).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/search?tag=idea&q=pep");
  });
});
