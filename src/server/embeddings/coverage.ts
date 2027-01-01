// src/server/embeddings/coverage.ts
//
// How many notes are embedded, for the Settings screen. A note counts only
// when every chunk of its current text is stored for the current model, so a
// half-embedded or edited note does not. A note found complete is remembered
// by its content hash; only the others are looked at again on the next count.
import type { Database } from "bun:sqlite";
import { parseStructural } from "../indexer/structural-parse";
import { noteFilterSql } from "../note-filter";
import { chunkNote, type ChunkOptions } from "./chunker";

export interface EmbedCoverageOptions {
  db: Database;
  model: string;
  chunkOpts: ChunkOptions;
  readRaw: (path: string) => Promise<string | null>;
  /** Paths queued for embedding, being embedded, or waiting to be tried again. */
  queued: () => Iterable<string>;
}

export interface EmbedCounts {
  notes: number;
  embedded: number;
  /** Queued notes that are not embedded yet. */
  waiting: number;
}

interface NoteRow {
  path: string;
  content_hash: string;
}

export class EmbedCoverage {
  /** Content hash a note had when it was found complete. */
  private complete = new Map<string, string>();
  /** Chunk id to chunk hash, for the text of a note not yet complete. */
  private wanted = new Map<string, { hash: string; chunks: Map<string, string> }>();

  constructor(private opts: EmbedCoverageOptions) {}

  async count(): Promise<EmbedCounts> {
    for (const note of this.notes()) {
      if (this.complete.get(note.path) === note.content_hash) continue;
      if (this.wanted.get(note.path)?.hash === note.content_hash) continue;
      await this.readWanted(note);
    }

    // No waiting from here on, so the rows, the queue and the chunks agree.
    const notes = this.notes();
    const queued = new Set(this.opts.queued());
    let embedded = 0;
    let waiting = 0;
    for (const note of notes) {
      const isQueued = queued.has(note.path);
      if (this.isEmbedded(note, isQueued)) embedded++;
      else if (isQueued) waiting++;
    }
    return { notes: notes.length, embedded, waiting };
  }

  private notes(): NoteRow[] {
    // Generated indexes and SCHEMA.md describe the vault; they are not notes.
    const real = noteFilterSql({ skipGenerated: true }, "n").sql;
    return this.opts.db
      .query<NoteRow, []>(`SELECT n.path, n.content_hash FROM notes n WHERE 1 = 1 ${real}`)
      .all();
  }

  private async readWanted(note: NoteRow): Promise<void> {
    const raw = await this.opts.readRaw(note.path);
    if (raw === null) return;
    try {
      const chunks = chunkNote(parseStructural(note.path, raw), this.opts.chunkOpts);
      this.wanted.set(note.path, {
        hash: note.content_hash,
        chunks: new Map(chunks.map((c) => [c.chunk_id, c.content_hash])),
      });
    } catch {
      // frontmatter that cannot be read right now; counted as not embedded
    }
  }

  private isEmbedded(note: NoteRow, queued: boolean): boolean {
    // Chunks of a queued note can still change, so it is always looked up.
    if (!queued && this.complete.get(note.path) === note.content_hash) return true;
    const wanted = this.wanted.get(note.path);
    if (wanted?.hash !== note.content_hash) return false;
    const stored = new Map(
      this.opts.db
        .query<{ chunk_id: string; content_hash: string }, [string, string]>(
          `SELECT chunk_id, content_hash FROM note_chunk_embeddings
            WHERE note_path = ? AND model = ?`,
        )
        .all(note.path, this.opts.model)
        .map((r) => [r.chunk_id, r.content_hash]),
    );
    // A note without text has no chunks to store, and so is complete.
    for (const [id, hash] of wanted.chunks) if (stored.get(id) !== hash) return false;
    if (!queued) {
      this.complete.set(note.path, note.content_hash);
      this.wanted.delete(note.path);
    }
    return true;
  }
}
