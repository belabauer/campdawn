/** Slope and terrain position (valley / slope / flat / ridge) from the elevation grid. */
import type { ElevationGrid } from '../dem.ts';
import { DEG, M_PER_DEG_LAT } from '../geo.ts';

export type Position = 'valley' | 'slope' | 'flat' | 'ridge';

/** Radii of the two neighbourhoods a spot is compared with, and the smallest spread counted as relief. */
const SCALES = [
  { radiusM: 300, minSpreadM: 4 },
  { radiusM: 2000, minSpreadM: 20 },
];
/** How many spreads above or below both neighbourhoods make a ridge or a valley. */
export const POSITION_THRESHOLD = 0.6;
/** Lower bar for a ridge over 2 km: a spur below a big mountain is still a ridge. */
export const RIDGE_FAR_THRESHOLD = 0.4;
export const FLAT_SLOPE_DEG = 5;
const GENTLE_RADIUS_M = 50;
/** Radius over which the surroundings must be gentle for "flat". */
const SURROUND_RADIUS_M = 300;

export interface Terrain {
  grid: ElevationGrid;
  slope: Float32Array;
  /** Mean slope of the 3 × 3 cells (about 60 m) around each cell. */
  patch: Float32Array;
  /** Height relative to each neighbourhood, in spreads (standard deviations). */
  relative: Float32Array[];
  /** Mean slope of the surroundings. */
  surround: Float32Array;
  cellX: number;
  cellY: number;
}

export function analyseTerrain(grid: ElevationGrid): Terrain {
  const { width: w, height: h, data } = grid;
  const midLat = grid.north - (h * grid.dLat) / 2;
  const cellY = grid.dLat * M_PER_DEG_LAT;
  const cellX = grid.dLon * M_PER_DEG_LAT * Math.cos(midLat * DEG);

  // Horn's method.
  const slope = new Float32Array(w * h).fill(NaN);
  for (let r = 1; r < h - 1; r++) {
    for (let c = 1; c < w - 1; c++) {
      const i = r * w + c;
      const a = data[i - w - 1], b = data[i - w], cc = data[i - w + 1];
      const d = data[i - 1], f = data[i + 1];
      const g = data[i + w - 1], hh = data[i + w], k = data[i + w + 1];
      const dzdx = (cc + 2 * f + k - a - 2 * d - g) / (8 * cellX);
      const dzdy = (g + 2 * hh + k - a - 2 * b - cc) / (8 * cellY);
      slope[i] = Math.atan(Math.hypot(dzdx, dzdy)) / DEG;
    }
  }

  const elevMean = meanFilter(data, w, h);
  const relative = SCALES.map(({ radiusM, minSpreadM }) => {
    const mean = elevMean(Math.round(radiusM / cellX), Math.round(radiusM / cellY));
    const tpi = new Float32Array(w * h);
    let sum2 = 0, n = 0;
    for (let i = 0; i < tpi.length; i++) {
      tpi[i] = data[i] - mean[i];
      if (tpi[i] === tpi[i]) { sum2 += tpi[i] * tpi[i]; n++; }
    }
    const spread = Math.max(minSpreadM, Math.sqrt(sum2 / Math.max(1, n)));
    for (let i = 0; i < tpi.length; i++) tpi[i] /= spread;
    return tpi;
  });
  const slopeMean = meanFilter(slope, w, h);
  const surround = slopeMean(Math.round(SURROUND_RADIUS_M / cellX), Math.round(SURROUND_RADIUS_M / cellY));
  const patch = slopeMean(1, 1);
  return { grid, slope, patch, relative, surround, cellX, cellY };
}

/** Summed-area tables: mean over a (2rx+1) × (2ry+1) window, ignoring NaN, clipped at the edges. */
function meanFilter(data: Float32Array, w: number, h: number): (rx: number, ry: number) => Float32Array {
  const W = w + 1;
  const sum = new Float64Array(W * (h + 1));
  const count = new Uint32Array(W * (h + 1));
  for (let r = 0; r < h; r++) {
    let s = 0, n = 0;
    for (let c = 0; c < w; c++) {
      const v = data[r * w + c];
      if (v === v) { s += v; n++; }
      sum[(r + 1) * W + c + 1] = sum[r * W + c + 1] + s;
      count[(r + 1) * W + c + 1] = count[r * W + c + 1] + n;
    }
  }
  return (rx, ry) => {
    const out = new Float32Array(w * h);
    for (let r = 0; r < h; r++) {
      const a = Math.max(0, r - ry) * W, b = Math.min(h, r + ry + 1) * W;
      for (let c = 0; c < w; c++) {
        const l = Math.max(0, c - rx), u = Math.min(w, c + rx + 1);
        const n = count[b + u] - count[b + l] - count[a + u] + count[a + l];
        out[r * w + c] = (sum[b + u] - sum[b + l] - sum[a + u] + sum[a + l]) / n;
      }
    }
    return out;
  };
}

export interface TerrainAt {
  elevationM: number;
  /** Slope at the gentlest cell (about 20 m) within 50 m: room for a tent. */
  slopeDeg: number;
  /** Mean slope of the gentlest 60 m patch within 50 m: how much level ground there is, for ranking. */
  patchDeg: number;
  position: Position;
  /** Height relative to the 300 m and 2 km neighbourhoods, in spreads. */
  near: number;
  far: number;
}

export function positionOf(near: number, far: number, surroundDeg: number): Position {
  if (near > POSITION_THRESHOLD && far > RIDGE_FAR_THRESHOLD) return 'ridge';
  if (near < -POSITION_THRESHOLD && far < -POSITION_THRESHOLD) return 'valley';
  return surroundDeg < FLAT_SLOPE_DEG ? 'flat' : 'slope';
}

/** Null outside the grid. */
export function terrainAt(t: Terrain, lon: number, lat: number): TerrainAt | null {
  const g = t.grid;
  const c = Math.floor((lon - g.west) / g.dLon), r = Math.floor((g.north - lat) / g.dLat);
  if (c < 0 || r < 0 || c >= g.width || r >= g.height) return null;
  const i = r * g.width + c;
  const elevationM = g.data[i];
  if (elevationM !== elevationM) return null;

  let slopeDeg = Infinity, patchDeg = Infinity;
  const rx = Math.ceil(GENTLE_RADIUS_M / t.cellX), ry = Math.ceil(GENTLE_RADIUS_M / t.cellY);
  for (let dr = -ry; dr <= ry; dr++) {
    for (let dc = -rx; dc <= rx; dc++) {
      if (Math.hypot(dc * t.cellX, dr * t.cellY) > GENTLE_RADIUS_M) continue;
      const rr = r + dr, cc = c + dc;
      if (rr < 0 || cc < 0 || rr >= g.height || cc >= g.width) continue;
      const j = rr * g.width + cc;
      if (t.slope[j] < slopeDeg) slopeDeg = t.slope[j];
      if (t.patch[j] < patchDeg) patchDeg = t.patch[j];
    }
  }
  if (slopeDeg === Infinity) return null;
  const near = t.relative[0][i], far = t.relative[1][i];
  return { elevationM, slopeDeg, patchDeg, position: positionOf(near, far, t.surround[i]), near, far };
}
