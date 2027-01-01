// src/client/api.ts
import type { Note, NoteMeta, NoteIncomingEdge, Task, LocalGraphNode, LocalGraphEdge, WsMessage } from "../shared/types";
import { useEmbeddingProgress } from "./stores/embeddingProgress";
import type { GraphResponse } from "../shared/graph-types";
import type { UniverseResponse } from "../shared/universe-types";

const BASE = "";

export interface MergeRegion { type: "clean"; text: string; }
export interface MergeConflict { type: "conflict"; local: string; remote: string; base?: string; }
export type DiffRegion = MergeRegion | MergeConflict;

export interface HubStatusOk {
  ok: true; checkedAt: number; counts: { push: number; pull: number; clash: number };
  notPushed: string[]; clashes: string[]; toPull: { path: string; reason: string }[]; removedOnHub: string[];
}
// `hub_not_configured`: this instance has no SCRYPT_HUB_URL — it is the hub
// (or sync is simply not set up here). Distinct from a configured hub that
// cannot be reached right now.
export type HubStatus = HubStatusOk | { ok: false; error: "hub_unreachable" | "hub_not_configured" };
export interface SyncResult { ok: boolean; pushed?: number; pulled?: number; clashes?: number; failed?: string[]; checkedAt?: number; error?: string; }

// Journal day bundle — mirrors the server `journalRoutes` day-bundle shape.
export interface JournalEntryDTO {
  id: string; // exact UTC ISO — also the entry's identity for PATCH/DELETE
  displayTime: string;
  body: string;
}
export interface RelatedNoteDTO { path: string; title: string; score: number; }
export interface JournalDay {
  date: string;
  entries: JournalEntryDTO[];
  tasks_due: Task[];
  related: RelatedNoteDTO[];
}

// One result of `/api/graph/search`. The last three fields come only when the
// search asks for passages.
export interface SearchHit {
  path: string;
  title: string;
  score: number;
  fts_rank: number | null;
  sem_rank: number | null;
  hop_distance: number | null;
  /** Set when the note only shares some words with the query. */
  weak?: true;
  /** Lines count from 0 in the note body; null when the passage is the whole note. */
  passage?: { text: string; start_line: number | null; end_line: number | null };
  project?: string | null;
  doc_type?: string | null;
}

// Mirrors the server `settingsRoutes` status shape.
export interface SettingsStatus {
  vault: { path: string; notes: number };
  embeddings: {
    model: string;
    external: boolean;
    address: string | null;
    notes: number;
    embedded: number;
    waiting: number;
  };
  backup: { dir: string; last: string | null };
  sync: { hub: string | null };
  mcp: { path: string; tools: number };
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${url}`, init);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

// Notes
export const api = {
  notes: {
    list: (params?: { tag?: string; folder?: string; sort?: string }) => {
      const qs = new URLSearchParams(params as Record<string, string>).toString();
      return json<NoteMeta[]>(`/api/notes${qs ? `?${qs}` : ""}`);
    },
    get: (path: string) =>
      json<Note & { backlinks: any[]; incoming_edges: NoteIncomingEdge[] }>(
        `/api/notes/${path}`,
      ),
    create: (data: { path: string; content: string; tags?: string[] }) =>
      json<{ path: string }>("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    update: (path: string, data: { content?: string; frontmatter?: Record<string, unknown> }) =>
      json<{ path: string }>(`/api/notes/${path}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    delete: (path: string) =>
      json<{ deleted: string }>(`/api/notes/${path}`, { method: "DELETE" }),
  },

  searchTags: (q: string) => json<{ tag: string; count: number }[]>(`/api/search/tags?q=${encodeURIComponent(q)}`),
  searchGraph: (q: string) =>
    json<{ paths: string[] }>(`/api/search/graph?q=${encodeURIComponent(q)}`),
  graphSearch: (
    q: string,
    opts?: {
      focus?: string | null;
      limit?: number;
      project?: string | null;
      doc_type?: string | null;
      thread?: string | null;
      passages?: boolean;
    },
  ) => {
    const qs = new URLSearchParams({ q });
    if (opts?.focus) qs.set("focus", opts.focus);
    if (opts?.limit) qs.set("limit", String(opts.limit));
    if (opts?.project) qs.set("project", opts.project);
    if (opts?.doc_type) qs.set("doc_type", opts.doc_type);
    if (opts?.thread) qs.set("thread", opts.thread);
    if (opts?.passages) qs.set("passages", "1");
    return json<{ hits: SearchHit[] }>(`/api/graph/search?${qs.toString()}`);
  },

  graph: {
    full: () => json<GraphResponse>("/api/graph"),
    local: (path: string, depth = 2) =>
      json<{ nodes: LocalGraphNode[]; edges: LocalGraphEdge[] }>(`/api/graph/${path}?depth=${depth}`),
  },

  universe: () => json<UniverseResponse>("/api/universe"),

  backlinks: (path: string) => json<any[]>(`/api/backlinks/${path}`),

  journal: {
    today: () => json<JournalDay>("/api/journal/today"),
    day: (date: string) => json<JournalDay>(`/api/journal/${date}`),
    calendar: (from: string, to: string) =>
      json<{ date: string; count: number }[]>(
        `/api/journal/calendar?from=${from}&to=${to}`,
      ),
    addEntry: (date: string, body: string) =>
      json<JournalDay>(`/api/journal/${date}/entries`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      }),
    editEntry: (date: string, id: string, body: string) =>
      json<JournalDay>(`/api/journal/${date}/entries/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      }),
    deleteEntry: (date: string, id: string) =>
      json<JournalDay>(`/api/journal/${date}/entries/${id}`, { method: "DELETE" }),
  },

  templates: {
    list: () => json<{ name: string; path: string }[]>("/api/templates"),
    apply: (data: { template: string; path: string; variables?: Record<string, string> }) =>
      json<{ path: string }>("/api/templates/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
  },

  tasks: {
    list(params?: {
      status?: "open" | "in_progress" | "closed" | "all";
      type?: string;
      note_path?: string;
      limit?: number;
      offset?: number;
    }) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params ?? {})) {
        if (v !== undefined) qs.set(k, String(v));
      }
      return json<{ tasks: Task[]; total: number }>(
        `/api/tasks/list${qs.toString() ? `?${qs}` : ""}`,
      );
    },
    create: (input: {
      title: string; type: string; due_date?: string;
      note_path?: string; priority?: number; client_tag: string;
    }) =>
      json<Task>("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    update: (id: number, patch: Partial<{ status: string; title: string; due_date: string }>) =>
      json<Task>(`/api/tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }),
  },

  sync: {
    localStatus: () => json<{ notPushed: string[] }>("/api/sync/local-status"),
    status: () => json<HubStatus>("/api/sync/status"),
    diff: (path: string) => json<{ path: string; regions: DiffRegion[] }>(`/api/sync/diff?path=${encodeURIComponent(path)}`),
    sync: () => json<SyncResult>("/api/sync/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
    resolve: (path: string, content: string) => json<{ ok: boolean }>("/api/sync/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, content }) }),
  },

  settings: {
    status: () => json<SettingsStatus>("/api/settings/status"),
    embedTest: () =>
      json<{ ok: true; dims: number } | { ok: false; error: string }>(
        "/api/settings/embed-test",
        { method: "POST" },
      ),
    embedMissing: () =>
      json<{ started: boolean }>("/api/settings/embed-missing", { method: "POST" }),
    // Reads the body of a failed answer too: it says why the backup was refused.
    backup: async () => {
      const res = await fetch(`${BASE}/api/backup`, { method: "POST" });
      const body = (await res.json().catch(() => null)) as
        | { dir?: string; files?: number; error?: string }
        | null;
      if (!res.ok || !body?.dir) {
        throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
      }
      return { dir: body.dir, files: body.files ?? 0 };
    },
  },
};

// WebSocket — multiplexes the legacy note-change stream with the Wave 8
// `vault:embedding` channel. Re-creates itself on close so the embedding
// progress bridge stays attached across reconnects.
export function connectWebSocket(onMessage: (msg: WsMessage) => void): WebSocket {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${protocol}//${location.host}/ws`);

  ws.onmessage = (event) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(event.data));
    } catch {
      return;
    }
    const frame = parsed as { channel?: string; type?: string };
    if (
      frame?.channel === "vault:embedding" &&
      frame?.type === "embedding_progress"
    ) {
      useEmbeddingProgress.getState().onEvent(frame as Parameters<
        ReturnType<typeof useEmbeddingProgress.getState>["onEvent"]
      >[0]);
      return;
    }
    onMessage(parsed as WsMessage);
  };

  ws.onclose = () => {
    setTimeout(() => connectWebSocket(onMessage), 2000);
  };

  return ws;
}
