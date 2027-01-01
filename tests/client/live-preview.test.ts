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

// The cursor starts on the first line, so the lines under test come after it.
function open(...lines: string[]) {
  view = new EditorView({
    state: EditorState.create({
      doc: ["start", ...lines].join("\n"),
      extensions: [markdown({ base: markdownLanguage }), livePreview],
    }),
    parent: document.body,
  });
  return view;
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
