// src/server/graph/hybrid-search.ts
//
// Hybrid graph search: blends BM25 over the wide notes_fts index with
// embedding cosine via Reciprocal Rank Fusion (Cormack et al. 2009, k=60).
// Optional proximity boost multiplies a path's RRF score by 1 + 1/(1 + hops)
// when a focus note is provided; BFS over snapshot edges is capped at depth 3.
import type { Database } from "bun:sqlite";
import type { EngineLike } from "../embeddings/service";
import type { ChunkEmbeddingsRepo } from "../embeddings/chunks-repo";
import { searchChunks, groupByNote } from "../embeddings/search";
import type { GraphSnapshot } from "./snapshot";
import { buildGraphSnapshot } from "./snapshot";
import { ftsMatch, NOTES_FTS_RANK, topicWords } from "../fts-query";
import { filteredPaths, noteFilterSql, type NoteFilter } from "../note-filter";
import { queryFloor } from "../embeddings/relevance";

export const RRF_K = 60;
export const PROXIMITY_MAX_HOPS = 3;
// What a keyword rank counts for when no note has every word of the query and
// the ranking is by any of them: half a full match.
const LOOSE_KEYWORD_WEIGHT = 0.5;

/** The part of a note that best answers the query. Lines count from 0 in the note body. */
export interface HybridPassage {
  text: string;
  start_line: number | null;
  end_line: number | null;
}

export interface HybridHit {
  path: string;
  title: string;
  score: number;
  fts_rank: number | null;
  sem_rank: number | null;
  hop_distance: number | null;
  /** Set when the note only shares some words with the query and is not close to it in meaning. */
  weak?: true;
  /** Only with `passages: true`. */
  passage?: HybridPassage;
}

export interface HybridSearchOpts {
  query: string;
  limit?: number;
  focus?: string | null;
  /** Narrows both the keyword and the semantic side before ranking. */
  filter?: NoteFilter;
  /** Attach the best passage of each returned note. */
  passages?: boolean;
  snapshot?: GraphSnapshot | null;
  engine?: EngineLike;
  embeddings?: ChunkEmbeddingsRepo;
}

interface FtsRow {
  path: string;
  title: string | null;
}

function ftsRanks(
  db: Database,
  query: string,
  filter: NoteFilter | undefined,
): { ranks: Map<string, { rank: number; title: string }>; loose: boolean } {
  const out = new Map<string, { rank: number; title: string }>();
  let loose = false;
  let rows: FtsRow[];
  try {
    const where = noteFilterSql(filter, "n");
    const stmt = db.query<FtsRow, string[]>(
      `SELECT notes_fts.path AS path,
                COALESCE(n.title, notes_fts.title) AS title
         FROM notes_fts
         LEFT JOIN notes n ON n.id = notes_fts.rowid
         WHERE notes_fts MATCH ? ${where.sql}
         ORDER BY ${NOTES_FTS_RANK} ASC
         LIMIT 50`,
    );
    rows = ftsMatch(query, (match) => stmt.all(match, ...where.params), () => { loose = true; });
  } catch {
    return { ranks: out, loose };
  }
  rows.forEach((r, i) => {
    if (!out.has(r.path)) {
      out.set(r.path, { rank: i + 1, title: r.title ?? r.path });
    }
  });
  return { ranks: out, loose };
}

// How much holding every topic word of the query is worth, in cosine units,
// when choosing which chunk of a note to show.
const PASSAGE_WORD_BONUS = 0.15;

function lowerTopicWords(query: string): string[] {
  return [...new Set(topicWords(query).flatMap((w) => w.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []))];
}

/** Share of the words found in the text, 0 to 1. */
function wordCoverage(text: string, words: string[]): number {
  if (words.length === 0) return 0;
  const lower = text.toLowerCase();
  return words.filter((w) => lower.includes(w)).length / words.length;
}

interface SemanticRank {
  rank: number;
  passage: HybridPassage;
}

/** Null when the query could not be compared with any note: no model answer, or no vectors. */
async function semanticRanks(
  query: string,
  engine: EngineLike,
  embeddings: ChunkEmbeddingsRepo,
  allowed: Set<string> | null,
): Promise<Map<string, SemanticRank> | null> {
  const out = new Map<string, SemanticRank>();
  let vectors: Float32Array[];
  try {
    vectors = await engine.embedBatch([query], "query");
  } catch {
    return null;
  }
  if (!vectors[0]) return null;
  const all = embeddings.scanAll(engine.model);
  const rows = allowed ? all.filter((r) => allowed.has(r.note_path)) : all;
  if (rows.length === 0) return null;
  // Without a floor every query "matches" its 50 nearest notes, however far.
  const hits = searchChunks(vectors[0], rows, { limit: 250, minScore: queryFloor(engine.model) });
  const grouped = groupByNote(hits, 50);
  // The passage shown for a note is not always its closest chunk: a short
  // summary often scores a little higher than the section that holds the
  // answer. Among a note's chunks, holding the query's words counts too.
  const words = lowerTopicWords(query);
  const passages = new Map<string, { passage: HybridPassage; value: number }>();
  for (const h of hits) {
    const value = h.score + PASSAGE_WORD_BONUS * wordCoverage(h.chunk_text, words);
    const best = passages.get(h.note_path);
    if (!best || value > best.value) {
      passages.set(h.note_path, {
        value,
        passage: { text: h.chunk_text, start_line: h.start_line, end_line: h.end_line },
      });
    }
  }
  // groupByNote keeps journal chunks entry-granular, so the same note_path can
  // appear multiple times. Keep its BEST (first, highest-score) rank — mirrors
  // the FTS builder's `if (!out.has(...))` guard. Without this the last (worst)
  // duplicate would win and journal notes would rank lower in RRF, not higher.
  grouped.forEach((g, i) => {
    if (!out.has(g.note_path)) {
      out.set(g.note_path, { rank: i + 1, passage: passages.get(g.note_path)!.passage });
    }
  });
  return out;
}

/**
 * Passage for a note found by keywords only: its stored chunk holding the most
 * query words, or the start of its text when it has no chunks yet.
 */
function keywordPassage(
  db: Database,
  path: string,
  query: string,
  embeddings: ChunkEmbeddingsRepo | undefined,
  model: string | undefined,
): HybridPassage {
  const chunks = embeddings && model ? embeddings.listByNote(path, model) : [];
  if (chunks.length > 0) {
    const words = lowerTopicWords(query);
    let best = chunks[0]!;
    let bestCount = -1;
    for (const c of [...chunks].sort((a, b) => a.start_line - b.start_line)) {
      const count = wordCoverage(c.chunk_text, words);
      if (count > bestCount) {
        best = c;
        bestCount = count;
      }
    }
    return { text: best.chunk_text, start_line: best.start_line, end_line: best.end_line };
  }
  const row = db
    .query<{ content: string | null }, [string]>(
      `SELECT f.content AS content FROM notes n
         JOIN notes_fts f ON f.rowid = n.id WHERE n.path = ?`,
    )
    .get(path);
  return { text: row?.content ?? "", start_line: null, end_line: null };
}

function buildAdjacency(snap: GraphSnapshot): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  for (const e of snap.edges) {
    if (!adj.has(e.source)) adj.set(e.source, new Set());
    if (!adj.has(e.target)) adj.set(e.target, new Set());
    adj.get(e.source)!.add(e.target);
    adj.get(e.target)!.add(e.source);
  }
  return adj;
}

function bfsHops(
  start: string,
  adj: Map<string, Set<string>>,
  maxDepth: number,
): Map<string, number> {
  const dist = new Map<string, number>();
  dist.set(start, 0);
  const queue: string[] = [start];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    const d = dist.get(cur)!;
    if (d >= maxDepth) continue;
    for (const nb of adj.get(cur) ?? []) {
      if (dist.has(nb)) continue;
      dist.set(nb, d + 1);
      queue.push(nb);
    }
  }
  return dist;
}

export async function hybridSearch(
  db: Database,
  opts: HybridSearchOpts,
): Promise<HybridHit[]> {
  const limit = opts.limit ?? 30;
  const q = opts.query.trim();
  if (!q) return [];

  // Generated indexes and SCHEMA.md describe the vault; they are not hits.
  const filter: NoteFilter = { ...opts.filter, skipGenerated: true };
  const { ranks: fts, loose } = ftsRanks(db, q, filter);
  const compared =
    opts.engine && opts.embeddings
      ? await semanticRanks(q, opts.engine, opts.embeddings, filteredPaths(db, filter))
      : null;
  const sem = compared ?? new Map<string, SemanticRank>();

  const allPaths = new Set<string>([...fts.keys(), ...sem.keys()]);
  if (allPaths.size === 0) return [];

  let hopMap: Map<string, number> | null = null;
  if (opts.focus) {
    const snap = opts.snapshot ?? buildGraphSnapshot(db);
    const adj = buildAdjacency(snap);
    hopMap = bfsHops(opts.focus, adj, PROXIMITY_MAX_HOPS);
  }

  const titleFor = (path: string): string => {
    const f = fts.get(path);
    if (f) return f.title;
    const r = db
      .query<{ title: string | null }, [string]>(
        `SELECT title FROM notes WHERE path = ?`,
      )
      .get(path);
    return r?.title ?? path;
  };

  const results: HybridHit[] = [];
  for (const path of allPaths) {
    const ftsRank = fts.get(path)?.rank ?? null;
    const semRank = sem.get(path)?.rank ?? null;
    const ftsContrib = ftsRank !== null ? (loose ? LOOSE_KEYWORD_WEIGHT : 1) / (RRF_K + ftsRank) : 0;
    const semContrib = semRank !== null ? 1 / (RRF_K + semRank) : 0;
    let score = ftsContrib + semContrib;
    let hop: number | null = null;
    if (hopMap) {
      const h = hopMap.get(path);
      if (h !== undefined) {
        hop = h;
        score *= 1 + 1 / (1 + h);
      }
    }
    results.push({
      path,
      title: titleFor(path),
      score,
      fts_rank: ftsRank,
      sem_rank: semRank,
      hop_distance: hop,
      ...(compared && loose && semRank === null ? { weak: true as const } : {}),
    });
  }

  results.sort((a, b) => b.score - a.score);
  const top = results.slice(0, limit);
  if (opts.passages) {
    for (const hit of top) {
      hit.passage =
        sem.get(hit.path)?.passage ??
        keywordPassage(db, hit.path, q, opts.embeddings, opts.engine?.model);
    }
  }
  return top;
}
