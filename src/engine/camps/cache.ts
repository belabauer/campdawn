/** Remembers downloaded data so the same area is not fetched twice. */
export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

export const noCache: Cache = { get: async () => undefined, set: async () => {} };

/** IndexedDB; a failure (private window, full disk) only means nothing is cached. */
export function browserCache(name = 'campdawn-camps'): Cache {
  const db = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('data');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  db.catch(() => {});
  const run = async <T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> => {
    const tx = (await db).transaction('data', mode);
    const req = op(tx.objectStore('data'));
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(req.result as T);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  };
  return {
    get: <T>(key: string) => run<T | undefined>('readonly', (s) => s.get(key)).catch(() => undefined),
    set: async (key, value) => {
      await run('readwrite', (s) => s.put(value, key)).catch((e) => console.warn('Could not cache', key, e));
    },
  };
}
