import { describe, expect, it } from 'vitest';
import { search, type Spot } from '../../src/engine/camps/search.ts';
import type { SearchSpec } from '../../src/engine/camps/spec.ts';

const spot = (over: Partial<Spot>): Spot => ({
  lon: 0, lat: 0, x: 0, y: 0, manager: 'USFS', straightM: 3000, drivingM: 5000, surface: 'unpaved', deadEnd: false, road: 'FR 1',
  warnings: [], elevationM: 2000, slopeDeg: 2, patchDeg: over.slopeDeg ?? 2, position: 'flat', near: 0, far: 0, ...over,
});
const spec: SearchSpec = {
  area: { west: 0, south: 0, east: 1, north: 1 },
  landManagers: ['USFS'],
  criteria: [
    { kind: 'pavementDistance', measure: 'straight', minM: 1000, importance: 'required' },
    { kind: 'slope', maxDeg: 5, importance: 'required' },
    { kind: 'pavementDistance', measure: 'straight', importance: 'preferred' },
  ],
};

describe('search', () => {
  it('filters on land and requirements, and counts what failed', () => {
    const r = search([spot({}), spot({ x: 1000, straightM: 500 }), spot({ x: 2000, slopeDeg: 9 }), spot({ x: 3000, manager: null }), spot({ x: 4000, manager: 'BLM' })], spec);
    expect(r.considered).toBe(3);
    expect(r.matching).toBe(1);
    expect(r.failures).toEqual([{ index: 0, count: 1 }, { index: 1, count: 1 }]);
  });
  it('ranks further from pavement higher and merges neighbours', () => {
    const r = search([spot({ straightM: 2000 }), spot({ x: 100, straightM: 6000 }), spot({ x: 5000, straightM: 4000 })], spec);
    expect(r.spots.map((s) => s.straightM)).toEqual([6000, 4000]);
    expect(r.spots[0].score).toBeGreaterThan(r.spots[1].score);
  });
  it('ignores extra distance unless it is preferred', () => {
    const near = spot({ straightM: 1500, slopeDeg: 1 });
    const far = spot({ x: 5000, straightM: 9000, slopeDeg: 3 });
    const tied = spot({ x: 10000, straightM: 9000, slopeDeg: 1 });
    const flatness: SearchSpec = { ...spec, criteria: [spec.criteria[0], { kind: 'slope', maxDeg: 5, importance: 'preferred' }] };
    const r = search([near, far, tied], flatness);
    expect(r.spots.map((s) => s.x)).toEqual([0, 10000, 5000]);
  });
  it('returns every match, including ones merged out of the list', () => {
    const r = search([spot({}), spot({ x: 100, lon: 1 }), spot({ x: 200, straightM: 500 })], spec);
    expect(r.spots).toHaveLength(1);
    expect(r.matches).toEqual([[0, 0], [1, 0]]);
  });
  it('puts dead ends first only when preferred', () => {
    const through = spot({ slopeDeg: 1 });
    const spur = spot({ x: 5000, slopeDeg: 4, deadEnd: true });
    const flatness: SearchSpec = { ...spec, criteria: [{ kind: 'slope', maxDeg: 5, importance: 'preferred' }] };
    expect(search([through, spur], flatness).spots[0].x).toBe(0);
    const preferred: SearchSpec = { ...flatness, criteria: [...flatness.criteria, { kind: 'deadEnd', importance: 'preferred' }] };
    expect(search([through, spur], preferred).spots[0].x).toBe(5000);
  });
  it('treats an unknown drive as failing a driving limit', () => {
    const r = search([spot({ drivingM: Infinity })], { ...spec, criteria: [{ kind: 'pavementDistance', measure: 'driving', maxM: 8000, importance: 'required' }] });
    expect(r.matching).toBe(0);
  });
});
