// tests/server/embeddings/http-engine.test.ts
//
// HttpEmbeddingEngine against a stand-in for a `/v1/embeddings` embedding
// server, plus the env switch that selects it.
import { test, expect, describe, beforeAll, afterAll, beforeEach } from "bun:test";
import { HttpEmbeddingEngine } from "../../../src/server/embeddings/http-engine";
import { EmbeddingEngine } from "../../../src/server/embeddings/engine";
import { createEngine } from "../../../src/server/embeddings/create-engine";

interface SeenRequest {
  path: string;
  body: { model: string; input: string[] };
}

let server: ReturnType<typeof Bun.serve>;
let url: string;
let seen: SeenRequest[];
let failWith: number | null;
/** Inputs longer than this are refused the way llama.cpp refuses them. */
let maxChars: number;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = (await req.json()) as SeenRequest["body"];
      seen.push({ path: new URL(req.url).pathname, body });
      if (failWith) return new Response("model not loaded", { status: failWith });
      if (body.input.some((text) => text.length > maxChars)) {
        return Response.json(
          { error: { code: 400, message: "request (3133 tokens) exceeds the available context size (2048 tokens), try increasing it" } },
          { status: 400 },
        );
      }
      // One vector per input, [length, 0, 1], returned in reverse order so
      // the engine has to restore input order from `index`.
      const data = body.input
        .map((text, index) => ({ index, embedding: [text.length, 0, 1] }))
        .reverse();
      return Response.json({ data });
    },
  });
  url = `http://127.0.0.1:${server.port}/v1`;
});
afterAll(() => server.stop(true));
beforeEach(() => {
  seen = [];
  failWith = null;
  maxChars = Infinity;
});

function engine(over: Partial<ConstructorParameters<typeof HttpEmbeddingEngine>[0]> = {}) {
  return new HttpEmbeddingEngine({
    url,
    model: "test-embed",
    batchSize: 2,
    timeoutMs: 5000,
    ...over,
  });
}

describe("HttpEmbeddingEngine", () => {
  test("embedBatch([]) makes no request", async () => {
    expect(await engine().embedBatch([])).toEqual([]);
    expect(seen).toEqual([]);
  });

  test("posts batches to <url>/embeddings and returns unit vectors in input order", async () => {
    const vectors = await engine({ url: `${url}/` }).embedBatch(["a", "bbb", "cc"]);

    expect(seen.map((r) => r.path)).toEqual(["/v1/embeddings", "/v1/embeddings"]);
    expect(seen.map((r) => r.body.input)).toEqual([["a", "bbb"], ["cc"]]);
    expect(seen[0].body.model).toBe("test-embed");

    expect(vectors.length).toBe(3);
    // [len, 0, 1] normalised: first component is len / sqrt(len^2 + 1).
    [1, 3, 2].forEach((len, i) => {
      expect(vectors[i][0]).toBeCloseTo(len / Math.sqrt(len * len + 1), 5);
      expect(Math.hypot(...vectors[i])).toBeCloseTo(1, 5);
    });
  });

  test("puts the query prefix on queries only", async () => {
    const eng = engine({ queryPrefix: "Instruct: find notes\nQuery:" });
    await eng.embedBatch(["what is fts5"], "query");
    await eng.embedBatch(["a note body"], "document");
    await eng.embedBatch(["default kind"]);

    expect(seen.map((r) => r.body.input[0])).toEqual([
      "Instruct: find notes\nQuery:what is fts5",
      "a note body",
      "default kind",
    ]);
  });

  test("embeds a text that is too long in parts, and the rest of its batch as usual", async () => {
    maxChars = 10;
    const vectors = await engine().embedBatch(["short", "😀".repeat(9)]);

    expect(vectors).toHaveLength(2);
    expect(vectors[0][0]).toBeCloseTo(5 / Math.sqrt(26), 5);
    expect(Math.hypot(...vectors[1])).toBeCloseTo(1, 5);
    const parts = seen.flatMap((r) => r.body.input).filter((t) => t !== "short" && t.length <= maxChars);
    expect(parts.join("")).toBe("😀".repeat(9));
    expect(parts.every((t) => t.isWellFormed())).toBe(true);
  });

  test("gives up when even one character is refused as too long", async () => {
    maxChars = 0;
    await expect(engine().embedBatch(["😀ab"])).rejects.toThrow(/400.*context size/);
  });

  test("throws with the status and body when the server refuses", async () => {
    failWith = 503;
    await expect(engine().embedBatch(["x"])).rejects.toThrow(/503.*model not loaded/);
  });

  test("throws when the server is not running", async () => {
    const down = engine({ url: "http://127.0.0.1:1/v1" });
    await expect(down.embedBatch(["x"])).rejects.toThrow();
  });
});

describe("createEngine", () => {
  const opts = { model: "some-model", batchSize: 8, cacheDir: "unused" };

  test("uses the in-process engine when SCRYPT_EMBED_URL is unset", () => {
    expect(createEngine(opts, {})).toBeInstanceOf(EmbeddingEngine);
  });

  test("uses the embedding server when SCRYPT_EMBED_URL is set", async () => {
    const eng = createEngine(opts, {
      SCRYPT_EMBED_URL: url,
      SCRYPT_EMBED_MODEL: "some-model",
      SCRYPT_EMBED_QUERY_PREFIX: "Instruct: find notes\\nQuery:",
    });
    expect(eng).toBeInstanceOf(HttpEmbeddingEngine);
    expect(eng.model).toBe("some-model");

    await eng.embedBatch(["q"], "query");
    expect(seen[0].body.input[0]).toBe("Instruct: find notes\nQuery:q");
  });

  test("refuses SCRYPT_EMBED_URL without an explicit SCRYPT_EMBED_MODEL", () => {
    expect(() => createEngine(opts, { SCRYPT_EMBED_URL: url })).toThrow(
      /SCRYPT_EMBED_MODEL/,
    );
  });
});
