// Finished ERC/DRC reports, kept in IndexedDB (database `kivi-checks`) by what
// they were run on: KiCad's version, the check and a hash of the project's files.
// Only reports are stored, never failures (a failed run is simply run again).

const DB = "kivi-checks";
const STORE = "reports";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const tx = (db, mode, fn) =>
  new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
  });

/** SHA-256 (hex) of a project's files (paths and texts), so equal projects share a report. */
export async function filesHash(files) {
  const enc = new TextEncoder();
  const parts = [...files].sort((a, b) => (a.path < b.path ? -1 : 1)).flatMap((f) => [enc.encode(f.path), new Uint8Array([0]), enc.encode(f.text), new Uint8Array([0])]);
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (all.set(p, o), (o += p.length));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", all))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A stored report's text, or null (also when IndexedDB isn't available). */
export async function getReport(key) {
  try {
    return (await tx(await open(), "readonly", (s) => s.get(key))) ?? null;
  } catch {
    return null;
  }
}

/** Keep a report (best effort). */
export async function putReport(key, text) {
  try {
    await tx(await open(), "readwrite", (s) => s.put(text, key));
  } catch (e) {
    console.warn("kivi-checks:", e);
  }
}
