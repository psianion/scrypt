// src/server/reconcile.ts
//
// The file watcher drops events without notice when many files change at once,
// and a dropped event leaves its note out of the index. This decides when to
// compare the whole vault with the index: once a burst of events has settled,
// or when the watcher itself says it missed something. A few saves never do.
export interface ReconcileSchedulerOptions {
  run: () => Promise<void>;
  /** A burst is over after this long without an event. */
  quietMs?: number;
  /** Different files within one burst that call for a pass. */
  burst?: number;
}

export class ReconcileScheduler {
  private paths = new Set<string>();
  private lost = false;
  private due = false;
  private running = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private opts: ReconcileSchedulerOptions) {}

  /** The watcher reported a change of this file. */
  saw(path: string): void {
    this.paths.add(path);
    this.wait();
  }

  /** The watcher failed, or reported a change without saying of what. */
  missed(): void {
    this.lost = true;
    this.wait();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private wait(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.lost || this.paths.size >= (this.opts.burst ?? 20)) this.due = true;
      this.lost = false;
      this.paths.clear();
      void this.pass();
    }, this.opts.quietMs ?? 1000);
  }

  private async pass(): Promise<void> {
    if (this.running) return; // the running pass looks at `due` when it ends
    this.running = true;
    while (this.due && !this.stopped) {
      this.due = false;
      try {
        await this.opts.run();
      } catch (err) {
        console.error("[scrypt] comparing the vault with the index failed:", err);
      }
    }
    this.running = false;
  }
}
