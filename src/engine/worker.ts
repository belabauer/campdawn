/**
 * Web Worker: loads elevation around a point and runs the heavy parts — the
 * point horizon, and the area overlay — so the page stays responsive. Sun
 * crossings for a point are cheap and run on the main thread.
 */
import { loadTiers, type TierInfo } from './dem-loader.ts';
import { areaTiers, downloadArea } from './area.ts';
import { areaAt, type AreaMeta } from './store.ts';
import { cropGrid } from './dem.ts';
import { computeHorizon, type HorizonData } from './horizon.ts';
import { computeSunOverlay, type SunOverlay } from './overlay.ts';

export type WorkerRequest =
  | { kind: 'horizon'; id: number; lat: number; lon: number; eyeHeight: number }
  | {
    kind: 'overlay'; id: number; lat: number; lon: number; eyeHeight: number;
    start: number; end: number; stepMin: number; sweepHalfKm: number; displayHalfKm: number;
  }
  | { kind: 'download'; id: number; lat: number; lon: number; areaId: string; name: string; halfKm: number };

export type WorkerResponse =
  | { kind: WorkerRequest['kind']; id: number; type: 'progress'; message: string; fraction?: number }
  | { kind: 'horizon'; id: number; type: 'done'; horizon: HorizonData; tiers: TierInfo[]; area: string | null; dataMs: number; horizonMs: number }
  | { kind: 'overlay'; id: number; type: 'done'; overlay: SunOverlay; cellM: number; area: string | null; dataMs: number; computeMs: number }
  | { kind: 'download'; id: number; type: 'done'; area: AreaMeta }
  | { kind: WorkerRequest['kind']; id: number; type: 'error'; message: string; stack?: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(msg: WorkerResponse, transfer?: Transferable[]): void;
};

// Handle requests one at a time so concurrent requests share downloaded
// elevation; skip a request once a newer one of the same kind has arrived.
const latest: Partial<Record<WorkerRequest['kind'], number>> = {};
let queue: Promise<void> = Promise.resolve();
ctx.onmessage = (e) => {
  // Downloads take minutes: run them beside the query queue, not in it.
  if (e.data.kind === 'download') { void download(e.data); return; }
  latest[e.data.kind] = e.data.id;
  const req = e.data;
  queue = queue.then(() => handle(req));
};

async function download(req: Extract<WorkerRequest, { kind: 'download' }>): Promise<void> {
  const { id, kind } = req;
  try {
    const area = await downloadArea(
      { id: req.areaId, name: req.name, lat: req.lat, lon: req.lon, halfKm: req.halfKm },
      (p) => ctx.postMessage({ kind, id, type: 'progress', message: p.message, fraction: p.fraction }),
    );
    ctx.postMessage({ kind, id, type: 'done', area });
  } catch (err) {
    ctx.postMessage({ kind, id, type: 'error', message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined });
  }
}

/** Elevation around a point: from a downloaded area when one covers it, else from USGS online. */
async function elevationFor(lat: number, lon: number, onProgress: (m: string) => void) {
  const area = await areaAt(lat, lon).catch(() => undefined);
  if (area) {
    onProgress(`Reading offline area "${area.name}"…`);
    return { ...(await areaTiers(area, lat)), area: area.name };
  }
  const r = await loadTiers(lat, lon, (p) => onProgress(`Loading ${p.tier} elevation: ${p.tilesDone}/${p.tilesTotal} tiles`));
  return { ...r, area: null };
}

async function handle(req: Exclude<WorkerRequest, { kind: 'download' }>): Promise<void> {
  const { id, kind, lat, lon } = req;
  if (latest[kind] !== id) return;
  try {
    const t0 = performance.now();
    const { tiers, info, area } = await elevationFor(lat, lon, (message) => ctx.postMessage({ kind, id, type: 'progress', message }));
    const t1 = performance.now();

    if (req.kind === 'horizon') {
      const h = computeHorizon(lat, lon, tiers, { eyeHeight: req.eyeHeight });
      const horizon: HorizonData = {
        lat: h.lat, lon: h.lon, azStep: h.azStep, angles: h.angles, dist: h.dist,
        groundElevation: h.groundElevation, observerElevation: h.observerElevation,
        missingFraction: h.missingFraction, samples: h.samples,
      };
      ctx.postMessage({ kind: 'horizon', id, type: 'done', horizon, tiers: info, area, dataMs: t1 - t0, horizonMs: performance.now() - t1 });
      return;
    }

    // Overlay: a 10 m sweep over the displayed square (the "near" ring), fed at
    // its edges by a ~40 m sweep over a larger square (the "mid" ring); terrain
    // beyond that comes from a far-field horizon at the centre.
    const sweepM = req.sweepHalfKm * 1000, displayM = req.displayHalfKm * 1000;
    const byName = (n: string) => tiers.find((_, i) => info[i].name === n);
    const near = byName('near') ?? tiers[0];
    const mid = byName('mid') ?? tiers[Math.min(1, tiers.length - 1)];
    const grid = cropGrid(near.grid, lat, lon, displayM);
    const outer = cropGrid(mid.grid, lat, lon, sweepM);
    const far = computeHorizon(lat, lon, tiers, { eyeHeight: req.eyeHeight, minDistM: sweepM, azStepDeg: 1 });
    const overlay = computeSunOverlay(grid, lat, lon, req.start, req.end, (az) => far.angleAt(az), {
      stepMin: req.stepMin, eyeHeight: req.eyeHeight, crop: { halfSizeM: displayM }, outer,
    });
    ctx.postMessage(
      { kind: 'overlay', id, type: 'done', overlay, cellM: grid.cellSizeM(lat), area, dataMs: t1 - t0, computeMs: performance.now() - t1 },
      [overlay.rise.buffer, overlay.set.buffer, overlay.litMin.buffer],
    );
  } catch (err) {
    ctx.postMessage({ kind, id, type: 'error', message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined });
  }
}
