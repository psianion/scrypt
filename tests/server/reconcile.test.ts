// tests/server/reconcile.test.ts
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { createDatabase, initSchema } from "../../src/server/db";
import { FileManager } from "../../src/server/file-manager";
import { Indexer } from "../../src/server/indexer";
import { ReconcileScheduler } from "../../src/server/reconcile";

describe("Indexer.reconcile", () => {
  let vault: string;
  let db: Database;
  let fm: FileManager;
  let indexer: Indexer;
  let reads: string[];

  beforeEach(() => {
    vault = mkdtempSync(join(tmpdir(), "scrypt-reconcile-"));
    mkdirSync(join(vault, ".scrypt"), { recursive: true });
    mkdirSync(join(vault, "notes"));
    db = createDatabase(join(vault, ".scrypt", "test.db"));
    initSchema(db);
    fm = new FileManager(vault, join(vault, ".scrypt"));
    indexer = new Indexer(db, fm);
    reads = [];
    const read = fm.readNote.bind(fm);
    fm.readNote = (path) => {
      reads.push(path);
      return read(path);
    };
  });
  afterEach(() => {
    db.close();
    try {
      rmSync(vault, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* released after the run */
    }
  });

  const put = (path: string, title: string) =>
    writeFileSync(join(vault, path), `---\ntitle: ${title}\n---\nbody`);
  const titles = () =>
    (db.query("SELECT path, title FROM notes ORDER BY path").all() as { path: string; title: string }[])
      .map((r) => `${r.path} ${r.title}`);

  test("indexes new and changed files, removes gone ones and reads nothing else", async () => {
    put("notes/same.md", "Same");
    put("notes/edited.md", "Before");
    put("notes/gone.md", "Gone");
    await indexer.fullReindex();
    put("notes/edited.md", "After the edit");
    put("notes/new.md", "New");
    unlinkSync(join(vault, "notes/gone.md"));
    reads = [];

    expect(await indexer.reconcile()).toBe(3);
    expect(titles()).toEqual([
      "notes/edited.md After the edit",
      "notes/new.md New",
      "notes/same.md Same",
    ]);
    expect(reads.sort()).toEqual(["notes/edited.md", "notes/new.md"]);

    reads = [];
    expect(await indexer.reconcile()).toBe(0);
    expect(reads).toEqual([]);
  });

  test("keeps the index when the vault folder is away", async () => {
    put("notes/a.md", "A");
    await indexer.fullReindex();
    rmSync(join(vault, "notes"), { recursive: true });
    expect(await indexer.reconcile()).toBe(0);
    expect(titles()).toEqual(["notes/a.md A"]);
  });

  test("one file that cannot be indexed does not stop the others", async () => {
    writeFileSync(join(vault, "notes/a-broken.md"), "---\ntitle: [\n---\nbody");
    put("notes/b.md", "Fine");
    expect(await indexer.reconcile()).toBe(1);
    expect(titles()).toEqual(["notes/b.md Fine"]);
  });
});

describe("ReconcileScheduler", () => {
  let scheduler: ReconcileScheduler;
  afterEach(() => scheduler.stop());

  function start(run: () => Promise<void>): void {
    scheduler = new ReconcileScheduler({ run, quietMs: 30, burst: 5 });
  }
  const burst = () => {
    for (let i = 0; i < 5; i++) scheduler.saw(`n${i}.md`);
  };

  test("a few saves do not start a pass, a burst starts one after it settles", async () => {
    let passes = 0;
    start(async () => void passes++);
    for (let i = 0; i < 20; i++) scheduler.saw("same.md"); // one save is several events
    scheduler.saw("projects/p/_index.md");
    await Bun.sleep(80);
    expect(passes).toBe(0);

    burst();
    expect(passes).toBe(0);
    await Bun.sleep(80);
    expect(passes).toBe(1);
  });

  test("a missed event starts a pass on its own", async () => {
    let passes = 0;
    start(async () => void passes++);
    scheduler.missed();
    await Bun.sleep(80);
    expect(passes).toBe(1);
  });

  test("bursts during a pass lead to exactly one more, never two at once", async () => {
    let passes = 0;
    let running = 0;
    let most = 0;
    start(async () => {
      passes++;
      most = Math.max(most, ++running);
      await Bun.sleep(200);
      running--;
    });
    burst();
    await Bun.sleep(60);
    burst();
    await Bun.sleep(60);
    burst();
    await Bun.sleep(500);
    expect({ passes, most }).toEqual({ passes: 2, most: 1 });
  });

  test("a pass that fails does not end later ones, and stop does", async () => {
    let passes = 0;
    start(async () => {
      passes++;
      throw new Error("disk went away");
    });
    burst();
    await Bun.sleep(80);
    burst();
    await Bun.sleep(80);
    expect(passes).toBe(2);
    burst();
    scheduler.stop();
    await Bun.sleep(80);
    expect(passes).toBe(2);
  });
});
