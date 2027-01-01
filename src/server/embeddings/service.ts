// src/server/embeddings/service.ts
//
// Ties chunker + engine + chunk repo + progress bus into one pipeline.
// Called by the indexer's file-watch path and by the MCP create_note
// tool. The service is sync in the sense that embedNote awaits every
// batch before returning — the UI animation driven by the progress bus
// is what makes it feel live.
import {
  chunkNote,
  type ChunkOptions,
  type EmbeddingChunk,
} from "./chunker";
import type { ChunkEmbeddingsRepo } from "./chunks-repo";
import { isGeneratedNotePath } from "../note-filter";
import type { ProgressBus } from "./progress";
import type { ParsedStructural } from "../indexer/structural-parse";

/** What a text is being embedded as. Some models embed search queries differently from the notes they search. */
export type EmbedKind = "document" | "query";

export interface EngineLike {
  model: string;
  batchSize: number;
  embedBatch(texts: string[], kind?: EmbedKind): Promise<Float32Array[]>;
  prewarm?(): Promise<void>;
}

export interface EmbedResult {
  chunks_total: number;
  chunks_embedded: number;
  embed_ms: number;
}

// Shared surface implemented by both EmbeddingService (sync, in-process,
// used by scrypt-reindex CLI) and EmbedClient (worker-thread proxy, used
// by every in-server consumer).
export interface EmbedderLike {
  embedNote(
    parsed: ParsedStructural,
    correlationId: string,
  ): Promise<EmbedResult>;
}

interface EmbeddingServiceOptions {
  engine: EngineLike;
  repo: ChunkEmbeddingsRepo;
  bus: ProgressBus;
  chunkOpts: ChunkOptions;
}

export class EmbeddingService {
  /** The last run asked for, per note path, while it is unfinished. */
  private inflight = new Map<string, { key: string; promise: Promise<EmbedResult> }>();

  constructor(private opts: EmbeddingServiceOptions) {}

  async embedNote(
    parsed: ParsedStructural,
    correlationId: string,
  ): Promise<EmbedResult> {
    // Coalesce concurrent embeds for the same (path, title, content_hash) so
    // that MCP create_note + the fs watcher's follow-up reindexNote
    // share a single pipeline run instead of racing and double-firing
    // every UI overlay event.
    const key = `${parsed.title}\u0000${parsed.contentHash}`;
    const last = this.inflight.get(parsed.notePath);
    if (last?.key === key) return last.promise;
    // Another version of the note waits for the one before it: a slow older
    // run finishing last would put its chunks in place of the newer ones.
    const run = () => this.embedNoteImpl(parsed, correlationId);
    const promise = (last ? last.promise.then(run, run) : run()).finally(() => {
      if (this.inflight.get(parsed.notePath)?.promise === promise) {
        this.inflight.delete(parsed.notePath);
      }
    });
    this.inflight.set(parsed.notePath, { key, promise });
    return promise;
  }

  private async embedNoteImpl(
    parsed: ParsedStructural,
    correlationId: string,
  ): Promise<EmbedResult> {
    const { engine, repo, bus, chunkOpts } = this.opts;
    const startedAt = Date.now();

    // Generated files are not notes: keep them out of semantic search, and
    // drop what an earlier version embedded for them.
    if (isGeneratedNotePath(parsed.notePath)) {
      repo.deleteByNote(parsed.notePath, engine.model);
      return { chunks_total: 0, chunks_embedded: 0, embed_ms: 0 };
    }

    const chunks = chunkNote(parsed, chunkOpts);

    // Fast-path: if every chunk is already cached with matching hash
    // (sequential re-invocation with unchanged content), skip the
    // pipeline and emit nothing so the UI overlay isn't re-pulsed.
    if (
      chunks.length > 0 &&
      chunks.every((c) =>
        repo.hasFreshChunk(
          c.note_path,
          c.chunk_id,
          engine.model,
          c.content_hash,
        ),
      )
    ) {
      // A section may have been removed while the rest stayed as it was.
      repo.deleteMissingChunks(
        parsed.notePath,
        engine.model,
        new Set(chunks.map((c) => c.chunk_id)),
      );
      return {
        chunks_total: chunks.length,
        chunks_embedded: chunks.length,
        embed_ms: 0,
      };
    }

    bus.emit({
      type: "embedding_progress",
      correlation_id: correlationId,
      note_path: parsed.notePath,
      phase: "parsing",
    });

    bus.emit({
      type: "embedding_progress",
      correlation_id: correlationId,
      note_path: parsed.notePath,
      phase: "chunking",
      chunk_total: chunks.length,
    });

    const misses: EmbeddingChunk[] = [];
    const hitIds = new Set<string>();
    const allIds = new Set<string>();
    for (const c of chunks) {
      allIds.add(c.chunk_id);
      if (
        repo.hasFreshChunk(
          c.note_path,
          c.chunk_id,
          engine.model,
          c.content_hash,
        )
      ) {
        hitIds.add(c.chunk_id);
        continue;
      }
      // Same text under another id (a heading moved): keep its vector.
      const known = repo.findVectorByHash(c.note_path, engine.model, c.content_hash);
      if (known) {
        repo.upsert({
          note_path: c.note_path,
          chunk_id: c.chunk_id,
          chunk_text: c.display_text,
          start_line: c.start_line,
          end_line: c.end_line,
          model: engine.model,
          dims: known.length,
          vector: known,
          content_hash: c.content_hash,
        });
        hitIds.add(c.chunk_id);
      } else {
        misses.push(c);
      }
    }

    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      bus.emit({
        type: "embedding_progress",
        correlation_id: correlationId,
        note_path: parsed.notePath,
        phase: "embedding",
        chunk_id: c.chunk_id,
        chunk_index: i,
        chunk_total: chunks.length,
        chunk_range: [c.start_line, c.end_line],
        cache_hit: hitIds.has(c.chunk_id),
      });
    }

    const batches: EmbeddingChunk[][] = [];
    for (let i = 0; i < misses.length; i += engine.batchSize) {
      batches.push(misses.slice(i, i + engine.batchSize));
    }

    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      const vectors = await engine.embedBatch(batch.map((c) => c.text));
      for (let i = 0; i < batch.length; i++) {
        const c = batch[i];
        repo.upsert({
          note_path: c.note_path,
          chunk_id: c.chunk_id,
          chunk_text: c.display_text,
          start_line: c.start_line,
          end_line: c.end_line,
          model: engine.model,
          dims: vectors[i].length,
          vector: vectors[i],
          content_hash: c.content_hash,
        });
      }
      for (const c of batch) {
        bus.emit({
          type: "embedding_progress",
          correlation_id: correlationId,
          note_path: parsed.notePath,
          phase: "stored",
          chunk_id: c.chunk_id,
          chunk_range: [c.start_line, c.end_line],
          batch_index: b,
          batch_total: batches.length,
        });
      }
    }

    for (const c of chunks) {
      if (hitIds.has(c.chunk_id)) {
        bus.emit({
          type: "embedding_progress",
          correlation_id: correlationId,
          note_path: parsed.notePath,
          phase: "stored",
          chunk_id: c.chunk_id,
          chunk_range: [c.start_line, c.end_line],
          cache_hit: true,
        });
      }
    }

    repo.deleteMissingChunks(parsed.notePath, engine.model, allIds);

    const embed_ms = Date.now() - startedAt;
    bus.emit({
      type: "embedding_progress",
      correlation_id: correlationId,
      note_path: parsed.notePath,
      phase: "done",
    });

    return {
      chunks_total: chunks.length,
      chunks_embedded: chunks.length,
      embed_ms,
    };
  }
}
