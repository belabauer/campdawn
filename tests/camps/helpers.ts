import { ElevationGrid } from '../../src/engine/dem.ts';
import { M_PER_DEG_LAT } from '../../src/engine/geo.ts';
import type { OsmWay } from '../../src/engine/camps/roads.ts';

/** A square grid at the equator, so degrees convert to metres the same both ways. */
export function gridFrom(size: number, cellM: number, height: (x: number, y: number) => number): ElevationGrid {
  const d = cellM / M_PER_DEG_LAT;
  const half = (size * d) / 2;
  const data = new Float32Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) data[r * size + c] = height((c + 0.5 - size / 2) * cellM, (size / 2 - r - 0.5) * cellM);
  }
  return new ElevationGrid(-half, half, d, d, size, size, data);
}

export const proj = {
  x: (lon: number) => lon * M_PER_DEG_LAT,
  y: (lat: number) => lat * M_PER_DEG_LAT,
  lon: (x: number) => x / M_PER_DEG_LAT,
  lat: (y: number) => y / M_PER_DEG_LAT,
};

/** A way through the given points (metres); equal points share a node. */
export function way(id: number, tags: Record<string, string>, points: [number, number][]): OsmWay {
  return {
    id,
    tags,
    nodes: points.map(([x, y]) => (x + 100000) * 1000000 + (y + 100000)),
    geometry: points.map(([x, y]) => ({ lat: proj.lat(y), lon: proj.lon(x) })),
  };
}
