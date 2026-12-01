// The sourcing cache: IndexedDB `kivi-sourcing`, one record per `provider:mpn`
// ({at, part}, see lookup.js). Without IndexedDB (a private window, a test) it
// quietly does nothing, and a refused write never fails a lookup.

const DB = "kivi-sourcing";
const STORE = "answers";

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export function idbCache() {
  let db = null;
  const handle = () => (db ??= open().catch(() => null));
  const run = async (mode, fn) => {
    const d = await handle();
    if (!d) return undefined;
    return new Promise((resolve) => {
      try {
        const req = fn(d.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  };
  return {
    get: (key) => run("readonly", (s) => s.get(key)),
    put: (key, entry) => run("readwrite", (s) => s.put(entry, key)),
    /** Forget everything ("Refresh prices" asks again for what it needs; this is for Settings → Remove key). */
    clear: () => run("readwrite", (s) => s.clear()),
  };
}
