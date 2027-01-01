// src/client/universe/sky.ts
//
// What the chart works out once from the sky the server sends: who links to
// whom, the orbit rings of each galaxy, which notes changed lately, the
// backdrop of far stars, and the camera position that shows everything.
import type { UniverseResponse } from "../../shared/universe-types";
import type { Camera, Limits } from "./camera";

export type Point = [number, number, number];

export interface Sky {
  data: UniverseResponse;
  /** Star index by note path. */
  index: Map<string, number>;
  /** For each star, the stars it is linked to. */
  links: number[][];
  /** For each star, 1 when its note changed in the last 30 days. */
  recent: Uint8Array;
  /** For each galaxy, four rings of points around its tilted disc. */
  rings: Point[][][];
  /** Stars far behind everything, with a size each. */
  far: { x: number; y: number; z: number; s: number }[];
  /** The camera that shows every galaxy. */
  home: Camera;
  limits: Limits;
  /** Past this camera distance the galaxies are named and picked, not the constellations. */
  wide: number;
}

const DAY = 86_400_000;
const RING_FRACTIONS = [0.36, 0.62, 0.88, 1.14];
const RING_POINTS = 56;
// From this many times r away, a point r to the side of the target lands half
// the shorter side from the middle of the screen, given the camera's focal
// length of 0.95 of that side.
const FIT = 0.95 / 0.5;
const NEAR = 140;

/** Repeatable random numbers in [0, 1): the same seed gives the same sequence. */
export function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whole days since an ISO date, or null when there is none. */
export function daysSince(iso: string | null, now = Date.now()): number | null {
  const then = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(then) ? null : Math.max(0, Math.floor((now - then) / DAY));
}

export function buildSky(data: UniverseResponse, now = Date.now()): Sky {
  const { galaxies, stars } = data;
  const links: number[][] = stars.map(() => []);
  for (const [a, b] of data.links) {
    links[a]?.push(b);
    links[b]?.push(a);
  }
  const recent = new Uint8Array(stars.length);
  stars.forEach((s, i) => {
    const days = daysSince(s.modified, now);
    if (days !== null && days <= 30) recent[i] = 1;
  });

  // The same tilt the server gives the galaxy's stars (`place` in universe.ts).
  const rings = galaxies.map((g) => {
    const ca = Math.cos(g.tilt[0]), sa = Math.sin(g.tilt[0]), cb = Math.cos(g.tilt[1]), sb = Math.sin(g.tilt[1]);
    return RING_FRACTIONS.map((f) => {
      const ring: Point[] = [];
      for (let k = 0; k < RING_POINTS; k++) {
        const a = (k / RING_POINTS) * Math.PI * 2;
        const lx = Math.cos(a) * g.radius * f, lz = Math.sin(a) * g.radius * f;
        const y1 = -lz * sa, z1 = lz * ca;
        ring.push([g.x + lx * cb - y1 * sb, g.y + lx * sb + y1 * cb, g.z + z1]);
      }
      return ring;
    });
  });

  // Look at the middle of the galaxies, from far enough to fit the outer ring
  // of the farthest one.
  const n = Math.max(1, galaxies.length);
  let cx = galaxies.reduce((s, g) => s + g.x, 0) / n;
  let cy = galaxies.reduce((s, g) => s + g.y, 0) / n;
  let cz = galaxies.reduce((s, g) => s + g.z, 0) / n;
  const reachOf = (g: (typeof galaxies)[number]) => Math.hypot(g.x - cx, g.y - cy, g.z - cz) + g.radius * RING_FRACTIONS[3]!;
  // Step toward whichever galaxy reaches farthest, less each time, until the
  // view is centred on the space they take up and not on where most of them are.
  for (let round = 1; galaxies.length > 1 && round <= 200; round++) {
    const far = galaxies.reduce((a, b) => (reachOf(b) > reachOf(a) ? b : a));
    cx += (far.x - cx) / (round + 1); cy += (far.y - cy) / (round + 1); cz += (far.z - cz) / (round + 1);
  }
  const reach = Math.max(0, ...galaxies.map(reachOf));
  const home: Camera = { tx: cx, ty: cy, tz: cz, yaw: 0.5, pitch: 0.7, dist: reach > 0 ? Math.max(NEAR, reach * FIT) : 1320 };
  // A sky that fits from 1320 away lets the camera back off to 2400 and its
  // target wander 1100 from the middle. A wider sky scales both with it.
  const scale = Math.max(1, home.dist / 1320);
  const limits: Limits = { near: NEAR, far: 2400 * scale, cx, cy, cz, reach: 1100 * scale };
  // Focusing a galaxy brings the camera to 2.6 of its radius (chart.ts), and
  // that must count as close, while the opening view of several must not.
  const wide = 3 * Math.max(0, ...galaxies.map((g) => g.radius));

  const next = rand(20270101);
  const far: Sky["far"] = [];
  for (let i = 0; i < 700; i++) {
    const u = next() * 2 - 1, a = next() * 6.28, r = (2600 + next() * 1800) * scale, q = Math.sqrt(1 - u * u);
    far.push({ x: Math.cos(a) * q * r, y: u * r, z: Math.sin(a) * q * r, s: 0.5 + next() * 0.9 });
  }

  return { data, index: new Map(stars.map((s, i) => [s.path, i])), links, recent, rings, far, home, limits, wide };
}

/**
 * The stars closest to star `i` in space. Position comes from the meaning of
 * a note's text, so only stars that have an embedding are considered.
 */
export function nearest(sky: Sky, i: number, count = 3): number[] {
  const stars = sky.data.stars, s = stars[i]!;
  const found: { j: number; d: number }[] = [];
  stars.forEach((o, j) => {
    if (j !== i && o.embedded) found.push({ j, d: (o.x - s.x) ** 2 + (o.y - s.y) ** 2 + (o.z - s.z) ** 2 });
  });
  return found.sort((a, b) => a.d - b.d).slice(0, count).map((f) => f.j);
}
