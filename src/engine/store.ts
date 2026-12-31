/**
 * On-device storage for offline areas (IndexedDB; works in the page and in workers).
 *
 * - areas: one record per downloaded area (metadata).
 * - grids: the packed elevation rings of an area, key "<areaId>/<tier>".
 * - tiles: topo map tiles, key "z/x/y", shared between areas (each lists the areas using it).
 * - layers: the campsite search data of an area (gzipped JSON), key "<areaId>/<name>". Added in version 2.
 */

import { boxSizeM } from './geo.ts';

export interface AreaBounds { west: number; east: number; south: number; north: number }

export interface AreaMeta {
  id: string;
  name: string;
  lat: number;
  lon: number;
  halfKm: number;
  /** Area covered by the 10 m ring: points inside get full offline answers. */
  bounds: AreaBounds;
  created: number;
  status: 'downloading' | 'ready';
  bytes: number;
  tiles: number;
  missingTiles: number;
  /** Set once roads and land for campsite search are stored; its bytes are part of `bytes`. */
  campsite?: { bytes: number; fetched: number };
}

export interface StoredGrid {
  west: number; north: number; dLon: number; dLat: number; width: number; height: number;
  /** Packed elevation (see area.ts). */
  packed: ArrayBuffer;
}

interface StoredTile { data: ArrayBuffer; type: string; areas: string[] }

const DB_NAME = 'campdawn';
let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (!dbPromise) {
    const p: Promise<IDBDatabase> = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = (e) => {
        const d = req.result;
        if (e.oldVersion < 1) {
          d.createObjectStore('areas', { keyPath: 'id' });
          d.createObjectStore('grids');
          d.createObjectStore('tiles');
        }
        d.createObjectStore('layers');
      };
      req.onsuccess = () => {
        const d = req.result;
        // iOS drops connections of apps left in the background; open a fresh one next time.
        const forget = () => { if (dbPromise === p) dbPromise = null; };
        d.onclose = forget;
        d.onversionchange = () => { d.close(); forget(); };
        resolve(d);
      };
      req.onerror = () => { if (dbPromise === p) dbPromise = null; reject(req.error); };
    });
    dbPromise = p;
  }
  return dbPromise;
}

/** Errors that mean the connection is gone, not that the request was bad. */
function lostConnection(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name;
  const msg = String((e as { message?: string } | null)?.message ?? '');
  return name === 'InvalidStateError' || name === 'UnknownError' || /connection.*lost|database.*closed/i.test(msg);
}

/** Run a storage operation; if the connection was lost, reopen once and retry. */
async function run<T>(op: (d: IDBDatabase) => Promise<T>): Promise<T> {
  try {
    return await op(await open());
  } catch (e) {
    if (!lostConnection(e)) throw e;
    console.warn('Storage connection lost; reopening', e);
    dbPromise = null;
    return op(await open());
  }
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted'));
  });
}

function request<T>(r: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result as T);
    r.onerror = () => reject(r.error);
  });
}

function get<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  return run((d) => request<T | undefined>(d.transaction(store).objectStore(store).get(key)));
}

export async function listAreas(): Promise<AreaMeta[]> {
  const all = await run((d) => request<AreaMeta[]>(d.transaction('areas').objectStore('areas').getAll()));
  return all.sort((a, b) => b.created - a.created);
}

export function putArea(a: AreaMeta): Promise<void> {
  return run((d) => {
    const tx = d.transaction('areas', 'readwrite');
    tx.objectStore('areas').put(a);
    return done(tx);
  });
}

export function putGrid(areaId: string, tier: string, g: StoredGrid): Promise<void> {
  return run((d) => {
    const tx = d.transaction('grids', 'readwrite');
    tx.objectStore('grids').put(g, `${areaId}/${tier}`);
    return done(tx);
  });
}

export function getGrid(areaId: string, tier: string): Promise<StoredGrid | undefined> {
  return get<StoredGrid>('grids', `${areaId}/${tier}`);
}

/**
 * The area with campsite data that covers most of the view, and the part of the view
 * inside it. A part under 1 km across does not count, unless it is the whole view.
 */
export function areaForSearch(areas: AreaMeta[], view: AreaBounds): { area: AreaMeta; box: AreaBounds } | null {
  let best: { area: AreaMeta; box: AreaBounds } | null = null;
  let most = 0;
  for (const area of areas) {
    if (area.status !== 'ready' || !area.campsite) continue;
    const b = area.bounds;
    const box = {
      west: Math.max(view.west, b.west), south: Math.max(view.south, b.south),
      east: Math.min(view.east, b.east), north: Math.min(view.north, b.north),
    };
    if (box.east <= box.west || box.north <= box.south) continue;
    const { width, height } = boxSizeM(box);
    const whole = box.west === view.west && box.east === view.east && box.south === view.south && box.north === view.north;
    if ((whole || (width >= 1000 && height >= 1000)) && width * height > most) {
      most = width * height;
      best = { area, box };
    }
  }
  return best;
}

/**
 * Store an area's campsite search data and note it on the area, in one step.
 * Null if the area has been deleted meanwhile: nothing is written then.
 */
export function putLayers(areaId: string, layers: Record<string, ArrayBuffer>, fetched: number): Promise<AreaMeta | null> {
  return run(async (d) => {
    const tx = d.transaction(['areas', 'layers'], 'readwrite');
    let saved: AreaMeta | null = null;
    const req = tx.objectStore('areas').get(areaId);
    req.onsuccess = () => {
      const meta = req.result as AreaMeta | undefined;
      if (!meta) return;
      const bytes = Object.values(layers).reduce((sum, b) => sum + b.byteLength, 0);
      for (const [name, data] of Object.entries(layers)) tx.objectStore('layers').put(data, `${areaId}/${name}`);
      saved = { ...meta, bytes: meta.bytes - (meta.campsite?.bytes ?? 0) + bytes, campsite: { bytes, fetched } };
      tx.objectStore('areas').put(saved);
    };
    await done(tx);
    return saved;
  });
}

export function getLayer(areaId: string, name: string): Promise<ArrayBuffer | undefined> {
  return get<ArrayBuffer>('layers', `${areaId}/${name}`);
}

export async function getTile(z: number, x: number, y: number): Promise<{ data: ArrayBuffer; type: string } | undefined> {
  const t = await get<StoredTile>('tiles', `${z}/${x}/${y}`);
  return t ? { data: t.data, type: t.type } : undefined;
}

export async function hasTile(z: number, x: number, y: number): Promise<boolean> {
  const key = await run((d) => request<IDBValidKey | undefined>(d.transaction('tiles').objectStore('tiles').getKey(`${z}/${x}/${y}`)));
  return key !== undefined;
}

/** Store a tile for an area (or add the area to a tile another area already stored). */
export function putTile(areaId: string, z: number, x: number, y: number, data: ArrayBuffer | null, type = 'image/png'): Promise<void> {
  return run((d) => {
    const tx = d.transaction('tiles', 'readwrite');
    const st = tx.objectStore('tiles');
    const key = `${z}/${x}/${y}`;
    const req = st.get(key);
    req.onsuccess = () => {
      const old = req.result as StoredTile | undefined;
      if (old) {
        if (!old.areas.includes(areaId)) { old.areas.push(areaId); st.put(old, key); }
      } else if (data) {
        st.put({ data, type, areas: [areaId] } satisfies StoredTile, key);
      }
    };
    return done(tx);
  });
}

/** Delete an area, its elevation and campsite data, and the tiles no other area uses. */
export function deleteArea(id: string): Promise<void> {
  return run((d) => deleteIn(d, id));
}

function deleteIn(d: IDBDatabase, id: string): Promise<void> {
  const tx = d.transaction(['areas', 'grids', 'tiles', 'layers'], 'readwrite');
  tx.objectStore('areas').delete(id);
  const own = IDBKeyRange.bound(`${id}/`, `${id}/￿`);
  tx.objectStore('grids').delete(own);
  tx.objectStore('layers').delete(own);
  const tiles = tx.objectStore('tiles');
  const cur = tiles.openCursor();
  cur.onsuccess = () => {
    const c = cur.result;
    if (!c) return;
    const t = c.value as StoredTile;
    if (t.areas.includes(id)) {
      t.areas = t.areas.filter((a) => a !== id);
      if (t.areas.length) c.update(t); else c.delete();
    }
    c.continue();
  };
  return done(tx);
}

/** The ready area whose 10 m ring covers the point, if any (most recent first). */
export async function areaAt(lat: number, lon: number): Promise<AreaMeta | undefined> {
  const areas = await listAreas();
  return areas.find((a) => a.status === 'ready' && lon >= a.bounds.west && lon <= a.bounds.east && lat >= a.bounds.south && lat <= a.bounds.north);
}
