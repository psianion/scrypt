// src/server/embeddings/create-engine.ts
//
// Picks the embedding engine for this process. The in-process model is the
// default; SCRYPT_EMBED_URL switches to an embedding server.
import { EmbeddingEngine } from "./engine";
import { HttpEmbeddingEngine } from "./http-engine";
import type { EngineLike } from "./service";

interface CreateEngineOptions {
  model: string;
  batchSize: number;
  cacheDir: string;
}

export function createEngine(
  opts: CreateEngineOptions,
  env: Record<string, string | undefined> = process.env,
): EngineLike {
  const url = env.SCRYPT_EMBED_URL;
  if (!url) return new EmbeddingEngine(opts);

  // Stored vectors are keyed by model name. Left unset, the name would stay
  // the in-process default and the server's vectors would be filed with, and
  // searched against, vectors of another model and size.
  if (!env.SCRYPT_EMBED_MODEL) {
    throw new Error(
      "SCRYPT_EMBED_URL is set but SCRYPT_EMBED_MODEL is not: name the model the embedding server runs",
    );
  }
  return new HttpEmbeddingEngine({
    url,
    model: opts.model,
    batchSize: opts.batchSize,
    // .env files keep the value on one line, so "\n" is written literally.
    queryPrefix: env.SCRYPT_EMBED_QUERY_PREFIX?.replaceAll("\\n", "\n"),
    timeoutMs: Number(env.SCRYPT_EMBED_TIMEOUT_MS ?? 300_000),
  });
}
