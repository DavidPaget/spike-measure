// Backup, restore and CSV export.
//
// A backup is a plain ZIP that opens on any computer:
//   photos/<name>.jpg   the original photos, without markings
//   measurements.csv    one row per measurement (one per photo if it has none), opens in Excel
//   data.json           everything needed to restore: photo details, shapes, calibrations, laser alignment
// Restoring adds what is missing and never overwrites or deletes what is already on the phone.

import { measure3D, photoGeom, surfaceAngles, planeOf } from './measure.js';
import { targetPosition } from './geo.js';
import * as store from './store.js';

// ---------- ZIP (stored entries; reads stored or deflated) ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const toBytes = async (data) => (typeof data === 'string' ? new TextEncoder().encode(data)
  : data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer()));

/**
 * @param {{name:string, data:Blob|Uint8Array|string, date?:Date}[]} files
 * @returns {Promise<Blob>} a ZIP with every entry stored (photos are JPEG already; deflate gains nothing)
 */
export async function makeZip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const bytes = await toBytes(f.data);
    const name = new TextEncoder().encode(f.name);
    const crc = crc32(bytes);
    const { time, date } = dosTime(f.date || new Date());
    const size = bytes.length;
    if (offset + size > 0xfffffff0) throw new Error('Backup is over 4 GB: delete some old photos and try again');

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); local.setUint16(10, time, true); local.setUint16(12, date, true);
    local.setUint32(14, crc, true); local.setUint32(18, size, true); local.setUint32(22, size, true);
    local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    // Keep the original Blob as the part, so the bytes read for the CRC can be freed.
    parts.push(local.buffer, name, f.data instanceof Blob ? f.data : bytes);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true); cd.setUint16(12, time, true); cd.setUint16(14, date, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, size, true); cd.setUint32(24, size, true);
    cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
    central.push(cd.buffer, name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/** @returns {Promise<Map<string, () => Promise<Uint8Array>>>} entry name → reader */
export async function readZip(blob) {
  const tailLen = Math.min(blob.size, 22 + 65535);
  const tail = new DataView(await blob.slice(blob.size - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a ZIP file');
  const count = tail.getUint16(eocd + 10, true);
  const cdSize = tail.getUint32(eocd + 12, true), cdOff = tail.getUint32(eocd + 16, true);
  if (cdOff === 0xffffffff || count === 0xffff) throw new Error('ZIP64 files are not supported');
  const cd = new DataView(await blob.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const out = new Map();
  for (let p = 0, i = 0; i < count; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) throw new Error('Damaged ZIP file');
    const method = cd.getUint16(p + 10, true), csize = cd.getUint32(p + 20, true);
    const nlen = cd.getUint16(p + 28, true), xlen = cd.getUint16(p + 30, true), clen = cd.getUint16(p + 32, true);
    const loc = cd.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    out.set(name, async () => {
      const h = new DataView(await blob.slice(loc, loc + 30).arrayBuffer());
      const start = loc + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      const raw = blob.slice(start, start + csize);
      if (method === 0) return new Uint8Array(await raw.arrayBuffer());
      if (method === 8) return new Uint8Array(await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      throw new Error(`${name}: unsupported ZIP compression`);
    });
  }
  return out;
}

// ---------- names ----------

const pad = (n) => String(n).padStart(2, '0');
function localStamp(t, sep = ' ') {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}${sep}${pad(d.getHours())}${sep === ' ' ? ':' : '-'}${pad(d.getMinutes())}${sep === ' ' ? ':' : '-'}${pad(d.getSeconds())}`;
}
/** File name stem for a photo, in local time, unique by photo id: spike-2026-12-13_08-47-51-1a2b */
export const photoStem = (p) => `spike-${localStamp(p.time, '_')}-${p.id.slice(0, 4)}`;

// ---------- CSV ----------

const CSV_COLUMNS = [
  'photo_file', 'taken_local', 'taken_utc', 'laser_m', 'laser_sd_m',
  'latitude', 'longitude', 'gps_accuracy_m', 'altitude_m', 'gps_fix_age_s',
  'camera_heading_deg', 'heading_north', 'compass_accuracy_deg', 'camera_pitch_deg', 'target_latitude', 'target_longitude', 'target_rise_m',
  'calibrated', 'surface', 'shape_no', 'shape', 'length_m', 'width_m', 'height_m', 'area_m2', 'perimeter_m',
  // Added for the desktop page; new columns go on the end so existing spreadsheets keep their layout.
  'angle_deg', 'shape_name', 'note',
];

function cell(v) {
  if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const fix = (v, dp) => (v == null || !Number.isFinite(v) ? null : v.toFixed(dp));

/**
 * One row per finished shape, or one row for a photo with none, using the calibrations on this phone now.
 * Starts with a byte-order mark so Excel reads it as UTF-8.
 */
export function measurementsCsv(photos, { calibrations = store.getCalibrations(), declination = 0 } = {}) {
  const rows = [CSV_COLUMNS.join(',')];
  for (const p of [...photos].sort((a, b) => a.time - b.time)) {
    const shapes = (p.shapes || []).filter((s) => !s.open);
    const g = photoGeom(p, shapes, calibrations[p.camKey]?.tanHalf);
    const geo = p.geo || {};
    const hdg = geo.heading == null ? null : (geo.heading + declination + 360) % 360;
    const tgt = targetPosition(p.geo, p.d, declination);
    let surf = planeOf(shapes) ? 'plane set, not calibrated' : 'assumed square on';
    if (g?.n) { const a = surfaceAngles(g.n); surf = `turned ${Math.abs(a.turn).toFixed(0)}° tilted ${Math.abs(a.tilt).toFixed(0)}°`; }
    const base = [
      `${photoStem(p)}.jpg`, localStamp(p.time), new Date(p.time).toISOString(), fix(p.d, 3), fix(p.sd, 3),
      fix(geo.lat, 7), fix(geo.lon, 7), fix(geo.acc, 1), fix(geo.alt, 1), geo.fixAge,
      fix(hdg, 1), geo.heading == null ? null : declination ? 'true (declination applied)' : 'magnetic', fix(geo.headingAcc, 0), fix(geo.pitch, 1),
      fix(tgt?.lat, 7), fix(tgt?.lon, 7), fix(tgt?.rise, 2),
      g ? 'yes' : 'no', surf,
    ];
    if (!shapes.length) { rows.push([...base, null, null, null, null, null, null, null, null, null, null].map(cell).join(',')); continue; }
    shapes.forEach((s, i) => {
      const r = g ? measure3D(s, g.K, g.S) : null;
      const area = s.type === 'area' || s.type === 'plane' ? r?.area : null;
      rows.push([...base, i + 1, s.type, fix(r?.length, 3), fix(r?.w, 3), fix(r?.h, 3), fix(area, 3), fix(r?.perimeter, 3),
        fix(r?.angle, 1), s.name || null, s.note || null].map(cell).join(','));
    });
  }
  return `﻿${rows.join('\r\n')}\r\n`;
}

// ---------- backup and restore ----------

export const BACKUP_FORMAT = 1;

export async function buildBackup({ declination = 0 } = {}) {
  const photos = await store.listPhotos();
  return makeBackup({ photos, calibrations: store.getCalibrations(), laser: store.getLaserAll(), declination });
}

/** The backup ZIP for any set of photos (with their blobs), calibrations and laser alignments. Used by the desktop page too. */
export async function makeBackup({ photos, calibrations, laser, declination = 0, from = 'phone' }) {
  const files = [];
  const meta = [];
  for (const p of photos) {
    const file = `photos/${photoStem(p)}.jpg`;
    const { blob, ...rest } = p;
    meta.push({ ...rest, file });
    files.push({ name: file, data: blob, date: new Date(p.time) });
  }
  const data = {
    app: 'spike-measure', format: BACKUP_FORMAT, exported: new Date().toISOString(),
    photos: meta, calibrations, laser, settings: { declination }, from,
  };
  files.unshift(
    { name: 'measurements.csv', data: measurementsCsv(photos, { calibrations, declination }) },
    { name: 'data.json', data: JSON.stringify(data, null, 1) },
  );
  return { blob: await makeZip(files), count: photos.length };
}

/** Reads and checks a backup ZIP: its entries and its data.json. */
export async function openBackup(file) {
  const zip = await readZip(file);
  const dataEntry = zip.get('data.json');
  if (!dataEntry) throw new Error('This ZIP is not a Spike Measure backup (no data.json)');
  const data = JSON.parse(new TextDecoder().decode(await dataEntry()));
  if (data.app !== 'spike-measure') throw new Error('This ZIP is not a Spike Measure backup');
  if (data.format > BACKUP_FORMAT) throw new Error('This backup is from a newer version of the app: update it first');
  return { zip, data };
}

/** Adds photos, calibrations and laser alignments the phone does not have. Never overwrites. */
export async function restoreBackup(file) {
  const { zip, data } = await openBackup(file);
  const have = new Set((await store.listPhotos()).map((p) => p.id));
  const res = { added: 0, skipped: 0, missing: 0, calibrations: 0, laser: 0, settings: data.settings || {} };
  for (const meta of data.photos || []) {
    if (have.has(meta.id)) { res.skipped++; continue; }
    const read = zip.get(meta.file);
    if (!read) { res.missing++; continue; }
    const { file: _f, ...rest } = meta;
    await store.savePhoto({ ...rest, blob: new Blob([await read()], { type: 'image/jpeg' }) });
    res.added++;
  }
  const cals = store.getCalibrations();
  for (const [k, v] of Object.entries(data.calibrations || {})) if (!cals[k]) { store.setCalibration(k, v); res.calibrations++; }
  const lasers = store.getLaserAll();
  for (const [k, v] of Object.entries(data.laser || {})) if (!lasers[k]) { store.setLaser(k, v); res.laser++; }
  return res;
}
