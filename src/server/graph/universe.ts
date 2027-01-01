// src/server/graph/universe.ts
//
// Lays the vault out as a sky. Each project is a galaxy; inside it, notes are
// clustered by the meaning of their text (their embedding) into constellations
// and placed so that notes about the same thing sit together.
//
// Everything here is deterministic: the same notes and vectors give the same
// sky, so it looks the same on every visit. Nothing is random, and where a
// tie has to be broken, the note path or project name breaks it.
import type { Database } from "bun:sqlite";
import type { ChunkEmbeddingsRepo } from "../embeddings/chunks-repo";
import { isGeneratedNotePath } from "../note-filter";
import { topicWords } from "../fts-query";
import type {
  UniverseConstellation,
  UniverseGalaxy,
  UniverseResponse,
  UniverseStar,
} from "../../shared/universe-types";

export interface UniverseNote {
  path: string;
  title: string;
  project: string | null;
  doc_type: string | null;
  modified: string | null;
  /** Themes and tags, used to name the constellation the note lands in. */
  labels: string[];
  /** Unit-length embedding of the whole note, or null when it has none yet. */
  vector: Float32Array | null;
}

const MAX_CONSTELLATIONS = 14;
// In a project with more notes than this, no constellation has fewer than three.
const SMALL_PROJECT = 12;
const KMEANS_ROUNDS = 12;
const POWER_ROUNDS = 40;

type Vec = Float32Array | Float64Array;

function dot(a: Vec, b: Vec): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

function unit(v: Float64Array): Float64Array {
  const n = Math.sqrt(dot(v, v));
  if (n > 0) for (let i = 0; i < v.length; i++) v[i] = v[i]! / n;
  return v;
}

function mean(vectors: Vec[], dims: number): Float64Array {
  const out = new Float64Array(dims);
  for (const v of vectors) for (let i = 0; i < dims; i++) out[i] = out[i]! + v[i]!;
  if (vectors.length > 0) for (let i = 0; i < dims; i++) out[i] = out[i]! / vectors.length;
  return out;
}

/** FNV-1a, as a number in [0, 1). A stand-in for chance that never changes. */
function hash01(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * The directions along which the points differ most, and each point's
 * coordinate along them (principal components, by power iteration).
 * A direction the points do not vary along comes back as zeros.
 */
function principalCoords(points: Vec[], dims: number, count: number): number[][] {
  const n = points.length;
  const coords: number[][] = points.map(() => new Array<number>(count).fill(0));
  if (n < 2) return coords;
  const centre = mean(points, dims);
  const rows = points.map((p) => {
    const r = new Float64Array(dims);
    for (let i = 0; i < dims; i++) r[i] = p[i]! - centre[i]!;
    return r;
  });
  for (let c = 0; c < count; c++) {
    // Start from the row with the most left in it: always the same one.
    let start = 0, most = 0;
    for (let r = 0; r < n; r++) {
      const size = dot(rows[r]!, rows[r]!);
      if (size > most) { most = size; start = r; }
    }
    if (most < 1e-12) break;
    let axis = unit(Float64Array.from(rows[start]!));
    for (let round = 0; round < POWER_ROUNDS; round++) {
      const next = new Float64Array(dims);
      for (let r = 0; r < n; r++) {
        const along = dot(rows[r]!, axis);
        const row = rows[r]!;
        for (let i = 0; i < dims; i++) next[i] = next[i]! + along * row[i]!;
      }
      if (dot(next, next) < 1e-18) break;
      axis = unit(next);
    }
    // An axis may come out pointing either way; pin it to the first point that
    // is off-centre, so the sky does not mirror itself between runs.
    let sign = 1;
    for (let r = 0; r < n; r++) {
      const along = dot(rows[r]!, axis);
      if (Math.abs(along) > 1e-9) { sign = along < 0 ? -1 : 1; break; }
    }
    for (let r = 0; r < n; r++) {
      const row = rows[r]!;
      const along = dot(row, axis);
      coords[r]![c] = along * sign;
      for (let i = 0; i < dims; i++) row[i] = row[i]! - along * axis[i]!;
    }
  }
  return coords;
}

/** The direction a set of unit vectors points in on the whole. */
function direction(vectors: Vec[], dims: number): Float64Array {
  return unit(mean(vectors, dims));
}

/**
 * Groups unit vectors into at most k clusters by direction. Returns each one's
 * cluster. It starts from one cluster and keeps halving the biggest, so a few
 * odd notes do not end up with most of the clusters to themselves.
 */
function cluster(vectors: Float32Array[], dims: number, k: number): number[] {
  const n = vectors.length;
  let owner = new Array<number>(n).fill(0);
  if (k <= 1) return owner;
  const membersOf = (c: number) => owner.flatMap((o, i) => (o === c ? [i] : []));
  const nearest = (v: Vec, centres: (Vec | null)[]) => {
    let best = 0, bestScore = -Infinity;
    centres.forEach((centre, c) => {
      const score = centre ? dot(v, centre) : -Infinity;
      if (score > bestScore) { bestScore = score; best = c; }
    });
    return best;
  };
  let count = 1;
  while (count < k) {
    let members: number[] = [];
    for (let c = 0; c < count; c++) { const m = membersOf(c); if (m.length > members.length) members = m; }
    if (members.length < 2) break;
    // Cut it in two across the direction its notes differ along the most.
    const along = principalCoords(members.map((i) => vectors[i]!), dims, 1).map((p) => p[0]!);
    const order = members.map((_, m) => m).sort((a, b) => along[a]! - along[b]! || a - b);
    for (const m of order.slice(Math.ceil(order.length / 2))) owner[members[m]!] = count;
    count++;
  }
  const settle = (centres: (Vec | null)[]) => {
    for (let round = 0; round < KMEANS_ROUNDS; round++) {
      const next = vectors.map((v) => nearest(v, centres));
      const same = next.every((c, i) => c === owner[i]);
      owner = next;
      if (same) break;
      centres = centres.map((old, c) => {
        const m = membersOf(c);
        return old && m.length > 0 ? direction(m.map((i) => vectors[i]!), dims) : null;
      });
    }
  };
  settle(Array.from({ length: count }, (_, c) => direction(membersOf(c).map((i) => vectors[i]!), dims)));
  if (n > SMALL_PROJECT) {
    // One or two notes make no constellation: they join the closest real one.
    const centres = Array.from({ length: count }, (_, c) => {
      const m = membersOf(c);
      return m.length >= 3 ? direction(m.map((i) => vectors[i]!), dims) : null;
    });
    if (centres.some(Boolean)) owner = owner.map((c, i) => (centres[c] ? c : nearest(vectors[i]!, centres)));
  }
  // Number the clusters by their first note, and drop the empty ones.
  const renumber = new Map<number, number>();
  return owner.map((c) => {
    if (!renumber.has(c)) renumber.set(c, renumber.size);
    return renumber.get(c)!;
  });
}

/**
 * A name for a group of notes: the label (theme or tag) most its own, that is,
 * common inside the group and rare in the rest of the project. Falls back to a
 * title word, then to the title of one note.
 */
function nameGroup(members: UniverseNote[], others: UniverseNote[], taken: Set<string>): string {
  const pick = (read: (n: UniverseNote) => string[]): string | null => {
    const inside = new Map<string, number>(), outside = new Map<string, number>();
    for (const n of members) for (const l of new Set(read(n))) inside.set(l, (inside.get(l) ?? 0) + 1);
    for (const n of others) for (const l of new Set(read(n))) outside.set(l, (outside.get(l) ?? 0) + 1);
    let best: string | null = null, bestScore = 0;
    for (const [label, count] of [...inside].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (taken.has(label) || (count < 2 && members.length > 1)) continue;
      const score = count / (1 + (outside.get(label) ?? 0));
      if (score > bestScore) { bestScore = score; best = label; }
    }
    return best;
  };
  const words = (n: UniverseNote) =>
    topicWords(n.title).map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, "")).filter((w) => w.length > 3);
  const name = pick((n) => n.labels) ?? pick(words) ?? members.map((n) => n.title).find((t) => !taken.has(t)) ?? members[0]!.title;
  taken.add(name);
  return name;
}

function projectOf(n: UniverseNote): string {
  if (n.project) return n.project;
  return n.path.startsWith("journal/") ? "journal" : "unfiled";
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** How big a star is drawn: more links, bigger star. 0.8 with none, 5 at 25 or more. */
function starSize(links: number): number {
  return round1(Math.min(5, 0.8 + 0.84 * Math.sqrt(links)));
}

const PACK_ROUNDS = 300;
const PACK_PULL = 0.02;
const SETTLE_ROUNDS = 40;

/** Pushes apart any two circles that are closer than their radii. Changes `at` in place. */
function part(at: [number, number][], radii: number[]): void {
  const n = at.length;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = at[i]!, b = at[j]!;
    const need = radii[i]! + radii[j]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d >= need) continue;
    // Two on one spot have no line between them: the earlier one goes left.
    const lx = d > 1e-9 ? (b[0] - a[0]) / d : 1, ly = d > 1e-9 ? (b[1] - a[1]) / d : 0;
    const push = (need - d) / 2;
    a[0] -= lx * push; a[1] -= ly * push;
    b[0] += lx * push; b[1] += ly * push;
  }
}

/**
 * Draws circles together on a floor until they sit side by side. Each round
 * moves every one a little toward the middle of them all, then pushes apart
 * those that overlap. Changes `at` in place.
 */
function pack(at: [number, number][], radii: number[]): void {
  const n = at.length;
  for (let round = 0; round < PACK_ROUNDS; round++) {
    const mx = at.reduce((s, p) => s + p[0], 0) / n, my = at.reduce((s, p) => s + p[1], 0) / n;
    for (const p of at) { p[0] += (mx - p[0]) * PACK_PULL; p[1] += (my - p[1]) * PACK_PULL; }
    part(at, radii);
  }
  // Parting one pair can press another together; a few rounds without the pull undo that.
  for (let round = 0; round < SETTLE_ROUNDS; round++) part(at, radii);
}

// Free space kept around a star, around a constellation and around a galaxy.
const STAR_ROOM = 6;
const GROUP_ROOM = 16;
const GALAXY_GAP = 1.3;

interface Group {
  notes: UniverseNote[];
  /** Where each note goes, from the middle of the group. */
  spots: [number, number][];
  /** Reaches past the outermost star. */
  radius: number;
}

/** Places the notes of one constellation by how they differ in meaning, none on top of another. */
function layGroup(notes: UniverseNote[], dims: number, room: (n: UniverseNote) => number): Group {
  const local = principalCoords(notes.map((n) => n.vector!), dims, 2);
  const rms = Math.sqrt(local.reduce((s, c) => s + c[0]! ** 2 + c[1]! ** 2, 0) / notes.length);
  const reach = 11 * Math.sqrt(notes.length);
  const spots = notes.map((n, i): [number, number] => {
    // Notes that read the same would land on one spot; nudge them apart.
    const turn = hash01(n.path) * Math.PI * 2, far = 3 + hash01(`${n.path}/r`) * 6;
    const k = rms > 1e-9 ? reach / rms : 0;
    return [local[i]![0]! * k + Math.cos(turn) * far, local[i]![1]! * k + Math.sin(turn) * far];
  });
  const rooms = notes.map(room);
  for (let round = 0; round < SETTLE_ROUNDS; round++) part(spots, rooms);
  const mx = spots.reduce((s, p) => s + p[0], 0) / spots.length, my = spots.reduce((s, p) => s + p[1], 0) / spots.length;
  for (const p of spots) { p[0] -= mx; p[1] -= my; }
  return { notes, spots, radius: Math.max(...spots.map((p, i) => Math.hypot(p[0], p[1]) + rooms[i]!)) };
}

/** Sets the constellations of a galaxy side by side: those about similar things are neighbours. */
function layGroups(groups: Group[], dims: number): [number, number][] {
  if (groups.length < 2) return groups.map(() => [0, 0]);
  const centres = principalCoords(groups.map((g) => mean(g.notes.map((n) => n.vector!), dims)), dims, 2);
  const radii = groups.map((g) => g.radius + GROUP_ROOM);
  const widest = Math.max(...centres.map((c) => Math.hypot(c[0]!, c[1]!)), 1e-9);
  const reach = radii.reduce((s, r) => s + r, 0);
  const at = centres.map((c, i): [number, number] => {
    const turn = (i / groups.length) * Math.PI * 2;
    return [(c[0]! / widest) * reach + Math.cos(turn), (c[1]! / widest) * reach + Math.sin(turn)];
  });
  pack(at, radii);
  const mx = at.reduce((s, p) => s + p[0], 0) / at.length, my = at.reduce((s, p) => s + p[1], 0) / at.length;
  return at.map((p) => [p[0] - mx, p[1] - my]);
}

export function layoutUniverse(
  input: UniverseNote[],
  links: { source: string; target: string }[],
  model: string,
): UniverseResponse {
  const notes = [...input].sort((a, b) => a.path.localeCompare(b.path));
  const dims = notes.find((n) => n.vector)?.vector?.length ?? 0;
  const byProject = new Map<string, UniverseNote[]>();
  for (const n of notes) {
    const p = projectOf(n);
    if (!byProject.has(p)) byProject.set(p, []);
    byProject.get(p)!.push(n);
  }
  const projects = [...byProject.keys()].sort();

  const noteAt = new Map(notes.map((n, i) => [n.path, i]));
  const joined = new Map<string, [number, number]>();
  for (const l of links) {
    const a = noteAt.get(l.source), b = noteAt.get(l.target);
    if (a === undefined || b === undefined || a === b) continue;
    joined.set(a < b ? `${a}:${b}` : `${b}:${a}`, a < b ? [a, b] : [b, a]);
  }
  const linkCount = new Array<number>(notes.length).fill(0);
  for (const [a, b] of joined.values()) { linkCount[a]!++; linkCount[b]!++; }
  const sizeOf = (n: UniverseNote) => starSize(linkCount[noteAt.get(n.path)!]!);
  const room = (n: UniverseNote) => STAR_ROOM + sizeOf(n) * 1.6;

  // Where each galaxy goes: projects whose notes mean similar things end up
  // near each other, and far enough apart that their discs do not overlap.
  const plans = projects.map((project) => {
    const members = byProject.get(project)!;
    const embedded = members.filter((n) => n.vector);
    // About six notes to a constellation in a small project, more in a big one.
    const k = Math.max(1, Math.min(MAX_CONSTELLATIONS, Math.round(embedded.length / 6), Math.round(Math.sqrt(embedded.length))));
    const owner = cluster(embedded.map((n) => n.vector!), dims, k);
    const sorted = Array.from({ length: Math.max(0, ...owner.map((c) => c + 1)) }, (_, g) => embedded.filter((_, i) => owner[i] === g));
    const groups = sorted.map((g) => layGroup(g, dims, room));
    const spots = layGroups(groups, dims);
    const farthest = Math.max(0, ...groups.flatMap((g, i) => g.spots.map((p) => Math.hypot(spots[i]![0] + p[0], spots[i]![1] + p[1]))));
    const radius = round1(Math.max(90, farthest + 20));
    return { project, members, embedded, groups, spots, radius, centre: embedded.length > 0 ? mean(embedded.map((n) => n.vector!), dims) : null };
  });
  const placed = plans.filter((p) => p.centre);
  const spots = principalCoords(placed.map((p) => p.centre!), dims, 3);
  let spread = 0;
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
    const d = Math.hypot(spots[i]![0]! - spots[j]![0]!, spots[i]![1]! - spots[j]![1]!, spots[i]![2]! - spots[j]![2]!);
    const need = (placed[i]!.radius + placed[j]!.radius) * 0.95;
    spread = Math.max(spread, d > 1e-9 ? need / d : Infinity);
  }
  // A ring wide enough that neighbours on it do not overlap either.
  const ringRadius = plans.length > 1 ? (Math.max(...plans.map((p) => p.radius)) * 0.95) / Math.sin(Math.PI / plans.length) : 0;
  const starts = plans.map((plan, index): [number, number] => {
    const slot = placed.indexOf(plan);
    if (plans.length === 1) return [0, 0];
    if (slot >= 0 && placed.length === plans.length && spread > 0 && Number.isFinite(spread)) {
      // The two widest directions span the floor the galaxies are laid on.
      return [spots[slot]![0]! * spread, spots[slot]![1]! * spread];
    }
    // Nothing to go by (a project without embeddings, or identical ones): a plain ring.
    const a = (index / plans.length) * Math.PI * 2;
    return [Math.cos(a) * ringRadius, Math.sin(a) * ringRadius];
  });
  // That start keeps the order of things but leaves wide gaps; close them.
  // Packing on one floor, not in a ball, keeps the galaxies from hiding
  // behind each other when the sky is seen from above.
  pack(starts, plans.map((p) => p.radius * GALAXY_GAP));
  // The third direction only lifts each galaxy a little off that floor.
  const tallest = Math.max(...spots.map((s) => Math.abs(s[2]!)), 0);
  const lifted = tallest > 1e-9 && placed.length === plans.length;
  const galaxyAt = new Map(plans.map((plan, index): [string, [number, number, number]] => {
    const [x, z] = starts[index]!;
    return [plan.project, [x, lifted ? (spots[index]![2]! / tallest) * 45 : 0, z]];
  }));

  const galaxies: UniverseGalaxy[] = [];
  const constellations: UniverseConstellation[] = [];
  const stars: UniverseStar[] = [];
  const starAt = new Map<string, number>();

  for (const plan of plans) {
    const [gx, gy, gz] = galaxyAt.get(plan.project)!;
    const tilt: [number, number] = [0.25 + hash01(plan.project) * 0.95, (hash01(`${plan.project}/b`) - 0.5) * 1.6];
    const ca = Math.cos(tilt[0]), sa = Math.sin(tilt[0]), cb = Math.cos(tilt[1]), sb = Math.sin(tilt[1]);
    // From a point on the galaxy's own disc (lx, lz) and height ly to the world.
    const place = (lx: number, ly: number, lz: number): [number, number, number] => {
      const y1 = ly * ca - lz * sa, z1 = ly * sa + lz * ca;
      const x2 = lx * cb - y1 * sb, y2 = lx * sb + y1 * cb;
      return [gx + x2, gy + y2, gz + z1];
    };
    const add = (n: UniverseNote, at: [number, number, number], constellation: number) => {
      starAt.set(n.path, stars.length);
      stars.push({
        path: n.path, title: n.title, project: plan.project, doc_type: n.doc_type, constellation,
        x: round1(at[0]), y: round1(at[1]), z: round1(at[2]),
        size: sizeOf(n),
        modified: n.modified, embedded: n.vector !== null,
      });
    };

    const taken = new Set<string>();
    plan.groups.forEach((group, g) => {
      const [cx, cz] = plan.spots[g]!;
      const id = constellations.length;
      const first = stars.length;
      group.notes.forEach((n, i) => {
        add(n, place(cx + group.spots[i]![0], (hash01(`${n.path}/y`) - 0.5) * 28, cz + group.spots[i]![1]), id);
      });
      const mine = stars.slice(first);
      const inside = new Set(group.notes);
      constellations.push({
        id, project: plan.project, name: nameGroup(group.notes, plan.embedded.filter((n) => !inside.has(n)), taken),
        x: round1(mine.reduce((s, m) => s + m.x, 0) / mine.length),
        y: round1(mine.reduce((s, m) => s + m.y, 0) / mine.length),
        z: round1(mine.reduce((s, m) => s + m.z, 0) / mine.length),
        edges: shortestTree(stars, first),
      });
    });
    // Notes with no embedding yet wait on the rim until they get one.
    for (const n of plan.members) {
      if (n.vector) continue;
      const a = hash01(n.path) * Math.PI * 2;
      add(n, place(Math.cos(a) * plan.radius * 1.05, (hash01(`${n.path}/y`) - 0.5) * 20, Math.sin(a) * plan.radius * 1.05), -1);
    }
    galaxies.push({ project: plan.project, x: round1(gx), y: round1(gy), z: round1(gz), radius: plan.radius, tilt, count: plan.members.length });
  }

  const pairs = [...joined.values()].map(([a, b]): [number, number] => {
    const s = starAt.get(notes[a]!.path)!, t = starAt.get(notes[b]!.path)!;
    return s < t ? [s, t] : [t, s];
  });
  return { model, galaxies, constellations, stars, links: pairs };
}

/** The shortest set of lines joining every star from index `first` to the end. */
function shortestTree(stars: UniverseStar[], first: number): [number, number][] {
  const edges: [number, number][] = [];
  const inTree = [first];
  const rest: number[] = [];
  for (let i = first + 1; i < stars.length; i++) rest.push(i);
  while (rest.length > 0) {
    let from = 0, to = 0, best = Infinity;
    for (const a of inTree) for (let j = 0; j < rest.length; j++) {
      const s = stars[a]!, t = stars[rest[j]!]!;
      const d = (s.x - t.x) ** 2 + (s.y - t.y) ** 2 + (s.z - t.z) ** 2;
      if (d < best) { best = d; from = a; to = j; }
    }
    edges.push([from, rest[to]!]);
    inTree.push(rest[to]!);
    rest.splice(to, 1);
  }
  return edges;
}

function parseList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

interface NoteRow {
  path: string;
  title: string | null;
  project: string | null;
  doc_type: string | null;
  modified: string | null;
  tags: string | null;
  themes: string | null;
}

const built = new WeakMap<Database, { stamp: string; model: string; sky: UniverseResponse }>();

/**
 * The sky for this database, laid out again only after something was written
 * (data_version moves on another connection's commit, total_changes on ours).
 */
export function universeFor(db: Database, embeddings: ChunkEmbeddingsRepo | undefined, model: string): UniverseResponse {
  const dv = db.query<{ data_version: number }, []>("PRAGMA data_version").get()!.data_version;
  const tc = db.query<{ n: number }, []>("SELECT total_changes() AS n").get()!.n;
  const stamp = `${dv}:${tc}`;
  const hit = built.get(db);
  if (hit && hit.stamp === stamp && hit.model === model) return hit.sky;
  const sky = buildUniverse(db, embeddings, model);
  built.set(db, { stamp, model, sky });
  return sky;
}

/** Reads the notes, their vectors and their links, and lays out the sky. */
export function buildUniverse(db: Database, embeddings: ChunkEmbeddingsRepo | undefined, model: string): UniverseResponse {
  const rows = db
    .query<NoteRow, []>(
      `SELECT n.path, n.title, n.project, n.doc_type, n.modified, n.tags, m.themes
         FROM notes n
         LEFT JOIN note_metadata m ON m.note_path = n.path`,
    )
    .all()
    .filter((r) => !isGeneratedNotePath(r.path));

  // One vector per note: the mean direction of its chunks.
  const sums = new Map<string, { sum: Float64Array; count: number }>();
  for (const chunk of embeddings?.scanAll(model) ?? []) {
    let entry = sums.get(chunk.note_path);
    if (!entry) { entry = { sum: new Float64Array(chunk.vector.length), count: 0 }; sums.set(chunk.note_path, entry); }
    if (entry.sum.length !== chunk.vector.length) continue;
    for (let i = 0; i < chunk.vector.length; i++) entry.sum[i] = entry.sum[i]! + chunk.vector[i]!;
    entry.count++;
  }
  const notes: UniverseNote[] = rows.map((r) => {
    const entry = sums.get(r.path);
    return {
      path: r.path,
      title: r.title || r.path,
      project: r.project,
      doc_type: r.doc_type,
      modified: r.modified,
      // Namespaced tags (type:research) say what kind of note it is, not its topic.
      labels: [...parseList(r.themes), ...parseList(r.tags).filter((t) => !t.includes(":"))].map((l) => l.toLowerCase()),
      vector: entry ? Float32Array.from(unit(entry.sum)) : null,
    };
  });
  const links = db.query<{ source: string; target: string }, []>(`SELECT source, target FROM graph_edges`).all();
  return layoutUniverse(notes, links, model);
}
