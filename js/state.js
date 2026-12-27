// Shared state and the home-place data bundle.
import { loadSettings, saveSettings } from './util.js';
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
  const fc = await api.forecast(lat, lon, { maxAge: force ? 0 : 15 * 60e3 });
  const b = { lat, lon, name, fc, ctx: prep(fc), aq: null, normals: null, coast: null, terrain: null };
  const [aq, normals, coast, tr] = await Promise.allSettled([
    api.airQuality(lat, lon), api.climate(lat, lon), api.coastDistance(lat, lon), api.terrain(lat, lon)
  ]);
  b.aq = aq.value || null; b.normals = normals.value || null; b.coast = coast.value || null;
  b.terrain = terrainKind(tr.value || null);
  b.ctx = prep(fc, { coast: b.coast, terrain: b.terrain });
  return b;
}

export async function refreshHome({ force = false } = {}) {
  const h = state.settings.home; if (!h) return null;
  state.here = await loadBundle(h.lat, h.lon, h.name, { force });
  emit();
  return state.here;
}
export function notifyListeners() { emit(); }
