/** Downloads roads and water (Overpass) and land status (BLM) for an area. */
import sources from '../../../config/sources.json' with { type: 'json' };
import { expandBox, type BBox } from '../geo.ts';
import type { LandFeature } from './land.ts';
import { NetworkError, timeoutSignal } from '../net.ts';
import { DRIVABLE, type OsmWay } from './roads.ts';

/** All drivable roads this far beyond the area, so routes to pavement can leave it. */
export const ROAD_MARGIN_M = 5000;
/** Main roads this far beyond it, so distant pavement still counts. */
export const MAIN_ROAD_MARGIN_M = 10000;

const box = (b: BBox) => [b.south, b.west, b.north, b.east].map((v) => v.toFixed(5)).join(',');

export function roadQuery(area: BBox): string {
  const all = DRIVABLE.join('|');
  const main = DRIVABLE.filter((h) => /^(motorway|trunk|primary|secondary|tertiary)/.test(h)).join('|');
  return `[out:json][timeout:90];(`
    + `way[highway~"^(${all})$"][service!~"^(driveway|parking_aisle|drive-through|emergency_access)$"](${box(expandBox(area, ROAD_MARGIN_M))});`
    + `way[highway~"^(${main})$"](${box(expandBox(area, MAIN_ROAD_MARGIN_M))});`
    + `way[natural=water](${box(area)});`
    + `);out body geom;`;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

async function getJson(url: string, init: RequestInit, timeoutMs: number, what: string, signal?: AbortSignal): Promise<any> {
  const t = timeoutSignal(timeoutMs, signal);
  try {
    const res = await fetch(url, { ...init, signal: t.signal });
    if (!res.ok) throw Object.assign(new NetworkError(`${what} server error (${res.status}). Try again in a minute.`), { status: res.status });
    return await res.json();
  } catch (e) {
    if (signal?.aborted || e instanceof NetworkError) throw e;
    throw new NetworkError(`Could not download ${what.toLowerCase()} data. Try again.`);
  } finally {
    t.clear();
  }
}

export async function fetchRoads(area: BBox, signal?: AbortSignal, onWait?: (message: string) => void): Promise<OsmWay[]> {
  const init: RequestInit = { method: 'POST', body: new URLSearchParams({ data: roadQuery(area) }) };
  // Browsers set their own User-Agent; Node needs one for Overpass to accept the request.
  if (typeof window === 'undefined' && typeof document === 'undefined') init.headers = { 'User-Agent': 'campdawn/0.1' };
  for (let attempt = 0; ; attempt++) {
    try {
      const json = await getJson(sources.overpass, init, 120_000, 'Road', signal);
      // Overpass reports running out of time or memory in a "remark" with a partial result.
      if (json.remark?.includes('error')) throw new NetworkError('Road server gave up on this area. Try a smaller one.');
      return json.elements;
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (attempt >= 1 || !(status === 429 || status === 504)) throw e;
      onWait?.('Road server is busy; waiting 30 s…');
      await sleep(30_000, signal);
    }
  }
}

export async function fetchLand(area: BBox, signal?: AbortSignal): Promise<LandFeature[]> {
  const params = new URLSearchParams({
    where: '1=1',
    geometry: `${area.west},${area.south},${area.east},${area.north}`,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    outSR: '4326',
    outFields: 'ADMIN_AGENCY_CODE',
    maxAllowableOffset: '0.0001',
    geometryPrecision: '5',
    f: 'geojson',
  });
  const json = await getJson(`${sources.land}?${params}`, {}, 60_000, 'Land status', signal);
  if (!json.features || json.exceededTransferLimit || json.properties?.exceededTransferLimit) {
    throw new NetworkError('Land status data came back incomplete. Try a smaller area.');
  }
  return json.features;
}
