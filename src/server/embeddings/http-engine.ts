// src/server/embeddings/http-engine.ts
//
// Embeds through a `/v1/embeddings`-style HTTP endpoint instead of the
// in-process model: llama.cpp's `llama-server --embedding`, Ollama, or any
// server that speaks the same API. The model lives in that server, so this
// engine holds no weights and has nothing to prewarm.
import type { EmbedKind, EngineLike } from "./service";

interface HttpEngineOptions {
  /** Base URL up to and including the API version, e.g. http://127.0.0.1:8081/v1 */
  url: string;
  model: string;
  batchSize: number;
  /** Prepended to search queries only; instruction-tuned models need one. */
  queryPrefix?: string;
  timeoutMs: number;
}

interface EmbeddingsResponse {
  data: { index: number; embedding: number[] }[];
}

/** How embedding servers say that an input has more tokens than the model takes. */
const TOO_LONG = /context (size|length)|too large to process/i;

/** Text past this is left out of an input that has to be split; it could be a pasted file. */
const MAX_SPLIT_CHARS = 60_000;

function normalize(v: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < v.length; i++) sumSq += v[i] * v[i];
  const norm = Math.sqrt(sumSq) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

export class HttpEmbeddingEngine implements EngineLike {
  private readonly endpoint: string;

  constructor(private readonly opts: HttpEngineOptions) {
    this.endpoint = `${opts.url.replace(/\/+$/, "")}/embeddings`;
  }

  get model(): string {
    return this.opts.model;
  }
  get batchSize(): number {
    return this.opts.batchSize;
  }

  async embedBatch(
    texts: string[],
    kind: EmbedKind = "document",
  ): Promise<Float32Array[]> {
    const prefix = kind === "query" ? (this.opts.queryPrefix ?? "") : "";
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += this.opts.batchSize) {
      out.push(...(await this.request(texts.slice(i, i + this.opts.batchSize), prefix)));
    }
    return out;
  }

  private async request(texts: string[], prefix: string): Promise<Float32Array[]> {
    const res = await fetch(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.opts.model,
        input: texts.map((t) => prefix + t),
      }),
      signal: AbortSignal.timeout(this.opts.timeoutMs),
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200);
      if (TOO_LONG.test(detail)) {
        if (texts.length > 1) {
          const out: Float32Array[] = [];
          for (const text of texts) out.push(...(await this.request([text], prefix)));
          return out;
        }
        // Whole characters, so no emoji is cut in two.
        const chars = [...texts[0].slice(0, MAX_SPLIT_CHARS).toWellFormed()];
        if (chars.length > 1) return [await this.embedInHalves(chars, prefix)];
      }
      throw new Error(
        `embedding server ${this.endpoint} answered ${res.status}: ${detail}`,
      );
    }
    const { data } = (await res.json()) as EmbeddingsResponse;
    if (data.length !== texts.length) {
      throw new Error(
        `embedding server returned ${data.length} vectors for ${texts.length} inputs`,
      );
    }
    // The server's own normalisation is a setting we cannot see; search
    // scores by dot product, so make the vectors unit length here.
    data.sort((a, b) => a.index - b.index);
    return data.map((row) => normalize(new Float32Array(row.embedding)));
  }

  /**
   * One vector for a text that is too long for the model: the mean of its halves. Chunks are
   * sized by words, and text without spaces (Japanese, base64) has far more tokens than words.
   */
  private async embedInHalves(chars: string[], prefix: string): Promise<Float32Array> {
    const mid = Math.ceil(chars.length / 2);
    const [a] = await this.request([chars.slice(0, mid).join("")], prefix);
    const [b] = await this.request([chars.slice(mid).join("")], prefix);
    return normalize(a.map((x, i) => x + b[i]));
  }
}
