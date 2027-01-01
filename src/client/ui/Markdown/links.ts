// src/client/ui/Markdown/links.ts
//
// Where a link written in a note leads.

/** A note in the vault, with the "#heading" in it if there is one, or a web page. */
export type LinkTarget = { path: string; hash: string } | { url: string };

/** Undoes percent-encoding, or returns the text as it is when that is malformed. */
export function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Resolves a link in the note at `notePath`. Only web pages, markdown files
 * and headings are let through, so null means the link must not be opened.
 */
export function resolveLink(href: string, notePath: string): LinkTarget | null {
  if (/^https?:\/\//i.test(href)) return URL.canParse(href) ? { url: new URL(href).href } : null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;

  const [, rawPath, hash] = /^([^?#]*)(?:\?[^#]*)?(#.*)?$/s.exec(href)!;
  if (!rawPath) return hash ? { path: notePath, hash } : null;
  const isNoteUrl = rawPath.startsWith("/note/");
  if (!isNoteUrl && (rawPath.startsWith("/") || !/\.md$/i.test(rawPath))) return null;

  const path = decode(isNoteUrl ? rawPath.slice("/note/".length) : rawPath);
  const parts = isNoteUrl ? [] : notePath.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.length ? { path: parts.join("/"), hash: hash ?? "" } : null;
}

/** The address of a link target, for an anchor's href. */
export function linkHref(target: LinkTarget): string {
  if ("url" in target) return target.url;
  return "/note/" + target.path.split("/").map(encodeURIComponent).join("/") + target.hash;
}

/** The "#" name of a heading, made the way GitHub makes it. */
export function headingSlug(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}
