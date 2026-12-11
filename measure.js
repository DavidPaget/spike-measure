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
