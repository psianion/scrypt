import { describe, test, expect, afterEach } from "bun:test";
import { render, cleanup } from "@testing-library/react";
import { Markdown } from "@/client/ui/Markdown";

afterEach(cleanup);

describe("Markdown", () => {
  test("renders headings, lists, fenced code and tables as elements", () => {
    const source = [
      "# Title",
      "",
      "## Section",
      "",
      "- one",
      "- two",
      "",
      "1. first",
      "",
      "```",
      "restic snapshots",
      "```",
      "",
      "| What | Where |",
      "| --- | --- |",
      "| Photos | NAS |",
      "",
      "> quoted",
      "",
      "~~gone~~",
    ].join("\n");
    const { container } = render(<Markdown source={source} className="extra" />);
    const root = container.firstElementChild!;
    expect(root.className).toBe("markdown extra");
    expect(root.querySelector("h1")!.textContent).toBe("Title");
    expect(root.querySelector("h2")!.textContent).toBe("Section");
    expect(root.querySelectorAll("ul > li").length).toBe(2);
    expect(root.querySelector("ol > li")!.textContent).toBe("first");
    expect(root.querySelector("pre > code")!.textContent).toBe("restic snapshots\n");
    expect(root.querySelector("table th")!.textContent).toBe("What");
    expect(root.querySelector("table td")!.textContent).toBe("Photos");
    expect(root.querySelector("blockquote")!.textContent).toContain("quoted");
    expect(root.querySelector("s")!.textContent).toBe("gone");
  });

  test("renders task list items as disabled checkboxes", () => {
    const { container } = render(<Markdown source={"- [ ] open\n- [x] done\n- plain"} />);
    const boxes = container.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect(boxes.length).toBe(2);
    expect(boxes[0].disabled).toBe(true);
    expect(boxes[0].checked).toBe(false);
    expect(boxes[1].disabled).toBe(true);
    expect(boxes[1].checked).toBe(true);
    const items = container.querySelectorAll("li");
    expect(items[0].textContent).toBe("open");
    expect(items[0].className).toBe("md-task");
    expect(items[2].className).toBe("");
  });

  test("turns wikilinks into search links", () => {
    const { container } = render(<Markdown source="See [[Target|label]] and [[Why checksums]]." />);
    const links = container.querySelectorAll("a.md-wikilink");
    expect(links.length).toBe(2);
    expect(links[0].getAttribute("href")).toBe("/search?q=Target");
    expect(links[0].textContent).toBe("label");
    expect(links[1].getAttribute("href")).toBe("/search?q=Why%20checksums");
    expect(links[1].textContent).toBe("Why checksums");
    expect(links[0].hasAttribute("target")).toBe(false);
  });

  test("opens links to another origin in a new tab, and no others", () => {
    const { container } = render(
      <Markdown source="[out](https://example.com/page) [rel](./other.md) https://example.org" />,
    );
    const [out, rel, auto] = Array.from(container.querySelectorAll("a"));
    expect(out.getAttribute("target")).toBe("_blank");
    expect(out.getAttribute("rel")).toBe("noopener noreferrer");
    expect(rel.hasAttribute("target")).toBe(false);
    expect(rel.hasAttribute("rel")).toBe(false);
    expect(auto.getAttribute("href")).toBe("https://example.org");
    expect(auto.getAttribute("target")).toBe("_blank");
  });

  test("leaves bare file names as text", () => {
    const { container } = render(<Markdown source="See README.md and docs/plan.md." />);
    expect(container.querySelector("a")).toBeNull();
  });

  test("resolves links from the note the text comes from", () => {
    const source =
      "[a](b.md) [b](../spec/c%20d.md#top) [c](#here) [d](https://example.com/x) [e](/note/n/f.md) [[Wiki]] [f](photo.png) [g](mailto:a@b.c)";
    const { container } = render(<Markdown source={source} notePath="projects/dnd/plan/a.md" />);
    expect(Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"))).toEqual([
      "/note/projects/dnd/plan/b.md",
      "/note/projects/dnd/spec/c%20d.md#top",
      "/note/projects/dnd/plan/a.md#here",
      "https://example.com/x",
      "/note/n/f.md",
      "/search?q=Wiki",
      null,
      null,
    ]);
  });

  test("shows HTML in the source as text", () => {
    const source = "<script>alert(1)</script>\n\nbefore <img src=x onerror=alert(1)> after";
    const { container } = render(<Markdown source={source} />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});
