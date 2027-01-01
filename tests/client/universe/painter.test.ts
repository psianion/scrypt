// tests/client/universe/painter.test.ts
import { describe, test, expect } from "bun:test";
import { projector, type Camera } from "../../../src/client/universe/camera";
import { makeFrame, paintChart, paintMarks, place, type Marks, type Palette } from "../../../src/client/universe/painter";
import { buildSky } from "../../../src/client/universe/sky";
import type { UniverseStar } from "../../../src/shared/universe-types";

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

/** A sky of these stars alone: no galaxies, no backdrop. */
function skyOf(stars: UniverseStar[], links: [number, number][] = []) {
  const sky = buildSky({ model: "test", galaxies: [], constellations: [], stars, links }, NOW);
  sky.far = [];
  return sky;
}

/** Stands in for a 2D context: remembers the name of every method called, and the text drawn. */
function recorder() {
  const calls: string[] = [], texts: string[] = [];
  const g = new Proxy({} as Record<string, unknown>, {
    get(props, key: string) {
      if (key in props) return props[key];
      if (key === "measureText") return (text: string) => ({ width: text.length * 7 });
      if (key === "createPattern") return () => null;
      return (...args: unknown[]) => {
        calls.push(key);
        if (key === "fillText") texts.push(String(args[0]));
      };
    },
    set(props, key: string, value) {
      props[key] = value;
      return true;
    },
  });
  return { g: g as unknown as CanvasRenderingContext2D, calls, texts };
}

function paint(stars: UniverseStar[], marks: Marks = plain, links: [number, number][] = []) {
  const sky = skyOf(stars, links), frame = makeFrame(sky), proj = projector(cam, view);
  place(sky, frame, proj, view, cam, marks);
  const chart = recorder(), top = recorder();
  paintChart(chart.g, sky, frame, proj, view, cam, palette, null);
  paintMarks(top.g, sky, frame, proj, cam, palette, marks);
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
});
