import { describe, expect, it } from 'vitest';
import { pressureAtAltitude, refraction, sunPosition } from '../src/engine/sun.ts';
import { flatDay } from '../src/engine/crossings.ts';

describe('sun position (NOAA formulas)', () => {
  // Reference: NREL SPA report (Reda & Andreas, 2008), Table A5.1.
  // 2003-10-17 12:30:30 local time, UTC-7; 39.742476 N, 105.1786 W, 1830.14 m, 820 mbar, 11 °C.
  // Topocentric elevation before refraction 39.872046°, refraction 0.016332°, azimuth 194.34024°.
  const t = Date.UTC(2003, 9, 17, 19, 30, 30);
  const p = sunPosition(t, 39.742476, -105.1786);

  it('matches SPA elevation within 0.02°', () => {
    expect(Math.abs(p.elevation - 39.872046)).toBeLessThan(0.02);
  });
  it('matches SPA azimuth within 0.02°', () => {
    expect(Math.abs(p.azimuth - 194.34024)).toBeLessThan(0.02);
  });
  it('refraction matches SPA for 820 mbar, 11 °C', () => {
    expect(Math.abs(refraction(p.elevation, 82.0, 11) - 0.016332)).toBeLessThan(0.0005);
  });
  it('standard refraction at a true altitude of 0° is about 29 arc-minutes', () => {
    const r = refraction(0) * 60;
    expect(r).toBeGreaterThan(28.5);
    expect(r).toBeLessThan(35);
  });
  it('pressure falls with altitude', () => {
    expect(pressureAtAltitude(0)).toBeCloseTo(101.325, 2);
    expect(pressureAtAltitude(1830)).toBeGreaterThan(80);
    expect(pressureAtAltitude(1830)).toBeLessThan(83);
  });
});

/** hh:mm local → UTC ms on the given date, for a fixed UTC offset in hours. */
function local(y: number, m: number, d: number, hhmm: string, tz: number, sec = 0): number {
  const [h, mi] = hhmm.split(':').map(Number);
  return Date.UTC(y, m - 1, d, h - tz, mi, sec);
}
function dayStart(y: number, m: number, d: number, tz: number): number {
  return Date.UTC(y, m - 1, d, -tz, 0, 0);
}

describe('flat-horizon sunrise and sunset', () => {
  // Sunrise 06:12:43 from the SPA report; sunset 17:19 from USNO for the same place and date.
  it('matches the NREL SPA example date (rise 06:12:43, set 17:19, UTC-7) within 1 min', () => {
    const s = dayStart(2003, 10, 17, -7);
    const r = flatDay(s, s + 86400000, 39.742476, -105.1786);
    expect(Math.abs(r.sunrise! - local(2003, 10, 17, '06:12', -7, 43))).toBeLessThan(60000);
    expect(Math.abs(r.sunset! - local(2003, 10, 17, '17:19', -7))).toBeLessThanOrEqual(60000);
  });

  // Reference values from the US Naval Observatory API (aa.usno.navy.mil/api/rstt/oneday),
  // fetched 2026-12-02. USNO rounds to the minute, so allow 1 min.
  const usno = [
    { name: 'Denver, equinox', lat: 39.7392, lon: -104.9903, date: [2026, 3, 20], tz: -6, rise: '07:03', set: '19:12' },
    { name: 'Seattle, June solstice', lat: 47.6062, lon: -122.3321, date: [2026, 6, 21], tz: -7, rise: '05:12', set: '21:11' },
    { name: 'Miami, December solstice', lat: 25.7617, lon: -80.1918, date: [2026, 12, 21], tz: -5, rise: '07:03', set: '17:35' },
    { name: 'Anchorage, December solstice', lat: 61.2181, lon: -149.9003, date: [2026, 12, 21], tz: -9, rise: '10:14', set: '15:41' },
    { name: 'Honolulu, equinox', lat: 21.3069, lon: -157.8583, date: [2026, 9, 22], tz: -10, rise: '06:20', set: '18:27' },
  ] as const;

  for (const u of usno) {
    it(`matches USNO at ${u.name} within 1 min`, () => {
      const [y, m, d] = u.date;
      const s = dayStart(y, m, d, u.tz);
      const r = flatDay(s, s + 86400000, u.lat, u.lon);
      expect(Math.abs(r.sunrise! - local(y, m, d, u.rise, u.tz))).toBeLessThanOrEqual(60000);
      expect(Math.abs(r.sunset! - local(y, m, d, u.set, u.tz))).toBeLessThanOrEqual(60000);
    });
  }

  it('reports polar night and polar day without crashing', () => {
    const s = Date.UTC(2026, 11, 21, 9);
    const night = flatDay(s, s + 86400000, 71.29, -156.79); // Utqiaġvik, December
    expect(night.state).toBe('none');
    const s2 = Date.UTC(2026, 5, 21, 8);
    const day = flatDay(s2, s2 + 86400000, 71.29, -156.79); // June
    expect(day.state).toBe('allDay');
  });
});
