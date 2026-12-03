import { describe, expect, it } from 'vitest';
import { localDayRange, timeZoneAt } from '../src/engine/time.ts';

describe('time zones (offline lookup)', () => {
  it('finds the zone from coordinates', () => {
    expect(timeZoneAt(37.7456, -119.5936)).toBe('America/Los_Angeles');
    expect(timeZoneAt(36.1059, -112.0947)).toBe('America/Phoenix');
    expect(timeZoneAt(38.5, -98.5)).toBe('America/Chicago');
  });

  it('local days are 24 h normally and 23 h / 25 h on DST changes', () => {
    const tz = 'America/Denver';
    const [a, b] = localDayRange({ year: 2026, month: 7, day: 1 }, tz);
    expect(a).toBe(Date.UTC(2026, 6, 1, 6));
    expect(b - a).toBe(24 * 3600000);
    const [c, d] = localDayRange({ year: 2026, month: 3, day: 8 }, tz);
    expect(c).toBe(Date.UTC(2026, 2, 8, 7));
    expect(d - c).toBe(23 * 3600000);
    const [e, f] = localDayRange({ year: 2026, month: 11, day: 1 }, tz);
    expect(f - e).toBe(25 * 3600000);
  });
});
