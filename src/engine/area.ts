/**
 * Offline areas: download a square around a point (three elevation rings, topo
 * tiles, and the roads and land status campsite search needs), pack it into
 * on-device storage, and read it back.
 *
 * Elevation is packed as int16 quarter-metres (range ±8191 m), delta-coded
 * along each row, then gzip-compressed: about 2–3× smaller than raw int16.
 */
import sources from '../../config/sources.json' with { type: 'json' };
import { fetchLand, fetchRoads } from './camps/fetch.ts';
import { ElevationGrid, type DemTier } from './dem.ts';
import { loadTier, NoElevationError, type LoadProgress, type TierConfig, type TierInfo } from './dem-loader.ts';
import { DEG, M_PER_DEG_LAT } from './geo.ts';
import { getGrid, hasTile, listAreas, putArea, putGrid, putLayers, putTile, type AreaBounds, type AreaMeta, type StoredGrid } from './store.ts';

// ---------- Packing ----------
const NODATA = -32768;
const SCALE = 4; // quarter metres

export async function packElevation(data: Float32Array, width: number): Promise<ArrayBuffer> {
  const q = new Int16Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    q[i] = v === v ? Math.max(-32767, Math.min(32767, Math.round(v * SCALE))) : NODATA;
  }
  // Row-wise deltas (modular int16 arithmetic, exactly invertible).
  const d = new Int16Array(q.length);
  for (let i = 0; i < q.length; i++) d[i] = i % width === 0 ? q[i] : q[i] - q[i - 1];
  return gzip(d.buffer);
}

export async function unpackElevation(packed: ArrayBuffer, width: number): Promise<Float32Array> {
  const d = new Int16Array(await gunzip(packed));
  const out = new Float32Array(d.length);
  let prev = 0;
  for (let i = 0; i < d.length; i++) {
    const q = i % width === 0 ? d[i] : ((prev + d[i]) << 16) >> 16;
    prev = q;
    out[i] = q === NODATA ? NaN : q / SCALE;
  }
  return out;
}

async function gzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  return new Response(new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}
async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/** Stored JSON (roads and land) is gzipped too: about a fifth of its size. */
export function packJson(value: unknown): Promise<ArrayBuffer> {
  return gzip(new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer);
}

export async function unpackJson<T>(packed: ArrayBuffer): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await gunzip(packed))) as T;
}

// ---------- Tiles ----------
export const TILE_ZOOMS = { min: 8, max: 15 };

export function lonToTileX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}
export function latToTileY(lat: number, z: number): number {
  const r = lat * DEG;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

export function tilesFor(b: AreaBounds): { z: number; x: number; y: number }[] {
  const out: { z: number; x: number; y: number }[] = [];
  for (let z = TILE_ZOOMS.min; z <= TILE_ZOOMS.max; z++) {
    const x0 = lonToTileX(b.west, z), x1 = lonToTileX(b.east, z);
    const y0 = latToTileY(b.north, z), y1 = latToTileY(b.south, z);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push({ z, x, y });
  }
  return out;
}

export function tileUrl(z: number, x: number, y: number): string {
  return sources.topo.tiles.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

export function boundsAround(lat: number, lon: number, halfKm: number): AreaBounds {
  const dLat = (halfKm * 1000) / M_PER_DEG_LAT;
  const dLon = (halfKm * 1000) / (M_PER_DEG_LAT * Math.cos(lat * DEG));
  return { west: lon - dLon, east: lon + dLon, south: lat - dLat, north: lat + dLat };
}

/** Rough download size, for the confirmation line (MB). */
/** Half the side of a downloaded area: 20 × 20 km, the same as the largest campsite search. */
export const AREA_HALF_KM = 10;

export function estimateMB(lat: number, halfKm: number): number {
  const tiles = tilesFor(boundsAround(lat, 0, halfKm)).length;
  // The last 2 MB: roads and land for campsite search (1.6–2.0 MB stored near Flagstaff).
  return Math.round(tiles * 0.02 + halfKm * halfKm * 0.03 + 5 + 2);
}

// ---------- Area rings ----------
const TIER_NAMES = ['near', 'mid', 'far'] as const;

/** The rings stored for an area of ±halfKm: the online tier settings, widened by the area size. */
function areaTierConfigs(halfKm: number): TierConfig[] {
  const base = sources.tiers as TierConfig[];
  return TIER_NAMES.map((name) => {
    const t = base.find((x) => x.name === name)!;
    // near: just the area; mid and far: the area plus their usual reach.
    return { ...t, radiusKm: name === 'near' ? halfKm : halfKm + t.radiusKm, reuseMarginKm: 0.2 };
  });
}

/**
 * The same rings for an area, kept in memory only: for work on many spots in it,
 * such as the morning sun filter. `bounds` is what the finest ring covers.
 */
export async function loadAreaRings(
  lat: number, lon: number, halfKm: number,
  onProgress: (p: LoadProgress) => void,
  signal?: AbortSignal,
): Promise<{ tiers: DemTier[]; info: TierInfo[]; bounds: AreaBounds }> {
  const base = sources.tiers as TierConfig[];
  const loadedRings = await Promise.all(areaTierConfigs(halfKm).map((cfg) => loadTier(cfg, lat, lon, onProgress, signal)));
  const near = loadedRings[0];
  if (near.info.missingTiles.length === near.info.tiles.length) throw new NoElevationError('coverage');
  return {
    tiers: loadedRings.map((r, i) => ({ grid: r.grid, radiusM: base.find((x) => x.name === TIER_NAMES[i])!.radiusKm * 1000 })),
    info: loadedRings.map((r) => ({ ...r.info, radiusKm: base.find((x) => x.name === r.info.name)!.radiusKm, fromCache: false, ms: 0 })),
    bounds: { west: near.grid.west, east: near.grid.east, south: near.grid.south, north: near.grid.north },
  };
}

export interface DownloadProgress { phase: 'elevation' | 'map' | 'campsite'; message: string; fraction: number }

/** An area whose campsite data could not be had says why; it is still complete for sun times. */
export type Downloaded = AreaMeta & { campsiteError?: string };

/** Download and store an area. Resolves with the finished area record. */
export async function downloadArea(
  req: { id: string; name: string; lat: number; lon: number; halfKm: number },
  onProgress: (p: DownloadProgress) => void,
  signal?: { cancelled: boolean },
): Promise<Downloaded> {
  const meta: AreaMeta = {
    id: req.id, name: req.name, lat: req.lat, lon: req.lon, halfKm: req.halfKm,
    bounds: boundsAround(req.lat, req.lon, req.halfKm), created: Date.now(),
    status: 'downloading', bytes: 0, tiles: 0, missingTiles: 0,
  };
  await putArea(meta);

  const cfgs = areaTierConfigs(req.halfKm);
  for (let k = 0; k < cfgs.length; k++) {
    const cfg = cfgs[k];
    const { grid, info } = await loadTier(cfg, req.lat, req.lon, (p: LoadProgress) =>
      onProgress({ phase: 'elevation', message: `Elevation (${cfg.name}): ${p.tilesDone}/${p.tilesTotal} source tiles`, fraction: (k + p.tilesDone / p.tilesTotal) / cfgs.length * 0.45 }));
    if (cfg.name === 'near' && info.missingTiles.length === info.tiles.length) {
      throw new Error('No USGS elevation for this area (outside coverage, or the network is down).');
    }
    if (signal?.cancelled) throw new Error('cancelled');
    const packed = await packElevation(grid.data, grid.width);
    const g: StoredGrid = { west: grid.west, north: grid.north, dLon: grid.dLon, dLat: grid.dLat, width: grid.width, height: grid.height, packed };
    await putGrid(req.id, cfg.name, g);
    meta.bytes += packed.byteLength;
    if (cfg.name === 'near') meta.bounds = { west: grid.west, east: grid.east, south: grid.south, north: grid.north };
  }

  // Topo tiles, a few at a time (be polite to the USGS service).
  const list = tilesFor(meta.bounds);
  let next = 0, doneCount = 0;
  const worker = async () => {
    while (next < list.length) {
      if (signal?.cancelled) throw new Error('cancelled');
      const { z, x, y } = list[next++];
      if (await hasTile(z, x, y)) {
        await putTile(req.id, z, x, y, null);
      } else {
        let data: ArrayBuffer | null = null, type = 'image/png';
        for (let attempt = 0; attempt < 3 && !data; attempt++) {
          try {
            const res = await fetch(tileUrl(z, x, y));
            if (res.ok) { data = await res.arrayBuffer(); type = res.headers.get('content-type') ?? type; }
            else if (res.status === 404) break;
          } catch { /* retry */ }
        }
        if (data) { await putTile(req.id, z, x, y, data, type); meta.bytes += data.byteLength; meta.tiles++; }
        else meta.missingTiles++;
      }
      doneCount++;
      if (doneCount % 10 === 0 || doneCount === list.length) {
        onProgress({ phase: 'map', message: `Map tiles: ${doneCount}/${list.length}`, fraction: 0.45 + 0.45 * doneCount / list.length });
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));

  // Elevation and map are all sun times need: the area is ready even if what follows fails.
  meta.status = 'ready';
  await putArea(meta);
  try {
    return await addCampsiteData(meta, onProgress);
  } catch (e) {
    console.warn('Campsite data could not be stored', e);
    return { ...meta, campsiteError: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Fetch and store what campsite search needs beyond the elevation: roads and water
 * (OpenStreetMap) and land status (BLM), for the area with the search's usual margins.
 */
export async function addCampsiteData(area: AreaMeta, onProgress: (p: DownloadProgress) => void): Promise<AreaMeta> {
  const say = (message: string, fraction: number) => onProgress({ phase: 'campsite', message, fraction });
  say('Roads and land for campsite search…', 0.9);
  const [roads, land] = await Promise.all([
    fetchRoads(area.bounds, undefined, (message) => say(message, 0.9)),
    fetchLand(area.bounds),
  ]);
  say('Saving roads and land…', 0.98);
  const saved = await putLayers(area.id, { roads: await packJson(roads), land: await packJson(land) }, Date.now());
  if (!saved) throw new Error('The area was deleted.');
  return saved;
}

/** The same, for an area already on the device. */
export async function addCampsiteDataTo(areaId: string, onProgress: (p: DownloadProgress) => void): Promise<AreaMeta> {
  const area = (await listAreas()).find((a) => a.id === areaId);
  if (!area) throw new Error('That area is no longer on this device.');
  return addCampsiteData(area, onProgress);
}

// ---------- Reading an area back ----------
/** One stored elevation ring of an area. */
export async function readRing(area: AreaMeta, name: (typeof TIER_NAMES)[number]): Promise<ElevationGrid> {
  const g = await getGrid(area.id, name);
  if (!g) throw new Error(`Offline area "${area.name}" is missing its ${name} elevation; download it again.`);
  return new ElevationGrid(g.west, g.north, g.dLon, g.dLat, g.width, g.height, await unpackElevation(g.packed, g.width));
}

let loaded: { id: string; tiers: DemTier[]; info: TierInfo[] } | null = null;

/** Engine tiers from a stored area (kept in memory for the most recent area). */
export async function areaTiers(area: AreaMeta, lat: number): Promise<{ tiers: DemTier[]; info: TierInfo[] }> {
  if (loaded?.id === area.id) return { tiers: loaded.tiers, info: loaded.info.map((i) => ({ ...i, fromCache: true, ms: 0 })) };
  const base = sources.tiers as TierConfig[];
  const tiers: DemTier[] = [];
  const info: TierInfo[] = [];
  for (const name of TIER_NAMES) {
    const t0 = performance.now();
    const grid = await readRing(area, name);
    const cfg = base.find((x) => x.name === name)!;
    tiers.push({ grid, radiusM: cfg.radiusKm * 1000 });
    info.push({
      name, source: cfg.source, cellM: grid.cellSizeM(lat), radiusKm: cfg.radiusKm, width: grid.width, height: grid.height,
      tiles: [], missingTiles: [], fromCache: false, ms: performance.now() - t0,
    });
  }
  loaded = { id: area.id, tiers, info };
  return { tiers, info };
}
