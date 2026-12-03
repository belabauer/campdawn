/**
 * Finding where the sun crosses the skyline (spec, Computation §3).
 */
import { pressureAtAltitude, refraction, sunPosition, SUN_SEMI_DIAMETER } from './sun.ts';

export interface SunWindow {
  start: number;
  end: number;
  /** The window was already lit at the start of the day / still lit at its end. */
  startsBeforeDay: boolean;
  endsAfterDay: boolean;
}

export interface DayResult {
  dayStart: number;
  dayEnd: number;
  /** First unlit→lit transition (UTC ms), or null. */
  sunrise: number | null;
  /** Last lit→unlit transition (UTC ms), or null. */
  sunset: number | null;
  windows: SunWindow[];
  state: 'normal' | 'allDay' | 'none';
  /** Total lit minutes. */
  litMinutes: number;
}

/** Apparent elevation of the sun's upper limb, from the true elevation of its centre. */
export function upperLimbApparent(trueCentreElev: number, pressureKPa = 101.0, tempC = 10): number {
  const limb = trueCentreElev + SUN_SEMI_DIAMETER;
  return limb + refraction(limb, pressureKPa, tempC);
}

const STEP_MS = 60000;
const TOLERANCE_MS = 5000;

/** Sample `isLit` every minute over [start, end), refine each transition by bisection to 5 s. */
export function scanDay(start: number, end: number, isLit: (ms: number) => boolean): DayResult {
  const transitions: { t: number; toLit: boolean }[] = [];
  let prevT = start;
  let prev = isLit(start);
  const first = prev;
  for (let t = start + STEP_MS; t <= end; t += STEP_MS) {
    const cur = isLit(t);
    if (cur !== prev) {
      let a = prevT, b = t;
      while (b - a > TOLERANCE_MS) {
        const m = (a + b) / 2;
        if (isLit(m) === prev) a = m; else b = m;
      }
      transitions.push({ t: Math.round((a + b) / 2), toLit: cur });
    }
    prev = cur; prevT = t;
  }

  const windows: SunWindow[] = [];
  let open: number | null = first ? start : null;
  for (const tr of transitions) {
    if (tr.toLit) open = tr.t;
    else if (open !== null) {
      windows.push({ start: open, end: tr.t, startsBeforeDay: open === start && first, endsAfterDay: false });
      open = null;
    }
  }
  if (open !== null) windows.push({ start: open, end, startsBeforeDay: open === start && first, endsAfterDay: true });

  const litMs = windows.reduce((s, w) => s + (w.end - w.start), 0);
  const rises = transitions.filter((t) => t.toLit);
  const sets = transitions.filter((t) => !t.toLit);
  return {
    dayStart: start,
    dayEnd: end,
    sunrise: rises.length ? rises[0].t : null,
    sunset: sets.length ? sets[sets.length - 1].t : null,
    windows,
    state: windows.length === 0 ? 'none' : transitions.length === 0 ? 'allDay' : 'normal',
    litMinutes: litMs / 60000,
  };
}

/** Textbook sunrise/sunset: sun centre at −0.833° true elevation (flat sea-level horizon). */
export function flatDay(start: number, end: number, lat: number, lon: number): DayResult {
  return scanDay(start, end, (ms) => sunPosition(ms, lat, lon).elevation > -0.833);
}

export interface HorizonLike {
  angleAt(az: number): number;
  observerElevation: number;
}

/** Terrain-aware day: lit when the upper limb's apparent elevation clears the skyline. */
export function terrainDay(start: number, end: number, lat: number, lon: number, horizon: HorizonLike): DayResult {
  const p = pressureAtAltitude(Math.max(0, horizon.observerElevation));
  return scanDay(start, end, (ms) => {
    const s = sunPosition(ms, lat, lon);
    return upperLimbApparent(s.elevation, p) > horizon.angleAt(s.azimuth);
  });
}

export interface SunPathPoint { t: number; azimuth: number; elevation: number }

/** Apparent upper-limb path over a period, for charts. */
export function sunPath(start: number, end: number, lat: number, lon: number, stepMin = 5, observerElevation = 0): SunPathPoint[] {
  const p = pressureAtAltitude(Math.max(0, observerElevation));
  const out: SunPathPoint[] = [];
  for (let t = start; t <= end; t += stepMin * 60000) {
    const s = sunPosition(t, lat, lon);
    out.push({ t, azimuth: s.azimuth, elevation: upperLimbApparent(s.elevation, p) });
  }
  return out;
}
