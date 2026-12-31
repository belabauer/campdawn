/** Keeps spots out of ponds and lakes: flat water looks like perfect flat ground in the elevation data. */
import { segmentDistance } from './distance.ts';
import type { Projection } from '../geo.ts';
import type { OsmWay } from './roads.ts';

/** A spot this close to the water's edge counts as in it. */
export const WATER_GAP_M = 30;

export function waterTest(ways: OsmWay[], proj: Projection): (x: number, y: number) => boolean {
  const shapes = ways.filter((w) => w.tags?.natural === 'water' && w.geometry?.length > 2).map((w) => {
    const pts = w.geometry.map((p) => [proj.x(p.lon), proj.y(p.lat)]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return { pts, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  });
  const g = WATER_GAP_M;
  return (x, y) => shapes.some(({ pts, x0, x1, y0, y1 }) => {
    if (x < x0 - g || x > x1 + g || y < y0 - g || y > y1 + g) return false;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[j];
      if (segmentDistance(x, y, ax, ay, bx, by) <= g) return true;
      if ((ay > y) !== (by > y) && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) inside = !inside;
    }
    return inside;
  });
}
