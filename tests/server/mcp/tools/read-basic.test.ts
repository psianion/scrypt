// tests/server/mcp/tools/read-basic.test.ts
import { test, expect, beforeEach, afterEach, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initSchema } from "../../../../src/server/db";
import { SectionsRepo } from "../../../../src/server/indexer/sections-repo";
import { MetadataRepo } from "../../../../src/server/indexer/metadata-repo";
import { TasksRepo } from "../../../../src/server/indexer/tasks-repo";
import { ChunkEmbeddingsRepo } from "../../../../src/server/embeddings/chunks-repo";
import { ProgressBus } from "../../../../src/server/embeddings/progress";
import { Idempotency } from "../../../../src/server/mcp/idempotency";
import { getNoteTool } from "../../../../src/server/mcp/tools/get-note";
import { searchNotesTool } from "../../../../src/server/mcp/tools/search-notes";
import type { ToolContext } from "../../../../src/server/mcp/types";
import type { EngineLike } from "../../../../src/server/embeddings/service";
import { MCP_ERROR } from "../../../../src/server/mcp/errors";

function makeStubEngine(): EngineLike {
  return {
    model: "stub",
    batchSize: 1,
    async embedBatch() {
      return [];
    },
  };
}

describe("get_note + search_notes", () => {
  let ctx: ToolContext;
  let vaultDir: string;
  let db: Database;

  beforeEach(() => {
    vaultDir = mkdtempSync(join(tmpdir(), "scrypt-getnote-"));
    db = new Database(":memory:");
    initSchema(db);
    ctx = {
      db,
      sections: new SectionsRepo(db),
      metadata: new MetadataRepo(db),
      tasks: new TasksRepo(db),
      embeddings: new ChunkEmbeddingsRepo(db),
      embedService: {} as unknown as ToolContext["embedService"],
      engine: makeStubEngine(),
      bus: new ProgressBus(),
      idempotency: new Idempotency(db),
      userId: null,
      vaultDir,
      scheduleGraphRebuild: () => {},
    };

    const content = `---
title: Hello
---

## Alpha

alpha body
`;
    mkdirSync(join(vaultDir, "notes"), { recursive: true });
    writeFileSync(join(vaultDir, "notes/hi.md"), content, "utf8");
    db.query(
      `INSERT INTO notes (path, title, content_hash) VALUES ('notes/hi.md', 'Hello', 'h')`,
    ).run();
    const noteId = db
      .query<{ id: number }, []>(`SELECT id FROM notes WHERE path = 'notes/hi.md'`)
      .get()!.id;
    db.query(
      `INSERT INTO notes_fts (rowid, title, content, path) VALUES (?, 'Hello', 'alpha body body', 'notes/hi.md')`,
    ).run(noteId);
    db.query(
      `INSERT INTO graph_nodes (id, kind, label, note_path) VALUES ('notes/hi.md', 'note', 'Hello', 'notes/hi.md')`,
    ).run();
    ctx.sections.replaceNoteSections("notes/hi.md", [
      {
        id: "notes_hi_md:alpha",
        headingSlug: "alpha",
        headingText: "Alpha",
        level: 2,
        startLine: 4,
        endLine: 6,
      },
    ]);
    ctx.metadata.upsert("notes/hi.md", { description: "greeting" });
    db.query(
      `INSERT INTO graph_edges (source, target, tier) VALUES ('notes/hi.md', 'other.md', 'connected')`,
    ).run();
  });

  afterEach(() => {
    rmSync(vaultDir, { recursive: true, force: true });
  });

  test("get_note returns content, frontmatter, sections, metadata", async () => {
    const r = await getNoteTool.handler(ctx, { path: "notes/hi.md" }, "c");
    expect(r.path).toBe("notes/hi.md");
    expect((r.frontmatter as { title: string }).title).toBe("Hello");
    expect(r.body).toContain("alpha body");
    expect(r.sections.length).toBe(1);
    expect(r.metadata?.description).toBe("greeting");
    expect(r.outgoing_edges.length).toBe(1);
    expect(r.outgoing_edges[0].target).toBe("other.md");
  });

  test("search_notes leaves out generated indexes and the schema file", async () => {
    let rowid = 100;
    for (const path of ["projects/x/_index.md", "SCHEMA.md"]) {
      db.query(`INSERT INTO notes (id, path, title, content_hash) VALUES (?, ?, 'gen', 'h')`).run(rowid, path);
      db.query(`INSERT INTO notes_fts (rowid, title, content, path) VALUES (?, 'gen', 'alpha alpha', ?)`).run(rowid, path);
      rowid++;
    }
    const r = await searchNotesTool.handler(ctx, { query: "alpha" }, "c");
    expect(r.results.map((row) => row.path)).toEqual(["notes/hi.md"]);
  });

  describe("get_note: part of a note", () => {
    // Body lines: 0 "## One", 1 "first", 2 "## Two", 3 "second", 4 "third", 5 "".
    beforeEach(() => {
      writeFileSync(
        join(vaultDir, "notes/long.md"),
        "---\ntitle: Long\n---\n## One\nfirst\n## Two\nsecond\nthird\n",
        "utf8",
      );
      ctx.sections.replaceNoteSections("notes/long.md", [
        { id: "notes_long_md:one", headingSlug: "one", headingText: "One", level: 2, startLine: 0, endLine: 1 },
        { id: "notes_long_md:two", headingSlug: "two", headingText: "Two", level: 2, startLine: 2, endLine: 4 },
      ]);
    });
    const read = (input: Record<string, unknown>) =>
      getNoteTool.handler(ctx, { path: "notes/long.md", ...input }, "c");

    test("returns the whole body by default and says so", async () => {
      const r = await read({});
      expect(r.body).toBe("## One\nfirst\n## Two\nsecond\nthird\n");
      expect(r.lines).toEqual([0, 5]);
      expect(r.total_lines).toBe(6);
      expect(r.truncated).toBe(false);
      expect(r.next_start_line).toBeUndefined();
    });

    test("returns one section by heading, slug or id", async () => {
      for (const section of ["Two", "two", "notes_long_md:two"]) {
        const r = await read({ section });
        expect(r.body).toBe("## Two\nsecond\nthird");
        expect(r.lines).toEqual([2, 4]);
        expect(r.truncated).toBe(false);
      }
      // The outline still covers the whole note.
      expect((await read({ section: "Two" })).sections.length).toBe(2);
    });

    test("names the sections when asked for one that is not there", async () => {
      await expect(read({ section: "Three" })).rejects.toThrow(/no section "Three".*One, Two/);
    });

    test("returns a line range", async () => {
      const r = await read({ start_line: 1, end_line: 2 });
      expect(r.body).toBe("first\n## Two");
      expect(r.lines).toEqual([1, 2]);
    });

    test("cuts at max_chars on a line break and says where to read on", async () => {
      const r = await read({ max_chars: 12 });
      expect(r.body).toBe("## One\nfirst");
      expect(r.lines).toEqual([0, 1]);
      expect(r.truncated).toBe(true);
      expect(r.next_start_line).toBe(2);

      const rest = await read({ start_line: r.next_start_line });
      expect(rest.body).toBe("## Two\nsecond\nthird\n");
      expect(rest.truncated).toBe(false);
    });

    test("cuts a single line longer than max_chars", async () => {
      const r = await read({ max_chars: 3 });
      expect(r.body).toBe("## ");
      expect(r.truncated).toBe(true);
    });
  });

  test("get_note 404 for missing note", async () => {
    let caught: unknown = null;
    try {
      await getNoteTool.handler(ctx, { path: "missing.md" }, "c");
    } catch (e) {
      caught = e;
    }
    expect(caught).toMatchObject({ code: MCP_ERROR.NOT_FOUND });
  });

  test("get_note rejects ../ path traversal outside the vault", async () => {
    const secretDir = mkdtempSync(join(tmpdir(), "scrypt-secret-"));
    writeFileSync(join(secretDir, "leak.md"), "TOP SECRET", "utf8");
    try {
      const escaped = join("..", "..", "..", secretDir, "leak.md");
      let caught: unknown = null;
      try {
        await getNoteTool.handler(ctx, { path: escaped }, "c");
      } catch (e) {
        caught = e;
      }
      expect(caught).toMatchObject({ code: MCP_ERROR.INVALID_PARAMS });
    } finally {
      rmSync(secretDir, { recursive: true, force: true });
    }
  });

  test("search_notes returns FTS5 hits", async () => {
    const r = await searchNotesTool.handler(
      ctx,
      { query: "alpha" },
      "c",
    );
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.results[0].path).toBe("notes/hi.md");
    expect(r.results[0].snippet).toContain("alpha");
  });
});
