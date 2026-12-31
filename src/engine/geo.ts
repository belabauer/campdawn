export const EARTH_RADIUS_M = 6371000;
/** Refraction coefficient for terrain sight lines (standard atmosphere). */
export const REFRACTION_K = 0.13;
export const DEG = Math.PI / 180;
export const M_PER_DEG_LAT = EARTH_RADIUS_M * DEG;
export const M_PER_MILE = 1609.344;

/** Apparent drop of a distant point from earth curvature, reduced by refraction: (1 − k)·d² / 2R. */
export function curvatureDrop(d: number, k = REFRACTION_K): number {
  return ((1 - k) * d * d) / (2 * EARTH_RADIUS_M);
}

/**
 * Walks along a great circle from an observer: precomputes the start point and
 * direction as 3D unit vectors so each sample costs one sin/cos pair plus asin/atan2.
 */
export class GreatCircleRay {
  private px: number; private py: number; private pz: number;
  private dx = 0; private dy = 0; private dz = 0;
  private nx: number; private ny: number; private nz: number;
  private ex: number; private ey: number;

  constructor(lat: number, lon: number) {
    const phi = lat * DEG, lam = lon * DEG;
    const cp = Math.cos(phi), sp = Math.sin(phi), cl = Math.cos(lam), sl = Math.sin(lam);
    this.px = cp * cl; this.py = cp * sl; this.pz = sp;
    this.nx = -sp * cl; this.ny = -sp * sl; this.nz = cp; // local north
    this.ex = -sl; this.ey = cl;                           // local east (z = 0)
  }

  setAzimuth(azDeg: number): void {
    const ca = Math.cos(azDeg * DEG), sa = Math.sin(azDeg * DEG);
    this.dx = ca * this.nx + sa * this.ex;
    this.dy = ca * this.ny + sa * this.ey;
    this.dz = ca * this.nz;
  }

  /** Writes [lat, lon] in degrees of the point `d` metres along the ray into `out`. */
  at(d: number, out: Float64Array): void {
    const delta = d / EARTH_RADIUS_M;
    const c = Math.cos(delta), s = Math.sin(delta);
    const x = c * this.px + s * this.dx;
    const y = c * this.py + s * this.dy;
    const z = c * this.pz + s * this.dz;
    out[0] = Math.asin(z) / DEG;
    out[1] = Math.atan2(y, x) / DEG;
  }
}

export interface BBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Local flat projection in metres around the middle of a box. Fine for areas of tens of km. */
export interface Projection {
  x(lon: number): number;
  y(lat: number): number;
  lon(x: number): number;
  lat(y: number): number;
}

export function projectionFor(b: BBox): Projection {
  const lon0 = (b.west + b.east) / 2;
  const lat0 = (b.south + b.north) / 2;
  const kx = M_PER_DEG_LAT * Math.cos(lat0 * DEG);
  const ky = M_PER_DEG_LAT;
  return {
    x: (lon) => (lon - lon0) * kx,
    y: (lat) => (lat - lat0) * ky,
    lon: (x) => lon0 + x / kx,
    lat: (y) => lat0 + y / ky,
  };
}

/** The box grown by `m` metres on every side. */
export function expandBox(b: BBox, m: number): BBox {
  const dLat = m / M_PER_DEG_LAT;
  const dLon = m / (M_PER_DEG_LAT * Math.cos(((b.south + b.north) / 2) * DEG));
  return { west: b.west - dLon, south: b.south - dLat, east: b.east + dLon, north: b.north + dLat };
}

export function boxSizeM(b: BBox): { width: number; height: number } {
  return {
    width: (b.east - b.west) * M_PER_DEG_LAT * Math.cos(((b.south + b.north) / 2) * DEG),
    height: (b.north - b.south) * M_PER_DEG_LAT,
  };
}

export function boxInside(box: BBox, outer: BBox): boolean {
  return box.west >= outer.west && box.east <= outer.east && box.south >= outer.south && box.north <= outer.north;
}

/** Shrinks a box around its centre so neither side exceeds `maxM`. */
export function limitBox(b: BBox, maxM: number): BBox {
  const { width, height } = boxSizeM(b);
  const fx = Math.min(1, maxM / width), fy = Math.min(1, maxM / height);
  const cx = (b.west + b.east) / 2, cy = (b.south + b.north) / 2;
  const hw = ((b.east - b.west) / 2) * fx, hh = ((b.north - b.south) / 2) * fy;
  return { west: cx - hw, south: cy - hh, east: cx + hw, north: cy + hh };
}
