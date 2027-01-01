// tests/client/sidebar.test.tsx
//
// Smoke test for the Sidebar, the note browser shown on the notes routes.
// Complements tests/client/app-shell.test.tsx (which checks where the shell
// mounts it). These tests focus on the token-class migration, the absence of
// app navigation, and the tree-area ContextMenu wiring.

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  render,
  screen,
  fireEvent,
  within,
  cleanup,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Sidebar } from "../../src/client/components/Sidebar";
import { useStore } from "../../src/client/store";

// API list endpoint — Sidebar fires api.notes.list() on mount. Stub so the
// test never makes a real network request.
const mockFetch = (async () =>
  new Response(JSON.stringify([]), {
    headers: { "Content-Type": "application/json" },
  })) as unknown as typeof fetch;

let originalFetch: typeof fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  useStore.setState({
    notes: [],
    sidebarCollapsed: false,
  });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

function renderSidebar(path = "/notes") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar />
    </MemoryRouter>,
  );
}

describe("Sidebar (Wave 1 rewrite)", () => {
  test("renders under the .sidebar token class (no tailwind chrome)", () => {
    renderSidebar();
    const sidebar = screen.getByTestId("sidebar");
    expect(sidebar.classList.contains("sidebar")).toBe(true);
    expect(sidebar.classList.contains("sidebar--collapsed")).toBe(false);
  });

  test("carries no links to other screens", () => {
    renderSidebar();
    const sidebar = screen.getByTestId("sidebar");
    for (const label of [
      "Journal",
      "Notes",
      "Tasks",
      "Search",
      "Graph",
      "Data",
      "Tags",
      "Settings",
    ]) {
      expect(within(sidebar).queryByText(label)).toBeNull();
    }
  });

  test("renders the New note row only when onNewNote is provided", () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={["/notes"]}>
        <Sidebar />
      </MemoryRouter>,
    );
    expect(screen.queryByText("New note")).toBeNull();
    rerender(
      <MemoryRouter initialEntries={["/notes"]}>
        <Sidebar onNewNote={() => {}} />
      </MemoryRouter>,
    );
    const btn = screen.getByText("New note").closest("button");
    expect(btn!.classList.contains("sidebar-item")).toBe(true);
    expect(btn!.querySelector("svg")).not.toBeNull();
  });

  test("right-clicking the folder-tree area opens a ContextMenu", () => {
    renderSidebar();
    const tree = screen.getByTestId("sidebar-tree");

    // Before right-click: no menu in body.
    expect(document.querySelector("[role='menu']")).toBeNull();

    fireEvent.contextMenu(tree, { clientX: 50, clientY: 50 });

    const menu = document.querySelector("[role='menu']");
    expect(menu).not.toBeNull();
    expect(menu!.textContent).toContain("Refresh");
    expect(menu!.textContent).toContain("Collapse all");
    expect(menu!.textContent).toContain("Show all kinds");
  });

  test("the menu shows every kind under an open project, empty ones too", () => {
    const notes = [{ path: "projects/dnd/plan/a.md", title: "A", project: "dnd", doc_type: "plan" } as any];
    // The list the sidebar loads on mount must agree with the store.
    globalThis.fetch = (async () => new Response(JSON.stringify(notes))) as unknown as typeof fetch;
    useStore.setState({ notes });
    renderSidebar();
    fireEvent.click(screen.getByText("dnd"));
    expect(screen.queryByText("architecture")).toBeNull();

    fireEvent.contextMenu(screen.getByTestId("sidebar-tree"), { clientX: 50, clientY: 50 });
    fireEvent.click(screen.getByText("Show all kinds"));
    expect(screen.getByText("architecture")).toBeDefined();
  });

  test("collapsed state renders the empty collapsed rail", () => {
    useStore.setState({ sidebarCollapsed: true });
    renderSidebar();
    const sidebar = screen.getByTestId("sidebar");
    expect(sidebar.classList.contains("sidebar--collapsed")).toBe(true);
    expect(within(sidebar).queryByTestId("sidebar-tree")).toBeNull();
  });
});
