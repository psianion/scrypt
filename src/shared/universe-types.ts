// src/shared/universe-types.ts
//
// The sky served by GET /api/universe: every project is a galaxy, every note
// a star placed by the meaning of its text, and the notes of one topic are
// joined into a constellation. Positions are plain world coordinates; the
// client only projects and draws them.

export interface UniverseGalaxy {
  project: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  /** Two angles that tip the galaxy's disc, in radians. */
  tilt: [number, number];
  count: number;
}

export interface UniverseConstellation {
  id: number;
  project: string;
  name: string;
  /** Where its label goes: the middle of its stars. */
  x: number;
  y: number;
  z: number;
  /** Pairs of indices into `stars`: the shortest tree joining its notes. */
  edges: [number, number][];
}

export interface UniverseStar {
  path: string;
  title: string;
  project: string;
  doc_type: string | null;
  /** Index into `constellations`, or -1 for a note with no embedding yet. */
  constellation: number;
  x: number;
  y: number;
  z: number;
  /** 0.8 for a note with no links, growing with each note it is linked to, up to 5. */
  size: number;
  modified: string | null;
  embedded: boolean;
}

export interface UniverseResponse {
  model: string;
  galaxies: UniverseGalaxy[];
  constellations: UniverseConstellation[];
  stars: UniverseStar[];
  /** Explicit links between notes, as pairs of indices into `stars`. */
  links: [number, number][];
}
