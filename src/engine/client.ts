/**
 * Main-thread wrapper around the engine worker. One request of each kind is
 * in flight at a time; a newer request supersedes the older one.
 */
import { Horizon } from './horizon.ts';
import type { WorkerRequest, WorkerResponse } from './worker.ts';
import type { TierInfo } from './dem-loader.ts';
import type { Checked, MorningRule } from './morning.ts';
import type { Downloaded } from './area.ts';
import type { SunOverlay } from './overlay.ts';
import type { AreaMeta } from './store.ts';

export interface HorizonResult {
  horizon: Horizon;
  tiers: TierInfo[];
  /** Name of the offline area the elevation came from, or null for online data. */
  area: string | null;
  dataMs: number;
  horizonMs: number;
}

export interface OverlayResult {
  overlay: SunOverlay;
  cellM: number;
  area: string | null;
  dataMs: number;
  computeMs: number;
}

type Kind = WorkerRequest['kind'];
interface Pending { id: number; resolve: (r: any) => void; reject: (e: Error) => void; onProgress?: (m: string, fraction?: number) => void }

type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

export class EngineClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending: Partial<Record<Kind, Pending>> = {};

  constructor() {
    this.start();
  }

  /**
   * Start (or restart) the worker. If it crashes (Safari can kill it when memory
   * runs short), every waiting request fails with a clear message instead of
   * hanging, and the next request gets a fresh worker.
   */
  private start(): Worker {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    const crashed = (e: Event) => {
      console.error('Engine worker failed', e);
      e.preventDefault?.();
      worker.terminate();
      if (this.worker === worker) this.worker = null; // the next request starts a new one
      const waiting = Object.values(this.pending);
      this.pending = {};
      for (const p of waiting) p?.reject(new Error('The calculation stopped unexpectedly (the device may be low on memory). Try again.'));
    };
    worker.onerror = crashed;
    worker.onmessageerror = crashed;
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const m = e.data;
      const p = this.pending[m.kind];
      if (!p || m.id !== p.id) return; // stale answer
      if (m.type === 'progress') { p.onProgress?.(m.message, m.fraction); return; }
      delete this.pending[m.kind];
      if (m.type === 'error') { console.error(`engine ${m.kind} failed:`, m.stack ?? m.message); p.reject(new Error(m.message)); }
      else if (m.kind === 'horizon') p.resolve({ horizon: new Horizon(m.horizon), tiers: m.tiers, area: m.area, dataMs: m.dataMs, horizonMs: m.horizonMs });
      else if (m.kind === 'morning') p.resolve(m.checked);
      else if (m.kind === 'overlay') p.resolve({ overlay: m.overlay, cellM: m.cellM, area: m.area, dataMs: m.dataMs, computeMs: m.computeMs });
      else p.resolve(m.area);
    };
    return worker;
  }

  private send<R>(req: DistributiveOmit<WorkerRequest, 'id'>, onProgress?: (m: string, fraction?: number) => void): Promise<R> {
    this.pending[req.kind]?.reject(new Error('superseded'));
    const id = this.nextId++;
    return new Promise<R>((resolve, reject) => {
      this.pending[req.kind] = { id, resolve, reject, onProgress };
      (this.worker ?? this.start()).postMessage({ ...req, id });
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

  /** The "direct sun by" filter; downloads the area's terrain unless it is already at hand. */
  morning(
    area: { lat: number; lon: number; halfKm: number }, spots: { lat: number; lon: number }[],
    rule: MorningRule, onProgress?: (m: string) => void,
  ): Promise<Checked[]> {
    return this.send({ kind: 'morning', ...area, spots, ...rule }, onProgress);
  }

  /** Nobody wants the morning check any more: stop it and its terrain download. */
  stopMorning(): void {
    this.pending.morning?.reject(new Error('superseded'));
    delete this.pending.morning;
    this.worker?.postMessage({ kind: 'stop-morning' });
  }

  /** Fetch and store roads and land for campsite search, for an area already on the device. */
  addCampsiteData(areaId: string, onProgress?: (m: string) => void): Promise<AreaMeta> {
    return this.send({ kind: 'campsite', areaId }, onProgress);
  }

  /** Download and store an offline area of ±halfKm around a point. One download at a time. */
  download(
    lat: number, lon: number, halfKm: number, name: string,
    onProgress?: (m: string, fraction?: number) => void,
  ): Promise<Downloaded> {
    const areaId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    return this.send({ kind: 'download', lat, lon, halfKm, name, areaId }, onProgress);
  }
}
