// tests/client/note-context-panel.test.tsx
import { describe, test, expect, afterEach } from "bun:test";
import { render, screen, cleanup, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { NoteContextPanel } from "../../src/client/graph/NoteContextPanel";
import { buildSky } from "../../src/client/universe/sky";
import type { UniverseResponse, UniverseStar } from "../../src/shared/universe-types";
import type { NoteIncomingEdge } from "../../src/shared/types";

const DAY = 86_400_000;

function star(path: string, title: string, project: string, x: number, more: Partial<UniverseStar> = {}): UniverseStar {
  return {
    path, title, project, doc_type: null, constellation: project === "garden" ? 0 : 1,
    x, y: 0, z: 0, size: 1.2, modified: null, embedded: true, ...more,
  };
}

// Three garden notes in one constellation, a kitchen note in another, and a
// garden note that has no embedding yet. Compost links to Sourdough.
function sampleSky(): UniverseResponse {
  return {
    model: "test",
    galaxies: [
      { project: "garden", x: -300, y: 0, z: 0, radius: 170, tilt: [0.5, 0.2], count: 4 },
      { project: "kitchen", x: 300, y: 0, z: 0, radius: 170, tilt: [0.7, -0.3], count: 1 },
    ],
    constellations: [
      { id: 0, project: "garden", name: "soil", x: -290, y: 0, z: 0, edges: [[0, 1], [1, 2]] },
      { id: 1, project: "kitchen", name: "baking", x: 300, y: 0, z: 0, edges: [] },
    ],
    stars: [
      star("garden/compost.md", "Compost", "garden", -310, {
        modified: new Date(Date.now() - 3 * DAY - 60_000).toISOString(),
      }),
      star("garden/mulch.md", "Mulch", "garden", -290),
      star("garden/worms.md", "Worm bin", "garden", -270),
      star("kitchen/sourdough.md", "Sourdough", "kitchen", 300),
      star("garden/seeds.md", "Seeds", "garden", -250, { constellation: -1, embedded: false }),
    ],
    links: [[0, 3]],
  };
}

afterEach(() => cleanup());

function renderPanel(path: string, incoming?: NoteIncomingEdge[]) {
  render(
    <MemoryRouter>
      <NoteContextPanel path={path} sky={buildSky(sampleSky())} incoming={incoming} />
    </MemoryRouter>,
  );
  return screen.getByLabelText("About this note");
}

/** The text and target of every link in the panel, in order. */
const links = (panel: HTMLElement) =>
  within(panel).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")]);

describe("NoteContextPanel", () => {
  test("lists the nearest notes, then the linked ones with their project", () => {
    const panel = renderPanel("garden/compost.md");
    expect(within(panel).getByText("Nearest by meaning")).toBeDefined();
    expect(within(panel).getByText("Linked notes")).toBeDefined();
    expect(links(panel)).toEqual([
      ["Show in Universe", "/graph?focus=garden%2Fcompost.md"],
      ["Mulch", "/note/garden/mulch.md"],
      ["Worm bin", "/note/garden/worms.md"],
      ["Sourdough", "/note/kitchen/sourdough.md"],
      ["Sourdoughkitchen", "/note/kitchen/sourdough.md"],
    ]);
  });

  test("adds the notes that point at this one, with the reason of each", () => {
    const panel = renderPanel("garden/compost.md", [
      { source: "garden/worms.md", target: "garden/compost.md", tier: "mentions", reason: "feeds the heap" },
      { source: "kitchen/sourdough.md", target: "garden/compost.md", tier: "connected", reason: null },
    ]);
    expect(links(panel).slice(4)).toEqual([
      ["Sourdoughkitchen", "/note/kitchen/sourdough.md"],
      ["Worm bingarden", "/note/garden/worms.md"],
    ]);
    expect(within(panel).getByTitle("feeds the heap").getAttribute("href")).toBe("/note/garden/worms.md");
  });

  test("draws the note's constellation with the note named in it", () => {
    const panel = renderPanel("garden/compost.md");
    const chart = within(panel).getByRole("img");
    expect(chart.getAttribute("aria-label")).toBe("This note among the other soil notes");
    expect(chart.querySelector("text")!.textContent).toBe("Compost");
    // One disc for each of the two other notes, and a disc and a ring for this one.
    expect(chart.querySelectorAll("circle").length).toBe(4);
    // The constellation's two lines, and no curve: the linked note is in another constellation.
    expect(chart.querySelector(".note-about-lines")!.getAttribute("d")!.match(/M/g)!.length).toBe(2);
    expect(chart.querySelector(".note-about-links")!.getAttribute("d")).toBe("");
  });

  test("says when the note changed and which constellation it is part of", () => {
    const panel = renderPanel("garden/compost.md");
    expect(within(panel).getByText("Changed 3 days ago. Part of soil.")).toBeDefined();
  });

  test("leaves out what is unknown about a note with no embedding", () => {
    const panel = renderPanel("garden/seeds.md");
    expect(within(panel).getByRole("img").getAttribute("aria-label")).toBe("This note in the sky");
    expect(within(panel).queryByText("Nearest by meaning")).toBeNull();
    expect(within(panel).queryByText("Linked notes")).toBeNull();
    expect(within(panel).queryByText("Details")).toBeNull();
  });

  test("says so when the note is not in the sky yet", () => {
    const panel = renderPanel("garden/new.md");
    expect(panel.textContent).toBe("This note is not in the sky yet.");
    expect(within(panel).queryByRole("img")).toBeNull();
    expect(within(panel).queryByRole("link")).toBeNull();
  });

  test("shows nothing while the sky is on its way", () => {
    render(
      <MemoryRouter>
        <NoteContextPanel path="garden/compost.md" sky={null} />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText("About this note").textContent).toBe("");
  });
});
