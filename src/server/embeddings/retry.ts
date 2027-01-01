// src/server/embeddings/retry.ts
//
// A note written while the embedding model is unreachable has no vectors
// and would stay out of semantic search until the next restart. Failed paths
// wait here and are tried again, with a growing pause, until they go through.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { parseStructural } from "../indexer/structural-parse";
import type { EmbedderLike } from "./service";

export interface EmbedRetryOptions {
  vaultDir: string;
  client: EmbedderLike;
  log: (line: string) => void;
  /** Pause before the first retry; doubles after each failed round. */
  minDelayMs?: number;
  maxDelayMs?: number;
}

export class EmbedRetryQueue {
  private pending = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private delayMs: number;
  private stopped = false;

  constructor(private opts: EmbedRetryOptions) {
    this.delayMs = opts.minDelayMs ?? 30_000;
  }

  get size(): number {
    return this.pending.size;
  }

  get paths(): Iterable<string> {
    return this.pending;
  }

  add(path: string): void {
    if (this.stopped) return;
    this.pending.add(path);
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (this.stopped || this.timer || this.pending.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, this.delayMs);
    // Waiting to retry must not keep the process alive.
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async run(): Promise<void> {
    const before = this.pending.size;
    for (const path of [...this.pending]) {
      if (this.stopped) return;
      let raw: string;
      try {
        raw = readFileSync(join(this.opts.vaultDir, path), "utf8");
      } catch {
        this.pending.delete(path); // deleted since; nothing to embed
        continue;
      }
      try {
        await this.opts.client.embedNote(parseStructural(path, raw), randomUUID());
        this.pending.delete(path);
      } catch {
        break; // still unreachable: the rest would fail the same way
      }
    }
    if (this.pending.size === 0) {
      this.delayMs = this.opts.minDelayMs ?? 30_000;
      this.opts.log(`embed-retry: embedded ${before} notes that had failed`);
      return;
    }
    this.delayMs = Math.min(this.delayMs * 2, this.opts.maxDelayMs ?? 300_000);
    this.schedule();
  }
}
