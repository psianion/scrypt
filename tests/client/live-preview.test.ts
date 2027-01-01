// tests/client/live-preview.test.ts
import { describe, test, expect, afterEach } from "bun:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { livePreview } from "../../src/client/views/editor/livePreview";

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
});

// An editor nobody has clicked into yet.
function create(...lines: string[]) {
  view = new EditorView({
    state: EditorState.create({
      doc: ["start", ...lines].join("\n"),
      extensions: [markdown({ base: markdownLanguage }), livePreview],
    }),
    parent: document.body,
  });
  return view;
}

// Gives the editor the focus or takes it away, as the editor itself sees it,
// and it learns of the change on its next update. A real focus will not do
// here: with one, happy-dom fires selection events in the middle of an update.
function focus(v: EditorView, on = true) {
  Object.defineProperty(v, "hasFocus", { value: on, configurable: true });
  v.dispatch({});
}

// An editor in use. The cursor starts on the first line, so the lines under test come after it.
function open(...lines: string[]) {
  const v = create(...lines);
  focus(v);
  return v;
}

// The rendered line, counted from 1 like the document's lines.
const line = (v: EditorView, n: number) => v.dom.querySelectorAll(".cm-line")[n - 1] as HTMLElement;

describe("live preview", () => {
  test("hides a heading's marker and styles the line when the cursor is elsewhere", () => {
    const v = open("## Heading");
    expect(line(v, 2).textContent).toBe("Heading");
    expect(line(v, 2).classList.contains("cm-md-h2")).toBe(true);
    expect(line(v, 1).classList.contains("cm-md-active")).toBe(true);
    expect(line(v, 2).classList.contains("cm-md-active")).toBe(false);
  });

  test("shows the markdown as typed on the line the cursor is on", () => {
    const v = open("## Heading");
    v.dispatch({ selection: { anchor: v.state.doc.line(2).to } });
    expect(line(v, 2).textContent).toBe("## Heading");
    expect(line(v, 2).classList.contains("cm-md-h2")).toBe(true);
    expect(line(v, 2).classList.contains("cm-md-active")).toBe(true);

    v.dispatch({ selection: { anchor: 0 } });
    expect(line(v, 2).textContent).toBe("Heading");
  });

  test("renders every line, with none marked as being edited, until the editor has the focus", () => {
    const v = create("plain");
    v.dispatch({ changes: { from: 0, to: 5, insert: "## Top" } });
    expect(line(v, 1).textContent).toBe("Top");
    expect(v.dom.querySelector(".cm-md-active")).toBeNull();

    focus(v);
    expect(line(v, 1).textContent).toBe("## Top");
    expect(line(v, 1).classList.contains("cm-md-active")).toBe(true);

    focus(v, false);
    expect(line(v, 1).textContent).toBe("Top");
    expect(v.dom.querySelector(".cm-md-active")).toBeNull();
  });

  test("shows a wikilink as a link with no brackets, and as typed on the line being edited", () => {
    const v = open("See [[Garden plan]] and [[notes/soil|the soil note]].");
    expect(line(v, 2).textContent).toBe("See Garden plan and the soil note.");
    const links = Array.from(line(v, 2).querySelectorAll(".cm-md-link")).map((el) => el.textContent);
    expect(links).toEqual(["Garden plan", "the soil note"]);

    v.dispatch({ selection: { anchor: v.state.doc.line(2).to } });
    expect(line(v, 2).textContent).toBe("See [[Garden plan]] and [[notes/soil|the soil note]].");
  });

  test("shows every line a selection touches as typed", () => {
    const v = open("## One", "**two**", "## Three");
    v.dispatch({ selection: { anchor: v.state.doc.line(2).from + 3, head: v.state.doc.line(3).to } });
    expect(line(v, 2).textContent).toBe("## One");
    expect(line(v, 3).textContent).toBe("**two**");
    expect(line(v, 4).textContent).toBe("Three");
  });

  test("hides emphasis, strikethrough and code markers", () => {
    const v = open("Some **bold**, *slanted*, ~~gone~~ and `code`");
    expect(line(v, 2).textContent).toBe("Some bold, slanted, gone and code");
    expect(line(v, 2).querySelector(".cm-md-strong")!.textContent).toBe("bold");
    expect(line(v, 2).querySelector(".cm-md-em")!.textContent).toBe("slanted");
    expect(line(v, 2).querySelector(".cm-md-strike")!.textContent).toBe("gone");
    expect(line(v, 2).querySelector(".cm-md-code")!.textContent).toBe("code");
  });

  test("shows only the text of a link, and leaves an image as typed", () => {
    const v = open("A [link](https://example.com) here", "![alt](pic.png)");
    expect(line(v, 2).textContent).toBe("A link here");
    expect(line(v, 2).querySelector(".cm-md-link")!.textContent).toBe("link");
    expect(line(v, 3).textContent).toBe("![alt](pic.png)");
  });

  test("shows a task as a checkbox that edits the document", () => {
    const v = open("- [ ] water the plants", "- [x] done");
    const boxes = () => Array.from(v.dom.querySelectorAll<HTMLInputElement>("input[type=checkbox]"));
    expect(line(v, 2).textContent).toBe(" water the plants");
    expect(boxes().map((b) => b.checked)).toEqual([false, true]);

    boxes()[0].click();
    expect(v.state.doc.line(2).text).toBe("- [x] water the plants");
    expect(boxes().map((b) => b.checked)).toEqual([true, true]);

    boxes()[1].click();
    expect(v.state.doc.line(3).text).toBe("- [ ] done");
    expect(boxes().map((b) => b.checked)).toEqual([true, false]);
  });

  test("renders bullets, quotes, rules and code blocks", () => {
    const v = open("- item", "1. numbered", "", "> quoted", "", "---", "", "```js", "let a = 1", "```", "", "| a | b |", "| - | - |", "| **1** | 2 |");
    expect(line(v, 2).textContent).toBe("\u2022 item");
    expect(line(v, 3).textContent).toBe("1. numbered");
    expect(line(v, 5).textContent).toBe("quoted");
    expect(line(v, 5).classList.contains("cm-md-quote")).toBe(true);
    expect(line(v, 7).textContent).toBe("");
    expect(line(v, 7).querySelector(".cm-md-hr")).not.toBeNull();
    expect(line(v, 9).className).toContain("cm-md-codeblock");
    expect(line(v, 9).className).toContain("cm-md-fence");
    expect(line(v, 10).className).toContain("cm-md-codeblock");
    expect(line(v, 10).className).not.toContain("cm-md-fence");
    expect(line(v, 11).className).toContain("cm-md-fence");
    expect(line(v, 15).textContent).toBe("| **1** | 2 |");
    expect(line(v, 15).classList.contains("cm-md-table")).toBe(true);
  });
});
