import { describe, expect, it } from 'vitest';
import { deadEndDepth } from '../../src/engine/camps/deadends.ts';
import { buildNetwork, type OsmWay } from '../../src/engine/camps/roads.ts';
import { proj, way } from './helpers.ts';

const highway = way(1, { highway: 'primary' }, [[0, -3000], [0, 0], [0, 1000], [0, 3000]]);
const track = (id: number, ...points: [number, number][]) => way(id, { highway: 'track' }, points);

/** Ids of the ways that have at least one dead-end segment. */
function spurs(...ways: OsmWay[]): number[] {
  const net = buildNetwork([highway, ...ways], proj);
  const depth = deadEndDepth(net);
  return [...new Set(net.edges.flatMap((e, i) => (depth(i, 0.5) > 0 ? [net.ways[e.way].id] : [])))].sort();
}

describe('dead ends', () => {
  it('flags a short spur, with its forks', () => {
    expect(spurs(track(2, [0, 0], [500, 0], [900, 0]), track(3, [500, 0], [500, 300]))).toEqual([2, 3]);
  });
  it('flags a turnaround loop at the end of a spur', () => {
    expect(spurs(track(2, [0, 0], [500, 0]), track(3, [500, 0], [700, 100], [700, -100], [500, 0]))).toEqual([2, 3]);
  });
  it('leaves a road that rejoins pavement alone', () => {
    expect(spurs(track(2, [0, 0], [500, 0], [500, 1000], [0, 1000]))).toEqual([]);
  });
  it('flags only the last stretch of a long dead-end road', () => {
    expect(spurs(track(2, [0, 0], [3000, 0]), track(3, [3000, 0], [3500, 0]))).toEqual([3]);
  });
  it('measures how far up the spur a position is, wherever the network search starts', () => {
    const net = buildNetwork([track(2, [900, 0], [500, 0], [0, 0]), highway], proj);
    const depth = deadEndDepth(net);
    const spur = net.edges.map((e, i) => [net.ways[e.way].id, i]).filter(([id]) => id === 2).map(([, i]) => i);
    expect(depth(spur[0], 0)).toBeCloseTo(900, -1); // the far end
    expect(depth(spur[1], 1)).toBeCloseTo(0, -1); // the junction with the highway
    expect(depth(spur[1], 0.5)).toBeCloseTo(250, -1);
    expect(net.edges.filter((_, i) => depth(i, 0.5) > 0)).toHaveLength(2);
  });
});
