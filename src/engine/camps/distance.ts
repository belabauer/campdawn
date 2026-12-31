/** Distance from pavement: in a straight line and by road. */
import type { Candidate } from './candidates.ts';
import type { Network } from './roads.ts';

const CELL_M = 500;

/**
 * Straight-line distance to the nearest paved road. Roads of unknown surface
 * count as paved (the cautious choice), except the connected unknown stretch the
 * candidate itself is on. `limit` is how far the road data reaches: a result of
 * Infinity means "further than that".
 */
export function straightDistances(net: Network, cands: Candidate[], limit: number): Float64Array {
  const grid = new Map<number, number[]>();
  const key = (i: number, j: number) => i * 100003 + j;
  net.edges.forEach((e, idx) => {
    if (net.ways[e.way].surface === 'unpaved') return;
    const [ax, ay, bx, by] = [net.x[e.u], net.y[e.u], net.x[e.v], net.y[e.v]];
    for (let i = Math.floor(Math.min(ax, bx) / CELL_M); i <= Math.floor(Math.max(ax, bx) / CELL_M); i++) {
      for (let j = Math.floor(Math.min(ay, by) / CELL_M); j <= Math.floor(Math.max(ay, by) / CELL_M); j++) {
        const list = grid.get(key(i, j));
        if (list) list.push(idx);
        else grid.set(key(i, j), [idx]);
      }
    }
  });

  const maxRing = Math.ceil(limit / CELL_M);
  return Float64Array.from(cands, (c) => {
    const own = net.stretch[c.edge];
    const ci = Math.floor(c.x / CELL_M), cj = Math.floor(c.y / CELL_M);
    let best = Infinity;
    // A segment first seen in ring r is at least (r − 1) cells away.
    for (let r = 0; r <= maxRing && (r - 1) * CELL_M < best; r++) {
      for (let i = ci - r; i <= ci + r; i++) {
        const step = i === ci - r || i === ci + r ? 1 : 2 * r || 1;
        for (let j = cj - r; j <= cj + r; j += step) {
          for (const idx of grid.get(key(i, j)) ?? []) {
            if (own >= 0 && net.stretch[idx] === own) continue;
            const e = net.edges[idx];
            const d = segmentDistance(c.x, c.y, net.x[e.u], net.y[e.u], net.x[e.v], net.y[e.v]);
            if (d < best) best = d;
          }
        }
      }
    }
    return best <= limit ? best : Infinity;
  });
}

export function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/**
 * Shortest drive on non-paved roads from each candidate to pavement; Infinity
 * when the road data holds no open route. For candidates on unpaved roads,
 * unknown-surface roads end the drive (cautious); for candidates on an unknown
 * road only confirmed pavement does.
 */
export function drivingDistances(net: Network, cands: Candidate[]): Float64Array {
  const toPavedOrUnknown = dijkstra(net, (s) => s !== 'unpaved');
  const toPaved = dijkstra(net, (s) => s === 'paved');
  return Float64Array.from(cands, (c) => {
    const e = net.edges[c.edge];
    const dist = net.stretch[c.edge] >= 0 ? toPaved : toPavedOrUnknown;
    return Math.min(dist[e.u] + c.t * e.len, dist[e.v] + (1 - c.t) * e.len);
  });
}

function dijkstra(net: Network, isEnd: (s: Network['ways'][number]['surface']) => boolean): Float64Array {
  const dist = new Float64Array(net.x.length).fill(Infinity);
  const heap: [number, number][] = [];
  const push = (d: number, n: number) => {
    let i = heap.push([d, n]) - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= d) break;
      heap[i] = heap[p];
      i = p;
    }
    heap[i] = [d, n];
  };
  const pop = (): [number, number] => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= heap.length) break;
        if (k + 1 < heap.length && heap[k + 1][0] < heap[k][0]) k++;
        if (heap[k][0] >= last[0]) break;
        heap[i] = heap[k];
        i = k;
      }
      heap[i] = last;
    }
    return top;
  };

  for (const e of net.edges) {
    if (!isEnd(net.ways[e.way].surface)) continue;
    for (const n of [e.u, e.v]) {
      if (dist[n] !== 0) { dist[n] = 0; push(0, n); }
    }
  }
  while (heap.length) {
    const [d, n] = pop();
    if (d > dist[n]) continue;
    for (const idx of net.adj[n]) {
      const e = net.edges[idx];
      const w = net.ways[e.way];
      if (w.closed || isEnd(w.surface)) continue;
      const m = e.u === n ? e.v : e.u;
      if (d + e.len < dist[m]) { dist[m] = d + e.len; push(d + e.len, m); }
    }
  }
  return dist;
}
