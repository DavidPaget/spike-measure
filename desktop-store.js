// The desktop page's own workspace in IndexedDB: kept apart from the phone app's store (same site, different
// database), so opening a backup on a computer never mixes with photos taken in that browser.

const DB = 'spike-measure-desktop';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('photos', { keyPath: 'id' });
      req.result.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbp = null;
async function tx(store, mode, fn) {
  const db = await (dbp ||= open());
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage transaction aborted'));
  });
}

export const savePhoto = (p) => tx('photos', 'readwrite', (s) => s.put(p));
export const deletePhoto = (id) => tx('photos', 'readwrite', (s) => s.delete(id));
export async function listPhotos() {
  const all = await tx('photos', 'readonly', (s) => s.getAll());
  return all.sort((a, b) => a.time - b.time);
}

/** Calibrations, laser alignments and settings: { cal, laser, declination }. */
export const getMeta = async () => (await tx('meta', 'readonly', (s) => s.get('workspace'))) || {};
export const setMeta = (v) => tx('meta', 'readwrite', (s) => s.put(v, 'workspace'));

export async function clearAll() {
  await tx('photos', 'readwrite', (s) => s.clear());
  await tx('meta', 'readwrite', (s) => s.clear());
}
