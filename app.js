import { SpikeLink, DistanceFilter, edgeState } from './spike.js';
import { fovDegrees, dist, centroid, fmtLen, fmtArea, deviceToScreen, screenToDevice, laserPixel,
  measure3D, surfaceAngles, solveTanHalf, photoGeom, planeOf } from './measure.js';
import * as store from './store.js';
import { GeoTracker, targetPosition } from './geo.js';
import { buildBackup, restoreBackup, measurementsCsv, photoStem } from './backup.js';
import * as platform from './platform.js';
import * as battery from './battery.js';

const $ = (id) => document.getElementById(id);
const el = {
  btnSpike: $('btnSpike'), spikeText: $('spikeText'), power: $('power'), distance: $('distance'),
  video: $('video'), level: $('level'), camMsg: $('camMsg'), btnShoot: $('btnShoot'),
  canvas: $('canvas'), loupe: $('loupe'), info: $('info'), moreMenu: $('moreMenu'),
  gallery: $('galleryGrid'), toast: $('toast'), camSelect: $('camSelect'), calList: $('calList'),
  diag: $('diag'), cross: $('cross'), laserList: $('laserList'), gps: $('gps'),
};

// ---------- views ----------
function show(view) {
  for (const v of document.querySelectorAll('.view')) v.classList.toggle('active', v.id === view);
  document.body.dataset.view = view;
  if (view === 'viewCamera') startCamera(); else { stopCamera(); exitAlign(); }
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

// Show script errors on screen: there is no console on the phone.
window.addEventListener('error', (e) => toast(`Error: ${e.message}`, 10000));
window.addEventListener('unhandledrejection', (e) => toast(`Error: ${e.reason?.message || e.reason}`, 10000));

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
  battLog.event(state);
  updateDistance();
  if (align.on) renderAlign();
});
let lastLaserAt = 0;
spike.addEventListener('distance', (e) => { lastLaserAt = Date.now(); filter.add(e.detail.d); updateDistance(); if (align.on) alignReading(e.detail.d); });
let lastPower = null;
const volts = new battery.VoltSmoother();
const battLog = new battery.BatteryLog();
spike.addEventListener('power', (e) => {
  const { usb } = e.detail;
  lastPower = e.detail;
  battLog.add(e.detail.volts, usb);
  const v = volts.add(e.detail.volts);
  const pct = battery.percent(v);
  el.power.textContent = usb ? 'USB' : pct == null ? '' : `${pct}%`;
  el.power.classList.toggle('warn', !usb && pct != null && pct < 20);
  el.power.title = usb ? 'Spike on USB power' : v == null ? '' : `${v.toFixed(2)} V, about ${pct}%${pct < 20 ? ': charge it soon' : ''}`;
  if (document.body.dataset.view === 'viewSettings') renderBattery();
});
spike.addEventListener('sentence', (e) => {
  diagLines.push(`${e.detail.ok ? ' ' : '!'} ${e.detail.raw}`);
  if (diagLines.length > 40) diagLines.shift();
  if (document.body.dataset.view === 'viewSettings') el.diag.textContent = diagLines.join('\n');
});

el.btnSpike.addEventListener('click', async () => {
  if (!platform.hasBluetooth()) { toast(platform.noBluetoothMessage(), 8000); return; }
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
  else if (Date.now() - lastLaserAt > 3000) el.distance.textContent = 'Laser off'; // press the Spike's button
  else el.distance.textContent = s.last != null && s.last < 250 ? `${s.last.toFixed(2)} m…` : 'No target';
  el.btnShoot.disabled = !(ok && cam.stream);
}
setInterval(updateDistance, 500); // readings age out even when none arrive

// ---------- location ----------
const geo = new GeoTracker();
const geoWanted = () => store.getSetting('geo', '1') === '1';
const declination = () => { const v = parseFloat(store.getSetting('declination', '')); return Number.isFinite(v) ? v : 0; };

function renderGps() {
  const c = el.gps;
  c.classList.toggle('hidden', !geoWanted());
  c.classList.remove('ok', 'warn');
  const snap = geo.snapshot();
  const hdg = snap?.heading == null ? '' : ` · ${Math.round((snap.heading + declination() + 360) % 360)}°`;
  if (geo.state === 'denied') { c.textContent = 'GPS blocked'; c.classList.add('warn'); }
  else if (geo.state === 'unavailable') { c.textContent = 'No GPS'; c.classList.add('warn'); }
  else if (snap?.lat != null) {
    c.textContent = `GPS ±${Math.round(snap.acc)} m${hdg}`;
    c.classList.add(snap.acc <= 10 ? 'ok' : 'warn');
  } else c.textContent = geo.state === 'off' ? 'GPS off' : `GPS…${hdg}`;
  if (document.body.dataset.view === 'viewSettings') renderGeoStatus();
}
geo.addEventListener('change', renderGps);
setInterval(renderGps, 5000); // a fix goes stale with no event

function renderGeoStatus() {
  const s = geo.snapshot();
  const parts = [];
  if (!geoWanted()) parts.push('Off.');
  else if (geo.state === 'denied') parts.push(platform.isIOS
    ? 'Location permission is blocked: allow it in the iPhone Settings app (Privacy & Security › Location Services, for Safari Websites or Bluefy).'
    : 'Location permission is blocked: allow it for this site in Chrome (padlock › Permissions).');
  else if (s?.lat != null) parts.push(`Now: ${s.lat.toFixed(6)}, ${s.lon.toFixed(6)} ±${Math.round(s.acc)} m.`);
  else parts.push(geo.state === 'off' ? 'Starts with the camera.' : 'Waiting for a GPS fix…');
  if (geoWanted() && platform.motionPermission === 'denied') parts.push('Compass blocked: motion access was refused (close and reopen the page to be asked again).');
  else if (geoWanted() && platform.motionPermission === 'prompt') parts.push('Tap anywhere to allow motion and compass.');
  else if (geoWanted() && geo.state !== 'denied') {
    parts.push(s?.heading != null ? `Camera pointing ${Math.round((s.heading + declination() + 360) % 360)}° ${declination() ? 'true' : 'magnetic'}, ${s.pitch >= 0 ? 'up' : 'down'} ${Math.abs(s.pitch).toFixed(0)}°.`
      : geo.state === 'off' ? '' : 'No compass reading yet.');
  }
  $('geoStatus').textContent = parts.join(' ');
}

// ---------- camera ----------
const cam = { stream: null, label: '', w: 0, h: 0, wake: null, autoPicked: false };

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
  // iPhones with two or three back cameras offer a combined camera that swaps lenses as you move closer,
  // which would break the calibration. Switch once to the plain "Back Camera" (the main 1× lens).
  if (platform.isIOS && !deviceId && !cam.autoPicked) {
    cam.autoPicked = true;
    const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const plain = devs.find((d) => d.kind === 'videoinput' && /^back camera$/i.test(d.label));
    if (plain && plain.label !== track.label) {
      cam.stream.getTracks().forEach((t) => t.stop());
      cam.stream = null;
      store.setSetting('camera', plain.deviceId);
      return startCamera();
    }
  }
  const caps = track.getCapabilities?.() || {};
  if (caps.zoom) await track.applyConstraints({ advanced: [{ zoom: 1 }] }).catch(() => {}); // calibration assumes 1x
  cam.label = track.label;
  el.video.srcObject = cam.stream;
  await el.video.play().catch(() => {});
  try { cam.wake = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  if (geoWanted()) geo.start();
  updateDistance();
  placeCrosshair();
}

function stopCamera() {
  cam.stream?.getTracks().forEach((t) => t.stop());
  cam.stream = null;
  el.video.srcObject = null;
  cam.wake?.release().catch(() => {});
  cam.wake = null;
  geo.stop();
  updateDistance();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else if (document.body.dataset.view === 'viewCamera') startCamera();
});

// iOS gives no motion or compass readings until asked from a tap: ask on the first tap anywhere.
document.addEventListener('click', () => {
  if (platform.motionPermission !== 'prompt') return;
  platform.requestMotionPermission().then((r) => {
    if (r === 'denied') toast('Motion and compass access was refused, so the level and camera direction will not work. Close and reopen the page to be asked again.', 8000);
    renderGps();
  });
}, true);
// Stop iOS zooming the whole page when pinching a photo.
document.addEventListener('gesturestart', (e) => e.preventDefault());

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
    laser: laserPixel(laserOffset(), screenAngle(), w, h),
    geo: geoWanted() ? geo.snapshot() : null,
    shapes: [],
  };
  await store.savePhoto(photo);
  el.btnShoot.classList.add('flash');
  setTimeout(() => el.btnShoot.classList.remove('flash'), 200);
  openPhoto(photo);
});

// ---------- laser point and alignment ----------
// The crosshair sits where the laser actually hits, from the stored offset for this camera.
const screenAngle = () => screen.orientation?.angle ?? window.orientation ?? 0;
function currentCamKey() {
  const v = el.video;
  if (!cam.stream || !v.videoWidth) return null;
  return store.camKey(cam.label, Math.max(v.videoWidth, v.videoHeight), Math.min(v.videoWidth, v.videoHeight));
}
function laserOffset() {
  if (align.on) return align.dev;
  const k = currentCamKey();
  const v = k && store.getLaser(k);
  return v ? { x: v.x, y: v.y } : { x: 0, y: 0 };
}
function placeCrosshair() {
  const v = el.video, r = v.getBoundingClientRect();
  let x = r.width / 2, y = r.height / 2;
  if (v.videoWidth && r.width) {
    if (align.on && !align.loaded) loadAlign();
    const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight); // object-fit: contain
    const s = deviceToScreen(laserOffset(), screenAngle());
    const L = Math.max(v.videoWidth, v.videoHeight);
    x += s.x * L * k; y += s.y * L * k;
  }
  el.cross.style.left = `${x}px`;
  el.cross.style.top = `${y}px`;
}
el.video.addEventListener('resize', placeCrosshair);
el.video.addEventListener('loadedmetadata', placeCrosshair);
window.addEventListener('resize', () => { placeCrosshair(); if (align.on) renderAlign(); });
screen.orientation?.addEventListener('change', () => { placeCrosshair(); if (align.on) renderAlign(); });

// Alignment, as in the original Spike app: aim at an edge with open space behind it, pan until the
// reading flips between near and far (the laser is then on the edge), and move the crosshair onto
// the edge with the arrows. A vertical edge in landscape sets one axis, in portrait the other.
// An orientation counts as done only once the reading has flipped near/far there and the arrows were used.
const align = { on: false, loaded: false, dev: { x: 0, y: 0 }, buf: [], lastAt: 0, lastFar: null, adj: {}, flips: {} };
const STEP = 0.0005; // of the long side: below this the offset shows as centre
const orient = () => (Math.abs(screenAngle()) % 180 === 90 ? 'land' : 'port');
const isDone = (o) => !!align.adj[o] && (align.flips[o] || 0) >= 2;

/** One tap moves the crosshair one screen pixel, whatever the camera resolution. */
function stepUnits() {
  const v = el.video, r = v.getBoundingClientRect();
  if (!v.videoWidth || !r.width) return STEP;
  const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
  return 1 / (Math.max(v.videoWidth, v.videoHeight) * k);
}

function enterAlign() {
  Object.assign(align, { on: true, loaded: false, dev: { x: 0, y: 0 }, buf: [], lastAt: 0, lastFar: null, adj: {}, flips: {} });
  document.body.dataset.align = 'on';
  $('align').classList.remove('hidden');
  placeCrosshair();
  renderAlign();
}
function loadAlign() {
  const v = store.getLaser(currentCamKey());
  align.dev = v ? { x: v.x, y: v.y } : { x: 0, y: 0 };
  align.loaded = true;
}
function exitAlign() {
  if (!align.on) return;
  align.on = false;
  delete document.body.dataset.align;
  $('align').classList.add('hidden');
  placeCrosshair();
}

function alignReading(d) {
  align.buf.push(d);
  align.lastAt = Date.now();
  if (align.buf.length > 30) align.buf.shift();
  const st = edgeState(align.buf);
  if (st?.split && d > 0.05 && d < 250) {
    if (align.lastFar != null && st.isFar !== align.lastFar) {
      navigator.vibrate?.(40);
      align.flips[orient()] = (align.flips[orient()] || 0) + 1;
    }
    align.lastFar = st.isFar;
  }
  renderAlign();
}

function nudge(dx, dy, mult) {
  const u = stepUnits() * mult;
  const d = screenToDevice({ x: dx * u, y: dy * u }, screenAngle());
  const clamp = (n) => Math.min(Math.max(n, -0.25), 0.25);
  align.dev = { x: clamp(align.dev.x + d.x), y: clamp(align.dev.y + d.y) };
  align.adj[orient()] = true;
  placeCrosshair();
  renderAlign();
}

function renderAlign() {
  const st = edgeState(align.buf);
  const de = $('alignDist');
  const last = align.buf[align.buf.length - 1];
  de.className = 'align-dist';
  const note = $('alignNote');
  const age = align.lastAt ? (Date.now() - align.lastAt) / 1000 : Infinity;
  note.textContent = '';
  if (spike.state !== 'connected') {
    de.textContent = spike.state === 'connecting' ? 'Connecting…' : 'Not connected';
    note.textContent = 'Tap Connect Spike at the top of the screen.';
  } else if (age > 3) {
    de.textContent = 'Laser off';
    note.textContent = 'Turning the laser on… If it stays off, press the button on the Spike.';
  } else if (!st?.split) {
    de.textContent = `${last.toFixed(2)} m`;
    note.textContent = 'Pan slowly across the edge until it flips to FAR.';
  }
  else { de.textContent = `${st.isFar ? 'FAR' : 'NEAR'} ${last.toFixed(2)} m`; de.classList.add(st.isFar ? 'far' : 'near'); }
  drawStrip(st);

  // Offset relative to the screen, in degrees if this camera is calibrated, else % of the long side.
  const s = deviceToScreen(align.dev, screenAngle());
  const cal = store.getCalibration(currentCamKey() || '');
  const fmt = (n, pos, neg) => {
    if (Math.abs(n) < STEP / 2) return null;
    const v = cal ? `${(Math.atan(Math.abs(n) * 2 * cal.tanHalf) * 180 / Math.PI).toFixed(2)}°` : `${(Math.abs(n) * 100).toFixed(2)}%`;
    return `${v} ${n > 0 ? pos : neg}`;
  };
  const parts = [fmt(s.x, 'right', 'left'), fmt(s.y, 'down', 'up')].filter(Boolean);
  $('alignOffset').textContent = `Crosshair: ${parts.length ? parts.join(', ') : 'centre'} of the image`;

  const landscape = orient() === 'land';
  const dl = isDone('land'), dp = isDone('port');
  $('stepLand').className = `${dl ? 'done' : ''} ${landscape ? 'now' : ''}`;
  $('stepPort').className = `${dp ? 'done' : ''} ${landscape ? '' : 'now'}`;
  $('stepLand').textContent = `Landscape${dl ? ' ✓' : ''}`;
  $('stepPort').textContent = `Portrait${dp ? ' ✓' : ''}`;
  let help;
  if (dl && dp) help = 'Both set. Check: pan slowly across the edge each way. The reading should flip as the crosshair line crosses it. Then Save.';
  else if (landscape ? dl : dp) help = `Done in ${landscape ? 'landscape' : 'portrait'}. Turn the phone to ${landscape ? 'portrait' : 'landscape'} and repeat on the same edge.`;
  else help = `Hold the phone in ${landscape ? 'landscape' : 'portrait'} and aim at a vertical edge with a solid surface at least 1 m behind it. `
    + 'Pan slowly sideways until the reading flickers between NEAR and FAR, hold still, then use ◀ ▶ to put the crosshair line on the edge.';
  $('alignHelp').textContent = help;
}

function drawStrip(st) {
  const c = $('alignStrip'), dpr = window.devicePixelRatio || 1;
  const W = c.clientWidth, H = c.clientHeight;
  if (!W) return;
  if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const vals = align.buf.filter((x) => x > 0.05 && x < 250);
  if (!vals.length) return;
  let lo = st ? st.near : Math.min(...vals), hi = st ? st.far : Math.max(...vals);
  if (hi - lo < 0.2) { const mid = (hi + lo) / 2; lo = mid - 0.1; hi = mid + 0.1; }
  const pad = (hi - lo) * 0.25;
  const y = (v) => H - 4 - ((Math.min(Math.max(v, lo - pad), hi + pad) - (lo - pad)) / (hi - lo + 2 * pad)) * (H - 8);
  if (st?.split) {
    ctx.strokeStyle = '#666'; ctx.setLineDash([3, 3]); ctx.beginPath();
    ctx.moveTo(0, y(st.threshold)); ctx.lineTo(W, y(st.threshold)); ctx.stroke(); ctx.setLineDash([]);
  }
  const n = align.buf.length;
  align.buf.forEach((v, i) => {
    if (!(v > 0.05 && v < 250)) return;
    ctx.fillStyle = !st?.split ? '#ccc' : v >= st.threshold ? '#4da3ff' : '#2ecc71';
    ctx.beginPath(); ctx.arc(W - 4 - (n - 1 - i) * ((W - 8) / 29), y(v), 3, 0, Math.PI * 2); ctx.fill();
  });
}

for (const b of document.querySelectorAll('.dpad button')) {
  let timer = null, count = 0;
  const stop = () => { clearTimeout(timer); timer = null; };
  const tick = () => { count++; nudge(+b.dataset.dx, +b.dataset.dy, count > 25 ? 5 : count > 8 ? 2 : 1); timer = setTimeout(tick, 70); };
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault(); b.setPointerCapture(e.pointerId);
    count = 0; nudge(+b.dataset.dx, +b.dataset.dy, 1);
    timer = setTimeout(tick, 400);
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, stop);
}
setInterval(() => { if (align.on) renderAlign(); }, 1000); // so 'Laser off' appears when the stream stops
$('alignReset').addEventListener('click', () => { align.dev = { x: 0, y: 0 }; align.adj = {}; align.flips = {}; placeCrosshair(); renderAlign(); });
$('alignCancel').addEventListener('click', exitAlign);
$('alignSave').addEventListener('click', () => {
  const key = currentCamKey();
  if (!key) { toast('The camera is not running, so there is nothing to save the alignment against.'); return; }
  const dl = isDone('land'), dp = isDone('port');
  if (!dl && !dp && !confirm('No edge has been lined up yet (the reading has not flipped near/far while you used the arrows). Save the crosshair where it is anyway?')) return;
  const st = edgeState(align.buf);
  store.setLaser(key, { x: align.dev.x, y: align.dev.y, at: Date.now(), d: st?.split ? st.near : null });
  if (!(dl && dp)) toast(`Saved. ${dl ? 'Portrait' : dp ? 'Landscape' : 'Neither orientation'} is still to do.`, 5000);
  else toast('Laser alignment saved.');
  exitAlign();
});

$('btnGallery').addEventListener('click', () => show('viewGallery'));
$('btnSettings').addEventListener('click', () => show('viewSettings'));
for (const b of document.querySelectorAll('[data-go]')) b.addEventListener('click', () => show(b.dataset.go));

// ---------- measure view ----------
const m = {
  photo: null, img: null, shapes: [], selected: null, tool: 'line', undo: [],
  scale: 1, ox: 0, oy: 0, dpr: 1, cssW: 0, cssH: 0,
};

const planeShape = () => planeOf(m.shapes);

/** Camera and surface for the open photo (see photoGeom): null until the camera is calibrated. */
function geom(tanHalf = store.getCalibration(m.photo.camKey)?.tanHalf) {
  return photoGeom(m.photo, m.shapes, tanHalf);
}

/** Short location text for a photo, or '' if none was recorded. */
function geoText(p) {
  const g = p.geo;
  if (!g) return '';
  const parts = [];
  if (g.lat != null) parts.push(`${g.lat.toFixed(6)}, ${g.lon.toFixed(6)} ±${Math.round(g.acc)} m`);
  if (g.heading != null) parts.push(`facing ${Math.round((g.heading + declination() + 360) % 360)}°${declination() ? '' : ' mag'}`);
  return parts.join(' ');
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

function shapeText(shape, g) {
  if (shape.type === 'line') {
    if (shape.pts.length < 2) return null;
    if (!g) return `${Math.round(dist(...shape.pts))} px`;
    const r = measure3D(shape, g.K, g.S);
    return r ? fmtLen(r.length) : '–';
  }
  if (shape.type === 'plane') {
    if (shape.open) return `Plane ${shape.pts.length}/4`;
    const r = g && measure3D(shape, g.K, g.S);
    return r ? `${fmtLen(r.w)} × ${fmtLen(r.h)}` : 'Plane';
  }
  if (shape.pts.length < 3) return null;
  if (!g) return `${shape.pts.length} pts`;
  const r = measure3D(shape, g.K, g.S);
  return r ? `${fmtArea(r.area)} · P ${fmtLen(r.perimeter)}` : '–';
}

/** Where the laser hit when the photo was taken: the distance applies to the surface at this point. */
function drawLaserMark(ctx, p, r) {
  for (const [colour, width] of [['rgba(0,0,0,0.7)', r / 3], ['#ff2d55', r / 6]]) {
    ctx.strokeStyle = colour; ctx.lineWidth = width;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.moveTo(p.x - r * 1.8, p.y); ctx.lineTo(p.x - r * 0.4, p.y); ctx.moveTo(p.x + r * 0.4, p.y); ctx.lineTo(p.x + r * 1.8, p.y);
    ctx.moveTo(p.x, p.y - r * 1.8); ctx.lineTo(p.x, p.y - r * 0.4); ctx.moveTo(p.x, p.y + r * 0.4); ctx.lineTo(p.x, p.y + r * 1.8);
    ctx.stroke();
  }
}

/** Draw shapes in a coordinate space given by map(); sizes in that space's pixels. */
function drawShapes(ctx, map, { lw, r, font }, g) {
  for (const s of m.shapes) {
    const pts = s.pts.map(map);
    const sel = s === m.selected;
    const colour = s.type === 'line' ? '#ffd400' : s.type === 'plane' ? '#4da3ff' : '#2ee6a8';
    const closed = s.type !== 'line' && !s.open;
    if (s.type === 'area' && !s.open && pts.length > 2) {
      ctx.fillStyle = 'rgba(46,230,168,0.18)';
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.fill();
    }
    ctx.setLineDash((s.open && s.type !== 'line') || s.type === 'plane' ? [lw * 3, lw * 2] : []);
    for (const [stroke, width] of [['rgba(0,0,0,0.6)', lw + 2 * (lw / 2.5)], [sel ? '#fff' : colour, lw]]) {
      ctx.strokeStyle = stroke; ctx.lineWidth = width;
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      if (closed) ctx.closePath();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const p of pts) {
      ctx.fillStyle = sel ? '#fff' : colour; ctx.strokeStyle = '#000'; ctx.lineWidth = lw / 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    const text = shapeText(s, g);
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
  const g = geom();
  if (m.photo.laser) drawLaserMark(ctx, toScr(m.photo.laser), 9);
  drawShapes(ctx, toScr, { lw: 2.5, r: 7, font: 14 }, g);
  const loc = geoText(m.photo);
  el.info.innerHTML = `Laser <b>${m.photo.d.toFixed(2)} m</b> ±${(m.photo.sd ?? 0).toFixed(2)} · ${surfaceText(g)}`
    + (loc ? ` · ${loc}` : '')
    + (g ? '' : ' · <span class="warn">Not calibrated: mark something of known size, then More › Calibrate</span>');
}

function surfaceText(g) {
  if (!planeShape()) return 'surface assumed square on (use Plane on a rectangle if it is at an angle)';
  if (!g?.n) return 'plane set: calibrate to use it';
  const a = surfaceAngles(g.n);
  return `surface turned ${Math.abs(a.turn).toFixed(0)}°, tilted ${Math.abs(a.tilt).toFixed(0)}°`;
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
  const valid = open.type === 'line' ? open.pts.length === 2 : open.type === 'plane' ? open.pts.length === 4 : open.pts.length >= 3;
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
    if (open.type === 'plane' && open.pts.length === 4) { open.open = false; m.selected = open; }
  } else {
    if (m.tool === 'plane') m.shapes = m.shapes.filter((x) => x.type !== 'plane'); // one surface per photo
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
  finishOpen();
  const sel = m.selected && !m.selected.open && (m.selected.type === 'line' || m.selected.type === 'plane') ? m.selected : null;
  const shape = sel || planeShape() || [...m.shapes].reverse().find((s) => s.type === 'line' && !s.open);
  if (!shape) { toast('Mark something of known size first: a Plane rectangle (best) or a Line.'); return; }
  let real, predict;
  if (shape.type === 'plane') {
    const txt = prompt('Real size of the Plane rectangle in mm: first side you tapped × second side (e.g. 1025 x 1025):', '');
    const nums = (txt || '').match(/\d+(\.\d+)?/g)?.map(Number) || [];
    if (nums.length < 2 || !(nums[0] > 0 && nums[1] > 0)) return;
    real = [nums[0] / 1000, nums[1] / 1000];
    predict = (t) => { const g = geom(t); const r = g?.n && measure3D(shape, g.K, g.S); return r ? [r.w, r.h] : null; };
  } else {
    const mm = parseFloat(prompt('Real length of the selected line, in millimetres:', ''));
    if (!(mm > 0)) return;
    real = [mm / 1000];
    predict = (t) => { const g = geom(t); const r = measure3D(shape, g.K, g.S); return r ? [r.length] : null; };
  }
  const tanHalf = solveTanHalf(predict, real);
  const fov = tanHalf ? fovDegrees(tanHalf) : NaN;
  if (!(fov >= 20 && fov <= 120)) { toast(`That gives ${Number.isFinite(fov) ? `a ${fov.toFixed(0)}°` : 'no sensible'} field of view. Check the size you entered and the corners.`, 6000); return; }
  store.setCalibration(m.photo.camKey, { tanHalf, fov, at: Date.now(), photo: m.photo.id, mm: real.map((v) => Math.round(v * 1000)).join(' × '), d: m.photo.d, method: shape.type });
  if (shape.type === 'line') {
    toast(`Calibrated: ${fov.toFixed(1)}° across the long side. A Plane rectangle of known size allows for the camera angle and is more accurate.`, 7000);
  } else {
    // One setting cannot make both sides exact when the corner taps disagree; say what it settled on.
    const [w, h] = predict(tanHalf);
    const gap = Math.abs(w / real[0] - h / real[1]) * 100;
    toast(`Calibrated: ${fov.toFixed(1)}°. The rectangle now reads ${fmtLen(w)} × ${fmtLen(h)}, the best one setting can do.`
      + (gap > 1 ? ` The ${gap.toFixed(0)}% gap between the sides comes from the corner taps and the angle: zoom in on each corner, and use a bigger rectangle nearer square on.` : ''), 9000);
  }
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
  const loc = geoText(m.photo);
  const footer = Math.round((loc ? 60 : 36) * k);
  const c = document.createElement('canvas');
  c.width = w; c.height = h + footer;
  const ctx = c.getContext('2d');
  ctx.drawImage(m.img, 0, 0);
  if (m.photo.laser) drawLaserMark(ctx, m.photo.laser, 8 * k);
  const prevSel = m.selected; m.selected = null;
  const g = geom();
  drawShapes(ctx, (p) => p, { lw: 3 * k, r: 6 * k, font: 18 * k }, g);
  m.selected = prevSel;
  ctx.fillStyle = '#1b1f24'; ctx.fillRect(0, h, w, footer);
  ctx.fillStyle = '#fff'; ctx.font = `${16 * k}px system-ui, sans-serif`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  const when = new Date(m.photo.time).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
  const line1 = `${when}  ·  laser ${m.photo.d.toFixed(2)} m  ·  ${planeShape() ? surfaceText(g) : 'flat surface square to camera assumed'}${g ? '' : '  ·  NOT CALIBRATED'}`;
  if (loc) {
    ctx.fillText(line1, 12 * k, h + footer * 0.3);
    ctx.fillText(`camera at ${loc}`, 12 * k, h + footer * 0.72);
  } else ctx.fillText(line1, 12 * k, h + footer / 2);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  await saveFile(blob, `${photoStem(m.photo)}-marked.jpg`, 'image/jpeg');
});

/** Offer a file through the share sheet (Drive, email, …), or download it if sharing is not possible. */
async function saveFile(blob, name, type) {
  const file = new File([blob], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return true; } catch (err) { if (err.name === 'AbortError') return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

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
    b.innerHTML = `<img src="${url}" alt=""><span>${new Date(p.time).toLocaleString('en-AU', { dateStyle: 'short', timeStyle: 'short' })} · ${p.d.toFixed(2)} m · ${p.shapes?.length || 0}${p.geo?.lat != null ? ' · GPS' : ''}</span>`;
    b.addEventListener('click', () => openPhoto(p));
    el.gallery.appendChild(b);
  }
  renderBackupNote(photos);
}

async function renderBackupNote(photos) {
  const parts = [`${photos.length} photo${photos.length === 1 ? '' : 's'}`];
  const est = await navigator.storage?.estimate?.().catch(() => null);
  if (est?.usage) parts.push(`${(est.usage / 1e6).toFixed(0)} MB on this phone`);
  const last = +store.getSetting('lastBackup', 0);
  const since = photos.filter((p) => p.time > last).length;
  parts.push(last ? `last backup ${new Date(last).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })}${since ? `, ${since} new since` : ''}` : 'never backed up');
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  if (!persisted) parts.push('Chrome may clear these if the phone runs short of space');
  $('backupNote').textContent = `${parts.join(' · ')}.`;
  $('backupNote').classList.toggle('warn', photos.length > 0 && (!last || since > 0));
}

const busy = (btn, text) => { const old = btn.textContent; btn.disabled = true; btn.textContent = text; return () => { btn.disabled = false; btn.textContent = old; }; };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

$('btnCsv').addEventListener('click', async () => {
  const photos = await store.listPhotos();
  if (!photos.length) { toast('No photos to export.'); return; }
  const csv = measurementsCsv(photos, { declination: declination() });
  await saveFile(new Blob([csv], { type: 'text/csv' }), `spike-measurements-${today()}.csv`, 'text/csv');
});

$('btnBackup').addEventListener('click', async (e) => {
  const done = busy(e.currentTarget, 'Packing…');
  try {
    const { blob, count } = await buildBackup({ declination: declination() });
    if (!count && !confirm('There are no photos. Back up the calibrations and laser alignment only?')) return;
    const at = Date.now();
    if (await saveFile(blob, `spike-backup-${today()}.zip`, 'application/zip')) {
      store.setSetting('lastBackup', String(at));
      toast(`Backup of ${count} photo${count === 1 ? '' : 's'} (${(blob.size / 1e6).toFixed(0)} MB) handed over. Check it arrived before deleting anything.`, 7000);
    }
  } catch (err) { toast(`Backup failed: ${err.message}`, 8000); } finally { done(); renderGallery(); }
});

$('btnRestore').addEventListener('click', () => $('restoreFile').click());
$('restoreFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const done = busy($('btnRestore'), 'Restoring…');
  try {
    const r = await restoreBackup(f);
    if (r.settings.declination != null && store.getSetting('declination', '') === '' && r.settings.declination !== 0) {
      store.setSetting('declination', String(r.settings.declination));
    }
    toast(`Restored ${r.added} photo${r.added === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} already here)` : ''}`
      + `${r.missing ? `, ${r.missing} missing from the ZIP` : ''}`
      + `${r.calibrations ? `, ${r.calibrations} calibration${r.calibrations === 1 ? '' : 's'}` : ''}`
      + `${r.laser ? `, ${r.laser} laser alignment${r.laser === 1 ? '' : 's'}` : ''}.`, 7000);
  } catch (err) { toast(`Restore failed: ${err.message}`, 8000); } finally { done(); renderGallery(); }
});

// ---------- settings ----------
async function renderSettings() {
  $('geoOn').checked = geoWanted();
  $('declination').value = store.getSetting('declination', '');
  renderGeoStatus();
  renderBattery();
  el.diag.textContent = diagLines.join('\n') || '(no data yet: connect the Spike)';
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const current = store.getSetting('camera', '');
  el.camSelect.innerHTML = '<option value="">Default back camera</option>'
    + devices.map((d, i) => `<option value="${d.deviceId}" ${d.deviceId === current ? 'selected' : ''}>${d.label || `Camera ${i + 1}`}</option>`).join('');
  const cals = store.getCalibrations();
  const keys = Object.keys(cals);
  el.calList.innerHTML = keys.length
    ? keys.map((k) => `<li><b>${k}</b><br>${cals[k].fov.toFixed(1)}° · from ${cals[k].method === 'plane' ? 'rectangle' : 'line'} ${cals[k].mm} mm at ${cals[k].d.toFixed(2)} m · ${new Date(cals[k].at).toLocaleDateString('en-AU')}</li>`).join('')
    : '<li class="muted">None yet.</li>';
  const lasers = store.getLaserAll();
  const lk = Object.keys(lasers);
  el.laserList.innerHTML = lk.length
    ? lk.map((k) => `<li><b>${k}</b><br>offset ${(lasers[k].x * 100).toFixed(2)}%, ${(lasers[k].y * 100).toFixed(2)}% of the long side`
      + `${lasers[k].d ? ` · aligned at ${lasers[k].d.toFixed(1)} m` : ''} · ${new Date(lasers[k].at).toLocaleDateString('en-AU')}</li>`).join('')
    : '<li class="muted">Not aligned: the crosshair is at the image centre.</li>';
}
$('geoOn').addEventListener('change', (e) => { store.setSetting('geo', e.target.checked ? '1' : '0'); renderGps(); renderGeoStatus(); });
$('declination').addEventListener('change', (e) => {
  const v = parseFloat(e.target.value);
  if (e.target.value.trim() !== '' && !(Number.isFinite(v) && Math.abs(v) <= 90)) { toast('Declination is degrees, between -90 and 90 (east positive).'); return; }
  store.setSetting('declination', e.target.value.trim() === '' ? '' : String(v));
  renderGps(); renderGeoStatus();
});
$('btnAlign').addEventListener('click', () => { show('viewCamera'); enterAlign(); });

// ---------- battery ----------
const mins = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
function renderBattery() {
  const v = volts.value();
  const scale = battery.getScale();
  const now = lastPower?.usb ? 'On USB power.' : v == null ? 'No reading yet: connect the Spike.' : `Now ${v.toFixed(2)} V, about ${battery.percent(v)}%.`;
  $('battNow').textContent = `${now} Scale: ${scale
    ? `from a ${mins(scale.from.minutes)} run-down, ${scale.from.startV.toFixed(2)} V to ${scale.from.endV.toFixed(2)} V (${new Date(scale.made).toLocaleDateString('en-AU')}).`
    : 'default straight line, 3.4 V to 4.0 V.'}`;
  const s = battLog.summary();
  let txt = 'No log.';
  if (s) {
    txt = `${s.running ? 'Logging' : 'Stopped'}: ${mins(s.minutes)}, ${s.count} readings`
      + (s.startV != null ? `, ${s.startV.toFixed(2)} V → ${s.lastV.toFixed(2)} V` : '')
      + (s.disconnects ? `, ${s.disconnects} connection drop${s.disconnects === 1 ? '' : 's'}` : '') + '.';
    if (s.running && s.quietMin >= 2) txt += ` No reading for ${mins(s.quietMin)}: if the Spike has switched off, tap Stop.`;
    if (s.running && !s.count) txt += spike.state === 'connected' ? ' Waiting for the first reading…' : ' Connect the Spike to start recording.';
  }
  $('battLogStatus').textContent = txt;
  $('btnBattLog').textContent = s?.running ? 'Stop battery log' : 'Start battery log';
  $('btnBattUse').disabled = !s || s.running || s.count < 10;
  $('btnBattCsv').disabled = !s?.count;
  $('btnBattDefault').disabled = !scale;
}
setInterval(() => { if (document.body.dataset.view === 'viewSettings') renderBattery(); }, 15000);

// Keep the screen on while logging, or the phone sleeps and the Bluetooth link and readings stop.
let battWake = null;
async function holdWake() {
  if (!battLog.running || document.hidden || battWake) return;
  try { battWake = await navigator.wakeLock?.request('screen'); battWake?.addEventListener('release', () => { battWake = null; }); } catch { /* optional */ }
}
document.addEventListener('visibilitychange', holdWake);

$('btnBattLog').addEventListener('click', () => {
  if (battLog.running) {
    if (!confirm('Stop the battery log?')) return;
    battLog.stop();
    battWake?.release().catch(() => {});
  } else {
    if (battLog.log?.samples?.length && !confirm('Start a new log? The current one will be replaced (export it first if you want it).')) return;
    battLog.start();
    battLog.event(spike.state);
    holdWake();
    if (spike.state !== 'connected') toast('Logging. Connect the Spike to start recording readings.');
  }
  renderBattery();
});
$('btnBattCsv').addEventListener('click', () => {
  const d = new Date(battLog.log.started);
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  saveFile(new Blob([battLog.csv()], { type: 'text/csv' }), `spike-battery-log-${stamp}.csv`, 'text/csv');
});
$('btnBattUse').addEventListener('click', () => {
  const s = battLog.summary();
  const scale = battery.scaleFromLog(battLog.log);
  if (!scale) { toast('Not enough readings on battery power to make a scale.'); return; }
  const doubts = [];
  if (s.minutes < 30) doubts.push(`it only ran ${mins(s.minutes)}`);
  if (scale.from.startV < 3.9) doubts.push(`it started at ${scale.from.startV.toFixed(2)} V, so the Spike may not have been fully charged`);
  if (scale.from.endV > 3.6) doubts.push(`it ended at ${scale.from.endV.toFixed(2)} V, so the Spike may not have run flat`);
  if (s.disconnects > 1) doubts.push('the connection dropped during the test, so there may be gaps');
  const msg = doubts.length
    ? `This log may not give a good scale: ${doubts.join('; ')}. Use it anyway?`
    : `Use this ${mins(s.minutes)} run-down (${scale.from.startV.toFixed(2)} V to ${scale.from.endV.toFixed(2)} V) as the battery scale?`;
  if (!confirm(msg)) return;
  battery.setScale(scale);
  toast('Battery scale saved.');
  renderBattery();
});
$('btnBattDefault').addEventListener('click', () => {
  if (!confirm('Go back to the default straight-line scale (3.4 V to 4.0 V)?')) return;
  battery.setScale(null);
  renderBattery();
});
$('btnBattClear').addEventListener('click', () => {
  if (!battLog.log) return;
  if (!confirm('Delete the battery log?')) return;
  battLog.clear();
  battWake?.release().catch(() => {});
  renderBattery();
});
$('btnClearLaser').addEventListener('click', () => {
  if (confirm('Reset the laser alignment for every camera?')) { localStorage.removeItem('spike.laser'); renderSettings(); }
});
el.camSelect.addEventListener('change', () => { store.setSetting('camera', el.camSelect.value); stopCamera(); toast('Camera changed. Calibrate again for this camera.'); });
$('btnClearCal').addEventListener('click', () => {
  if (confirm('Clear all calibrations?')) { localStorage.removeItem('spike.calibration'); renderSettings(); }
});

// ---------- start ----------
if ('serviceWorker' in navigator) {
  // When a new release takes over, reload once so it is used straight away rather than on the next open.
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloading) { reloading = true; location.reload(); }
  });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
// Ask Chrome not to clear photos when space runs low (granted silently once the app is installed).
navigator.storage?.persist?.().catch(() => {});
renderGps();
holdWake(); // a log left running before a reload carries on
if (!platform.hasBluetooth()) toast(platform.noBluetoothMessage(), 8000);
show('viewCamera');
if (location.hostname === 'localhost') window.__test = { openPhoto, store, m, filter, draw, align, alignReading, enterAlign, nudge, spike, cam, placeCrosshair, renderAlign, geo, renderGallery, battLog, battery, volts };
