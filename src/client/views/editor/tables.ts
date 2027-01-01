// src/client/views/editor/tables.ts
//
// Draws each table as an HTML table, except the ones the cursor or a selection
// is in while the editor has the focus, which show as typed. Replacing whole
// lines changes the layout, which CodeMirror only takes from a state field.
import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import { renderMarkdown } from "../../ui/Markdown/Markdown";

export type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

class TableWidget extends WidgetType {
  constructor(private source: string, private notePath: string) {
    super();
  }
  eq(other: TableWidget) {
    return other.source === this.source && other.notePath === this.notePath;
  }
  get estimatedHeight() {
    return (this.source.split("\n").length - 1) * 41;
  }
  // Presses on a cell go to the editor's handlers, which open links and place
  // the cursor. Around the cells is the scrollbar, which the browser handles.
  ignoreEvent(event: Event) {
    return !(event.target as Element).closest("th, td");
  }
  toDOM() {
    const outer = document.createElement("div");
    outer.className = "cm-md-table-widget";
    const box = outer.appendChild(document.createElement("div"));
    box.className = "markdown cm-md-table-box";
    box.innerHTML = renderMarkdown(this.source, this.notePath);
    return outer;
  }
}

const setFocused = StateEffect.define<boolean>();
const focused = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => tr.effects.reduce((on, effect) => (effect.is(setFocused) ? effect.value : on), value),
});

/** Whether the editor has the focus, kept in its state because tables are drawn from that alone. */
export const isFocused = (state: EditorState) => state.field(focused);

function build(state: EditorState, notePath: string): DecorationSet {
  const { doc, selection } = state;
  const out: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== "Table") return /^(Document|BulletList|OrderedList|ListItem)$/.test(node.name);
      const first = doc.lineAt(node.from);
      const to = doc.lineAt(node.to).to;
      // A table that starts after a list marker shares its line, so it stays as typed.
      const ownLines = /^\s*$/.test(doc.sliceString(first.from, node.from));
      const editing = isFocused(state) && selection.ranges.some((r) => r.from <= to && r.to >= first.from);
      if (ownLines && !editing) {
        const source = doc.sliceString(first.from, to).replace(/^[ \t]+/gm, "");
        out.push(Decoration.replace({ widget: new TableWidget(source, notePath), block: true }).range(first.from, to));
      }
      return false;
    },
  });
  return Decoration.set(out);
}

/** Puts the cursor in the source of the table cell that was pressed. Says whether a table was. */
export function editTableAt(view: EditorView, pressed: Element): boolean {
  const cell = pressed.closest<HTMLTableCellElement>(".cm-md-table-widget :is(th, td)");
  if (!cell) return false;
  const start = view.posAtDOM(cell.closest(".cm-md-table-widget")!);
  const { doc } = view.state;
  // The line under the header holds the dashes and is not a row.
  const index = cell.closest("tr")!.rowIndex;
  const line = doc.line(Math.min(doc.lineAt(start).number + index + (index > 0 ? 1 : 0), doc.lines));
  let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(line.to, -1);
  while (node && !/^Table(Row|Header)$/.test(node.name)) node = node.parent;
  const source = node?.getChildren("TableCell")[cell.cellIndex];
  view.dispatch({ selection: { anchor: source?.from ?? line.from } });
  view.focus();
  return true;
}

export function tablePreview(notePath: string): Extension {
  const drawn = StateField.define<DecorationSet>({
    create: (state) => build(state, notePath),
    update: (tables, tr) =>
      tr.docChanged ||
      tr.selection ||
      isFocused(tr.startState) !== isFocused(tr.state) ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state)
        ? build(tr.state, notePath)
        : tables,
    provide: (field) => EditorView.decorations.from(field),
  });
  // The arrow keys would jump over a drawn table. This moves into its nearest line.
  const enter = (step: 1 | -1) => (view: EditorView) => {
    const { doc, selection: { main } } = view.state;
    const line = doc.lineAt(main.head);
    const next = line.number + step;
    if (!main.empty || next < 1 || next > doc.lines) return false;
    const { from, to } = doc.line(next);
    let isTable = false;
    view.state.field(drawn).between(from, to, () => { isTable = true; });
    // A wrapped line has rows of its own to move through first.
    if (!isTable || doc.lineAt(view.moveVertically(main, step > 0).head).number === line.number) return false;
    view.dispatch({ selection: { anchor: from }, scrollIntoView: true });
    return true;
  };
  return [
    focused,
    EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
    drawn,
    keymap.of([{ key: "ArrowDown", run: enter(1) }, { key: "ArrowUp", run: enter(-1) }]),
  ];
}
