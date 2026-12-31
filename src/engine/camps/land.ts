/** Who manages the land: BLM Surface Management Agency polygons painted onto the elevation grid. */
import type { ElevationGrid } from '../dem.ts';

export type Manager = 'USFS' | 'BLM' | 'NPS' | 'STATE' | 'OTHER';
/** Grid codes: 0 is private, military, tribal or unknown; i + 1 is MANAGERS[i]. */
export const MANAGERS: Manager[] = ['USFS', 'BLM', 'NPS', 'STATE', 'OTHER'];

export function managerOf(agency: string): Manager | null {
  if (agency === 'USFS' || agency === 'BLM' || agency === 'NPS') return agency;
  if (agency === 'ST') return 'STATE';
  if (['FWS', 'USBR', 'LG', 'USACE', 'OTHFE'].includes(agency)) return 'OTHER';
  return null;
}

type Ring = number[][];
export interface LandFeature {
  properties: { ADMIN_AGENCY_CODE: string };
  geometry: { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] } | null;
}

/** Scanline fill, even-odd within each polygon so holes stay empty. A cell counts when its centre is inside. */
export function rasterizeLand(features: LandFeature[], grid: ElevationGrid): Uint8Array {
  const { west, north, dLon, dLat, width, height } = grid;
  const out = new Uint8Array(width * height);
  // Paint other land first and public land last, so a gap or overlap never hides public land.
  const coded = features.map((f) => {
    const m = managerOf(f.properties.ADMIN_AGENCY_CODE);
    return { f, code: m ? MANAGERS.indexOf(m) + 1 : 0 };
  }).sort((a, b) => Number(a.code > 0) - Number(b.code > 0));

  for (const { f, code } of coded) {
    const g = f.geometry;
    if (!g) continue;
    for (const polygon of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) {
      const crossings: number[][] = Array.from({ length: height }, () => []);
      for (const ring of polygon) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const ax = (ring[j][0] - west) / dLon - 0.5, ay = (north - ring[j][1]) / dLat - 0.5;
          const bx = (ring[i][0] - west) / dLon - 0.5, by = (north - ring[i][1]) / dLat - 0.5;
          if (ay === by) continue;
          const lo = Math.min(ay, by), hi = Math.max(ay, by);
          for (let r = Math.max(0, Math.ceil(lo)); r < Math.min(height, hi); r++) {
            crossings[r].push(ax + ((r - ay) / (by - ay)) * (bx - ax));
          }
        }
      }
      for (let r = 0; r < height; r++) {
        const xs = crossings[r].sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const from = Math.max(0, Math.ceil(xs[k])), to = Math.min(width, Math.floor(xs[k + 1]) + 1);
          if (to > from) out.fill(code, r * width + from, r * width + to);
        }
      }
    }
  }
  return out;
}

export function managerAt(land: Uint8Array, grid: ElevationGrid, lon: number, lat: number): Manager | null {
  const c = Math.floor((lon - grid.west) / grid.dLon), r = Math.floor((grid.north - lat) / grid.dLat);
  if (c < 0 || r < 0 || c >= grid.width || r >= grid.height) return null;
  return MANAGERS[land[r * grid.width + c] - 1] ?? null;
}
