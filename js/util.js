// Small helpers shared across the app.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const round = (v, d = 0) => v == null || isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d;
export const mean = arr => { const a = arr.filter(v => v != null && !isNaN(v)); return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null; };
export const sum = arr => arr.filter(v => v != null && !isNaN(v)).reduce((s, v) => s + v, 0);
export const minOf = arr => { const a = arr.filter(v => v != null && !isNaN(v)); return a.length ? Math.min(...a) : null; };
export const maxOf = arr => { const a = arr.filter(v => v != null && !isNaN(v)); return a.length ? Math.max(...a) : null; };

// Settings stored only on this device.
const KEY = 'wx.settings.v1';
export const defaults = {
  home: null, // {name, lat, lon}
  units: { temp: 'C', wind: 'kmh' },
  alertLevel: 'normal', // fewer | normal | more
  followGps: true,
  notify: false,
  stormWatch: true,
  keys: {}, // your own data-source logins (Meteomatics, WAQI), kept only on this phone
  zones: {
    terrace: { name: 'Covered terrace', covered: true, open: { N: true, E: true, S: false, W: false }, sunFrom: 7, sunTo: 11 },
    ground: { name: 'Open ground', covered: false, open: { N: false, E: true, S: true, W: true }, sunFrom: 8, sunTo: 14 }
  }
};
export function loadSettings() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); return s ? { ...defaults, ...s, units: { ...defaults.units, ...s.units }, zones: { ...defaults.zones, ...s.zones } } : structuredClone(defaults); }
  catch { return structuredClone(defaults); }
}
export function saveSettings(s) { localStorage.setItem(KEY, JSON.stringify(s)); }

export function cacheGet(key, maxAgeMs) {
  try {
    const raw = localStorage.getItem('wx.c.' + key); if (!raw) return null;
    const { t, v } = JSON.parse(raw);
    if (maxAgeMs && Date.now() - t > maxAgeMs) return null;
    return v;
  } catch { return null; }
}
export function cacheSet(key, v) {
  try { localStorage.setItem('wx.c.' + key, JSON.stringify({ t: Date.now(), v })); }
  catch { // storage full: drop old cache entries and retry once
    Object.keys(localStorage).filter(k => k.startsWith('wx.c.')).forEach(k => localStorage.removeItem(k));
    try { localStorage.setItem('wx.c.' + key, JSON.stringify({ t: Date.now(), v })); } catch {}
  }
}

// Units
export function fmtTemp(c, s, withUnit = false) {
  if (c == null) return '–';
  const v = s?.units?.temp === 'F' ? c * 9 / 5 + 32 : c;
  return Math.round(v) + (withUnit ? '°' : '');
}
export const tempDelta = (d, s) => s?.units?.temp === 'F' ? d * 9 / 5 : d;
export function fmtWind(kmh, s) {
  if (kmh == null) return '–';
  return s?.units?.wind === 'ms' ? round(kmh / 3.6, 1) : Math.round(kmh);
}
export const windUnit = s => s?.units?.wind === 'ms' ? 'm/s' : 'km/h';

export const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = deg => deg == null ? '' : COMPASS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
export const compass8 = deg => deg == null ? '' : ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
export const angDiff = (a, b) => { const d = Math.abs(((a - b) % 360 + 540) % 360 - 180); return d; };

// Time helpers. Open-Meteo returns local ISO strings ("2026-12-27T14:00") with utc_offset_seconds.
export function parseLocal(iso) { // returns a "wall clock" Date in UTC fields
  const [d, t = '00:00'] = iso.split('T');
  const [Y, M, D] = d.split('-').map(Number); const [hh, mm] = t.split(':').map(Number);
  return new Date(Date.UTC(Y, M - 1, D, hh, mm));
}
export function fmtTime(iso) {
  const dt = typeof iso === 'string' ? parseLocal(iso) : iso;
  let hh = dt.getUTCHours(); const mm = dt.getUTCMinutes();
  const ap = hh >= 12 ? 'pm' : 'am'; hh = hh % 12 || 12;
  return mm ? `${hh}:${String(mm).padStart(2, '0')} ${ap}` : `${hh} ${ap}`;
}
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDay(isoDate) { const d = parseLocal(isoDate); return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; }
export function localNowIso(offsetSec) {
  const d = new Date(Date.now() + offsetSec * 1000);
  return d.toISOString().slice(0, 16);
}
export const dateOf = iso => iso.slice(0, 10);
export const hourOf = iso => Number(iso.slice(11, 13));

// Haversine distance in km
export function distKm(lat1, lon1, lat2, lon2) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
export function bearing(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

// Wet-bulb temperature (Stull 2011), °C
export function wetBulb(T, RH) {
  if (T == null || RH == null) return null;
  return T * Math.atan(0.151977 * Math.sqrt(RH + 8.313659)) + Math.atan(T + RH) - Math.atan(RH - 1.676331)
    + 0.00391838 * RH ** 1.5 * Math.atan(0.023101 * RH) - 4.686035;
}

export function toast(msg, ms = 3500) {
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 400); }, ms);
}
