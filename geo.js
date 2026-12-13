// Phone position and camera direction, recorded with each photo.
//
// Position comes from the Geolocation API (GPS). Direction comes from 'deviceorientationabsolute' on Android,
// or 'deviceorientation' plus webkitCompassHeading on iPhone (see iosAbsoluteAlpha). Both are MAGNETIC north. Add the local magnetic declination for true
// north: about -1° in Perth, +12° in Sydney (Geoscience Australia publishes a calculator).
// The phone compass is easily thrown by steel and vehicles, and needs a figure-of-eight to calibrate.

const R_EARTH = 6371008.8; // mean radius, metres
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/**
 * Direction the back camera points, from W3C device orientation angles (degrees, Z-X'-Y'' intrinsic).
 * heading: degrees clockwise from north (0-360), in the same north the alpha angle uses.
 * pitch: degrees above the horizon (negative: pointing down).
 * Works whichever way the phone is held, because it follows the camera axis, not the screen.
 */
export function cameraDirection(alpha, beta, gamma) {
  const [a, b, g] = [rad(alpha), rad(beta), rad(gamma)];
  // The device z axis (out of the screen) in earth coordinates (east, north, up); the camera looks along -z.
  const e = -(Math.cos(a) * Math.sin(g) + Math.sin(a) * Math.sin(b) * Math.cos(g));
  const n = Math.cos(a) * Math.sin(b) * Math.cos(g) - Math.sin(a) * Math.sin(g);
  const u = -Math.cos(b) * Math.cos(g);
  const h = Math.hypot(e, n);
  return { heading: h < 1e-6 ? null : (deg(Math.atan2(e, n)) + 360) % 360, pitch: deg(Math.asin(Math.max(-1, Math.min(1, u)))) };
}

/**
 * iOS gives alpha from an arbitrary starting direction, and the compass separately as webkitCompassHeading.
 * That heading follows the top of the phone while it is nearer flat, and the back camera while it is nearer
 * upright, as the Compass app does. Comparing it with the same axis worked out from the relative angles gives
 * the turn between the two, so alpha can be referenced to magnetic north and the rest works as on Android.
 * ASSUMPTION, still to be checked on an iPhone against a known bearing: the switch between the axes is at 45°.
 */
export function iosAbsoluteAlpha(alpha, beta, gamma, compass) {
  const cam = cameraDirection(alpha, beta, gamma);
  let ref;
  if (cam.heading != null && Math.abs(cam.pitch) < 45) ref = cam.heading;
  else {
    const [a, b] = [rad(alpha), rad(beta)];
    ref = (deg(Math.atan2(-Math.cos(b) * Math.sin(a), Math.cos(a) * Math.cos(b))) + 360) % 360; // top of the phone
  }
  const offset = compass - ref; // add to a relative heading to get magnetic; alpha turns the other way
  return (((alpha - offset) % 360) + 360) % 360;
}

/** The point `metres` away along `bearing` (degrees from true north) on a sphere. */
export function destination(lat, lon, bearing, metres) {
  const d = metres / R_EARTH, t = rad(bearing), p1 = rad(lat), l1 = rad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: deg(p2), lon: ((deg(l2) + 540) % 360) - 180 };
}

/**
 * Approximate position of the laser target: the laser distance along the camera direction from the phone.
 * Needs a GPS fix and a compass heading. Its error is the GPS error plus distance × compass error
 * (5° of compass error is about 0.9 m at 10 m).
 * @returns {{lat:number, lon:number, horiz:number, rise:number}|null}
 */
export function targetPosition(geo, d, declination = 0) {
  if (!geo || geo.lat == null || geo.heading == null || !(d > 0)) return null;
  const p = rad(geo.pitch ?? 0);
  const horiz = d * Math.cos(p);
  return { ...destination(geo.lat, geo.lon, (geo.heading + declination + 360) % 360, horiz), horiz, rise: d * Math.sin(p) };
}

/** A fix older than this is not recorded with a photo. */
export const MAX_FIX_AGE_MS = 30000;

/**
 * Watches GPS and compass while running. Events: 'change' (no detail).
 * state: 'off' | 'waiting' | 'ok' | 'denied' | 'unavailable'
 */
export class GeoTracker extends EventTarget {
  constructor() {
    super();
    this.state = 'off';
    this.fix = null; // { lat, lon, acc, alt, altAcc, at }
    this.dir = null; // { heading, pitch, acc, at }
    this.watchId = null;
    this.sm = null; // smoothed camera axis
    this.absolute = 'ondeviceorientationabsolute' in window;
    this.onOrient = (e) => this.handleOrientation(e);
  }

  static supported() { return 'geolocation' in navigator; }

  emit() { this.dispatchEvent(new Event('change')); }

  start() {
    if (this.watchId != null) return;
    if (!GeoTracker.supported()) { this.state = 'unavailable'; this.emit(); return; }
    this.state = this.fix ? 'ok' : 'waiting';
    this.watchId = navigator.geolocation.watchPosition(
      (p) => {
        const c = p.coords;
        this.fix = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, alt: c.altitude, altAcc: c.altitudeAccuracy, at: p.timestamp };
        this.state = 'ok';
        this.emit();
      },
      (err) => {
        this.state = err.code === err.PERMISSION_DENIED ? 'denied' : this.fix ? 'ok' : 'waiting';
        if (err.code === err.PERMISSION_DENIED) this.stop(true);
        this.emit();
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 },
    );
    window.addEventListener(this.absolute ? 'deviceorientationabsolute' : 'deviceorientation', this.onOrient);
    this.emit();
  }

  stop(keepState = false) {
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    window.removeEventListener('deviceorientationabsolute', this.onOrient);
    window.removeEventListener('deviceorientation', this.onOrient);
    this.sm = null;
    if (!keepState) this.state = 'off';
    this.emit();
  }

  handleOrientation(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    let alpha = e.alpha, acc = null;
    if (!this.absolute && !e.absolute) {
      // iPhone: relative alpha plus a separate compass reading. Without a compass there is no north.
      if (e.webkitCompassHeading == null || !(e.webkitCompassAccuracy >= 0)) return;
      alpha = iosAbsoluteAlpha(e.alpha, e.beta, e.gamma, e.webkitCompassHeading);
      acc = e.webkitCompassAccuracy;
    }
    // Smooth the camera axis as a vector, so the heading does not jitter or jump across 0°/360°.
    const a = rad(alpha), b = rad(e.beta), g = rad(e.gamma);
    const v = [
      -(Math.cos(a) * Math.sin(g) + Math.sin(a) * Math.sin(b) * Math.cos(g)),
      Math.cos(a) * Math.sin(b) * Math.cos(g) - Math.sin(a) * Math.sin(g),
      -Math.cos(b) * Math.cos(g),
    ];
    const k = 0.15;
    this.sm = this.sm ? this.sm.map((s, i) => s + k * (v[i] - s)) : v;
    const [x, y, z] = this.sm;
    const h = Math.hypot(x, y);
    const prev = this.dir?.heading;
    this.dir = {
      heading: h < 1e-3 ? null : (deg(Math.atan2(x, y)) + 360) % 360,
      pitch: deg(Math.atan2(z, h)),
      acc,
      at: Date.now(),
    };
    if (prev == null || this.dir.heading == null || Math.abs(this.dir.heading - prev) > 0.5) this.emit();
  }

  /** What to store with a photo, or null if there is nothing fresh. */
  snapshot(now = Date.now()) {
    const fix = this.fix && now - this.fix.at <= MAX_FIX_AGE_MS ? this.fix : null;
    const dir = this.dir && now - this.dir.at <= 2000 ? this.dir : null;
    if (!fix && !dir) return null;
    return {
      lat: fix?.lat ?? null, lon: fix?.lon ?? null, acc: fix?.acc ?? null,
      alt: fix?.alt ?? null, altAcc: fix?.altAcc ?? null, fixAge: fix ? Math.round((now - fix.at) / 1000) : null,
      heading: dir?.heading ?? null, pitch: dir?.pitch ?? null, headingAcc: dir?.acc ?? null, north: 'magnetic',
    };
  }
}
