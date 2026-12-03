/**
 * Web Worker: loads elevation around a point and runs the heavy parts — the
 * point horizon, and the area overlay — so the page stays responsive. Sun
 * crossings for a point are cheap and run on the main thread.
 */
import { loadTiers, type TierInfo } from './dem-loader.ts';
import { cropGrid } from './dem.ts';
import { computeHorizon, type HorizonData } from './horizon.ts';
import { computeSunOverlay, type SunOverlay } from './overlay.ts';

export type WorkerRequest =
  | { kind: 'horizon'; id: number; lat: number; lon: number; eyeHeight: number }
  | {
    kind: 'overlay'; id: number; lat: number; lon: number; eyeHeight: number;
    start: number; end: number; stepMin: number; sweepHalfKm: number; displayHalfKm: number;
  };

export type WorkerResponse =
  | { kind: WorkerRequest['kind']; id: number; type: 'progress'; tier: string; tilesDone: number; tilesTotal: number }
  | { kind: 'horizon'; id: number; type: 'done'; horizon: HorizonData; tiers: TierInfo[]; dataMs: number; horizonMs: number }
  | { kind: 'overlay'; id: number; type: 'done'; overlay: SunOverlay; cellM: number; dataMs: number; computeMs: number }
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
  latest[e.data.kind] = e.data.id;
  queue = queue.then(() => handle(e.data));
};

async function handle(req: WorkerRequest): Promise<void> {
  const { id, kind, lat, lon } = req;
  if (latest[kind] !== id) return;
  try {
    const t0 = performance.now();
    const { tiers, info } = await loadTiers(lat, lon, (p) => ctx.postMessage({ kind, id, type: 'progress', ...p }));
    const t1 = performance.now();

    if (req.kind === 'horizon') {
      const h = computeHorizon(lat, lon, tiers, { eyeHeight: req.eyeHeight });
      const horizon: HorizonData = {
        lat: h.lat, lon: h.lon, azStep: h.azStep, angles: h.angles, dist: h.dist,
        groundElevation: h.groundElevation, observerElevation: h.observerElevation,
        missingFraction: h.missingFraction, samples: h.samples,
      };
      ctx.postMessage({ kind: 'horizon', id, type: 'done', horizon, tiers: info, dataMs: t1 - t0, horizonMs: performance.now() - t1 });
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
      { kind: 'overlay', id, type: 'done', overlay, cellM: grid.cellSizeM(lat), dataMs: t1 - t0, computeMs: performance.now() - t1 },
      [overlay.rise.buffer, overlay.set.buffer, overlay.litMin.buffer],
    );
  } catch (err) {
    ctx.postMessage({ kind, id, type: 'error', message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined });
  }
}
