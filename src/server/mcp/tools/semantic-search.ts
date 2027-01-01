// src/server/mcp/tools/semantic-search.ts
import { McpError, MCP_ERROR } from "../errors";
import { searchChunks, groupByNote } from "../../embeddings/search";
import type { ToolDef, ToolContext } from "../types";
import { DOC_TYPES, type DocType } from "../../vocab/doc-types";
import { formatEntryDateTime } from "../../../shared/date";
import { filteredPaths } from "../../note-filter";
import { queryFloor } from "../../embeddings/relevance";

interface Input {
  query: string;
  limit?: number;
  folder?: string;
  min_score?: number;
  /** ingest-v3: restrict results to a single project. */
  project?: string;
  /** ingest-v3: restrict results to a single doc_type. */
  doc_type?: DocType;
  /** ingest-v3: restrict results to a single thread. */
  thread?: string;
}

interface SearchResult {
  path: string;
  title: string;
  score: number;
  snippet: string;
  chunk_id: string;
  chunk_range: [number, number];
  project: string | null;
  doc_type: string | null;
  thread: string | null;
  /** For journal hits only: the entry's exact UTC ISO timestamp. */
  entry_time?: string;
  /** For journal hits only: "YYYY-MM-DD · h:mm A" rendering of entry_time. */
  entry_display?: string;
}

const ENTRY_ISO = /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/;

/**
 * Journal entries are headed by their exact UTC ISO timestamp, which the
 * indexer stores as the section's `heading_text`. The chunk_id is either the
 * section id or `<section_id>:part_N`, so strip the part suffix to recover the
 * section, then read its heading. Returns the entry datetime when the hit is a
 * journal chunk whose heading is a UTC ISO; otherwise null.
 */
function journalEntryTime(
  db: ToolContext["db"],
  note_path: string,
  chunk_id: string,
): { time: string; display: string } | null {
  if (!note_path.startsWith("journal/")) return null;
  const sectionId = chunk_id.replace(/:part_\d+$/, "");
  const row = db
    .query<{ heading_text: string | null }, [string]>(
      `SELECT heading_text FROM note_sections WHERE id = ?`,
    )
    .get(sectionId);
  const h = row?.heading_text;
  if (!h || !ENTRY_ISO.test(h)) return null;
  return { time: h, display: formatEntryDateTime(h) };
}

interface Output {
  results: SearchResult[];
  model: string;
}

interface NoteMeta {
  path: string;
  title: string | null;
  project: string | null;
  doc_type: string | null;
  thread: string | null;
}

export const semanticSearchTool: ToolDef<Input, Output> = {
  name: "semantic_search",
  description:
    "Semantic-only search: embeds the query and returns notes whose chunks are most similar by cosine, with raw scores. Prefer `search`, which also matches keywords. Supports project/doc_type/thread filters (ingest-v3).",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
      limit: { type: "number" },
      folder: { type: "string" },
      min_score: { type: "number" },
      project: { type: "string" },
      doc_type: { type: "string", enum: [...DOC_TYPES] },
      thread: { type: "string" },
    },
    required: ["query"],
  },
  async handler(ctx, input) {
    if (process.env.SCRYPT_EMBED_DISABLE === "1") {
      throw new McpError(
        MCP_ERROR.EMBED_DISABLED,
        "embedding disabled via SCRYPT_EMBED_DISABLE",
      );
    }
    const limit = input.limit ?? 20;
    const minScore = input.min_score ?? queryFloor(ctx.engine.model);
    let vectors: Float32Array[];
    try {
      vectors = await ctx.engine.embedBatch([input.query], "query");
    } catch (err) {
      throw new McpError(
        MCP_ERROR.EMBED_UNAVAILABLE,
        `embedding model failed: ${err}`,
      );
    }
    // Filters come first, so a filtered search still returns up to `limit`.
    const allowed = filteredPaths(ctx.db, {
      project: input.project,
      doc_type: input.doc_type,
      thread: input.thread,
      folder: input.folder,
    });
    const all = ctx.embeddings.scanAll(ctx.engine.model);
    const rows = allowed ? all.filter((r) => allowed.has(r.note_path)) : all;
    const hits = searchChunks(vectors[0], rows, {
      limit: limit * 5,
      minScore,
    });
    const grouped = groupByNote(hits, limit);

    // ingest-v3: join against notes so we can expose project/doc_type/thread.
    // We only look up the paths that made it into `grouped` to keep this
    // cheap.
    const paths = grouped.map((g) => g.note_path);
    const metaByPath = new Map<string, NoteMeta>();
    if (paths.length > 0) {
      const placeholders = paths.map(() => "?").join(",");
      const metas = ctx.db
        .query<NoteMeta, string[]>(
          `SELECT path, title, project, doc_type, thread
             FROM notes
            WHERE path IN (${placeholders})`,
        )
        .all(...paths);
      for (const m of metas) metaByPath.set(m.path, m);
    }

    return {
      results: grouped.map((g) => {
        const m = metaByPath.get(g.note_path);
        const result: SearchResult = {
          path: g.note_path,
          title: m?.title ?? g.note_path,
          score: g.score,
          snippet: g.chunk_text,
          chunk_id: g.chunk_id,
          chunk_range: [g.start_line, g.end_line] as [number, number],
          project: m?.project ?? null,
          doc_type: m?.doc_type ?? null,
          thread: m?.thread ?? null,
        };
        const entry = journalEntryTime(ctx.db, g.note_path, g.chunk_id);
        if (entry) {
          result.entry_time = entry.time;
          result.entry_display = entry.display;
        }
        return result;
      }),
      model: ctx.engine.model,
    };
  },
};
