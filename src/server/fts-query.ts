// src/server/fts-query.ts
//
// FTS5 reads punctuation in a MATCH string as query syntax: "front-end" is
// a column filter, "what's" an unterminated string, "note?" a syntax error.
// Typed search text hits these all the time, so every MATCH on user input
// goes through ftsMatch.

/** The query as literal words: each one quoted, all of them required. */
export function quoteFtsQuery(query: string): string {
  return query
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `"${word.replaceAll('"', '""')}"`)
    .join(" ");
}

/**
 * Runs `run` with the query as typed, so FTS5 operators (`arch*`, `a OR b`,
 * `"exact phrase"`) keep working. When FTS5 rejects it, runs it again as
 * literal words. An error from that second run is a real one and propagates.
 */
export function ftsMatch<T>(query: string, run: (match: string) => T[]): T[] {
  try {
    return run(query);
  } catch {
    const literal = quoteFtsQuery(query);
    return literal ? run(literal) : [];
  }
}
