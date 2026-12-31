/** Campsite search from a downloaded area: the same measuring, on stored data, with no network. */
import { readRing, unpackJson } from '../area.ts';
import { ElevationGrid } from '../dem.ts';
import { expandBox, type BBox } from '../geo.ts';
import { getLayer, listAreas, type AreaMeta } from '../store.ts';
import type { LandFeature } from './land.ts';
import { DEM_MARGIN_M, measure, type Prepared } from './pipeline.ts';
import type { OsmWay } from './roads.ts';

/**
 * The search's elevation grid (cells twice the near ring's, about 20 m) over `box`,
 * sampled from the near ring and, beyond it, from the coarser mid ring.
 */
export function gridFromRings(box: BBox, near: ElevationGrid, mid: ElevationGrid): ElevationGrid {
  const dLon = near.dLon * 2, dLat = near.dLat * 2;
  // Keep cell edges on the near ring's cell edges, so each cell inside it is the mean of four.
  const west = near.west + Math.floor((box.west - near.west) / dLon) * dLon;
  const north = near.north - Math.floor((near.north - box.north) / dLat) * dLat;
  const width = Math.ceil((box.east - west) / dLon), height = Math.ceil((north - box.south) / dLat);
  const data = new Float32Array(width * height);
  for (let r = 0; r < height; r++) {
    const lat = north - (r + 0.5) * dLat;
    for (let c = 0; c < width; c++) {
      const lon = west + (c + 0.5) * dLon;
      const v = near.sample(lon, lat);
      data[r * width + c] = v === v ? v : mid.sample(lon, lat);
    }
  }
  return new ElevationGrid(west, north, dLon, dLat, width, height, data);
}

export async function prepareStored(area: BBox, areaId: string, onProgress: (message: string) => void = () => {}): Promise<Prepared> {
  const start = performance.now();
  const stored: AreaMeta | undefined = (await listAreas()).find((a) => a.id === areaId);
  if (!stored) throw new Error('That offline area is no longer on this device.');
  onProgress(`Reading offline area "${stored.name}"…`);
  const [roads, land] = await Promise.all(['roads', 'land'].map(async (name) => {
    const packed = await getLayer(areaId, name);
    if (!packed) throw new Error(`Offline area "${stored.name}" has no campsite data. Add it in the list of areas while online.`);
    return unpackJson<unknown>(packed);
  }));
  const near = await readRing(stored, 'near'), mid = await readRing(stored, 'mid');
  const dem = gridFromRings(expandBox(area, DEM_MARGIN_M), near, mid);
  const read = performance.now() - start;
  onProgress('Measuring candidates…');
  const result = measure(area, { roads: roads as OsmWay[], land: land as LandFeature[], dem });
  return { ...result, timings: { ...result.timings, read, total: performance.now() - start } };
}
