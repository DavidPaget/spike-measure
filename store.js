// Photos and settings in IndexedDB / localStorage, on this phone only.

const DB = 'spike-measure';
const STORE = 'photos';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  });
}

export const savePhoto = (p) => tx('readwrite', (s) => s.put(p));
export const getPhoto = (id) => tx('readonly', (s) => s.get(id));
export const deletePhoto = (id) => tx('readwrite', (s) => s.delete(id));
export async function listPhotos() {
  const all = await tx('readonly', (s) => s.getAll());
  return all.sort((a, b) => b.time - a.time);
}

// Calibration is per camera and per resolution: a different stream crop changes the field of view.
const CAL_KEY = 'spike.calibration';
export const camKey = (label, w, h) => `${label || 'camera'}|${w}x${h}`;
export function getCalibrations() {
  try { return JSON.parse(localStorage.getItem(CAL_KEY)) || {}; } catch { return {}; }
}
export function getCalibration(key) { return getCalibrations()[key] || null; }
export function setCalibration(key, cal) {
  const all = getCalibrations();
  all[key] = cal;
  localStorage.setItem(CAL_KEY, JSON.stringify(all));
}

// Laser alignment, per camera like calibration: { x, y } offset from the image centre (see measure.js).
const LASER_KEY = 'spike.laser';
export function getLaserAll() {
  try { return JSON.parse(localStorage.getItem(LASER_KEY)) || {}; } catch { return {}; }
}
export function getLaser(key) { return getLaserAll()[key] || null; }
export function setLaser(key, v) {
  const all = getLaserAll();
  if (v) all[key] = v; else delete all[key];
  localStorage.setItem(LASER_KEY, JSON.stringify(all));
}

export const getSetting = (k, dflt) => localStorage.getItem(`spike.${k}`) ?? dflt;
export const setSetting = (k, v) => localStorage.setItem(`spike.${k}`, v);
