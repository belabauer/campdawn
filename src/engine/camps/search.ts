/** Filters, scores and de-duplicates measured candidates. */
import type { Manager } from './land.ts';
import type { Surface } from './roads.ts';
import type { Criterion, SearchSpec } from './spec.ts';
import type { TerrainAt } from './terrain.ts';

export interface Spot extends TerrainAt {
  lon: number;
  lat: number;
  /** Projected metres, for neighbour distances. */
  x: number;
  y: number;
  manager: Manager | null;
  /** Infinity: further than the road data reaches. */
  straightM: number;
  /** Infinity: no open route to pavement found. */
  drivingM: number;
  surface: Surface;
  /** On a short spur: see deadends.ts. */
  deadEnd: boolean;
  road: string;
  warnings: string[];
}

export interface Ranked extends Spot {
  score: number;
}

export interface SearchResult {
  spots: Ranked[];
  /** [lon, lat] of every candidate that passes, listed or not. */
  matches: [number, number][];
  /** Candidates on the chosen land, and how many of them pass every requirement. */
  considered: number;
  matching: number;
  /** For each required criterion (by index in spec.criteria): how many candidates fail it. */
  failures: { index: number; count: number }[];
}

export const MERGE_M = 400;
/** Distance from pavement that gets half the score; further keeps counting, with diminishing returns. */
const HALF_SCORE_M = 3000;
/** Road data only reaches this far, so anything further scores the same as this. */
const FARTHEST_M = 10000;
/** Longest drive that still scores above zero when no limit is set. */
const LONG_DRIVE_M = 30000;
const FULL_SLOPE_DEG = 8;

const clamp = (v: number) => Math.max(0, Math.min(1, v));

export function passes(s: Spot, c: Criterion): boolean {
  switch (c.kind) {
    case 'pavementDistance': {
      const d = c.measure === 'straight' ? s.straightM : s.drivingM;
      // An unknown drive (no route) cannot satisfy either limit.
      if (c.measure === 'driving' && d === Infinity) return false;
      return d >= (c.minM ?? 0) && d <= (c.maxM ?? Infinity);
    }
    case 'terrain': return c.anyOf.includes(s.position);
    case 'slope': return s.slopeDeg <= c.maxDeg;
    case 'deadEnd': return s.deadEnd;
  }
}

/** 0..1, how well a spot meets a preference. */
export function preference(s: Spot, c: Criterion): number {
  switch (c.kind) {
    case 'pavementDistance': {
      const d = c.measure === 'straight' ? s.straightM : s.drivingM;
      if (c.measure === 'driving') return clamp(1 - d / (c.maxM ?? LONG_DRIVE_M));
      return Math.min(d, FARTHEST_M) / (Math.min(d, FARTHEST_M) + HALF_SCORE_M);
    }
    case 'terrain': {
      if (!c.anyOf.includes(s.position)) return 0;
      // How pronounced the feature is: a sharp ridge beats a barely-ridge.
      if (s.position === 'ridge') return clamp(Math.min(s.near, s.far) / 2);
      if (s.position === 'valley') return clamp(-Math.max(s.near, s.far) / 2);
      if (s.position === 'flat') return clamp(1 - Math.max(Math.abs(s.near), Math.abs(s.far)));
      return 0.5;
    }
    case 'slope': return clamp(1 - s.patchDeg / FULL_SLOPE_DEG);
    case 'deadEnd': return s.deadEnd ? 1 : 0;
  }
}

export function search(all: Spot[], spec: SearchSpec, limit = 20): SearchResult {
  const land = new Set(spec.landManagers);
  const onLand = all.filter((s) => s.manager !== null && land.has(s.manager));
  const required = spec.criteria.map((c, index) => ({ c, index })).filter((x) => x.c.importance === 'required');
  const preferred = spec.criteria.filter((c) => c.importance === 'preferred');
  const failures = required.map(({ index }) => ({ index, count: 0 }));

  const matching: Ranked[] = [];
  for (const s of onLand) {
    let ok = true;
    required.forEach(({ c }, k) => {
      if (!passes(s, c)) { failures[k].count++; ok = false; }
    });
    if (!ok) continue;
    let sum = 0, weights = 0;
    for (const c of preferred) {
      const w = c.weight ?? 1;
      sum += w * preference(s, c);
      weights += w;
    }
    matching.push({ ...s, score: weights ? sum / weights : 1 });
  }
  matching.sort((a, b) => b.score - a.score || a.patchDeg - b.patchDeg);

  const spots: Ranked[] = [];
  for (const s of matching) {
    if (spots.length >= limit) break;
    if (spots.every((k) => Math.hypot(k.x - s.x, k.y - s.y) >= MERGE_M)) spots.push(s);
  }
  return { spots, matches: matching.map((s) => [s.lon, s.lat]), considered: onLand.length, matching: matching.length, failures };
}
