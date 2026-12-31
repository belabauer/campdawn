/** Remembers downloaded data so the same area is not fetched twice. */
export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

export const noCache: Cache = { get: async () => undefined, set: async () => {} };

/** A search's downloads run to 8 MB and more, so only the latest few areas stay, for up to a month. */
export const KEEP_AREAS = 4;
export const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const INDEX = 'index';

/** Keys end in ":<area>". */
const areaOf = (key: string) => key.slice(key.lastIndexOf(':') + 1);

/** Which areas stay, given when each was last stored. */
export function keptAreas(index: Record<string, number>, now: number): Record<string, number> {
  return Object.fromEntries(Object.entries(index)
    .filter(([, at]) => now - at < MAX_AGE_MS)
    .sort((a, b) => b[1] - a[1])
    .slice(0, KEEP_AREAS));
}

/** IndexedDB; a failure (private window, full disk) only means nothing is cached. */
export function browserCache(name = 'campdawn-camps'): Cache {
  let connection: Promise<IDBDatabase> | null = null;
  const open = () => connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('data');
    req.onsuccess = () => {
      req.result.onclose = () => { connection = null; };
      resolve(req.result);
    };
    req.onerror = () => { connection = null; reject(req.error); };
  });
  const attempt = async <T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> => {
    const tx = (await open()).transaction('data', mode);
    const req = op(tx.objectStore('data'));
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(req.result as T);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  };
  // iOS drops the connections of apps left in the background: open a new one and try once more.
  const run = <T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> =>
    attempt<T>(mode, op).catch(() => { connection = null; return attempt<T>(mode, op); });

  /** Drop all but the latest areas, making room before the new download is written. */
  const prune = (current: string) => run('readwrite', (store) => {
    const read = store.get(INDEX);
    read.onsuccess = () => {
      const now = Date.now();
      const index = keptAreas({ ...read.result, [current]: now }, now);
      store.put(index, INDEX);
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result) if (key !== INDEX && !(areaOf(String(key)) in index)) store.delete(key);
      };
    };
    return read;
  });

  return {
    get: <T>(key: string) => run<T | undefined>('readonly', (s) => s.get(key)).catch(() => undefined),
    set: async (key, value) => {
      try {
        await prune(areaOf(key));
        await run('readwrite', (s) => s.put(value, key));
      } catch (e) {
        console.warn('Could not cache', key, e);
      }
    },
  };
}
