// tests/server/embeddings/service.test.ts
import { test, expect, beforeEach, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { applyWave8Migration } from "../../../src/server/migrations/wave8";
import {
  EmbeddingService,
  type EngineLike,
} from "../../../src/server/embeddings/service";
import { ChunkEmbeddingsRepo } from "../../../src/server/embeddings/chunks-repo";
import {
  ProgressBus,
  type EmbeddingEvent,
} from "../../../src/server/embeddings/progress";
import { parseStructural } from "../../../src/server/indexer/structural-parse";

class FakeEngine implements EngineLike {
  model = "fake-model";
  batchSize = 2;
  embedCalls: string[][] = [];
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    this.embedCalls.push(texts);
    return texts.map((_, i) => {
      const v = new Float32Array(4);
      v[0] = 1 + i * 0.01;
      let n = 0;
      for (const x of v) n += x * x;
      const norm = Math.sqrt(n);
      for (let j = 0; j < 4; j++) v[j] /= norm;
      return v;
    });
  }
}

const SAMPLE = `---
title: Test
---

## Alpha

alpha body

## Beta

beta body
`;

describe("EmbeddingService", () => {
  let db: Database;
  let repo: ChunkEmbeddingsRepo;
  let bus: ProgressBus;
  let service: EmbeddingService;
  let engine: FakeEngine;

  beforeEach(() => {
    db = new Database(":memory:");
    applyWave8Migration(db);
    repo = new ChunkEmbeddingsRepo(db);
    bus = new ProgressBus();
    engine = new FakeEngine();
    service = new EmbeddingService({
      engine,
      repo,
      bus,
      chunkOpts: { maxTokens: 450, overlapTokens: 50 },
    });
  });

  test("reuses the stored vector when only the chunk id changes", async () => {
    await service.embedNote(parseStructural("a.md", SAMPLE), "c1");
    const ids = repo.listByNote("a.md", engine.model).map((r) => r.chunk_id).sort();
    // As after an edit that shifts heading positions: same text, other ids.
    db.run("UPDATE note_chunk_embeddings SET chunk_id = chunk_id || '-old'");
    engine.embedCalls = [];

    await service.embedNote(parseStructural("a.md", SAMPLE), "c2");
    expect(engine.embedCalls).toEqual([]);
    expect(repo.listByNote("a.md", engine.model).map((r) => r.chunk_id).sort()).toEqual(ids);
  });

  test("drops the chunk of a removed section when the rest is unchanged", async () => {
    await service.embedNote(parseStructural("a.md", SAMPLE), "c1");
    engine.embedCalls = [];
    const withoutBeta = SAMPLE.replace("## Beta\n\nbeta body\n", "");
    await service.embedNote(parseStructural("a.md", withoutBeta), "c2");
    expect(engine.embedCalls).toEqual([]);
    expect(repo.listByNote("a.md", engine.model).map((r) => r.chunk_text)).toEqual(["alpha body"]);
  });

  test("an older version that is slower does not replace a newer one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const embed = engine.embedBatch.bind(engine);
    engine.embedBatch = async (texts) => {
      if (texts.some((t) => t.includes("alpha body"))) await gate;
      return embed(texts);
    };
    const old = service.embedNote(parseStructural("a.md", SAMPLE), "c1");
    const now = service.embedNote(parseStructural("a.md", "---\ntitle: Test\n---\n\n## Gamma\n\ngamma body\n"), "c2");
    await Promise.race([now, Bun.sleep(50)]);
    release();
    await Promise.all([old, now]);
    expect(repo.listByNote("a.md", engine.model).map((r) => r.chunk_text)).toEqual(["gamma body"]);
  });

  test("a new title is embedded even while the same body is in progress", async () => {
    await Promise.all([
      service.embedNote(parseStructural("a.md", SAMPLE), "c1"),
      service.embedNote(parseStructural("a.md", SAMPLE.replace("title: Test", "title: Renamed")), "c2"),
    ]);
    expect(engine.embedCalls.flat().filter((t) => t.startsWith("Renamed"))).toHaveLength(2);
  });

  test("does not embed generated files and clears what was stored for them", async () => {
    for (const path of ["projects/p/_index.md", "SCHEMA.md"]) {
      repo.upsert({
        note_path: path, chunk_id: "old", chunk_text: "x", start_line: 0, end_line: 0,
        model: engine.model, dims: 4, vector: new Float32Array(4), content_hash: "h",
      });
      const res = await service.embedNote(parseStructural(path, SAMPLE), "c");
      expect(res.chunks_total).toBe(0);
      expect(repo.listByNote(path, engine.model)).toEqual([]);
    }
    expect(engine.embedCalls).toEqual([]);
  });

  test("embedNote produces one chunk per section and stores all", async () => {
    const parsed = parseStructural("a.md", SAMPLE);
    const res = await service.embedNote(parsed, "corr-1");
    expect(res.chunks_total).toBe(2);
    expect(res.chunks_embedded).toBe(2);
    expect(repo.listByNote("a.md", engine.model).length).toBe(2);
  });

  test("cache-hit path skips re-embedding unchanged chunks", async () => {
    const parsed = parseStructural("a.md", SAMPLE);
    await service.embedNote(parsed, "corr-1");
    engine.embedCalls.length = 0;
    const res = await service.embedNote(parsed, "corr-2");
    expect(res.chunks_embedded).toBe(2);
    expect(engine.embedCalls.length).toBe(0);
  });

  test("emits parsing, chunking, embedding, stored, done in order", async () => {
    const events: EmbeddingEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const parsed = parseStructural("a.md", SAMPLE);
    await service.embedNote(parsed, "corr-1");
    const phases = events.map((e) => e.phase);
    expect(phases[0]).toBe("parsing");
    expect(phases[1]).toBe("chunking");
    expect(phases).toContain("embedding");
    expect(phases).toContain("stored");
    expect(phases[phases.length - 1]).toBe("done");
  });

  test("deleted sections remove stale chunk rows", async () => {
    const parsed1 = parseStructural("a.md", SAMPLE);
    await service.embedNote(parsed1, "c1");
    const trimmed = `---
title: Test
---

## Alpha

alpha body only
`;
    const parsed2 = parseStructural("a.md", trimmed);
    await service.embedNote(parsed2, "c2");
    const remaining = repo
      .listByNote("a.md", engine.model)
      .map((r) => r.chunk_id);
    expect(remaining).toEqual(["a_md:alpha"]);
  });
});
