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
  words: number;
  /** Themes and tags, used to name the constellation the note lands in. */
  labels: string[];
  /** Unit-length embedding of the whole note, or null when it has none yet. */
  vector: Float32Array | null;
}

const MAX_CONSTELLATIONS = 8;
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

/** Groups unit vectors into k clusters by direction. Returns each one's cluster. */
function cluster(vectors: Float32Array[], dims: number, k: number): number[] {
  const n = vectors.length;
  if (k <= 1 || n <= k) return vectors.map((_, i) => (k <= 1 ? 0 : i));
  // Seeds: the first note, then each time the note least like every seed so far.
  const seeds: Vec[] = [vectors[0]!];
  while (seeds.length < k) {
    let pick = 0, worst = Infinity;
    for (let i = 0; i < n; i++) {
      let best = -Infinity;
      for (const s of seeds) best = Math.max(best, dot(vectors[i]!, s));
      if (best < worst) { worst = best; pick = i; }
    }
    seeds.push(vectors[pick]!);
  }
  let centres: Vec[] = seeds;
  let owner = new Array<number>(n).fill(0);
  for (let round = 0; round < KMEANS_ROUNDS; round++) {
    const next = vectors.map((v) => {
      let best = 0, bestScore = -Infinity;
      for (let c = 0; c < centres.length; c++) {
        const score = dot(v, centres[c]!);
        if (score > bestScore) { bestScore = score; best = c; }
      }
      return best;
    });
    const same = round > 0 && next.every((c, i) => c === owner[i]);
    owner = next;
    if (same) break;
    centres = centres.map((old, c) => {
      const members = vectors.filter((_, i) => owner[i] === c);
      return members.length > 0 ? unit(mean(members, dims)) : old;
    });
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

const PACK_ROUNDS = 300;
const PACK_PULL = 0.02;
const PACK_GAP = 1.08;
const SETTLE_ROUNDS = 40;

/**
 * Draws the galaxies together until they sit side by side. Each round moves
 * every one a little toward the middle of them all, then pushes apart any two
 * that came closer than their radii and a gap allow. Changes `at` in place.
 */
function pack(at: [number, number, number][], radii: number[]): void {
  const n = at.length;
  const part = () => {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = at[i]!, b = at[j]!;
      const need = (radii[i]! + radii[j]!) * PACK_GAP;
      const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (d >= need) continue;
      // Two on one spot have no line between them: the earlier one goes left.
      const line = d > 1e-9 ? [(b[0] - a[0]) / d, (b[1] - a[1]) / d, (b[2] - a[2]) / d] : [1, 0, 0];
      const push = (need - d) / 2;
      for (let k = 0; k < 3; k++) { a[k] = a[k]! - line[k]! * push; b[k] = b[k]! + line[k]! * push; }
    }
  };
  for (let round = 0; round < PACK_ROUNDS; round++) {
    const mid = [0, 1, 2].map((k) => at.reduce((s, p) => s + p[k]!, 0) / n);
    for (const p of at) for (let k = 0; k < 3; k++) p[k] = p[k]! + (mid[k]! - p[k]!) * PACK_PULL;
    part();
  }
  // Parting one pair can press another together; a few rounds without the pull undo that.
  for (let round = 0; round < SETTLE_ROUNDS; round++) part();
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

  // Where each galaxy goes: projects whose notes mean similar things end up
  // near each other, and far enough apart that their discs do not overlap.
  const plans = projects.map((project) => {
    const members = byProject.get(project)!;
    const embedded = members.filter((n) => n.vector);
    const k = embedded.length < 4 ? 1 : Math.min(MAX_CONSTELLATIONS, Math.max(1, Math.round(Math.sqrt(embedded.length / 2))));
    const owner = cluster(embedded.map((n) => n.vector!), dims, k);
    const groups = Math.max(1, ...owner.map((c) => c + 1));
    const radius = round1(Math.min(320, Math.max(90, 60 + 14 * Math.sqrt(members.length) + 12 * groups)));
    return { project, members, embedded, owner, groups, radius, centre: embedded.length > 0 ? mean(embedded.map((n) => n.vector!), dims) : null };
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
  const starts = plans.map((plan, index): [number, number, number] => {
    const slot = placed.indexOf(plan);
    if (plans.length === 1) return [0, 0, 0];
    if (slot >= 0 && placed.length === plans.length && spread > 0 && Number.isFinite(spread)) {
      // The two widest directions span the floor the galaxies are laid on.
      return [spots[slot]![0]! * spread, 0, spots[slot]![1]! * spread];
    }
    // Nothing to go by (a project without embeddings, or identical ones): a plain ring.
    const a = (index / plans.length) * Math.PI * 2;
    return [Math.cos(a) * ringRadius, 0, Math.sin(a) * ringRadius];
  });
  // That start keeps the order of things but leaves wide gaps; close them.
  // Packing on one floor, not in a ball, keeps the galaxies from hiding
  // behind each other when the sky is seen from above.
  pack(starts, plans.map((p) => p.radius));
  // The third direction only lifts each galaxy a little off that floor.
  const tallest = Math.max(...spots.map((s) => Math.abs(s[2]!)), 0);
  if (tallest > 1e-9 && placed.length === plans.length) {
    starts.forEach((at, index) => { at[1] = (spots[index]![2]! / tallest) * 45; });
  }
  const galaxyAt = new Map(plans.map((plan, index) => [plan.project, starts[index]!]));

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
        size: round1(0.8 + 2.4 * Math.min(1, Math.log(n.words + 1) / Math.log(5000))),
        modified: n.modified, embedded: n.vector !== null,
      });
    };

    // Constellation centres on the disc, by how their notes differ in meaning.
    const groupVectors: Float32Array[][] = Array.from({ length: plan.groups }, () => []);
    const groupNotes: UniverseNote[][] = Array.from({ length: plan.groups }, () => []);
    plan.embedded.forEach((n, i) => { groupVectors[plan.owner[i]!]!.push(n.vector!); groupNotes[plan.owner[i]!]!.push(n); });
    const centres = groupVectors.map((g) => mean(g, dims));
    const centreSpots = principalCoords(centres, dims, 2);
    const reach = Math.max(...centreSpots.map((s) => Math.hypot(s[0]!, s[1]!)), 0);
    const taken = new Set<string>();
    groupNotes.forEach((members, g) => {
      if (members.length === 0) return;
      let cx = 0, cz = 0;
      if (plan.groups > 1) {
        if (reach > 1e-9) { cx = (centreSpots[g]![0]! / reach) * plan.radius * 0.62; cz = (centreSpots[g]![1]! / reach) * plan.radius * 0.62; }
        else { const a = (g / plan.groups) * Math.PI * 2; cx = Math.cos(a) * plan.radius * 0.55; cz = Math.sin(a) * plan.radius * 0.55; }
      }
      // Inside a constellation, notes spread by how they differ from its centre.
      const local = principalCoords(groupVectors[g]!, dims, 2);
      const rms = Math.sqrt(local.reduce((s, c) => s + c[0]! * c[0]! + c[1]! * c[1]!, 0) / members.length);
      const size = Math.min(90, 26 + 9 * Math.sqrt(members.length));
      const id = constellations.length;
      const first = stars.length;
      members.forEach((n, i) => {
        // Notes that read the same would land on one spot; nudge them apart.
        const nudge = hash01(n.path) * Math.PI * 2, far = 6 + hash01(`${n.path}/r`) * 8;
        const lx = cx + (rms > 1e-9 ? (local[i]![0]! / rms) * size * 0.7 : 0) + Math.cos(nudge) * far;
        const lz = cz + (rms > 1e-9 ? (local[i]![1]! / rms) * size * 0.7 : 0) + Math.sin(nudge) * far;
        add(n, place(lx, (hash01(`${n.path}/y`) - 0.5) * 28, lz), id);
      });
      const mine = stars.slice(first);
      const others = plan.embedded.filter((n) => !members.includes(n));
      constellations.push({
        id, project: plan.project, name: nameGroup(members, others, taken),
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

  const seen = new Set<string>();
  const pairs: [number, number][] = [];
  for (const l of links) {
    const a = starAt.get(l.source), b = starAt.get(l.target);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push([a, b]);
  }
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
  chars: number | null;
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
      `SELECT n.path, n.title, n.project, n.doc_type, n.modified, n.tags,
              LENGTH(f.content) AS chars, m.themes
         FROM notes n
         LEFT JOIN notes_fts f ON f.rowid = n.id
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
      words: Math.round((r.chars ?? 0) / 6),
      // Namespaced tags (type:research) say what kind of note it is, not its topic.
      labels: [...parseList(r.themes), ...parseList(r.tags).filter((t) => !t.includes(":"))].map((l) => l.toLowerCase()),
      vector: entry ? Float32Array.from(unit(entry.sum)) : null,
    };
  });
  const links = db.query<{ source: string; target: string }, []>(`SELECT source, target FROM graph_edges`).all();
  return layoutUniverse(notes, links, model);
}
