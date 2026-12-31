/**
 * Time-zone helpers. The zone comes from a bundled boundary lookup
 * (tz-lookup), so it works offline; offsets come from the browser's Intl data.
 */
import tzlookup from '@photostructure/tz-lookup';

export function timeZoneAt(lat: number, lon: number): string {
  try {
    return tzlookup(lat, lon);
  } catch {
    return 'UTC';
  }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Wall-clock fields of an instant in a zone. */
export function localParts(ms: number, tz: string) {
  const p: Record<string, number> = {};
  for (const x of partsFormatter(tz).formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return { year: p.year, month: p.month, day: p.day, hour: p.hour % 24, minute: p.minute, second: p.second };
}

/** Offset of a zone from UTC at an instant, ms (positive east of Greenwich). */
export function tzOffsetMs(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** UTC instant of local midnight starting the given calendar date in a zone. */
export function localMidnight(y: number, m: number, d: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - tzOffsetMs(guess, tz);
  const off2 = tzOffsetMs(t, tz);
  t = guess - off2;
  return t;
}

export interface LocalDate { year: number; month: number; day: number }

export function addDays(d: LocalDate, n: number): LocalDate {
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day + n));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

/** UTC instant of a clock time (minutes after midnight) on a calendar date in a zone. */
export function localTime(d: LocalDate, minutes: number, tz: string): number {
  const guess = Date.UTC(d.year, d.month - 1, d.day, 0, minutes);
  const t = guess - tzOffsetMs(guess, tz);
  return guess - tzOffsetMs(t, tz);
}

/** [start, end) of a local calendar day, as UTC ms. Handles 23/25-hour DST days. */
export function localDayRange(d: LocalDate, tz: string): [number, number] {
  const n = addDays(d, 1);
  return [localMidnight(d.year, d.month, d.day, tz), localMidnight(n.year, n.month, n.day, tz)];
}

export function todayIn(tz: string, now = Date.now()): LocalDate {
  const p = localParts(now, tz);
  return { year: p.year, month: p.month, day: p.day };
}

export function formatTime(ms: number, tz: string, hour12 = false): string {
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12 }).format(new Date(ms));
}

export function isoDate(d: LocalDate): string {
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

export function parseIsoDate(s: string): LocalDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? { year: +m[1], month: +m[2], day: +m[3] } : null;
}
