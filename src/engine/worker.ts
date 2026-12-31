/**
 * Web Worker: loads elevation around a point and runs the heavy parts — the
 * point horizon, and the area overlay — so the page stays responsive. Sun
 * crossings for a point are cheap and run on the main thread.
 */
import { loadTiers, type TierInfo } from './dem-loader.ts';
import { addCampsiteDataTo, areaTiers, downloadArea, loadAreaRings, type Downloaded } from './area.ts';
import { checkMorning, type Checked, type MorningRule } from './morning.ts';
import { areaAt, deleteArea, listAreas, type AreaMeta } from './store.ts';
import { cropGrid } from './dem.ts';
import { computeHorizon, type HorizonData } from './horizon.ts';
import { computeSunOverlay, type SunOverlay } from './overlay.ts';

export type WorkerRequest =
  | { kind: 'horizon'; id: number; lat: number; lon: number; eyeHeight: number }
  | {
    kind: 'overlay'; id: number; lat: number; lon: number; eyeHeight: number;
    start: number; end: number; stepMin: number; sweepHalfKm: number; displayHalfKm: number;
  }
  | { kind: 'download'; id: number; lat: number; lon: number; areaId: string; name: string; halfKm: number }
  /** Nobody wants the morning check any more. */
  | { kind: 'stop-morning'; id?: never }
  /** Add campsite search data to an area already stored. */
  | { kind: 'campsite'; id: number; areaId: string }
  | ({
    /** lat, lon, halfKm: the square that holds the spots. */
    kind: 'morning'; id: number; lat: number; lon: number; halfKm: number;
    spots: { lat: number; lon: number }[];
  } & MorningRule);

export type WorkerResponse =
  | { kind: WorkerRequest['kind']; id: number; type: 'progress'; message: string; fraction?: number }
  | { kind: 'horizon'; id: number; type: 'done'; horizon: HorizonData; tiers: TierInfo[]; area: string | null; dataMs: number; horizonMs: number }
  | { kind: 'overlay'; id: number; type: 'done'; overlay: SunOverlay; cellM: number; area: string | null; dataMs: number; computeMs: number }
  | { kind: 'download' | 'campsite'; id: number; type: 'done'; area: Downloaded }
  | { kind: 'morning'; id: number; type: 'done'; checked: Checked[] }
  | { kind: WorkerRequest['kind']; id: number; type: 'error'; message: string; stack?: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(msg: WorkerResponse, transfer?: Transferable[]): void;
};

// Handle requests one at a time so concurrent requests share downloaded
// elevation. A newer request of the same kind skips older queued ones and
// aborts the one in progress, so a stalled download on weak signal never
// holds up the next query (for example one inside an offline area).
const latest: Partial<Record<WorkerRequest['kind'], number>> = {};
const running: Partial<Record<WorkerRequest['kind'], AbortController>> = {};
let queue: Promise<void> = Promise.resolve();
ctx.onmessage = (e) => {
  // Downloads take minutes: run them beside the query queue, not in it.
  if (e.data.kind === 'download') { void download(e.data); return; }
  if (e.data.kind === 'campsite') { void campsite(e.data); return; }
  if (e.data.kind === 'stop-morning') { delete latest.morning; dropUnfinishedRings(); return; }
  latest[e.data.kind] = e.data.id;
  running[e.data.kind]?.abort(new DOMException('superseded', 'AbortError'));
  // The morning filter takes seconds: it runs beside the queue and yields between spots.
  if (e.data.kind === 'morning') { void morning(e.data); return; }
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
    // Leave nothing half-stored behind: a failed download is removed, not kept as "Incomplete".
    await deleteArea(req.areaId).catch((e) => console.warn('Could not remove the failed download', e));
    ctx.postMessage({ kind, id, type: 'error', message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined });
  }
}

async function campsite(req: Extract<WorkerRequest, { kind: 'campsite' }>): Promise<void> {
  const { id, kind } = req;
  try {
    const area = await addCampsiteDataTo(req.areaId, (p) => ctx.postMessage({ kind, id, type: 'progress', message: p.message }));
    ctx.postMessage({ kind, id, type: 'done', area });
  } catch (err) {
    ctx.postMessage({ kind, id, type: 'error', message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined });
  }
}

type Rings = Awaited<ReturnType<typeof loadAreaRings>>;
/** Terrain loaded for the campsite spots of one search. Point queries inside it use it too, so their times agree. */
let searchRings: Rings | null = null;
/** The load in progress or done, by area. A changed filter meanwhile waits for it rather than starting again. */
let ringsLoad: { key: string; rings: Promise<Rings>; abort: AbortController } | null = null;
let ringsProgress: (message: string) => void = () => {};

const inside = (b: Rings['bounds'], p: { lat: number; lon: number }) => p.lon >= b.west && p.lon <= b.east && p.lat >= b.south && p.lat <= b.north;

function loadRings(lat: number, lon: number, halfKm: number): Promise<Rings> {
  const key = `${lat},${lon},${halfKm}`;
  if (ringsLoad?.key !== key) {
    dropUnfinishedRings();
    searchRings = null; // one area's terrain at a time
    const abort = new AbortController();
    const rings = loadAreaRings(lat, lon, halfKm, (p) => ringsProgress(`Loading ${p.tier} terrain: ${p.tilesDone}/${p.tilesTotal} tiles`), abort.signal);
    const mine = { key, rings, abort };
    ringsLoad = mine;
    rings.then((r) => { if (ringsLoad === mine) searchRings = r; }, () => { if (ringsLoad === mine) ringsLoad = null; });
  }
  return ringsLoad.rings;
}

/** Stop a terrain download nobody is waiting for, so it does not go on using data and memory. */
function dropUnfinishedRings(): void {
  if (!ringsLoad || searchRings) return;
  ringsLoad.abort.abort();
  ringsLoad = null;
}

async function morning(req: Extract<WorkerRequest, { kind: 'morning' }>): Promise<void> {
  const { id, kind } = req;
  const say = (message: string) => { if (latest.morning === id) ctx.postMessage({ kind, id, type: 'progress', message }); };
  try {
    // Areas can overlap: take one that holds every spot, not just the middle of the search.
    const stored = (await listAreas().catch(() => [])).find((a) => a.status === 'ready' && req.spots.every((s) => inside(a.bounds, s)));
    let tiers;
    if (stored) tiers = (await areaTiers(stored, req.lat)).tiers;
    else if (searchRings && req.spots.every((s) => inside(searchRings!.bounds, s))) tiers = searchRings.tiers;
    else {
      ringsProgress = say;
      tiers = (await loadRings(req.lat, req.lon, req.halfKm)).tiers;
    }
    if (latest.morning !== id) return;
    const checked = await checkMorning(req.spots, tiers, req,
      (tried, passed, of) => say(`Checking morning sun: ${tried} of ${of} spots, ${passed} so far`), () => latest.morning !== id);
    if (checked) ctx.postMessage({ kind, id, type: 'done', checked });
  } catch (err) {
    ctx.postMessage({ kind, id, type: 'error', message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined });
  }
}

/** Elevation around a point: from a downloaded area when one covers it, else from USGS online. */
async function elevationFor(lat: number, lon: number, point: boolean, onProgress: (m: string) => void, signal: AbortSignal) {
  let area: AreaMeta | undefined;
  try {
    area = await areaAt(lat, lon);
  } catch (e) {
    // Storage failed (not "no area"): offline that is fatal, online the network can stand in.
    console.warn('Offline storage unreadable', e);
    if (!navigator.onLine) throw new Error('Could not read the offline areas on this device. Close the app fully and open it again.');
  }
  if (area) {
    onProgress(`Reading offline area "${area.name}"…`);
    return { ...(await areaTiers(area, lat)), area: area.name };
  }
  if (point && searchRings && inside(searchRings.bounds, { lat, lon })) return { tiers: searchRings.tiers, info: searchRings.info, area: null };
  const r = await loadTiers(lat, lon, (p) => onProgress(`Loading ${p.tier} elevation: ${p.tilesDone}/${p.tilesTotal} tiles`), undefined, signal);
  return { ...r, area: null };
}

async function handle(req: Extract<WorkerRequest, { kind: 'horizon' | 'overlay' }>): Promise<void> {
  const { id, kind, lat, lon } = req;
  if (latest[kind] !== id) return;
  const ctrl = new AbortController();
  running[kind] = ctrl;
  try {
    const t0 = performance.now();
    const { tiers, info, area } = await elevationFor(lat, lon, kind === 'horizon', (message) => ctx.postMessage({ kind, id, type: 'progress', message }), ctrl.signal);
    if (ctrl.signal.aborted) return; // superseded while loading; the client ignores stale answers anyway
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
    if (ctrl.signal.aborted) return;
    ctx.postMessage({ kind, id, type: 'error', message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined });
  } finally {
    if (running[kind] === ctrl) delete running[kind];
  }
}
