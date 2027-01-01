// src/client/views/editor/livePreview.ts
//
// Shows markdown rendered in place. Syntax markers are hidden and the text
// styled on every line except the ones the cursor or a selection is on while
// the editor has the focus, where the markdown shows as typed. Only the
// visible part of the document is decorated.
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { decode, headingSlug, type LinkTarget, resolveLink } from "../../ui/Markdown/links";
import { editTableAt, isFocused, type SyntaxNode, tablePreview } from "./tables";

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
// A link with its address hidden: a click opens it.
const openableLink = Decoration.mark({ class: "cm-md-link cm-md-openable" });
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
  const activeLines = isFocused(view.state) ? selection.ranges.map((r) => [doc.lineAt(r.from).from, doc.lineAt(r.to).to]) : [];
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
            if (text < close.from) out.push((raw || wiki ? link : openableLink).range(text, close.from));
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
            if (name === "FencedCode" && !isActive(from, to)) {
              for (const mark of node.node.getChildren("CodeMark")) {
                const line = doc.lineAt(mark.from);
                // A fence after a list or quote marker shares its line and stays.
                if (/\S/.test(doc.sliceString(line.from, mark.from))) continue;
                lineClass(line.from, line.from, "cm-md-fence-hidden");
                out.push(hide.range(line.from, line.to));
              }
            }
            break;
          case "HorizontalRule":
            if (!isActive(from, to)) out.push(rule.range(from, to));
            break;
          case "Table":
            // Seen only while the table is being edited; tables.ts draws the rest.
            lineClass(from, to, "cm-md-table");
            return false;
        }
      },
    });
  }
  return Decoration.set(out, true);
}

const decorations = ViewPlugin.fromClass(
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
        isFocused(update.startState) !== isFocused(update.state) ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = build(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

/** The address of a link node, which a [text][label] link keeps elsewhere in the note. */
function linkAddress(state: EditorState, node: SyntaxNode): string | null {
  const text = (n: SyntaxNode) => state.sliceDoc(n.from, n.to);
  let url = node.getChild("URL");
  if (!url) {
    const label = text(node.getChild("LinkLabel") ?? node).toLowerCase();
    for (const ref of syntaxTree(state).topNode.getChildren("LinkReference")) {
      if (text(ref.getChild("LinkLabel")!).toLowerCase() === label) url = ref.getChild("URL");
      if (url) break;
    }
  }
  return url && text(url).replace(/^<(.*)>$/, "$1").replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

/** Where the link an event happened on leads, or null when there is none to open. */
function targetOf(view: EditorView, event: MouseEvent, notePath: string): LinkTarget | null {
  const pressed = event.target as Element;
  let href = pressed.closest(".cm-md-table-box a")?.getAttribute("href") ?? null;
  const text = pressed.closest(".cm-md-openable");
  if (text) {
    let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(view.posAtDOM(text), 1);
    while (node && node.name !== "Link") node = node.parent;
    href = node && linkAddress(view.state, node);
  }
  return href === null ? null : resolveLink(href, notePath);
}

/** Brings the heading that a link's "#name" stands for to the top of the editor. */
export function scrollToHeading(view: EditorView, hash: string) {
  const wanted = decode(hash.slice(1)).toLowerCase();
  const seen = new Map<string, number>();
  const { doc } = view.state;
  // Parses the rest of a long note, which may not have been reached yet.
  const tree = ensureSyntaxTree(view.state, doc.length, 500) ?? syntaxTree(view.state);
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (!/^(ATX|Setext)Heading\d$/.test(node.name)) continue;
    const slug = headingSlug(doc.lineAt(node.from).text.replace(/^\s*#+\s+|\s+#+\s*$/g, ""));
    const repeat = seen.get(slug) ?? 0;
    seen.set(slug, repeat + 1);
    if ((repeat ? `${slug}-${repeat}` : slug) !== wanted) continue;
    view.dispatch({ effects: EditorView.scrollIntoView(node.from, { y: "start", yMargin: 16 }) });
    return;
  }
}

/** Live preview of the note at `notePath`. `open` gets the links that are clicked. */
export function livePreview(notePath: string, open: (target: LinkTarget) => void): Extension {
  const plain = (e: MouseEvent) => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
  return [
    decorations,
    tablePreview(notePath),
    EditorView.domEventHandlers({
      // The press would put the cursor in the link, which shows its source and
      // takes the link away before the click.
      mousedown: (e, view) =>
        plain(e) && (targetOf(view, e, notePath) !== null || editTableAt(view, e.target as Element)),
      click: (e, view) => {
        const target = plain(e) ? targetOf(view, e, notePath) : null;
        if (target) open(target);
        return target !== null;
      },
    }),
  ];
}
