// src/server/mcp/tools/search.ts
//
// The default way to find notes: keyword and semantic ranking fused, with
// filters applied before ranking. Each hit carries one passage and its line
// range, sized to be read without opening the note.
import { McpError, MCP_ERROR } from "../errors";
import { hybridSearch, RRF_K, type HybridHit } from "../../graph/hybrid-search";
import { DOC_TYPES, type DocType } from "../../vocab/doc-types";
import type { ToolDef } from "../types";

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 25;
const MAX_QUERIES = 5;
// A chunk is at most about 350 words; only an unusually dense one (tables,
// long links) is cut.
const PASSAGE_MAX_CHARS = 3000;

interface Input {
  query?: string;
  /** Other phrasings of the same question; results are fused across them. */
  queries?: string[];
  limit?: number;
  project?: string;
  doc_type?: DocType;
  thread?: string;
  folder?: string;
  /** Path of a note; notes close to it in the graph rank higher. */
  focus?: string;
}

interface SearchHit {
  /** Cite this: `<path>#L<first>-<last>`, or the path when no lines are known. */
  id: string;
  path: string;
  title: string;
  score: number;
  passage: string;
  passage_truncated: boolean;
  /** First and last line of the passage; pass them to get_note to read it whole. */
  lines: [number, number] | null;
  matched_by: Array<"keyword" | "semantic">;
  project: string | null;
  doc_type: string | null;
  thread: string | null;
}

interface Output {
  results: SearchHit[];
  queries: string[];
  /** Present when no result is a real match. */
  note?: string;
}

interface NoteMeta {
  path: string;
  project: string | null;
  doc_type: string | null;
  thread: string | null;
}

/** At most `max` characters of `text`, starting near the first query word. */
function clip(text: string, query: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  const lower = text.toLowerCase();
  const words = query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  let first = -1;
  for (const w of words) {
    const i = lower.indexOf(w);
    if (i !== -1 && (first === -1 || i < first)) first = i;
  }
  const start = Math.min(Math.max(0, first - Math.floor(max / 4)), text.length - max);
  return {
    text: (start > 0 ? "…" : "") + text.slice(start, start + max) + (start + max < text.length ? "…" : ""),
    truncated: true,
  };
}

export const searchTool: ToolDef<Input, Output> = {
  name: "search",
  description:
    "Find notes. Start here: combines keyword and semantic ranking, applies project/doc_type/thread/folder filters before ranking, and returns one passage per note with its line range (lines count from 0 in the note body, as in get_note). Generated project indexes and SCHEMA.md are left out. Pass `queries` with a few phrasings of the same question to widen recall. Cite hits by `id`. `note` says when nothing matches closely.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
      queries: {
        type: "array",
        items: { type: "string" },
        description: `Up to ${MAX_QUERIES} phrasings, fused into one ranking.`,
      },
      limit: { type: "number", description: `Default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}.` },
      project: { type: "string" },
      doc_type: { type: "string", enum: [...DOC_TYPES] },
      thread: { type: "string" },
      folder: { type: "string", description: "Path prefix, e.g. projects/garden." },
      focus: { type: "string", description: "Note path; notes near it in the graph rank higher." },
    },
  },
  async handler(ctx, input) {
    const queries = [
      ...new Set(
        [input.query, ...(input.queries ?? [])]
          .map((q) => (typeof q === "string" ? q.trim() : ""))
          .filter(Boolean),
      ),
    ].slice(0, MAX_QUERIES);
    if (queries.length === 0) {
      throw new McpError(MCP_ERROR.INVALID_PARAMS, "query or queries is required");
    }
    const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(input.limit ?? DEFAULT_LIMIT)));
    const semantic = process.env.SCRYPT_EMBED_DISABLE !== "1";

    // Best rank of each note per query, fused the same way hybridSearch fuses
    // its keyword and semantic sides.
    const fused = new Map<string, { score: number; best: HybridHit; query: string; bestScore: number }>();
    for (const query of queries) {
      const hits = await hybridSearch(ctx.db, {
        query,
        limit: limit * 3,
        focus: input.focus ?? null,
        filter: {
          project: input.project,
          doc_type: input.doc_type,
          thread: input.thread,
          folder: input.folder,
        },
        engine: semantic ? ctx.engine : undefined,
        embeddings: semantic ? ctx.embeddings : undefined,
        passages: true,
      });
      hits.forEach((hit, i) => {
        const gain = queries.length === 1 ? hit.score : 1 / (RRF_K + i + 1);
        const seen = fused.get(hit.path);
        if (!seen) {
          fused.set(hit.path, { score: gain, best: hit, query, bestScore: hit.score });
        } else {
          seen.score += gain;
          if (hit.score > seen.bestScore) {
            seen.best = hit;
            seen.query = query;
            seen.bestScore = hit.score;
          }
        }
      });
    }

    const top = [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit);

    const metaByPath = new Map<string, NoteMeta>();
    if (top.length > 0) {
      const metas = ctx.db
        .query<NoteMeta, string[]>(
          `SELECT path, project, doc_type, thread FROM notes
            WHERE path IN (${top.map(() => "?").join(",")})`,
        )
        .all(...top.map((t) => t.best.path));
      for (const m of metas) metaByPath.set(m.path, m);
    }

    const note = top.every((t) => t.best.weak)
      ? top.length > 0
        ? "Nothing matches closely. These notes only share some words with the query; the vault may not hold the answer."
        : "Nothing matches."
      : undefined;

    return {
      queries,
      ...(note ? { note } : {}),
      results: top.map(({ score, best, query }) => {
        const passage = best.passage ?? null;
        const clipped = clip(passage?.text ?? "", query, PASSAGE_MAX_CHARS);
        const lines: [number, number] | null =
          passage && passage.start_line !== null && passage.end_line !== null
            ? [passage.start_line, passage.end_line]
            : null;
        const meta = metaByPath.get(best.path);
        const matched_by: SearchHit["matched_by"] = [];
        if (best.fts_rank !== null) matched_by.push("keyword");
        if (best.sem_rank !== null) matched_by.push("semantic");
        return {
          id: lines ? `${best.path}#L${lines[0]}-${lines[1]}` : best.path,
          path: best.path,
          title: best.title,
          score,
          passage: clipped.text,
          passage_truncated: clipped.truncated,
          lines,
          matched_by,
          project: meta?.project ?? null,
          doc_type: meta?.doc_type ?? null,
          thread: meta?.thread ?? null,
        };
      }),
    };
  },
};
