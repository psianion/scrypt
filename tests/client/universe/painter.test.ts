// tests/client/universe/painter.test.ts
import { describe, test, expect } from "bun:test";
import { projector, type Camera } from "../../../src/client/universe/camera";
import { makeFrame, paintChart, paintMarks, place, starRadius, type Marks, type Palette } from "../../../src/client/universe/painter";
import { buildSky } from "../../../src/client/universe/sky";
import type { UniverseGalaxy, UniverseStar } from "../../../src/shared/universe-types";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const view = { w: 1200, h: 800 };
const cam: Camera = { tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 0, dist: 300 };
const palette: Palette = { ground: "#000", ink: "#fff", accent: "#f00", serif: "serif", light: false };
const plain: Marks = { hover: -1, selected: -1, focus: null, match: null };

function star(title: string, x: number, more: Partial<UniverseStar> = {}): UniverseStar {
  return {
    path: `${title}.md`, title, project: "p", doc_type: null, constellation: -1,
    x, y: 0, z: 0, size: 1, modified: null, embedded: true, ...more,
  };
}

function galaxy(project: string, x: number): UniverseGalaxy {
  return { project, x, y: 0, z: 0, radius: 100, tilt: [0.5, 0.2], count: 1 };
}

/** A sky of these stars and galaxies alone: no backdrop. */
function skyOf(stars: UniverseStar[], links: [number, number][] = [], galaxies: UniverseGalaxy[] = []) {
  const sky = buildSky({ model: "test", galaxies, constellations: [], stars, links }, NOW);
  sky.far = [];
  return sky;
}

/** Stands in for a 2D context: remembers the name of every method called, and the text drawn, with its place. */
function recorder() {
  const calls: string[] = [], texts: string[] = [];
  const drawn: { text: string; x: number; y: number; align: unknown }[] = [];
  const g = new Proxy({} as Record<string, unknown>, {
    get(props, key: string) {
      if (key in props) return props[key];
      if (key === "measureText") return (text: string) => ({ width: text.length * 7 });
      if (key === "createPattern") return () => null;
      return (...args: unknown[]) => {
        calls.push(key);
        if (key === "fillText") {
          texts.push(String(args[0]));
          drawn.push({ text: String(args[0]), x: Number(args[1]), y: Number(args[2]), align: props.textAlign });
        }
      };
    },
    set(props, key: string, value) {
      props[key] = value;
      return true;
    },
  });
  return { g: g as unknown as CanvasRenderingContext2D, calls, texts, drawn };
}

function paint(
  stars: UniverseStar[],
  marks: Marks = plain,
  links: [number, number][] = [],
  galaxies: UniverseGalaxy[] = [],
  from: Camera = cam,
) {
  const sky = skyOf(stars, links, galaxies), frame = makeFrame(sky), proj = projector(from, view);
  place(sky, frame, proj, view, from, marks);
  const chart = recorder(), top = recorder();
  paintChart(chart.g, sky, frame, proj, view, from, palette, null);
  paintMarks(top.g, sky, frame, proj, from, palette, marks);
  return { frame, chart, top };
}

const count = (calls: string[], name: string) => calls.filter((c) => c === name).length;

describe("chart painter", () => {
  test("a star with an embedding is a filled disc", () => {
    const { chart } = paint([star("a", 0)]);
    expect(count(chart.calls, "arc")).toBe(1);
    expect(count(chart.calls, "fill")).toBe(1);
  });

  test("a star without an embedding is a ring with no fill", () => {
    const { chart } = paint([star("a", 0, { embedded: false })]);
    expect(count(chart.calls, "arc")).toBe(1);
    expect(count(chart.calls, "fill")).toBe(0);
    expect(chart.calls.at(-1)).toBe("stroke");
  });

  test("only a note changed in the last 30 days has rays", () => {
    const fresh = paint([star("a", 0, { modified: "2026-12-15T00:00:00Z" })]);
    expect(count(fresh.chart.calls, "lineTo")).toBe(8);
    const old = paint([star("a", 0, { modified: "2026-11-15T00:00:00Z" })]);
    expect(count(old.chart.calls, "lineTo")).toBe(0);
    const never = paint([star("a", 0)]);
    expect(count(never.chart.calls, "lineTo")).toBe(0);
  });

  test("a star is drawn bigger the bigger its size, close up and far away", () => {
    for (const scale of [0.5, 1.5]) {
      const radii = [0.8, 1.6, 2.5, 5].map((size) => starRadius(size, scale));
      expect(radii).toEqual([...radii].sort((a, b) => a - b));
      expect(radii[3]!).toBeGreaterThan(radii[0]! * 3);
    }
  });

  test("the name of a constellation goes above its stars, not on them", () => {
    const stars = [star("a", -40, { constellation: 0, y: -30 }), star("b", 0, { constellation: 0 }), star("c", 40, { constellation: 0, y: 30 })];
    const sky = buildSky({
      model: "test", galaxies: [{ ...galaxy("p", 0), radius: 200 }], stars, links: [],
      constellations: [{ id: 0, project: "p", name: "topic", x: 0, y: 0, z: 0, edges: [] }],
    }, NOW);
    const frame = makeFrame(sky), proj = projector(cam, view), top = recorder();
    place(sky, frame, proj, view, cam, plain);
    paintMarks(top.g, sky, frame, proj, cam, palette, plain);
    expect(top.texts).toEqual(["topic"]);
    expect(top.drawn[0]!.y).toBeLessThan(Math.min(...frame.y) - starRadius(1, frame.scale[0]!));
  });

  test("a star off screen is not drawn", () => {
    const { frame, chart } = paint([star("a", 5000)]);
    expect(frame.on[0]).toBe(0);
    expect(count(chart.calls, "arc")).toBe(0);
  });

  test("a search lights its matches and dims the rest", () => {
    const { frame } = paint([star("a", 0), star("b", 40)], { ...plain, match: Uint8Array.of(0, 1) });
    expect(Array.from(frame.flag)).toEqual([1, 2]);
  });

  test("the hovered star and its links are lit, joined by arcs and named", () => {
    const stars = [star("a", 0), star("b", 80), star("c", -80)];
    const { frame, top } = paint(stars, { ...plain, hover: 0, match: Uint8Array.of(0, 0, 0) }, [[0, 1]]);
    expect(Array.from(frame.flag)).toEqual([2, 2, 1]);
    expect(count(top.calls, "quadraticCurveTo")).toBe(1);
    expect(count(top.calls, "arc")).toBe(1);
    expect(top.texts).toEqual(["a", "b"]);
  });

  test("with nothing hovered or selected no link or label is drawn", () => {
    const { top } = paint([star("a", 0), star("b", 80)], plain, [[0, 1]]);
    expect(top.calls).toEqual([]);
  });

  // From 1000 away a world unit is 0.76 px, so these galaxies are 76 px across
  // the radius and centred near (600, 400).
  const far: Camera = { ...cam, dist: 1000 };

  test("from far away every galaxy is named, even where the names would collide", () => {
    const galaxies = [galaxy("first", 0), galaxy("second", 10), galaxy("third", -10), galaxy("fourth", 0)];
    const { top } = paint([star("a", 0)], plain, [], galaxies, far);
    expect(top.texts).toEqual(["first", "second", "third", "fourth"]);
    const [first, second, third, fourth] = top.drawn;
    // Above the galaxy, then below it, then from its right edge, then above after all.
    // Its disc is tilted, so on screen it ends well short of its 76 px radius.
    expect(first).toMatchObject({ x: 600, align: "center" });
    expect(first!.y).toBeLessThan(400 - 10);
    expect(first!.y).toBeGreaterThan(400 - 76);
    expect(second!.y).toBeGreaterThan(400 + 24);
    expect(second!.y).toBeLessThan(400 + 76 + 24);
    expect(third).toMatchObject({ align: "left" });
    expect(third!.x).toBeGreaterThan(600 - 7.6 + 50);
    expect(third!.x).toBeLessThan(600 - 7.6 + 76 + 6);
    expect(fourth).toMatchObject({ x: 600, y: first!.y, align: "center" });
  });

  test("the name of a star gives way to the name of a galaxy", () => {
    // The galaxy's name is 24 px tall and a star's 19, each with 6 px below the baseline.
    const clear = (name: { y: number }, other: { y: number }) => other.y >= name.y + 25 || other.y <= name.y - 30;
    const at = paint([star("a", 0)], plain, [], [galaxy("home", 0)], far).top.drawn[0]!.y;
    // With the star just under the galaxy's name its own would sit on it, and
    // with the star just above so would the place below the star.
    for (const up of [400 - at - 12, 400 - at + 24]) {
      const { top } = paint([star("a", 0, { y: -up / 0.76 })], { ...plain, hover: 0 }, [], [galaxy("home", 0)], far);
      expect(top.texts).toEqual(["home", "a"]);
      const [name, title] = top.drawn;
      expect(name!.y).toBe(at);
      expect(clear(name!, title!)).toBe(true);
    }
  });
});
