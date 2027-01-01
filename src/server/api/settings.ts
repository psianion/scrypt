// src/server/api/settings.ts
//
// What the Settings screen shows and the few things it can start: a test of
// the embedding engine, embedding of whatever is missing, and a backup.
// Nothing here returns a token or a key.
import { resolve } from "node:path";
import type { Database } from "bun:sqlite";
import type { Router } from "../router";
import type { EngineLike } from "../embeddings/service";
import type { EmbedCounts } from "../embeddings/coverage";
import { BackupDirError, backupDirFor, lastBackup, writeBackup } from "../backup";

export interface SettingsDeps {
  db: Database;
  vaultPath: string;
  engine: EngineLike;
  coverage: { count(): Promise<EmbedCounts> };
  /** Number of tools registered on the MCP endpoint. */
  tools: number;
  /** Starts embedding whatever is missing; false when it did not start. */
  embedMissing: () => boolean;
  env?: Record<string, string | undefined>;
}

/** Host and port of a URL, without credentials or path; null when it is not a URL. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export function settingsRoutes(router: Router, deps: SettingsDeps): void {
  const { db, vaultPath, engine } = deps;
  const env = deps.env ?? process.env;

  router.get("/api/settings/status", async () => {
    const { notes, embedded, waiting } = await deps.coverage.count();
    const embedUrl = env.SCRYPT_EMBED_URL;
    const backupDir = backupDirFor(vaultPath, env);
    return Response.json({
      vault: { path: resolve(vaultPath), notes },
      embeddings: {
        model: engine.model,
        external: Boolean(embedUrl),
        address: embedUrl ? hostOf(embedUrl) : null,
        notes,
        embedded,
        waiting,
      },
      backup: { dir: backupDir, last: lastBackup(backupDir) },
      sync: { hub: env.SCRYPT_HUB_URL ?? env.HUB_URL ?? null },
      mcp: { path: "/mcp", tools: deps.tools },
    });
  });

  router.post("/api/settings/embed-test", async () => {
    try {
      const [vector] = await engine.embedBatch(["test"], "query");
      return Response.json({ ok: true, dims: vector?.length ?? 0 });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // The engine names its endpoint in errors; drop any user:password in it.
      return Response.json({ ok: false, error: message.replace(/\/\/[^/@\s]+@/g, "//") });
    }
  });

  router.post("/api/settings/embed-missing", () => {
    return Response.json({ started: deps.embedMissing() });
  });

  router.post("/api/backup", async () => {
    try {
      return Response.json(await writeBackup(db, vaultPath, backupDirFor(vaultPath, env)));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json(
        { error: message },
        { status: err instanceof BackupDirError ? 400 : 500 },
      );
    }
  });
}
