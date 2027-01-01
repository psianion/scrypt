// src/client/universe/camera.ts
//
// The camera of the star chart. It looks at a target point from a distance,
// turned by yaw and pitch. Plain maths with no DOM, so it can be tested.

export interface Camera {
  tx: number;
  ty: number;
  tz: number;
  yaw: number;
  pitch: number;
  dist: number;
}

/** The size of the chart on screen, in CSS pixels. */
export interface View {
  w: number;
  h: number;
}

/** How near and far the camera may go, and the sphere its target stays inside. */
export interface Limits {
  near: number;
  far: number;
  cx: number;
  cy: number;
  cz: number;
  reach: number;
}

/** How fast the sky is still turning after a drag, in radians per second. */
export interface Spin {
  vy: number;
  vp: number;
}

/** Screen x, screen y, pixels per world unit, and depth from the camera. */
export type Projected = [number, number, number, number];
export type Project = (x: number, y: number, z: number) => Projected | null;

export const MAX_PITCH = 1.3;

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Pixels per world unit at one unit of depth. */
export const focal = (view: View) => 0.95 * Math.min(view.w, view.h);

/** The screen's right (r) and down (d) directions in the world, for the camera angles given. */
export function axes(yaw: number, pitch: number) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  return { rx: cy, ry: 0, rz: -sy, dx: -sy * sp, dy: cp, dz: -cy * sp };
}

/** Maps world points to the screen. Points behind or too near the camera give null. */
export function projector(cam: Camera, view: View): Project {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const f = focal(view), halfW = view.w / 2, halfH = view.h / 2;
  return (x, y, z) => {
    const dx = x - cam.tx, dy = y - cam.ty, dz = z - cam.tz;
    const x1 = dx * cy - dz * sy, z1 = dx * sy + dz * cy;
    const y2 = dy * cp - z1 * sp, z2 = dy * sp + z1 * cp;
    const depth = z2 + cam.dist;
    if (depth < 24) return null;
    const s = f / depth;
    return [halfW + x1 * s, halfH + y2 * s, s, depth];
  };
}

/** Keeps the target near the galaxies, so the view cannot drift into nothing. */
export function bound(goal: Camera, limits: Limits): void {
  const x = goal.tx - limits.cx, y = goal.ty - limits.cy, z = goal.tz - limits.cz;
  const d = Math.sqrt(x * x + y * y + z * z);
  if (d > limits.reach) {
    const k = limits.reach / d;
    goal.tx = limits.cx + x * k;
    goal.ty = limits.cy + y * k;
    goal.tz = limits.cz + z * k;
  }
}

/** Zooms by a factor, keeping the point under (x, y) where it is on screen. */
export function zoomAt(goal: Camera, view: View, limits: Limits, x: number, y: number, factor: number): void {
  const next = clamp(goal.dist * factor, limits.near, limits.far), f = next / goal.dist;
  const scale = focal(view) / goal.dist;
  if (scale > 0) {
    const px = (x - view.w / 2) / scale, py = (y - view.h / 2) / scale;
    const a = axes(goal.yaw, goal.pitch);
    goal.tx += (px * a.rx + py * a.dx) * (1 - f);
    goal.ty += (px * a.ry + py * a.dy) * (1 - f);
    goal.tz += (px * a.rz + py * a.dz) * (1 - f);
  }
  goal.dist = next;
  bound(goal, limits);
}

/** Moves the view with the hand: the sky follows the pointer exactly. */
export function pan(cam: Camera, goal: Camera, view: View, limits: Limits, dx: number, dy: number): void {
  const scale = focal(view) / cam.dist;
  if (!(scale > 0)) return;
  const a = axes(cam.yaw, cam.pitch);
  const mx = -(dx / scale) * a.rx - (dy / scale) * a.dx;
  const my = -(dx / scale) * a.ry - (dy / scale) * a.dy;
  const mz = -(dx / scale) * a.rz - (dy / scale) * a.dz;
  goal.tx += mx; goal.ty += my; goal.tz += mz;
  cam.tx += mx; cam.ty += my; cam.tz += mz;
  bound(goal, limits);
}

/**
 * Moves the camera toward its goal by `dt` seconds. The easing is by elapsed
 * time, so it feels the same at any frame rate. While `spin` is not zero and
 * nothing holds the sky, the goal keeps turning and slows down. With `still`
 * (reduced motion) the camera jumps straight to the goal and never spins.
 */
export function step(cam: Camera, goal: Camera, spin: Spin, dt: number, still: boolean, held: boolean): void {
  const kMove = still ? 1 : 1 - Math.exp(-dt * 6.5), kTurn = still ? 1 : 1 - Math.exp(-dt * 18);
  if (!held && !still && (spin.vy || spin.vp)) {
    goal.yaw += spin.vy * dt;
    goal.pitch = clamp(goal.pitch + spin.vp * dt, -MAX_PITCH, MAX_PITCH);
    const decay = Math.exp(-dt * 7);
    spin.vy *= decay; spin.vp *= decay;
    if (Math.abs(spin.vy) < 0.004) spin.vy = 0;
    if (Math.abs(spin.vp) < 0.004) spin.vp = 0;
  }
  cam.tx += (goal.tx - cam.tx) * kMove;
  cam.ty += (goal.ty - cam.ty) * kMove;
  cam.tz += (goal.tz - cam.tz) * kMove;
  cam.dist += (goal.dist - cam.dist) * kMove;
  cam.yaw += (goal.yaw - cam.yaw) * kTurn;
  cam.pitch += (goal.pitch - cam.pitch) * kTurn;
}

/**
 * The index of the point on screen nearest to (x, y) within `radius` pixels,
 * or -1. Where `on` is given, points whose entry is 0 are skipped.
 */
export function pick(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  on: ArrayLike<number> | null,
  x: number,
  y: number,
  radius = 16,
): number {
  let best = -1, bestD = radius * radius;
  for (let i = 0; i < xs.length; i++) {
    if (on && !on[i]) continue;
    const dx = xs[i]! - x, dy = ys[i]! - y, d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}
