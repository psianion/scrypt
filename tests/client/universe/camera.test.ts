// tests/client/universe/camera.test.ts
import { describe, test, expect } from "bun:test";
import {
  axes, focal, pan, pick, projector, step, zoomAt,
  type Camera, type Limits,
} from "../../../src/client/universe/camera";

const view = { w: 1200, h: 800 };
const limits: Limits = { near: 140, far: 2400, cx: 0, cy: 0, cz: 0, reach: 1100 };
const camera = (): Camera => ({ tx: 40, ty: -25, tz: 60, yaw: 0.5, pitch: 0.42, dist: 900 });

/** The world point at target depth that shows at screen position (x, y). */
function under(cam: Camera, x: number, y: number): [number, number, number] {
  const scale = focal(view) / cam.dist, a = axes(cam.yaw, cam.pitch);
  const px = (x - view.w / 2) / scale, py = (y - view.h / 2) / scale;
  return [cam.tx + px * a.rx + py * a.dx, cam.ty + px * a.ry + py * a.dy, cam.tz + px * a.rz + py * a.dz];
}

function settle(cam: Camera, goal: Camera) {
  const spin = { vy: 0, vp: 0 };
  for (let i = 0; i < 400; i++) step(cam, goal, spin, 0.05, false, false);
}

const fromCentre = (c: Camera) => Math.hypot(c.tx - limits.cx, c.ty - limits.cy, c.tz - limits.cz);

describe("chart camera", () => {
  test("a point at the camera target projects to the screen centre", () => {
    const cam = camera();
    const p = projector(cam, view)(cam.tx, cam.ty, cam.tz)!;
    expect(p[0]).toBeCloseTo(600, 6);
    expect(p[1]).toBeCloseTo(400, 6);
    expect(p[3]).toBeCloseTo(cam.dist, 6);
  });

  test("a point behind the camera is not projected", () => {
    const cam: Camera = { tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 0, dist: 500 };
    expect(projector(cam, view)(0, 0, -600)).toBeNull();
  });

  test("zooming at a screen point keeps the world point under it in place", () => {
    for (const factor of [0.55, 1.47]) {
      const cam = camera(), goal = camera();
      const point = under(cam, 900, 250);
      zoomAt(goal, view, limits, 900, 250, factor);
      expect(goal.dist).toBeCloseTo(900 * factor, 6);
      settle(cam, goal);
      const p = projector(cam, view)(...point)!;
      expect(Math.abs(p[0] - 900)).toBeLessThan(0.5);
      expect(Math.abs(p[1] - 250)).toBeLessThan(0.5);
    }
  });

  test("zoom stops at the near and far limits", () => {
    const goal = camera();
    for (let i = 0; i < 20; i++) zoomAt(goal, view, limits, 600, 400, 0.55);
    expect(goal.dist).toBe(limits.near);
    for (let i = 0; i < 20; i++) zoomAt(goal, view, limits, 600, 400, 1.47);
    expect(goal.dist).toBe(limits.far);
  });

  test("panning by (dx, dy) moves a point at target depth by (dx, dy)", () => {
    const cam = camera(), goal = camera();
    const point = under(cam, 700, 300);
    pan(cam, goal, view, limits, 37, -22);
    const moved = projector(cam, view)(...point)!;
    expect(moved[0]).toBeCloseTo(737, 4);
    expect(moved[1]).toBeCloseTo(278, 4);
    settle(cam, goal);
    const rested = projector(cam, view)(...point)!;
    expect(rested[0]).toBeCloseTo(737, 4);
    expect(rested[1]).toBeCloseTo(278, 4);
  });

  test("the target cannot leave the bound", () => {
    const off: Limits = { ...limits, cx: 200, cy: -50, cz: 80, reach: 300 };
    const cam = camera(), goal = camera();
    for (let i = 0; i < 30; i++) pan(cam, goal, view, off, -400, 260);
    expect(Math.hypot(goal.tx - off.cx, goal.ty - off.cy, goal.tz - off.cz)).toBeLessThanOrEqual(300 + 1e-6);

    const zoomed = camera();
    for (let i = 0; i < 30; i++) zoomAt(zoomed, view, limits, 0, 0, i % 2 ? 0.3 : 3);
    expect(fromCentre(zoomed)).toBeLessThanOrEqual(limits.reach + 1e-6);
  });

  test("the camera eases toward its goal at the same pace whatever the frame rate", () => {
    const goal: Camera = { ...camera(), tx: 400, dist: 300, yaw: 1.2 };
    const one = camera(), two = camera();
    step(one, goal, { vy: 0, vp: 0 }, 0.04, false, false);
    step(two, goal, { vy: 0, vp: 0 }, 0.02, false, false);
    step(two, goal, { vy: 0, vp: 0 }, 0.02, false, false);
    expect(one.tx).toBeGreaterThan(40);
    expect(one.tx).toBeLessThan(400);
    expect(two.tx).toBeCloseTo(one.tx, 6);
    expect(two.dist).toBeCloseTo(one.dist, 6);
    expect(two.yaw).toBeCloseTo(one.yaw, 6);
  });

  test("with reduced motion the camera jumps to its goal and does not spin", () => {
    const cam = camera(), goal: Camera = { ...camera(), tx: 400, dist: 300, yaw: 1.2 };
    const spin = { vy: 1.5, vp: 0 };
    step(cam, goal, spin, 0.016, true, false);
    expect(cam.tx).toBeCloseTo(400, 9);
    expect(cam.dist).toBeCloseTo(300, 9);
    expect(cam.yaw).toBeCloseTo(1.2, 9);
    expect(goal.yaw).toBe(1.2);
  });

  test("a spin left by a drag turns the sky, then dies out", () => {
    const cam = camera(), goal = camera(), spin = { vy: 1.5, vp: -0.8 };
    step(cam, goal, spin, 0.016, false, true);
    expect(goal.yaw).toBe(0.5);
    for (let i = 0; i < 200; i++) step(cam, goal, spin, 0.016, false, false);
    expect(goal.yaw).toBeGreaterThan(0.5);
    expect(goal.pitch).toBeLessThan(0.42);
    expect(spin).toEqual({ vy: 0, vp: 0 });
  });
});

describe("picking", () => {
  const xs = [10, 100, 104], ys = [10, 100, 100];

  test("returns the nearest point within the radius", () => {
    expect(pick(xs, ys, [1, 1, 1], 103, 101)).toBe(2);
    expect(pick(xs, ys, [1, 1, 1], 99, 101)).toBe(1);
    expect(pick(xs, ys, null, 20, 20)).toBe(0);
  });

  test("returns -1 when nothing is within the radius", () => {
    expect(pick(xs, ys, [1, 1, 1], 50, 50)).toBe(-1);
    expect(pick(xs, ys, [1, 1, 1], 10, 27)).toBe(-1);
    expect(pick(xs, ys, [1, 1, 1], 50, 50, 60)).toBe(0);
  });

  test("skips points that are off screen", () => {
    expect(pick(xs, ys, [1, 1, 0], 103, 101)).toBe(1);
    expect(pick(xs, ys, [0, 1, 1], 10, 10)).toBe(-1);
  });
});
