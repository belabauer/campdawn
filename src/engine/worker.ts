/**
 * Web Worker: loads elevation around a point and computes its horizon, so the
 * page stays responsive. Sun crossings are cheap and run on the main thread.
 */
import { loadTiers } from './dem-loader.ts';
import { computeHorizon, type HorizonData } from './horizon.ts';
import type { TierInfo } from './dem-loader.ts';

export interface HorizonRequest { id: number; lat: number; lon: number; eyeHeight: number }
export type HorizonResponse =
  | { id: number; type: 'progress'; tier: string; tilesDone: number; tilesTotal: number }
  | { id: number; type: 'done'; horizon: HorizonData; tiers: TierInfo[]; dataMs: number; horizonMs: number }
  | { id: number; type: 'error'; message: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<HorizonRequest>) => void) | null;
  postMessage(msg: HorizonResponse): void;
};

ctx.onmessage = async (e) => {
  const { id, lat, lon, eyeHeight } = e.data;
  try {
    const t0 = performance.now();
    const { tiers, info } = await loadTiers(lat, lon, (p) => ctx.postMessage({ id, type: 'progress', ...p }));
    const t1 = performance.now();
    const h = computeHorizon(lat, lon, tiers, { eyeHeight });
    const t2 = performance.now();
    const horizon: HorizonData = {
      lat: h.lat, lon: h.lon, azStep: h.azStep, angles: h.angles, dist: h.dist,
      groundElevation: h.groundElevation, observerElevation: h.observerElevation,
      missingFraction: h.missingFraction, samples: h.samples,
    };
    ctx.postMessage({ id, type: 'done', horizon, tiers: info, dataMs: t1 - t0, horizonMs: t2 - t1 });
  } catch (err) {
    ctx.postMessage({ id, type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
