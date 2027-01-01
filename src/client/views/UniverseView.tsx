// src/client/views/UniverseView.tsx
//
// The vault as a star chart: every project is a galaxy, every note a star,
// every topic a constellation. The chart itself is drawn by ../universe; this
// view fetches the sky and lays the panels over it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Maximize, Minus, Plus, Search, X } from "lucide-react";
import { api } from "../api";
import { useStore } from "../store";
import { createChart, type Chart } from "../universe/chart";
import { buildSky, daysSince, nearest, type Sky } from "../universe/sky";
import "./UniverseView.css";

function changedLabel(modified: string | null): string | null {
  const days = daysSince(modified);
  if (days === null) return null;
  if (days === 0) return "Changed today";
  return `Changed ${days} ${days === 1 ? "day" : "days"} ago`;
}

export function UniverseView() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // /graph?focus=<path> opens with that note selected.
  const wanted = params.get("focus");
  const vaultRevision = useStore((s) => s.vaultRevision);
  const openTab = useStore((s) => s.openTab);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const [sky, setSky] = useState<Sky | null>(null);
  const [failed, setFailed] = useState(false);
  // Kept as a path and a project name, not as indices, so they survive a refetch.
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Set<string> | null>(null);

  const load = useCallback(() => {
    setFailed(false);
    api.universe()
      .then((data) => setSky(buildSky(data)))
      .catch(() => setFailed(true));
  }, []);

  useEffect(load, [load]);

  // The vault changed: fetch again, once for a burst of saves.
  const revisionAtMount = useRef(vaultRevision);
  useEffect(() => {
    if (vaultRevision === revisionAtMount.current) return;
    const timer = setTimeout(load, 1500);
    return () => clearTimeout(timer);
  }, [vaultRevision, load]);

  const stars = sky?.data.stars ?? [];
  const galaxies = sky?.data.galaxies ?? [];
  const empty = sky !== null && stars.length === 0;
  const selected = (selectedPath !== null ? sky?.index.get(selectedPath) : undefined) ?? -1;

  function select(index: number) {
    const star = stars[index];
    if (!star) return;
    chartRef.current?.flyToStar(index);
    setSelectedPath(star.path);
    setFocus(star.project);
  }

  function focusGalaxy(index: number) {
    const galaxy = galaxies[index];
    if (!galaxy) return;
    chartRef.current?.flyToGalaxy(index);
    setFocus(galaxy.project);
    setSelectedPath(null);
  }

  function showAll() {
    chartRef.current?.showAll();
    setFocus(null);
    setSelectedPath(null);
  }

  // The chart is made once and keeps the callbacks it was given, so they go
  // through a ref to reach the sky of the current render.
  const handlers = useRef({ select, focusGalaxy });
  handlers.current = { select, focusGalaxy };

  useEffect(() => {
    const chart = createChart(canvasRef.current!, {
      onStar: (index) => handlers.current.select(index),
      onGalaxy: (index) => handlers.current.focusGalaxy(index),
    });
    chartRef.current = chart;
    return () => {
      chart.destroy();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (sky) chartRef.current?.setSky(sky);
  }, [sky]);

  const loaded = sky !== null;
  useEffect(() => {
    const index = wanted !== null ? sky?.index.get(wanted) : undefined;
    if (index !== undefined) select(index);
    // Once per link, when the sky first arrives: a refetch must not pull the
    // camera back to the note.
  }, [loaded, wanted]);

  // Ask the app's search as well, once the typing pauses.
  const q = query.trim();
  useEffect(() => {
    if (!q) {
      setFound(null);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      api.graphSearch(q).then(
        (res) => { if (!stale) setFound(new Set(res.hits.map((h) => h.path))); },
        () => {},
      );
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q]);

  // The stars a search lights up: a title that contains the text, or a search hit.
  const lit = useMemo(() => {
    if (!sky || !q) return null;
    const needle = q.toLowerCase();
    const flags = new Uint8Array(sky.data.stars.length);
    let count = 0;
    sky.data.stars.forEach((s, i) => {
      if (s.title.toLowerCase().includes(needle) || found?.has(s.path)) {
        flags[i] = 1;
        count++;
      }
    });
    return { flags, count };
  }, [sky, q, found]);

  useEffect(() => {
    chartRef.current?.setMarks({ selected, focus, match: lit?.flags ?? null });
  }, [sky, selected, focus, lit]);

  const star = stars[selected];
  const constellation = star ? sky!.data.constellations[star.constellation] : undefined;
  const near = useMemo(
    () => (sky && selected >= 0 && sky.data.stars[selected]!.embedded ? nearest(sky, selected) : []),
    [sky, selected],
  );
  const links = sky?.links[selected] ?? [];
  const changed = star ? changedLabel(star.modified) : null;

  return (
    <div className="universe" data-testid="universe-view">
      <canvas
        ref={canvasRef}
        className="universe-canvas"
        role="img"
        aria-label="Star map of projects. Each galaxy is a project, each star is a note, and each constellation is a topic."
      />

      {failed && !sky && (
        <div className="universe-notice" role="alert">
          <p className="universe-notice-title">Could not load the sky.</p>
          <button type="button" className="universe-button" onClick={load}>
            Try again
          </button>
        </div>
      )}

      {empty && (
        <div className="universe-notice">
          <p className="universe-notice-title">The sky is empty.</p>
          <p>Every note you write becomes a star.</p>
          <Link to="/notes" className="universe-button">
            Write a note
          </Link>
        </div>
      )}

      {sky && !empty && (
        <div className="universe-overlay">
          <div className="universe-row">
            <nav className="universe-panel universe-crumbs" aria-label="Position">
              <button type="button" className="universe-chip universe-crumb" onClick={showAll}>
                Universe
              </button>
              {focus !== null && (
                <>
                  <span aria-hidden="true">/</span>
                  <button
                    type="button"
                    className="universe-chip universe-crumb"
                    onClick={() => focusGalaxy(galaxies.findIndex((g) => g.project === focus))}
                  >
                    {focus}
                  </button>
                </>
              )}
              {constellation && (
                <>
                  <span aria-hidden="true">/</span>
                  <button type="button" className="universe-chip universe-crumb" onClick={() => select(selected)}>
                    {constellation.name}
                  </button>
                </>
              )}
            </nav>
            <label className="universe-panel universe-search">
              <Search size={14} strokeWidth={2} aria-hidden="true" />
              <input
                type="search"
                aria-label="Search notes"
                placeholder="Search the sky"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {lit && (
                <span className="universe-search-count">
                  {lit.count === 1 ? "1 star" : `${lit.count} stars`}
                </span>
              )}
            </label>
          </div>

          <div className="universe-middle">
            <nav className="universe-panel universe-projects" aria-label="Projects">
              {galaxies.map((galaxy, index) => (
                <button
                  key={galaxy.project}
                  type="button"
                  className="universe-chip universe-item"
                  aria-current={galaxy.project === focus ? "true" : undefined}
                  onClick={() => focusGalaxy(index)}
                >
                  <span className="universe-item-name">{galaxy.project}</span>
                  <span className="universe-item-note">{galaxy.count}</span>
                </button>
              ))}
            </nav>

            {star && (
              <aside className="universe-panel universe-card" aria-label="Selected note">
                <div className="universe-card-meta">
                  <span>{[constellation?.name, star.doc_type].filter(Boolean).join(" · ")}</span>
                  <button
                    type="button"
                    className="universe-chip universe-card-close"
                    aria-label="Close note"
                    onClick={() => setSelectedPath(null)}
                  >
                    <X size={12} strokeWidth={2} aria-hidden="true" />
                  </button>
                </div>
                <h2 className="universe-card-title">{star.title}</h2>
                {changed && <div className="universe-card-changed">{changed}</div>}
                {near.length > 0 && (
                  <>
                    <h3 className="universe-card-head">Nearest by meaning</h3>
                    {near.map((index) => (
                      <button
                        key={index}
                        type="button"
                        className="universe-chip universe-item universe-card-item"
                        onClick={() => select(index)}
                      >
                        {stars[index]!.title}
                      </button>
                    ))}
                  </>
                )}
                <h3 className="universe-card-head">{links.length > 0 ? "Linked notes" : "No linked notes yet"}</h3>
                {links.map((index) => (
                  <button
                    key={index}
                    type="button"
                    className="universe-chip universe-item universe-card-item"
                    onClick={() => select(index)}
                  >
                    <span className="universe-item-name">{stars[index]!.title}</span>
                    <span className="universe-item-note">{stars[index]!.project}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className="universe-button universe-card-open"
                  onClick={() => {
                    openTab(star.path, star.title);
                    navigate(`/note/${star.path}`);
                  }}
                >
                  Open note
                </button>
              </aside>
            )}
          </div>

          <div className="universe-row universe-foot">
            <span className="universe-hint">
              Drag to turn. Scroll to zoom. Right-drag to move. Rays mark notes changed this month.
            </span>
            <div className="universe-panel universe-camera" role="group" aria-label="Camera">
              <button
                type="button"
                className="universe-chip"
                aria-label="Zoom out"
                title="Zoom out"
                onClick={() => chartRef.current?.zoom(1.47)}
              >
                <Minus size={14} strokeWidth={2} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="universe-chip"
                aria-label="Zoom in"
                title="Zoom in"
                onClick={() => chartRef.current?.zoom(0.68)}
              >
                <Plus size={14} strokeWidth={2} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="universe-chip"
                aria-label="Show everything"
                title="Show everything"
                onClick={showAll}
              >
                <Maximize size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
