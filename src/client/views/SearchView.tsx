// src/client/views/SearchView.tsx
//
// Search over the vault by words and by meaning. The query lives in the URL
// (`?q=`), so a search can be linked to, and `?tag=` narrows it to one tag.
// Results are listed with the passage that matched; the current result is
// shown in its context in a pane on the right.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Search } from "lucide-react";
import { api, type SearchHit } from "../api";
import { useStore } from "../store";
import { Markdown } from "../ui/Markdown";
import { topicWords } from "../../server/fts-query";
import "./SearchView.css";

/** A listed note. Notes listed by tag alone have no passage and no ranks. */
type Row = Pick<
  SearchHit,
  "path" | "title" | "fts_rank" | "sem_rank" | "weak" | "passage" | "project" | "doc_type"
>;

// Lines of the note shown before and after the passage in the preview.
const CONTEXT_LINES = 8;

function slugOf(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

function matchedBy(row: Row): string | null {
  const how =
    row.fts_rank !== null && row.sem_rank !== null
      ? "Matched by words and by meaning."
      : row.fts_rank !== null
        ? "Matched by words."
        : row.sem_rank !== null
          ? "Matched by meaning."
          : null;
  const p = row.passage;
  if (!how || !p || p.start_line === null || p.end_line === null) return how;
  // The server counts lines from 0.
  return `Lines ${p.start_line + 1} to ${p.end_line + 1}. ${how}`;
}

function textNodes(node: Node, out: Text[] = []): Text[] {
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) out.push(child as Text);
    // A <mark> is there from an earlier run over the same nodes.
    else if (child.nodeName !== "MARK") textNodes(child, out);
  }
  return out;
}

/** Wraps every word under `root` that starts with one of `words` in a <mark>. */
function markWords(root: HTMLElement, words: string[]): void {
  if (words.length === 0) return;
  const word = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${words.join("|")})[\\p{L}\\p{N}]*`,
    "giu",
  );
  for (const text of textNodes(root)) {
    const parts: (string | Node)[] = [];
    let last = 0;
    for (const match of text.data.matchAll(word)) {
      const mark = document.createElement("mark");
      mark.textContent = match[0];
      parts.push(text.data.slice(last, match.index), mark);
      last = match.index + match[0].length;
    }
    if (last > 0) text.replaceWith(...parts, text.data.slice(last));
  }
}

/**
 * A passage as Markdown with the query's words marked. The marks go on the
 * rendered text, so they cannot change how the source is read as Markdown.
 */
function Passage({ source, words, notePath }: { source: string; words: string[]; notePath: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const marked = words.join(" ");
  useLayoutEffect(() => {
    if (ref.current) markWords(ref.current, words);
  }, [source, marked]);
  // The key makes React render an unmarked copy when the text or words change.
  return (
    <div ref={ref}>
      <Markdown key={`${marked}\n${source}`} source={source} className="search-passage" notePath={notePath} />
    </div>
  );
}

/**
 * The current result: where it is filed, its title and the passage in its
 * context. Rendered with the note's path as key, so each note starts empty.
 */
function Preview({ row, onOpen }: { row: Row; onOpen: () => void }) {
  // The note's text; null until it arrives, and still null if it cannot be read.
  const [body, setBody] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.notes
      .get(row.path)
      .then((note) => {
        if (!cancelled) setBody(note.content);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [row.path]);

  const p = row.passage;
  let before = "";
  let hit = "";
  let after = "";
  let plain = "";
  if (p && p.start_line !== null && p.end_line !== null) {
    if (body === null) {
      hit = p.text;
    } else {
      const lines = body.split("\n");
      before = lines.slice(Math.max(0, p.start_line - CONTEXT_LINES), p.start_line).join("\n");
      hit = lines.slice(p.start_line, p.end_line + 1).join("\n");
      after = lines.slice(p.end_line + 1, p.end_line + 1 + CONTEXT_LINES).join("\n");
    }
  } else {
    // No line numbers to place the passage by: show how the note starts.
    plain = (body ?? p?.text ?? "").split("\n").slice(0, 2 * CONTEXT_LINES).join("\n");
  }

  return (
    <aside aria-label="Preview" className="search-preview">
      <div className="search-muted">
        {row.project && row.doc_type
          ? `${row.project} / ${row.doc_type} / ${slugOf(row.path)}`
          : row.path}
      </div>
      <h2 className="search-preview-title">{row.title}</h2>
      {before.trim() && <Markdown source={before} className="search-context" notePath={row.path} />}
      {hit.trim() && (
        <div className="search-hit" data-testid="search-hit">
          <Markdown source={hit} notePath={row.path} />
        </div>
      )}
      {after.trim() && <Markdown source={after} className="search-context" notePath={row.path} />}
      {plain.trim() && <Markdown source={plain} notePath={row.path} />}
      <Link to={`/note/${row.path}`} className="search-open" onClick={onOpen}>
        Open note
      </Link>
    </aside>
  );
}

export function SearchView() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const urlQuery = params.get("q") ?? "";
  const q = urlQuery.trim();
  const tag = params.get("tag");
  // What is in the field. It reaches the URL, and so the search, after a pause.
  const [query, setQuery] = useState(urlQuery);
  const [project, setProject] = useState<string | null>(null);
  const [docType, setDocType] = useState("");
  // Hits of the last answered search; null before the first answer.
  const [results, setResults] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Notes carrying the URL's tag; null while no tag is set or it is loading.
  const [tagged, setTagged] = useState<Row[] | null>(null);
  const [current, setCurrent] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const notes = useStore((s) => s.notes);
  const setNotes = useStore((s) => s.setNotes);
  const openTab = useStore((s) => s.openTab);
  const vaultRevision = useStore((s) => s.vaultRevision);

  // The filters are built from the store's notes. The sidebar fills them only
  // on the Notes screen, so load them here when there are none.
  useEffect(() => {
    if (useStore.getState().notes.length > 0) return;
    api.notes
      .list()
      .then(setNotes)
      .catch(() => {});
  }, [setNotes]);

  const projects = useMemo(
    () => [...new Set(notes.flatMap((n) => (n.project ? [n.project] : [])))].sort(),
    [notes],
  );
  const docTypes = useMemo(
    () => [...new Set(notes.flatMap((n) => (n.doc_type ? [n.doc_type] : [])))].sort(),
    [notes],
  );

  // A link or "See all results" can change the URL while this screen is open.
  useEffect(() => {
    setQuery(urlQuery);
  }, [urlQuery]);

  useEffect(() => {
    if (query === urlQuery) return;
    const timer = setTimeout(() => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (query) next.set("q", query);
          else next.delete("q");
          return next;
        },
        { replace: true },
      );
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!q) {
      setResults(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    api
      .graphSearch(q, { project, doc_type: docType || null, passages: true })
      .then((res) => {
        if (cancelled) return;
        setResults(res.hits);
        setFailed(false);
        setCurrent(0);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [q, project, docType, attempt]);

  useEffect(() => {
    if (!tag) {
      setTagged(null);
      return;
    }
    let cancelled = false;
    api.notes
      .list({ tag })
      .then((list) => {
        if (cancelled) return;
        setTagged(list.map((n) => ({ ...n, fts_rank: null, sem_rank: null })));
        setCurrent(0);
      })
      .catch(() => {
        if (!cancelled) setTagged([]);
      });
    return () => {
      cancelled = true;
    };
  }, [tag, vaultRevision]);

  // With a tag: the tagged notes, narrowed to the search hits once a query is
  // typed. Without one: the search hits.
  const shown = useMemo(() => {
    if (!tag) return results ?? [];
    if (!tagged) return [];
    if (!q) {
      return tagged.filter(
        (r) => (!project || r.project === project) && (!docType || r.doc_type === docType),
      );
    }
    const taggedPaths = new Set(tagged.map((r) => r.path));
    return (results ?? []).filter((r) => taggedPaths.has(r.path));
  }, [tag, tagged, results, q, project, docType]);

  // False while the first answer for what is asked is still on its way.
  const answered = tag ? tagged !== null && (!q || results !== null) : results !== null;

  const words = useMemo(
    () => [
      ...new Set(
        topicWords(q).flatMap((w) => w.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []),
      ),
    ],
    [q],
  );

  const index = Math.max(0, Math.min(current, shown.length - 1));
  const row = shown[index];

  function open(r: Row) {
    openTab(r.path, r.title);
    navigate(`/note/${r.path}`);
  }

  function move(to: number) {
    setCurrent(to);
    listRef.current?.children[to]?.scrollIntoView?.({ block: "nearest" });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(Math.min(index + 1, shown.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(Math.max(index - 1, 0));
    } else if (e.key === "Enter" && row) {
      e.preventDefault();
      open(row);
    } else if (e.key === "Escape") {
      setQuery("");
    }
  }

  function clearTag() {
    const next = new URLSearchParams(params);
    next.delete("tag");
    setParams(next, { replace: true });
  }

  return (
    <div data-testid="search-view" className="search-view">
      <h1 className="sr-only">Search results</h1>
      <label className="search-field">
        <Search size={14} strokeWidth={2} aria-hidden="true" />
        <input
          role="searchbox"
          type="search"
          aria-label="Search notes"
          placeholder="Search notes"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {(q || tag) && answered && !failed && (
          <span className="search-muted">
            {shown.length === 1 ? "1 note" : `${shown.length} notes`}
          </span>
        )}
      </label>

      <div className="search-columns">
        <div className="search-main">
          <div role="group" aria-label="Narrow the search" className="search-filters">
            <button
              type="button"
              className="search-pill"
              aria-pressed={project === null}
              onClick={() => setProject(null)}
            >
              Everywhere
            </button>
            {projects.map((p) => (
              <button
                key={p}
                type="button"
                className="search-pill"
                aria-pressed={project === p}
                onClick={() => setProject(p)}
              >
                {p}
              </button>
            ))}
            <select
              aria-label="Kind of note"
              className="search-pill"
              value={docType}
              onChange={(e) => setDocType(e.target.value)}
            >
              <option value="">Any kind</option>
              {docTypes.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            {tag && (
              <button
                type="button"
                className="search-pill"
                onClick={clearTag}
                title="Remove tag filter"
              >
                tag: {tag} ×
              </button>
            )}
          </div>

          {failed ? (
            <div className="search-state" role="alert">
              <span>The search failed.</span>
              <button
                type="button"
                className="search-pill"
                onClick={() => setAttempt((n) => n + 1)}
              >
                Try again
              </button>
            </div>
          ) : shown.length > 0 ? (
            <>
              {shown.every((r) => r.weak) && (
                <p className="search-state" role="status">
                  Nothing matches closely. These notes only share some of the words.
                </p>
              )}
              <div className="search-results" ref={listRef}>
                {shown.map((r, i) => {
                  const meta = matchedBy(r);
                  return (
                    <Link
                      key={r.path}
                      to={`/note/${r.path}`}
                      className="search-result"
                      data-result-row=""
                      aria-current={i === index ? "true" : undefined}
                      onClick={() => openTab(r.path, r.title)}
                      onMouseEnter={() => setCurrent(i)}
                    >
                      <div className="search-result-head">
                        <span className="search-result-title">{r.title}</span>
                        <span className="search-muted">
                          {r.project && r.doc_type ? `${r.project} / ${r.doc_type}` : r.path}
                        </span>
                      </div>
                      {r.passage?.text.trim() && <Passage source={r.passage.text} words={words} notePath={r.path} />}
                      {meta && <div className="search-meta">{meta}</div>}
                    </Link>
                  );
                })}
              </div>
              <p className="search-hint">Arrow keys move, Enter opens, Esc closes.</p>
            </>
          ) : !q && !tag ? (
            <p className="search-state">Type to search your notes.</p>
          ) : answered ? (
            <p className="search-state">Nothing matched. Try other words.</p>
          ) : null}
        </div>

        {row && !failed && (
          <Preview key={row.path} row={row} onOpen={() => openTab(row.path, row.title)} />
        )}
      </div>
    </div>
  );
}
