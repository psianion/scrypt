// src/server/note-filter.ts
//
// One way to narrow a search to part of the vault. Search code applies it
// before ranking, so a filtered search still fills its result limit.
import type { Database } from "bun:sqlite";

export interface NoteFilter {
  project?: string | null;
  doc_type?: string | null;
  thread?: string | null;
  /** Path prefix, e.g. "projects/garden". */
  folder?: string | null;
  /**
   * Leave out files that describe the vault instead of holding notes: the
   * generated project indexes, which repeat every note title, and SCHEMA.md.
   */
  skipGenerated?: boolean;
}

/**
 * Files that describe the vault instead of holding notes: the generated
 * project indexes, which repeat every note title, and SCHEMA.md.
 */
export function isGeneratedNotePath(path: string): boolean {
  return path === "SCHEMA.md" || path === "_index.md" || path.endsWith("/_index.md");
}

/** SQL conditions (each starting with AND) on a `notes` row aliased `alias`. */
export function noteFilterSql(
  filter: NoteFilter | undefined,
  alias: string,
): { sql: string; params: string[] } {
  const conds: string[] = [];
  const params: string[] = [];
  if (filter?.project) {
    conds.push(`AND ${alias}.project = ?`);
    params.push(filter.project);
  }
  if (filter?.doc_type) {
    conds.push(`AND ${alias}.doc_type = ?`);
    params.push(filter.doc_type);
  }
  if (filter?.thread) {
    conds.push(`AND ${alias}.thread = ?`);
    params.push(filter.thread);
  }
  if (filter?.folder) {
    conds.push(`AND ${alias}.path LIKE ? ESCAPE '\\'`);
    params.push(`${filter.folder.replace(/[\\%_]/g, "\\$&")}%`);
  }
  if (filter?.skipGenerated) {
    conds.push(
      `AND ${alias}.path NOT LIKE '%/!_index.md' ESCAPE '!' AND ${alias}.path NOT IN ('_index.md', 'SCHEMA.md')`,
    );
  }
  return { sql: conds.join(" "), params };
}

/** Paths of the notes the filter lets through; null when it filters nothing. */
export function filteredPaths(
  db: Database,
  filter: NoteFilter | undefined,
): Set<string> | null {
  const { sql, params } = noteFilterSql(filter, "n");
  if (!sql) return null;
  const rows = db
    .query<{ path: string }, string[]>(`SELECT n.path FROM notes n WHERE 1 = 1 ${sql}`)
    .all(...params);
  return new Set(rows.map((r) => r.path));
}
