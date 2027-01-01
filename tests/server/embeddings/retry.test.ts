// tests/server/embeddings/retry.test.ts
import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EmbedRetryQueue } from "../../../src/server/embeddings/retry";

let vaultDir: string;
let queue: EmbedRetryQueue | null = null;
beforeEach(() => {
  vaultDir = mkdtempSync(join(tmpdir(), "embed-retry-"));
});
afterEach(() => {
  queue?.stop();
  queue = null;
  rmSync(vaultDir, { recursive: true, force: true });
});

const settled = async (until: () => boolean) => {
  for (let i = 0; i < 200 && !until(); i++) await Bun.sleep(5);
};

test("tries a failed note again until it goes through", async () => {
  writeFileSync(join(vaultDir, "a.md"), "# A\n\nbody");
  const attempts: string[] = [];
  let failuresLeft = 2;
  queue = new EmbedRetryQueue({
    vaultDir,
    client: {
      async embedNote(parsed: { notePath: string }) {
        attempts.push(parsed.notePath);
        if (failuresLeft-- > 0) throw new Error("model unreachable");
        return { chunks_total: 1, chunks_embedded: 1, embed_ms: 0 };
      },
    } as any,
    log: () => {},
    minDelayMs: 5,
    maxDelayMs: 20,
  });
  queue.add("a.md");
  queue.add("a.md"); // the same note waits once
  expect(queue.size).toBe(1);
  expect([...queue.paths]).toEqual(["a.md"]);

  await settled(() => queue!.size === 0);
  expect(queue.size).toBe(0);
  expect(attempts).toEqual(["a.md", "a.md", "a.md"]);
});

test("forgets a note that was deleted while it waited", async () => {
  let calls = 0;
  queue = new EmbedRetryQueue({
    vaultDir,
    client: { async embedNote() { calls++; return {}; } } as any,
    log: () => {},
    minDelayMs: 5,
  });
  queue.add("never-existed.md");
  await settled(() => queue!.size === 0);
  expect(queue.size).toBe(0);
  expect(calls).toBe(0);
});

test("stop ends the retries", async () => {
  writeFileSync(join(vaultDir, "a.md"), "# A\n\nbody");
  let calls = 0;
  queue = new EmbedRetryQueue({
    vaultDir,
    client: { async embedNote() { calls++; throw new Error("down"); } } as any,
    log: () => {},
    minDelayMs: 5,
  });
  queue.add("a.md");
  queue.stop();
  await Bun.sleep(40);
  expect(calls).toBe(0);
});
