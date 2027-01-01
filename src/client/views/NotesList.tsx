import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { api } from "../api";
import type { NoteMeta } from "../../shared/types";
import { isGeneratedNotePath } from "../../server/note-filter";
import { Dropzone } from "../components/Dropzone";
import { SyncDot } from "../components/SyncDot";
import { deriveProjectDocType } from "../components/FolderTree.helpers";
import { useSyncStatus, syncDotState } from "../stores/syncStatus";
import { useStore } from "../store";
import "./NotesList.css";

type SortKey = "modified" | "created" | "title";

export function NotesList() {
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [sort, setSort] = useState<SortKey>("modified");
  const [tagFilter, setTagFilter] = useState("");
  const notPushed = useSyncStatus((s) => s.notPushed);
  const clashes = useSyncStatus((s) => s.clashes);

  const vaultRevision = useStore((s) => s.vaultRevision);

  useEffect(() => {
    api.notes
      .list()
      .then((all) => setNotes(all.filter((n) => !isGeneratedNotePath(n.path))))
      .catch(() => setNotes([]));
  }, [vaultRevision]);

  const filtered = useMemo(() => {
    let out = notes;
    if (tagFilter) {
      out = out.filter((n) =>
        n.tags.some((t) => t.toLowerCase().includes(tagFilter.toLowerCase())),
      );
    }
    out = [...out].sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      const aVal = a[sort] || "";
      const bVal = b[sort] || "";
      return bVal.localeCompare(aVal);
    });
    return out;
  }, [notes, sort, tagFilter]);

  return (
    <Dropzone className="notes-main">
      <main data-testid="notes-list" className="notes-list">
        <div className="notes-main-head">
          <span>{filtered.length} notes</span>
          <input
            placeholder="Filter by tag"
            aria-label="Filter by tag"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            className="notes-list-field"
          />
          <select
            aria-label="Sort by"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            className="notes-list-field"
          >
            <option value="modified">Modified</option>
            <option value="created">Created</option>
            <option value="title">Title</option>
          </select>
        </div>
        <div className="notes-list-rows">
          {filtered.map((n) => {
            const derived = deriveProjectDocType(n.path);
            return (
              <Link
                key={n.path}
                to={`/note/${n.path}`}
                data-testid="note-row"
                className="atlas-press atlas-row"
              >
                <SyncDot state={syncDotState(n.path, notPushed, clashes)} />
                <span className="atlas-row-name">{n.title}</span>
                <span className="atlas-row-note">
                  {[n.project ?? derived.project, n.doc_type ?? derived.doc_type]
                    .filter(Boolean)
                    .join(" / ")}
                </span>
                <time className="atlas-row-note notes-list-date">
                  {n.modified?.slice(0, 10)}
                </time>
              </Link>
            );
          })}
        </div>
      </main>
    </Dropzone>
  );
}
