// src/server/mcp/idempotency.ts
//
// mcp_dedup-backed idempotency for MCP write tools. Every write tool
// accepts a caller-supplied `client_tag`; the first call executes and
// caches its response, later calls with the same tag return the cached
// response verbatim. Reusing a tag with a different tool is a caller
// bug and surfaces as MCP_ERROR.IDEMPOTENCY_MISMATCH.
import type { Database } from "bun:sqlite";
import { McpError, MCP_ERROR } from "./errors";

export class Idempotency {
  /** Calls that have not finished yet, by client_tag. */
  private running = new Map<string, { tool: string; result: Promise<unknown> }>();

  constructor(private db: Database) {}

  async runCached<T>(
    tool: string,
    clientTag: string,
    exec: () => Promise<T>,
  ): Promise<T> {
    // The same call sent again before the first one is done shares its result.
    const running = this.running.get(clientTag);
    if (running) {
      this.assertSameTool(clientTag, running.tool, tool);
      return running.result as Promise<T>;
    }

    const existing = this.db
      .query<{ tool: string; response: string }, [string]>(
        `SELECT tool, response FROM mcp_dedup WHERE client_tag = ?`,
      )
      .get(clientTag);

    if (existing) {
      this.assertSameTool(clientTag, existing.tool, tool);
      return JSON.parse(existing.response) as T;
    }

    const result = this.execAndStore(tool, clientTag, exec).finally(() =>
      this.running.delete(clientTag),
    );
    this.running.set(clientTag, { tool, result });
    return result;
  }

  private async execAndStore<T>(
    tool: string,
    clientTag: string,
    exec: () => Promise<T>,
  ): Promise<T> {
    const result = await exec();
    this.db
      .query(
        `INSERT INTO mcp_dedup (client_tag, tool, response, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(clientTag, tool, JSON.stringify(result), Date.now());
    return result;
  }

  private assertSameTool(clientTag: string, existing: string, attempted: string): void {
    if (existing === attempted) return;
    throw new McpError(
      MCP_ERROR.IDEMPOTENCY_MISMATCH,
      `client_tag ${clientTag} already used for tool ${existing}`,
      { existing_tool: existing, attempted_tool: attempted },
    );
  }

  sweepExpired(maxAgeMs: number): number {
    const cutoff = Date.now() - maxAgeMs;
    const res = this.db
      .query(`DELETE FROM mcp_dedup WHERE created_at < ?`)
      .run(cutoff);
    return res.changes;
  }
}
