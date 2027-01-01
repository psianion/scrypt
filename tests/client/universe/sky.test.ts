// tests/client/universe/sky.test.ts
import { describe, test, expect } from "bun:test";
import { axes, projector } from "../../../src/client/universe/camera";
import { buildSky, daysSince, nearest } from "../../../src/client/universe/sky";
import type { UniverseResponse, UniverseStar } from "../../../src/shared/universe-types";

const NOW = Date.parse("2027-01-01T12:00:00Z");

function star(path: string, project: string, x: number, more: Partial<UniverseStar> = {}): UniverseStar {
  return {
    path, title: path, project, doc_type: null, constellation: 0,
    x, y: 0, z: 0, size: 1, modified: null, embedded: true, ...more,
  };
}

const data: UniverseResponse = {
  model: "test",
  galaxies: [
    { project: "garden", x: -900, y: 120, z: 300, radius: 170, tilt: [0.5, 0.2], count: 3 },
    { project: "kitchen", x: 700, y: -200, z: -400, radius: 230, tilt: [1.1, -0.6], count: 1 },
  ],
  constellations: [],
  stars: [
    star("a.md", "garden", -910, { modified: "2026-12-20T09:00:00Z" }),
    star("b.md", "garden", -890, { modified: "2026-10-01T09:00:00Z" }),
    star("c.md", "garden", -850, { embedded: false }),
    star("d.md", "kitchen", 700),
  ],
  links: [[0, 3], [1, 0]],
};

describe("buildSky", () => {
  const sky = buildSky(data, NOW);

  test("lists each star's links in both directions", () => {
    expect(sky.links).toEqual([[3, 1], [0], [], [0]]);
    expect(sky.index.get("c.md")).toBe(2);
  });

  test("marks the notes changed in the last 30 days", () => {
    expect(Array.from(sky.recent)).toEqual([1, 0, 0, 0]);
  });

  test("draws four rings around each galaxy, in the plane of its tilted disc", () => {
    data.galaxies.forEach((g, i) => {
      // The disc's normal: the server's `place` applied to (0, 1, 0).
      const normal = [-Math.cos(g.tilt[0]) * Math.sin(g.tilt[1]), Math.cos(g.tilt[0]) * Math.cos(g.tilt[1]), Math.sin(g.tilt[0])];
      expect(sky.rings[i]!.length).toBe(4);
      [0.36, 0.62, 0.88, 1.14].forEach((fraction, r) => {
        for (const p of sky.rings[i]![r]!) {
          const d = [p[0] - g.x, p[1] - g.y, p[2] - g.z];
          expect(Math.hypot(d[0]!, d[1]!, d[2]!)).toBeCloseTo(g.radius * fraction, 6);
          expect(d[0]! * normal[0]! + d[1]! * normal[1]! + d[2]! * normal[2]!).toBeCloseTo(0, 6);
        }
      });
    });
  });

  test("the home camera looks at the middle of the space the galaxies take up and fits them all", () => {
    // The two that reach farthest from it reach about equally far.
    const { tx, ty, tz } = sky.home;
    const reach = data.galaxies.map((g) => Math.hypot(g.x - tx, g.y - ty, g.z - tz) + g.radius * 1.14).sort((a, b) => b - a);
    expect(reach[1]! / reach[0]!).toBeGreaterThan(0.95);
    for (const view of [{ w: 1440, h: 900 }, { w: 600, h: 900 }]) {
      const proj = projector(sky.home, view);
      for (const ring of sky.rings.map((rings) => rings[3]!)) {
        for (const point of ring) {
          const p = proj(...point)!;
          expect(p[0]).toBeGreaterThan(0);
          expect(p[0]).toBeLessThan(view.w);
          expect(p[1]).toBeGreaterThan(0);
          expect(p[1]).toBeLessThan(view.h);
        }
      }
    }
    expect(sky.limits.far).toBeGreaterThan(sky.home.dist);
  });

  test("the home camera is close enough that the galaxies fill the view", () => {
    const { tx, ty, tz, yaw, pitch } = sky.home;
    const extent = Math.max(...data.galaxies.map((g) => Math.hypot(g.x - tx, g.y - ty, g.z - tz) + g.radius * 1.14));
    // A point that far to the side of the target lands 46% of the shorter side from the middle.
    const side = axes(yaw, pitch), view = { w: 1440, h: 900 };
    const p = projector(sky.home, view)(tx + side.rx * extent, ty + side.ry * extent, tz + side.rz * extent)!;
    expect(p[0] - view.w / 2).toBeCloseTo(0.5 * 900, 6);
  });

  test("the home camera comes no closer than the near limit", () => {
    const small = buildSky({ ...data, galaxies: [{ ...data.galaxies[0]!, radius: 40 }] }, NOW);
    expect(small.home.dist).toBe(small.limits.near);
  });

  test("galaxies are named from the home view, constellations once a galaxy is in focus", () => {
    expect(sky.wide).toBeLessThan(sky.home.dist);
    // The chart flies to 2.6 of a galaxy's radius to focus it.
    for (const g of data.galaxies) expect(g.radius * 2.6).toBeLessThan(sky.wide);
  });

  test("an empty sky still gives a camera", () => {
    const none = buildSky({ model: "test", galaxies: [], constellations: [], stars: [], links: [] }, NOW);
    expect(none.home.dist).toBeGreaterThan(0);
    expect(none.rings).toEqual([]);
  });
});

describe("nearest", () => {
  test("gives the closest stars that have an embedding, nearest first", () => {
    const sky = buildSky(data, NOW);
    expect(nearest(sky, 0)).toEqual([1, 3]);
    expect(nearest(sky, 3, 1)).toEqual([1]);
  });
});

describe("daysSince", () => {
  test("counts whole days, and gives null without a date", () => {
    expect(daysSince("2026-12-29T11:00:00Z", NOW)).toBe(3);
    expect(daysSince("2027-01-01T08:00:00Z", NOW)).toBe(0);
    expect(daysSince(null, NOW)).toBeNull();
    expect(daysSince("not a date", NOW)).toBeNull();
  });
});
