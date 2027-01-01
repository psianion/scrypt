// tests/client/editor.test.tsx
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { act, render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { EditorView } from "@codemirror/view";
import { Editor } from "../../src/client/views/Editor";
import { useStore } from "../../src/client/store";

let lastFetchUrl = "";
let lastFetchMethod = "";
const __mockFetch = (async (url: string, init?: RequestInit) => {
  lastFetchUrl = url;
  lastFetchMethod = init?.method || "GET";
  if (url.includes("/api/notes/") && !init?.method) {
    return new Response(JSON.stringify({
      path: "notes/test.md", title: "Test", content: "# Test\n\nHello [[linked]].",
      tags: [], created: "", modified: "", aliases: [], frontmatter: {},
      backlinks: [{ sourcePath: "notes/other.md", sourceTitle: "Other", context: "See [[test]]" }],
    }));
  }
  return new Response(JSON.stringify({}));
}) as any;
beforeEach(() => { globalThis.fetch = __mockFetch; });

beforeEach(() => {
  lastFetchUrl = "";
  lastFetchMethod = "";
  useStore.setState({ currentNote: null });
});

afterEach(() => cleanup());

function renderEditor(path = "notes/test.md") {
  return render(
    <MemoryRouter initialEntries={[`/note/${path}`]}>
      <Routes>
        <Route path="/note/*" element={<Editor />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("Editor", () => {
  test("fetches note and sets currentNote in store", async () => {
    renderEditor();
    await waitFor(() => {
      expect(useStore.getState().currentNote).not.toBeNull();
    });
    expect(useStore.getState().currentNote!.path).toBe("notes/test.md");
  });

  test("renders CodeMirror editor element", async () => {
    renderEditor();
    await waitFor(() => {
      const editor = screen.getByTestId("editor");
      expect(editor.querySelector(".cm-editor")).not.toBeNull();
    });
  });

  test("saves content on Cmd+S", async () => {
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId("editor").querySelector(".cm-editor")).not.toBeNull();
    });
    lastFetchUrl = "";
    lastFetchMethod = "";
    fireEvent.keyDown(document, { key: "s", metaKey: true });
    await waitFor(() => {
      expect(lastFetchMethod).toBe("PUT");
    });
  });
});

describe("Editor header", () => {
  /** Serves the note as the default mock does, and a sky that holds it. */
  function installSky(embedded: boolean) {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/universe")) {
        return new Response(JSON.stringify({
          model: "test", galaxies: [], constellations: [], links: [],
          stars: [{
            path: "notes/test.md", title: "Test", project: "notes", doc_type: null,
            constellation: -1, x: 0, y: 0, z: 0, size: 1, modified: null, embedded,
          }],
        }));
      }
      return __mockFetch(url, init);
    }) as any;
  }

  test("shows project, doc type and slug for a note in the projects layout", () => {
    renderEditor("projects/homelab/guide/restore-drill.md");
    expect(screen.getByText("homelab / guide / restore-drill")).toBeDefined();
  });

  test("shows the plain path for a note outside the projects layout", () => {
    renderEditor();
    expect(screen.getByText("notes/test.md")).toBeDefined();
  });

  test("says Unsaved changes after typing and Saved after a save", async () => {
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId("editor").querySelector(".cm-editor")).not.toBeNull();
    });
    expect(screen.getByText("Saved")).toBeDefined();

    const view = EditorView.findFromDOM(
      screen.getByTestId("editor").querySelector(".cm-editor") as HTMLElement,
    )!;
    act(() => view.dispatch({ changes: { from: 0, insert: "More. " } }));
    expect(screen.getByText("Unsaved changes")).toBeDefined();

    fireEvent.keyDown(document, { key: "s", metaKey: true });
    expect(await screen.findByText("Saved")).toBeDefined();
  });

  test("says Embedded when the note's star has its embedding", async () => {
    installSky(true);
    renderEditor();
    expect(await screen.findByText("Embedded")).toBeDefined();
  });

  test("says Waiting for embedding when the star has none yet", async () => {
    installSky(false);
    renderEditor();
    expect(await screen.findByText("Waiting for embedding")).toBeDefined();
  });

  test("leaves the embedding state out when the note is not in the sky", async () => {
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId("editor").querySelector(".cm-editor")).not.toBeNull();
    });
    expect(screen.queryByText("Embedded")).toBeNull();
    expect(screen.queryByText("Waiting for embedding")).toBeNull();
  });
});

describe("Editor failures and outside changes", () => {
  const note = (content: string) =>
    new Response(JSON.stringify({
      path: "notes/test.md", title: "Test", content,
      tags: [], created: "", modified: "", aliases: [], frontmatter: {}, backlinks: [],
    }));

  test("says so when the note cannot be opened", async () => {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.includes("/api/notes/") && !init?.method) {
        return new Response("{}", { status: 404, statusText: "Not Found" });
      }
      return new Response("{}");
    }) as any;
    renderEditor();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not open notes/test.md");
  });

  test("says so when saving fails, and clears the message once a save works", async () => {
    let failSaves = true;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.includes("/api/notes/") && !init?.method) return note("# Test");
      if (init?.method === "PUT" && failSaves) {
        return new Response("{}", { status: 500, statusText: "Internal Server Error" });
      }
      return new Response("{}");
    }) as any;
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId("editor").querySelector(".cm-editor")).not.toBeNull();
    });
    fireEvent.keyDown(document, { key: "s", metaKey: true });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Not saved");

    failSaves = false;
    fireEvent.click(screen.getByText("Retry"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  test("takes the new text when the open note changes outside the editor", async () => {
    let content = "first version";
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.includes("/api/notes/") && !init?.method) return note(content);
      return new Response("{}");
    }) as any;
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId("editor").querySelector(".cm-content")?.textContent).toContain("first version");
    });

    content = "second version";
    useStore.getState().noteEvent({ type: "noteChanged", path: "notes/test.md" });
    await waitFor(() => {
      expect(screen.getByTestId("editor").querySelector(".cm-content")?.textContent).toContain("second version");
    });
  });

  test("ignores a change to a different note", async () => {
    let gets = 0;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.includes("/api/notes/") && !init?.method) {
        gets++;
        return note("only version");
      }
      return new Response("{}");
    }) as any;
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId("editor").querySelector(".cm-editor")).not.toBeNull();
    });
    const before = gets;
    useStore.getState().noteEvent({ type: "noteChanged", path: "notes/other.md" });
    await new Promise((r) => setTimeout(r, 50));
    expect(gets).toBe(before);
  });
});
