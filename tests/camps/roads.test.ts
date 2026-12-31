import { describe, expect, it } from 'vitest';
import { placeCandidates } from '../../src/engine/camps/candidates.ts';
import { drivingDistances, straightDistances } from '../../src/engine/camps/distance.ts';
import { buildNetwork, classify, isClosed } from '../../src/engine/camps/roads.ts';
import { proj, way } from './helpers.ts';

describe('road classification', () => {
  it('uses surface, then tracktype, then the road type', () => {
    expect(classify({ highway: 'track', surface: 'asphalt' })).toBe('paved');
    expect(classify({ highway: 'primary', surface: 'gravel' })).toBe('unpaved');
    expect(classify({ highway: 'service', tracktype: 'grade3' })).toBe('unpaved');
    expect(classify({ highway: 'track' })).toBe('unpaved');
    expect(classify({ highway: 'residential' })).toBe('paved');
    expect(classify({ highway: 'service' })).toBe('unknown');
    expect(classify({ highway: 'unclassified' })).toBe('unknown');
    expect(classify({ highway: 'service', service: 'alley' })).toBe('paved');
  });
  it('knows closed roads', () => {
    expect(isClosed({ access: 'private' })).toBe(true);
    expect(isClosed({ access: 'private', motor_vehicle: 'yes' })).toBe(false);
    expect(isClosed({ access: 'forestry' })).toBe(false);
  });
});

// Highway along x = 0; a dirt road runs 2 km east from it, then 1 km north.
const ways = [
  way(1, { highway: 'primary' }, [[0, -3000], [0, 0], [0, 3000]]),
  way(2, { highway: 'track' }, [[0, 0], [2000, 0]]),
  way(3, { highway: 'track' }, [[2000, 0], [2000, 1000]]),
];
const nearest = <T extends { x: number; y: number }>(list: T[], x: number, y: number) =>
  list.map((c, i) => [Math.hypot(c.x - x, c.y - y), i]).sort((a, b) => a[0] - b[0])[0][1];

describe('candidates and distances', () => {
  const net = buildNetwork(ways, proj);
  const cands = placeCandidates(net);

  it('places candidates about every 100 m on unpaved roads only', () => {
    expect(cands.length).toBeGreaterThanOrEqual(28);
    expect(cands.length).toBeLessThanOrEqual(33);
    expect(cands.every((c) => net.ways[net.edges[c.edge].way].surface === 'unpaved')).toBe(true);
    const end = cands[nearest(cands, 2000, 1000)];
    expect(Math.hypot(end.x - 2000, end.y - 1000)).toBeLessThan(1);
  });

  it('measures straight and driving distance', () => {
    const i = nearest(cands, 2000, 1000);
    expect(straightDistances(net, cands, 10000)[i]).toBeCloseTo(2000, -1);
    expect(drivingDistances(net, cands)[i]).toBeCloseTo(3000, -1);
    expect(straightDistances(net, cands, 1000)[i]).toBe(Infinity);
  });

  it('does not count a candidate’s own unknown-surface road as pavement', () => {
    const net2 = buildNetwork([ways[0], way(2, { highway: 'unclassified' }, [[0, 0], [2000, 0]])], proj);
    const c2 = placeCandidates(net2);
    const i = nearest(c2, 2000, 0);
    expect(straightDistances(net2, c2, 10000)[i]).toBeCloseTo(2000, -1);
    expect(drivingDistances(net2, c2)[i]).toBeCloseTo(2000, -1);
  });

  it('does count another unknown road as pavement, the cautious choice', () => {
    const net2 = buildNetwork([...ways, way(4, { highway: 'service' }, [[2300, 800], [2300, 1200]])], proj);
    const c2 = placeCandidates(net2);
    expect(straightDistances(net2, c2, 10000)[nearest(c2, 2000, 1000)]).toBeCloseTo(300, -1);
  });

  it('does not route through closed roads', () => {
    const net2 = buildNetwork([ways[0], { ...ways[1], tags: { highway: 'track', access: 'private' } }, ways[2]], proj);
    const c2 = placeCandidates(net2);
    expect(drivingDistances(net2, c2)[nearest(c2, 2000, 1000)]).toBe(Infinity);
  });
});
