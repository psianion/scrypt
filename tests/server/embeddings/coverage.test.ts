// tests/server/embeddings/coverage.test.ts
import { test, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { initSchema } from "../../../src/server/db";
import { ChunkEmbeddingsRepo } from "../../../src/server/embeddings/chunks-repo";
import { EmbedCoverage } from "../../../src/server/embeddings/coverage";
import { ProgressBus } from "../../../src/server/embeddings/progress";
import { EmbeddingService } from "../../../src/server/embeddings/service";
import { parseStructural } from "../../../src/server/indexer/structural-parse";

const chunkOpts = { maxTokens: 450, overlapTokens: 50 };
const TWO = "---\ntitle: T\n---\n## One\n\nfirst\n\n## Two\n\nsecond\n";

let db: Database;
let files: Map<string, string>;
let queued: string[];
let reads: number;
let coverage: EmbedCoverage;

beforeEach(() => {
  db = new Database(":memory:");
  initSchema(db);
  files = new Map();
  queued = [];
  reads = 0;
  coverage = new EmbedCoverage({
    db,
    model: "m",
    chunkOpts,
    readRaw: async (path) => {
      reads++;
      return files.get(path) ?? null;
    },
    queued: () => queued,
  });
});
afterEach(() => db.close());

function write(path: string, text: string): void {
  files.set(path, text);
  db.query(
    `INSERT INTO notes (path, title, content_hash) VALUES (?1, ?1, ?2)
     ON CONFLICT(path) DO UPDATE SET content_hash = excluded.content_hash`,
  ).run(path, String(Bun.hash(text)));
}

async function embed(path: string, model = "m"): Promise<void> {
  const service = new EmbeddingService({
    engine: { model, batchSize: 8, embedBatch: async (t) => t.map(() => new Float32Array([1])) },
    repo: new ChunkEmbeddingsRepo(db),
    bus: new ProgressBus(),
    chunkOpts,
  });
  await service.embedNote(parseStructural(path, files.get(path)!), "c");
}

test("counts a note only when all its chunks are stored for the model", async () => {
  for (const path of ["whole.md", "half.md", "other-model.md", "none.md"]) write(path, TWO);
  await embed("whole.md");
  await embed("half.md");
  db.run("DELETE FROM note_chunk_embeddings WHERE note_path = 'half.md' AND chunk_text = 'second'");
  await embed("other-model.md", "another");
  expect(await coverage.count()).toEqual({ notes: 4, embedded: 1, waiting: 0 });
});

test("an edited note stops counting until its new text is embedded", async () => {
  write("a.md", TWO);
  await embed("a.md");
  expect((await coverage.count()).embedded).toBe(1);
  write("a.md", TWO.replace("second", "changed"));
  queued = ["a.md"];
  expect(await coverage.count()).toEqual({ notes: 1, embedded: 0, waiting: 1 });
  await embed("a.md");
  queued = [];
  expect(await coverage.count()).toEqual({ notes: 1, embedded: 1, waiting: 0 });
});

test("queued notes that are already embedded, or not notes, do not wait", async () => {
  write("done.md", TWO);
  write("todo.md", TWO);
  write("SCHEMA.md", TWO);
  await embed("done.md");
  queued = ["done.md", "todo.md", "todo.md", "SCHEMA.md", "deleted.md"];
  expect(await coverage.count()).toEqual({ notes: 2, embedded: 1, waiting: 1 });
});

test("a note without text does not count as missing", async () => {
  write("empty.md", "---\ntitle: Empty\n---\n");
  write("heading.md", "# Only a heading\n");
  expect(await coverage.count()).toEqual({ notes: 2, embedded: 2, waiting: 0 });
});

test("a repeated count does not read the files again", async () => {
  write("a.md", TWO);
  write("b.md", TWO);
  await embed("a.md");
  await coverage.count();
  expect(reads).toBe(2);
  await coverage.count();
  expect(reads).toBe(2);
});
