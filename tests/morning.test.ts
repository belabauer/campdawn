import { describe, expect, it } from 'vitest';
import { flatDay } from '../src/engine/crossings.ts';
import { EARTH_RADIUS_M, DEG } from '../src/engine/geo.ts';
import { checkMorning, type MorningRule } from '../src/engine/morning.ts';
import { localDayRange, localTime } from '../src/engine/time.ts';
import { syntheticGrid } from './helpers.ts';

const lat = 40, lon = -105, TZ = 'America/Denver';
const DAY = { year: 2026, month: 12, day: 21 };
// A north–south ridge 300 m high through the centre.
const grid = syntheticGrid(lat, lon, 4000, 20, (east) => (Math.abs(east) < 100 ? 300 : 0));
const tiers = [{ grid, radiusM: 4000 }];
const east = (m: number) => ({ lat, lon: lon + m / (EARTH_RADIUS_M * DEG * Math.cos(lat * DEG)) });
/** 600 m west of the ridge the morning sun is behind it; 600 m east of it nothing is in the way. */
const behind = east(-600), facing = east(600);

const [start, end] = localDayRange(DAY, TZ);
const flatRise = flatDay(start, end, lat, lon).sunrise!;
const rule: MorningRule = { start, end, by: flatRise + 45 * 60000, eyeHeight: 1.7, want: 20, tries: 100 };

describe('direct sun by', () => {
  it('keeps the east-facing spot and drops the one behind the ridge', async () => {
    const checked = (await checkMorning([behind, facing], tiers, rule))!;
    expect(checked.map((c) => c.passes)).toEqual([false, true]);
    expect(checked[0].day.sunrise!).toBeGreaterThan(rule.by);
    expect(checked[1].day.sunrise!).toBeLessThanOrEqual(rule.by);
  });

  it('stops once enough spots pass, and after the most it may try', async () => {
    expect(await checkMorning([facing, facing, facing], tiers, { ...rule, want: 2 })).toHaveLength(2);
    expect(await checkMorning([behind, behind, behind], tiers, { ...rule, tries: 2 })).toHaveLength(2);
  });

  it('gives up when the answer is no longer wanted', async () => {
    expect(await checkMorning([facing, facing], tiers, rule, undefined, () => true)).toBeNull();
  });

  it('reads a clock time in the zone of the spots, across a change of clocks', () => {
    // 8 March 2026: clocks in Denver jump from 02:00 to 03:00.
    expect(localTime({ year: 2026, month: 3, day: 8 }, 8 * 60, TZ)).toBe(Date.UTC(2026, 2, 8, 14, 0));
    expect(localTime(DAY, 8 * 60 + 30, TZ)).toBe(Date.UTC(2026, 11, 21, 15, 30));
  });
});
