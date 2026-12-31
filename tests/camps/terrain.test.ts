import { describe, expect, it } from 'vitest';
import { rasterizeLand, managerAt } from '../../src/engine/camps/land.ts';
import { analyseTerrain, positionOf, terrainAt } from '../../src/engine/camps/terrain.ts';
import { waterTest } from '../../src/engine/camps/water.ts';
import { gridFrom, proj, way } from './helpers.ts';

/** Position and slope at (x, y) metres on a synthetic surface. */
function at(height: (x: number, y: number) => number, x = 0, y = 0) {
  return terrainAt(analyseTerrain(gridFrom(301, 20, height)), proj.lon(x), proj.lat(y))!;
}
const ridge = (x: number) => 200 * Math.exp(-((x / 400) ** 2));

describe('terrain', () => {
  it('finds a ridge, a valley, a slope and a flat', () => {
    expect(at((x) => ridge(x)).position).toBe('ridge');
    expect(at((x) => -ridge(x)).position).toBe('valley');
    expect(at((x) => x * 0.2).position).toBe('slope');
    expect(at(() => 100).position).toBe('flat');
  });
  it('measures slope in degrees', () => {
    expect(at((x) => x * Math.tan((10 * Math.PI) / 180)).slopeDeg).toBeCloseTo(10, 1);
    expect(at(() => 100).slopeDeg).toBe(0);
  });
  it('counts the crest of a narrow ridge as level, though its flanks are steep', () => {
    const crest = at((x) => -Math.abs(x) * 0.5);
    expect(crest.slopeDeg).toBeLessThan(5);
    expect(crest.patchDeg).toBeGreaterThan(15);
  });
  it('calls a spur a ridge even when it barely stands above its 2 km surroundings', () => {
    expect(positionOf(1.2, 0.5, 20)).toBe('ridge');
    expect(positionOf(1.2, 0.3, 20)).toBe('slope');
  });
  it('finds gentle ground beside a steep spot', () => {
    expect(at((x) => (x > 0 ? x * 0.5 : 0), 20).slopeDeg).toBeLessThan(5);
  });
});

describe('land status', () => {
  const grid = gridFrom(100, 20, () => 0);
  const square = (m: number) => [[-m, -m], [m, -m], [m, m], [-m, m], [-m, -m]].map(([x, y]) => [proj.lon(x), proj.lat(y)]);
  const land = rasterizeLand([
    { properties: { ADMIN_AGENCY_CODE: 'USFS' }, geometry: { type: 'Polygon', coordinates: [square(800), square(300)] } },
    { properties: { ADMIN_AGENCY_CODE: 'PVT' }, geometry: { type: 'Polygon', coordinates: [square(300)] } },
  ], grid);
  const who = (x: number, y: number) => managerAt(land, grid, proj.lon(x), proj.lat(y));

  it('leaves private inholdings and outside land empty', () => {
    expect(who(500, 500)).toBe('USFS');
    expect(who(0, 0)).toBeNull();
    expect(who(900, 900)).toBeNull();
  });
});

describe('water', () => {
  const pond = waterTest([way(1, { natural: 'water' }, [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]])], proj);
  it('rules out spots in or right beside a pond, not farther off', () => {
    expect(pond(50, 50)).toBe(true);
    expect(pond(120, 50)).toBe(true);
    expect(pond(160, 50)).toBe(false);
  });
});
