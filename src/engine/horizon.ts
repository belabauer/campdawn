/**
 * Horizon profile (spec, Computation §1): for every azimuth, march outward over
 * the DEM and keep the largest apparent elevation angle of the terrain.
 */
import type { DemTier } from './dem.ts';
import { curvatureDrop, DEG, GreatCircleRay, REFRACTION_K } from './geo.ts';

export interface HorizonOptions {
  /** Eye height above the ground, metres. */
  eyeHeight?: number;
  /** Furthest distance sampled, metres. */
  maxRangeM?: number;
  /** Azimuth step, degrees. */
  azStepDeg?: number;
  /** Step growth with distance (fraction of distance). */
  growth?: number;
  k?: number;
  /** Ignore terrain closer than this (metres); used for far-field-only horizons. */
  minDistM?: number;
}

export interface HorizonData {
  lat: number;
  lon: number;
  azStep: number;
  /** Horizon elevation angle per azimuth step, degrees (apparent, incl. terrain refraction). */
  angles: Float32Array;
  /** Distance to the skyline point per azimuth step, metres (Infinity if no terrain above the sea-level horizon). */
  dist: Float32Array;
  groundElevation: number;
  observerElevation: number;
  /** Share of samples that fell on missing data (treated as sea level). */
  missingFraction: number;
  samples: number;
}

export class Horizon implements HorizonData {
  lat!: number; lon!: number; azStep!: number;
  angles!: Float32Array; dist!: Float32Array;
  groundElevation!: number; observerElevation!: number;
  missingFraction!: number; samples!: number;

  constructor(d: HorizonData) {
    Object.assign(this, d);
  }

  private interp(arr: Float32Array, az: number): number {
    const n = arr.length;
    const f = ((((az % 360) + 360) % 360) / this.azStep);
    const i = Math.floor(f) % n;
    const t = f - Math.floor(f);
    return arr[i] * (1 - t) + arr[(i + 1) % n] * t;
  }

  /** Horizon angle at any azimuth, linearly interpolated between rays. */
  angleAt(az: number): number { return this.interp(this.angles, az); }

  /** Skyline distance at the nearest ray. */
  distAt(az: number): number {
    const n = this.dist.length;
    const i = Math.round(((((az % 360) + 360) % 360) / this.azStep)) % n;
    return this.dist[i];
  }
}

export function computeHorizon(lat: number, lon: number, tiers: DemTier[], opts: HorizonOptions = {}): Horizon {
  const eye = opts.eyeHeight ?? 1.7;
  const maxRange = opts.maxRangeM ?? 100000;
  const azStep = opts.azStepDeg ?? 0.25;
  const growth = opts.growth ?? 0.005;
  const k = opts.k ?? REFRACTION_K;
  if (tiers.length === 0) throw new Error('No elevation data');

  let ground = NaN;
  for (const t of tiers) { ground = t.grid.sample(lon, lat); if (ground === ground) break; }
  if (!(ground === ground)) throw new Error('No elevation data at this point');
  const z0 = ground + eye;

  const cells = tiers.map((t) => t.grid.cellSizeM(lat));
  const radii = tiers.map((t) => t.radiusM);
  const grids = tiers.map((t) => t.grid);
  let zMax = 0;
  for (const g of grids) if (g.maxElevation > zMax) zMax = g.maxElevation;
  const minD = Math.max(2 * cells[0], opts.minDistM ?? 0); // ignore the observer's own and neighbouring cells

  const n = Math.round(360 / azStep);
  const angles = new Float32Array(n);
  const dist = new Float32Array(n);
  const ray = new GreatCircleRay(lat, lon);
  const pos = new Float64Array(2);
  let samples = 0, missing = 0;

  for (let i = 0; i < n; i++) {
    ray.setAzimuth(i * azStep);
    let bestTan = -Infinity, bestD = Infinity;
    let tier = 0;
    let d = cells[0];
    while (d <= maxRange) {
      const drop = curvatureDrop(d, k);
      // Nothing further out can beat the current maximum: stop early.
      if (zMax - z0 - drop < bestTan * d) break;
      while (tier < tiers.length - 1 && d > radii[tier]) tier++;
      if (d > radii[tier]) break;
      ray.at(d, pos);
      let z = grids[tier].sample(pos[1], pos[0]);
      // Fall back to coarser tiers, then to sea level.
      for (let j = tier + 1; !(z === z) && j < grids.length; j++) z = grids[j].sample(pos[1], pos[0]);
      samples++;
      if (!(z === z)) { z = 0; missing++; }
      if (d >= minD) {
        const t = (z - z0 - drop) / d;
        if (t > bestTan) { bestTan = t; bestD = d; }
      }
      d += Math.max(cells[tier], growth * d);
    }
    if (bestTan === -Infinity) {
      // No samples at all: geometric sea-level dip.
      bestTan = -Math.sqrt((2 * Math.max(z0, 0) * (1 - k)) / 6371000);
    }
    angles[i] = Math.atan(bestTan) / DEG;
    dist[i] = bestD;
  }

  return new Horizon({
    lat, lon, azStep, angles, dist,
    groundElevation: ground,
    observerElevation: z0,
    missingFraction: samples ? missing / samples : 0,
    samples,
  });
}
