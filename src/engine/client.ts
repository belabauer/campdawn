/**
 * Main-thread wrapper around the engine worker. One request of each kind is
 * in flight at a time; a newer request supersedes the older one.
 */
import { Horizon } from './horizon.ts';
import type { WorkerRequest, WorkerResponse } from './worker.ts';
import type { TierInfo } from './dem-loader.ts';
import type { SunOverlay } from './overlay.ts';

export interface HorizonResult {
  horizon: Horizon;
  tiers: TierInfo[];
  dataMs: number;
  horizonMs: number;
}

export interface OverlayResult {
  overlay: SunOverlay;
  cellM: number;
  dataMs: number;
  computeMs: number;
}

type Kind = WorkerRequest['kind'];
interface Pending { id: number; resolve: (r: any) => void; reject: (e: Error) => void; onProgress?: (m: string) => void }

type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

export class EngineClient {
  private worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private nextId = 1;
  private pending: Partial<Record<Kind, Pending>> = {};

  constructor() {
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const m = e.data;
      const p = this.pending[m.kind];
      if (!p || m.id !== p.id) return; // stale answer
      if (m.type === 'progress') { p.onProgress?.(`Loading ${m.tier} elevation: ${m.tilesDone}/${m.tilesTotal} tiles`); return; }
      delete this.pending[m.kind];
      if (m.type === 'error') { console.error(`engine ${m.kind} failed:`, m.stack ?? m.message); p.reject(new Error(m.message)); }
      else if (m.kind === 'horizon') p.resolve({ horizon: new Horizon(m.horizon), tiers: m.tiers, dataMs: m.dataMs, horizonMs: m.horizonMs });
      else p.resolve({ overlay: m.overlay, cellM: m.cellM, dataMs: m.dataMs, computeMs: m.computeMs });
    };
  }

  private send<R>(req: DistributiveOmit<WorkerRequest, 'id'>, onProgress?: (m: string) => void): Promise<R> {
    this.pending[req.kind]?.reject(new Error('superseded'));
    const id = this.nextId++;
    return new Promise<R>((resolve, reject) => {
      this.pending[req.kind] = { id, resolve, reject, onProgress };
      this.worker.postMessage({ ...req, id });
    });
  }

  horizon(lat: number, lon: number, eyeHeight: number, onProgress?: (m: string) => void): Promise<HorizonResult> {
    return this.send({ kind: 'horizon', lat, lon, eyeHeight }, onProgress);
  }

  overlay(
    lat: number, lon: number, start: number, end: number,
    opts: { eyeHeight: number; stepMin: number; sweepHalfKm: number; displayHalfKm: number },
    onProgress?: (m: string) => void,
  ): Promise<OverlayResult> {
    return this.send({ kind: 'overlay', lat, lon, start, end, ...opts }, onProgress);
  }
}
