// tests/client/universe-view.test.tsx
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { act, render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { UniverseView } from "../../src/client/views/UniverseView";
import { useStore } from "../../src/client/store";
import type { UniverseResponse, UniverseStar } from "../../src/shared/universe-types";

const DAY = 86_400_000;

function star(path: string, title: string, project: string, x: number, more: Partial<UniverseStar> = {}): UniverseStar {
  return {
    path, title, project, doc_type: null, constellation: project === "garden" ? 0 : 1,
    x, y: 0, z: 0, size: 1.2, modified: null, embedded: true, ...more,
  };
}

function sampleSky(): UniverseResponse {
  return {
    model: "test",
    galaxies: [
      { project: "garden", x: -300, y: 0, z: 0, radius: 170, tilt: [0.5, 0.2], count: 3 },
      { project: "kitchen", x: 300, y: 0, z: 0, radius: 170, tilt: [0.7, -0.3], count: 1 },
    ],
    constellations: [
      { id: 0, project: "garden", name: "soil", x: -290, y: 0, z: 0, edges: [[0, 1], [1, 2]] },
      { id: 1, project: "kitchen", name: "baking", x: 300, y: 0, z: 0, edges: [] },
    ],
    stars: [
      star("garden/compost.md", "Compost", "garden", -310, {
        doc_type: "guide",
        modified: new Date(Date.now() - 3 * DAY - 60_000).toISOString(),
      }),
      star("garden/mulch.md", "Mulch", "garden", -290),
      star("garden/worms.md", "Worm bin", "garden", -270),
      star("kitchen/sourdough.md", "Sourdough", "kitchen", 300),
    ],
    links: [[0, 3]],
  };
}

const emptySky: UniverseResponse = { model: "test", galaxies: [], constellations: [], stars: [], links: [] };

let calls: string[] = [];

/** Serves the sky (or a 500 when there is none) and the given search hits. */
function installFetch(sky: UniverseResponse | null, hits: string[] = []) {
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("/api/universe")) {
      return sky
        ? new Response(JSON.stringify(sky), { status: 200 })
        : new Response("nope", { status: 500 });
    }
    return new Response(JSON.stringify({ hits: hits.map((path) => ({ path, title: path })) }), { status: 200 });
  }) as typeof fetch;
}

const skyFetches = () => calls.filter((url) => url.startsWith("/api/universe")).length;

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

function renderView(entry = "/graph") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/graph" element={<UniverseView />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  calls = [];
  useStore.setState({ tabs: [], activeTab: null, vaultRevision: 0 });
});

afterEach(() => {
  cleanup();
  useStore.setState({ tabs: [], activeTab: null, vaultRevision: 0 });
});

describe("UniverseView", () => {
  test("lists the projects with their note counts", async () => {
    installFetch(sampleSky());
    renderView();
    const projects = await screen.findByLabelText("Projects");
    const rows = within(projects).getAllByRole("button");
    expect(rows.map((row) => row.textContent)).toEqual(["garden3", "kitchen1"]);
    expect(screen.getByText("Drag to turn. Scroll to zoom. Right-drag to move. Rays mark notes changed this month.")).toBeDefined();
    for (const label of ["Zoom out", "Zoom in", "Show everything"]) {
      expect(screen.getByLabelText(label)).toBeDefined();
    }
  });

  test("shows nothing over the chart while the sky loads", () => {
    installFetch(sampleSky());
    renderView();
    const view = screen.getByTestId("universe-view");
    expect(view.querySelector("canvas")).not.toBeNull();
    expect(view.children.length).toBe(1);
  });

  test("shows the empty state for a sky with no stars", async () => {
    installFetch(emptySky);
    renderView();
    expect(await screen.findByText("The sky is empty.")).toBeDefined();
    expect(screen.getByText("Every note you write becomes a star.")).toBeDefined();
    expect(screen.getByText("Write a note").getAttribute("href")).toBe("/notes");
    expect(screen.getByTestId("universe-view").querySelector("canvas")).not.toBeNull();
    expect(screen.queryByLabelText("Projects")).toBeNull();
  });

  test("shows the error state, and loads on Try again", async () => {
    installFetch(null);
    renderView();
    expect(await screen.findByText("Could not load the sky.")).toBeDefined();
    installFetch(sampleSky());
    fireEvent.click(screen.getByText("Try again"));
    expect(await screen.findByLabelText("Projects")).toBeDefined();
    expect(screen.queryByText("Could not load the sky.")).toBeNull();
  });

  test("clicking a project puts it in the breadcrumb, and Universe takes it out", async () => {
    installFetch(sampleSky());
    renderView();
    const projects = await screen.findByLabelText("Projects");
    const crumbs = screen.getByLabelText("Position");
    expect(crumbs.textContent).toBe("Universe");
    const kitchen = within(projects).getByText("kitchen").closest("button")!;
    fireEvent.click(kitchen);
    expect(crumbs.textContent).toBe("Universe/kitchen");
    expect(kitchen.getAttribute("aria-current")).toBe("true");
    fireEvent.click(within(crumbs).getByText("Universe"));
    expect(crumbs.textContent).toBe("Universe");
  });

  test("search lights title matches at once, then the hits of the search API", async () => {
    installFetch(sampleSky(), ["garden/mulch.md", "not/in/the/sky.md"]);
    renderView();
    const field = await screen.findByLabelText("Search notes");
    fireEvent.change(field, { target: { value: "sour" } });
    expect(screen.getByText("1 star")).toBeDefined();
    expect(await screen.findByText("2 stars")).toBeDefined();
    expect(calls).toContain("/api/graph/search?q=sour");

    fireEvent.change(field, { target: { value: "" } });
    expect(screen.queryByText("2 stars")).toBeNull();
    expect(screen.queryByText("1 star")).toBeNull();
  });

  test("a burst of typing asks the search API once", async () => {
    installFetch(sampleSky());
    renderView();
    const field = await screen.findByLabelText("Search notes");
    for (const value of ["c", "co", "com"]) fireEvent.change(field, { target: { value } });
    await waitFor(() => expect(calls).toContain("/api/graph/search?q=com"));
    expect(calls.filter((url) => url.startsWith("/api/graph/search")).length).toBe(1);
  });

  test("a selected star shows its card", async () => {
    installFetch(sampleSky());
    renderView("/graph?focus=garden%2Fcompost.md");
    const card = await screen.findByLabelText("Selected note");
    expect(within(card).getByRole("heading", { level: 2 }).textContent).toBe("Compost");
    expect(within(card).getByText("soil · guide")).toBeDefined();
    expect(within(card).getByText("Changed 3 days ago")).toBeDefined();
    expect(within(card).getByText("Nearest by meaning")).toBeDefined();
    expect(within(card).getByText("Linked notes")).toBeDefined();
    const rows = within(card).getAllByRole("button").map((row) => row.textContent);
    expect(rows).toEqual(["", "Mulch", "Worm bin", "Sourdough", "Sourdoughkitchen", "Open note"]);
    expect(screen.getByLabelText("Position").textContent).toBe("Universe/garden/soil");
  });

  test("entries in the card select that star, and Open note opens it", async () => {
    installFetch(sampleSky());
    renderView("/graph?focus=garden%2Fcompost.md");
    const card = await screen.findByLabelText("Selected note");
    fireEvent.click(within(card).getByText("Mulch"));
    expect(within(card).getByRole("heading", { level: 2 }).textContent).toBe("Mulch");
    expect(within(card).getByText("No linked notes yet")).toBeDefined();
    expect(within(card).queryByText(/^Changed/)).toBeNull();

    fireEvent.click(within(card).getByText("Open note"));
    expect(screen.getByTestId("where").textContent).toBe("/note/garden/mulch.md");
    expect(useStore.getState().tabs).toEqual([{ path: "garden/mulch.md", title: "Mulch" }]);
    expect(useStore.getState().activeTab).toBe("garden/mulch.md");
  });

  test("closing the card clears the selection", async () => {
    installFetch(sampleSky());
    renderView("/graph?focus=kitchen%2Fsourdough.md");
    fireEvent.click(await screen.findByLabelText("Close note"));
    expect(screen.queryByLabelText("Selected note")).toBeNull();
    expect(screen.getByLabelText("Position").textContent).toBe("Universe/kitchen");
  });

  test("fetches the sky again, once, after a burst of vault changes", async () => {
    installFetch(sampleSky());
    renderView();
    await screen.findByLabelText("Projects");
    expect(skyFetches()).toBe(1);
    const grown = sampleSky();
    grown.galaxies[1]!.count = 2;
    installFetch(grown);
    act(() => {
      for (let i = 0; i < 3; i++) useStore.getState().noteEvent({ type: "noteChanged", path: "garden/mulch.md" });
    });
    await waitFor(() => expect(skyFetches()).toBe(2), { timeout: 3000 });
    await waitFor(() => {
      expect(within(screen.getByLabelText("Projects")).getAllByRole("button")[1]!.textContent).toBe("kitchen2");
    });
    expect(skyFetches()).toBe(2);
  });
});
