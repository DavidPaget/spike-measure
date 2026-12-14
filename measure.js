// Photo measurement maths. Pinhole camera, flat target square to the camera.
//
// A plane at distance d spans 2·d·tan(hfov/2) metres across the image width W px,
// so every pixel on that plane is s = 2·d·tan(hfov/2) / W metres.
// Calibration inverts this: photograph a known length L spanning p px at distance d,
// then tan(hfov/2) = L·W / (2·d·p).

export function metresPerPixel(d, tanHalfFov, widthPx) {
  return (2 * d * tanHalfFov) / widthPx;
}

export function calibrate({ realLength, pixelLength, distance, widthPx }) {
  if (!(realLength > 0 && pixelLength > 0 && distance > 0 && widthPx > 0)) throw new Error('Calibration needs positive values');
  return (realLength * widthPx) / (2 * distance * pixelLength);
}

export const fovDegrees = (tanHalfFov) => (2 * Math.atan(tanHalfFov) * 180) / Math.PI;

export const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

export function polylineLength(pts, closed = false) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  if (closed && pts.length > 2) s += dist(pts[pts.length - 1], pts[0]);
  return s;
}

export function polygonArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  return Math.abs(a / 2);
}

export function centroid(pts) {
  const n = pts.length || 1;
  return { x: pts.reduce((s, p) => s + p.x, 0) / n, y: pts.reduce((s, p) => s + p.y, 0) / n };
}

/** Real-world size of a shape. Pixel coordinates are in full-resolution image space. */
export function shapeMeasure(shape, scale) {
  if (shape.type === 'line') return { length: polylineLength(shape.pts) * scale };
  return {
    perimeter: polylineLength(shape.pts, true) * scale,
    area: shape.pts.length > 2 ? polygonArea(shape.pts) * scale * scale : 0,
  };
}

export function fmtLen(m) {
  if (!Number.isFinite(m)) return '–';
  return m < 1 ? `${Math.round(m * 1000)} mm` : `${m.toFixed(2)} m`;
}

export function fmtArea(m2) {
  if (!Number.isFinite(m2)) return '–';
  return m2 < 1 ? `${(m2 * 1e4).toFixed(0)} cm²` : `${m2.toFixed(2)} m²`;
}

// Laser alignment. The laser does not hit the exact image centre, so its point is stored as an offset
// from the centre in units of the image's long side (y down), in the phone's natural portrait frame.
// The camera image is shown upright whichever way the phone is held, so on screen that offset turns
// with the phone. screen.orientation.angle is 90 for landscape-primary (top of the phone to the left):
// the phone's +x then points up the screen and its +y points right.
export function deviceToScreen(v, angle) {
  switch (((angle % 360) + 360) % 360) {
    case 90: return { x: v.y, y: -v.x };
    case 180: return { x: -v.x, y: -v.y };
    case 270: return { x: -v.y, y: v.x };
    default: return { x: v.x, y: v.y };
  }
}
export const screenToDevice = (v, angle) => deviceToScreen(v, -angle);

/** Pixel position of the laser point in an image w×h px shown upright at screen angle `angle`. */
export function laserPixel(offset, angle, w, h) {
  const s = deviceToScreen(offset, angle);
  const L = Math.max(w, h);
  return { x: w / 2 + s.x * L, y: h / 2 + s.y * L };
}

// ---------- Perspective ----------
// Pinhole camera: focal length f px from the calibrated field of view, principal point at the image centre.
// A ray through image point p is ((x-cx)/f, (y-cy)/f, 1). The laser gives one 3D point; the surface's
// orientation comes from a rectangle tapped on it (its two pairs of sides meet at vanishing points, and
// the directions to those points lie in the plane). With no rectangle the surface is taken as square on.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const n = norm(a); return [a[0] / n, a[1] / n, a[2] / n]; };

export function camera(w, h, tanHalf) {
  return { f: Math.max(w, h) / 2 / tanHalf, cx: w / 2, cy: h / 2 };
}
export const ray = (p, K) => [(p.x - K.cx) / K.f, (p.y - K.cy) / K.f, 1];

/** Unit normal of the plane holding the quadrilateral's 3D rectangle, or null if it is degenerate. */
export function normalFromQuad(q, K) {
  const h = (p) => [p.x, p.y, 1];
  const vp = (a, b, c, d) => cross(cross(h(a), h(b)), cross(h(c), h(d))); // where line ab meets line cd
  const dir = (v) => [(v[0] - K.cx * v[2]) / K.f, (v[1] - K.cy * v[2]) / K.f, v[2]];
  const d1 = dir(vp(q[0], q[1], q[3], q[2]));
  const d2 = dir(vp(q[1], q[2], q[0], q[3]));
  const n = cross(d1, d2);
  if (!(norm(n) > 0) || !Number.isFinite(norm(n))) return null;
  const u = unit(n);
  return u[2] < 0 ? [-u[0], -u[1], -u[2]] : u;
}

/** The surface: normal n (default square on), through the laser point at distance d along its ray. */
export function surface(K, laserPx, d, n = [0, 0, 1]) {
  const P = unit(ray(laserPx, K)).map((c) => c * d);
  return { n, c: dot(n, P) };
}

export function toPlane(p, K, S) {
  const r = ray(p, K);
  const den = dot(S.n, r);
  if (!(den > 1e-9)) return null; // ray parallel to or away from the surface
  const t = S.c / den;
  return [r[0] * t, r[1] * t, r[2] * t];
}

/** Angle in degrees at b between the arms b→a and b→c; works for 2D {x,y} and 3D [x,y,z] points. */
export function angleAt(a, b, c) {
  const v = (p) => (Array.isArray(p) ? p : [p.x, p.y, 0]);
  const u = sub(v(a), v(b)), w = sub(v(c), v(b));
  const k = norm(u) * norm(w);
  return k > 0 ? (Math.acos(Math.min(1, Math.max(-1, dot(u, w) / k))) * 180) / Math.PI : NaN;
}

/**
 * Real lengths/areas on the surface. Pixel coordinates are in full-resolution image space.
 * Shapes: line (2 points), path (open polyline), area (closed polygon), plane (4-corner rectangle),
 * angle (3 points: arm end, vertex, arm end).
 */
export function measure3D(shape, K, S) {
  const X = shape.pts.map((p) => toPlane(p, K, S));
  if (X.some((x) => !x)) return null;
  const seg = (i, j) => norm(sub(X[j], X[i]));
  let len = 0;
  for (let i = 1; i < X.length; i++) len += seg(i - 1, i);
  if (shape.type === 'line' || shape.type === 'path') return { length: len };
  if (shape.type === 'angle') return X.length === 3 ? { angle: angleAt(X[0], X[1], X[2]), a: seg(1, 0), b: seg(1, 2) } : null;
  const closed = len + (X.length > 2 ? seg(X.length - 1, 0) : 0);
  let a = [0, 0, 0];
  for (let i = 0; i < X.length; i++) a = a.map((v, k) => v + cross(X[i], X[(i + 1) % X.length])[k]);
  const out = { perimeter: closed, area: X.length > 2 ? norm(a) / 2 : 0 };
  if (X.length === 4) { out.w = (seg(0, 1) + seg(3, 2)) / 2; out.h = (seg(1, 2) + seg(0, 3)) / 2; }
  return out;
}

/** The photo's Plane rectangle, if it has a finished one. */
export const planeOf = (shapes) => shapes.find((s) => s.type === 'plane' && !s.open && s.pts.length === 4) || null;

/**
 * Camera and surface for a photo: null until the camera is calibrated. The surface goes through the
 * laser point; its angle comes from the Plane rectangle if there is one, otherwise square on.
 */
export function photoGeom(photo, shapes, tanHalf) {
  if (!tanHalf) return null;
  const K = camera(photo.w, photo.h, tanHalf);
  const ref = planeOf(shapes);
  const n = ref ? normalFromQuad(ref.pts, K) : null;
  const laser = photo.laser || { x: photo.w / 2, y: photo.h / 2 };
  return { K, n, S: surface(K, laser, photo.d, n || undefined) };
}

/** Turn and tilt of the surface away from square on, in degrees (positive: right side / bottom further away). */
export function surfaceAngles(n) {
  const deg = (r) => (r * 180) / Math.PI;
  return { turn: deg(Math.atan2(-n[0], n[2])), tilt: deg(Math.atan2(-n[1], n[2])) };
}

/**
 * Find tan(hfov/2) that makes `predict(tanHalf)` best match the real sizes. predict returns an array of
 * measured lengths, real is the matching array. Lengths scale almost linearly with tanHalf, so a coarse
 * scan then golden-section refinement over 20°-130° field of view is robust.
 */
export function solveTanHalf(predict, real) {
  const err = (t) => {
    const m = predict(t);
    if (!m || m.some((v) => !Number.isFinite(v) || v <= 0)) return Infinity;
    return m.reduce((s, v, i) => s + Math.log(v / real[i]) ** 2, 0);
  };
  const lo = Math.tan((20 * Math.PI) / 360), hi = Math.tan((130 * Math.PI) / 360);
  let best = lo, be = Infinity;
  for (let i = 0; i <= 400; i++) {
    const t = lo + ((hi - lo) * i) / 400;
    const e = err(t);
    if (e < be) { be = e; best = t; }
  }
  let a = Math.max(lo, best - (hi - lo) / 400), b = Math.min(hi, best + (hi - lo) / 400);
  const g = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 60; i++) {
    const c = b - g * (b - a), d = a + g * (b - a);
    if (err(c) < err(d)) b = d; else a = c;
  }
  const t = (a + b) / 2;
  return Number.isFinite(err(t)) ? t : null;
}
