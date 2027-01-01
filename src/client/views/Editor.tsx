import { useEffect, useRef, useState, useCallback } from "react";
import { useLocation, useNavigate } from "react-router";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { useStore } from "../store";
import { api } from "../api";
import type { Note } from "../../shared/types";
import { embeddingOverlay } from "./editor/embeddingOverlay";
import "./editor/embedding-overlay.css";
import { livePreview, scrollToHeading } from "./editor/livePreview";
import "./editor/live-preview.css";
import { NoteContextPanel } from "../graph/NoteContextPanel";
import { useSyncStatus, syncDotState } from "../stores/syncStatus";
import { useEmbeddingProgress } from "../stores/embeddingProgress";
import { buildSky, type Sky } from "../universe/sky";
import { deriveProjectDocType } from "../components/FolderTree.helpers";
import type { NoteIncomingEdge } from "../../shared/types";
import { ClashResolver } from "./ClashResolver";
import { useToast } from "../ui/Toast";
import { decode, type LinkTarget } from "../ui/Markdown/links";
import "./Editor.css";

// CodeMirror holds text with "\n" line breaks, whatever the file uses.
const lf = (text: string) => text.replace(/\r\n?/g, "\n");

const SAVE_LABEL = { saved: "Saved", saving: "Saving", dirty: "Unsaved changes" };

/** "project / doc type / slug" for a note in the projects layout, else its path. */
function locationText(path: string): string {
  const { project, doc_type } = deriveProjectDocType(path);
  if (!project || !doc_type) return path;
  const slug = path.split("/").slice(3).join("/").replace(/\.md$/, "");
  return `${project} / ${doc_type} / ${slug}`;
}

export function Editor() {
  const location = useLocation();
  const navigate = useNavigate();
  const editorRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentPathRef = useRef<string | null>(null);
  const [note, setNote] = useState<
    (Note & { backlinks: any[]; incoming_edges?: NoteIncomingEdge[] }) | null
  >(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<keyof typeof SAVE_LABEL>("saved");
  const [sky, setSky] = useState<Sky | null>(null);
  // The text as last loaded from or saved to the server. The open document
  // differs from it only while there are unsaved edits.
  const savedContentRef = useRef<string | null>(null);
  const lastNoteEvent = useStore((s) => s.lastNoteEvent);
  const toast = useToast();
  const setCurrentNote = useStore((s) => s.setCurrentNote);
  const notPushed = useSyncStatus((s) => s.notPushed);
  const clashes = useSyncStatus((s) => s.clashes);
  const [resolving, setResolving] = useState(false);

  const notePath = location.pathname.replace("/note/", "");
  useEffect(() => { setResolving(false); }, [notePath]);
  currentPathRef.current = notePath || null;

  const isClash = notePath ? syncDotState(notePath, notPushed, clashes) === "clash" : false;

  const saveNote = useCallback(async () => {
    if (!viewRef.current || !notePath) return;
    const content = viewRef.current.state.doc.toString();
    setSaveState("saving");
    try {
      await api.notes.update(notePath, { content });
    } catch (err) {
      setSaveError((err as Error).message);
      setSaveState("dirty");
      return;
    }
    savedContentRef.current = content;
    setSaveError(null);
    // Typing may have gone on while the save was on its way.
    if (currentPathRef.current === notePath) {
      setSaveState(viewRef.current?.state.doc.toString() === content ? "saved" : "dirty");
    }
    // Refresh local push-state immediately, and re-check the hub so the
    // SyncBar pull/clash counts and the in-note clash banner reflect the save
    // (F10). Hub check is best-effort and non-blocking.
    void useSyncStatus.getState().refreshLocal();
    void useSyncStatus.getState().refreshHub();
  }, [notePath]);

  useEffect(() => {
    if (!notePath) return;
    setLoadError(null);
    setSaveError(null);
    setSaveState("saved");
    api.notes.get(notePath).then((n) => {
      savedContentRef.current = lf(n.content);
      setNote(n);
      setCurrentNote(n);
    }).catch((err) => {
      setNote(null);
      setLoadError((err as Error).message);
    });
  }, [notePath]);

  // The sky says whether this note has its embedding, and feeds the panel
  // beside the editor. It is fetched for each note opened, and again when the
  // note's embedding starts or finishes, which follows every save.
  const embeddingNow = useEmbeddingProgress((s) => notePath in s.inFlight);
  useEffect(() => {
    let cancelled = false;
    api.universe()
      .then((data) => {
        if (!cancelled) setSky(buildSky(data));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [notePath, embeddingNow]);

  // The open note changed on disk (another device, a sync pull, a tool writing to the vault).
  // Take the new text unless there are unsaved edits here.
  useEffect(() => {
    if (!notePath || lastNoteEvent?.type !== "noteChanged" || lastNoteEvent.path !== notePath) return;
    const isClean = () =>
      viewRef.current !== null &&
      saveTimerRef.current === null &&
      viewRef.current.state.doc.toString() === savedContentRef.current;
    if (!isClean()) return;
    api.notes.get(notePath).then((n) => {
      const view = viewRef.current;
      if (!view || currentPathRef.current !== n.path || !isClean()) return;
      const content = lf(n.content);
      if (content === savedContentRef.current) return;
      const { anchor, head } = view.state.selection.main;
      savedContentRef.current = content;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: content },
        selection: {
          anchor: Math.min(anchor, content.length),
          head: Math.min(head, content.length),
        },
      });
    }).catch(() => {});
  }, [lastNoteEvent]);

  useEffect(() => {
    if (!editorRef.current || !note) return;
    // Path of the note THIS editor instance edits; captured in the effect's
    // closure so the cleanup flush below targets the right note even after
    // navigation has already advanced currentPathRef to the next note. (F7)
    const editedPath = note.path;

    const openLink = (target: LinkTarget) => {
      if ("url" in target) window.open(target.url, "_blank", "noopener,noreferrer");
      else if (target.path === editedPath) navigate({ hash: target.hash });
      else navigate({ pathname: `/note/${target.path}`, hash: target.hash });
    };

    const state = EditorState.create({
      doc: note.content,
      extensions: [
        markdown({ base: markdownLanguage }),
        livePreview(editedPath, openLink),
        history(),
        keymap.of([
          ...defaultKeymap,
          ...historyKeymap,
          {
            key: "Mod-s",
            run: () => { saveNote(); return true; },
          },
        ]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          // An outside change applied above sets the document to the saved
          // text; only real edits need saving.
          const dirty = update.state.doc.toString() !== savedContentRef.current;
          setSaveState(dirty ? "dirty" : "saved");
          if (dirty) {
            if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
            saveTimerRef.current = setTimeout(() => {
              saveTimerRef.current = null;
              saveNote();
            }, 2000);
          }
        }),
        embeddingOverlay(currentPathRef),
        EditorView.lineWrapping,
        EditorView.theme({
          "&": { height: "100%", backgroundColor: "var(--bg)" },
          ".cm-content": {
            color: "var(--text)",
            fontFamily: "var(--font-sans)",
            fontSize: "16px",
            lineHeight: "1.6",
            maxWidth: "720px",
            // Lets a wide table scroll in its box instead of widening the text.
            minWidth: "0",
            margin: "0 auto",
            // With the 10px on each line this puts the text 28px in, and lets
            // the background of the line being edited reach past the text.
            padding: "28px 18px",
          },
          ".cm-line": { padding: "0 10px" },
          ".cm-gutters": { backgroundColor: "var(--surface)", borderRight: "1px solid var(--border)" },
          ".cm-cursor": { borderLeftColor: "var(--text)" },
          "&.cm-focused .cm-selectionBackground, ::selection": { backgroundColor: "var(--surface-active)" },
        }),
      ],
    });

    const view = new EditorView({ state, parent: editorRef.current });
    viewRef.current = view;

    return () => {
      // Flush (not just clear) a pending debounced save before tearing down
      // CodeMirror, so navigating away or opening the resolver never drops
      // up to ~2s of edits. Capture the doc text BEFORE view.destroy().
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        const content = view.state.doc.toString();
        if (editedPath) {
          void api.notes.update(editedPath, { content }).then(() => {
            void useSyncStatus.getState().refreshLocal();
          }).catch((err) => {
            toast.error(`Last edits to ${editedPath} were not saved`, {
              message: (err as Error).message,
              durationMs: 0,
            });
          });
        }
      }
      view.destroy();
    };
  }, [note?.path]);

  // A link to a heading. The location changes before the note it names loads.
  useEffect(() => {
    if (!viewRef.current || !location.hash || note?.path !== decode(notePath)) return;
    scrollToHeading(viewRef.current, location.hash);
  }, [note?.path, location.key]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        saveNote();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [saveNote]);

  if (resolving && notePath) {
    return (
      <main className="notes-main">
        <ClashResolver path={notePath} onDone={() => setResolving(false)} />
      </main>
    );
  }

  if (loadError) {
    return (
      <main data-testid="editor" className="notes-main">
        <div className="editor-clash-banner" role="alert">
          Could not open {notePath}: {loadError}
        </div>
      </main>
    );
  }

  const star = sky?.data.stars[sky.index.get(notePath) ?? -1];

  return (
    <>
    <main data-testid="editor" className="notes-main">
      <div className="notes-main-head">
        <span>{locationText(notePath)}</span>
        {saveError ? (
          <span className="editor-save-error" role="alert">
            Not saved: {saveError}. Your edits are only in this tab.
            <button type="button" onClick={() => saveNote()}>
              Retry
            </button>
          </span>
        ) : (
          <span>{SAVE_LABEL[saveState]}</span>
        )}
        {star && <span>{star.embedded ? "Embedded" : "Waiting for embedding"}</span>}
      </div>
      {isClash && (
        <div className="editor-clash-banner">
          ⚠ This note clashes with the hub.
          <button
            type="button"
            onClick={async () => {
              // Flush the pending debounced save so the resolver's "Yours"
              // side and the hub merge reflect the just-typed text, not a
              // stale on-disk copy (F7).
              if (saveTimerRef.current) {
                clearTimeout(saveTimerRef.current);
                saveTimerRef.current = null;
              }
              await saveNote();
              setResolving(true);
            }}
          >
            Resolve
          </button>
        </div>
      )}
      <div ref={editorRef} className="flex-1 min-h-0" />
    </main>
    {notePath && (
      <NoteContextPanel
        path={notePath}
        sky={sky}
        incoming={note?.path === notePath ? note.incoming_edges : undefined}
      />
    )}
    </>
  );
}
