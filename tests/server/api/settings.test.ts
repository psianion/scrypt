// tests/server/api/settings.test.ts
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { initSchema } from "../../../src/server/db";
import { Router } from "../../../src/server/router";
import { settingsRoutes, type SettingsDeps } from "../../../src/server/api/settings";
import type { EngineLike } from "../../../src/server/embeddings/service";
import { createTestEnv } from "../../helpers";

const MODEL = "test-model";

test("the running app serves the settings routes", async () => {
  const env = createTestEnv();
  try {
    await env.app.ready;
    const status = await (await env.authFetch("/api/settings/status")).json();
    expect(status.vault.path).toBe(resolve(env.vaultPath));
    expect(status.mcp.tools).toBeGreaterThan(0);
    // Tests run with embeddings turned off, so there is nothing to start.
    const res = await env.authFetch("/api/settings/embed-missing", { method: "POST" });
    expect(await res.json()).toEqual({ started: false });
  } finally {
    await env.cleanup();
  }
});

function seedNote(db: Database, path: string): void {
  db.query(`INSERT INTO notes (path, title, content_hash) VALUES (?, ?, 'h')`).run(path, path);
}

function seedChunk(db: Database, path: string, model: string): void {
  db.query(
    `INSERT INTO note_chunk_embeddings
       (note_path, chunk_id, chunk_text, start_line, end_line, model, dims, vector, content_hash, created_at)
     VALUES (?, ?, 'text', 0, 1, ?, 2, ?, 'h', 0)`,
  ).run(path, `${path}:${model}`, model, new Uint8Array(8));
}

describe("settings routes", () => {
  let db: Database;
  let vault: string;
  let router: Router;

  const engine: EngineLike = {
    model: MODEL,
    batchSize: 8,
    embedBatch: async (texts) => texts.map(() => new Float32Array(3)),
  };

  function mount(over: Partial<SettingsDeps> = {}): void {
    router = new Router();
    settingsRoutes(router, {
      db,
      vaultPath: vault,
      engine,
      embedRetry: { size: 0 },
      tools: 21,
      embedMissing: () => true,
      env: {},
      ...over,
    });
  }

  async function call(method: string, path: string): Promise<Response> {
    const res = await router.handle(new Request(`http://x${path}`, { method }));
    if (!res) throw new Error(`no route for ${method} ${path}`);
    return res;
  }

  beforeEach(() => {
    db = new Database(":memory:");
    initSchema(db);
    vault = mkdtempSync(join(tmpdir(), "scrypt-settings-"));
    mount();
  });

  afterEach(() => {
    db.close();
    for (const dir of [vault, `${vault}-backups`]) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        /* the run root is removed after the suite */
      }
    }
  });

  test("status counts notes and embedded notes without generated files", async () => {
    for (const path of ["a.md", "b.md", "c.md", "SCHEMA.md", "projects/garden/_index.md"]) {
      seedNote(db, path);
    }
    seedChunk(db, "a.md", MODEL);
    seedChunk(db, "b.md", "another-model");
    seedChunk(db, "projects/garden/_index.md", MODEL);
    mount({ embedRetry: { size: 2 } });

    const body = await (await call("GET", "/api/settings/status")).json();
    expect(body).toEqual({
      vault: { path: resolve(vault), notes: 3 },
      embeddings: {
        model: MODEL,
        external: false,
        address: null,
        notes: 3,
        embedded: 1,
        waiting: 2,
      },
      backup: { dir: `${resolve(vault)}-backups`, last: null },
      sync: { hub: null },
      mcp: { path: "/mcp", tools: 21 },
    });
  });

  test("status names the embedding server by host and port and leaks no secret", async () => {
    mount({
      env: {
        SCRYPT_AUTH_TOKEN: "token-that-must-stay-private",
        SCRYPT_EMBED_URL: "http://someone:hunter2@127.0.0.1:8081/v1?key=abc123",
        SCRYPT_HUB_URL: "http://100.64.0.1:3777",
      },
    });
    const text = await (await call("GET", "/api/settings/status")).text();
    const body = JSON.parse(text);
    expect(body.embeddings.external).toBe(true);
    expect(body.embeddings.address).toBe("127.0.0.1:8081");
    expect(body.sync.hub).toBe("http://100.64.0.1:3777");
    for (const secret of ["token-that-must-stay-private", "hunter2", "someone", "abc123"]) {
      expect(text).not.toContain(secret);
    }
  });

  test("embed-test answers with the vector size", async () => {
    const res = await call("POST", "/api/settings/embed-test");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, dims: 3 });
  });

  test("embed-test reports a failing engine without failing the request", async () => {
    mount({
      engine: {
        ...engine,
        embedBatch: async () => {
          throw new Error("embedding server http://someone:hunter2@127.0.0.1:8081/v1/embeddings refused");
        },
      },
    });
    const res = await call("POST", "/api/settings/embed-test");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("refused");
    expect(body.error).not.toContain("hunter2");
  });

  test("embed-missing says whether the walk started", async () => {
    let calls = 0;
    mount({ embedMissing: () => ++calls === 1 });
    expect(await (await call("POST", "/api/settings/embed-missing")).json()).toEqual({ started: true });
    expect(await (await call("POST", "/api/settings/embed-missing")).json()).toEqual({ started: false });
  });

  test("backup copies the notes and a readable database, and status reports it", async () => {
    seedNote(db, "a.md");
    writeFileSync(join(vault, "a.md"), "# A\n");

    const res = await call("POST", "/api/backup");
    expect(res.status).toBe(200);
    const made = (await res.json()) as { dir: string; files: number };
    expect(basename(made.dir)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/);
    expect(made.files).toBe(2);
    expect(readFileSync(join(made.dir, "a.md"), "utf8")).toBe("# A\n");
    const copy = new Database(join(made.dir, ".scrypt", "scrypt.db"), { readonly: true });
    try {
      expect(copy.query(`SELECT path FROM notes`).all()).toEqual([{ path: "a.md" }]);
    } finally {
      copy.close();
    }

    const status = await (await call("GET", "/api/settings/status")).json();
    const stamp = basename(made.dir).replace(/T(\d{2})-(\d{2})-(\d{2})Z$/, "T$1:$2:$3.000Z");
    expect(status.backup.last).toBe(stamp);
  });

  test("backup refuses a folder inside the vault", async () => {
    mount({ env: { SCRYPT_BACKUP_DIR: join(vault, "backups") } });
    const res = await call("POST", "/api/backup");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("inside the vault");
    expect(existsSync(join(vault, "backups"))).toBe(false);
  });
});
