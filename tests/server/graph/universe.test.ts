// tests/server/graph/universe.test.ts
//
// The sky layout: projects become galaxies, notes are grouped into
// constellations by the direction of their vectors and placed accordingly.
import { test, expect, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { initSchema } from "../../../src/server/db";
import { ChunkEmbeddingsRepo } from "../../../src/server/embeddings/chunks-repo";
import { buildUniverse, layoutUniverse, universeFor, type UniverseNote } from "../../../src/server/graph/universe";

// A unit vector near axis `axis` of an 8-dimensional space, nudged by `i`.
function near(axis: number, i: number): Float32Array {
  const v = new Float32Array(8);
  v[axis] = 1;
  v[(axis + 1 + (i % 3)) % 8] = 0.08 + 0.02 * i;
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  return v.map((x) => x / n);
}

function note(path: string, project: string | null, vector: Float32Array | null, labels: string[] = [], title = path): UniverseNote {
  return { path, title, project, doc_type: "research", modified: null, labels, vector };
}

// Two topics in one project, and a second project about something else.
function sample(): UniverseNote[] {
  const notes: UniverseNote[] = [];
  for (let i = 0; i < 6; i++) notes.push(note(`projects/homelab/research/backup-${i}.md`, "homelab", near(0, i), ["backups"]));
  for (let i = 0; i < 6; i++) notes.push(note(`projects/homelab/research/network-${i}.md`, "homelab", near(3, i), ["networking"]));
  for (let i = 0; i < 5; i++) notes.push(note(`projects/garden/research/soil-${i}.md`, "garden", near(6, i), ["soil"]));
  return notes;
}

// Six projects of different sizes, each about something else.
function six(): UniverseNote[] {
  const notes: UniverseNote[] = [];
  [3, 5, 8, 12, 18, 24].forEach((count, p) => {
    for (let i = 0; i < count; i++) notes.push(note(`projects/p${p}/research/n-${i}.md`, `p${p}`, near(p, i)));
  });
  return notes;
}

// A project of 90 notes about five topics, many of them nearly alike.
function big(): UniverseNote[] {
  return Array.from({ length: 90 }, (_, i) => note(`projects/big/research/n-${i}.md`, "big", near(i % 5, i % 7)));
}

const dist = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

describe("layoutUniverse", () => {
  test("gives the same sky for the same notes, whatever order they arrive in", () => {
    const a = layoutUniverse(sample(), [], "m");
    const b = layoutUniverse(sample().reverse(), [], "m");
    expect(b).toEqual(a);
  });

  test("makes one galaxy per project, far enough apart not to overlap", () => {
    const sky = layoutUniverse(sample(), [], "m");
    expect(sky.galaxies.map((g) => g.project)).toEqual(["garden", "homelab"]);
    expect(sky.galaxies.map((g) => g.count)).toEqual([5, 12]);
    const [g, h] = sky.galaxies;
    expect(dist(g!, h!)).toBeGreaterThanOrEqual((g!.radius + h!.radius) * 0.9);
  });

  test("makes a galaxy wide enough for all its stars, and never tiny", () => {
    const sky = layoutUniverse([...six(), ...big()], [], "m");
    for (const g of sky.galaxies) {
      for (const s of sky.stars.filter((s) => s.project === g.project)) {
        expect(dist(s, g)).toBeLessThanOrEqual(g.radius + 1);
      }
    }
    const radius = (project: string) => sky.galaxies.find((g) => g.project === project)!.radius;
    expect(radius("p0")).toBe(90);
    expect(radius("big")).toBeGreaterThan(radius("p5"));
  });

  test("keeps stars apart in a big project, even notes that read almost the same", () => {
    const { stars } = layoutUniverse(big(), [], "m");
    const gaps = stars.map((a) => Math.min(...stars.filter((b) => b !== a).map((b) => dist(a, b))));
    expect(Math.min(...gaps)).toBeGreaterThan(8);
  });

  test("gives a big project many constellations, none of them one or two odd notes", () => {
    const notes = big();
    // Two notes unlike everything else used to take a constellation each.
    notes.push(note("projects/big/research/odd-1.md", "big", near(7, 0)), note("projects/big/research/odd-2.md", "big", near(6, 1)));
    const sky = layoutUniverse(notes, [], "m");
    const counts = sky.constellations.map((c) => sky.stars.filter((s) => s.constellation === c.id).length);
    expect(counts.length).toBeGreaterThanOrEqual(5);
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(3);
    expect(counts.reduce((s, c) => s + c, 0)).toBe(notes.length);
  });

  test("sizes a star by how many notes it is linked to, in either direction, each counted once", () => {
    const at = (n: number) => `projects/homelab/research/backup-${n}.md`;
    const sky = layoutUniverse(sample(), [
      { source: at(0), target: at(1) }, { source: at(1), target: at(0) },
      { source: at(0), target: at(2) }, { source: at(3), target: at(0) },
      { source: "projects/homelab/_index.md", target: at(4) }, { source: at(4), target: at(4) },
    ], "m");
    const size = (n: number) => sky.stars.find((s) => s.path === at(n))!.size;
    expect(size(4)).toBe(0.8);
    expect(size(1)).toBeGreaterThan(size(4));
    expect(size(1)).toBe(size(2));
    expect(size(0)).toBeGreaterThan(size(1));
  });

  test("packs six galaxies into a compact sky, none overlapping", () => {
    const unread = six().map((n) => (n.project === "p2" ? { ...n, vector: null } : n));
    for (const notes of [six(), unread]) {
      const { galaxies } = layoutUniverse(notes, [], "m");
      expect(galaxies).toHaveLength(6);
      const middle = {
        x: galaxies.reduce((s, g) => s + g.x, 0) / 6,
        y: galaxies.reduce((s, g) => s + g.y, 0) / 6,
        z: galaxies.reduce((s, g) => s + g.z, 0) / 6,
      };
      const largest = Math.max(...galaxies.map((g) => g.radius));
      galaxies.forEach((g, i) => {
        expect(dist(g, middle)).toBeLessThanOrEqual(2.2 * largest + largest);
        for (const other of galaxies.slice(i + 1)) {
          expect(dist(g, other)).toBeGreaterThanOrEqual((g.radius + other.radius) * 0.95);
        }
      });
    }
  });

  test("groups notes that mean the same thing into a constellation named after them", () => {
    const sky = layoutUniverse(sample(), [], "m");
    const homelab = sky.constellations.filter((c) => c.project === "homelab");
    expect(homelab.map((c) => c.name).sort()).toEqual(["backups", "networking"]);
    for (const c of homelab) {
      const members = sky.stars.filter((s) => s.constellation === c.id);
      expect(members).toHaveLength(6);
      const word = c.name === "backups" ? "backup-" : "network-";
      expect(members.every((s) => s.path.includes(word))).toBe(true);
    }
  });

  test("puts a note closer to its own constellation than to the other one", () => {
    const sky = layoutUniverse(sample(), [], "m");
    const [a, b] = sky.constellations.filter((c) => c.project === "homelab");
    for (const s of sky.stars.filter((s) => s.constellation === a!.id)) {
      expect(dist(s, a!)).toBeLessThan(dist(s, b!));
    }
  });

  test("joins each constellation with a tree: one line fewer than its notes, all reachable", () => {
    const sky = layoutUniverse(sample(), [], "m");
    for (const c of sky.constellations) {
      const members = sky.stars.map((s, i) => (s.constellation === c.id ? i : -1)).filter((i) => i >= 0);
      expect(c.edges).toHaveLength(members.length - 1);
      const reached = new Set([members[0]!]);
      for (let pass = 0; pass < members.length; pass++) {
        for (const [x, y] of c.edges) {
          if (reached.has(x)) reached.add(y);
          if (reached.has(y)) reached.add(x);
        }
      }
      expect(reached.size).toBe(members.length);
    }
  });

  test("keeps a note without an embedding in its galaxy, outside every constellation", () => {
    const notes = [...sample(), note("projects/homelab/research/new.md", "homelab", null)];
    const sky = layoutUniverse(notes, [], "m");
    const star = sky.stars.find((s) => s.path.endsWith("new.md"))!;
    expect(star.embedded).toBe(false);
    expect(star.constellation).toBe(-1);
    expect([star.x, star.y, star.z].every(Number.isFinite)).toBe(true);
    const galaxy = sky.galaxies.find((g) => g.project === "homelab")!;
    expect(dist(star, galaxy)).toBeLessThan(galaxy.radius * 1.3);
  });

  test("files notes with no project under journal or unfiled", () => {
    const sky = layoutUniverse(
      [note("journal/2027-01-01.md", null, near(0, 0)), note("loose.md", null, near(1, 0))],
      [], "m",
    );
    expect(sky.galaxies.map((g) => g.project)).toEqual(["journal", "unfiled"]);
  });

  test("turns links into pairs of stars, once each, and drops the ones that lead nowhere", () => {
    const a = "projects/homelab/research/backup-0.md", b = "projects/garden/research/soil-0.md";
    const sky = layoutUniverse(sample(), [
      { source: a, target: b }, { source: b, target: a }, { source: a, target: "gone.md" }, { source: a, target: a },
    ], "m");
    expect(sky.links).toHaveLength(1);
    expect(sky.links[0]!.map((i) => sky.stars[i]!.path).sort()).toEqual([b, a].sort());
  });

  test("an empty vault is an empty sky", () => {
    expect(layoutUniverse([], [], "m")).toEqual({ model: "m", galaxies: [], constellations: [], stars: [], links: [] });
  });

  test("a single note sits at the centre of a single galaxy", () => {
    const sky = layoutUniverse([note("projects/solo/research/one.md", "solo", near(0, 0), ["alone"])], [], "m");
    expect(sky.galaxies).toHaveLength(1);
    expect(sky.constellations).toHaveLength(1);
    expect(sky.stars).toHaveLength(1);
    expect(sky.galaxies[0]).toMatchObject({ x: 0, y: 0, z: 0 });
    expect(dist(sky.stars[0]!, sky.galaxies[0]!)).toBeLessThan(40);
  });
});

describe("buildUniverse", () => {
  function seeded() {
    const db = new Database(":memory:");
    initSchema(db);
    const repo = new ChunkEmbeddingsRepo(db);
    const add = (path: string, project: string | null, vector: Float32Array | null, tags: string[] = []) => {
      db.query(`INSERT INTO notes (path, title, content_hash, project, doc_type, tags) VALUES (?, ?, 'h', ?, 'research', ?)`)
        .run(path, path.split("/").pop()!, project, JSON.stringify(tags));
      const id = (db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
      db.query(`INSERT INTO notes_fts (rowid, title, content, path, summary, entities, themes, edge_reasons) VALUES (?, ?, ?, ?, '', '', '', '')`)
        .run(id, path, "word ".repeat(120), path);
      if (vector) {
        repo.upsert({ note_path: path, chunk_id: "c0", chunk_text: "t", start_line: 0, end_line: 1, model: "m", dims: vector.length, vector, content_hash: "h" });
      }
    };
    return { db, repo, add };
  }

  test("reads notes, vectors and links, and leaves generated files out", () => {
    const { db, repo, add } = seeded();
    add("projects/p/research/a.md", "p", near(0, 0), ["topic", "type:research"]);
    add("projects/p/research/b.md", "p", near(0, 1), ["topic"]);
    add("projects/p/research/c.md", "p", null);
    add("projects/p/_index.md", "p", near(0, 2));
    add("SCHEMA.md", null, near(0, 3));
    db.run(`INSERT INTO graph_edges (source, target, tier) VALUES ('projects/p/research/a.md', 'projects/p/research/b.md', 'mentions')`);

    const sky = buildUniverse(db, repo, "m");
    expect(sky.stars.map((s) => s.path).sort()).toEqual([
      "projects/p/research/a.md", "projects/p/research/b.md", "projects/p/research/c.md",
    ]);
    expect(sky.stars.filter((s) => s.embedded)).toHaveLength(2);
    expect(sky.constellations.map((c) => c.name)).toEqual(["topic"]);
    expect(sky.links).toHaveLength(1);
    expect(sky.stars.map((s) => s.size > 0.8)).toEqual([true, true, false]);
  });

  test("universeFor lays the sky out again only after a write", () => {
    const { db, repo, add } = seeded();
    add("projects/p/research/a.md", "p", near(0, 0));
    const first = universeFor(db, repo, "m");
    expect(universeFor(db, repo, "m")).toBe(first);
    add("projects/p/research/b.md", "p", near(1, 0));
    const second = universeFor(db, repo, "m");
    expect(second).not.toBe(first);
    expect(second.stars).toHaveLength(2);
  });

  test("works with no embedding pipeline at all", () => {
    const { db, add } = seeded();
    add("projects/p/research/a.md", "p", null);
    const sky = buildUniverse(db, undefined, "");
    expect(sky.stars).toHaveLength(1);
    expect(sky.stars[0]!.embedded).toBe(false);
  });
});
