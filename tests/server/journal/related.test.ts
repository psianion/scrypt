// tests/server/journal/related.test.ts
import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { initSchema } from "../../../src/server/db";
import { buildRelated } from "../../../src/server/journal/related";

// fake engine + embeddings: one journal entry vector matches every chunk
const engine = { model: "test", embedBatch: async (xs: string[]) => xs.map(() => new Float32Array([1, 0])) } as any;
const chunk = (note_path: string) =>
  ({ note_path, chunk_id: note_path, score: 0, chunk_text: "pokemon cards", start_line: 0, end_line: 1, vector: new Float32Array([1, 0]) });
const doc = { date: "2026-06-09", frontmatter: {}, entries: [
  { id: "2026-06-09T15:00:00.000Z", displayTime: "3:00 PM", body: "thought about pokemon cards" },
] };

function database() {
  const db = new Database(":memory:");
  initSchema(db);
  return db;
}

test("buildRelated returns nearest non-journal notes, excludes journals", async () => {
  const embeddings = { scanAll: () => [chunk("notes/poke.md"), chunk("journal/2026-06-08.md")] } as any;
  const related = await buildRelated("2026-06-09", doc as any, database(), engine, embeddings);
  expect(related.some((r) => r.path === "notes/poke.md")).toBe(true);
  expect(related.some((r) => r.path.startsWith("journal/"))).toBe(false);
});

test("buildRelated names a note by its title, and by its file name when it has none", async () => {
  const db = database();
  const add = db.query(`INSERT INTO notes (path, title, content_hash) VALUES (?, ?, 'h')`);
  add.run("notes/poke.md", "Pokemon card prices");
  add.run("notes/untitled-thing.md", "");
  const embeddings = {
    scanAll: () => [chunk("notes/poke.md"), chunk("notes/untitled-thing.md"), chunk("notes/not-indexed.md")],
  } as any;
  const related = await buildRelated("2026-06-09", doc as any, db, engine, embeddings);
  const titles = Object.fromEntries(related.map((r) => [r.path, r.title]));
  expect(titles).toEqual({
    "notes/poke.md": "Pokemon card prices",
    "notes/untitled-thing.md": "untitled-thing",
    "notes/not-indexed.md": "not-indexed",
  });
});
