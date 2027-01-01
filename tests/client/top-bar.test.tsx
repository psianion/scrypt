// tests/client/top-bar.test.tsx
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { TopBar } from "../../src/client/components/TopBar";
import { useStore } from "../../src/client/store";

beforeEach(() => {
  useStore.setState({ theme: "dark", commandPaletteOpen: false });
});

afterEach(() => {
  cleanup();
  useStore.setState({ theme: "dark", commandPaletteOpen: false });
  // toggleTheme persists its choice; keep it out of other test files.
  localStorage.removeItem("scrypt.theme");
});

function renderTopBar(path = "/graph") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <TopBar />
    </MemoryRouter>,
  );
}

describe("TopBar", () => {
  test("renders the three place links with their hrefs", () => {
    renderTopBar();
    expect(screen.getByText("Universe").getAttribute("href")).toBe("/graph");
    expect(screen.getByText("Notes").getAttribute("href")).toBe("/notes");
    expect(screen.getByText("Today").getAttribute("href")).toBe("/journal");
  });

  test("marks the current place with aria-current", () => {
    const cases: [string, string][] = [
      ["/graph", "Universe"],
      ["/notes", "Notes"],
      ["/note/x.md", "Notes"],
      ["/journal", "Today"],
    ];
    for (const [path, current] of cases) {
      renderTopBar(path);
      for (const label of ["Universe", "Notes", "Today"]) {
        expect(screen.getByText(label).getAttribute("aria-current")).toBe(
          label === current ? "page" : null,
        );
      }
      cleanup();
    }
  });

  test("marks no place as current on other routes", () => {
    renderTopBar("/settings");
    for (const label of ["Universe", "Notes", "Today"]) {
      expect(screen.getByText(label).hasAttribute("aria-current")).toBe(false);
    }
  });

  test("links to settings", () => {
    renderTopBar();
    expect(screen.getByLabelText("Settings").getAttribute("href")).toBe(
      "/settings",
    );
  });

  test("search button opens the command palette", () => {
    renderTopBar();
    fireEvent.click(screen.getByText("Search").closest("button")!);
    expect(useStore.getState().commandPaletteOpen).toBe(true);
  });

  test("theme button toggles the store theme and its label", () => {
    renderTopBar();
    fireEvent.click(screen.getByLabelText("Switch to light theme"));
    expect(useStore.getState().theme).toBe("light");
    fireEvent.click(screen.getByLabelText("Switch to dark theme"));
    expect(useStore.getState().theme).toBe("dark");
    expect(screen.getByLabelText("Switch to light theme")).toBeDefined();
  });
});
