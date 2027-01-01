import { useMemo } from "react";
import { Link } from "react-router";
import { daysSince, nearest, type Sky } from "../universe/sky";
import type { NoteIncomingEdge } from "../../shared/types";
import { isGeneratedNotePath } from "../../server/note-filter";
import "./NoteContextPanel.css";

interface Props {
  path: string;
  /** The sky from GET /api/universe, or null while it is on its way. */
  sky: Sky | null;
  /** The edges that point at this note, as the note API reports them. */
  incoming?: NoteIncomingEdge[];
}

const WIDTH = 268;
const HEIGHT = 150;
// Room kept clear around the stars. The top is deeper because the note's
// title is written above its star.
const PAD = { top: 42, side: 18, bottom: 14 };

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * Where the chart puts each star of the note's constellation, by star index.
 * The stars are flattened onto the two axes along which they spread the
 * most, then scaled by one factor and centred so that they fit the box.
 */
function layoutChart(sky: Sky, index: number): Map<number, { x: number; y: number }> {
  const stars = sky.data.stars;
  const group = stars[index]!.constellation;
  // A note with no embedding yet belongs to no constellation and stands alone.
  const members = group < 0 ? [index] : stars.flatMap((s, i) => (s.constellation === group ? [i] : []));
  const [across, down] = (["x", "y", "z"] as const)
    .map((axis) => {
      const values = members.map((i) => stars[i]![axis]);
      const min = Math.min(...values);
      return { axis, min, span: Math.max(...values) - min };
    })
    .sort((a, b) => b.span - a.span);
  const w = WIDTH - 2 * PAD.side;
  const h = HEIGHT - PAD.top - PAD.bottom;
  const scale = Math.min(w / (across.span || 1), down.span ? h / down.span : Infinity);
  const left = PAD.side + (w - across.span * scale) / 2;
  const top = PAD.top + (h - down.span * scale) / 2;
  return new Map(
    members.map((i) => [
      i,
      {
        x: round(left + (stars[i]![across.axis] - across.min) * scale),
        y: round(top + (stars[i]![down.axis] - down.min) * scale),
      },
    ]),
  );
}

function SkyChart({ sky, index }: { sky: Sky; index: number }) {
  const stars = sky.data.stars;
  const star = stars[index]!;
  const constellation = sky.data.constellations[star.constellation];
  const points = useMemo(() => layoutChart(sky, index), [sky, index]);
  const here = points.get(index)!;

  const lines = (constellation?.edges ?? [])
    .flatMap(([a, b]) => {
      const p = points.get(a);
      const q = points.get(b);
      return p && q ? [`M${p.x} ${p.y}L${q.x} ${q.y}`] : [];
    })
    .join("");
  // Links to notes outside this constellation are off the chart; the panel
  // lists them under "Linked notes". Each curve bows a quarter of its length.
  const curves = (sky.links[index] ?? [])
    .flatMap((other) => {
      const q = points.get(other);
      if (!q) return [];
      const cx = round((here.x + q.x) / 2 - (q.y - here.y) / 4);
      const cy = round((here.y + q.y) / 2 + (q.x - here.x) / 4);
      return [`M${here.x} ${here.y}Q${cx} ${cy} ${q.x} ${q.y}`];
    })
    .join("");
  // The title is anchored to the side of the box its star is nearer, so that
  // it stays inside.
  const anchor = here.x < WIDTH / 3 ? "start" : here.x > (WIDTH * 2) / 3 ? "end" : "middle";

  return (
    <svg
      role="img"
      aria-label={
        constellation ? `This note among the other ${constellation.name} notes` : "This note in the sky"
      }
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="note-about-chart"
    >
      <path d={lines} className="note-about-lines" />
      <g className="note-about-stars">
        {[...points].map(([i, p]) =>
          i === index ? null : <circle key={i} cx={p.x} cy={p.y} r={round(1.4 + stars[i]!.size * 0.6)} />,
        )}
      </g>
      <circle cx={here.x} cy={here.y} r={3.6} className="note-about-here" />
      <circle cx={here.x} cy={here.y} r={9} className="note-about-ring" />
      <path d={curves} className="note-about-links" />
      <text x={here.x} y={here.y - 22} textAnchor={anchor} className="note-about-title">
        {star.title.length > 30 ? `${star.title.slice(0, 29)}…` : star.title}
      </text>
    </svg>
  );
}

export function NoteContextPanel({ path, sky, incoming = [] }: Props) {
  const index = sky?.index.get(path);
  if (!sky || index === undefined) {
    return (
      <aside className="note-about" aria-label="About this note">
        {sky && <p>This note is not in the sky yet.</p>}
      </aside>
    );
  }

  const stars = sky.data.stars;
  const star = stars[index]!;
  const constellation = sky.data.constellations[star.constellation];
  const near = star.embedded ? nearest(sky, index) : [];

  // The sky's links, joined with the edges the note API reports: an edge adds
  // its reason, and a note the sky does not hold yet.
  const linked = new Map<string, { title: string; project: string; reason?: string }>();
  for (const other of sky.links[index] ?? []) {
    const s = stars[other]!;
    linked.set(s.path, { title: s.title, project: s.project });
  }
  for (const edge of incoming) {
    // A project's generated index lists every note; it is not a link to this one.
    if (isGeneratedNotePath(edge.source)) continue;
    const s = stars[sky.index.get(edge.source) ?? -1];
    const known = linked.get(edge.source) ?? {
      title: s?.title ?? edge.source.split("/").pop()!.replace(/\.md$/, ""),
      project: s?.project ?? "",
    };
    linked.set(edge.source, { ...known, reason: edge.reason ?? known.reason });
  }

  const days = daysSince(star.modified);
  const details = [
    days === null ? null : days === 0 ? "Changed today." : `Changed ${days} ${days === 1 ? "day" : "days"} ago.`,
    constellation ? `Part of ${constellation.name}.` : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <aside className="note-about" aria-label="About this note">
      <h2 className="atlas-label">In the sky</h2>
      <SkyChart sky={sky} index={index} />
      <Link
        to={`/graph?focus=${encodeURIComponent(path)}`}
        className="atlas-press atlas-pill note-about-show"
      >
        Show in Universe
      </Link>

      {near.length > 0 && (
        <>
          <h3 className="atlas-label">Nearest by meaning</h3>
          {near.map((other) => (
            <Link key={other} to={`/note/${stars[other]!.path}`} className="atlas-press atlas-row">
              <span className="atlas-row-name">{stars[other]!.title}</span>
            </Link>
          ))}
        </>
      )}

      {linked.size > 0 && (
        <>
          <h3 className="atlas-label">Linked notes</h3>
          {[...linked].map(([linkedPath, note]) => (
            <Link
              key={linkedPath}
              to={`/note/${linkedPath}`}
              title={note.reason}
              className="atlas-press atlas-row"
            >
              <span className="atlas-row-name">{note.title}</span>
              <span className="atlas-row-note">{note.project}</span>
            </Link>
          ))}
        </>
      )}

      {details && (
        <>
          <h3 className="atlas-label">Details</h3>
          <p>{details}</p>
        </>
      )}
    </aside>
  );
}
