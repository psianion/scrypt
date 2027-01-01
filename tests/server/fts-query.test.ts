// tests/server/fts-query.test.ts
import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { ftsMatch, quoteFtsQuery } from "../../src/server/fts-query";

describe("quoteFtsQuery", () => {
  test("quotes each word", () => {
    expect(quoteFtsQuery("front-end  notes")).toBe('"front-end" "notes"');
  });

  test("doubles embedded quotes", () => {
    expect(quoteFtsQuery('say "hi')).toBe('"say" """hi"');
  });

  test("is empty for blank input", () => {
    expect(quoteFtsQuery("   ")).toBe("");
  });
});

describe("ftsMatch", () => {
  let db: Database;
  const search = (q: string) =>
    ftsMatch(q, (match) =>
      db
        .query<{ title: string }, [string]>(
          "SELECT title FROM docs WHERE docs MATCH ? ORDER BY rank",
        )
        .all(match)
        .map((r) => r.title),
    );

  beforeEach(() => {
    db = new Database(":memory:");
    db.run("CREATE VIRTUAL TABLE docs USING fts5(title, body)");
    const insert = db.query("INSERT INTO docs (title, body) VALUES (?, ?)");
    insert.run("Tooling", "Notes on front-end and the c++ toolchain.");
    insert.run("Release", "What's new in this version?");
    insert.run("Architecture", "Architectural decisions.");
  });
  afterEach(() => db.close());

  test.each([
    ["front-end", "Tooling"],
    ["c++", "Tooling"],
    ["what's new", "Release"],
    ["version?", "Release"],
    ['"architectural', "Architecture"],
  ])("finds notes for punctuated query %p", (query, expected) => {
    expect(search(query)).toContain(expected);
  });

  test("keeps FTS5 operators working", () => {
    expect(search("arch*")).toEqual(["Architecture"]);
    expect(search("toolchain OR decisions").sort()).toEqual([
      "Architecture",
      "Tooling",
    ]);
  });

  test("falls back to any of the words when no note has them all", () => {
    // No note has both "toolchain" and "decisions".
    expect(search("toolchain decisions").sort()).toEqual([
      "Architecture",
      "Tooling",
    ]);
  });

  test("the any-word retry ignores filler words", () => {
    // "in", "this" and "what's" are in the Release note; "gardening" is nowhere.
    expect(search("what is in this gardening")).toEqual([]);
    // Two topic words, one of them present.
    expect(search("how do I pick a toolchain for gardening")).toEqual(["Tooling"]);
  });

  test("keeps requiring every word while some note has them all", () => {
    expect(search("front-end toolchain")).toEqual(["Tooling"]);
  });

  test("does not loosen a query written with operators", () => {
    expect(search("toolchain AND decisions")).toEqual([]);
    expect(search('"toolchain decisions"')).toEqual([]);
  });

  test("returns nothing for blank or punctuation-only input", () => {
    expect(search("   ")).toEqual([]);
    expect(search("???")).toEqual([]);
  });

  test("lets a real database error through", () => {
    db.run("DROP TABLE docs");
    expect(() => search("anything")).toThrow();
  });
});
