// tests/server/indexer.test.ts
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createDatabase, initSchema } from "../../src/server/db";
import { FileManager } from "../../src/server/file-manager";
import { Indexer } from "../../src/server/indexer";
import { SectionsRepo } from "../../src/server/indexer/sections-repo";
import { extractReferenceTargets } from "../../src/server/indexer/reference-links";
import type { Database } from "bun:sqlite";

let vaultPath: string;
let db: Database;
let fm: FileManager;
let indexer: Indexer;

beforeEach(async () => {
  vaultPath = mkdtempSync(join(tmpdir(), "scrypt-idx-test-"));
  mkdirSync(join(vaultPath, ".scrypt", "trash"), { recursive: true });
  mkdirSync(join(vaultPath, "notes"), { recursive: true });

  db = createDatabase(join(vaultPath, ".scrypt", "test.db"));
  initSchema(db);
  fm = new FileManager(vaultPath, join(vaultPath, ".scrypt"));
  indexer = new Indexer(db, fm);
});

afterEach(() => {
  fm.stopWatching();
  db.close();
  // Best-effort: WAL mode leaves -wal/-shm files whose memory-map handles
  // Windows releases a beat after db.close(), so an immediate rm can trip
  // EBUSY. maxRetries covers the common case; the try/catch covers the rest.
  // The scratch dir lives under the system temp run-root (see tests/preload.ts),
  // which afterAll + the OS reap — so a stranded dir here never pollutes the repo.
  try {
    rmSync(vaultPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    /* released after the run; harmless */
  }
});

async function writeTestNote(path: string, content: string) {
  const fullPath = join(vaultPath, path);
  mkdirSync(join(fullPath, ".."), { recursive: true });
  await Bun.write(fullPath, content);
}

describe("links written before their target exists", () => {
  const edges = () =>
    (db.query("SELECT source, target FROM graph_edges ORDER BY target").all() as { source: string; target: string }[])
      .map((e) => `${e.source} -> ${e.target}`);

  test("are resolved when the target note arrives", async () => {
    await writeTestNote(
      "notes/a.md",
      "---\ntitle: Alpha\n---\nSee [[Beta Plan]] and [the drill](/note/notes/restore-drill.md).",
    );
    await indexer.reindexNote("notes/a.md");
    expect(edges()).toEqual([]);

    await writeTestNote("notes/beta.md", "---\ntitle: Beta Plan\n---\nBody.");
    await indexer.reindexNote("notes/beta.md");
    await writeTestNote("notes/restore-drill.md", "---\ntitle: Restore drill\n---\nBody.");
    await indexer.reindexNote("notes/restore-drill.md");

    expect(edges()).toEqual(["notes/a.md -> notes/beta.md", "notes/a.md -> notes/restore-drill.md"]);
  });

  test("are resolved when a note gets the title they name", async () => {
    await writeTestNote("notes/a.md", "---\ntitle: Alpha\n---\nSee [[Beta Plan]].");
    // Read while it is still being written, a new file looks empty.
    await writeTestNote("notes/b.md", "");
    await indexer.fullReindex();
    expect(edges()).toEqual([]);
    await writeTestNote("notes/b.md", "---\ntitle: Beta Plan\n---\nBody.");
    await indexer.reindexNote("notes/b.md");
    expect(edges()).toEqual(["notes/a.md -> notes/b.md"]);
  });

  test("a link in the app's own address form resolves at once when the note exists", async () => {
    await writeTestNote("notes/target.md", "---\ntitle: Target\n---\nBody.");
    await indexer.reindexNote("notes/target.md");
    await writeTestNote("notes/src.md", "---\ntitle: Src\n---\n[go](/note/notes/target.md)");
    await indexer.reindexNote("notes/src.md");
    expect(edges()).toEqual(["notes/src.md -> notes/target.md"]);
  });
});

describe("reindexNote and embedding", () => {
  function indexerWith(embedNote: () => Promise<any>, onEmbedFailed?: (path: string) => void) {
    return new Indexer(db, fm, {
      sections: new SectionsRepo(db),
      embedService: { embedNote } as any,
      onEmbedFailed,
    });
  }
  let prevDisable: string | undefined;
  beforeEach(() => {
    prevDisable = process.env.SCRYPT_EMBED_DISABLE;
    delete process.env.SCRYPT_EMBED_DISABLE;
  });
  afterEach(() => {
    if (prevDisable === undefined) delete process.env.SCRYPT_EMBED_DISABLE;
    else process.env.SCRYPT_EMBED_DISABLE = prevDisable;
  });

  test("embedInBackground returns before embedding finishes", async () => {
    let finish!: () => void;
    const slow = new Promise<void>((r) => { finish = r; });
    const idx = indexerWith(() => slow.then(() => ({})));
    await writeTestNote("notes/bg.md", "---\ntitle: Bg\n---\nBody.");
    await idx.reindexNote("notes/bg.md", { embedInBackground: true });
    expect(db.query("SELECT count(*) AS n FROM notes WHERE path = 'notes/bg.md'").get()).toEqual({ n: 1 });
    finish();
  });

  test("a save does not wait for the embedding of an earlier run", async () => {
    let finish!: () => void;
    const slow = new Promise<void>((r) => { finish = r; });
    const idx = indexerWith(() => slow.then(() => ({})));
    await writeTestNote("notes/bg.md", "---\ntitle: One\n---\nBody.");
    const watcher = idx.reindexNote("notes/bg.md"); // waits for its embedding
    await Bun.sleep(50);
    await writeTestNote("notes/bg.md", "---\ntitle: Two\n---\nBody.");
    const saved = idx.reindexNote("notes/bg.md", { embedInBackground: true }).then(() => "saved");
    expect(await Promise.race([saved, Bun.sleep(1000)])).toBe("saved");
    expect(db.query("SELECT title FROM notes WHERE path = 'notes/bg.md'").get()).toEqual({ title: "Two" });
    finish();
    await watcher;
  });

  test("an embedding that finishes after the note is gone leaves no chunks", async () => {
    let finish!: () => void;
    const slow = new Promise<void>((r) => { finish = r; });
    const idx = indexerWith(async () => {
      await slow;
      db.run(
        `INSERT INTO note_chunk_embeddings
           (note_path, chunk_id, chunk_text, start_line, end_line, model, dims, vector, content_hash, created_at)
         VALUES ('notes/bg.md', 'c0', 'text', 0, 1, 'm', 1, x'0000803f', 'h', 0)`,
      );
    });
    await writeTestNote("notes/bg.md", "---\ntitle: Bg\n---\nBody.");
    const run = idx.reindexNote("notes/bg.md");
    await Bun.sleep(50);
    unlinkSync(join(vaultPath, "notes/bg.md"));
    await idx.removeNote("notes/bg.md");
    finish();
    await run;
    expect(db.query("SELECT count(*) AS n FROM note_chunk_embeddings").get()).toEqual({ n: 0 });
  });

  test("reports a note whose embedding failed", async () => {
    const failed: string[] = [];
    const idx = indexerWith(() => Promise.reject(new Error("model unreachable")), (p) => failed.push(p));
    await writeTestNote("notes/down.md", "---\ntitle: Down\n---\nBody.");
    await idx.reindexNote("notes/down.md");
    expect(failed).toEqual(["notes/down.md"]);
    // The note itself is indexed all the same.
    expect(db.query("SELECT count(*) AS n FROM notes WHERE path = 'notes/down.md'").get()).toEqual({ n: 1 });
  });
});

describe("overlapping index runs", () => {
  /** Holds the first read of `path` after it has the file's text, until released. */
  function holdFirstRead(path: string): { reading: Promise<void>; release: () => void } {
    const read = fm.readNote.bind(fm);
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const reading = new Promise<void>((r) => { reached = r; });
    let held = false;
    fm.readNote = async (p) => {
      const note = await read(p);
      if (p === path && !held) {
        held = true;
        reached();
        await gate;
      }
      return note;
    };
    return { reading, release };
  }
  const soon = (run: Promise<unknown>) => Promise.race([run, Bun.sleep(100)]);
  const row = (path: string) =>
    db.query(
      "SELECT n.title, f.content FROM notes n JOIN notes_fts f ON f.rowid = n.id WHERE n.path = ?",
    ).get(path) as { title: string; content: string } | null;
  const edges = () =>
    (db.query("SELECT source, target FROM graph_edges ORDER BY source, target").all() as { source: string; target: string }[])
      .map((e) => `${e.source} -> ${e.target}`);

  test("the run that started first does not overwrite the newer text", async () => {
    await writeTestNote("notes/old.md", "---\ntitle: Old target\n---\nx");
    await writeTestNote("notes/new.md", "---\ntitle: New target\n---\nx");
    await indexer.fullReindex();
    await writeTestNote("notes/a.md", "---\ntitle: Before\n---\n[[Old target]]");
    const { reading, release } = holdFirstRead("notes/a.md");
    const watcher = indexer.reindexNote("notes/a.md");
    await reading;
    await writeTestNote("notes/a.md", "---\ntitle: After\n---\n[[New target]]");
    const save = indexer.reindexNote("notes/a.md");
    await soon(save);
    release();
    await Promise.all([watcher, save]);

    expect(row("notes/a.md")).toEqual({ title: "After", content: "[[New target]]" });
    expect(edges()).toEqual(["notes/a.md -> notes/new.md"]);
  });

  test("a note removed during a run stays removed", async () => {
    await writeTestNote("notes/a.md", "---\ntitle: A\n---\nx");
    const { reading, release } = holdFirstRead("notes/a.md");
    const run = indexer.reindexNote("notes/a.md");
    await reading;
    unlinkSync(join(vaultPath, "notes/a.md"));
    const removal = indexer.removeNote("notes/a.md");
    await soon(removal);
    release();
    await Promise.all([run, removal]);
    expect(row("notes/a.md")).toBeNull();
  });

  test("a late removal leaves a note alone whose file is back", async () => {
    await writeTestNote("notes/a.md", "---\ntitle: Back\n---\nx");
    await indexer.reindexNote("notes/a.md");
    await indexer.removeNote("notes/a.md");
    expect(row("notes/a.md")?.title).toBe("Back");
  });

  test("a held note does not hold up another one", async () => {
    await writeTestNote("notes/a.md", "---\ntitle: A\n---\nx");
    await writeTestNote("notes/b.md", "---\ntitle: B\n---\nx");
    const { reading, release } = holdFirstRead("notes/a.md");
    const held = indexer.reindexNote("notes/a.md");
    await reading;
    await indexer.reindexNote("notes/b.md");
    expect(row("notes/b.md")?.title).toBe("B");
    release();
    await held;
  });

  test("new notes that link to each other finish and keep both links", async () => {
    await writeTestNote("notes/a.md", "---\ntitle: Alpha\n---\n[[Beta]]");
    await writeTestNote("notes/b.md", "---\ntitle: Beta\n---\n[[Alpha]]");
    await Promise.all([indexer.reindexNote("notes/a.md"), indexer.reindexNote("notes/b.md")]);
    expect(edges()).toEqual(["notes/a.md -> notes/b.md", "notes/b.md -> notes/a.md"]);
  });

  test("a target that arrives late links only what the source says now", async () => {
    await writeTestNote("notes/a.md", "---\ntitle: Alpha\n---\n[[Beta]]");
    await indexer.reindexNote("notes/a.md");
    await writeTestNote("notes/b.md", "---\ntitle: Beta\n---\nx");
    const { reading, release } = holdFirstRead("notes/a.md");
    const arrival = indexer.reindexNote("notes/b.md");
    await soon(reading);
    await writeTestNote("notes/a.md", "---\ntitle: Alpha\n---\nno link, but Beta is named");
    const save = indexer.reindexNote("notes/a.md");
    await soon(save);
    release();
    await Promise.all([arrival, save]);
    expect(edges()).toEqual([]);
  });

  test("a run that fails does not block the next one", async () => {
    await writeTestNote("notes/a.md", "---\ntitle: [\n---\nx");
    const broken = indexer.reindexNote("notes/a.md");
    const next = indexer.reindexNote("notes/a.md").catch(() => {});
    await expect(broken).rejects.toThrow();
    await next;
    await writeTestNote("notes/a.md", "---\ntitle: Fine\n---\nx");
    await indexer.reindexNote("notes/a.md");
    expect(row("notes/a.md")?.title).toBe("Fine");
  });
});

describe("reindexNote", () => {
  test("stores project, doc_type and thread from the frontmatter", async () => {
    const path = "projects/garden/plan/beds.md";
    mkdirSync(join(vaultPath, "projects/garden/plan"), { recursive: true });
    await Bun.write(
      join(vaultPath, path),
      "---\ntitle: Beds\nproject: garden\ndoc_type: plan\nthread: spring\n---\nRaised beds.",
    );
    await indexer.reindexNote(path);
    const row = () =>
      db.query("SELECT project, doc_type, thread FROM notes WHERE path = ?").get(path) as Record<string, unknown>;
    expect(row()).toEqual({ project: "garden", doc_type: "plan", thread: "spring" });

    // An edit that drops a field from the frontmatter keeps the stored value.
    await Bun.write(
      join(vaultPath, path),
      "---\ntitle: Beds\nproject: garden\ndoc_type: plan\n---\nRaised beds, edited.",
    );
    await indexer.reindexNote(path);
    expect(row()).toEqual({ project: "garden", doc_type: "plan", thread: "spring" });
  });

  test("inserts note record with path, title, content_hash", async () => {
    await writeTestNote("notes/a.md", "---\ntitle: Alpha\n---\nContent.");
    await indexer.reindexNote("notes/a.md");

    const row = db.query("SELECT * FROM notes WHERE path = ?").get("notes/a.md") as any;
    expect(row).toBeDefined();
    expect(row.title).toBe("Alpha");
    expect(row.content_hash).toBeTruthy();
  });

  test("updates existing note when content_hash changes", async () => {
    await writeTestNote("notes/b.md", "---\ntitle: Beta\n---\nV1.");
    await indexer.reindexNote("notes/b.md");

    await writeTestNote("notes/b.md", "---\ntitle: Beta Updated\n---\nV2.");
    await indexer.reindexNote("notes/b.md");

    const row = db.query("SELECT * FROM notes WHERE path = ?").get("notes/b.md") as any;
    expect(row.title).toBe("Beta Updated");
  });

  test("removeNote drops the note's chunks and sections, even with no notes row", async () => {
    const seed = (path: string) => {
      db.query(
        `INSERT INTO note_chunk_embeddings
           (note_path, chunk_id, chunk_text, start_line, end_line, model, dims, vector, content_hash, created_at)
         VALUES (?, 'c0', 'text', 0, 1, 'm', 1, x'0000803f', 'h', 0)`,
      ).run(path);
      db.query(
        `INSERT INTO note_sections (id, note_path, heading_slug, heading_text, level, start_line, end_line)
         VALUES (?, ?, 's', 'S', 2, 0, 1)`,
      ).run(`${path}:s`, path);
    };
    const left = (path: string) => ({
      chunks: (db.query("SELECT count(*) AS n FROM note_chunk_embeddings WHERE note_path = ?").get(path) as any).n,
      sections: (db.query("SELECT count(*) AS n FROM note_sections WHERE note_path = ?").get(path) as any).n,
    });

    await writeTestNote("notes/gone.md", "---\ntitle: Gone\n---\nBody.");
    await indexer.reindexNote("notes/gone.md");
    seed("notes/gone.md");
    seed("notes/kept.md");
    unlinkSync(join(vaultPath, "notes/gone.md"));
    await indexer.removeNote("notes/gone.md");
    expect(left("notes/gone.md")).toEqual({ chunks: 0, sections: 0 });
    expect(left("notes/kept.md")).toEqual({ chunks: 1, sections: 1 });

    // A move renames the notes row first; the old path must still be cleaned.
    seed("notes/moved-away.md");
    await indexer.removeNote("notes/moved-away.md");
    expect(left("notes/moved-away.md")).toEqual({ chunks: 0, sections: 0 });
  });

  test("skips update when content_hash matches", async () => {
    await writeTestNote("notes/c.md", "---\ntitle: Gamma\n---\nSame.");
    await indexer.reindexNote("notes/c.md");
    const hash1 = (db.query("SELECT content_hash FROM notes WHERE path = ?").get("notes/c.md") as any).content_hash;

    await indexer.reindexNote("notes/c.md");
    const hash2 = (db.query("SELECT content_hash FROM notes WHERE path = ?").get("notes/c.md") as any).content_hash;

    expect(hash1).toBe(hash2);
  });

  test("extracts inline #tags and frontmatter tags", async () => {
    await writeTestNote("notes/tagged.md", "---\ntitle: Tagged\ntags: [project]\n---\nInline #active tag.");
    await indexer.reindexNote("notes/tagged.md");

    const tags = db.query("SELECT tag FROM tags WHERE note_id = (SELECT id FROM notes WHERE path = ?)").all("notes/tagged.md") as { tag: string }[];
    const tagNames = tags.map((t) => t.tag);
    expect(tagNames).toContain("project");
    expect(tagNames).toContain("active");
  });

  // Wave 9: legacy checkbox-task extraction is dead. Task creation now goes
  // through MCP create_task; covered in tests/server/mcp/tools/tasks-crud.test.ts.
});

describe("removeNote", () => {
  test("cleans up all related records", async () => {
    await writeTestNote("notes/rm.md", "---\ntitle: Remove\ntags: [test]\n---\n- [ ] Task\nLink [[other]].");
    await indexer.reindexNote("notes/rm.md");

    const noteId = (db.query("SELECT id FROM notes WHERE path = ?").get("notes/rm.md") as any).id;
    unlinkSync(join(vaultPath, "notes/rm.md"));
    await indexer.removeNote("notes/rm.md");

    expect(db.query("SELECT * FROM notes WHERE id = ?").get(noteId)).toBeNull();
    expect(db.query("SELECT * FROM tags WHERE note_id = ?").all(noteId)).toHaveLength(0);
    // Wave 9: tasks no longer foreign-key to notes via note_id; cleanup is
    // not coupled to note removal. New tasks schema is decoupled from notes.
  });
});

describe("fullReindex", () => {
  test("processes all .md files and builds complete index", async () => {
    await writeTestNote("notes/f1.md", "---\ntitle: F1\n---\nFirst.");
    await writeTestNote("notes/f2.md", "---\ntitle: F2\n---\nSecond.");
    await indexer.fullReindex();

    const count = (db.query("SELECT count(*) as c FROM notes").get() as any).c;
    expect(count).toBe(2);
  });

  test("removes stale records for deleted files", async () => {
    await writeTestNote("notes/stale.md", "---\ntitle: Stale\n---\nOld.");
    await indexer.fullReindex();

    rmSync(join(vaultPath, "notes/stale.md"));
    await indexer.fullReindex();

    const count = (db.query("SELECT count(*) as c FROM notes").get() as any).c;
    expect(count).toBe(0);
  });
});

describe("search", () => {
  test("FTS5 search returns ranked results matching query", async () => {
    await writeTestNote("notes/s1.md", "---\ntitle: SQLite Guide\n---\nLearn about SQLite databases.");
    await writeTestNote("notes/s2.md", "---\ntitle: React Guide\n---\nLearn about React components.");
    await indexer.fullReindex();

    const results = indexer.search("SQLite");
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].title).toBe("SQLite Guide");
  });

  test("FTS5 search supports prefix matching", async () => {
    await writeTestNote("notes/pre.md", "---\ntitle: Architecture\n---\nArchitectural decisions.");
    await indexer.fullReindex();

    const results = indexer.search("arch*");
    expect(results.length).toBeGreaterThanOrEqual(1);
  });
});

describe("getGraph", () => {
  test("returns all nodes (edges now come from add_edge / similarity, not body parse)", async () => {
    await writeTestNote("notes/n1.md", "---\ntitle: N1\n---\nbody one.");
    await writeTestNote("notes/n2.md", "---\ntitle: N2\n---\nbody two.");
    await indexer.fullReindex();

    const graph = indexer.getGraph();
    expect(graph.nodes.length).toBe(2);
  });
});

describe("getTags", () => {
  test("returns all tags with note counts", async () => {
    await writeTestNote("notes/t1.md", "---\ntitle: T1\ntags: [alpha]\n---\nContent.");
    await writeTestNote("notes/t2.md", "---\ntitle: T2\ntags: [alpha, beta]\n---\nContent.");
    await indexer.fullReindex();

    const tags = indexer.getTags();
    const alpha = tags.find((t) => t.tag === "alpha");
    expect(alpha).toBeDefined();
    expect(alpha!.count).toBe(2);
  });
});

// Wave 9: legacy Indexer.getTasks() removed. Task listing now goes through
// MCP list_tasks; covered in tests/server/mcp/tools/tasks-crud.test.ts.

describe("link_index population", () => {
  test("each note produces three rows: basename, full path, title slug", async () => {
    mkdirSync(join(vaultPath, "notes/inbox"), { recursive: true });
    await writeTestNote(
      "notes/inbox/foo-bar.md",
      "---\ntitle: Foo Bar Note\n---\n\nbody",
    );
    await indexer.fullReindex();

    const rows = db
      .query("SELECT slug, path, title FROM link_index ORDER BY slug")
      .all() as any[];
    const slugs = rows.map((r) => r.slug);
    expect(slugs).toContain("foo-bar");
    expect(slugs).toContain("notes/inbox/foo-bar");
    expect(slugs).toContain("foo-bar-note");
    expect(rows.every((r) => r.path === "notes/inbox/foo-bar.md")).toBe(true);
  });

  test("deleting a note clears its link_index rows", async () => {
    await writeTestNote("notes/a.md", "---\ntitle: A\n---\nbody");
    await indexer.fullReindex();
    expect(
      (db.query("SELECT COUNT(*) as c FROM link_index").get() as any).c,
    ).toBeGreaterThan(0);

    unlinkSync(join(vaultPath, "notes/a.md"));
    await indexer.removeNote("notes/a.md");

    expect(
      (db.query("SELECT COUNT(*) as c FROM link_index WHERE path = 'notes/a.md'").get() as any).c,
    ).toBe(0);
  });

});

describe("reference linker", () => {
  test("internal markdown link creates a reference edge (client_tag NULL, reason reference)", async () => {
    await writeTestNote("notes/target.md", "---\ntitle: Target\n---\nbody");
    await writeTestNote(
      "notes/src.md",
      "---\ntitle: Source\n---\nSee [Target](notes/target.md).",
    );
    await indexer.reindexNote("notes/target.md");
    await indexer.reindexNote("notes/src.md");

    const edges = db
      .query(
        "SELECT source, target, tier, reason, client_tag FROM graph_edges WHERE source = ?",
      )
      .all("notes/src.md") as Array<{
        source: string;
        target: string;
        tier: string;
        reason: string | null;
        client_tag: string | null;
      }>;
    expect(edges).toContainEqual({
      source: "notes/src.md",
      target: "notes/target.md",
      tier: "mentions",
      reason: "reference",
      client_tag: null,
    });
  });

  test("wikilink resolves via title/alias to the target note path", async () => {
    await writeTestNote(
      "notes/world.md",
      "---\ntitle: World Bible\naliases: [Canon]\n---\nbody",
    );
    await writeTestNote(
      "notes/lore.md",
      "---\ntitle: Lore\n---\nGrounded in [[Canon]].",
    );
    await indexer.reindexNote("notes/world.md");
    await indexer.reindexNote("notes/lore.md");

    const row = db
      .query("SELECT target FROM graph_edges WHERE source = ?")
      .get("notes/lore.md") as { target: string } | null;
    expect(row?.target).toBe("notes/world.md");
  });

  test("re-reindex is idempotent — no duplicate reference edges", async () => {
    await writeTestNote("notes/t.md", "---\ntitle: T\n---\nbody");
    await writeTestNote(
      "notes/s.md",
      "---\ntitle: S\n---\nLink [T](notes/t.md).",
    );
    await indexer.reindexNote("notes/t.md");
    await indexer.reindexNote("notes/s.md");

    db.query("UPDATE notes SET content_hash = '' WHERE path = ?").run("notes/s.md");
    await indexer.reindexNote("notes/s.md");

    const count = (
      db
        .query(
          "SELECT COUNT(*) as c FROM graph_edges WHERE source = ? AND target = ?",
        )
        .get("notes/s.md", "notes/t.md") as { c: number }
    ).c;
    expect(count).toBe(1);
  });

  test("relative sibling link resolves to sibling note in same folder", async () => {
    await writeTestNote(
      "projects/p/spec/b.md",
      "---\ntitle: B\n---\nbody",
    );
    await writeTestNote(
      "projects/p/spec/a.md",
      "---\ntitle: A\n---\nSee [B](b.md).",
    );
    await indexer.reindexNote("projects/p/spec/b.md");
    await indexer.reindexNote("projects/p/spec/a.md");

    const row = db
      .query("SELECT target FROM graph_edges WHERE source = ?")
      .get("projects/p/spec/a.md") as { target: string } | null;
    expect(row?.target).toBe("projects/p/spec/b.md");
  });

  test("relative ../ link resolves to note in parent-sibling folder", async () => {
    await writeTestNote(
      "projects/p/plan/c.md",
      "---\ntitle: C\n---\nbody",
    );
    await writeTestNote(
      "projects/p/spec/a.md",
      "---\ntitle: A\n---\nSee [X](../plan/c.md).",
    );
    await indexer.reindexNote("projects/p/plan/c.md");
    await indexer.reindexNote("projects/p/spec/a.md");

    const row = db
      .query("SELECT target FROM graph_edges WHERE source = ?")
      .get("projects/p/spec/a.md") as { target: string } | null;
    expect(row?.target).toBe("projects/p/plan/c.md");
  });

  test("unresolvable target writes no edge", async () => {
    await writeTestNote(
      "notes/dangling.md",
      "---\ntitle: Dangling\n---\nSee [Ghost](notes/ghost.md).",
    );
    await indexer.reindexNote("notes/dangling.md");

    // sanity: the link was recognized; the edge is absent only because the
    // target note does not exist (resolveLink returns null).
    expect(extractReferenceTargets("See [Ghost](notes/ghost.md).")).toHaveLength(1);

    const count = (
      db
        .query("SELECT COUNT(*) as c FROM graph_edges WHERE source = ?")
        .get("notes/dangling.md") as { c: number }
    ).c;
    expect(count).toBe(0);
  });
});

describe("project index scheduling", () => {
  test("reindexing a note under projects/<p>/ schedules that project", async () => {
    const scheduled: string[] = [];
    indexer.setIndexScheduler({ schedule: (p: string) => scheduled.push(p) });
    await writeTestNote(
      "projects/p/notes/x.md",
      "---\ntitle: X\n---\nbody",
    );
    await indexer.reindexNote("projects/p/notes/x.md");
    expect(scheduled).toEqual(["p"]);
  });

  test("reindexing a non-project note schedules nothing", async () => {
    const scheduled: string[] = [];
    indexer.setIndexScheduler({ schedule: (p: string) => scheduled.push(p) });
    await writeTestNote("notes/loose.md", "---\ntitle: Loose\n---\nbody");
    await indexer.reindexNote("notes/loose.md");
    expect(scheduled).toEqual([]);
  });

  test("no scheduler wired is a no-op (does not throw)", async () => {
    await writeTestNote(
      "projects/p/spec/s.md",
      "---\ntitle: S\n---\nbody",
    );
    await indexer.reindexNote("projects/p/spec/s.md");
  });

  test("reindexing a project's _index.md schedules nothing (no regen loop)", async () => {
    const scheduled: string[] = [];
    indexer.setIndexScheduler({ schedule: (p: string) => scheduled.push(p) });
    await writeTestNote("projects/p/_index.md", "---\ntitle: p — index\nkind: index\n---\nbody");
    await indexer.reindexNote("projects/p/_index.md");
    expect(scheduled).toEqual([]);
  });
});
