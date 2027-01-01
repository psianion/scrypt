// src/client/views/editor/livePreview.ts
//
// Shows markdown rendered in place. Syntax markers are hidden and the text
// styled on every line except the ones the cursor or a selection is on while
// the editor has the focus, where the markdown shows as typed. Only the
// visible part of the document is decorated.
import { syntaxTree } from "@codemirror/language";
import type { Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";

class ElementWidget extends WidgetType {
  constructor(private build: (view: EditorView) => HTMLElement) {
    super();
  }
  toDOM(view: EditorView) {
    return this.build(view);
  }
}

function span(className: string, text = "") {
  return Decoration.replace({
    widget: new ElementWidget(() => {
      const el = document.createElement("span");
      el.className = className;
      el.textContent = text;
      return el;
    }),
  });
}

function taskBox(done: boolean) {
  return Decoration.replace({
    widget: new ElementWidget((view) => {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = "cm-md-task";
      box.checked = done;
      // Keeps the focus and the cursor where they are; the click still fires.
      box.addEventListener("mousedown", (e) => e.preventDefault());
      box.addEventListener("click", (e) => {
        // The box is redrawn from the document, which the change below updates.
        e.preventDefault();
        const pos = view.posAtDOM(box);
        view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: done ? " " : "x" } });
      });
      return box;
    }),
  });
}

const hide = Decoration.replace({});
const dim = Decoration.mark({ class: "cm-md-mark" });
const link = Decoration.mark({ class: "cm-md-link" });
const bullet = span("cm-md-bullet", "\u2022");
const rule = span("cm-md-hr");
const unchecked = taskBox(false);
const checked = taskBox(true);
const styled: Record<string, Decoration> = {
  Emphasis: Decoration.mark({ class: "cm-md-em" }),
  StrongEmphasis: Decoration.mark({ class: "cm-md-strong" }),
  Strikethrough: Decoration.mark({ class: "cm-md-strike" }),
  InlineCode: Decoration.mark({ class: "cm-md-code" }),
};

function build(view: EditorView): DecorationSet {
  const { doc, selection } = view.state;
  // Until the editor has the focus nothing is being edited, so every line is rendered.
  const activeLines = view.hasFocus ? selection.ranges.map((r) => [doc.lineAt(r.from).from, doc.lineAt(r.to).to]) : [];
  // True when any line that [from, to] is on holds a cursor or a selection.
  const isActive = (from: number, to: number) => activeLines.some(([a, b]) => from <= b && to >= a);
  const afterSpace = (pos: number) => (/[ \t]/.test(doc.sliceString(pos, pos + 1)) ? pos + 1 : pos);
  const out: Range<Decoration>[] = [];
  const marker = (from: number, to: number) => out.push((isActive(from, to) ? dim : hide).range(from, to));

  for (const visible of view.visibleRanges) {
    const eachLine = (from: number, to: number, add: (lineFrom: number, lineTo: number) => void) => {
      for (let pos = Math.max(from, visible.from); pos <= Math.min(to, visible.to); ) {
        const line = doc.lineAt(pos);
        add(line.from, line.to);
        pos = line.to + 1;
      }
    };
    const lineClass = (from: number, to: number, className: string) =>
      eachLine(from, to, (lineFrom) => out.push(Decoration.line({ class: className }).range(lineFrom)));

    eachLine(visible.from, visible.to, (lineFrom, lineTo) => {
      if (isActive(lineFrom, lineTo)) out.push(Decoration.line({ class: "cm-md-active" }).range(lineFrom));
    });

    syntaxTree(view.state).iterate({
      from: visible.from,
      to: visible.to,
      enter(node) {
        const { name, from, to } = node;
        const heading = /^(ATX|Setext)Heading(\d)$/.exec(name);
        if (heading) {
          // A setext heading ends with its underline, which is not heading text.
          lineClass(from, heading[1] === "Setext" ? doc.lineAt(to).from - 1 : to, "cm-md-h" + heading[2]);
        } else if (styled[name]) {
          out.push(styled[name].range(from, to));
        } else switch (name) {
          case "HeaderMark":
            if (node.node.parent!.name.startsWith("Setext")) out.push(dim.range(from, to));
            else marker(from, afterSpace(to));
            break;
          case "EmphasisMark":
          case "StrikethroughMark":
          case "CodeMark": {
            const parent = node.node.parent!;
            if (parent.name === "FencedCode") lineClass(from, from, "cm-md-fence");
            else out.push((isActive(parent.from, parent.to) ? dim : hide).range(from, to));
            break;
          }
          case "Link": {
            // [text](url) and [text][ref]: everything but the text is a marker.
            const [open, close] = node.node.getChildren("LinkMark");
            if (!close) break;
            // Hidden text may not cross a line break, which a link title can.
            const raw = isActive(from, to) || doc.lineAt(close.from).to < to;
            const deco = raw ? dim : hide;
            // [[Target]] reads as a link inside one more pair of brackets. Those
            // are markers as well, and so is the target of [[Target|label]].
            const wiki = from > 0 && close.to === to && doc.sliceString(from - 1, from) === "[" && doc.sliceString(to, to + 1) === "]" ? 1 : 0;
            const bar = wiki && !raw ? doc.sliceString(open.to, close.from).indexOf("|") : -1;
            const text = open.to + bar + 1;
            out.push(deco.range(open.from - wiki, text), deco.range(close.from, to + wiki));
            if (text < close.from) out.push(link.range(text, close.from));
            break;
          }
          case "ListMark": {
            if (node.node.parent!.parent!.name !== "BulletList") break;
            if (isActive(from, to)) out.push(dim.range(from, to));
            // A task shows its checkbox in place of the bullet.
            else if (node.node.nextSibling?.name === "Task") out.push(hide.range(from, afterSpace(to)));
            else out.push(bullet.range(from, to));
            break;
          }
          case "TaskMarker":
            if (!isActive(from, to)) {
              out.push((doc.sliceString(from + 1, from + 2) === " " ? unchecked : checked).range(from, to));
            }
            break;
          case "Blockquote":
            lineClass(from, to, "cm-md-quote");
            break;
          case "QuoteMark":
            marker(from, afterSpace(to));
            break;
          case "FencedCode":
          case "CodeBlock":
            lineClass(from, to, "cm-md-codeblock");
            break;
          case "HorizontalRule":
            if (!isActive(from, to)) out.push(rule.range(from, to));
            break;
          case "Table":
            // Cells keep their markers so the columns stay aligned as typed.
            lineClass(from, to, "cm-md-table");
            return false;
        }
      },
    });
  }
  return Decoration.set(out, true);
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = build(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.focusChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = build(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);
