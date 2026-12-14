// Spike Measure on a computer: open a backup ZIP from the phone and measure its photos with mouse and keyboard.
// The maths (measure.js) and the backup format (backup.js) are the phone app's own, so results match.

import { dist, centroid, angleAt, measure3D, photoGeom, planeOf, surfaceAngles, solveTanHalf, fovDegrees, fmtLen } from './measure.js';
import { makeZip, makeBackup, openBackup, measurementsCsv, photoStem } from './backup.js';
import * as db from './desktop-store.js';

const $ = (id) => document.getElementById(id);
const canvas = $('canvas'), loupe = $('loupe'), wrap = $('wrap');

// Colours avoid relying on red against green; every shape also has a letter badge and its own label.
const TYPES = {
  line: { label: 'Line', badge: 'L', colour: '#ffd400', n: 2, hint: 'Click the two ends. Shift keeps to 45° steps.' },
  path: { label: 'Path', badge: 'P', colour: '#ff8c1a', min: 2, hint: 'Click each point along it. Enter, or click the last point again, to finish.' },
  area: { label: 'Area', badge: 'A', colour: '#29d4ff', min: 3, hint: 'Click each corner. Click the first point, or press Enter, to close it.' },
  angle: { label: 'Angle', badge: '∠', colour: '#ff5ce1', n: 3, hint: 'Click the end of one arm, then the corner, then the end of the other arm.' },
  plane: { label: 'Plane', badge: '▭', colour: '#8c9dff', n: 4, hint: 'Click the four corners of a rectangle on the surface, in order around it. One Plane per photo sets the surface angle for every measurement.' },
};
const SELECT_HINT = 'Click a measurement to select it. Drag points to move them; arrow keys nudge the selected point.';
/** m² down to 0.01 m² (the phone switches to cm² below 1 m², which reads oddly for windows and panels). */
const fmtArea = (m2) => (!Number.isFinite(m2) ? '–' : m2 < 0.01 ? `${(m2 * 1e4).toFixed(0)} cm²` : `${m2.toFixed(m2 < 10 ? 3 : 2)} m²`);
const isValid = (s) => (TYPES[s.type].n ? s.pts.length === TYPES[s.type].n : s.pts.length >= TYPES[s.type].min);

// ---------- messages ----------
let toastTimer;
function toast(msg, ms = 4000) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
function fail(e) { console.error(e); toast(`Problem: ${e?.message || e}`, 8000); }

const fmtWhen = (t) => new Date(t).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// ---------- workspace ----------
const ws = { photos: [], cal: {}, laser: {}, declination: 0 };
const saveMeta = () => db.setMeta({ cal: ws.cal, laser: ws.laser, declination: ws.declination }).catch(fail);

const pending = new Map(); // photo id → timer
function savePhotoSoon(p) {
  clearTimeout(pending.get(p.id));
  pending.set(p.id, setTimeout(() => { pending.delete(p.id); db.savePhoto(p).catch(fail); }, 300));
}
async function flushSaves() {
  const ids = [...pending.keys()];
  for (const id of ids) clearTimeout(pending.get(id));
  pending.clear();
  await Promise.all(ids.map((id) => ws.photos.find((p) => p.id === id)).filter(Boolean).map((p) => db.savePhoto(p)));
}
window.addEventListener('pagehide', () => { flushSaves().catch(() => {}); });

async function importBackup(file) {
  const { zip, data } = await openBackup(file);
  const have = new Set(ws.photos.map((p) => p.id));
  let added = 0, kept = 0, missing = 0, first = null;
  for (const meta of data.photos || []) {
    if (have.has(meta.id)) { kept++; continue; }
    const read = zip.get(meta.file);
    if (!read) { missing++; continue; }
    const { file: _f, ...rest } = meta;
    const p = { ...rest, shapes: rest.shapes || [], blob: new Blob([await read()], { type: 'image/jpeg' }) };
    await db.savePhoto(p);
    ws.photos.push(p);
    first ||= p;
    added++;
  }
  let cals = 0;
  for (const [k, val] of Object.entries(data.calibrations || {})) if (!ws.cal[k]) { ws.cal[k] = val; cals++; }
  for (const [k, val] of Object.entries(data.laser || {})) if (!ws.laser[k]) ws.laser[k] = val;
  const dec = parseFloat(data.settings?.declination);
  if (!ws.declination && Number.isFinite(dec) && dec) { ws.declination = dec; $('decl').value = dec; }
  ws.photos.sort((a, b) => a.time - b.time);
  await saveMeta();
  const parts = [`${file.name}: added ${added} photo${added === 1 ? '' : 's'}`];
  if (kept) parts.push(`${kept} already here (kept as they are)`);
  if (missing) parts.push(`${missing} missing from the ZIP`);
  if (cals) parts.push(`${cals} calibration${cals === 1 ? '' : 's'}`);
  toast(parts.join(', '), 7000);
  renderPhotoList();
  updateEmpty();
  if (first && !v.photo) await openPhoto(first);
  if (document.body.dataset.view === 'table') renderTable();
}

async function importFiles(files) {
  for (const f of files) {
    try { await importBackup(f); } catch (e) { fail(new Error(`${f.name}: ${e.message}`)); }
  }
}

// ---------- view state ----------
const v = {
  photo: null, img: null, url: null, selected: null, selPt: -1, tool: 'line', undo: [], redo: [],
  scale: 1, ox: 0, oy: 0, dpr: 1, cssW: 0, cssH: 0, fitted: true,
  mouse: null, shift: false, space: false, gesture: null, lastNudge: 0,
};
const shapes = () => v.photo.shapes;
const openShape = () => v.photo?.shapes.find((s) => s.open) || null;
const tanHalfOf = (p) => ws.cal[p.camKey]?.tanHalf;
const geomOf = (p) => photoGeom(p, p.shapes, tanHalfOf(p));
const geom = () => geomOf(v.photo);

const toImg = (p) => ({ x: (p.x - v.ox) / v.scale, y: (p.y - v.oy) / v.scale });
const toScr = (p) => ({ x: p.x * v.scale + v.ox, y: p.y * v.scale + v.oy });
const inImage = (p) => p.x >= 0 && p.y >= 0 && p.x <= v.photo.w && p.y <= v.photo.h;
const clampImg = (p) => ({ x: Math.min(Math.max(p.x, 0), v.photo.w), y: Math.min(Math.max(p.y, 0), v.photo.h) });

let openToken = 0;
async function openPhoto(p, selectIndex = null) {
  const token = ++openToken;
  if (v.photo && v.photo !== p) { finishOpen(); savePhotoSoon(v.photo); }
  const url = URL.createObjectURL(p.blob);
  let img;
  try {
    img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('The photo could not be read')); i.src = url; });
  } catch (e) { URL.revokeObjectURL(url); fail(e); return; }
  if (token !== openToken) { URL.revokeObjectURL(url); return; }
  if (v.url) URL.revokeObjectURL(v.url);
  v.photo = p; v.img = img; v.url = url;
  p.shapes ||= [];
  finishOpen();
  v.selected = selectIndex != null ? p.shapes[selectIndex] || null : null;
  v.selPt = -1;
  v.undo = []; v.redo = [];
  localStorage.setItem('spike.desktop.last', p.id);
  setView('measure');
  fitCanvas(); fitView();
  renderPhotoList();
  renderSide();
  draw();
  if (v.selected) centreOn(v.selected);
}

function fitCanvas() {
  const r = wrap.getBoundingClientRect();
  v.dpr = window.devicePixelRatio || 1;
  v.cssW = r.width; v.cssH = r.height;
  canvas.width = Math.round(r.width * v.dpr);
  canvas.height = Math.round(r.height * v.dpr);
}
function fitView() {
  if (!v.photo) return;
  v.scale = Math.min(v.cssW / v.photo.w, v.cssH / v.photo.h) * 0.98;
  v.ox = (v.cssW - v.photo.w * v.scale) / 2;
  v.oy = (v.cssH - v.photo.h * v.scale) / 2;
  v.fitted = true;
}
function zoomAt(scr, scale) {
  const fit = Math.min(v.cssW / v.photo.w, v.cssH / v.photo.h);
  const anchor = toImg(scr);
  v.scale = Math.min(Math.max(scale, fit * 0.25), 40);
  v.ox = scr.x - anchor.x * v.scale;
  v.oy = scr.y - anchor.y * v.scale;
  v.fitted = false;
  draw();
}
function centreOn(shape) {
  const c = centroid(shape.pts);
  const s = toScr(c);
  if (s.x > 40 && s.y > 40 && s.x < v.cssW - 40 && s.y < v.cssH - 40) return;
  v.ox += v.cssW / 2 - s.x; v.oy += v.cssH / 2 - s.y;
  draw();
}
new ResizeObserver(() => { if (!v.photo || !wrap.clientWidth) return; fitCanvas(); if (v.fitted) fitView(); draw(); }).observe(wrap);

// ---------- results ----------
/** Measured values for a shape, or pixel values when the camera is not calibrated. */
function values(s, g) {
  const r = g ? measure3D(s, g.K, g.S) : null;
  return { r, cal: !!g };
}
const pxLen = (pts, closed) => { let s = 0; for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]); if (closed && pts.length > 2) s += dist(pts.at(-1), pts[0]); return s; };

/** Short result text for labels and lists. */
function resultText(s, g) {
  const { r } = values(s, g);
  switch (s.type) {
    case 'line': case 'path':
      if (s.pts.length < 2) return null;
      return r ? fmtLen(r.length) : g ? '–' : `${Math.round(pxLen(s.pts))} px`;
    case 'area':
      if (s.pts.length < 3) return null;
      return r ? `${fmtArea(r.area)} · P ${fmtLen(r.perimeter)}` : g ? '–' : `${s.pts.length} points`;
    case 'plane':
      if (s.open) return `Plane ${s.pts.length}/4`;
      return r ? `${fmtLen(r.w)} × ${fmtLen(r.h)}` : 'Plane';
    case 'angle':
      if (s.pts.length < 3) return null;
      if (r) return `${r.angle.toFixed(1)}°`;
      return g ? '–' : `${angleAt(...s.pts).toFixed(1)}° in image`;
    default: return null;
  }
}

// ---------- drawing ----------
function label(ctx, text, x, y, size) {
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width + size * 0.8;
  const h = size * 1.5;
  ctx.fillStyle = 'rgba(0,0,0,0.75)';
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 3); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

function drawLaserMark(ctx, p, r) {
  for (const [colour, width] of [['rgba(0,0,0,0.7)', r / 3], ['#ff2d55', r / 6]]) {
    ctx.strokeStyle = colour; ctx.lineWidth = width;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.moveTo(p.x - r * 1.8, p.y); ctx.lineTo(p.x - r * 0.4, p.y); ctx.moveTo(p.x + r * 0.4, p.y); ctx.lineTo(p.x + r * 1.8, p.y);
    ctx.moveTo(p.x, p.y - r * 1.8); ctx.lineTo(p.x, p.y - r * 0.4); ctx.moveTo(p.x, p.y + r * 0.4); ctx.lineTo(p.x, p.y + r * 1.8);
    ctx.stroke();
  }
}

/**
 * Draw a photo's shapes in a coordinate space given by map(). preview is the cursor (image px) for the shape
 * being drawn; selected is highlighted.
 */
function drawShapes(ctx, list, map, { lw, r, font }, g, { preview = null, selected = null, selPt = -1, labels = true } = {}) {
  for (const s of list) {
    const live = s.open && preview ? { ...s, pts: [...s.pts, preview] } : s;
    const pts = live.pts.map(map);
    if (!pts.length) continue;
    const sel = s === selected;
    const colour = TYPES[s.type].colour;
    const closed = (s.type === 'area' || s.type === 'plane') && pts.length > 2 && (!s.open || preview);
    if (s.type === 'area' && closed) {
      ctx.fillStyle = 'rgba(41,212,255,0.16)';
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.fill();
    }
    ctx.setLineDash(s.type === 'plane' || s.open ? [lw * 3, lw * 2] : []);
    for (const [stroke, width] of [['rgba(0,0,0,0.65)', lw * 1.8], [sel ? '#fff' : colour, lw]]) {
      ctx.strokeStyle = stroke; ctx.lineWidth = width;
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      if (closed) ctx.closePath();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    let arc = null;
    if (s.type === 'angle' && pts.length === 3) {
      const [a, b, c] = pts;
      const a1 = Math.atan2(a.y - b.y, a.x - b.x);
      let d = Math.atan2(c.y - b.y, c.x - b.x) - a1;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d <= -Math.PI) d += 2 * Math.PI;
      const R = Math.max(Math.min(font * 2.5, 0.4 * Math.min(dist(a, b), dist(c, b))), font * 0.8);
      for (const [stroke, width] of [['rgba(0,0,0,0.65)', lw * 1.8], [sel ? '#fff' : colour, lw]]) {
        ctx.strokeStyle = stroke; ctx.lineWidth = width;
        ctx.beginPath(); ctx.arc(b.x, b.y, R, a1, a1 + d, d < 0); ctx.stroke();
      }
      arc = { x: b.x + Math.cos(a1 + d / 2) * (R + font * 1.8), y: b.y + Math.sin(a1 + d / 2) * (R + font * 1.8) };
    }
    const own = s.open && preview ? pts.slice(0, -1) : pts; // the cursor is not a point yet
    own.forEach((p, i) => {
      const big = sel && i === selPt;
      ctx.fillStyle = sel ? '#fff' : colour; ctx.strokeStyle = '#000'; ctx.lineWidth = lw / 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, big ? r * 1.6 : r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (big) { ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(p.x, p.y, r * 0.5, 0, Math.PI * 2); ctx.fill(); }
    });
    if (!labels) continue;
    if (s.type === 'plane' && pts.length) label(ctx, '1', pts[0].x - font * 1.2, pts[0].y - font * 1.2, font * 0.85);
    const text = resultText(s.type === 'plane' ? s : live, g);
    if (!text) continue;
    const full = s.name && !s.open ? `${s.name}: ${text}` : text;
    let at;
    if (arc) at = arc;
    else if (s.type === 'line' || s.type === 'path') {
      const k = Math.max(1, Math.floor(pts.length / 2));
      at = { x: (pts[k - 1].x + pts[k].x) / 2, y: (pts[k - 1].y + pts[k].y) / 2 - font * 1.4 };
    } else at = centroid(pts);
    label(ctx, full, at.x, at.y, font);
  }
}

/** Cursor position the next point would take, in image px, or null when nothing is being drawn. */
function previewPoint() {
  const open = openShape();
  if (!open || !v.mouse || v.gesture?.moved) return null;
  return placePoint(v.mouse, v.shift, open);
}

let frame = 0;
const scheduleDraw = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); }); };

function draw() {
  if (!v.photo || !v.img) return;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
  ctx.fillStyle = '#111'; ctx.fillRect(0, 0, v.cssW, v.cssH);
  ctx.imageSmoothingEnabled = v.scale < 3; // show real pixels when zoomed right in
  ctx.drawImage(v.img, v.ox, v.oy, v.photo.w * v.scale, v.photo.h * v.scale);
  const g = geom();
  if (v.photo.laser) drawLaserMark(ctx, toScr(v.photo.laser), 9);
  const preview = previewPoint();
  drawShapes(ctx, shapes(), toScr, { lw: 2, r: 4.5, font: 13 }, g, { preview, selected: v.selected, selPt: v.selPt });
  $('zoom').textContent = `${Math.round(v.scale * 100)}%`;
  drawLoupe(g, preview);
}

function drawLoupe(g, preview) {
  const dragging = v.gesture?.kind === 'point' && v.gesture.moved;
  const show = v.mouse && (dragging || (v.tool !== 'select' && !v.gesture?.moved)) && inImage(toImg(v.mouse));
  loupe.classList.toggle('hidden', !show);
  if (!show) return;
  loupe.classList.toggle('left', v.mouse.x > v.cssW - 240 && v.mouse.y < 240);
  const size = loupe.width;
  const ls = Math.min(Math.max(v.scale * 4, 3), 48) * (size / loupe.clientWidth); // loupe canvas px per image px
  const c = (dragging && v.gesture.hit.shape.pts[v.gesture.hit.i]) || preview || toImg(v.mouse);
  const ctx = loupe.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = false;
  const span = size / ls;
  ctx.drawImage(v.img, c.x - span / 2, c.y - span / 2, span, span, 0, 0, size, size);
  const map = (p) => ({ x: (p.x - c.x) * ls + size / 2, y: (p.y - c.y) * ls + size / 2 });
  drawShapes(ctx, shapes(), map, { lw: 3, r: 6, font: 12 }, null, { preview, selected: v.selected, selPt: v.selPt, labels: false });
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(size / 2, 0); ctx.lineTo(size / 2, size / 2 - 10); ctx.moveTo(size / 2, size / 2 + 10); ctx.lineTo(size / 2, size);
  ctx.moveTo(0, size / 2); ctx.lineTo(size / 2 - 10, size / 2); ctx.moveTo(size / 2 + 10, size / 2); ctx.lineTo(size, size / 2); ctx.stroke();
}

function surfaceText(p, g) {
  if (!planeOf(p.shapes)) return 'surface assumed square on (use Plane on a rectangle if it is at an angle)';
  if (!g?.n) return 'Plane set: calibrate to use it';
  const a = surfaceAngles(g.n);
  return `surface turned ${Math.abs(a.turn).toFixed(0)}°, tilted ${Math.abs(a.tilt).toFixed(0)}°`;
}
function geoText(p) {
  const gp = p.geo;
  if (!gp) return '';
  const parts = [];
  if (gp.lat != null) parts.push(`${gp.lat.toFixed(6)}, ${gp.lon.toFixed(6)} ±${Math.round(gp.acc)} m`);
  if (gp.heading != null) parts.push(`facing ${Math.round((gp.heading + ws.declination + 360) % 360)}°${ws.declination ? '' : ' mag'}`);
  return parts.join(' ');
}
function renderInfo(g) {
  const p = v.photo;
  const loc = geoText(p);
  $('info').innerHTML = `Laser <b>${p.d.toFixed(2)} m</b> ±${(p.sd ?? 0).toFixed(2)} · ${esc(surfaceText(p, g))}`
    + (loc ? ` · camera at ${esc(loc)}` : '')
    + (g ? '' : ' · <span class="warn">Not calibrated: lengths are in pixels. Calibrate from a Plane or Line of known size (right).</span>');
}

// ---------- editing ----------
function snapshot() {
  v.undo.push(JSON.stringify(shapes()));
  if (v.undo.length > 200) v.undo.shift();
  v.redo.length = 0;
}
function restore(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(shapes()));
  v.photo.shapes = JSON.parse(from.pop());
  v.selected = null; v.selPt = -1;
  changed();
}
const undo = () => restore(v.undo, v.redo);
const redo = () => restore(v.redo, v.undo);

/** After any change to the open photo's shapes. */
function changed() {
  savePhotoSoon(v.photo);
  renderSide();
  updatePhotoItem(v.photo);
  draw();
}

function select(shape, pt = -1) {
  v.selected = shape; v.selPt = pt;
  renderSide();
  draw();
}

/** Close the shape being drawn if it is complete enough, otherwise drop it. */
function finishOpen() {
  const open = openShape();
  if (!open) return false;
  if (isValid(open)) { open.open = false; v.selected = open; v.selPt = open.pts.length - 1; } else {
    v.photo.shapes.splice(v.photo.shapes.indexOf(open), 1);
    if (v.selected === open) { v.selected = null; v.selPt = -1; }
  }
  return true;
}

function setTool(t) {
  if (v.photo && finishOpen()) changed();
  v.tool = t;
  for (const b of document.querySelectorAll('.tool')) b.classList.toggle('active', b.dataset.tool === t);
  canvas.style.cursor = t === 'select' ? 'default' : 'crosshair';
  $('hint').textContent = t === 'select' ? SELECT_HINT : TYPES[t].hint;
  draw();
}
for (const b of document.querySelectorAll('.tool')) b.addEventListener('click', () => setTool(b.dataset.tool));
// Mouse clicks on these leave keyboard focus where it was, so Enter and Space keep working on the photo.
for (const el of document.querySelectorAll('.toolbar, .photos, .shape-list')) el.addEventListener('mousedown', (e) => e.preventDefault());

/** Nearest point within r screen px, skipping `skip` ({shape, i}). The selected shape wins ties. */
function hitPoint(scr, r = 8, skip = null) {
  if (!v.photo) return null;
  let best = null, bd = r;
  const list = v.selected ? [v.selected, ...shapes().filter((s) => s !== v.selected)] : [...shapes()].reverse();
  for (const s of list) {
    s.pts.forEach((p, i) => {
      if (skip && skip.shape === s && skip.i === i) return;
      const d = dist(toScr(p), scr);
      if (d < bd) { bd = d; best = { shape: s, i }; }
    });
  }
  return best;
}
function hitSegment(scr, r = 6) {
  let best = null, bd = r;
  for (const s of [...shapes()].reverse()) {
    const pts = s.pts.map(toScr);
    const closed = (s.type === 'area' || s.type === 'plane') && !s.open;
    const n = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t = L2 ? Math.min(1, Math.max(0, ((scr.x - a.x) * (b.x - a.x) + (scr.y - a.y) * (b.y - a.y)) / L2)) : 0;
      const d = dist(scr, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      if (d < bd) { bd = d; best = s; }
    }
  }
  return best;
}

/** Where a click at scr puts a point: snapped to a nearby point, or kept to 45° steps with Shift. */
function placePoint(scr, constrain, open, skip = null) {
  if (constrain && open?.pts.length) {
    const a = open.pts.at(-1), p = toImg(scr);
    const ang = Math.atan2(p.y - a.y, p.x - a.x), step = Math.PI / 4;
    const k = Math.round(ang / step) * step;
    const len = Math.hypot(p.x - a.x, p.y - a.y) * Math.cos(ang - k);
    return clampImg({ x: a.x + len * Math.cos(k), y: a.y + len * Math.sin(k) });
  }
  const snap = hitPoint(scr, 8, skip);
  if (snap) return { ...snap.shape.pts[snap.i] };
  return clampImg(toImg(scr));
}

function click(gst) {
  const open = openShape();
  if (v.tool === 'select') {
    if (gst.hit) select(gst.hit.shape, gst.hit.i);
    else select(hitSegment(gst.start), -1);
    return;
  }
  if (!open && gst.hit && !gst.alt) { select(gst.hit.shape, gst.hit.i); return; }
  if (open) {
    const own = gst.hit?.shape === open ? gst.hit.i : -1;
    if (open.type === 'area' && own === 0 && open.pts.length >= 3) { snapshot(); finishOpen(); changed(); return; }
    if (own === open.pts.length - 1) { // clicked the last point again
      if ((open.type === 'path' || open.type === 'area') && isValid(open)) { snapshot(); finishOpen(); changed(); }
      return;
    }
    snapshot();
    open.pts.push(placePoint(gst.start, gst.shift, open));
    if (TYPES[open.type].n && open.pts.length === TYPES[open.type].n) open.open = false;
    v.selected = open; v.selPt = open.pts.length - 1; // arrows nudge the point just placed
  } else {
    if (!inImage(toImg(gst.start))) return;
    snapshot();
    if (v.tool === 'plane' && planeOf(shapes())) {
      v.photo.shapes = shapes().filter((x) => x.type !== 'plane');
      toast('Started a new Plane: a photo has one, so the old one is replaced (Undo brings it back).');
    }
    const s = { type: v.tool, pts: [placePoint(gst.start, false, null)], open: true };
    shapes().push(s);
    v.selected = s; v.selPt = 0;
  }
  changed();
}

// Pointer: click places points, drag on a point moves it, drag elsewhere (or middle button, or Space) pans.
const pos = (e) => ({ x: e.offsetX, y: e.offsetY });
canvas.addEventListener('pointerdown', (e) => {
  if (!v.photo) return;
  canvas.setPointerCapture(e.pointerId);
  const p = pos(e);
  v.mouse = p;
  if (e.button === 1 || (e.button === 0 && v.space)) { e.preventDefault(); v.gesture = { kind: 'pan', start: p, last: p, moved: true }; canvas.style.cursor = 'grabbing'; return; }
  if (e.button !== 0) return;
  const hit = hitPoint(p);
  v.gesture = { kind: hit ? 'point' : 'click', hit, start: p, last: p, moved: false, snap: false, shift: e.shiftKey, alt: e.altKey };
});
canvas.addEventListener('pointermove', (e) => {
  const p = pos(e);
  v.mouse = p;
  v.shift = e.shiftKey;
  const gst = v.gesture;
  if (!gst) { canvas.style.cursor = v.space ? 'grab' : hitPoint(p) ? 'move' : v.tool === 'select' ? 'default' : 'crosshair'; scheduleDraw(); return; }
  if (!gst.moved && dist(p, gst.start) > 3) {
    gst.moved = true;
    if (gst.kind === 'click') { gst.kind = 'pan'; canvas.style.cursor = 'grabbing'; }
  }
  if (!gst.moved) return;
  if (gst.kind === 'point') {
    if (!gst.snap) { snapshot(); gst.snap = true; }
    gst.hit.shape.pts[gst.hit.i] = placePoint(p, false, null, gst.hit);
    v.selected = gst.hit.shape; v.selPt = gst.hit.i;
  } else if (gst.kind === 'pan') {
    v.ox += p.x - gst.last.x; v.oy += p.y - gst.last.y; v.fitted = false;
  }
  gst.last = p;
  scheduleDraw();
});
function endPointer(e) {
  const gst = v.gesture;
  v.gesture = null;
  if (!gst) return;
  if (gst.kind === 'point' && gst.moved) changed();
  else if (!gst.moved && e.type === 'pointerup') click(gst);
  canvas.style.cursor = v.tool === 'select' ? 'default' : 'crosshair';
  scheduleDraw();
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', () => { if (!v.gesture) { v.mouse = null; scheduleDraw(); } });
canvas.addEventListener('auxclick', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => {
  if (!v.photo) return;
  e.preventDefault();
  const k = Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015));
  zoomAt(pos(e), v.scale * k);
}, { passive: false });

$('btnUndo').addEventListener('click', undo);
$('btnRedo').addEventListener('click', redo);
$('btnFit').addEventListener('click', () => { fitView(); draw(); });
$('btn100').addEventListener('click', () => zoomAt({ x: v.cssW / 2, y: v.cssH / 2 }, 1));

function nudge(dx, dy, big) {
  const s = v.selected;
  if (!s || v.selPt < 0 || !s.pts[v.selPt]) return false;
  if (Date.now() - v.lastNudge > 1000) snapshot();
  v.lastNudge = Date.now();
  const step = (big ? 10 : 1) * (v.scale > 1 ? 1 / v.scale : 1); // one screen pixel, or one photo pixel when zoomed out
  s.pts[v.selPt] = clampImg({ x: s.pts[v.selPt].x + dx * step, y: s.pts[v.selPt].y + dy * step });
  changed();
  return true;
}

function deleteSelected() {
  if (!v.selected) return;
  snapshot();
  v.photo.shapes.splice(v.photo.shapes.indexOf(v.selected), 1);
  v.selected = null; v.selPt = -1;
  changed();
}

function stepPhoto(dir) {
  const i = ws.photos.indexOf(v.photo);
  const p = ws.photos[i + dir];
  if (p) openPhoto(p);
}

document.addEventListener('keydown', (e) => {
  const typing = e.target.closest('input, textarea, select');
  if (typing) { if (e.key === 'Escape') e.target.blur(); return; }
  if (e.key === 'Shift') { v.shift = true; scheduleDraw(); }
  if (e.key === ' ') { v.space = true; e.preventDefault(); canvas.style.cursor = 'grab'; return; }
  if (!v.photo || document.body.dataset.view !== 'measure') return;
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (ctrl && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (ctrl && k === 'y') { e.preventDefault(); redo(); return; }
  if (ctrl || e.altKey) return;
  const tool = { v: 'select', l: 'line', p: 'path', a: 'area', g: 'angle', r: 'plane' }[k];
  if (tool) { setTool(tool); return; }
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (arrows) {
    e.preventDefault();
    if (!nudge(arrows[0], arrows[1], e.shiftKey)) { v.ox -= arrows[0] * 60; v.oy -= arrows[1] * 60; v.fitted = false; draw(); }
    return;
  }
  switch (e.key) {
    case 'Enter': if (openShape()) { snapshot(); finishOpen(); changed(); } break;
    case 'Escape': {
      const open = openShape();
      if (open) { v.photo.shapes.splice(v.photo.shapes.indexOf(open), 1); v.selected = null; v.selPt = -1; changed(); } else select(null);
      break;
    }
    case 'Delete': case 'Backspace': e.preventDefault(); deleteSelected(); break;
    case 'f': case 'F': fitView(); draw(); break;
    case '1': zoomAt(v.mouse || { x: v.cssW / 2, y: v.cssH / 2 }, 1); break;
    case '+': case '=': zoomAt(v.mouse || { x: v.cssW / 2, y: v.cssH / 2 }, v.scale * 1.5); break;
    case '-': zoomAt(v.mouse || { x: v.cssW / 2, y: v.cssH / 2 }, v.scale / 1.5); break;
    case 'PageUp': e.preventDefault(); stepPhoto(-1); break;
    case 'PageDown': e.preventDefault(); stepPhoto(1); break;
    default:
  }
});
document.addEventListener('keyup', (e) => {
  if (e.key === 'Shift') { v.shift = false; scheduleDraw(); }
  if (e.key === ' ') { v.space = false; canvas.style.cursor = v.tool === 'select' ? 'default' : 'crosshair'; }
});

// ---------- side panel ----------
function badge(type) {
  const b = document.createElement('span');
  b.className = 'badge';
  b.style.background = TYPES[type].colour;
  b.textContent = TYPES[type].badge;
  return b;
}

function renderShapeList() {
  const ul = $('shapeList');
  ul.innerHTML = '';
  const g = geom();
  const done = shapes().filter((s) => !s.open);
  if (!done.length) {
    const li = document.createElement('li');
    li.className = 'empty-note';
    li.textContent = 'None yet. Pick a tool above the photo and click on it.';
    ul.append(li);
    return;
  }
  done.forEach((s, i) => {
    const li = document.createElement('li');
    li.classList.toggle('active', s === v.selected);
    li.append(badge(s.type));
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = s.name || `${TYPES[s.type].label} ${i + 1}`;
    const val = document.createElement('span'); val.className = 'val'; val.textContent = resultText(s, g) || '';
    li.append(nm, val);
    li.title = s.note || '';
    li.addEventListener('click', () => { select(s, -1); centreOn(s); });
    ul.append(li);
  });
}

function renderSelPanel() {
  const s = v.selected && !v.selected.open ? v.selected : null;
  $('selPanel').classList.toggle('hidden', !s);
  if (!s) return;
  const g = geom();
  const { r } = values(s, g);
  $('selTitle').textContent = `Selected ${TYPES[s.type].label}`;
  if (document.activeElement !== $('selName')) $('selName').value = s.name || '';
  if (document.activeElement !== $('selNote')) $('selNote').value = s.note || '';
  const rows = [];
  const px = !g;
  if (s.type === 'line' || s.type === 'path') {
    rows.push(['Length', r ? fmtLen(r.length) : px ? `${pxLen(s.pts).toFixed(1)} px` : '–']);
    if (s.type === 'path') rows.push(['Points', s.pts.length]);
  } else if (s.type === 'area' || s.type === 'plane') {
    if (s.type === 'plane') {
      rows.push(['Side 1→2', r ? fmtLen(r.w) : '–'], ['Side 2→3', r ? fmtLen(r.h) : '–']);
      if (g?.n) { const a = surfaceAngles(g.n); rows.push(['Surface turned', `${a.turn.toFixed(1)}°`], ['Surface tilted', `${a.tilt.toFixed(1)}°`]); }
    }
    rows.push(['Area', r ? fmtArea(r.area) : '–'], ['Perimeter', r ? fmtLen(r.perimeter) : px ? `${pxLen(s.pts, true).toFixed(1)} px` : '–']);
  } else if (s.type === 'angle') {
    rows.push(['Angle', r ? `${r.angle.toFixed(1)}°` : px ? `${angleAt(...s.pts).toFixed(1)}° in image` : '–']);
    rows.push(['Arm 1', r ? fmtLen(r.a) : '–'], ['Arm 2', r ? fmtLen(r.b) : '–']);
  }
  if (r === null && g) rows.push(['', 'Off the surface: a point is beyond the horizon of the Plane']);
  $('selValues').innerHTML = rows.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join('');
}

$('selName').addEventListener('input', () => { if (!v.selected) return; v.selected.name = $('selName').value.trim() ? $('selName').value : undefined; savePhotoSoon(v.photo); renderShapeList(); draw(); });
$('selNote').addEventListener('input', () => { if (!v.selected) return; v.selected.note = $('selNote').value.trim() ? $('selNote').value : undefined; savePhotoSoon(v.photo); renderShapeList(); });
$('btnDeleteShape').addEventListener('click', deleteSelected);

function calSource() {
  const s = v.selected;
  if (s && !s.open && (s.type === 'line' || s.type === 'plane')) return s;
  return planeOf(shapes()) || [...shapes()].reverse().find((x) => x.type === 'line' && !x.open) || null;
}

function renderCalPanel() {
  const p = v.photo;
  const c = ws.cal[p.camKey];
  const status = $('calStatus');
  if (c) {
    const from = ws.photos.find((x) => x.id === c.photo);
    status.innerHTML = `This camera: <b>${c.fov.toFixed(1)}°</b> across the long side`
      + (c.mm ? `, from a ${esc(c.mm)} mm ${c.method === 'plane' ? 'Plane' : 'Line'}` : '')
      + (from ? ` on ${esc(fmtWhen(from.time))}${from === p ? ' (this photo)' : ''}` : '')
      + `. Applies to every photo from <span class="muted">${esc(p.camKey)}</span>.`;
  } else status.innerHTML = `<span class="warn">This camera is not calibrated</span>, so results are in pixels. <span class="muted">${esc(p.camKey)}</span>`;
  const form = $('calForm');
  const s = calSource();
  if (!s) { form.innerHTML = '<p class="small muted">To calibrate, mark something of known size: a Plane on a rectangle (best, allows for the camera angle) or a Line.</p>'; return; }
  form.innerHTML = s.type === 'plane'
    ? `<p class="small muted">Real size of the Plane rectangle, in mm:</p>
       <div class="cal-row"><input id="calA" type="number" min="1" placeholder="side 1→2"> × <input id="calB" type="number" min="1" placeholder="side 2→3"></div>`
    : `<p class="small muted">Real length of the ${s === v.selected ? 'selected' : 'last'} Line, in mm:</p>
       <div class="cal-row"><input id="calA" type="number" min="1" placeholder="mm"></div>`;
  const btn = document.createElement('button');
  btn.textContent = c ? 'Recalibrate this camera' : 'Calibrate this camera';
  btn.addEventListener('click', () => calibrate(s));
  form.append(btn);
  if (c) {
    const clr = document.createElement('button');
    clr.className = 'danger small'; clr.textContent = 'Clear'; clr.style.marginLeft = '6px';
    clr.addEventListener('click', () => { if (!confirm('Clear the calibration for this camera? Every photo from it goes back to pixels.')) return; delete ws.cal[p.camKey]; saveMeta(); renderSide(); renderPhotoList(); draw(); });
    form.append(clr);
  }
  for (const inp of form.querySelectorAll('input')) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') calibrate(s); });
}

function calibrate(shape) {
  const a = parseFloat($('calA')?.value), b = parseFloat($('calB')?.value);
  let real, predict;
  const at = (t) => photoGeom(v.photo, shapes(), t);
  if (shape.type === 'plane') {
    if (!(a > 0 && b > 0)) { toast('Enter both sides of the rectangle in millimetres.'); return; }
    real = [a / 1000, b / 1000];
    predict = (t) => { const g = at(t); const r = g?.n && measure3D(shape, g.K, g.S); return r ? [r.w, r.h] : null; };
  } else {
    if (!(a > 0)) { toast('Enter the length in millimetres.'); return; }
    real = [a / 1000];
    predict = (t) => { const g = at(t); const r = measure3D(shape, g.K, g.S); return r ? [r.length] : null; };
  }
  const tanHalf = solveTanHalf(predict, real);
  const fov = tanHalf ? fovDegrees(tanHalf) : NaN;
  if (!(fov >= 20 && fov <= 120)) { toast(`That gives ${Number.isFinite(fov) ? `a ${fov.toFixed(0)}°` : 'no sensible'} field of view. Check the size you entered and the corners.`, 7000); return; }
  ws.cal[v.photo.camKey] = { tanHalf, fov, at: Date.now(), photo: v.photo.id, mm: real.map((x) => Math.round(x * 1000)).join(' × '), d: v.photo.d, method: shape.type, by: 'desktop' };
  saveMeta();
  if (shape.type === 'plane') {
    const [w, h] = predict(tanHalf);
    const gap = Math.abs(w / real[0] - h / real[1]) * 100;
    toast(`Calibrated: ${fov.toFixed(1)}°. The rectangle now reads ${fmtLen(w)} × ${fmtLen(h)}, the best one setting can do.`
      + (gap > 1 ? ` The ${gap.toFixed(0)}% gap between the sides comes from the corners and the angle: zoom in and place each corner exactly.` : ''), 9000);
  } else toast(`Calibrated: ${fov.toFixed(1)}° across the long side. A Plane rectangle of known size allows for the camera angle and is more accurate.`, 7000);
  renderSide();
  renderPhotoList();
  draw();
}

function renderPhotoMeta() {
  const p = v.photo;
  const gp = p.geo;
  const parts = [`Taken ${esc(fmtWhen(p.time))}`, `${p.w} × ${p.h} px`, `laser ${p.d.toFixed(3)} m ±${(p.sd ?? 0).toFixed(3)}${p.n ? ` (${p.n} readings)` : ''}`];
  if (gp?.lat != null) parts.push(`GPS ${gp.lat.toFixed(6)}, ${gp.lon.toFixed(6)} ±${Math.round(gp.acc)} m${gp.alt != null ? `, ${gp.alt.toFixed(0)} m altitude` : ''}`);
  if (gp?.heading != null) parts.push(`camera facing ${Math.round((gp.heading + ws.declination + 360) % 360)}°${ws.declination ? ' true' : ' magnetic'}${gp.pitch != null ? `, pitch ${gp.pitch.toFixed(0)}°` : ''}`);
  parts.push(`file ${esc(photoStem(p))}.jpg`);
  $('photoMeta').innerHTML = parts.join('<br>');
}

function renderSide() {
  if (!v.photo) return;
  renderShapeList();
  renderSelPanel();
  renderCalPanel();
  renderPhotoMeta();
  renderInfo(geom());
}

$('btnRemovePhoto').addEventListener('click', async () => {
  const p = v.photo;
  if (!p || !confirm('Remove this photo and its measurements from this computer? The phone and any saved backups keep their copies.')) return;
  await db.deletePhoto(p.id);
  const i = ws.photos.indexOf(p);
  ws.photos.splice(i, 1);
  thumbs.delete(p.id);
  v.photo = null; v.img = null;
  renderPhotoList();
  updateEmpty();
  const next = ws.photos[Math.min(i, ws.photos.length - 1)];
  if (next) openPhoto(next);
});

// ---------- photo list ----------
const thumbs = new Map(); // id → object URL
async function thumb(p) {
  if (thumbs.has(p.id)) return thumbs.get(p.id);
  const bmp = await createImageBitmap(p.blob, { resizeWidth: 360, resizeQuality: 'medium' });
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  const url = URL.createObjectURL(await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8)));
  thumbs.set(p.id, url);
  return url;
}
const items = new Map(); // id → element
function photoSummary(p) {
  const n = (p.shapes || []).filter((s) => !s.open).length;
  return `${p.d.toFixed(2)} m · ${n} measurement${n === 1 ? '' : 's'}${ws.cal[p.camKey] ? '' : ' · not calibrated'}`;
}
function renderPhotoList() {
  const list = $('photoList');
  list.innerHTML = '';
  items.clear();
  for (const p of ws.photos) {
    const b = document.createElement('button');
    b.className = 'photo-item';
    b.classList.toggle('active', p === v.photo);
    const img = new Image(); img.alt = '';
    thumb(p).then((u) => { img.src = u; }).catch(() => {});
    const t = document.createElement('span'); t.className = 't'; t.textContent = fmtWhen(p.time);
    const s = document.createElement('span'); s.className = 's'; s.textContent = photoSummary(p);
    b.append(img, t, s);
    b.addEventListener('click', () => openPhoto(p));
    list.append(b);
    items.set(p.id, b);
  }
  items.get(v.photo?.id)?.scrollIntoView({ block: 'nearest' });
}
function updatePhotoItem(p) {
  const b = items.get(p.id);
  if (b) b.querySelector('.s').textContent = photoSummary(p);
}

function updateEmpty() {
  $('empty').classList.toggle('hidden', ws.photos.length > 0);
}

// ---------- results table ----------
const COLS = [
  { key: 'when', label: 'Photo', get: (r) => r.p.time, show: (r) => fmtWhen(r.p.time) },
  { key: 'no', label: '#', num: true, get: (r) => r.i + 1 },
  { key: 'name', label: 'Name', get: (r) => r.s.name || '' },
  { key: 'type', label: 'Type', get: (r) => TYPES[r.s.type].label },
  { key: 'length', label: 'Length m', num: true, get: (r) => r.r?.length, dp: 3 },
  { key: 'w', label: 'Width m', num: true, get: (r) => r.r?.w, dp: 3 },
  { key: 'h', label: 'Height m', num: true, get: (r) => r.r?.h, dp: 3 },
  { key: 'area', label: 'Area m²', num: true, get: (r) => (r.s.type === 'area' || r.s.type === 'plane' ? r.r?.area : null), dp: 3 },
  { key: 'perim', label: 'Perimeter m', num: true, get: (r) => r.r?.perimeter, dp: 3 },
  { key: 'angle', label: 'Angle °', num: true, get: (r) => r.r?.angle ?? (r.s.type === 'angle' && !r.cal ? angleAt(...r.s.pts) : null), dp: 1 },
  { key: 'laser', label: 'Laser m', num: true, get: (r) => r.p.d, dp: 2 },
  { key: 'cal', label: 'Calibrated', get: (r) => (r.cal ? 'yes' : 'no') },
  { key: 'note', label: 'Note', get: (r) => r.s.note || '', cls: 'note' },
];
let sort = { key: 'when', dir: 1 };

function tableRows() {
  const out = [];
  for (const p of ws.photos) {
    const g = geomOf(p);
    p.shapes.forEach((s, i) => { if (!s.open) out.push({ p, s, i, r: g ? measure3D(s, g.K, g.S) : null, cal: !!g }); });
  }
  return out;
}

function renderTable() {
  const rows = tableRows();
  const col = COLS.find((c) => c.key === sort.key);
  rows.sort((a, b) => {
    const x = col.get(a), y = col.get(b);
    if (x == null && y == null) return a.p.time - b.p.time || a.i - b.i;
    if (x == null) return 1;
    if (y == null) return -1;
    return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.dir || a.p.time - b.p.time || a.i - b.i;
  });
  const cell = (c, r) => {
    const val = c.get(r);
    const text = c.show ? c.show(r) : val == null || (typeof val === 'number' && !Number.isFinite(val)) ? '' : c.dp != null ? val.toFixed(c.dp) : val;
    return `<td class="${c.num ? 'num' : ''} ${c.cls || ''}">${esc(text)}</td>`;
  };
  const head = `<thead><tr>${COLS.map((c) => `<th data-key="${c.key}" class="${c.num ? 'num' : ''}"${c.key === sort.key ? ` data-dir="${sort.dir}"` : ''}>${esc(c.label)}</th>`).join('')}</tr></thead>`;
  const body = `<tbody>${rows.map((r, n) => `<tr data-n="${n}">${COLS.map((c) => cell(c, r)).join('')}</tr>`).join('')}</tbody>`;
  const t = $('results');
  t.innerHTML = head + body;
  t.querySelectorAll('th').forEach((th) => th.addEventListener('click', () => {
    sort = { key: th.dataset.key, dir: sort.key === th.dataset.key ? -sort.dir : 1 };
    renderTable();
  }));
  t.querySelectorAll('tbody tr').forEach((tr) => tr.addEventListener('click', () => { const r = rows[+tr.dataset.n]; openPhoto(r.p, r.i); }));
  const photos = new Set(rows.map((r) => r.p.id)).size;
  const uncal = rows.filter((r) => !r.cal).length;
  $('tableSummary').textContent = rows.length
    ? `${rows.length} measurement${rows.length === 1 ? '' : 's'} on ${photos} photo${photos === 1 ? '' : 's'}. Click a row to open it; click a heading to sort.`
      + (uncal ? ` ${uncal} ${uncal === 1 ? 'is' : 'are'} on uncalibrated cameras and ${uncal === 1 ? 'has' : 'have'} no real sizes.` : '')
    : 'No measurements yet.';
}

function setView(view) {
  document.body.dataset.view = view;
  $('tabMeasure').classList.toggle('active', view === 'measure');
  $('tabTable').classList.toggle('active', view === 'table');
  if (view === 'table') { if (v.photo && finishOpen()) changed(); renderTable(); }
  else if (v.photo) { fitCanvas(); if (v.fitted) fitView(); draw(); }
}
$('tabMeasure').addEventListener('click', () => setView('measure'));
$('tabTable').addEventListener('click', () => setView('table'));

// ---------- export, save, open, clear ----------
/** The photo at full size with its measurements drawn on, and a footer with when, laser and location. */
async function markedPhoto(p) {
  const url = URL.createObjectURL(p.blob);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const { w, h } = p;
    const k = Math.max(w, h) / 1000;
    const g = geomOf(p);
    const loc = geoText(p);
    const footer = Math.round((loc ? 60 : 36) * k);
    const c = document.createElement('canvas');
    c.width = w; c.height = h + footer;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    if (p.laser) drawLaserMark(ctx, p.laser, 8 * k);
    drawShapes(ctx, p.shapes.filter((s) => !s.open), (q) => q, { lw: 3 * k, r: 5 * k, font: 18 * k }, g);
    ctx.fillStyle = '#1b1f24'; ctx.fillRect(0, h, w, footer);
    ctx.fillStyle = '#fff'; ctx.font = `${16 * k}px system-ui, sans-serif`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    const line1 = `${fmtWhen(p.time)}  ·  laser ${p.d.toFixed(2)} m  ·  ${planeOf(p.shapes) ? surfaceText(p, g) : 'flat surface square to camera assumed'}${g ? '' : '  ·  NOT CALIBRATED'}`;
    if (loc) { ctx.fillText(line1, 12 * k, h + footer * 0.3); ctx.fillText(`camera at ${loc}`, 12 * k, h + footer * 0.72); } else ctx.fillText(line1, 12 * k, h + footer / 2);
    return await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  } finally { URL.revokeObjectURL(url); }
}

function prepare() { if (v.photo && finishOpen()) changed(); return flushSaves(); }
const busy = (btn, text) => { const old = btn.textContent; btn.disabled = true; btn.textContent = text; return () => { btn.disabled = false; btn.textContent = old; }; };
const needPhotos = () => { if (ws.photos.length) return true; toast('Open a backup first.'); return false; };

$('btnExport').addEventListener('click', (e) => { e.stopPropagation(); $('exportMenu').classList.toggle('hidden'); });
document.addEventListener('click', () => $('exportMenu').classList.add('hidden'));

$('btnCsv').addEventListener('click', async () => {
  if (!needPhotos()) return;
  await prepare();
  const csv = measurementsCsv(ws.photos, { calibrations: ws.cal, declination: ws.declination });
  download(new Blob([csv], { type: 'text/csv' }), `spike-measurements-${today()}.csv`);
});
$('btnMarked').addEventListener('click', async () => {
  if (!v.photo) { toast('Open a photo first.'); return; }
  await prepare();
  download(await markedPhoto(v.photo), `${photoStem(v.photo)}-marked.jpg`);
});
$('btnMarkedAll').addEventListener('click', async () => {
  if (!needPhotos()) return;
  await prepare();
  const list = ws.photos.filter((p) => p.shapes.some((s) => !s.open));
  if (!list.length) { toast('No photo has a measurement yet.'); return; }
  const files = [];
  for (const [i, p] of list.entries()) {
    toast(`Drawing ${i + 1} of ${list.length}…`, 60000);
    files.push({ name: `${photoStem(p)}-marked.jpg`, data: await markedPhoto(p), date: new Date(p.time) });
  }
  download(await makeZip(files), `spike-marked-${today()}.zip`);
  toast(`Saved ${list.length} marked-up photo${list.length === 1 ? '' : 's'}.`);
});
$('btnSave').addEventListener('click', async () => {
  if (!needPhotos()) return;
  const done = busy($('btnSave'), 'Saving…');
  try {
    await prepare();
    const { blob } = await makeBackup({ photos: ws.photos, calibrations: ws.cal, laser: ws.laser, declination: ws.declination, from: 'desktop' });
    download(blob, `spike-backup-desktop-${today()}.zip`);
    toast(`Saved ${ws.photos.length} photo${ws.photos.length === 1 ? '' : 's'} with their measurements.`);
  } catch (e) { fail(e); } finally { done(); }
});

$('btnOpen').addEventListener('click', () => $('openFile').click());
$('openFile').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  const done = busy($('btnOpen'), 'Opening…');
  try { await importFiles(files); } finally { done(); }
});
document.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); document.body.classList.add('dragging'); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  const files = [...e.dataTransfer.files].filter((f) => /\.zip$/i.test(f.name) || f.type.includes('zip'));
  if (!files.length) { toast('Drop a backup ZIP from the phone.'); return; }
  await importFiles(files);
});

$('btnClear').addEventListener('click', async () => {
  if (!ws.photos.length) return;
  if (!confirm(`Remove all ${ws.photos.length} photos, their measurements and the calibrations from this computer?\n\nSave a backup first if you want to keep the measurements made here. The phone keeps its own copies.`)) return;
  await db.clearAll();
  ws.photos = []; ws.cal = {}; ws.laser = {};
  for (const u of thumbs.values()) URL.revokeObjectURL(u);
  thumbs.clear();
  v.photo = null; v.img = null;
  renderPhotoList();
  updateEmpty();
  toast('Cleared.');
});

$('decl').addEventListener('change', () => {
  const d = parseFloat($('decl').value);
  ws.declination = Number.isFinite(d) ? d : 0;
  saveMeta();
  if (v.photo) { renderSide(); draw(); }
});

// ---------- start ----------
async function start() {
  const meta = await db.getMeta();
  ws.cal = meta.cal || {};
  ws.laser = meta.laser || {};
  ws.declination = meta.declination || 0;
  if (ws.declination) $('decl').value = ws.declination;
  ws.photos = await db.listPhotos();
  for (const p of ws.photos) p.shapes ||= [];
  setTool('line');
  renderPhotoList();
  updateEmpty();
  const last = ws.photos.find((p) => p.id === localStorage.getItem('spike.desktop.last')) || ws.photos[0];
  if (last) await openPhoto(last);
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
navigator.storage?.persist?.().catch(() => {});
start().catch(fail);
if (location.hostname === 'localhost') window.__test = { ws, v, openPhoto, importBackup, markedPhoto, setTool, click, draw, toImg, toScr, measure3D, geom, renderTable, setView, flushSaves };
