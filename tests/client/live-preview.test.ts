// tests/client/live-preview.test.ts
import { describe, test, expect, afterEach } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { livePreview, scrollToHeading } from "../../src/client/views/editor/livePreview";
import type { LinkTarget } from "../../src/client/ui/Markdown/links";

let view: EditorView | null = null;
let opened: LinkTarget[] = [];
let leftToEditor = false;

afterEach(() => {
  view?.destroy();
  view = null;
  opened = [];
});

// An editor nobody has clicked into yet.
function create(...lines: string[]) {
  view = new EditorView({
    state: EditorState.create({
      doc: ["start", ...lines].join("\n"),
      extensions: [
        markdown({ base: markdownLanguage }),
        livePreview("projects/dnd/plan/a.md", (target) => opened.push(target)),
        // Takes the presses live preview leaves: placing a cursor by
        // coordinates needs a layout, which happy-dom does not have.
        EditorView.domEventHandlers({ mousedown: () => (leftToEditor = true) }),
      ],
    }),
    parent: document.body,
  });
  return view;
}

// Tells the editor it gained or lost the focus, as it does itself on a real
// change. A real focus will not do here: with one, happy-dom fires selection
// events in the middle of an update.
function focus(v: EditorView, on = true) {
  v.dispatch({ effects: v.state.facet(EditorView.focusChangeEffect).map((effect) => effect(v.state, on)!) });
}

// Presses and clicks an element. Says whether the press was left to the
// editor, which then places the cursor.
function click(el: Element, init: MouseEventInit = {}) {
  leftToEditor = false;
  for (const type of ["mousedown", "click"]) {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }));
  }
  return leftToEditor;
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
    const v = open("- item", "1. numbered", "", "> quoted", "", "---", "", "```js", "let a = 1", "```");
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
  });

  test("hides a code block's fences until the cursor is in the block", () => {
    const v = open("```js", "let a = 1", "```");
    expect([2, 3, 4].map((n) => line(v, n).textContent)).toEqual(["", "let a = 1", ""]);
    expect(line(v, 2).classList.contains("cm-md-fence-hidden")).toBe(true);

    v.dispatch({ selection: { anchor: v.state.doc.line(3).from } });
    expect([2, 3, 4].map((n) => line(v, n).textContent)).toEqual(["```js", "let a = 1", "```"]);
    expect(v.dom.querySelector(".cm-md-fence-hidden")).toBeNull();
  });
});

describe("links in live preview", () => {
  const links = (v: EditorView) => Array.from(v.dom.querySelectorAll(".cm-md-link"));

  test("a click on a rendered link opens it and leaves the cursor alone", () => {
    const v = open("A [note](b.md), [another](../review/x.md#top) and [page](https://example.com)");
    for (const el of links(v)) expect(click(el)).toBe(false);
    expect(opened).toEqual([
      { path: "projects/dnd/plan/b.md", hash: "" },
      { path: "projects/dnd/review/x.md", hash: "#top" },
      { url: "https://example.com/" },
    ]);
    expect(v.state.selection.main.head).toBe(0);
    expect(line(v, 2).textContent).toBe("A note, another and page");
  });

  test("a click on a link whose source shows does not open it", () => {
    const v = open("A [note](b.md)");
    v.dispatch({ selection: { anchor: v.state.doc.line(2).from } });
    expect(line(v, 2).textContent).toBe("A [note](b.md)");
    expect(click(links(v)[0])).toBe(true);
    expect(opened).toEqual([]);
  });

  test("finds the address of a link that keeps it elsewhere in the note", () => {
    const v = open("A [note][n], [Other] and [nothing]", "", "[n]: <b.md>", "[other]: c.md");
    for (const el of links(v).slice(0, 3)) click(el);
    expect(opened).toEqual([
      { path: "projects/dnd/plan/b.md", hash: "" },
      { path: "projects/dnd/plan/c.md", hash: "" },
    ]);
  });

  test("never opens wikilinks, other schemes or a click with a modifier key", () => {
    const v = open("[[Garden]] [a](javascript:alert(1)) [b](data:text/html,x) [c](file:///etc/passwd)", "[d](d.md)");
    const all = links(v);
    expect(all.length).toBe(5);
    for (const el of all.slice(0, 4)) expect(click(el)).toBe(true);
    expect(click(all[4], { ctrlKey: true })).toBe(true);
    expect(opened).toEqual([]);
  });

  test("scrolls to the heading a link names, and not to a comment in code", () => {
    const v = open("```sh", "# Two words!", "```", "## Two `words`!", "text", "## Two words");
    const scrolledTo = (hash: string) => {
      const effects: number[] = [];
      const dispatch = v.dispatch;
      v.dispatch = ((spec: { effects: { value: { range: { head: number } } } }) => {
        effects.push(v.state.doc.lineAt(spec.effects.value.range.head).number);
      }) as unknown as typeof dispatch;
      scrollToHeading(v, hash);
      v.dispatch = dispatch;
      return effects;
    };
    expect(scrolledTo("#two-words")).toEqual([5]);
    expect(scrolledTo("#two-words-1")).toEqual([7]);
    expect(scrolledTo("#three")).toEqual([]);
  });
});

describe("tables in live preview", () => {
  const TABLE = [
    "| Name | Count | Where |",
    "| :--- | ---: | :-: |",
    "| **bold** `a \\| b` | 2 | [note](b.md) |",
    "| x \\| y | 3 | [bad](javascript:alert(1)) |",
  ];
  const table = (v: EditorView) => v.dom.querySelector("table");

  test("draws a table with its alignment, inline markdown and escaped pipes", () => {
    const v = open(...TABLE, "", "after");
    const cells = Array.from(table(v)!.querySelectorAll("td"));
    expect(Array.from(table(v)!.querySelectorAll("th")).map((c) => c.textContent)).toEqual(["Name", "Count", "Where"]);
    expect(cells.map((c) => c.textContent)).toEqual(["bold a | b", "2", "note", "x | y", "3", expect.any(String)]);
    expect(cells[0].querySelector("strong")!.textContent).toBe("bold");
    expect(cells[0].querySelector("code")!.textContent).toBe("a | b");
    expect(cells[1].getAttribute("style")).toBe("text-align:right");
    expect(cells[2].getAttribute("style")).toBe("text-align:center");
    expect(cells[5].querySelector("a")).toBeNull();
    expect(v.dom.textContent).not.toContain("| ---: |");
  });

  test("shows the source while the cursor is in the table, and the edited table after", () => {
    const v = open(...TABLE, "", "after");
    const row = v.state.doc.line(4);
    v.dispatch({ selection: { anchor: row.from + 4 } });
    expect(table(v)).toBeNull();
    expect(line(v, 4).textContent).toBe(TABLE[2]);

    v.dispatch({ changes: { from: row.from + 4, to: row.from + 8, insert: "strong" } });
    expect(table(v)).toBeNull();
    v.dispatch({ selection: { anchor: 0 } });
    expect(table(v)!.querySelector("strong")!.textContent).toBe("strong");
  });

  test("the arrow keys move into a table instead of over it", () => {
    const v = open(...TABLE, "");
    // Where the editor would go by itself, which takes a layout to work out.
    const over = (n: number) => (v.moveVertically = () => EditorSelection.cursor(v.state.doc.line(n).from));
    const press = (key: string) => runScopeHandlers(v, new KeyboardEvent("keydown", { key }), "editor");

    over(6);
    expect(press("ArrowDown")).toBe(true);
    expect(v.state.doc.lineAt(v.state.selection.main.head).number).toBe(2);
    expect(table(v)).toBeNull();

    v.dispatch({ selection: { anchor: v.state.doc.length } });
    over(6);
    expect(press("ArrowUp")).toBe(false);
    over(1);
    expect(press("ArrowUp")).toBe(true);
    expect(v.state.doc.lineAt(v.state.selection.main.head).number).toBe(5);
  });

  test("draws a table the cursor is in once the editor loses the focus", () => {
    const v = open(...TABLE);
    v.dispatch({ selection: { anchor: v.state.doc.line(3).from } });
    expect(table(v)).toBeNull();
    focus(v, false);
    expect(table(v)).not.toBeNull();
  });

  test("a click in a cell puts the cursor in the source of that cell", () => {
    const v = open("", ...TABLE, "", "after");
    click(table(v)!.querySelectorAll("td")[4]);
    expect(v.state.sliceDoc(v.state.selection.main.head).startsWith("3 | [bad]")).toBe(true);
    expect(table(v)).toBeNull();
    expect(opened).toEqual([]);
  });

  test("a press on the scrollbar of a table does not start an edit", () => {
    const v = open(...TABLE);
    expect(click(v.dom.querySelector(".cm-md-table-box")!)).toBe(false);
    expect(v.state.selection.main.head).toBe(0);
    expect(table(v)).not.toBeNull();
  });

  test("a click on a link in a cell opens it and keeps the table drawn", () => {
    const v = open(...TABLE);
    click(table(v)!.querySelector("a")!);
    expect(opened).toEqual([{ path: "projects/dnd/plan/b.md", hash: "" }]);
    expect(table(v)).not.toBeNull();
  });

  test("draws an indented table in a list, and leaves one in a quote as typed", () => {
    const v = open("- item", "", "  | a | b |", "  | - | - |", "  | 1 | 2 |", "", "> | c | d |", "> | - | - |", "> | 3 | 4 |");
    expect(v.dom.querySelectorAll("table").length).toBe(1);
    expect(table(v)!.textContent).toContain("a");
    expect(v.dom.textContent).toContain("| 3 | 4 |");
  });
});
