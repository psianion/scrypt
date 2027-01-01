// src/server/index.ts
import { join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { resolveStaticDir, staticFilePath } from "./static-dir";
import { createDatabase, initSchema } from "./db";
import { FileManager } from "./file-manager";
import { Indexer } from "./indexer";
import { WebSocketManager } from "./websocket";
import { Router } from "./router";
import { notesRoutes } from "./api/notes";
import { searchRoutes } from "./api/search";
import { journalRoutes } from "./api/journal";
import { templateRoutes } from "./api/templates";
import { dataRoutes } from "./api/data";
import { pluginRoutes } from "./api/plugins";
import { skillRoutes } from "./api/skills";
import { fileRoutes } from "./api/files";
import { ingestRoutes } from "./api/ingest";
import { threadRoutes } from "./api/threads";
import { researchRoutes } from "./api/research";
import { memoryRoutes } from "./api/memories";
import { dailyContextRoutes } from "./api/daily-context";
import { activityRoutes } from "./api/activity";
import { graphRoutes } from "./api/graph";
import { taskListRoutes } from "./api/tasks";
import { mcpRoutes } from "./mcp/routes";
import { ToolRegistry } from "./mcp/registry";
import { registerAllTools } from "./mcp/tools";
import { SectionsRepo } from "./indexer/sections-repo";
import { MetadataRepo } from "./indexer/metadata-repo";
import { TasksRepo } from "./indexer/tasks-repo";
import { ChunkEmbeddingsRepo } from "./embeddings/chunks-repo";
import { createEngine } from "./embeddings/create-engine";
import { EmbedClient, type WorkerLike } from "./embeddings/client";
import { recoverPendingEmbeds } from "./embeddings/recovery";
import { pruneOrphanChunks } from "./embeddings/prune";
import { EmbedRetryQueue } from "./embeddings/retry";
import { EmbedCoverage } from "./embeddings/coverage";
import { embedHealthRoutes } from "./api/health";
import { syncRoutes } from "./api/sync";
import { settingsRoutes } from "./api/settings";
import { ProgressBus } from "./embeddings/progress";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { Idempotency } from "./mcp/idempotency";
import { SnapshotScheduler } from "./graph/snapshot-scheduler";
import { IndexNoteScheduler } from "./ingest/index-note";
import { ReconcileScheduler } from "./reconcile";
import { wireWebSocketSink } from "./embeddings/ws-sink";
import type { ToolContext } from "./mcp/types";
import { IngestRouter } from "./ingest/router";
import { ActivityLog } from "./activity";
import { loadConfig, type ScryptConfig } from "./config";
import { checkAuth, isLoopbackPeer, unauthorizedResponse } from "./auth";
import { ensureSchemaDoc, readSchemaDoc, schemaRoutes } from "./schema-doc";
import {
  initRepo,
  startAutocommitLoop,
  type AutocommitLoop,
} from "./git-autocommit";

export interface AppConfig {
  vaultPath: string;
  staticDir?: string;
  authToken?: string;
  isProduction?: boolean;
  gitAutocommit?: boolean;
  gitAutocommitInterval?: number;
}

export function createApp(config: AppConfig) {
  const scryptConfig: ScryptConfig = {
    vaultPath: config.vaultPath,
    staticDir: config.staticDir,
    port: 3777,
    bindAddr: "127.0.0.1",
    authToken: config.authToken,
    isProduction: config.isProduction ?? false,
    gitAutocommit: config.gitAutocommit ?? false,
    gitAutocommitInterval: config.gitAutocommitInterval ?? 900,
    trashRetentionDays: 30,
    logLevel: "info",
  };
  const scryptPath = join(config.vaultPath, ".scrypt");
  const dbPath = join(scryptPath, "scrypt.db");
  const staticDir = config.staticDir || join(config.vaultPath, "dist");

  mkdirSync(scryptPath, { recursive: true });
  mkdirSync(join(scryptPath, "trash"), { recursive: true });

  // Seed the vault's agent-facing conventions doc before the watcher and
  // initial reindex start, so it's indexed like any other note.
  if (ensureSchemaDoc(config.vaultPath)) {
    console.log("[scrypt] seeded SCHEMA.md at vault root from bundled template");
  }

  const db = createDatabase(dbPath);
  initSchema(db);

  const fm = new FileManager(config.vaultPath, scryptPath);

  // Wave 8: construct the embedding pipeline up front so the indexer
  // can reuse the same SectionsRepo/ProgressBus/EmbeddingEngine that
  // the MCP streamable-http transport will later share.
  const wave8Sections = new SectionsRepo(db);
  const wave8Metadata = new MetadataRepo(db);
  const wave9Tasks = new TasksRepo(db);
  const snapshotScheduler = new SnapshotScheduler(db, config.vaultPath);
  const indexNoteScheduler = new IndexNoteScheduler(
    { db, metadata: wave8Metadata, fm },
    { debounceMs: Number(process.env.SCRYPT_INDEX_DEBOUNCE_MS ?? 2000) },
  );
  const wave8Embeddings = new ChunkEmbeddingsRepo(db);
  const wave8Bus = new ProgressBus();
  // Parent-side engine is kept only for query-time operations (e.g.
  // semantic search encoding). All create-time embedding is delegated
  // to the worker thread via EmbedClient so the main JS thread stays
  // responsive during bulk ingest. The parent engine is lazy — it
  // never prewarms here, so the model is only loaded once (inside the
  // worker) on a healthy path.
  const wave8Engine = createEngine({
    model: process.env.SCRYPT_EMBED_MODEL ?? "Xenova/bge-small-en-v1.5",
    batchSize: Number(process.env.SCRYPT_EMBED_BATCH ?? 8),
    cacheDir:
      process.env.SCRYPT_EMBED_CACHE_DIR ?? join(scryptPath, "embed-cache"),
  });
  const workerPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "embeddings",
    "worker.ts",
  );
  // Pass dbPath + embed config via workerData so the worker opens the
  // SAME SQLite file as the main thread. Without this the worker
  // defaults to "./scrypt.db" in CWD, creating a phantom DB the main
  // thread never reads.
  const wave8WorkerData = {
    dbPath,
    model: wave8Engine.model,
    batchSize: Number(process.env.SCRYPT_EMBED_BATCH ?? 8),
    cacheDir:
      process.env.SCRYPT_EMBED_CACHE_DIR ?? join(scryptPath, "embed-cache"),
    maxTokens: Number(process.env.SCRYPT_EMBED_MAX_TOKENS ?? 450),
    overlapTokens: Number(process.env.SCRYPT_EMBED_OVERLAP ?? 50),
  };
  const wave8EmbedClient = new EmbedClient({
    spawn: () =>
      new Worker(workerPath, {
        workerData: wave8WorkerData,
      }) as unknown as WorkerLike,
    bus: wave8Bus,
    requestTimeoutMs: Number(process.env.SCRYPT_EMBED_TIMEOUT_MS ?? 300_000),
  });

  const embedRetry = new EmbedRetryQueue({
    vaultDir: config.vaultPath,
    client: wave8EmbedClient,
    log: (line) => console.log(line),
  });

  const indexer = new Indexer(
    db,
    fm,
    process.env.SCRYPT_EMBED_DISABLE === "1"
      ? undefined
      : {
          sections: wave8Sections,
          embedService: wave8EmbedClient,
          onEmbedFailed: (path) => embedRetry.add(path),
        },
  );
  indexer.setIndexScheduler(indexNoteScheduler);
  const ws = new WebSocketManager();
  const router = new Router();

  // Register API routes
  notesRoutes(router, fm, indexer, db, config.vaultPath);
  // graphRoutes must come before searchRoutes — searchRoutes registers a
  // catch-all /api/graph/*path that would otherwise swallow /api/graph/snapshot.
  graphRoutes(router, db, config.vaultPath, snapshotScheduler, wave8Engine, wave8Embeddings);
  searchRoutes(router, indexer, db, wave8Metadata, wave8Engine, wave8Embeddings);
  journalRoutes(router, fm, indexer, wave9Tasks, db, wave8Engine, wave8Embeddings);
  templateRoutes(router, fm, config.vaultPath);
  // Wave 9: legacy /api/tasks REST endpoint removed. Tasks are managed via
  // MCP create_task/get_task/list_tasks/update_task/delete_task tools.
  dataRoutes(router, config.vaultPath);
  pluginRoutes(router, config.vaultPath);
  skillRoutes(router, config.vaultPath);
  fileRoutes(router, config.vaultPath);

  const activity = new ActivityLog(db);
  const ingestRouter = new IngestRouter({
    vaultPath: config.vaultPath,
    db,
    fm,
    indexer,
    activity,
  });
  ingestRoutes(router, ingestRouter);
  syncRoutes(router, db, config.vaultPath, fm);
  threadRoutes(router, fm, config.vaultPath, activity);
  researchRoutes(router, db, ingestRouter);
  memoryRoutes(router, fm);
  dailyContextRoutes(router, fm, indexer, config.vaultPath, db);
  schemaRoutes(router, config.vaultPath);
  activityRoutes(router, activity);
  taskListRoutes(router, wave9Tasks);
  embedHealthRoutes(router, wave8EmbedClient);

  // Wave 8: MCP streamable-http transport mounted at POST /mcp. Reuses
  // the same embedding pipeline as the file-watch indexer so a single
  // ProgressBus drives the UI overlay and both paths share one model.
  const mcpRegistry = new ToolRegistry();
  registerAllTools(mcpRegistry);
  const mcpCtx: ToolContext = {
    db,
    sections: wave8Sections,
    metadata: wave8Metadata,
    tasks: wave9Tasks,
    embeddings: wave8Embeddings,
    embedService: wave8EmbedClient,
    engine: wave8Engine,
    bus: wave8Bus,
    idempotency: new Idempotency(db),
    userId: null,
    vaultDir: config.vaultPath,
    scheduleGraphRebuild: () => snapshotScheduler.schedule(),
    // Wire the legacy indexer so MCP write tools repopulate notes /
    // notes_fts / backlinks / tags / tasks / link_index without having
    // to wait for the fs watcher (unreliable under Docker on macOS).
    legacyIndexer: indexer,
  };
  wireWebSocketSink(wave8Bus, (channel, payload) =>
    ws.broadcastChannel(channel, payload),
  );
  mcpRoutes(router, mcpRegistry, mcpCtx, async (req, server) => {
    // Same loopback-or-token rule as the /api/* gate (checkAuth): a caller
    // whose real socket peer is this machine is trusted — the local browser
    // and stdio bridge can't attach a bearer header. isLoopbackPeer() checks
    // the actual TCP peer address (server.requestIP), not the spoofable Host
    // header, so this holds even when the process is reachable off-box. Any
    // non-loopback caller MUST present the configured token; when no token
    // is configured we fail CLOSED for them instead of returning "local" for
    // everyone. (F5)
    if (isLoopbackPeer(server, req)) return "local";
    if (!scryptConfig.authToken) return null;
    const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
    return token === scryptConfig.authToken ? "local" : null;
  }, () => readSchemaDoc(config.vaultPath));

  // Walks the vault and embeds whatever is missing or changed. Startup and the
  // Settings screen both start it here, so only one walk runs at a time.
  let embedWalk: Promise<unknown> | null = null;
  const embedWalkPending = new Set<string>();
  const embedMissing = (): boolean => {
    if (embedWalk || process.env.SCRYPT_EMBED_DISABLE === "1") return false;
    embedWalk = recoverPendingEmbeds({
      vaultDir: config.vaultPath,
      client: wave8EmbedClient,
      log: (line) => console.log(line),
      onFail: (path) => embedRetry.add(path),
      pending: embedWalkPending,
    })
      .catch((err) => {
        console.error("[embed-recover] crashed:", err);
      })
      .finally(() => {
        embedWalk = null;
      });
    return true;
  };
  settingsRoutes(router, {
    db,
    vaultPath: config.vaultPath,
    engine: wave8Engine,
    coverage: new EmbedCoverage({
      db,
      model: wave8Engine.model,
      chunkOpts: wave8WorkerData,
      readRaw: (path) => fm.readRaw(path),
      queued: () => [...wave8EmbedClient.pendingPaths(), ...embedRetry.paths, ...embedWalkPending],
    }),
    tools: mcpRegistry.listTools().length,
    embedMissing,
  });

  let autocommit: AutocommitLoop | undefined;
  if (scryptConfig.gitAutocommit) {
    initRepo(config.vaultPath).catch((e) =>
      console.error("[scrypt] git init failed:", e),
    );
    autocommit = startAutocommitLoop({
      vaultPath: config.vaultPath,
      intervalSeconds: scryptConfig.gitAutocommitInterval,
      onCommit: (r) => {
        activity.record({
          action: "snapshot",
          kind: null,
          path: ".",
          actor: "system",
          meta: { sha: r.sha, fileCount: r.fileCount },
        });
      },
    });
  }

  // Picks up what the file watcher lost in a burst of changes.
  const reconciler = new ReconcileScheduler({
    run: async () => {
      await ready;
      if ((await indexer.reconcile()) > 0) ws.broadcast({ type: "reindexed" });
    },
  });

  // File watcher → reindex → WS broadcast
  fm.watchFiles(async (event) => {
    reconciler.saw(event.path);
    // The watcher invokes this callback fire-and-forget, so any rejection here
    // would become an unhandled promise rejection. A file event can also land
    // mid-shutdown (db already closed) or hit a transient parse/index error on
    // a single file — none of which should crash the process. Contain it.
    try {
      if (event.type === "delete") {
        await indexer.removeNote(event.path);
      } else {
        await indexer.reindexNote(event.path, { embedInBackground: true });
      }
      const wsType =
        event.type === "create" ? "noteCreated" :
        event.type === "delete" ? "noteDeleted" : "noteChanged";
      ws.broadcast({ type: wsType, path: event.path });
      ws.broadcast({ type: "reindexed" });
    } catch (err) {
      console.error(`[scrypt] reindex of ${event.path} failed:`, err);
    }
  }, () => reconciler.missed());

  // Initial full reindex — expose the promise so callers (tests) can await
  // before tearing down the DB, avoiding race between startup indexing and
  // fixture cleanup.
  const ready = indexer.fullReindex();

  return {
    ready,
    fetch(req: Request, server: any): Response | Promise<Response> {
      const url = new URL(req.url);

      // Liveness probe — outside auth gate so Docker/VPS healthchecks work
      // in production without a token. Cheap and stable; do not bolt on
      // dependency checks here (DB, embed worker) or restarts will cascade.
      if (url.pathname === "/health") {
        return Response.json({ ok: true });
      }

      // Auth gate for /api/* and /ws — must run before the WebSocket upgrade
      // and before static serving so neither sits outside it. checkAuth()
      // itself decides which paths actually require auth (see auth.ts).
      const authResult = checkAuth(req, server, {
        isProduction: scryptConfig.isProduction,
        authToken: scryptConfig.authToken,
      });
      if (!authResult.ok) {
        return unauthorizedResponse();
      }

      // WebSocket upgrade — broadcasts carry vault-relative note paths and
      // embedding progress, so it's gated exactly like /api/* above.
      if (url.pathname === "/ws") {
        const upgraded = server.upgrade(req);
        if (upgraded) return undefined as any;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }

      // API routes
      const apiResponse = router.handle(req, server);
      if (apiResponse) return apiResponse;

      // Static files + SPA fallback
      if (!url.pathname.startsWith("/api/")) {
        // Only try a static file when the path clearly references one —
        // bare "/" and route paths without an extension go straight to the
        // SPA shell. Bun.file() on a directory throws on macOS.
        const hasExt = /\.[a-zA-Z0-9]+$/.test(url.pathname);
        if (hasExt) {
          // Contain the resolved path to staticDir — url.pathname can carry
          // "../" (raw or percent-encoded) segments that would otherwise let
          // a caller read arbitrary files off the host (e.g. ../../.env or
          // ../../.scrypt/scrypt.db).
          const resolved = staticFilePath(staticDir, url.pathname);
          if (resolved) {
            const file = Bun.file(resolved);
            if (file.size > 0) return new Response(file);
          }
        }
        const indexFile = Bun.file(join(staticDir, "index.html"));
        if (indexFile.size > 0) return new Response(indexFile);
      }

      return Response.json({ error: "Not Found" }, { status: 404 });
    },
    websocket: ws.handlers(),
    indexer,
    fm,
    db,
    activity,
    ingestRouter,
    embedClient: wave8EmbedClient,
    embedRetry,
    embedMissing,
    stop: () => {
      embedRetry.stop();
      reconciler.stop();
      autocommit?.stop();
      snapshotScheduler.stop();
      indexer.dispose();
    },
  };
}

// CLI entry point
if (import.meta.main) {
  const vaultPath = process.env.SCRYPT_VAULT_PATH || process.cwd();
  const staticDir = resolveStaticDir(
    {
      env: process.env.SCRYPT_STATIC_DIR,
      repoDist: join(import.meta.dir, "..", "..", "dist"),
      vaultDist: join(vaultPath, "dist"),
    },
    existsSync,
  ).dir;
  const config = loadConfig({ vaultPath, staticDir });
  const app = createApp({
    vaultPath: config.vaultPath,
    staticDir: config.staticDir,
    authToken: config.authToken,
    isProduction: config.isProduction,
    gitAutocommit: config.gitAutocommit,
    gitAutocommitInterval: config.gitAutocommitInterval,
  });
  const server = Bun.serve({
    port: config.port,
    // Explicit dual-stack-reachable bind: newer Bun releases resolve an omitted hostname to
    // IPv6-any WITHOUT v4-mapped addresses, which silently breaks Docker's IPv4 port forward
    // (host connects hang while in-container ::1 works). Network exposure is controlled by the
    // compose port mapping (e.g. 127.0.0.1:3777:3777 on the VPS), not this bind.
    hostname: "0.0.0.0",
    fetch: app.fetch,
    websocket: app.websocket,
  });
  console.log(`Scrypt running on http://localhost:${server.port}`);

  // Boot self-heal: wait for the initial fullReindex to finish so the
  // DB isn't locked by concurrent writes, then walk the vault and embed
  // every .md. The worker's hasFreshChunk fast-path makes already-
  // embedded notes effectively free, so this only does real work for
  // notes added / mutated while scrypt was down.
  if (process.env.SCRYPT_EMBED_DISABLE !== "1") {
    app.ready
      .then(() => {
        const pruned = pruneOrphanChunks(app.db);
        if (pruned.chunks > 0 || pruned.sections > 0) {
          console.log(
            `embed-prune: removed ${pruned.chunks} chunks and ${pruned.sections} sections of notes that no longer exist`,
          );
        }
      })
      .then(() => {
        app.embedMissing();
      })
      .catch((err) => {
        console.error("[embed-recover] crashed:", err);
      });
  }
}
