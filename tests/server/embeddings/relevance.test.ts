// tests/server/embeddings/relevance.test.ts
import { test, expect } from "bun:test";
import { queryFloor, semanticFloor } from "../../../src/server/embeddings/relevance";

test("uses the call site's default when the setting is absent or not a number", () => {
  expect(semanticFloor(0.3, {})).toBe(0.3);
  expect(semanticFloor(0.45, { SCRYPT_SEMANTIC_MIN_SCORE: "" })).toBe(0.45);
  expect(semanticFloor(0.3, { SCRYPT_SEMANTIC_MIN_SCORE: "high" })).toBe(0.3);
});

test("the setting overrides every default", () => {
  expect(semanticFloor(0.3, { SCRYPT_SEMANTIC_MIN_SCORE: "0.25" })).toBe(0.25);
  expect(semanticFloor(0.45, { SCRYPT_SEMANTIC_MIN_SCORE: "0.25" })).toBe(0.25);
});

test("a typed query has a higher floor with a model whose unrelated scores run higher", () => {
  expect(queryFloor("Xenova/bge-small-en-v1.5", {})).toBe(0.3);
  expect(queryFloor("qwen3-embedding-0.6b", {})).toBe(0.48);
  expect(queryFloor("qwen3-embedding-0.6b", { SCRYPT_SEMANTIC_MIN_SCORE: "0.2" })).toBe(0.2);
});
