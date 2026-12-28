// Shared state and the home-place data bundle.
import { loadSettings, saveSettings, distKm } from './util.js';
import * as api from './api.js';
import { prep, terrainKind } from './rules.js';

export const state = {
  settings: loadSettings(),
  here: null,       // bundle for the place shown on Today
  listeners: new Set(),
};
export function setSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  saveSettings(state.settings);
}
export function onData(fn) { state.listeners.add(fn); }
function emit() { state.listeners.forEach(fn => { try { fn(state.here); } catch (e) { console.error(e); } }); }

// Load everything for one place: forecast, air, normals, terrain, coast. Pieces fill in as they arrive.
export async function loadBundle(lat, lon, name, { force = false } = {}) {
  const exact = [lat, lon];
  // Data services get the position to about 100 m; the dot on the map uses the exact fix.
  lat = Math.round(lat * 1000) / 1000; lon = Math.round(lon * 1000) / 1000;
  const fc = await api.forecast(lat, lon, { maxAge: force ? 0 : 15 * 60e3 });
  const b = { lat: exact[0], lon: exact[1], name, fc, ctx: prep(fc), aq: null, normals: null, coast: null, terrain: null };
  const keys = state.settings.keys || {};
  const [aq, normals, coast, tr, mm, wq] = await Promise.allSettled([
    api.airQuality(lat, lon), api.climate(lat, lon), api.coastDistance(lat, lon), api.terrain(lat, lon),
    keys.mmUser && keys.mmPass ? api.meteomatics(keys.mmUser, keys.mmPass, [[lat, lon]], 6) : null,
    keys.waqi ? api.waqiNearest(keys.waqi, lat, lon) : null
  ]);
  b.aq = aq.value || null; b.normals = normals.value || null; b.coast = coast.value || null;
  b.mm = mm.value?.[0] || null;
  b.waqi = wq.value && (wq.value.km == null || wq.value.km <= 15) ? wq.value : null; // a monitor far away says little about here
  b.terrain = terrainKind(tr.value || null);
  b.ctx = prep(fc, { coast: b.coast, terrain: b.terrain });
  return b;
}

// Precise position for Today (same GPS fix the Analyse screen uses). Falls back to home.
async function gpsFix() {
  if (!navigator.geolocation || state.settings.followGps === false) return null;
  try { const p = await navigator.permissions?.query({ name: 'geolocation' }); if (p && p.state === 'denied') return null; } catch {}
  return new Promise(res => navigator.geolocation.getCurrentPosition(
    p => res({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }),
    () => res(null), { enableHighAccuracy: true, timeout: 12000, maximumAge: 2 * 60e3 }));
}

export async function refreshHome({ force = false } = {}) {
  const h = state.settings.home; if (!h) return null;
  const fix = await gpsFix();
  let here;
  if (fix) {
    const nearHome = distKm(fix.lat, fix.lon, h.lat, h.lon) < 1;
    const name = nearHome ? h.name : await api.placeName(fix.lat, fix.lon);
    here = await loadBundle(fix.lat, fix.lon, name, { force });
    here.gps = fix;
  } else here = await loadBundle(h.lat, h.lon, h.name, { force });
  state.here = here;
  // Garden and "Compared with home" always use the home place
  state.homeB = distKm(here.lat, here.lon, h.lat, h.lon) < 3 ? here : await loadBundle(h.lat, h.lon, h.name, { force }).catch(() => here);
  emit();
  return state.here;
}
export function notifyListeners() { emit(); }
