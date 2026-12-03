import { M_PER_DEG_LAT, DEG } from './geo.ts';

/**
 * A regular lat/lon elevation raster. Pixel (c, r) covers
 * [west + c·dLon, west + (c+1)·dLon] × [north − (r+1)·dLat, north − r·dLat];
 * values are metres, NaN = no data.
 */
export class ElevationGrid {
  readonly maxElevation: number;
  readonly west: number;
  readonly north: number;
  readonly dLon: number;
  readonly dLat: number;
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;

  constructor(west: number, north: number, dLon: number, dLat: number, width: number, height: number, data: Float32Array) {
    this.west = west; this.north = north; this.dLon = dLon; this.dLat = dLat;
    this.width = width; this.height = height; this.data = data;
    let m = -Infinity;
    for (let i = 0; i < data.length; i++) if (data[i] > m) m = data[i];
    this.maxElevation = m;
  }

  get east(): number { return this.west + this.width * this.dLon; }
  get south(): number { return this.north - this.height * this.dLat; }

  /** Approximate cell size in metres at a latitude (the larger of the two sides). */
  cellSizeM(lat: number): number {
    return Math.max(this.dLat * M_PER_DEG_LAT, this.dLon * M_PER_DEG_LAT * Math.cos(lat * DEG));
  }

  /** True when (lon, lat) is at least `marginM` metres inside the grid. */
  covers(lat: number, lon: number, marginM: number): boolean {
    const mLat = marginM / M_PER_DEG_LAT;
    const mLon = marginM / (M_PER_DEG_LAT * Math.cos(lat * DEG));
    return lon - mLon >= this.west && lon + mLon <= this.east && lat - mLat >= this.south && lat + mLat <= this.north;
  }

  /** Bilinear elevation; NaN outside the grid. Void corners are skipped. */
  sample(lon: number, lat: number): number {
    const fx = (lon - this.west) / this.dLon - 0.5;
    const fy = (this.north - lat) / this.dLat - 0.5;
    if (!(fx >= 0 && fy >= 0 && fx <= this.width - 1 && fy <= this.height - 1)) return NaN;
    let c0 = Math.floor(fx), r0 = Math.floor(fy);
    if (c0 === this.width - 1) c0--;
    if (r0 === this.height - 1) r0--;
    const tx = fx - c0, ty = fy - r0;
    const i = r0 * this.width + c0;
    const d = this.data;
    const a = d[i], b = d[i + 1], c = d[i + this.width], e = d[i + this.width + 1];
    const v = (1 - ty) * ((1 - tx) * a + tx * b) + ty * ((1 - tx) * c + tx * e);
    if (v === v) return v;
    // Some corner is void: weighted mean of the valid ones.
    let s = 0, w = 0;
    const ws = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
    const vs = [a, b, c, e];
    for (let k = 0; k < 4; k++) if (vs[k] === vs[k]) { s += vs[k] * ws[k]; w += ws[k]; }
    return w > 0 ? s / w : NaN;
  }
}

/** One ring of elevation data: used for sample distances up to radiusM. */
export interface DemTier {
  grid: ElevationGrid;
  radiusM: number;
}
