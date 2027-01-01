// src/server/embeddings/relevance.ts
//
// Cosine score below which a chunk does not count as a match for a query.
// Where "unrelated" ends depends on the embedding model, so one setting,
// SCRYPT_SEMANTIC_MIN_SCORE, overrides every call site's default.
export function semanticFloor(
  fallback: number,
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.SCRYPT_SEMANTIC_MIN_SCORE;
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : fallback;
}

/**
 * The default floor for a typed query. With qwen3-embedding, clearly unrelated
 * notes score up to about 0.45 and the note with the answer 0.5 or more.
 */
export function queryFloor(model: string, env: Record<string, string | undefined> = process.env): number {
  return semanticFloor(/qwen3-embedding/i.test(model) ? 0.48 : 0.3, env);
}
