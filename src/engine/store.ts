/**
 * On-device storage for offline areas (IndexedDB; works in the page and in workers).
 *
 * - areas: one record per downloaded area (metadata).
 * - grids: the packed elevation rings of an area, key "<areaId>/<tier>".
 * - tiles: topo map tiles, key "z/x/y", shared between areas (each lists the areas using it).
 */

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
}

export interface StoredGrid {
  west: number; north: number; dLon: number; dLat: number; width: number; height: number;
  /** Packed elevation (see area.ts). */
  packed: ArrayBuffer;
}

interface StoredTile { data: ArrayBuffer; type: string; areas: string[] }

const DB_NAME = 'campdawn';
let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('areas', { keyPath: 'id' });
        d.createObjectStore('grids');
        d.createObjectStore('tiles');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
  }
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted'));
  });
}

function get<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  return db().then((d) => new Promise((resolve, reject) => {
    const req = d.transaction(store).objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  }));
}

export async function listAreas(): Promise<AreaMeta[]> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction('areas').objectStore('areas').getAll();
    req.onsuccess = () => resolve((req.result as AreaMeta[]).sort((a, b) => b.created - a.created));
    req.onerror = () => reject(req.error);
  });
}

export async function putArea(a: AreaMeta): Promise<void> {
  const tx = (await db()).transaction('areas', 'readwrite');
  tx.objectStore('areas').put(a);
  return done(tx);
}

export async function putGrid(areaId: string, tier: string, g: StoredGrid): Promise<void> {
  const tx = (await db()).transaction('grids', 'readwrite');
  tx.objectStore('grids').put(g, `${areaId}/${tier}`);
  return done(tx);
}

export function getGrid(areaId: string, tier: string): Promise<StoredGrid | undefined> {
  return get<StoredGrid>('grids', `${areaId}/${tier}`);
}

export async function getTile(z: number, x: number, y: number): Promise<{ data: ArrayBuffer; type: string } | undefined> {
  const t = await get<StoredTile>('tiles', `${z}/${x}/${y}`);
  return t ? { data: t.data, type: t.type } : undefined;
}

export async function hasTile(z: number, x: number, y: number): Promise<boolean> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction('tiles').objectStore('tiles').getKey(`${z}/${x}/${y}`);
    req.onsuccess = () => resolve(req.result !== undefined);
    req.onerror = () => reject(req.error);
  });
}

/** Store a tile for an area (or add the area to a tile another area already stored). */
export async function putTile(areaId: string, z: number, x: number, y: number, data: ArrayBuffer | null, type = 'image/png'): Promise<void> {
  const tx = (await db()).transaction('tiles', 'readwrite');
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
}

/** Delete an area, its elevation, and the tiles no other area uses. */
export async function deleteArea(id: string): Promise<void> {
  const tx = (await db()).transaction(['areas', 'grids', 'tiles'], 'readwrite');
  tx.objectStore('areas').delete(id);
  tx.objectStore('grids').delete(IDBKeyRange.bound(`${id}/`, `${id}/￿`));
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
