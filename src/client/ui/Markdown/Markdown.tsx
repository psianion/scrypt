import { useMemo } from "react";
import MarkdownIt from "markdown-it";
import { linkHref, resolveLink } from "./links";
import "./Markdown.css";

export interface MarkdownProps {
  source: string;
  className?: string;
  /** Path of the note the text comes from, which its relative links start at. */
  notePath?: string;
}

// html: false makes HTML written in a note come out as visible text instead
// of markup, so pasted text cannot run scripts or add elements.
const md = new MarkdownIt({ html: false, linkify: true });
// Only full addresses become links. ".md" is also a country domain, so without
// this a bare file name such as README.md would link to a website.
md.linkify.set({ fuzzyLink: false });

const WIKILINK = /\[\[([^[\]|\n]+)(?:\|([^[\]\n]+))?\]\]/y;

// [[Target]] and [[Target|label]] link to a search for the target.
md.inline.ruler.before("link", "wikilink", (state, silent) => {
  WIKILINK.lastIndex = state.pos;
  const match = WIKILINK.exec(state.src);
  if (!match || state.pos + match[0].length > state.posMax) return false;
  if (!silent) {
    const target = match[1].trim();
    const open = state.push("link_open", "a", 1);
    open.attrSet("href", "/search?q=" + encodeURIComponent(target));
    open.attrSet("class", "md-wikilink");
    state.push("text", "", 0).content = (match[2] ?? target).trim();
    state.push("link_close", "a", -1);
  }
  state.pos += match[0].length;
  return true;
});

// A list item that starts with "[ ]" or "[x]" gets a disabled checkbox in
// place of those characters.
md.core.ruler.push("task-list", (state) => {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    if (
      tokens[i].type !== "inline" ||
      tokens[i - 1].type !== "paragraph_open" ||
      tokens[i - 2].type !== "list_item_open"
    ) continue;
    const text = tokens[i].children?.[0];
    const match = text?.type === "text" ? /^\[([ xX])\](?: |$)/.exec(text.content) : null;
    if (!text || !match) continue;
    text.content = text.content.slice(match[0].length);
    const box = new state.Token("html_inline", "", 0);
    box.content = `<input type="checkbox" disabled${match[1] === " " ? "" : " checked"}>`;
    tokens[i].children!.unshift(box);
    tokens[i - 2].attrJoin("class", "md-task");
  }
});

function isOtherOrigin(href: string): boolean {
  try {
    const url = new URL(href, window.location.href);
    return /^https?:$/.test(url.protocol) && url.origin !== window.location.origin;
  } catch {
    return false;
  }
}

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  if (typeof env?.notePath === "string" && token.attrGet("class") !== "md-wikilink") {
    const target = resolveLink(String(token.attrGet("href")), env.notePath);
    // A link that leads nowhere keeps its text but cannot be followed.
    if (!target) token.attrs = null;
    else token.attrSet("href", linkHref(target));
  }
  if (isOtherOrigin(String(token.attrGet("href")))) {
    token.attrSet("target", "_blank");
    token.attrSet("rel", "noopener noreferrer");
  }
  return self.renderToken(tokens, idx, options);
};

export function renderMarkdown(source: string, notePath?: string): string {
  return md.render(source, { notePath });
}

export function Markdown({ source, className, notePath }: MarkdownProps) {
  const html = useMemo(() => renderMarkdown(source, notePath), [source, notePath]);
  return (
    <div
      className={["markdown", className].filter(Boolean).join(" ")}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
