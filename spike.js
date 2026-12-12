// Spike by ikeGPS over Web Bluetooth. Protocol notes: ../PROTOCOL.md
//
// The Spike streams NMEA-style ASCII sentences ($TYPE,f1,f2*CS\r\n) as 20-byte
// notifications on STREAM_CHAR as soon as notifications are on. No command needed.
//   $L,status,metres   laser distance, ~2 Hz (random huge values when there is no target)
//   $B,usb,volts       power (usb 1 = on external power)
//   $C,...             motion sensors (field meanings unconfirmed, not used)
//   $DO / $GO          unknown, ignored

export const SERVICE = '38ec78d6-0000-4c20-a219-0fc9bafc1aff';
export const STREAM_CHAR = '38ec78d6-0002-4c20-a219-0fc9bafc1aff';
export const NAME_CHAR = '38ec78d6-0003-4c20-a219-0fc9bafc1aff';

export function checksumOk(line) {
  if (!line.startsWith('$')) return false;
  const star = line.lastIndexOf('*');
  if (star < 0 || star + 3 > line.length) return false;
  let x = 0;
  for (let i = 1; i < star; i++) x ^= line.charCodeAt(i);
  return x === parseInt(line.slice(star + 1, star + 3), 16);
}

/** Reassembles notification chunks into checked, parsed sentences. */
export class SentenceParser {
  constructor() { this.buf = ''; }

  /** @returns {{type:string, fields:string[], raw:string, ok:boolean}[]} */
  push(text) {
    this.buf += text;
    if (this.buf.length > 4096) this.buf = this.buf.slice(-512); // never grow without bound
    const out = [];
    let nl;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const raw = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!raw) continue;
      const ok = checksumOk(raw);
      const body = raw.slice(1, raw.lastIndexOf('*') >= 0 ? raw.lastIndexOf('*') : raw.length);
      const [type, ...fields] = body.split(',');
      out.push({ type, fields, raw, ok });
    }
    return out;
  }
}

/**
 * Turns the noisy ~2 Hz distance stream into a steady reading.
 * Measured noise: SD 1 to 5 cm at 1 to 2 m. With no target, readings jump randomly over 12 to 760 m.
 * Stable = at least `need` of the last `window` readings lie within tolerance of their median.
 */
export class DistanceFilter {
  constructor({ window = 6, need = 5, maxAgeMs = 4000 } = {}) {
    Object.assign(this, { window, need, maxAgeMs });
    this.readings = [];
  }

  static tolerance(d) { return Math.max(0.15, 0.03 * d); }

  add(d, t = Date.now()) {
    this.readings.push({ d, t });
    if (this.readings.length > this.window) this.readings.shift();
  }

  clear() { this.readings = []; }

  /** @returns {{stable:boolean, value:number|null, sd:number|null, n:number, last:number|null}} */
  state(now = Date.now()) {
    const fresh = this.readings.filter((r) => now - r.t <= this.maxAgeMs && r.d > 0.05 && r.d < 250);
    const last = this.readings.length ? this.readings[this.readings.length - 1].d : null;
    if (fresh.length < this.need) return { stable: false, value: null, sd: null, n: fresh.length, last };
    const sorted = fresh.map((r) => r.d).sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const tol = DistanceFilter.tolerance(med);
    const inl = sorted.filter((d) => Math.abs(d - med) <= tol);
    if (inl.length < this.need) return { stable: false, value: null, sd: null, n: inl.length, last };
    const mean = inl.reduce((a, b) => a + b, 0) / inl.length;
    const sd = Math.sqrt(inl.reduce((a, b) => a + (b - mean) ** 2, 0) / inl.length);
    return { stable: true, value: mean, sd, n: inl.length, last };
  }
}

/**
 * Bluetooth link with keep-alive and automatic reconnection.
 * Events: 'status' {state, detail}, 'distance' {d}, 'power' {usb, volts}, 'sentence' {raw, ok}
 */
/**
 * Near/far split of recent raw readings, for aligning the laser on an edge with open space behind it.
 * Uses the 10th and 90th percentiles so one stray reading does not set the range.
 * Returns null with too few readings, split=false while every reading is on one surface.
 */
export function edgeState(values) {
  const v = values.filter((x) => x > 0.05 && x < 250).sort((a, b) => a - b);
  if (v.length < 4) return null;
  const q = (p) => v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))];
  const near = q(0.1), far = q(0.9);
  const split = far - near >= Math.max(0.3, 0.15 * near);
  const threshold = (near + far) / 2;
  const last = values[values.length - 1];
  return { near, far, split, threshold, last, isFar: split ? last >= threshold : null };
}

export class SpikeLink extends EventTarget {
  constructor() {
    super();
    this.device = null;
    this.parser = new SentenceParser();
    this.decoder = new TextDecoder('ascii');
    this.state = 'disconnected';
    this.wanted = false;
    this.keepTimer = null;
    this.onNotify = (e) => this.handleChunk(e.target.value);
    this.onGone = () => this.handleDisconnect();
  }

  static supported() { return !!(navigator.bluetooth && navigator.bluetooth.requestDevice); }

  setState(state, detail = '') {
    this.state = state;
    this.dispatchEvent(new CustomEvent('status', { detail: { state, detail } }));
  }

  /** Must be called from a user gesture the first time. */
  async choose() {
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [SERVICE] }, { namePrefix: 'Spike' }],
      optionalServices: [SERVICE],
    });
    this.device.addEventListener('gattserverdisconnected', this.onGone);
    this.wanted = true;
    await this.connectLoop();
  }

  async connectLoop() {
    for (let attempt = 1; this.wanted; attempt++) {
      try {
        this.setState('connecting', attempt > 1 ? `attempt ${attempt}` : '');
        const server = await this.device.gatt.connect();
        const svc = await server.getPrimaryService(SERVICE);
        const stream = await svc.getCharacteristic(STREAM_CHAR);
        this.nameChar = await svc.getCharacteristic(NAME_CHAR).catch(() => null);
        stream.addEventListener('characteristicvaluechanged', this.onNotify);
        await stream.startNotifications();
        this.parser = new SentenceParser();
        this.startKeepAlive();
        this.setState('connected', this.device.name || 'Spike');
        return;
      } catch (err) {
        this.setState('connecting', `retrying: ${err.message}`);
        await new Promise((r) => setTimeout(r, Math.min(1000 * attempt, 5000)));
      }
    }
  }

  // A read every 2 s kept the link up for 4 minutes in testing.
  startKeepAlive() {
    clearInterval(this.keepTimer);
    this.keepTimer = setInterval(() => {
      if (this.nameChar && this.device?.gatt.connected) this.nameChar.readValue().catch(() => {});
    }, 2000);
  }

  handleDisconnect() {
    clearInterval(this.keepTimer);
    if (!this.wanted) { this.setState('disconnected'); return; }
    this.setState('connecting', 'link lost, reconnecting');
    this.connectLoop();
  }

  disconnect() {
    this.wanted = false;
    clearInterval(this.keepTimer);
    if (this.device?.gatt.connected) this.device.gatt.disconnect();
    this.setState('disconnected');
  }

  handleChunk(dataView) {
    const text = this.decoder.decode(dataView);
    for (const s of this.parser.push(text)) {
      this.dispatchEvent(new CustomEvent('sentence', { detail: s }));
      if (!s.ok) continue;
      if (s.type === 'L') {
        const d = parseFloat(s.fields[1]);
        if (Number.isFinite(d)) this.dispatchEvent(new CustomEvent('distance', { detail: { d, status: s.fields[0] } }));
      } else if (s.type === 'B') {
        this.dispatchEvent(new CustomEvent('power', { detail: { usb: s.fields[0] === '1', volts: parseFloat(s.fields[1]) } }));
      }
    }
  }
}
