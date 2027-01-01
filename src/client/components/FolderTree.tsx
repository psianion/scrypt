import { useEffect, useMemo, useRef, useState } from "react";
import { DOC_TYPES } from "../../server/vocab/doc-types";
import {
  buildProjectTree,
  type FolderTreeNote,
} from "./FolderTree.helpers";
import { SyncDot } from "./SyncDot";
import { useSyncStatus, syncDotState } from "../stores/syncStatus";

const STORAGE_KEY = "scrypt.sidebar.expanded";

function loadExpanded(): Set<string> {
  try {
    const raw =
      typeof localStorage !== "undefined"
        ? localStorage.getItem(STORAGE_KEY)
        : null;
    if (!raw) return new Set();
    return new Set(JSON.parse(raw));
  } catch {
    return new Set();
  }
}

function saveExpanded(expanded: Set<string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...expanded]));
  } catch {
    /* storage disabled — ignore */
  }
}

export interface FolderTreeProps {
  notes: FolderTreeNote[];
  thread?: { project: string; thread: string } | null;
  showAllTypes?: boolean;
  currentPath?: string;
  onNoteClick?: (path: string) => void;
}

export function FolderTree({
  notes,
  thread = null,
  showAllTypes = false,
  currentPath,
  onNoteClick,
}: FolderTreeProps) {
  // Open rows, by key: "<project>" for a project, "<project>/<doc type>" for
  // a doc type inside it.
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded());

  const notPushed = useSyncStatus((s) => s.notPushed);
  const clashes = useSyncStatus((s) => s.clashes);

  const groups = useMemo(
    () => buildProjectTree(notes, { thread }),
    [notes, thread],
  );

  // Open the project and doc type that hold the current note, once for each
  // note, so its row shows and the rows can still be closed by hand.
  const revealed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (revealed.current === currentPath) return;
    for (const g of groups) {
      for (const [dt, docNotes] of g.docTypes) {
        if (!docNotes.some((n) => currentPath === `/note/${n.path}`)) continue;
        revealed.current = currentPath;
        setExpanded((prev) => new Set([...prev, g.project, `${g.project}/${dt}`]));
        return;
      }
    }
  }, [currentPath, groups]);

  if (groups.length === 0) {
    return (
      <div className="px-3 py-4 text-xs text-[var(--text-muted)]">
        Drop a markdown file here or press <kbd>+</kbd> to create one.
      </div>
    );
  }

  function toggle(key: string): void {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      saveExpanded(next);
      return next;
    });
  }

  return (
    <div data-testid="folder-tree">
      {groups.map((g) => {
        const projectOpen = expanded.has(g.project);
        const docTypeEntries = showAllTypes
          ? DOC_TYPES.map((dt) => [dt, g.docTypes.get(dt) ?? []] as const)
          : [...g.docTypes.entries()];

        return (
          <div key={g.project} data-project={g.project}>
            <button
              type="button"
              onClick={() => toggle(g.project)}
              aria-expanded={projectOpen}
              className="atlas-press atlas-row tree-row"
            >
              <span className="atlas-row-name" title={g.project}>
                {g.project === "_inbox" ? "Inbox" : g.project}
              </span>
              <span className="atlas-row-note">{g.total}</span>
            </button>

            {projectOpen &&
              docTypeEntries.map(([dt, docNotes]) => {
                const key = `${g.project}/${dt}`;
                const open = expanded.has(key);
                return (
                  <div key={dt} data-doc-type={dt}>
                    <button
                      type="button"
                      onClick={() => toggle(key)}
                      aria-expanded={open}
                      className="atlas-press atlas-row tree-row tree-row--type"
                    >
                      <span className="atlas-row-name">{dt}</span>
                      <span className="atlas-row-note">{docNotes.length}</span>
                    </button>
                    {open &&
                      docNotes.map((n) => {
                        const label =
                          n.title && n.title.length > 0
                            ? n.title
                            : (n.path.split("/").pop() ?? n.path);
                        return (
                          <button
                            key={n.path}
                            type="button"
                            onClick={() => onNoteClick?.(n.path)}
                            aria-current={
                              currentPath === `/note/${n.path}` ? "page" : undefined
                            }
                            className="atlas-press atlas-row tree-row tree-row--note"
                          >
                            <SyncDot state={syncDotState(n.path, notPushed, clashes)} />
                            <span className="atlas-row-name" title={label}>{label}</span>
                          </button>
                        );
                      })}
                  </div>
                );
              })}
          </div>
        );
      })}
    </div>
  );
}
