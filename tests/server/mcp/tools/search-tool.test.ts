// tests/server/mcp/tools/search-tool.test.ts
//
// The `search` tool: hybrid ranking with filters, one passage per note with
// its line range, several phrasings fused into one ranking.
import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { initSchema } from "../../../../src/server/db";
import { ChunkEmbeddingsRepo } from "../../../../src/server/embeddings/chunks-repo";
import { searchTool } from "../../../../src/server/mcp/tools/search";
import { TOOL_ANNOTATIONS } from "../../../../src/server/mcp/annotations";
import type { ToolContext } from "../../../../src/server/mcp/types";
import type { EngineLike } from "../../../../src/server/embeddings/service";

const NEAR = new Float32Array([1, 0, 0]); // what the query "near" embeds to
const ELSEWHERE = new Float32Array([0, 1, 0]);

const engine: EngineLike = {
  model: "stub",
  batchSize: 1,
  async embedBatch(texts: string[]) {
    // Every query but "near" lands far from all stored chunks.
    return texts.map((t) => (t === "near" ? NEAR : new Float32Array([0, 0, 1])));
  },
};

describe("search tool", () => {
  let db: Database;
  let repo: ChunkEmbeddingsRepo;
  let ctx: ToolContext;
  let prevDisable: string | undefined;

  beforeEach(() => {
    prevDisable = process.env.SCRYPT_EMBED_DISABLE;
    delete process.env.SCRYPT_EMBED_DISABLE;
    db = new Database(":memory:");
    initSchema(db);
    repo = new ChunkEmbeddingsRepo(db);
    ctx = { db, embeddings: repo, engine } as unknown as ToolContext;
  });
  afterEach(() => {
    db.close();
    if (prevDisable === undefined) delete process.env.SCRYPT_EMBED_DISABLE;
    else process.env.SCRYPT_EMBED_DISABLE = prevDisable;
  });

  function note(path: string, title: string, body: string, project: string | null = null) {
    db.query(
      `INSERT INTO notes (path, title, content_hash, project) VALUES (?, ?, 'h', ?)`,
    ).run(path, title, project);
    const id = (db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
    db.query(
      `INSERT INTO notes_fts (rowid, title, content, path, summary, entities, themes, edge_reasons)
       VALUES (?, ?, ?, ?, '', '', '', '')`,
    ).run(id, title, body, path);
  }

  function chunk(path: string, id: string, text: string, lines: [number, number], vector: Float32Array) {
    repo.upsert({
      note_path: path,
      chunk_id: id,
      chunk_text: text,
      start_line: lines[0],
      end_line: lines[1],
      model: "stub",
      dims: vector.length,
      vector,
      content_hash: id,
    });
  }

  const run = (input: Parameters<typeof searchTool.handler>[1]) =>
    searchTool.handler(ctx, input, "c");

  test("says so when nothing matches closely, and only then", async () => {
    note("garden/tomatoes.md", "Tomatoes", "water at the root");
    chunk("garden/tomatoes.md", "c0", "Water at the root.", [3, 9], NEAR);
    const weak = await run({ query: "hot water boiler repair" });
    expect(weak.results).toHaveLength(1);
    expect(weak.note).toStartWith("Nothing matches closely.");
    expect((await run({ query: "zebra" })).note).toBe("Nothing matches.");
    expect((await run({ query: "near" })).note).toBeUndefined();
    expect((await run({ query: "water root" })).note).toBeUndefined();
  });

  test("a semantic hit carries its passage, line range and a citable id", async () => {
    note("garden/tomatoes.md", "Tomatoes", "body");
    chunk("garden/tomatoes.md", "c0", "Water tomatoes at the root.", [3, 9], NEAR);

    const { results } = await run({ query: "near" });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: "garden/tomatoes.md#L3-9",
      path: "garden/tomatoes.md",
      title: "Tomatoes",
      passage: "Water tomatoes at the root.",
      passage_truncated: false,
      lines: [3, 9],
      matched_by: ["semantic"],
    });
  });

  test("among a note's chunks, the one holding the query's words is shown", async () => {
    note("space.md", "Space", "body");
    // The summary is slightly closer to the query; the other chunk has its word.
    chunk("space.md", "c0", "A short summary.", [0, 1], new Float32Array([1, 0, 0]));
    chunk("space.md", "c1", "Stars that sit near each other share a galaxy.", [2, 6], new Float32Array([0.95, 0.31, 0]));

    const { results } = await run({ query: "near" });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: "space.md#L2-6",
      passage: "Stars that sit near each other share a galaxy.",
    });
  });

  test("a keyword hit gets the chunk that holds the query words", async () => {
    note("city/roads.md", "Roads", "intro text and zebra crossing rules");
    chunk("city/roads.md", "c0", "Intro text.", [0, 2], ELSEWHERE);
    chunk("city/roads.md", "c1", "Zebra crossing rules.", [3, 5], ELSEWHERE);

    const { results } = await run({ query: "zebra" });
    expect(results[0]).toMatchObject({
      id: "city/roads.md#L3-5",
      passage: "Zebra crossing rules.",
      lines: [3, 5],
      matched_by: ["keyword"],
    });
  });

  test("a keyword hit with no stored chunks falls back to the note text", async () => {
    note("city/roads.md", "Roads", "zebra crossing rules");
    const { results } = await run({ query: "zebra" });
    expect(results[0]).toMatchObject({
      id: "city/roads.md",
      passage: "zebra crossing rules",
      lines: null,
    });
  });

  test("works on keywords alone when embedding is switched off", async () => {
    process.env.SCRYPT_EMBED_DISABLE = "1";
    note("garden/tomatoes.md", "Tomatoes", "body");
    chunk("garden/tomatoes.md", "c0", "Water tomatoes at the root.", [3, 9], NEAR);
    note("city/roads.md", "Roads", "near the zebra crossing");

    const { results } = await run({ query: "near" });
    expect(results.map((r) => r.path)).toEqual(["city/roads.md"]);
  });

  test("filters narrow the search and come back on each hit", async () => {
    note("projects/a/plan/x.md", "X", "zebra", "a");
    note("projects/b/plan/y.md", "Y", "zebra", "b");
    const { results } = await run({ query: "zebra", project: "b" });
    expect(results.map((r) => r.path)).toEqual(["projects/b/plan/y.md"]);
    expect(results[0]!.project).toBe("b");
  });

  test("leaves out generated project indexes and the schema file", async () => {
    note("projects/a/plan/real.md", "Real", "zebra", "a");
    note("projects/a/_index.md", "a index", "zebra zebra", "a");
    note("SCHEMA.md", "Schema", "zebra zebra zebra");
    chunk("projects/a/_index.md", "i0", "Index of project a.", [0, 1], NEAR);
    chunk("SCHEMA.md", "s0", "How this vault is laid out.", [0, 1], NEAR);

    expect((await run({ query: "zebra" })).results.map((r) => r.path)).toEqual([
      "projects/a/plan/real.md",
    ]);
    // Semantic side: only those two files are near this query.
    expect((await run({ query: "near" })).results).toEqual([]);
  });

  test("queries fuses several phrasings into one ranking", async () => {
    note("a.md", "A", "alpha only");
    note("b.md", "B", "beta only");
    note("both.md", "Both", "alpha and beta");
    const out = await run({ queries: ["alpha", "beta"] });
    expect(out.queries).toEqual(["alpha", "beta"]);
    // Found by both phrasings, so it leads.
    expect(out.results[0]!.path).toBe("both.md");
    expect(out.results.map((r) => r.path).sort()).toEqual(["a.md", "b.md", "both.md"]);
  });

  test("a long passage is clipped around the first query word", async () => {
    const text = "filler ".repeat(1200) + "zebra crossing " + "filler ".repeat(1200);
    note("long.md", "Long", text);
    chunk("long.md", "c0", text, [0, 400], ELSEWHERE);
    const { results } = await run({ query: "zebra" });
    expect(results[0]!.passage_truncated).toBe(true);
    expect(results[0]!.passage.length).toBeLessThanOrEqual(3002);
    expect(results[0]!.passage).toContain("zebra crossing");
    expect(results[0]!.lines).toEqual([0, 400]);
  });

  test("limit defaults to 8 and is capped at 25", async () => {
    for (let i = 0; i < 30; i++) note(`n${i}.md`, `N${i}`, "zebra");
    expect((await run({ query: "zebra" })).results).toHaveLength(8);
    expect((await run({ query: "zebra", limit: 100 })).results).toHaveLength(25);
  });

  test("needs a query", async () => {
    await expect(run({})).rejects.toThrow(/query or queries is required/);
    await expect(run({ query: "  ", queries: [] })).rejects.toThrow();
  });

  test("is announced as read-only", () => {
    expect(TOOL_ANNOTATIONS.search?.readOnlyHint).toBe(true);
  });
});
