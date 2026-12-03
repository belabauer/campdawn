import { ElevationGrid } from '../src/engine/dem.ts';
import { EARTH_RADIUS_M } from '../src/engine/geo.ts';

const M_PER_DEG_LAT = (EARTH_RADIUS_M * Math.PI) / 180;

/**
 * Build a synthetic DEM around a centre point. `f(east, north)` returns the
 * elevation in metres for a position given in metres east/north of the centre.
 */
export function syntheticGrid(
  lat: number,
  lon: number,
  halfSizeM: number,
  cellM: number,
  f: (east: number, north: number) => number,
): ElevationGrid {
  const mPerDegLon = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
  const dLat = cellM / M_PER_DEG_LAT;
  const dLon = cellM / mPerDegLon;
  const n = Math.ceil((2 * halfSizeM) / cellM);
  const west = lon - (n / 2) * dLon;
  const north = lat + (n / 2) * dLat;
  const data = new Float32Array(n * n);
  for (let r = 0; r < n; r++) {
    const plat = north - (r + 0.5) * dLat;
    for (let c = 0; c < n; c++) {
      const plon = west + (c + 0.5) * dLon;
      data[r * n + c] = f((plon - lon) * mPerDegLon, (plat - lat) * M_PER_DEG_LAT);
    }
  }
  return new ElevationGrid(west, north, dLon, dLat, n, n, data);
}

export const minutes = (ms: number) => ms / 60000;
