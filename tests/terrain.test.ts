import { describe, expect, it } from 'vitest';
import { computeHorizon } from '../src/engine/horizon.ts';
import { flatDay, terrainDay, upperLimbApparent } from '../src/engine/crossings.ts';
import { sunPosition } from '../src/engine/sun.ts';
import { curvatureDrop } from '../src/engine/geo.ts';
import { syntheticGrid } from './helpers.ts';

const EYE = 1.7;
const R2D = 180 / Math.PI;

/**
 * A vertical cliff on a raster is smeared over 2–3 cells by bilinear
 * sampling, which moves the skyline edge by up to ~3 cells. Allow for that.
 */
function cliffTolerance(cellM: number, H: number, D: number): number {
  return 3 * cellM * (H / (D * D + H * H)) * R2D + 0.02;
}

function day(y: number, m: number, d: number, tzHours: number) {
  const s = Date.UTC(y, m - 1, d, -tzHours);
  return [s, s + 86400000] as const;
}

describe('flat terrain', () => {
  const cases = [
    { lat: 0.5, lon: -80, date: [2026, 3, 20], tz: -5 },
    { lat: 25, lon: -80, date: [2026, 12, 21], tz: -5 },
    { lat: 40, lon: -100, date: [2026, 6, 21], tz: -6 },
    { lat: 40, lon: -100, date: [2026, 12, 21], tz: -6 },
    { lat: 48, lon: -120, date: [2026, 9, 22], tz: -7 },
    { lat: 60, lon: -150, date: [2026, 3, 1], tz: -9 },
  ] as const;

  for (const c of cases) {
    it(`terrain times equal flat-horizon times within 1 min at ${c.lat}° on ${c.date.join('-')}`, () => {
      const grid = syntheticGrid(c.lat, c.lon, 3000, 20, () => 0);
      const h = computeHorizon(c.lat, c.lon, [{ grid, radiusM: 3000 }], { maxRangeM: 2900 });
      // Flat ground seen from eye height: horizon is a hair below 0°.
      for (let i = 0; i < h.angles.length; i += 60) {
        expect(h.angles[i]).toBeLessThan(0);
        expect(h.angles[i]).toBeGreaterThan(-0.2);
      }
      const [s, e] = day(c.date[0], c.date[1], c.date[2], c.tz);
      const t = terrainDay(s, e, c.lat, c.lon, h);
      const f = flatDay(s, e, c.lat, c.lon);
      expect(Math.abs(t.sunrise! - f.sunrise!)).toBeLessThan(60000);
      expect(Math.abs(t.sunset! - f.sunset!)).toBeLessThan(60000);
      expect(t.windows.length).toBe(1);
    });
  }
});

describe('ring wall (uniform horizon at a known angle)', () => {
  const lat = 30, lon = -110, D = 2000, H = 500, CELL = 5;
  const grid = syntheticGrid(lat, lon, 5000, CELL, (x, y) => {
    const r = Math.hypot(x, y);
    return r >= D && r <= D + 2000 ? H : 0;
  });
  const h = computeHorizon(lat, lon, [{ grid, radiusM: 5000 }], { maxRangeM: 4900 });
  const expected = (Math.atan((H - EYE - curvatureDrop(D)) / D) * 180) / Math.PI;

  it('horizon angle equals atan((H − eye − curvature) / D) in every direction', () => {
    const tol = cliffTolerance(CELL, H, D);
    for (let i = 0; i < h.angles.length; i++) {
      expect(Math.abs(h.angles[i] - expected)).toBeLessThan(tol);
    }
    expect(Math.abs(h.distAt(90) - D)).toBeLessThan(25);
  });

  it('sunrise and sunset happen when the upper limb reaches that angle (within 1 min)', () => {
    const [s, e] = day(2026, 3, 20, -7);
    const t = terrainDay(s, e, lat, lon, h);
    // Independent check: bisection on the sun alone against the analytic angle.
    const reach = (a: number, b: number) => {
      const lit = (ms: number) => upperLimbApparent(sunPosition(ms, lat, lon).elevation) > expected;
      for (let i = 0; i < 40; i++) {
        const m = (a + b) / 2;
        if (lit(m) === lit(a)) a = m; else b = m;
      }
      return (a + b) / 2;
    };
    const noon = s + 12.5 * 3600000;
    expect(Math.abs(t.sunrise! - reach(s, noon))).toBeLessThan(60000);
    expect(Math.abs(t.sunset! - reach(noon, e))).toBeLessThan(60000);
    // A 14° horizon at 30° N costs well over an hour at each end.
    const f = flatDay(s, e, lat, lon);
    expect((t.sunrise! - f.sunrise!) / 60000).toBeGreaterThan(60);
    expect((f.sunset! - t.sunset!) / 60000).toBeGreaterThan(60);
  });
});

describe('ridge to the east only', () => {
  // A north–south ridge 3 km east, 600 m high, 2 km wide; open to the west.
  const lat = 35, lon = -105, D = 3000, H = 600, CELL = 5;
  const grid = syntheticGrid(lat, lon, 6000, CELL, (x) => (x >= D && x <= D + 2000 ? H : 0));
  const h = computeHorizon(lat, lon, [{ grid, radiusM: 6000 }], { maxRangeM: 5900 });
  const analytic = (az: number) => {
    const s = Math.sin((az * Math.PI) / 180);
    if (s <= D / 5900) return 0;
    const d = D / s;
    return (Math.atan((H - EYE - curvatureDrop(d)) / d) * 180) / Math.PI;
  };

  it('horizon follows the analytic wall angle toward the east', () => {
    for (const az of [45, 70, 90, 110, 135]) {
      const d = D / Math.sin((az * Math.PI) / 180);
      expect(Math.abs(h.angleAt(az) - analytic(az))).toBeLessThan(cliffTolerance(CELL, H, d));
    }
    expect(h.angleAt(270)).toBeLessThan(0);
  });

  it('sunrise is delayed by the expected amount; sunset is unchanged', () => {
    const [s, e] = day(2026, 3, 20, -7);
    const t = terrainDay(s, e, lat, lon, h);
    const f = flatDay(s, e, lat, lon);
    let a = s, b = s + 12 * 3600000;
    const lit = (ms: number) => {
      const p = sunPosition(ms, lat, lon);
      return upperLimbApparent(p.elevation) > analytic(p.azimuth);
    };
    for (let i = 0; i < 40; i++) {
      const m = (a + b) / 2;
      if (lit(m)) b = m; else a = m;
    }
    expect(Math.abs(t.sunrise! - b)).toBeLessThan(60000);
    expect(Math.abs(t.sunset! - f.sunset!)).toBeLessThan(60000);
    expect(t.sunrise! - f.sunrise!).toBeGreaterThan(30 * 60000);
  });
});

describe('edge cases', () => {
  it('a deep pit gets no direct sun in winter', () => {
    const lat = 45, lon = -110;
    const grid = syntheticGrid(lat, lon, 3000, 20, (x, y) => (Math.hypot(x, y) > 300 ? 2000 : 0));
    const h = computeHorizon(lat, lon, [{ grid, radiusM: 3000 }], { maxRangeM: 2900 });
    const [s, e] = day(2026, 12, 21, -7);
    const t = terrainDay(s, e, lat, lon, h);
    expect(t.state).toBe('none');
    expect(t.sunrise).toBeNull();
    expect(t.sunset).toBeNull();
  });

  it('a single peak in the sun path makes two sun windows', () => {
    const lat = 35, lon = -105;
    // A tall narrow tower due south (sun is there at noon).
    const grid = syntheticGrid(lat, lon, 3000, 10, (x, y) => (Math.abs(x) < 60 && y < -400 && y > -500 ? 2500 : 0));
    const h = computeHorizon(lat, lon, [{ grid, radiusM: 3000 }], { maxRangeM: 2900 });
    const [s, e] = day(2026, 12, 21, -7);
    const t = terrainDay(s, e, lat, lon, h);
    expect(t.windows.length).toBe(2);
    const f = flatDay(s, e, lat, lon);
    expect(Math.abs(t.sunrise! - f.sunrise!)).toBeLessThan(60000);
  });

  it('a mountain top sees the sun earlier than the flat-horizon time', () => {
    const lat = 40, lon = -105;
    const grid = syntheticGrid(lat, lon, 20000, 50, (x, y) => Math.max(0, 2000 - Math.hypot(x, y) * 0.2));
    const h = computeHorizon(lat, lon, [{ grid, radiusM: 20000 }], { maxRangeM: 19000 });
    expect(h.angleAt(90)).toBeLessThan(-0.5);
    const [s, e] = day(2026, 6, 21, -6);
    const t = terrainDay(s, e, lat, lon, h);
    const f = flatDay(s, e, lat, lon);
    expect(t.sunrise!).toBeLessThan(f.sunrise!);
    expect(t.sunset!).toBeGreaterThan(f.sunset!);
  });
});
