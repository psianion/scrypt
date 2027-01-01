import { describe, test, expect } from "bun:test";
import { headingSlug, linkHref, resolveLink } from "@/client/ui/Markdown/links";

const from = "projects/dnd/plan/a.md";

describe("resolveLink", () => {
  test.each([
    ["b.md", { path: "projects/dnd/plan/b.md", hash: "" }],
    ["./b.md", { path: "projects/dnd/plan/b.md", hash: "" }],
    ["../review/x.md#heading", { path: "projects/dnd/review/x.md", hash: "#heading" }],
    ["my%20note.md", { path: "projects/dnd/plan/my note.md", hash: "" }],
    ["100%.md", { path: "projects/dnd/plan/100%.md", hash: "" }],
    ["../../../../../../etc/x.md", { path: "etc/x.md", hash: "" }],
    ["..%2f..%2fx.md", { path: "projects/x.md", hash: "" }],
    ["/note/projects/dnd/spec/s.md#a", { path: "projects/dnd/spec/s.md", hash: "#a" }],
    ["#here", { path: from, hash: "#here" }],
    ["https://example.com/a?b#c", { url: "https://example.com/a?b#c" }],
    ["HTTP://example.com", { url: "http://example.com/" }],
  ])("%s", (href, target) => {
    expect(resolveLink(href, from)).toEqual(target);
  });

  test.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)//x.md",
    "java\nscript:alert(1)",
    " javascript:alert(1)",
    "data:text/html,x.md",
    "file:///c:/x.md",
    "vbscript:x",
    "mailto:a@example.com",
    "obsidian://open?file=x.md",
    "//example.com/x.md",
    "https://",
    "photo.png",
    "/journal",
    "/note/",
    "",
  ])("opens nothing for %j", (href) => {
    expect(resolveLink(href, from)).toBeNull();
  });
});

test("linkHref gives an address that resolves to the same place", () => {
  const target = { path: "a b/50%#1.md", hash: "#x" };
  expect(linkHref(target)).toBe("/note/a%20b/50%25%231.md#x");
  expect(resolveLink(linkHref(target), from)).toEqual(target);
});

test("headingSlug follows GitHub", () => {
  expect(headingSlug("1. Decisions & `code` **Bold**")).toBe("1-decisions--code-bold");
  expect(headingSlug("See [the plan](plan.md), snake_case")).toBe("see-the-plan-snake_case");
});
