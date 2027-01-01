// src/client/universe/chart.ts
//
// Runs the star chart on a canvas: owns the camera, repaints every frame, and
// turns the pointer and the wheel into turning, moving, zooming and picking.
import {
  MAX_PITCH, clamp, pan, pick, projector, step, zoomAt,
  type Camera, type Spin, type View,
} from "./camera";
import { makeFrame, makeGrain, paintChart, paintMarks, place, type Frame, type Marks, type Palette } from "./painter";
import type { Sky } from "./sky";

export interface ChartEvents {
  /** A star was clicked. */
  onStar(index: number): void;
  /** A galaxy was clicked in the wide view. */
  onGalaxy(index: number): void;
}

export interface Chart {
  /**
   * Shows a sky. The first one with stars is framed whole; later ones keep the
   * camera where it is. A sky with no stars leaves the chart blank.
   */
  setSky(sky: Sky): void;
  setMarks(marks: Omit<Marks, "hover">): void;
  flyToStar(index: number): void;
  flyToGalaxy(index: number): void;
  showAll(): void;
  /** Zooms about the middle of the chart; a factor below 1 comes closer. */
  zoom(factor: number): void;
  destroy(): void;
}

function readPalette(): Palette {
  const root = document.documentElement, css = getComputedStyle(root);
  const read = (name: string) => css.getPropertyValue(name).trim();
  return {
    ground: read("--bg"),
    ink: read("--text"),
    accent: read("--accent"),
    serif: read("--font-chart"),
    light: root.getAttribute("data-theme") === "light",
  };
}

export function createChart(canvas: HTMLCanvasElement, events: ChartEvents): Chart {
  const g = canvas.getContext("2d");
  const grain = makeGrain();
  const view: View = { w: 0, h: 0 };
  const spin: Spin = { vy: 0, vp: 0 };
  const marks: Marks = { hover: -1, selected: -1, focus: null, match: null };
  let sky: Sky | null = null;
  let frame: Frame | null = null;
  let cam: Camera = { tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 0, dist: 1 };
  let goal: Camera = { ...cam };
  let palette = readPalette();
  // Pointers that are down, by id, with their position on the canvas.
  const pointers = new Map<number, [number, number]>();
  let dragging = false, mode: "turn" | "pan" = "turn", button = 0;
  let moved = 0, last: [number, number] = [0, 0], lastT = 0;
  let pinch: { d: number; x: number; y: number } | null = null;

  const theme = new MutationObserver(() => { palette = readPalette(); });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let still = motion?.matches ?? false;
  const onMotion = () => { still = motion!.matches; };
  motion?.addEventListener("change", onMotion);

  function flyTo(x: number, y: number, z: number, dist: number) {
    goal.tx = x; goal.ty = y; goal.tz = z; goal.dist = dist;
    spin.vy = 0; spin.vp = 0;
  }

  let raf = 0, before = 0;
  function tick(now: number) {
    raf = requestAnimationFrame(tick);
    const dt = clamp((now - (before || now)) / 1000, 0.001, 0.05);
    before = now;
    if (!sky || !frame) return;
    step(cam, goal, spin, dt, still, dragging);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    view.w = w; view.h = h;
    const proj = projector(cam, view);
    place(sky, frame, proj, view, cam, marks);
    if (!g) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.setLineDash([]);
    g.fillStyle = palette.ground;
    g.fillRect(0, 0, w, h);
    if (sky.data.stars.length === 0) return;
    paintChart(g, sky, frame, proj, view, cam, palette, grain);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    paintMarks(g, sky, frame, proj, cam, palette, marks);
  }
  raf = requestAnimationFrame(tick);

  const at = (e: MouseEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const pinchState = () => {
    const [a, b] = Array.from(pointers.values()) as [[number, number], [number, number]];
    return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 };
  };

  function onDown(e: PointerEvent) {
    const p = at(e);
    pointers.set(e.pointerId, p);
    canvas.setPointerCapture?.(e.pointerId);
    if (pointers.size === 2) { pinch = pinchState(); moved = 99; return; }
    dragging = true; moved = 0; last = p; lastT = e.timeStamp;
    mode = e.button === 2 || e.button === 1 || e.shiftKey ? "pan" : "turn";
    button = e.button;
    spin.vy = 0; spin.vp = 0;
    canvas.style.cursor = mode === "pan" ? "move" : "grabbing";
  }

  function onMove(e: PointerEvent) {
    if (!sky || !frame) return;
    const p = at(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
    if (pointers.size === 2 && pinch) {
      const now = pinchState();
      pan(cam, goal, view, sky.limits, now.x - pinch.x, now.y - pinch.y);
      if (now.d > 8) zoomAt(goal, view, sky.limits, now.x, now.y, pinch.d / now.d);
      pinch = now;
      return;
    }
    if (dragging) {
      const dx = p[0] - last[0], dy = p[1] - last[1];
      moved += Math.abs(dx) + Math.abs(dy);
      if (mode === "pan") pan(cam, goal, view, sky.limits, dx, dy);
      else {
        const dyaw = -dx * 0.0042, dpitch = dy * 0.0042;
        const span = Math.max(0.004, (e.timeStamp - lastT) / 1000);
        goal.yaw += dyaw;
        goal.pitch = clamp(goal.pitch + dpitch, -MAX_PITCH, MAX_PITCH);
        // Remember the speed of the hand, so the sky keeps turning a little on release.
        spin.vy = clamp(spin.vy * 0.6 + (dyaw / span) * 0.2, -2.2, 2.2);
        spin.vp = clamp(spin.vp * 0.6 + (dpitch / span) * 0.2, -2.2, 2.2);
      }
      last = p; lastT = e.timeStamp;
      return;
    }
    marks.hover = pick(frame.x, frame.y, frame.on, p[0], p[1]);
    canvas.style.cursor = marks.hover >= 0 ? "pointer" : "grab";
  }

  function onUp(e: PointerEvent) {
    const p = at(e);
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!dragging) return;
    const click = moved < 6 && button === 0 && mode === "turn";
    // A hand that stopped before letting go means no spin.
    if (e.timeStamp - lastT > 90 || mode === "pan") { spin.vy = 0; spin.vp = 0; }
    dragging = false;
    canvas.style.cursor = "grab";
    if (!click || !sky || !frame) return;
    const star = pick(frame.x, frame.y, frame.on, p[0], p[1]);
    if (star >= 0) { events.onStar(star); return; }
    if (cam.dist > sky.wide) {
      const galaxy = pick(frame.gx, frame.gy, null, p[0], p[1], 100);
      if (galaxy >= 0) events.onGalaxy(galaxy);
    }
  }

  function onLeave() { marks.hover = -1; }

  function onDouble(e: MouseEvent) {
    if (!sky) return;
    const p = at(e);
    zoomAt(goal, view, sky.limits, p[0], p[1], 0.55);
  }

  function noMenu(e: Event) { e.preventDefault(); }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    if (!sky) return;
    let d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    if (e.ctrlKey) d *= 2.4; // a trackpad pinch arrives as small steps with ctrl held
    d = clamp(d, -260, 260);
    const p = at(e);
    zoomAt(goal, view, sky.limits, p[0], p[1], Math.exp(d * 0.0016));
  }

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("dblclick", onDouble);
  canvas.addEventListener("contextmenu", noMenu);
  // Not passive, so it may cancel the event and the page behind does not scroll.
  canvas.addEventListener("wheel", onWheel, { passive: false });

  return {
    setSky(next) {
      if (!sky || sky.data.stars.length === 0) { cam = { ...next.home }; goal = { ...next.home }; }
      sky = next;
      frame = makeFrame(next);
      marks.hover = -1;
    },
    setMarks(next) { Object.assign(marks, next); },
    flyToStar(index) {
      const s = sky?.data.stars[index];
      // Come closer only when far away: the neighbourhood should stay in view.
      if (s) flyTo(s.x, s.y, s.z, Math.min(goal.dist, 520));
    },
    flyToGalaxy(index) {
      const gal = sky?.data.galaxies[index];
      if (gal) flyTo(gal.x, gal.y, gal.z, gal.radius * 2.6);
    },
    showAll() {
      if (sky) flyTo(sky.home.tx, sky.home.ty, sky.home.tz, sky.home.dist);
    },
    zoom(factor) {
      if (sky) zoomAt(goal, view, sky.limits, view.w / 2, view.h / 2, factor);
    },
    destroy() {
      cancelAnimationFrame(raf);
      theme.disconnect();
      motion?.removeEventListener("change", onMotion);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("dblclick", onDouble);
      canvas.removeEventListener("contextmenu", noMenu);
      canvas.removeEventListener("wheel", onWheel);
    },
  };
}
