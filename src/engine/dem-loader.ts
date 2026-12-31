/**
 * Reads USGS 3DEP elevation straight from the public cloud-optimised GeoTIFFs,
 * in windows, and mosaics the 1° tiles into one grid per distance tier.
 */
import { BaseClient, BaseResponse, fromCustomClient, type GeoTIFF } from 'geotiff';
import sources from '../../config/sources.json' with { type: 'json' };
import { ElevationGrid, type DemTier } from './dem.ts';
import { DEG, M_PER_DEG_LAT, type BBox } from './geo.ts';
import { MissingFileError, NetworkError, timeoutSignal } from './net.ts';

export interface TierConfig {
  name: string;
  source: string;
  overview: number;
  radiusKm: number;
  reuseMarginKm: number;
}

export interface LoadProgress {
  tier: string;
  tilesDone: number;
  tilesTotal: number;
}

export interface TierInfo {
  name: string;
  source: string;
  cellM: number;
  radiusKm: number;
  width: number;
  height: number;
  tiles: string[];
  missingTiles: string[];
  fromCache: boolean;
  ms: number;
}

const tiffCache = new Map<string, Promise<GeoTIFF | null>>();

class RangeResponse extends BaseResponse {
  private res: Response;
  private data: ArrayBuffer;
  constructor(res: Response, data: ArrayBuffer) { super(); this.res = res; this.data = data; }
  get status() { return this.res.status; }
  getHeader(name: string) { return this.res.headers.get(name) ?? undefined; }
  async getData() { return this.data; }
}

/** Time limit for one range request, and how often a failed one is tried. */
export const REQUEST_TIMEOUT_MS = 15_000;
const ATTEMPTS = 2;

/**
 * Range-request client for geotiff. Bypasses the browser HTTP cache: with many
 * concurrent range requests to the same large file, the cache sometimes returned
 * corrupt partial content (LZW decode errors). Loaded grids are kept in memory
 * instead.
 *
 * Every request has a time limit and is tried twice. A 404/403 means the file
 * does not exist (MissingFileError). Anything else that goes wrong (no signal,
 * timeout, server error, a body of the wrong length) ends in a NetworkError, so
 * a passing failure is never mistaken for "no terrain here".
 */
export class NoStoreRangeClient extends BaseClient {
  async request({ headers, signal }: { headers?: Record<string, string>; signal?: AbortSignal } = {}) {
    const m = /bytes=(\d+)-(\d+)/.exec(headers?.Range ?? '');
    const expected = m ? Number(m[2]) - Number(m[1]) + 1 : null;
    let last: unknown;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      const t = timeoutSignal(REQUEST_TIMEOUT_MS, signal);
      try {
        const res = await fetch(this.url, { headers, signal: t.signal, cache: 'no-store' });
        if (res.status === 404 || res.status === 403) throw new MissingFileError(this.url, res.status);
        if (!res.ok) { last = new NetworkError(`Elevation server error (${res.status}). Try again.`); continue; }
        const data = await res.arrayBuffer();
        // A range past the end of the file comes back shorter; its Content-Length says so.
        // A body that matches neither the request nor Content-Length was cut off.
        const declared = Number(res.headers.get('content-length'));
        const ok = res.status !== 206 || expected === null || data.byteLength === expected
          || (data.byteLength < expected && data.byteLength === declared);
        if (ok) return new RangeResponse(res, data) as any;
        console.warn('DEM range response had the wrong length', this.url, headers?.Range, data.byteLength);
        last = new NetworkError('Elevation download was cut short. Try again.');
      } catch (e) {
        if (e instanceof MissingFileError) throw e;
        if (signal?.aborted) throw e; // cancelled by the caller: not a network problem
        last = e;
      } finally {
        t.clear();
      }
    }
    if (last instanceof NetworkError) throw last;
    console.warn('DEM request failed', this.url, last);
    throw new NetworkError();
  }
}

/** True when an error (possibly wrapped by geotiff) means the file does not exist. */
function isMissing(e: unknown): boolean {
  for (let x = e as { cause?: unknown } | undefined, i = 0; x && i < 5; x = x.cause as typeof x, i++) {
    if (x instanceof MissingFileError) return true;
  }
  return false;
}

/**
 * Open a USGS tile. Resolves null only when the file does not exist (remembered
 * for the session). Network failures reject and are not remembered, so the next
 * query tries again.
 */
export function openTiff(url: string): Promise<GeoTIFF | null> {
  let p = tiffCache.get(url);
  if (!p) {
    p = fromCustomClient(new NoStoreRangeClient(url), { allowFullFile: false } as any).catch((e) => {
      if (isMissing(e)) return null;
      tiffCache.delete(url);
      throw e instanceof NetworkError || (e instanceof Error && e.name === 'AbortError') ? e : new NetworkError();
    });
    tiffCache.set(url, p);
  }
  return p;
}

/** USGS tile name for the 1° cell whose north-west corner is (latN, −lonW). */
export function tileName(latN: number, lonW: number): string {
  return `n${String(latN).padStart(2, '0')}w${String(lonW).padStart(3, '0')}`;
}

function tierBox(lat: number, lon: number, radiusM: number) {
  const dLat = radiusM / M_PER_DEG_LAT;
  const dLon = radiusM / (M_PER_DEG_LAT * Math.cos(lat * DEG));
  return { west: lon - dLon, east: lon + dLon, south: lat - dLat, north: lat + dLat };
}

/** Read one source at one overview level over a box, mosaicking its 1° tiles into one grid. */
export async function loadBox(
  box: BBox, sourceName: string, overview: number,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<{ grid: ElevationGrid; tiles: string[]; missingTiles: string[] }> {
  const src = (sources.dem as Record<string, { url: string; baseResArcSec: number }>)[sourceName];
  if (!src) throw new Error(`Unknown DEM source ${sourceName}`);
  const res = (src.baseResArcSec / 3600) * 2 ** overview; // degrees per pixel

  // Output grid aligned to whole pixels of the source raster.
  const west = Math.floor(box.west / res) * res;
  const north = Math.ceil(box.north / res) * res;
  const width = Math.ceil((box.east - west) / res);
  const height = Math.ceil((north - box.south) / res);
  const data = new Float32Array(width * height).fill(NaN);

  const jobs: { latN: number; lonFloor: number }[] = [];
  for (let la = Math.floor(box.south); la <= Math.floor(box.north); la++) {
    for (let lo = Math.floor(box.west); lo <= Math.floor(box.east); lo++) jobs.push({ latN: la + 1, lonFloor: lo });
  }
  const tiles = jobs.map((j) => tileName(j.latN, -j.lonFloor));
  const missingTiles: string[] = [];
  let done = 0;

  await Promise.all(jobs.map(async (j, idx) => {
    const name = tiles[idx];
    const tiff = await openTiff(src.url.replaceAll('{tile}', name));
    try {
      if (!tiff) { missingTiles.push(name); return; }
      const count = await tiff.getImageCount();
      const im0 = await tiff.getImage(0);
      const im = await tiff.getImage(Math.min(overview, count - 1));
      const [ox, oy] = im0.getOrigin();
      const [r0x, r0y] = im0.getResolution();
      const rx = (r0x * im0.getWidth()) / im.getWidth();
      const ry = (r0y * im0.getHeight()) / im.getHeight(); // negative
      const noData = im0.getGDALNoData();

      // Part of the output grid that falls inside this tile's nominal 1° cell.
      const tW = Math.max(j.lonFloor, west), tE = Math.min(j.lonFloor + 1, west + width * res);
      const tN = Math.min(j.latN, north), tS = Math.max(j.latN - 1, north - height * res);
      if (tE <= tW || tN <= tS) return;
      const c0 = Math.max(0, Math.floor((tW - west) / res)), c1 = Math.min(width, Math.ceil((tE - west) / res));
      const r0 = Math.max(0, Math.floor((north - tN) / res)), r1 = Math.min(height, Math.ceil((north - tS) / res));

      // Source window (pixels) with a 1-pixel border for interpolation.
      const x0 = Math.max(0, Math.floor((tW - ox) / rx) - 1);
      const x1 = Math.min(im.getWidth(), Math.ceil((tE - ox) / rx) + 1);
      const y0 = Math.max(0, Math.floor((tN - oy) / ry) - 1);
      const y1 = Math.min(im.getHeight(), Math.ceil((tS - oy) / ry) + 1);
      if (signal?.aborted) throw signal.reason;
      const ras = (await im.readRasters({ window: [x0, y0, x1, y1], interleave: true, signal })) as unknown as Float32Array;
      const ww = x1 - x0, wh = y1 - y0;

      for (let r = r0; r < r1; r++) {
        const plat = north - (r + 0.5) * res;
        if (plat > j.latN || plat < j.latN - 1) continue;
        const fy = (plat - oy) / ry - 0.5 - y0;
        let yi = Math.floor(fy); const ty = fy - yi;
        if (yi < 0 || yi >= wh - 1) { yi = Math.max(0, Math.min(wh - 2, yi)); }
        for (let c = c0; c < c1; c++) {
          const plon = west + (c + 0.5) * res;
          if (plon < j.lonFloor || plon > j.lonFloor + 1) continue;
          const fx = (plon - ox) / rx - 0.5 - x0;
          let xi = Math.floor(fx); const tx = fx - xi;
          if (xi < 0 || xi >= ww - 1) { xi = Math.max(0, Math.min(ww - 2, xi)); }
          const i = yi * ww + xi;
          let a = ras[i], b = ras[i + 1], cc = ras[i + ww], d = ras[i + ww + 1];
          const bad = (v: number) => v === noData || v < -1000 || !(v === v);
          if (bad(a) || bad(b) || bad(cc) || bad(d)) {
            const vs = [a, b, cc, d].filter((v) => !bad(v));
            data[r * width + c] = vs.length ? vs.reduce((s, v) => s + v, 0) / vs.length : NaN;
          } else {
            data[r * width + c] = (1 - ty) * ((1 - tx) * a + tx * b) + ty * ((1 - tx) * cc + tx * d);
          }
        }
      }
    } finally {
      done++;
      onProgress?.(done, jobs.length);
    }
  }));

  return { grid: new ElevationGrid(west, north, res, res, width, height, data), tiles, missingTiles };
}

export async function loadTier(
  tier: TierConfig, lat: number, lon: number,
  onProgress?: (p: LoadProgress) => void,
  signal?: AbortSignal,
): Promise<{ grid: ElevationGrid; info: Omit<TierInfo, 'fromCache' | 'ms'> }> {
  const box = tierBox(lat, lon, (tier.radiusKm + tier.reuseMarginKm) * 1000);
  const { grid, tiles, missingTiles } = await loadBox(box, tier.source, tier.overview,
    (done, total) => onProgress?.({ tier: tier.name, tilesDone: done, tilesTotal: total }), signal);
  return {
    grid,
    info: {
      name: tier.name, source: tier.source, cellM: grid.cellSizeM(lat), radiusKm: tier.radiusKm,
      width: grid.width, height: grid.height, tiles, missingTiles,
    },
  };
}

/**
 * No elevation for the point. reason "coverage": USGS has no file there (sea, abroad).
 * reason "network": the files could not be downloaded (offline, weak signal).
 */
export class NoElevationError extends Error {
  readonly reason: 'coverage' | 'network';

  constructor(reason: 'coverage' | 'network') {
    super(reason === 'coverage'
      ? 'No elevation data here: outside USGS coverage.'
      : 'No elevation data here: the download failed (weak or no connection).');
    this.name = 'NoElevationError';
    this.reason = reason;
  }
}

const gridCache = new Map<string, { grid: ElevationGrid; info: Omit<TierInfo, 'fromCache' | 'ms'> }>();

/** Load every tier around a point, reusing a previously loaded grid when it still covers the point. */
export async function loadTiers(
  lat: number, lon: number,
  onProgress?: (p: LoadProgress) => void,
  tiersCfg: TierConfig[] = sources.tiers as TierConfig[],
  signal?: AbortSignal,
): Promise<{ tiers: DemTier[]; info: TierInfo[] }> {
  const settled = await Promise.allSettled(tiersCfg.map(async (t) => {
    const t0 = performance.now();
    const cached = gridCache.get(t.name);
    if (cached && cached.grid.covers(lat, lon, t.radiusKm * 1000)) {
      return { ...cached, info: { ...cached.info, fromCache: true, ms: 0 } };
    }
    const r = await loadTier(t, lat, lon, onProgress, signal);
    if (r.info.missingTiles.length === r.info.tiles.length && t.name === tiersCfg[0].name) {
      throw new NoElevationError('coverage');
    }
    // Only files that do not exist count as missing (a network failure rejects instead),
    // so a loaded grid is complete as far as USGS goes and safe to reuse.
    gridCache.set(t.name, r);
    return { grid: r.grid, info: { ...r.info, fromCache: false, ms: performance.now() - t0 } };
  }));
  if (signal?.aborted) throw signal.reason;
  const failed = settled.find((x): x is PromiseRejectedResult => x.status === 'rejected');
  if (failed) {
    const near = settled[0];
    // Nothing usable at the point itself: the panel falls back to flat-horizon times.
    if (near.status === 'rejected') {
      if (near.reason instanceof NoElevationError) throw near.reason;
      if (near.reason instanceof NetworkError) throw new NoElevationError('network');
    }
    throw failed.reason;
  }
  const results = settled.map((x) => (x as PromiseFulfilledResult<{ grid: ElevationGrid; info: Omit<TierInfo, 'ms' | 'fromCache'> & { fromCache: boolean; ms: number } }>).value);
  return {
    tiers: results.map((r, i) => ({ grid: r.grid, radiusM: tiersCfg[i].radiusKm * 1000 })),
    info: results.map((r) => r.info as TierInfo),
  };
}
