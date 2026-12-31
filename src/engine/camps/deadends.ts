/** Spots on a short dead end: nobody drives past them to anywhere else. */
import type { Network } from './roads.ts';

/** Longer than this and it is a road system with one way in, not a spur. */
export const SPUR_MAX_M = 2000;

/** A spot less far up a spur than this is still beside the road it leaves. */
export const SPUR_MIN_DEPTH_M = 100;

/**
 * How far up a dead end each position (edge, t) is, in road metres from where
 * the spur leaves the rest of the network; 0 when not on one. A spur hangs off the rest of the network by a single
 * segment, holds no pavement and has at most SPUR_MAX_M of road, including any
 * forks or a turnaround loop. Closed roads count: whoever may use them drives past.
 */
export function deadEndDepth(net: Network): (edge: number, t: number) => number {
  const n = net.x.length;
  const paved = (e: number) => (net.ways[net.edges[e].way].surface === 'paved' ? 1 : 0);
  const other = (e: number, node: number) => (net.edges[e].u === node ? net.edges[e].v : net.edges[e].u);

  // Tarjan's bridge search, without recursion. length and pavedCount total each subtree.
  const order = new Int32Array(n), low = new Int32Array(n);
  const length = new Float64Array(n), pavedCount = new Int32Array(n);
  const onSpur = new Uint8Array(net.edges.length);
  const depth = new Float64Array(n);
  let clock = 0;

  for (let root = 0; root < n; root++) {
    if (order[root]) continue;
    const bridges: { edge: number; parent: number; child: number }[] = [];
    const stack = [{ node: root, via: -1, next: 0 }];
    order[root] = low[root] = ++clock;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const { node, via } = top;
      if (top.next < net.adj[node].length) {
        const e = net.adj[node][top.next++];
        if (e === via) continue;
        const to = other(e, node);
        if (!order[to]) {
          order[to] = low[to] = ++clock;
          stack.push({ node: to, via: e, next: 0 });
        } else if (order[to] < order[node]) {
          // An edge closing a loop, counted once, from its deeper end.
          low[node] = Math.min(low[node], order[to]);
          length[node] += net.edges[e].len;
          pavedCount[node] += paved(e);
        }
        continue;
      }
      stack.pop();
      if (via < 0) continue;
      const parent = stack[stack.length - 1].node;
      low[parent] = Math.min(low[parent], low[node]);
      length[parent] += length[node] + net.edges[via].len;
      pavedCount[parent] += pavedCount[node] + paved(via);
      if (low[node] > order[parent]) bridges.push({ edge: via, parent, child: node });
    }

    // Now the component totals are known, decide which side of each bridge is the spur.
    for (const { edge, parent, child } of bridges) {
      if (paved(edge)) continue;
      const below = length[child], above = length[root] - below - net.edges[edge].len;
      const belowPaved = pavedCount[child], abovePaved = pavedCount[root] - belowPaved;
      let start = -1, size = 0;
      if (!belowPaved && (abovePaved || below <= above)) { start = child; size = below; }
      else if (!abovePaved) { start = parent; size = above; }
      if (start < 0 || size + net.edges[edge].len > SPUR_MAX_M) continue;

      // Distances from where this spur leaves. Segments inside a spur are bridges too, so keep
      // each node's largest distance: the one measured from the outermost of them.
      onSpur[edge] = 1;
      const from = new Map([[other(edge, start), 0], [start, net.edges[edge].len]]);
      const queue = [start];
      while (queue.length) {
        const at = queue.pop()!;
        for (const e of net.adj[at]) {
          if (e === edge) continue;
          onSpur[e] = 1;
          const to = other(e, at), d = from.get(at)! + net.edges[e].len;
          if (d < (from.get(to) ?? Infinity)) { from.set(to, d); queue.push(to); }
        }
      }
      for (const [node, d] of from) depth[node] = Math.max(depth[node], d);
    }
  }
  return (edge, t) => {
    if (!onSpur[edge]) return 0;
    const e = net.edges[edge];
    return Math.min(depth[e.u] + t * e.len, depth[e.v] + (1 - t) * e.len);
  };
}
