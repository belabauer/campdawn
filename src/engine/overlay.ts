/**
 * Area sun times by shadow casting (spec, Computation §5).
 *
 * For each time step the sun has one direction for the whole area. Cells are
 * swept in order starting from the sun side: each cell's shadow height is the
 * shadow surface one step toward the sun (linearly interpolated in the
 * previous row or column) minus the drop tan(sun elevation)·step. A cell is
 * lit when its ground plus eye height is above that height. O(cells) per step.
 *
 * Nested grids: an optional coarse `outer` grid (e.g. ~40 m over ±10 km) is
 * swept first each step, only to know the shadow height cast by terrain
 * beyond the fine grid. The fine grid (e.g. 10 m over ±3 km) is then swept
 * starting from those heights at its sun-side edges, and only it is output.
 *
 * Terrain outside the outermost grid is handled by a far-field horizon seen
 * from the centre (`farAngle`): while the sun is below it, nothing is lit.
 */
import type { ElevationGrid } from './dem.ts';
import { DEG, M_PER_DEG_LAT } from './geo.ts';
import { pressureAtAltitude, sunPosition } from './sun.ts';
import { upperLimbApparent } from './crossings.ts';

export interface OverlayOptions {
  stepMin?: number;
  eyeHeight?: number;
  /** Output only the cells within this distance of the centre (square). */
  crop?: { halfSizeM: number };
  /** Coarser grid covering a larger area, swept for shadows cast from outside `grid`. */
  outer?: ElevationGrid;
}

export interface SunOverlay {
  west: number; north: number; dLon: number; dLat: number;
  width: number; height: number;
  dayStart: number;
  /** Minutes after dayStart; NaN = no direct sun all day. */
  rise: Float32Array;
  set: Float32Array;
  /** Minutes of direct sun. */
  litMin: Float32Array;
  steps: number;
  sweeps: number;
}

/** "No shadow from upstream" (finite so it interpolates safely). */
const NO_SHADOW = -1e9;

interface SweepGrid {
  W: number; H: number;
  cx: number; cy: number; // metres per column / row
  z: Float32Array;
  /** Shadow surface max(ground, shadow height), rebuilt each step. */
  S: Float32Array;
}

function sweepGrid(grid: ElevationGrid, lat: number): SweepGrid {
  const z = new Float32Array(grid.width * grid.height);
  for (let i = 0; i < z.length; i++) z[i] = grid.data[i] === grid.data[i] ? grid.data[i] : 0;
  return {
    W: grid.width, H: grid.height,
    cx: grid.dLon * M_PER_DEG_LAT * Math.cos(lat * DEG), cy: grid.dLat * M_PER_DEG_LAT,
    z, S: new Float32Array(z.length),
  };
}

/**
 * One shadow sweep for sun direction (sin az, cos az) and tan(elevation).
 * `edge(i)` gives the incoming shadow height at cell i when its upstream point
 * lies outside this grid. `shadow`, if given, receives each cell's shadow
 * height (excluding its own ground). `lit(i)` is called for each lit cell.
 */
function sweep(
  g: SweepGrid, sa: number, ca: number, tanE: number, eye: number,
  edge: ((r: number, c: number) => number) | null, shadow: Float32Array | null, lit: ((r: number, c: number) => void) | null,
): void {
  const { W, H, cx, cy, z, S } = g;
  if (Math.abs(sa) / cx >= Math.abs(ca) / cy) {
    // Mostly east/west sun: sweep columns starting from the sun side.
    const m = cx / Math.abs(sa); // metres per column step along the sun direction
    const dr = (-ca * m) / cy; // row offset of the point one column toward the sun
    const drop = tanE * m;
    const dc = sa > 0 ? 1 : -1;
    const cStart = sa > 0 ? W - 1 : 0;
    for (let k = 0; k < W; k++) {
      const c = cStart - dc * k;
      const cu = c + dc;
      for (let r = 0; r < H; r++) {
        const i = r * W + c;
        const rr = r + dr;
        let h: number;
        if (k > 0 && rr >= 0 && rr <= H - 1) {
          const ri = Math.min(H - 2, Math.floor(rr)), f = rr - ri;
          h = S[ri * W + cu] * (1 - f) + S[(ri + 1) * W + cu] * f - drop;
        } else h = edge ? edge(r, c) : NO_SHADOW;
        if (shadow) shadow[i] = h;
        const zi = z[i];
        S[i] = zi > h ? zi : h;
        if (lit && zi + eye > h) lit(r, c);
      }
    }
  } else {
    // Mostly north/south sun: sweep rows starting from the sun side.
    const m = cy / Math.abs(ca);
    const dcol = (sa * m) / cx;
    const drop = tanE * m;
    const drow = ca > 0 ? -1 : 1; // sun to the north = smaller row index
    const rStart = ca > 0 ? 0 : H - 1;
    for (let k = 0; k < H; k++) {
      const r = rStart - drow * k;
      const ru = r + drow;
      for (let c = 0; c < W; c++) {
        const i = r * W + c;
        const cc = c + dcol;
        let h: number;
        if (k > 0 && cc >= 0 && cc <= W - 1) {
          const ci = Math.min(W - 2, Math.floor(cc)), f = cc - ci;
          h = S[ru * W + ci] * (1 - f) + S[ru * W + ci + 1] * f - drop;
        } else h = edge ? edge(r, c) : NO_SHADOW;
        if (shadow) shadow[i] = h;
        const zi = z[i];
        S[i] = zi > h ? zi : h;
        if (lit && zi + eye > h) lit(r, c);
      }
    }
  }
}

export function computeSunOverlay(
  grid: ElevationGrid, lat: number, lon: number, start: number, end: number,
  farAngle: (az: number) => number, opts: OverlayOptions = {},
): SunOverlay {
  const stepMin = opts.stepMin ?? 2;
  const eye = opts.eyeHeight ?? 1.7;
  const fine = sweepGrid(grid, lat);
  const { W, H } = fine;

  // Crop window (output) in grid cells.
  let c0 = 0, c1 = W, r0 = 0, r1 = H;
  if (opts.crop) {
    const hx = opts.crop.halfSizeM / fine.cx, hy = opts.crop.halfSizeM / fine.cy;
    const cc = (lon - grid.west) / grid.dLon, rc = (grid.north - lat) / grid.dLat;
    c0 = Math.max(0, Math.floor(cc - hx)); c1 = Math.min(W, Math.ceil(cc + hx));
    r0 = Math.max(0, Math.floor(rc - hy)); r1 = Math.min(H, Math.ceil(rc + hy));
  }
  const ow = c1 - c0, oh = r1 - r0;

  // Outer grid: its shadow heights, bilinearly sampled at the fine cell centres, feed the fine sweep's edges.
  let edge: ((r: number, c: number) => number) | null = null;
  let outer: SweepGrid | null = null;
  let outerShadow: Float32Array | null = null;
  if (opts.outer) {
    const og = opts.outer;
    outer = sweepGrid(og, lat);
    outerShadow = new Float32Array(outer.z.length);
    const OW = outer.W, OH = outer.H;
    // Fractional outer column/row of each fine column/row (cell centres on both grids).
    const oc = new Float32Array(W), or = new Float32Array(H);
    for (let c = 0; c < W; c++) oc[c] = Math.max(0, Math.min(OW - 1.001, (grid.west + (c + 0.5) * grid.dLon - og.west) / og.dLon - 0.5));
    for (let r = 0; r < H; r++) or[r] = Math.max(0, Math.min(OH - 1.001, (og.north - (grid.north - (r + 0.5) * grid.dLat)) / og.dLat - 0.5));
    const sh = outerShadow;
    edge = (r, c) => {
      const x = oc[c], y = or[r];
      const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi;
      const j = yi * OW + xi;
      return (sh[j] * (1 - fx) + sh[j + 1] * fx) * (1 - fy) + (sh[j + OW] * (1 - fx) + sh[j + OW + 1] * fx) * fy;
    };
  }

  const zc = grid.sample(lon, lat);
  const pressure = pressureAtAltitude(Math.max(0, zc === zc ? zc : 0));

  const rise = new Float32Array(ow * oh).fill(NaN);
  const set = new Float32Array(ow * oh).fill(NaN);
  const litMin = new Float32Array(ow * oh);
  const stepMs = stepMin * 60000;
  let steps = 0, sweeps = 0;
  let tMin = 0;

  const markLit = (r: number, c: number) => {
    if (r < r0 || r >= r1 || c < c0 || c >= c1) return;
    const o = (r - r0) * ow + (c - c0);
    if (rise[o] !== rise[o]) rise[o] = tMin - stepMin / 2;
    set[o] = tMin + stepMin / 2;
    litMin[o] += stepMin;
  };

  for (let t = start + stepMs / 2; t < end; t += stepMs) {
    steps++;
    const s = sunPosition(t, lat, lon);
    const elev = upperLimbApparent(s.elevation, pressure);
    if (elev < -3 || elev <= farAngle(s.azimuth)) continue;
    sweeps++;
    const tanE = Math.tan(elev * DEG);
    const sa = Math.sin(s.azimuth * DEG), ca = Math.cos(s.azimuth * DEG);
    tMin = (t - start) / 60000;
    if (outer) sweep(outer, sa, ca, tanE, eye, null, outerShadow, null);
    sweep(fine, sa, ca, tanE, eye, edge, null, markLit);
  }

  return {
    west: grid.west + c0 * grid.dLon, north: grid.north - r0 * grid.dLat,
    dLon: grid.dLon, dLat: grid.dLat, width: ow, height: oh,
    dayStart: start, rise, set, litMin, steps, sweeps,
  };
}
