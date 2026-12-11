import { SpikeLink, DistanceFilter } from './spike.js';
import { metresPerPixel, calibrate, fovDegrees, dist, shapeMeasure, centroid, fmtLen, fmtArea } from './measure.js';
import * as store from './store.js';

const $ = (id) => document.getElementById(id);
const el = {
  btnSpike: $('btnSpike'), spikeText: $('spikeText'), power: $('power'), distance: $('distance'),
  video: $('video'), level: $('level'), camMsg: $('camMsg'), btnShoot: $('btnShoot'),
  canvas: $('canvas'), loupe: $('loupe'), info: $('info'), moreMenu: $('moreMenu'),
  gallery: $('galleryGrid'), toast: $('toast'), camSelect: $('camSelect'), calList: $('calList'),
  diag: $('diag'),
};

// ---------- views ----------
function show(view) {
  for (const v of document.querySelectorAll('.view')) v.classList.toggle('active', v.id === view);
  document.body.dataset.view = view;
  if (view === 'viewCamera') startCamera(); else stopCamera();
  if (view === 'viewGallery') renderGallery();
  if (view === 'viewSettings') renderSettings();
  if (view === 'viewMeasure') requestAnimationFrame(() => { fitCanvas(); fitView(); draw(); });
}

let toastTimer;
function toast(msg, ms = 3500) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add('hidden'), ms);
}

// ---------- Spike ----------
const spike = new SpikeLink();
const filter = new DistanceFilter();
const diagLines = [];

spike.addEventListener('status', (e) => {
  const { state, detail } = e.detail;
  el.btnSpike.dataset.state = state;
  el.spikeText.textContent = state === 'connected' ? 'Spike' : state === 'connecting' ? 'Connecting…' : 'Connect Spike';
  el.btnSpike.title = detail;
  if (state !== 'connected') filter.clear();
  updateDistance();
});
spike.addEventListener('distance', (e) => { filter.add(e.detail.d); updateDistance(); });
spike.addEventListener('power', (e) => {
  const { usb, volts } = e.detail;
  el.power.textContent = usb ? 'USB' : `${volts.toFixed(1)} V`;
  el.power.classList.toggle('warn', !usb && volts < 3.6);
  el.power.title = !usb && volts < 3.6 ? 'Battery low: the laser stops reporting below about 3.5 V' : '';
});
spike.addEventListener('sentence', (e) => {
  diagLines.push(`${e.detail.ok ? ' ' : '!'} ${e.detail.raw}`);
  if (diagLines.length > 40) diagLines.shift();
  if (document.body.dataset.view === 'viewSettings') el.diag.textContent = diagLines.join('\n');
});

el.btnSpike.addEventListener('click', async () => {
  if (!SpikeLink.supported()) { toast('This browser has no Web Bluetooth. Use Chrome on Android.'); return; }
  if (spike.state === 'connected' || spike.state === 'connecting') {
    if (confirm('Disconnect the Spike?')) spike.disconnect();
    return;
  }
  try { await spike.choose(); } catch (err) { if (err.name !== 'NotFoundError') toast(err.message); }
});

function updateDistance() {
  const s = filter.state();
  const ok = spike.state === 'connected' && s.stable;
  el.distance.dataset.stable = ok;
  if (spike.state !== 'connected') el.distance.textContent = '– m';
  else if (ok) el.distance.textContent = `${s.value.toFixed(2)} m`;
  else el.distance.textContent = s.last != null && s.last < 250 ? `${s.last.toFixed(2)} m…` : 'No target';
  el.btnShoot.disabled = !(ok && cam.stream);
}
setInterval(updateDistance, 500); // readings age out even when none arrive

// ---------- camera ----------
const cam = { stream: null, label: '', w: 0, h: 0, wake: null };

async function startCamera() {
  if (cam.stream) return;
  el.camMsg.classList.add('hidden');
  const deviceId = store.getSetting('camera', '');
  const video = { width: { ideal: 4032 }, height: { ideal: 3024 } };
  if (deviceId) video.deviceId = { exact: deviceId }; else video.facingMode = { ideal: 'environment' };
  try {
    cam.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  } catch (err) {
    if (deviceId) { store.setSetting('camera', ''); return startCamera(); }
    el.camMsg.textContent = `Camera unavailable: ${err.message}`;
    el.camMsg.classList.remove('hidden');
    return;
  }
  const track = cam.stream.getVideoTracks()[0];
  const caps = track.getCapabilities?.() || {};
  if (caps.zoom) await track.applyConstraints({ advanced: [{ zoom: 1 }] }).catch(() => {}); // calibration assumes 1x
  cam.label = track.label;
  el.video.srcObject = cam.stream;
  await el.video.play().catch(() => {});
  try { cam.wake = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  updateDistance();
}

function stopCamera() {
  cam.stream?.getTracks().forEach((t) => t.stop());
  cam.stream = null;
  el.video.srcObject = null;
  cam.wake?.release().catch(() => {});
  cam.wake = null;
  updateDistance();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else if (document.body.dataset.view === 'viewCamera') startCamera();
});

// Level: phone pitch away from upright (facing a wall) or flat (facing the floor or ceiling).
let tilt = null;
window.addEventListener('deviceorientation', (e) => {
  if (e.beta == null) return;
  const target = Math.abs(e.beta) > 45 ? Math.sign(e.beta) * 90 : 0;
  tilt = e.beta - target;
  const a = Math.abs(tilt);
  el.level.textContent = a < 1.5 ? 'Square ✓' : `Tilt ${tilt > 0 ? '▲' : '▼'} ${a.toFixed(0)}°`;
  el.level.classList.toggle('ok', a < 1.5);
});

el.btnShoot.addEventListener('click', async () => {
  const s = filter.state();
  if (!s.stable || !cam.stream) return;
  const v = el.video;
  const w = v.videoWidth, h = v.videoHeight;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(v, 0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
  const photo = {
    id: crypto.randomUUID(), time: Date.now(), blob, w, h,
    d: s.value, sd: s.sd, n: s.n, tilt,
    camKey: store.camKey(cam.label, Math.max(w, h), Math.min(w, h)),
    shapes: [],
  };
  await store.savePhoto(photo);
  el.btnShoot.classList.add('flash');
  setTimeout(() => el.btnShoot.classList.remove('flash'), 200);
  openPhoto(photo);
});

$('btnGallery').addEventListener('click', () => show('viewGallery'));
$('btnSettings').addEventListener('click', () => show('viewSettings'));
for (const b of document.querySelectorAll('[data-go]')) b.addEventListener('click', () => show(b.dataset.go));

// ---------- measure view ----------
const m = {
  photo: null, img: null, shapes: [], selected: null, tool: 'line', undo: [],
  scale: 1, ox: 0, oy: 0, dpr: 1, cssW: 0, cssH: 0,
};

function photoScale() {
  const cal = store.getCalibration(m.photo.camKey);
  if (!cal) return null;
  return metresPerPixel(m.photo.d, cal.tanHalf, Math.max(m.photo.w, m.photo.h));
}

async function openPhoto(photo) {
  m.photo = photo;
  m.shapes = structuredClone(photo.shapes || []);
  m.selected = null;
  m.undo = [];
  const url = URL.createObjectURL(photo.blob);
  m.img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  show('viewMeasure');
}

function fitCanvas() {
  const r = el.canvas.getBoundingClientRect();
  m.dpr = window.devicePixelRatio || 1;
  m.cssW = r.width; m.cssH = r.height;
  el.canvas.width = Math.round(r.width * m.dpr);
  el.canvas.height = Math.round(r.height * m.dpr);
}

function fitView() {
  if (!m.img) return;
  m.scale = Math.min(m.cssW / m.photo.w, m.cssH / m.photo.h);
  m.ox = (m.cssW - m.photo.w * m.scale) / 2;
  m.oy = (m.cssH - m.photo.h * m.scale) / 2;
}

const toImg = (p) => ({ x: (p.x - m.ox) / m.scale, y: (p.y - m.oy) / m.scale });
const toScr = (p) => ({ x: p.x * m.scale + m.ox, y: p.y * m.scale + m.oy });

window.addEventListener('resize', () => { if (document.body.dataset.view === 'viewMeasure') { fitCanvas(); fitView(); draw(); } });

function label(ctx, text, x, y, size) {
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width + size * 0.8;
  const h = size * 1.5;
  ctx.fillStyle = 'rgba(0,0,0,0.72)';
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 3);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

function shapeText(shape, scale) {
  if (shape.type === 'line') {
    if (shape.pts.length < 2) return null;
    return scale ? fmtLen(shapeMeasure(shape, scale).length) : `${Math.round(dist(...shape.pts))} px`;
  }
  if (shape.pts.length < 3) return null;
  if (!scale) return `${shape.pts.length} pts`;
  const r = shapeMeasure(shape, scale);
  return `${fmtArea(r.area)} · P ${fmtLen(r.perimeter)}`;
}

/** Draw shapes in a coordinate space given by map(); sizes in that space's pixels. */
function drawShapes(ctx, map, { lw, r, font }, scale) {
  for (const s of m.shapes) {
    const pts = s.pts.map(map);
    const sel = s === m.selected;
    const colour = s.type === 'line' ? '#ffd400' : '#2ee6a8';
    if (s.type === 'area' && !s.open && pts.length > 2) {
      ctx.fillStyle = 'rgba(46,230,168,0.18)';
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.fill();
    }
    ctx.setLineDash(s.open && s.type === 'area' ? [lw * 3, lw * 2] : []);
    for (const [stroke, width] of [['rgba(0,0,0,0.6)', lw + 2 * (lw / 2.5)], [sel ? '#fff' : colour, lw]]) {
      ctx.strokeStyle = stroke; ctx.lineWidth = width;
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      if (s.type === 'area' && !s.open) ctx.closePath();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const p of pts) {
      ctx.fillStyle = sel ? '#fff' : colour; ctx.strokeStyle = '#000'; ctx.lineWidth = lw / 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    const text = shapeText(s, scale);
    if (text) {
      const c = s.type === 'line' ? { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 - font * 1.3 } : centroid(pts);
      label(ctx, text, c.x, c.y, font);
    }
  }
}

function draw() {
  if (!m.img) return;
  const ctx = el.canvas.getContext('2d');
  ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
  ctx.fillStyle = '#111'; ctx.fillRect(0, 0, m.cssW, m.cssH);
  ctx.drawImage(m.img, m.ox, m.oy, m.photo.w * m.scale, m.photo.h * m.scale);
  const scale = photoScale();
  drawShapes(ctx, toScr, { lw: 2.5, r: 7, font: 14 }, scale);
  const cal = store.getCalibration(m.photo.camKey);
  el.info.innerHTML = `Laser <b>${m.photo.d.toFixed(2)} m</b> ±${(m.photo.sd ?? 0).toFixed(2)}`
    + (m.photo.tilt != null ? ` · tilt ${m.photo.tilt.toFixed(0)}°` : '')
    + (cal ? '' : ' · <span class="warn">Not calibrated: draw a line on something of known length, then More › Calibrate</span>');
}

function saveShapes() {
  m.photo.shapes = structuredClone(m.shapes);
  store.savePhoto(m.photo).catch((e) => toast(`Save failed: ${e.message}`));
}

function snapshot() { m.undo.push(JSON.stringify(m.shapes)); if (m.undo.length > 50) m.undo.shift(); }

function hitPoint(scr) {
  let best = null, bd = 26;
  const order = m.selected ? [m.selected, ...m.shapes.filter((s) => s !== m.selected)] : [...m.shapes].reverse();
  for (const s of order) s.pts.forEach((p, i) => { const d = dist(toScr(p), scr); if (d < bd) { bd = d; best = { shape: s, i }; } });
  return best;
}

function finishOpen() {
  const open = m.shapes.find((s) => s.open);
  if (!open) return;
  const valid = open.type === 'line' ? open.pts.length === 2 : open.pts.length >= 3;
  if (valid) open.open = false; else m.shapes.splice(m.shapes.indexOf(open), 1);
}

function tap(scr) {
  const hit = hitPoint(scr);
  const open = m.shapes.find((s) => s.open);
  if (open && open.type === 'area' && hit && hit.shape === open && hit.i === 0 && open.pts.length >= 3) {
    snapshot(); open.open = false; m.selected = open; saveShapes(); draw(); return;
  }
  if (!open && hit) { m.selected = hit.shape; draw(); return; }
  const p = toImg(scr);
  if (p.x < 0 || p.y < 0 || p.x > m.photo.w || p.y > m.photo.h) return;
  snapshot();
  if (open) {
    open.pts.push(p);
    if (open.type === 'line' && open.pts.length === 2) { open.open = false; m.selected = open; }
  } else {
    const s = { type: m.tool, pts: [p], open: true };
    m.shapes.push(s);
    m.selected = s;
  }
  saveShapes();
  draw();
}

// Pointer handling: tap adds points, drag on a point moves it, drag elsewhere pans, two fingers pinch-zoom.
const ptrs = new Map();
let gesture = null;

el.canvas.addEventListener('pointerdown', (e) => {
  el.canvas.setPointerCapture(e.pointerId);
  const p = { x: e.offsetX, y: e.offsetY };
  ptrs.set(e.pointerId, p);
  if (ptrs.size === 1) {
    const hit = hitPoint(p);
    gesture = { kind: hit ? 'drag' : 'pan', hit, start: p, last: p, moved: false, snap: false };
  } else if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    gesture = { kind: 'pinch', d0: dist(a, b), mid0: toImg({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), s0: m.scale, moved: true };
    el.loupe.classList.add('hidden');
  }
});

el.canvas.addEventListener('pointermove', (e) => {
  if (!ptrs.has(e.pointerId) || !gesture) return;
  const p = { x: e.offsetX, y: e.offsetY };
  ptrs.set(e.pointerId, p);
  if (gesture.kind === 'pinch' && ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const fit = Math.min(m.cssW / m.photo.w, m.cssH / m.photo.h);
    m.scale = Math.min(Math.max(gesture.s0 * (dist(a, b) / gesture.d0), fit * 0.5), fit * 40);
    m.ox = mid.x - gesture.mid0.x * m.scale;
    m.oy = mid.y - gesture.mid0.y * m.scale;
    draw();
    return;
  }
  if (!gesture.moved && dist(p, gesture.start) > 8) gesture.moved = true;
  if (!gesture.moved) return;
  if (gesture.kind === 'drag') {
    if (!gesture.snap) { snapshot(); gesture.snap = true; }
    const ip = toImg(p);
    gesture.hit.shape.pts[gesture.hit.i] = { x: Math.min(Math.max(ip.x, 0), m.photo.w), y: Math.min(Math.max(ip.y, 0), m.photo.h) };
    m.selected = gesture.hit.shape;
    draw();
    drawLoupe(p);
  } else if (gesture.kind === 'pan') {
    m.ox += p.x - gesture.last.x;
    m.oy += p.y - gesture.last.y;
    draw();
  }
  gesture.last = p;
});

function endPointer(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  el.loupe.classList.add('hidden');
  if (!gesture) return;
  if (gesture.kind === 'drag' && gesture.moved) saveShapes();
  if (!gesture.moved && ptrs.size === 0 && e.type === 'pointerup') tap(gesture.start);
  if (ptrs.size === 0) gesture = null;
  else if (gesture.kind === 'pinch') gesture = { kind: 'pan', start: [...ptrs.values()][0], last: [...ptrs.values()][0], moved: true };
}
el.canvas.addEventListener('pointerup', endPointer);
el.canvas.addEventListener('pointercancel', endPointer);

el.canvas.addEventListener('wheel', (e) => { // desktop testing
  e.preventDefault();
  const anchor = toImg({ x: e.offsetX, y: e.offsetY });
  m.scale *= e.deltaY < 0 ? 1.15 : 1 / 1.15;
  m.ox = e.offsetX - anchor.x * m.scale;
  m.oy = e.offsetY - anchor.y * m.scale;
  draw();
}, { passive: false });

// Magnifier above the finger while dragging a point.
function drawLoupe(scr) {
  const L = el.loupe, size = L.width, zoom = 4;
  L.classList.remove('hidden');
  L.style.left = `${scr.x < m.cssW / 2 ? m.cssW - 140 : 20}px`;
  const ctx = L.getContext('2d');
  const ip = toImg(scr);
  const span = L.clientWidth / (m.scale * zoom); // image px across the loupe (shown at CSS size)
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, size, size);
  ctx.drawImage(m.img, ip.x - span / 2, ip.y - span / 2, span, span, 0, 0, size, size);
  ctx.strokeStyle = '#ff2d55'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(size / 2, 0); ctx.lineTo(size / 2, size); ctx.moveTo(0, size / 2); ctx.lineTo(size, size / 2); ctx.stroke();
}

function setTool(t) {
  finishOpen();
  m.tool = t;
  for (const b of document.querySelectorAll('.tool')) b.classList.toggle('active', b.dataset.tool === t);
  saveShapes();
  draw();
}
for (const b of document.querySelectorAll('.tool')) b.addEventListener('click', () => setTool(b.dataset.tool));

$('btnUndo').addEventListener('click', () => {
  if (!m.undo.length) return;
  m.shapes = JSON.parse(m.undo.pop());
  m.selected = null;
  saveShapes();
  draw();
});

$('btnBack').addEventListener('click', () => { finishOpen(); saveShapes(); show('viewCamera'); });
$('btnMore').addEventListener('click', () => el.moreMenu.classList.toggle('hidden'));
$('btnCloseMore').addEventListener('click', () => el.moreMenu.classList.add('hidden'));

$('btnCalibrate').addEventListener('click', () => {
  el.moreMenu.classList.add('hidden');
  const line = (m.selected?.type === 'line' && !m.selected.open) ? m.selected : [...m.shapes].reverse().find((s) => s.type === 'line' && !s.open);
  if (!line) { toast('Draw a line along something of known length first.'); return; }
  const mm = parseFloat(prompt('Real length of the selected line, in millimetres:', ''));
  if (!(mm > 0)) return;
  const longPx = Math.max(m.photo.w, m.photo.h);
  const tanHalf = calibrate({ realLength: mm / 1000, pixelLength: dist(...line.pts), distance: m.photo.d, widthPx: longPx });
  const fov = fovDegrees(tanHalf);
  if (fov < 20 || fov > 120) { toast(`That gives a ${fov.toFixed(0)}° field of view, which is not plausible. Check the length and the line.`, 6000); return; }
  store.setCalibration(m.photo.camKey, { tanHalf, fov, at: Date.now(), photo: m.photo.id, mm, d: m.photo.d });
  toast(`Calibrated: ${fov.toFixed(1)}° across the long side. For best accuracy, calibrate on an object over 1 m long, 2 to 5 m away.`, 6000);
  draw();
});

$('btnDeleteShape').addEventListener('click', () => {
  el.moreMenu.classList.add('hidden');
  if (!m.selected) { toast('Tap a point to select a shape first.'); return; }
  snapshot();
  m.shapes.splice(m.shapes.indexOf(m.selected), 1);
  m.selected = null;
  saveShapes();
  draw();
});

$('btnDeletePhoto').addEventListener('click', async () => {
  el.moreMenu.classList.add('hidden');
  if (!confirm('Delete this photo and its measurements?')) return;
  await store.deletePhoto(m.photo.id);
  show('viewGallery');
});

$('btnExport').addEventListener('click', async () => {
  el.moreMenu.classList.add('hidden');
  finishOpen();
  const { w, h } = m.photo;
  const k = Math.max(w, h) / 1000;
  const footer = Math.round(36 * k);
  const c = document.createElement('canvas');
  c.width = w; c.height = h + footer;
  const ctx = c.getContext('2d');
  ctx.drawImage(m.img, 0, 0);
  const prevSel = m.selected; m.selected = null;
  drawShapes(ctx, (p) => p, { lw: 3 * k, r: 6 * k, font: 18 * k }, photoScale());
  m.selected = prevSel;
  ctx.fillStyle = '#1b1f24'; ctx.fillRect(0, h, w, footer);
  ctx.fillStyle = '#fff'; ctx.font = `${16 * k}px system-ui, sans-serif`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  const when = new Date(m.photo.time).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
  ctx.fillText(`${when}  ·  laser ${m.photo.d.toFixed(2)} m  ·  flat surface square to camera assumed${photoScale() ? '' : '  ·  NOT CALIBRATED'}`, 12 * k, h + footer / 2);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  const name = `spike-${new Date(m.photo.time).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`;
  const file = new File([blob], name, { type: 'image/jpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (err) { if (err.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

// ---------- gallery ----------
let thumbUrls = [];
async function renderGallery() {
  thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  thumbUrls = [];
  const photos = await store.listPhotos();
  el.gallery.innerHTML = photos.length ? '' : '<p class="muted pad">No photos yet.</p>';
  for (const p of photos) {
    const url = URL.createObjectURL(p.blob);
    thumbUrls.push(url);
    const b = document.createElement('button');
    b.className = 'thumb';
    b.innerHTML = `<img src="${url}" alt=""><span>${new Date(p.time).toLocaleString('en-AU', { dateStyle: 'short', timeStyle: 'short' })} · ${p.d.toFixed(2)} m · ${p.shapes?.length || 0}</span>`;
    b.addEventListener('click', () => openPhoto(p));
    el.gallery.appendChild(b);
  }
}

// ---------- settings ----------
async function renderSettings() {
  el.diag.textContent = diagLines.join('\n') || '(no data yet: connect the Spike)';
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const current = store.getSetting('camera', '');
  el.camSelect.innerHTML = '<option value="">Default back camera</option>'
    + devices.map((d, i) => `<option value="${d.deviceId}" ${d.deviceId === current ? 'selected' : ''}>${d.label || `Camera ${i + 1}`}</option>`).join('');
  const cals = store.getCalibrations();
  const keys = Object.keys(cals);
  el.calList.innerHTML = keys.length
    ? keys.map((k) => `<li><b>${k}</b><br>${cals[k].fov.toFixed(1)}° · from ${cals[k].mm} mm at ${cals[k].d.toFixed(2)} m · ${new Date(cals[k].at).toLocaleDateString('en-AU')}</li>`).join('')
    : '<li class="muted">None yet.</li>';
}
el.camSelect.addEventListener('change', () => { store.setSetting('camera', el.camSelect.value); stopCamera(); toast('Camera changed. Calibrate again for this camera.'); });
$('btnClearCal').addEventListener('click', () => {
  if (confirm('Clear all calibrations?')) { localStorage.removeItem('spike.calibration'); renderSettings(); }
});

// ---------- start ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (!SpikeLink.supported()) toast('Web Bluetooth is not available in this browser. Use Chrome on Android.', 8000);
show('viewCamera');
if (location.hostname === 'localhost') window.__test = { openPhoto, store, m, filter, draw };
