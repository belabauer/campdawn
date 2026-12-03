/** Main-thread wrapper around the horizon worker. Only the latest request is answered. */
import { Horizon } from './horizon.ts';
import type { HorizonRequest, HorizonResponse } from './worker.ts';
import type { TierInfo } from './dem-loader.ts';

export interface HorizonResult {
  horizon: Horizon;
  tiers: TierInfo[];
  dataMs: number;
  horizonMs: number;
}

export class HorizonClient {
  private worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private nextId = 1;
  private pending: { id: number; resolve: (r: HorizonResult) => void; reject: (e: Error) => void; onProgress?: (m: string) => void } | null = null;

  constructor() {
    this.worker.onmessage = (e: MessageEvent<HorizonResponse>) => {
      const m = e.data;
      const p = this.pending;
      if (!p || m.id !== p.id) return; // stale answer
      if (m.type === 'progress') p.onProgress?.(`Loading ${m.tier} elevation: ${m.tilesDone}/${m.tilesTotal} tiles`);
      else if (m.type === 'error') { this.pending = null; p.reject(new Error(m.message)); }
      else {
        this.pending = null;
        p.resolve({ horizon: new Horizon(m.horizon), tiers: m.tiers, dataMs: m.dataMs, horizonMs: m.horizonMs });
      }
    };
  }

  query(lat: number, lon: number, eyeHeight: number, onProgress?: (m: string) => void): Promise<HorizonResult> {
    if (this.pending) this.pending.reject(new Error('superseded'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending = { id, resolve, reject, onProgress };
      const req: HorizonRequest = { id, lat, lon, eyeHeight };
      this.worker.postMessage(req);
    });
  }
}
