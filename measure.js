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
