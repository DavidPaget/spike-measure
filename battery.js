// Spike battery: an approximate charge level from the voltage the Spike reports ($B sentences), and a
// log of that voltage over a full run-down, from which a better scale for this Spike can be made.
//
// The voltage sags while the laser runs, so 4.0 V with the laser on is about full (tested 13 Dec 2026).
// The cut-off is not known: the laser still worked at 3.4 V. Until a run-down log has been saved as the
// scale, the level is a straight line from 3.4 V (0%) to 4.0 V (100%), which is only a rough guide:
// lithium cells hold a fairly flat voltage through the middle of their charge, then fall away.

export const DEFAULT_FULL = 4.0;
export const DEFAULT_EMPTY = 3.4;
const SCALE_KEY = 'spike.batteryScale';
const LOG_KEY = 'spike.batteryLog';

/** Median of the last few readings, so the level does not flicker. */
export class VoltSmoother {
  constructor(size = 9) { this.size = size; this.v = []; }
  add(volts) {
    if (!(volts > 2 && volts < 5)) return this.value();
    this.v.push(volts);
    if (this.v.length > this.size) this.v.shift();
    return this.value();
  }
  clear() { this.v = []; }
  value() {
    if (!this.v.length) return null;
    const s = [...this.v].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  }
}

// ---------- scale ----------

/** The saved scale: { table: [[pct, volts], ...] from 100 down to 0, from, made } or null for the default. */
export function getScale() {
  try { return JSON.parse(localStorage.getItem(SCALE_KEY)) || null; } catch { return null; }
}
export function setScale(scale) {
  if (scale) localStorage.setItem(SCALE_KEY, JSON.stringify(scale)); else localStorage.removeItem(SCALE_KEY);
}

/** Approximate charge left, 0-100, from the voltage with the laser on. */
export function percent(volts, scale = getScale()) {
  if (!(volts > 0)) return null;
  const t = scale?.table;
  if (!t?.length) {
    return Math.round(Math.min(100, Math.max(0, ((volts - DEFAULT_EMPTY) / (DEFAULT_FULL - DEFAULT_EMPTY)) * 100)));
  }
  // table: volts fall as pct falls. Interpolate between the two rows either side of this voltage.
  if (volts >= t[0][1]) return 100;
  if (volts <= t[t.length - 1][1]) return 0;
  for (let i = 1; i < t.length; i++) {
    const [p1, v1] = t[i - 1], [p2, v2] = t[i];
    if (volts <= v1 && volts >= v2) return Math.round(v1 === v2 ? p2 : p2 + ((volts - v2) / (v1 - v2)) * (p1 - p2));
  }
  return null;
}

/**
 * Build a scale from a run-down log: the charge left at each moment is the share of the run still to come.
 * Voltage is noisy, so take the median in each 5% step of the run and keep it from rising as the run goes on.
 * @returns {{table:number[][], from:object}|null}
 */
export function scaleFromLog(log) {
  const s = (log?.samples || []).filter((x) => !x.usb);
  if (s.length < 10) return null;
  const t0 = s[0].t, T = s[s.length - 1].t - t0;
  if (!(T > 0)) return null;
  const table = [];
  for (let pct = 100; pct >= 0; pct -= 5) {
    const tc = t0 + (1 - pct / 100) * T, half = 0.025 * T;
    const near = s.filter((x) => Math.abs(x.t - tc) <= half).map((x) => x.v).sort((a, b) => a - b);
    if (!near.length) continue;
    let v = near[Math.floor(near.length / 2)];
    if (table.length) v = Math.min(v, table[table.length - 1][1]);
    table.push([pct, Math.round(v * 1000) / 1000]);
  }
  if (table.length < 3) return null;
  return { table, from: { start: t0, minutes: Math.round(T / 60000), startV: s[0].v, endV: s[s.length - 1].v }, made: Date.now() };
}

// ---------- run-down log ----------

/**
 * Records the battery voltage every `every` ms (median of the readings in that time) while running,
 * plus connection changes. Saved after every sample so it survives the page reloading.
 * log: { running, started, stopped, samples: [{t, v, usb, n}], events: [{t, ev}] }
 */
export class BatteryLog {
  constructor(every = 10000) {
    this.every = every;
    this.window = [];
    this.windowStart = 0;
    this.log = this.load();
  }

  load() {
    try { return JSON.parse(localStorage.getItem(LOG_KEY)) || null; } catch { return null; }
  }
  save() {
    try { localStorage.setItem(LOG_KEY, JSON.stringify(this.log)); } catch { /* storage full: keep in memory */ }
  }

  get running() { return !!this.log?.running; }

  start(now = Date.now()) {
    this.log = { running: true, started: now, stopped: null, samples: [], events: [] };
    this.window = [];
    this.windowStart = 0;
    this.save();
  }

  stop(now = Date.now()) {
    if (!this.log) return;
    this.flush(now);
    this.log.running = false;
    this.log.stopped = now;
    this.save();
  }

  clear() { this.log = null; localStorage.removeItem(LOG_KEY); }

  add(volts, usb, now = Date.now()) {
    if (!this.running || !(volts > 2 && volts < 5)) return;
    if (!this.windowStart) this.windowStart = now;
    this.window.push({ v: volts, usb, t: now });
    if (now - this.windowStart >= this.every) this.flush(now);
  }

  /** Save the median of the readings so far as one sample, timed at the last of them. */
  flush(now = Date.now()) {
    this.windowStart = now;
    if (!this.window.length) return;
    const v = this.window.map((x) => x.v).sort((a, b) => a - b);
    this.log.samples.push({
      t: this.window[this.window.length - 1].t, v: Math.round(v[Math.floor(v.length / 2)] * 1000) / 1000,
      usb: this.window.some((x) => x.usb), n: this.window.length,
    });
    this.window = [];
    this.save();
  }

  event(ev, now = Date.now()) {
    if (!this.running) return;
    const last = this.log.events[this.log.events.length - 1];
    if (last?.ev === ev) return;
    this.log.events.push({ t: now, ev });
    this.save();
  }

  summary(now = Date.now()) {
    const l = this.log;
    if (!l) return null;
    const s = l.samples;
    const first = s[0], last = s[s.length - 1];
    return {
      running: l.running, started: l.started, stopped: l.stopped, count: s.length,
      minutes: Math.round(((last?.t ?? l.started) - l.started) / 60000),
      startV: first?.v ?? null, lastV: last?.v ?? null, lastAt: last?.t ?? null,
      quietMin: last ? Math.round((now - last.t) / 60000) : null,
      usbSeen: s.some((x) => x.usb),
      // Only drops between the first and last reading: before, the Spike was not yet connected; after, it ran out.
      disconnects: first ? l.events.filter((e) => (e.ev === 'disconnected' || e.ev === 'connecting') && e.t > first.t && e.t < last.t).length : 0,
    };
  }

  csv() {
    const l = this.log;
    if (!l) return '';
    const rows = ['time_local,minutes_from_start,volts,on_usb,readings,event'];
    const stamp = (t) => new Date(t).toLocaleString('en-AU', { hour12: false });
    const all = [...l.samples.map((x) => ({ ...x, kind: 's' })), ...l.events.map((e) => ({ ...e, kind: 'e' }))].sort((a, b) => a.t - b.t);
    for (const x of all) {
      const min = ((x.t - l.started) / 60000).toFixed(2);
      rows.push(x.kind === 's'
        ? `"${stamp(x.t)}",${min},${x.v.toFixed(3)},${x.usb ? 1 : 0},${x.n},`
        : `"${stamp(x.t)}",${min},,,,${x.ev}`);
    }
    return `﻿${rows.join('\r\n')}\r\n`;
  }
}
