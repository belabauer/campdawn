/** Downloads an area and measures every candidate. Searching the result needs no network. */
import { noCache, type Cache } from './cache.ts';
import { placeCandidates } from './candidates.ts';
import { deadEndDepth, SPUR_MIN_DEPTH_M } from './deadends.ts';
import { loadBox } from '../dem-loader.ts';
import { ElevationGrid } from '../dem.ts';
import { drivingDistances, straightDistances } from './distance.ts';
import { fetchLand, fetchRoads, MAIN_ROAD_MARGIN_M } from './fetch.ts';
import { expandBox, projectionFor, type BBox } from '../geo.ts';
import { managerAt, rasterizeLand, type LandFeature } from './land.ts';
import { buildNetwork, type OsmWay } from './roads.ts';
import type { Spot } from './search.ts';
import { analyseTerrain, terrainAt } from './terrain.ts';
import { waterTest } from './water.ts';

/** Elevation beyond the area: the 2 km neighbourhood needs it. */
export const DEM_MARGIN_M = 2500;
/** 1/3″ elevation at half resolution: about 20 m cells. */
const DEM_OVERVIEW = 1;
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;

export interface Prepared {
  area: BBox;
  spots: Spot[];
  roads: OsmWay[];
  surfaces: Map<number, string>;
  land: LandFeature[];
  /** Milliseconds per stage, and which downloads came from the cache. */
  timings: Record<string, number>;
  cached: string[];
}

/** What a search is measured from, whether just downloaded or read from a stored area. */
export interface AreaData { roads: OsmWay[]; land: LandFeature[]; dem: ElevationGrid }

export async function prepare(
  area: BBox,
  cache: Cache = noCache,
  onProgress: (message: string) => void = () => {},
  signal?: AbortSignal,
): Promise<Prepared> {
  const timings: Record<string, number> = {};
  const cached: string[] = [];
  const start = performance.now();
  const id = [area.west, area.south, area.east, area.north].map((v) => v.toFixed(4)).join(',');

  const load = async <T>(name: string, fetcher: () => Promise<T>): Promise<T> => {
    const t0 = performance.now();
    // Bump the version when what a download contains changes.
    const key = `${name}:v2:${id}`;
    const hit = await cache.get<{ at: number; value: T }>(key);
    let value: T;
    if (hit && Date.now() - hit.at < MAX_AGE_MS) {
      value = hit.value;
      cached.push(name);
    } else {
      value = await fetcher();
      await cache.set(key, { at: Date.now(), value });
    }
    timings[name] = performance.now() - t0;
    onProgress(`Got ${name}`);
    return value;
  };

  onProgress('Downloading roads, land status and elevation…');
  const [roads, land, dem] = await Promise.all([
    load('roads', () => fetchRoads(area, signal, onProgress)),
    load('land', () => fetchLand(area, signal)),
    load('elevation', async () => {
      const { grid: g, tiles, missingTiles } = await loadBox(expandBox(area, DEM_MARGIN_M), 'usgs13', DEM_OVERVIEW,
        (d, n) => onProgress(`Elevation tile ${d} of ${n}`), signal);
      if (missingTiles.length === tiles.length) throw new Error('No USGS elevation data for this area (outside the United States?).');
      return { west: g.west, north: g.north, dLon: g.dLon, dLat: g.dLat, width: g.width, height: g.height, data: g.data };
    }),
  ]);

  onProgress('Measuring candidates…');
  const grid = new ElevationGrid(dem.west, dem.north, dem.dLon, dem.dLat, dem.width, dem.height, dem.data);
  const measured = measure(area, { roads, land, dem: grid });
  Object.assign(timings, measured.timings);
  timings.total = performance.now() - start;
  return { ...measured, timings, cached };
}

/** Find and measure every candidate in the area. Needs no network. */
export function measure(area: BBox, { roads, land, dem: grid }: AreaData): Prepared {
  const timings: Record<string, number> = {};
  const start = performance.now();
  let t0 = start;
  const stage = (name: string) => {
    timings[name] = performance.now() - t0;
    t0 = performance.now();
  };
  const proj = projectionFor(area);
  const net = buildNetwork(roads, proj);
  const inWater = waterTest(roads, proj);
  const inArea = placeCandidates(net).filter((c) => {
    const lon = proj.lon(c.x), lat = proj.lat(c.y);
    return lon >= area.west && lon <= area.east && lat >= area.south && lat <= area.north && !inWater(c.x, c.y);
  });
  stage('network');
  const straight = straightDistances(net, inArea, MAIN_ROAD_MARGIN_M);
  const driving = drivingDistances(net, inArea);
  const spurDepth = deadEndDepth(net);
  stage('distances');
  const terrain = analyseTerrain(grid);
  const landGrid = rasterizeLand(land, grid);
  const spots: Spot[] = [];
  inArea.forEach((c, i) => {
    const lon = proj.lon(c.x), lat = proj.lat(c.y);
    const at = terrainAt(terrain, lon, lat);
    if (!at) return;
    const way = net.ways[net.edges[c.edge].way];
    const warnings: string[] = [];
    if (way.surface === 'unknown') warnings.push('road surface unknown');
    if (way.tags.access && way.tags.access !== 'yes') warnings.push(`road tagged access=${way.tags.access}`);
    if (way.tags['4wd_only'] === 'yes') warnings.push('road tagged 4WD only');
    if (/bad|horrible|impassable/.test(way.tags.smoothness ?? '')) warnings.push(`rough road (${way.tags.smoothness.replaceAll('_', ' ')})`);
    spots.push({
      ...at, lon, lat, x: c.x, y: c.y,
      manager: managerAt(landGrid, grid, lon, lat),
      straightM: straight[i],
      drivingM: driving[i],
      surface: way.surface,
      deadEnd: spurDepth(c.edge, c.t) >= SPUR_MIN_DEPTH_M,
      road: way.tags.ref ?? way.tags.name ?? way.tags.highway,
      warnings,
    });
  });
  stage('terrain');
  timings.total = performance.now() - start;
  return { area, spots, roads, land, surfaces: new Map(net.ways.map((w) => [w.id, w.surface])), timings, cached: [] };
}
