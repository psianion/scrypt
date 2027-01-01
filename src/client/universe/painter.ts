// src/client/universe/painter.ts
//
// Draws the sky as an engraved star chart on a 2D canvas: orbit rings,
// constellations, rayed stars, then the links and labels on top.
import { clamp, type Camera, type Project, type View } from "./camera";
import { rand, type Sky } from "./sky";

export interface Palette {
  ground: string;
  ink: string;
  accent: string;
  /** Font family of the labels. */
  serif: string;
  light: boolean;
}

/** Where everything landed on screen in the current frame. */
export interface Frame {
  x: Float32Array;
  y: Float32Array;
  /** Pixels per world unit at the star. */
  scale: Float32Array;
  /** Fading with depth, 0.1 (far) to 1 (near). */
  alpha: Float32Array;
  /** 1 when the star is on screen. */
  on: Uint8Array;
  /** 0 plain, 1 dimmed by a search, 2 lit (a match, or the marked note and its links). */
  flag: Uint8Array;
  /** Screen centre and scale of each galaxy; NaN when it is behind the camera. */
  gx: Float32Array;
  gy: Float32Array;
  gs: Float32Array;
}

export interface Marks {
  hover: number;
  selected: number;
  /** The project in focus, whose constellations alone are named. */
  focus: string | null;
  /** While a search is on: 1 for each star that matches it. */
  match: Uint8Array | null;
}

const TAU = Math.PI * 2;
// Fill strength of a star by bucket: far, middle, near, dimmed, lit.
const STRENGTH = [0.4, 0.7, 1, 0.13, 1];

/** Radius of a star on screen, in pixels. `scale` is pixels per world unit there. */
export const starRadius = (size: number, scale: number) => clamp(size * scale * 1.9, 0.8, 18);

export function makeFrame(sky: Sky): Frame {
  const n = sky.data.stars.length, g = sky.data.galaxies.length;
  return {
    x: new Float32Array(n), y: new Float32Array(n), scale: new Float32Array(n), alpha: new Float32Array(n),
    on: new Uint8Array(n), flag: new Uint8Array(n),
    gx: new Float32Array(g), gy: new Float32Array(g), gs: new Float32Array(g),
  };
}

/** A tile of fine black and white specks, laid over the chart like paper grain. */
export function makeGrain(): HTMLCanvasElement | null {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 128;
  const g = tile.getContext("2d");
  if (!g) return null;
  const next = rand(99);
  for (let i = 0; i < 3200; i++) {
    g.fillStyle = next() < 0.5 ? `rgba(0,0,0,${0.1 + next() * 0.25})` : `rgba(255,255,255,${0.1 + next() * 0.25})`;
    g.fillRect(Math.floor(next() * 128), Math.floor(next() * 128), 1, 1);
  }
  return tile;
}

/** Projects every star and galaxy into `frame`, and flags the stars to light or dim. */
export function place(sky: Sky, frame: Frame, proj: Project, view: View, cam: Camera, marks: Marks): void {
  const { stars, galaxies } = sky.data;
  const fog = cam.dist * 2.4 + 500;
  for (let i = 0; i < stars.length; i++) {
    const s = stars[i]!, p = proj(s.x, s.y, s.z);
    frame.on[i] = 0;
    frame.flag[i] = marks.match ? (marks.match[i] ? 2 : 1) : 0;
    if (!p || p[0] < -40 || p[0] > view.w + 40 || p[1] < -40 || p[1] > view.h + 40) continue;
    frame.x[i] = p[0]; frame.y[i] = p[1]; frame.scale[i] = p[2];
    frame.alpha[i] = clamp(1.35 - p[3] / fog, 0.1, 1);
    frame.on[i] = 1;
  }
  const anchor = marks.hover >= 0 ? marks.hover : marks.selected;
  if (anchor >= 0) {
    frame.flag[anchor] = 2;
    for (const l of sky.links[anchor]!) frame.flag[l] = 2;
  }
  for (let i = 0; i < galaxies.length; i++) {
    const gal = galaxies[i]!, p = proj(gal.x, gal.y, gal.z);
    frame.gx[i] = p ? p[0] : NaN; frame.gy[i] = p ? p[1] : NaN; frame.gs[i] = p ? p[2] : NaN;
  }
}

// `list` holds x, y, radius for each disc. Hollow ones are drawn as a ring.
function discs(g: CanvasRenderingContext2D, list: number[], color: string, alpha: number, hollow: boolean): void {
  if (!list.length) return;
  g.globalAlpha = alpha;
  g.beginPath();
  for (let i = 0; i < list.length; i += 3) {
    const r = hollow ? Math.max(2, list[i + 2]!) : list[i + 2]!;
    g.moveTo(list[i]! + r, list[i + 1]!);
    g.arc(list[i]!, list[i + 1]!, r, 0, TAU);
  }
  if (hollow) { g.strokeStyle = color; g.lineWidth = 1; g.stroke(); }
  else { g.fillStyle = color; g.fill(); }
}

/** The chart itself: far stars, orbit rings, constellation lines, stars, grain. */
export function paintChart(
  g: CanvasRenderingContext2D,
  sky: Sky,
  frame: Frame,
  proj: Project,
  view: View,
  cam: Camera,
  palette: Palette,
  grain: HTMLCanvasElement | null,
): void {
  const { stars, constellations } = sky.data;
  const ink = palette.ink;
  // The far stars follow the camera almost fully, so they barely shift.
  const stipple: number[] = [];
  for (const f of sky.far) {
    const p = proj(f.x + cam.tx * 0.9, f.y + cam.ty * 0.9, f.z + cam.tz * 0.9);
    if (p) stipple.push(p[0], p[1], 0.45 + f.s * 0.4);
  }
  discs(g, stipple, ink, 0.3, false);

  g.strokeStyle = ink; g.lineWidth = 0.7;
  for (const rings of sky.rings) {
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r]!;
      g.globalAlpha = r === 0 ? 0.5 : 0.32;
      g.setLineDash(r < 2 ? [] : [1.5, 4.5]);
      g.beginPath();
      let open = false;
      for (let k = 0; k <= ring.length; k++) {
        const pt = ring[k % ring.length]!, p = proj(pt[0], pt[1], pt[2]);
        if (!p) { open = false; continue; }
        if (open) g.lineTo(p[0], p[1]);
        else { g.moveTo(p[0], p[1]); open = true; }
      }
      g.stroke();
    }
  }
  g.setLineDash([]);

  g.globalAlpha = 0.5; g.lineWidth = 0.7; g.beginPath();
  for (const c of constellations) {
    for (const [a, b] of c.edges) {
      if (!frame.on[a] || !frame.on[b]) continue;
      g.moveTo(frame.x[a]!, frame.y[a]!);
      g.lineTo(frame.x[b]!, frame.y[b]!);
    }
  }
  g.stroke();

  // Stars are gathered into buckets and filled bucket by bucket; the rays of
  // recently changed notes go into one path, stroked before the discs.
  const solid: number[][] = [[], [], [], [], []], hollow: number[][] = [[], [], [], [], []];
  g.globalAlpha = 1; g.lineWidth = 0.8; g.beginPath();
  for (let i = 0; i < stars.length; i++) {
    if (!frame.on[i]) continue;
    const s = stars[i]!, x = frame.x[i]!, y = frame.y[i]!;
    const r = starRadius(s.size, frame.scale[i]!);
    const lists = s.embedded ? solid : hollow;
    if (frame.flag[i] === 1) { lists[3]!.push(x, y, r); continue; }
    if (frame.flag[i] === 2) { lists[4]!.push(x, y, Math.max(3.2, Math.min(r * 1.3, r + 2))); continue; }
    lists[frame.alpha[i]! > 0.8 ? 2 : frame.alpha[i]! > 0.45 ? 1 : 0]!.push(x, y, r);
    if (sky.recent[i] && r > 1.6) {
      for (let k = 0; k < 8; k++) {
        // Rays stay short on a big star, so they do not reach its neighbours.
        const a = k * 0.7854, len = r + Math.min(r, 5) * (k % 2 ? 0.9 : 2.1), from = r + Math.min(r, 5) * 0.35;
        g.moveTo(x + Math.cos(a) * from, y + Math.sin(a) * from);
        g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      }
    }
  }
  g.stroke();
  for (let b = 0; b < STRENGTH.length; b++) {
    const color = b === 4 ? palette.accent : ink;
    discs(g, solid[b]!, color, STRENGTH[b]!, false);
    discs(g, hollow[b]!, color, STRENGTH[b]!, true);
  }

  const pattern = grain && g.createPattern(grain, "repeat");
  if (pattern) {
    g.globalCompositeOperation = palette.light ? "multiply" : "source-over";
    g.globalAlpha = palette.light ? 0.16 : 0.09;
    g.fillStyle = pattern;
    g.fillRect(0, 0, view.w, view.h);
  }
}

/** What goes on top: the links of the hovered or selected note, and every label. */
export function paintMarks(
  g: CanvasRenderingContext2D,
  sky: Sky,
  frame: Frame,
  proj: Project,
  cam: Camera,
  palette: Palette,
  marks: Marks,
): void {
  const { stars, galaxies, constellations } = sky.data;
  const anchor = marks.hover >= 0 ? marks.hover : marks.selected;
  const links = anchor >= 0 ? sky.links[anchor]! : [];
  if (anchor >= 0 && frame.on[anchor]) {
    const ax = frame.x[anchor]!, ay = frame.y[anchor]!;
    g.lineWidth = 1.4; g.strokeStyle = palette.accent; g.globalAlpha = 0.9;
    for (const l of links) {
      if (!frame.on[l]) continue;
      const bx = frame.x[l]!, by = frame.y[l]!;
      const mx = (ax + bx) / 2 - (by - ay) * 0.18, my = (ay + by) / 2 + (bx - ax) * 0.18;
      g.beginPath(); g.moveTo(ax, ay); g.quadraticCurveTo(mx, my, bx, by); g.stroke();
    }
    g.globalAlpha = 1;
    g.beginPath(); g.arc(ax, ay, Math.max(10, starRadius(stars[anchor]!.size, frame.scale[anchor]!) + 5), 0, TAU); g.stroke();
  }

  const placed: number[][] = [];
  // How many of `placed` are galaxy names. They go in first, and no other label covers one.
  let names = 0;
  const hits = (box: number[], count: number) => {
    for (let i = 0; i < count; i++) {
      const r = placed[i]!;
      if (box[0]! < r[2]! && box[2]! > r[0]! && box[1]! < r[3]! && box[3]! > r[1]!) return true;
    }
    return false;
  };
  // Writes `text` at the first of `spots` that no other label is on. A spot is
  // x, the baseline y, and whether x is the left end of the text, not its
  // middle. With no spot free the label is left out, unless `force`: then it
  // takes the first spot, moved down until it is off every galaxy name.
  const label = (text: string, spots: [number, number, boolean?][], weight: number, tall: number, alpha: number, force = false) => {
    g.font = `italic ${weight} ${tall}px ${palette.serif}`;
    const width = g.measureText(text).width + 12;
    const boxAt = ([x, y, left]: [number, number, boolean?]) => {
      const from = left ? x - 6 : x - width / 2;
      return [from, y - tall - 3, from + width, y + 6];
    };
    let spot = spots.find((s) => !hits(boxAt(s), placed.length));
    if (!spot) {
      if (!force) return;
      spot = [...spots[0]!];
      while (hits(boxAt(spot), names)) spot[1] += tall + 9;
    }
    placed.push(boxAt(spot));
    g.textAlign = spot[2] ? "left" : "center";
    g.globalAlpha = 0.9; g.lineWidth = 4; g.lineJoin = "round"; g.strokeStyle = palette.ground;
    g.strokeText(text, spot[0], spot[1]);
    g.globalAlpha = alpha; g.fillStyle = palette.ink;
    g.fillText(text, spot[0], spot[1]);
    g.globalAlpha = 1;
  };
  // A star's name goes above it, or below when that is taken.
  const starLabel = (i: number, force = false) => {
    const x = frame.x[i]!, y = frame.y[i]!, off = Math.max(16, starRadius(stars[i]!.size, frame.scale[i]!) + 9);
    label(stars[i]!.title, [[x, y - off], [x, y + off + 8]], 600, 16, 1, force);
  };

  // From far away the galaxies are named; closer in, the constellations.
  const wide = cam.dist > sky.wide;
  if (wide) {
    // A galaxy is always named: above it, else below it, else to its right,
    // and above it after all when every one of those is taken.
    galaxies.forEach((gal, i) => {
      if (Number.isNaN(frame.gx[i]!)) return;
      // Where its disc ends on screen: a tilted one is lower than its radius.
      const x = frame.gx[i]!, y = frame.gy[i]!;
      let up = 0, down = 0, right = 0;
      for (const pt of sky.rings[i]![2]!) {
        const p = proj(pt[0], pt[1], pt[2]);
        if (!p) continue;
        up = Math.max(up, y - p[1]); down = Math.max(down, p[1] - y); right = Math.max(right, p[0] - x);
      }
      label(gal.project, [[x, y - up - 10], [x, y + down + 24], [x + right + 6, y + 7, true]], 600, 21, 1, true);
    });
    names = placed.length;
  }
  const named: number[] = [];
  if (marks.hover >= 0) named.push(marks.hover);
  if (marks.selected >= 0 && marks.selected !== marks.hover) named.push(marks.selected);
  for (const l of links) if (!named.includes(l)) named.push(l);
  named.forEach((i, k) => {
    if (frame.on[i]) starLabel(i, k < 2);
  });
  if (!wide) {
    const extents = new Map<number, { x: number; top: number; bottom: number }>();
    stars.forEach((s, i) => {
      if (!frame.on[i] || s.constellation < 0) return;
      const r = starRadius(s.size, frame.scale[i]!), x = frame.x[i]!, top = frame.y[i]! - r, bottom = frame.y[i]! + r;
      const box = extents.get(s.constellation);
      if (!box) { extents.set(s.constellation, { x, top, bottom }); return; }
      if (top < box.top) { box.top = top; box.x = x; }
      if (bottom > box.bottom) box.bottom = bottom;
    });
    for (const c of constellations) {
      if (marks.focus !== null && c.project !== marks.focus) continue;
      const p = proj(c.x, c.y, c.z);
      if (!p || p[3] >= cam.dist * 1.9) continue;
      // The name goes above the topmost star on screen, else below the lowest, not on the stars.
      const box = extents.get(c.id);
      if (box) label(c.name, [[box.x, box.top - 14], [box.x, box.bottom + 26]], 500, 16, 0.85);
    }
    if (marks.match) {
      let shown = 0;
      for (let i = 0; i < stars.length && shown < 10; i++) {
        if (frame.on[i] && marks.match[i] && !named.includes(i)) {
          starLabel(i);
          shown++;
        }
      }
    }
  }
}
