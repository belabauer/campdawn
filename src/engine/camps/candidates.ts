/** Possible campsite positions along roads that are not paved. */
import type { Network } from './roads.ts';

export interface Candidate {
  x: number;
  y: number;
  edge: number;
  /** Position along the edge, 0 at u, 1 at v. */
  t: number;
}

export const SPACING_M = 100;
const MIN_GAP_M = 40;

/** Every SPACING_M along open unpaved/unknown roads, plus dead ends and junctions. */
export function placeCandidates(net: Network): Candidate[] {
  const out: Candidate[] = [];
  const taken = new Map<string, Candidate[]>();
  const add = (edge: number, t: number) => {
    const e = net.edges[edge];
    const x = net.x[e.u] + t * (net.x[e.v] - net.x[e.u]);
    const y = net.y[e.u] + t * (net.y[e.v] - net.y[e.u]);
    const cx = Math.floor(x / MIN_GAP_M), cy = Math.floor(y / MIN_GAP_M);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        if (taken.get(`${cx + i},${cy + j}`)?.some((c) => Math.hypot(c.x - x, c.y - y) < MIN_GAP_M)) return;
      }
    }
    const c = { x, y, edge, t };
    out.push(c);
    const key = `${cx},${cy}`;
    const list = taken.get(key);
    if (list) list.push(c);
    else taken.set(key, [c]);
  };
  const usable = (edge: number) => {
    const w = net.ways[net.edges[edge].way];
    return w.surface !== 'paved' && !w.closed && w.tags.bridge !== 'yes' && w.tags.tunnel !== 'yes';
  };

  // Dead ends and junctions first, so the spacing rule does not drop them.
  net.adj.forEach((edges, node) => {
    if (edges.length === 2) return;
    const edge = edges.find(usable);
    if (edge !== undefined) add(edge, net.edges[edge].u === node ? 0 : 1);
  });

  // Edges are stored in way order, so the running distance carries along a way.
  let way = -1, since = 0;
  net.edges.forEach((e, i) => {
    if (e.way !== way) { way = e.way; since = SPACING_M / 2; }
    if (!usable(i)) return;
    let d = SPACING_M - since;
    for (; d <= e.len; d += SPACING_M) add(i, d / e.len);
    since = e.len - (d - SPACING_M);
  });
  return out;
}
