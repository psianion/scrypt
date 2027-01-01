// src/server/fts-query.ts
//
// FTS5 reads punctuation in a MATCH string as query syntax: "front-end" is
// a column filter, "what's" an unterminated string, "note?" a syntax error.
// Typed search text hits these all the time, so every MATCH on user input
// goes through ftsMatch.

/**
 * Ranking expression for notes_fts(title, content, path, summary, entities,
 * themes, edge_reasons). A word in the title or in the curated summary,
 * entities and themes counts for more than the same word in the body.
 * Lower is better, as with plain bm25().
 */
export const NOTES_FTS_RANK = "bm25(notes_fts, 8.0, 1.0, 0.5, 3.0, 2.0, 2.0, 0.5)";

/**
 * The query as literal words, each one quoted. All of them are required by
 * default; pass " OR " to require any one.
 */
export function quoteFtsQuery(query: string, joiner = " "): string {
  return query
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `"${word.replaceAll('"', '""')}"`)
    .join(joiner);
}

// Quotes, grouping, prefix and column syntax, and the boolean keywords.
const FTS_OPERATORS = /["()*:^]|\b(?:AND|OR|NOT|NEAR)\b/;

// Words that say nothing about the topic. Asking for any one of them would
// match most of the vault, so the any-word retry leaves them out.
const FILLER_WORDS = new Set(
  (
    "a an and are as at be but by can did do does for from had has have how i if in into is it its " +
    "me my of on or our so than that the their them then there these they this to was we were " +
    "what when where which who why will with would you your " +
    "about all also any could does get just make need not should some want"
  ).split(" "),
);

/** The query's words that say something about its topic, as typed. */
export function topicWords(query: string): string[] {
  return query
    .split(/\s+/)
    .filter((w) => w.length > 2 && !FILLER_WORDS.has(w.toLowerCase()));
}

/** The query's topic words, quoted and joined with OR; "" when fewer than two. */
function anyTopicWord(query: string): string {
  const words = topicWords(query);
  return words.length > 1 ? quoteFtsQuery(words.join(" "), " OR ") : "";
}

/**
 * Runs `run` with the query as typed, so FTS5 operators (`arch*`, `a OR b`,
 * `"exact phrase"`) keep working. When FTS5 rejects it, runs it again as
 * literal words. An error from that second run is a real one and propagates.
 *
 * When no note has every word of a plain multi-word query, runs it once more
 * asking for any of its topic words; bm25 then puts the notes with the most
 * of them first. A query written with operators is never loosened.
 * `onLoosened` is called when the rows come from that last run.
 */
export function ftsMatch<T>(query: string, run: (match: string) => T[], onLoosened?: () => void): T[] {
  let rows: T[];
  try {
    rows = run(query);
  } catch {
    const literal = quoteFtsQuery(query);
    rows = literal ? run(literal) : [];
  }
  if (rows.length > 0 || FTS_OPERATORS.test(query)) return rows;
  const anyWord = anyTopicWord(query);
  if (!anyWord) return rows;
  onLoosened?.();
  return run(anyWord);
}
