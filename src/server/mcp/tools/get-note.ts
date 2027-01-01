// src/server/mcp/tools/get-note.ts
import { readFileSync, existsSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import matter from "gray-matter";
import { McpError, MCP_ERROR } from "../errors";
import type { ToolDef } from "../types";

// A whole long note can crowd everything else out of the caller's context,
// so one call returns at most this much body unless it asks for more.
const DEFAULT_MAX_CHARS = 20_000;
const MAX_MAX_CHARS = 200_000;

interface Input {
  path: string;
  /** Section id, slug or heading text: return only that section. */
  section?: string;
  /** First and last body line to return, counted from 0. */
  start_line?: number;
  end_line?: number;
  max_chars?: number;
}

interface EdgeRow {
  source: string;
  target: string;
  tier: string;
  reason: string | null;
}

interface Output {
  path: string;
  frontmatter: Record<string, unknown>;
  body: string;
  /** First and last body line in `body`, counted from 0. */
  lines: [number, number];
  total_lines: number;
  /** True when `body` stops before the requested end. */
  truncated: boolean;
  /** With `truncated`: pass as start_line to read on. */
  next_start_line?: number;
  sections: ReturnType<
    import("../../indexer/sections-repo").SectionsRepo["listByNote"]
  >;
  metadata: ReturnType<
    import("../../indexer/metadata-repo").MetadataRepo["get"]
  >;
  outgoing_edges: EdgeRow[];
  incoming_edges: EdgeRow[];
}

export const getNoteTool: ToolDef<Input, Output> = {
  name: "get_note",
  description:
    "Read a note by vault-relative path. Returns content, frontmatter, sections, metadata, edges. To read part of a note pass `section` (an id, slug or heading from sections[]) or `start_line`/`end_line` (counted from 0 in the body, as in search results). The body is cut at max_chars (default 20000); when `truncated` is true, call again with start_line = next_start_line.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      section: { type: "string", description: "Section id, slug or heading text." },
      start_line: { type: "number" },
      end_line: { type: "number" },
      max_chars: { type: "number", description: "Default 20000, at most 200000." },
    },
    required: ["path"],
  },
  async handler(ctx, input) {
    if (isAbsolute(input.path)) {
      throw new McpError(
        MCP_ERROR.INVALID_PARAMS,
        "path must be vault-relative",
      );
    }
    const vaultAbs = resolve(ctx.vaultDir);
    const abs = resolve(vaultAbs, input.path);
    const rel = relative(vaultAbs, abs);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new McpError(MCP_ERROR.INVALID_PARAMS, "path escapes vault");
    }
    if (!existsSync(abs)) {
      throw new McpError(
        MCP_ERROR.NOT_FOUND,
        `note not found: ${input.path}`,
      );
    }
    const raw = readFileSync(abs, "utf8");
    const parsed = matter(raw, {}); // {}: no shared cache, see parsers.ts
    const sections = ctx.sections.listByNote(input.path);

    const allLines = parsed.content.split("\n");
    const last = allLines.length - 1;
    let from = input.start_line ?? 0;
    let to = input.end_line ?? last;
    if (input.section !== undefined) {
      const wanted = input.section.trim().toLowerCase();
      const section = sections.find(
        (s) =>
          s.id.toLowerCase() === wanted ||
          s.heading_slug.toLowerCase() === wanted ||
          s.heading_text.toLowerCase() === wanted,
      );
      if (!section) {
        throw new McpError(
          MCP_ERROR.INVALID_PARAMS,
          `no section "${input.section}" in ${input.path}; it has: ${sections.map((s) => s.heading_text).join(", ")}`,
        );
      }
      from = section.start_line;
      to = section.end_line;
    }
    from = Math.max(0, Math.min(last, Math.floor(from)));
    to = Math.max(from, Math.min(last, Math.floor(to)));
    const maxChars = Math.max(
      1,
      Math.min(MAX_MAX_CHARS, Math.floor(input.max_chars ?? DEFAULT_MAX_CHARS)),
    );
    // Whole lines while they fit; a single line longer than the cap is cut.
    let end = from;
    let size = allLines[from]!.length;
    while (end < to && size + 1 + allLines[end + 1]!.length <= maxChars) {
      end++;
      size += 1 + allLines[end]!.length;
    }
    const body = allLines.slice(from, end + 1).join("\n").slice(0, maxChars);
    const truncated = end < to || size > maxChars;
    const metadata = ctx.metadata.get(input.path);
    const outgoing = ctx.db
      .query<EdgeRow, [string]>(
        `SELECT source, target, tier, reason
         FROM graph_edges WHERE source = ?`,
      )
      .all(input.path);
    const incoming = ctx.db
      .query<EdgeRow, [string]>(
        `SELECT source, target, tier, reason
         FROM graph_edges WHERE target = ?`,
      )
      .all(input.path);
    return {
      path: input.path,
      frontmatter: parsed.data,
      body,
      lines: [from, end],
      total_lines: allLines.length,
      truncated,
      ...(end < to ? { next_start_line: end + 1 } : {}),
      sections,
      metadata,
      outgoing_edges: outgoing,
      incoming_edges: incoming,
    };
  },
};
