/** Road classification and the drivable road network. */
import type { Projection } from '../geo.ts';

/** An OpenStreetMap way as returned by Overpass with `out body geom`. */
export interface OsmWay {
  id: number;
  nodes: number[];
  geometry: { lat: number; lon: number }[];
  tags: Record<string, string>;
}

export type Surface = 'paved' | 'unpaved' | 'unknown';

export const DRIVABLE = [
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service', 'track', 'road',
];

const PAVED = new Set([
  'asphalt', 'concrete', 'paved', 'chipseal', 'paving_stones', 'sett', 'cobblestone',
  'concrete:plates', 'concrete:lanes', 'metal', 'wood',
]);

/**
 * 1. surface tag, then tracktype. 2. track is unpaved; residential and larger
 * are paved. 3. unclassified and service stay unknown (alleys count as paved).
 */
export function classify(tags: Record<string, string>): Surface {
  if (tags.surface) return PAVED.has(tags.surface) ? 'paved' : 'unpaved';
  if (tags.tracktype) return tags.tracktype === 'grade1' ? 'paved' : 'unpaved';
  const h = tags.highway;
  if (h === 'track') return 'unpaved';
  if ((h === 'service' && tags.service !== 'alley') || h === 'unclassified' || h === 'road') return 'unknown';
  return 'paved';
}

/** Roads the public cannot drive: no candidates on them and no routes through them. */
export function isClosed(tags: Record<string, string>): boolean {
  const v = tags.motor_vehicle ?? tags.vehicle ?? tags.access;
  return v === 'private' || v === 'no';
}

export interface Edge {
  u: number;
  v: number;
  len: number;
  way: number;
}

export interface Network {
  ways: { surface: Surface; closed: boolean; tags: Record<string, string>; id: number }[];
  /** Node positions in projected metres. */
  x: number[];
  y: number[];
  edges: Edge[];
  /** Edge indices per node. */
  adj: number[][];
  /** For edges on unknown-surface ways: id of the connected unknown stretch; otherwise -1. */
  stretch: Int32Array;
}

export function buildNetwork(input: OsmWay[], proj: Projection): Network {
  const index = new Map<number, number>();
  const net: Network = { ways: [], x: [], y: [], edges: [], adj: [], stretch: new Int32Array(0) };
  for (const w of input) {
    if (!w.tags?.highway || !DRIVABLE.includes(w.tags.highway) || !w.nodes || !w.geometry) continue;
    const wi = net.ways.push({ surface: classify(w.tags), closed: isClosed(w.tags), tags: w.tags, id: w.id }) - 1;
    let prev = -1;
    w.nodes.forEach((id, i) => {
      let n = index.get(id);
      if (n === undefined) {
        n = net.x.push(proj.x(w.geometry[i].lon)) - 1;
        net.y.push(proj.y(w.geometry[i].lat));
        net.adj.push([]);
        index.set(id, n);
      }
      if (prev >= 0 && prev !== n) {
        const e = net.edges.push({ u: prev, v: n, len: Math.hypot(net.x[n] - net.x[prev], net.y[n] - net.y[prev]), way: wi }) - 1;
        net.adj[prev].push(e);
        net.adj[n].push(e);
      }
      prev = n;
    });
  }
  net.stretch = unknownStretches(net);
  return net;
}

function unknownStretches(net: Network): Int32Array {
  const parent = new Int32Array(net.x.length).map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const unknown = (e: Edge) => net.ways[e.way].surface === 'unknown';
  for (const e of net.edges) if (unknown(e)) parent[find(e.u)] = find(e.v);
  return Int32Array.from(net.edges, (e) => (unknown(e) ? find(e.u) : -1));
}
