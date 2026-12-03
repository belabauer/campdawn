import { describe, expect, it } from 'vitest';
import { computeSunOverlay } from '../src/engine/overlay.ts';
import { computeHorizon } from '../src/engine/horizon.ts';
import { terrainDay } from '../src/engine/crossings.ts';
import { syntheticGrid } from './helpers.ts';

/**
 * Spec, Testing: "Cross-check the overlay against point queries at random
 * cells (must agree within one time step)". Same grid for both, so only the
 * algorithms differ. Step 2 min; overlay times are step midpoints (±1 min).
 */
describe('sun overlay (shadow casting)', () => {
  const lat = 37, lon = -119.5;
  // Valley running north–south: walls rise east and west to a plateau, plus a knob in the middle.
  const f = (x: number, y: number) =>
    Math.min(720, Math.max(0, (Math.abs(x) - 800) * 0.6)) + 400 * Math.exp(-((x - 300) ** 2 + (y - 500) ** 2) / (2 * 250 ** 2)) + y * 0.02;
  const grid = syntheticGrid(lat, lon, 8000, 40, f);
  const start = Date.UTC(2026, 11, 21, 8); // local midnight, UTC−8
  const end = start + 86400000;
  const crop = { halfSizeM: 3000 };
  const ov = computeSunOverlay(grid, lat, lon, start, end, () => -90, { stepMin: 2, crop });

  it('covers the cropped area', () => {
    expect(ov.width).toBeGreaterThan(100);
    expect(ov.height).toBeGreaterThan(100);
  });

  const cells: [number, number][] = [];
  for (let i = 0; i < 25; i++) {
    // deterministic pseudo-random cells inside the crop
    cells.push([Math.floor(((i * 37) % 97) / 97 * ov.width), Math.floor(((i * 61) % 89) / 89 * ov.height)]);
  }

  it('agrees with point queries within one time step at 25 cells', () => {
    let worst = 0;
    for (const [c, r] of cells) {
      const cLat = ov.north - (r + 0.5) * ov.dLat;
      const cLon = ov.west + (c + 0.5) * ov.dLon;
      const h = computeHorizon(cLat, cLon, [{ grid, radiusM: 8000 }], { maxRangeM: 12000 });
      const t = terrainDay(start, end, cLat, cLon, h);
      const i = r * ov.width + c;
      if (t.sunrise === null) {
        expect(Number.isNaN(ov.rise[i])).toBe(true);
        continue;
      }
      const rise = start + ov.rise[i] * 60000;
      const set = start + ov.set[i] * 60000;
      worst = Math.max(worst, Math.abs(rise - t.sunrise), Math.abs(set - t.sunset!));
    }
    // One 2-min step, plus slack for the point query's finer ray sampling.
    expect(worst / 60000).toBeLessThanOrEqual(3);
  });

  it('valley floor gets less sun than the open plateau above', () => {
    const at = (east: number) => {
      const c = Math.floor((lon + east / (111195 * Math.cos((lat * Math.PI) / 180)) - ov.west) / ov.dLon);
      const r = Math.floor((ov.north - lat) / ov.dLat);
      return ov.litMin[r * ov.width + c];
    };
    expect(at(0)).toBeLessThan(at(2800));
  });

  it('far-field horizon blocks the sun everywhere when it is high', () => {
    const blocked = computeSunOverlay(grid, lat, lon, start, end, () => 60, { stepMin: 2, crop });
    expect(blocked.rise.every((v) => Number.isNaN(v))).toBe(true);
  });

  it('nested grids: a fine grid fed by a coarse outer grid agrees with point queries', () => {
    // 10 m grid over ±1.5 km (the valley walls start at ±800 m and continue in the 40 m outer grid).
    const fine = syntheticGrid(lat, lon, 1500, 10, f);
    const nested = computeSunOverlay(fine, lat, lon, start, end, () => -90, { stepMin: 2, outer: grid });
    const tiers = [{ grid: fine, radiusM: 1400 }, { grid, radiusM: 8000 }];
    let worst = 0;
    for (let i = 0; i < 16; i++) {
      const c = Math.floor(((i * 37) % 97) / 97 * nested.width), r = Math.floor(((i * 61) % 89) / 89 * nested.height);
      const cLat = nested.north - (r + 0.5) * nested.dLat, cLon = nested.west + (c + 0.5) * nested.dLon;
      const t = terrainDay(start, end, cLat, cLon, computeHorizon(cLat, cLon, tiers, { maxRangeM: 12000 }));
      const k = r * nested.width + c;
      if (t.sunrise === null) { expect(Number.isNaN(nested.rise[k])).toBe(true); continue; }
      worst = Math.max(worst, Math.abs(start + nested.rise[k] * 60000 - t.sunrise), Math.abs(start + nested.set[k] * 60000 - t.sunset!));
    }
    expect(worst / 60000).toBeLessThanOrEqual(3);
  });
});
