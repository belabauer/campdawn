/** Runs downloads and analysis off the main thread and keeps the measured area in memory. */
import { browserCache } from './cache.ts';
import { managerOf } from './land.ts';
import { prepare, type Prepared } from './pipeline.ts';
import { prepareStored } from './stored.ts';
import { search, type SearchResult } from './search.ts';
import type { SearchSpec } from './spec.ts';
import type { BBox } from '../geo.ts';
import type { Feature, FeatureCollection } from 'geojson';

export type WorkerRequest =
  /** stored: search a downloaded area's data (its id) instead of downloading. */
  | { type: 'prepare'; id: number; area: BBox; stored?: string }
  | { type: 'search'; id: number; spec: SearchSpec; limit: number };

export type WorkerResponse =
  | { type: 'progress'; id: number; message: string }
  | { type: 'ready'; id: number; roads: FeatureCollection; land: FeatureCollection; candidates: number; timings: Record<string, number>; cached: string[] }
  | { type: 'results'; id: number; result: SearchResult; ms: number }
  | { type: 'error'; id: number; message: string };

const cache = browserCache();
const send = (m: WorkerResponse) => postMessage(m);
let data: Prepared | null = null;
let running: AbortController | null = null;

onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  try {
    if (req.type === 'search') {
      if (!data) return;
      const t0 = performance.now();
      const result = search(data.spots, req.spec, req.limit);
      send({ type: 'results', id: req.id, result, ms: performance.now() - t0 });
      return;
    }
    running?.abort();
    const ctrl = (running = new AbortController());
    const say = (message: string) => { if (!ctrl.signal.aborted) send({ type: 'progress', id: req.id, message }); };
    const next = req.stored
      ? await prepareStored(req.area, req.stored, say)
      : await prepare(req.area, cache, say, ctrl.signal);
    if (ctrl.signal.aborted) return;
    data = next;
    send({
      type: 'ready', id: req.id,
      roads: {
        type: 'FeatureCollection',
        features: next.roads.filter((w) => next.surfaces.has(w.id)).map((w) => ({
          type: 'Feature',
          properties: { surface: next.surfaces.get(w.id) },
          geometry: { type: 'LineString', coordinates: w.geometry.map((p) => [p.lon, p.lat]) },
        })),
      },
      land: {
        type: 'FeatureCollection',
        features: next.land.flatMap((f): Feature[] => {
          const manager = managerOf(f.properties.ADMIN_AGENCY_CODE);
          return manager && f.geometry ? [{ type: 'Feature', properties: { manager }, geometry: f.geometry }] : [];
        }),
      },
      candidates: next.spots.length,
      timings: next.timings,
      cached: next.cached,
    });
  } catch (err) {
    if (req.type === 'prepare' && running?.signal.aborted) return;
    console.error(err);
    send({ type: 'error', id: req.id, message: err instanceof Error ? err.message : String(err) });
  }
};
