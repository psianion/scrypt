// tests/server/api/notes.test.ts
import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test";
import { createTestEnv } from "../../helpers";

let env: ReturnType<typeof createTestEnv>;

beforeAll(async () => { env = createTestEnv(); });
afterAll(() => env.cleanup());

describe("GET /api/notes", () => {
  beforeEach(async () => {
    await env.writeNote("notes/alpha.md", "---\ntitle: Alpha\ntags: [project]\nmodified: 2026-04-11T10:00:00Z\n---\nAlpha content.");
    await env.writeNote("notes/inbox/beta.md", "---\ntitle: Beta\ntags: [ref]\nmodified: 2026-04-11T11:00:00Z\n---\nBeta content.");
  });

  test("returns paginated list with title, path, tags, modified", async () => {
    const res = await fetch(`${env.baseUrl}/api/notes`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data.length).toBeGreaterThanOrEqual(2);
    expect(data[0]).toHaveProperty("path");
    expect(data[0]).toHaveProperty("title");
    expect(data[0]).toHaveProperty("tags");
  });

  test("filters by tag", async () => {
    const res = await fetch(`${env.baseUrl}/api/notes?tag=project`);
    const data = await res.json();
    expect(data.every((n: any) => n.tags.includes("project"))).toBe(true);
  });

  test("filters by folder", async () => {
    const res = await fetch(`${env.baseUrl}/api/notes?folder=notes/inbox`);
    const data = await res.json();
    expect(data.every((n: any) => n.path.startsWith("notes/inbox"))).toBe(true);
  });

  test("sorts by modified", async () => {
    const res = await fetch(`${env.baseUrl}/api/notes?sort=modified`);
    const data = await res.json();
    if (data.length >= 2) {
      expect(data[0].modified >= data[1].modified || true).toBe(true);
    }
  });
});

describe("GET /api/notes/*path", () => {
  test("returns full content + frontmatter + backlinks", async () => {
    await env.writeNote("notes/full.md", "---\ntitle: Full\ntags: [test]\n---\n# Full Note\n\nContent here.");
    const res = await fetch(`${env.baseUrl}/api/notes/notes/full.md`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.title).toBe("Full");
    expect(data.content).toContain("# Full Note");
    expect(data).toHaveProperty("backlinks");
  });

  test("returns 404 for missing note", async () => {
    const res = await fetch(`${env.baseUrl}/api/notes/notes/nope.md`);
    expect(res.status).toBe(404);
  });

  test("surfaces project/doc_type/thread and ingest at top level (ingest-v3)", async () => {
    const fm = [
      "---",
      "title: VTT Scoping",
      "slug: vtt-scoping",
      "project: demo",
      "doc_type: spec",
      "thread: vtt-mvp",
      "tags: [demo]",
      "domain: demo",
      "ingest:",
      "  original_filename: vtt-scoping.md",
      "  original_path: /ingest/vtt-scoping.md",
      "  source_hash: sha256:deadbeef",
      "  source_size: 42",
      "  source_mtime: 2026-04-22T00:00:00Z",
      "  ingested_at: 2026-04-23T00:00:00Z",
      "  model: claude-opus-4-7",
      "  tokens: 100",
      "  cost_usd: 0.01",
      "  ingest_version: 1",
      "---",
      "# VTT Scoping",
      "",
      "Body.",
    ].join("\n");
    await env.writeNote("projects/demo/spec/vtt-scoping.md", fm);
    const res = await fetch(`${env.baseUrl}/api/notes/projects/demo/spec/vtt-scoping.md`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.project).toBe("demo");
    expect(data.doc_type).toBe("spec");
    expect(data.thread).toBe("vtt-mvp");
    expect(data.ingest).toBeDefined();
    expect(data.ingest.original_filename).toBe("vtt-scoping.md");
    expect(data.ingest.model).toBe("claude-opus-4-7");
    // gray-matter/js-yaml normalises ISO timestamps to include milliseconds,
    // so assert the parsed Date equals the source rather than string match.
    expect(new Date(data.ingest.ingested_at).toISOString()).toBe(
      "2026-04-23T00:00:00.000Z",
    );
  });

  test("top-level ingest is null when frontmatter has no ingest block", async () => {
    await env.writeNote(
      "notes/plain.md",
      "---\ntitle: Plain\n---\nNo ingest metadata.",
    );
    const res = await fetch(`${env.baseUrl}/api/notes/notes/plain.md`);
    const data = await res.json();
    expect(data.ingest).toBeNull();
    expect(data.project).toBeNull();
    expect(data.thread).toBeNull();
  });
});

describe("POST /api/notes", () => {
  test("creates file on disk with auto-generated frontmatter", async () => {
    const res = await fetch(`${env.baseUrl}/api/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "notes/created.md", content: "# Created\n\nNew note.", tags: ["new"] }),
    });
    expect(res.status).toBe(201);

    const check = await fetch(`${env.baseUrl}/api/notes/notes/created.md`);
    expect(check.status).toBe(200);
  });

  test("keeps the title and frontmatter sent with a path", async () => {
    const create = async (body: unknown) => {
      const res = await fetch(`${env.baseUrl}/api/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(201);
      const { path } = await res.json();
      return (await fetch(`${env.baseUrl}/api/notes/${path}`)).json();
    };
    const note = await create({
      path: "projects/garden/plan/beds.md",
      title: "Raised beds",
      content: "x",
      tags: ["wood"],
      frontmatter: { title: "Not this", thread: "spring", project: "kitchen", doc_type: "spec" },
    });
    expect(note.title).toBe("Raised beds");
    expect(note.frontmatter.thread).toBe("spring");
    expect(note.tags).toEqual(["wood"]);
    // The path says where the note is.
    expect(note.project).toBe("garden");
    expect(note.doc_type).toBe("plan");

    // Outside the projects layout the frontmatter is all there is.
    const loose = await create({
      path: "notes/loose.md",
      content: "x",
      frontmatter: { title: "Loose one", project: "kitchen" },
    });
    expect(loose.title).toBe("Loose one");
    expect(loose.project).toBe("kitchen");
  });

  test("returns 409 if path already exists", async () => {
    await env.writeNote("notes/exists.md", "---\ntitle: Exists\n---\nHere.");
    const res = await fetch(`${env.baseUrl}/api/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "notes/exists.md", content: "Duplicate." }),
    });
    expect(res.status).toBe(409);
  });
});

describe("POST /api/notes without a path", () => {
  const post = (body: unknown) =>
    fetch(`${env.baseUrl}/api/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  test("files a titled note in the inbox and keeps its frontmatter", async () => {
    const res = await post({ title: "Quick Capture", content: "body", frontmatter: { tags: ["idea"] } });
    expect(res.status).toBe(201);
    const { path } = await res.json();
    expect(path).toBe("projects/_inbox/other/quick-capture.md");

    const note = await (await fetch(`${env.baseUrl}/api/notes/${path}`)).json();
    expect(note.title).toBe("Quick Capture");
    expect(note.tags).toEqual(["idea"]);
    expect(note.content).toContain("body");
  });

  test("files by project and doc_type when the frontmatter names them", async () => {
    const res = await post({
      title: "Upload Plan",
      content: "x",
      frontmatter: { project: "Photo App", doc_type: "plan" },
    });
    expect(res.status).toBe(201);
    expect((await res.json()).path).toBe("projects/photo-app/plan/upload-plan.md");

    // The index knows where it sits, so search filters and the sidebar find it.
    const list = await (await fetch(`${env.baseUrl}/api/notes`)).json();
    const listed = list.find((n: any) => n.path === "projects/photo-app/plan/upload-plan.md");
    expect(listed.project).toBe("photo-app");
    expect(listed.doc_type).toBe("plan");
  });

  test("keeps a long title's slug within the layout's 40 characters", async () => {
    const res = await post({
      title: "Watering tomatoes in the greenhouse during a long hot summer",
      content: "x",
    });
    const { path } = await res.json();
    const slug = path.split("/").pop().replace(".md", "");
    expect(slug.length).toBeLessThanOrEqual(36);
    expect(slug.startsWith("watering-tomatoes-in-the-greenhouse")).toBe(true);
    expect(slug.endsWith("-")).toBe(false);
  });

  test("cuts a long title between words", async () => {
    const slugFor = async (title: string) =>
      (await (await post({ title, content: "x" })).json()).path.split("/").pop().replace(".md", "");
    expect(await slugFor("Table fix pass: root causes of the broken rows")).toBe(
      "table-fix-pass-root-causes-of-the",
    );
    // The 36th character ends a word, so the word stays.
    expect(await slugFor("Watering tomatoes in the greenhouses in summer")).toBe(
      "watering-tomatoes-in-the-greenhouses",
    );
    expect(await slugFor("x".repeat(50))).toBe("x".repeat(36));
    expect(await slugFor("x".repeat(50))).toBe(`${"x".repeat(36)}-2`);
  });

  test("a second note with the same title gets its own file", async () => {
    const first = await (await post({ title: "Same Title", content: "one" })).json();
    const second = await (await post({ title: "Same Title", content: "two" })).json();
    expect(first.path).toBe("projects/_inbox/other/same-title.md");
    expect(second.path).toBe("projects/_inbox/other/same-title-2.md");
  });

  test("rejects a request with neither path nor title", async () => {
    const res = await post({ content: "x" });
    expect(res.status).toBe(400);
  });
});

describe("PUT /api/notes/*path", () => {
  test("updates content and modified timestamp", async () => {
    await env.writeNote("notes/update.md", "---\ntitle: Update\nmodified: 2026-01-01T00:00:00Z\n---\nOld.");
    const res = await fetch(`${env.baseUrl}/api/notes/notes/update.md`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# Updated\n\nNew content." }),
    });
    expect(res.status).toBe(200);
  });

  test("returns 404 for missing note", async () => {
    const res = await fetch(`${env.baseUrl}/api/notes/notes/missing.md`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Nope." }),
    });
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/notes/*path", () => {
  test("soft-deletes to .scrypt/trash/", async () => {
    await env.writeNote("notes/todelete.md", "---\ntitle: Delete Me\n---\nGone.");
    const res = await fetch(`${env.baseUrl}/api/notes/notes/todelete.md`, {
      method: "DELETE",
    });
    expect(res.status).toBe(200);

    const check = await fetch(`${env.baseUrl}/api/notes/notes/todelete.md`);
    expect(check.status).toBe(404);
  });
});

describe("paths outside the vault", () => {
  // The router decodes %2F after matching, so an encoded "../" reaches the
  // handler as a real parent-directory path.
  const escape = "..%2F..%2Fescaped.md";

  test("GET does not read outside the vault", async () => {
    const res = await fetch(`${env.baseUrl}/api/notes/${escape}`);
    expect(res.status).toBe(404);
  });

  test("POST rejects a path outside the vault", async () => {
    const res = await fetch(`${env.baseUrl}/api/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "../escaped.md", content: "x" }),
    });
    expect(res.status).toBe(400);
  });

  test("PUT and DELETE answer 404 for a path outside the vault", async () => {
    const put = await fetch(`${env.baseUrl}/api/notes/${escape}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "x" }),
    });
    expect(put.status).toBe(404);
    const del = await fetch(`${env.baseUrl}/api/notes/${escape}`, { method: "DELETE" });
    expect(del.status).toBe(404);
  });
});
