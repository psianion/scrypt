// src/server/embeddings/prune.ts
//
// Chunks and sections are keyed by note path. A note deleted or moved while
// scrypt was not running leaves its rows behind, and semantic search would go
// on returning it. Run once the notes table reflects the vault.
import type { Database } from "bun:sqlite";

export function pruneOrphanChunks(db: Database): { chunks: number; sections: number } {
  // An empty notes table means the index has not been built (or failed to
  // build), not that every note is gone. Embeddings are slow to recompute.
  const notes = db.query<{ n: number }, []>("SELECT count(*) AS n FROM notes").get()!.n;
  if (notes === 0) return { chunks: 0, sections: 0 };
  const chunks = db.run(
    "DELETE FROM note_chunk_embeddings WHERE note_path NOT IN (SELECT path FROM notes)",
  ).changes;
  const sections = db.run(
    "DELETE FROM note_sections WHERE note_path NOT IN (SELECT path FROM notes)",
  ).changes;
  return { chunks, sections };
}
