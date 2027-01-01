// tests/server/embeddings/prune.test.ts
import { test, expect, beforeEach } from "bun:test";
import { Database } from "bun:sqlite";
import { initSchema } from "../../../src/server/db";
import { pruneOrphanChunks } from "../../../src/server/embeddings/prune";

let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  initSchema(db);
});

function seed(path: string) {
  db.query(
    `INSERT INTO note_chunk_embeddings
       (note_path, chunk_id, chunk_text, start_line, end_line, model, dims, vector, content_hash, created_at)
     VALUES (?, 'c0', 'text', 0, 1, 'm', 1, x'0000803f', 'h', 0)`,
  ).run(path);
  db.query(
    `INSERT INTO note_sections (id, note_path, heading_slug, heading_text, level, start_line, end_line)
     VALUES (?, ?, 's', 'S', 2, 0, 1)`,
  ).run(`${path}:s`, path);
}
const chunkPaths = () =>
  db.query<{ note_path: string }, []>("SELECT note_path FROM note_chunk_embeddings").all().map((r) => r.note_path);

test("removes chunks and sections of notes that no longer exist", () => {
  db.run("INSERT INTO notes (path, title, content_hash) VALUES ('kept.md', 'Kept', 'h')");
  seed("kept.md");
  seed("deleted.md");
  expect(pruneOrphanChunks(db)).toEqual({ chunks: 1, sections: 1 });
  expect(chunkPaths()).toEqual(["kept.md"]);
});

test("touches nothing while the notes table is empty", () => {
  seed("a.md");
  expect(pruneOrphanChunks(db)).toEqual({ chunks: 0, sections: 0 });
  expect(chunkPaths()).toEqual(["a.md"]);
});
