// City mode for Analyse: notes for drives and walks across a city, where the forecast grid
// (about 10 km squares) barely changes. Everything here comes from where you are on the map:
// - each new locality you enter, with its air quality and a heat island estimate,
// - air quality jumps compared with where you started (live monitors, WAQI),
// - passing lakes, big parks and tree cover (OpenStreetMap), with what that does to the air (estimate),
// - rain on the radar within a few km, and on which side (RainViewer).
// Small changes in temperature, wind, height and the phone's measured pressure are handled in analyse.js
// with the City thresholds below.
import * as api from './api.js';
import { state } from './state.js';
import { heatIsland } from './trip.js';
import { radarNear } from './map.js';
import { distKm, compass8, round } from './util.js';

// Thresholds for each mode. Long trip keeps the rules the app had before.
export const MODES = {
  city: {
    label: 'City', moveSec: 60, stillSec: 600,
    heightM: 30, tempC: 1, hourTempDrop: 1, hourTempRise: 1.5, windKmh: 5, turnDeg: 45, turnMinKmh: 5,
    baroHpa: 1, baroMinMin: 20,
  },
  long: {
    label: 'Long trip', moveSec: 120, stillSec: 600,
    heightM: 100, tempC: null, hourTempDrop: 2, hourTempRise: 2.5, windKmh: 8, turnDeg: 60, turnMinKmh: 8,
    baroHpa: 1.5, baroMinMin: 30,
  },
};
export const CITY_KM = 40; // trips shorter than this are City trips

const PLACE_EVERY_M = 400;   // look at what's around you about every 400 m
const RADAR_EVERY = 5 * 60e3; // newest radar scan comes every 10 minutes; check every 5
const RADAR_KM = 8;

export const newCity = () => ({ queue: [], lastQ: null, seen: [], cur: null, feats: [], aqBase: null, aqWorse: {}, radarAt: 0, radar: null, radarOff: false, checks: 0 });

const short = n => String(n || '').split(',')[0].trim();
const aqiWord = a => a <= 50 ? 'good' : a <= 100 ? 'moderate' : a <= 150 ? 'poor for sensitive people' : a <= 200 ? 'unhealthy' : a <= 300 ? 'very unhealthy' : 'hazardous';

// Called for every new position (readings and route points). Queues a place check about every 400 m.
export function cityPosition(sess, pt) {
  const c = sess.city || (sess.city = newCity());
  if (pt.lat == null || (pt.acc != null && pt.acc > 300)) return;
  if (c.lastQ && distKm(c.lastQ.lat, c.lastQ.lon, pt.lat, pt.lon) * 1000 < PLACE_EVERY_M) return;
  c.lastQ = { lat: pt.lat, lon: pt.lon, t: pt.t };
  c.queue.push({ lat: pt.lat, lon: pt.lon, t: pt.t, live: !!pt.live });
  if (c.queue.length > 40) c.queue.splice(0, c.queue.length - 40); // after a long gap, keep the newest stretch
}

let busy = false;
// Works through queued place checks one at a time (place names allow one request a second).
// note(t, title, why, { warn, buzz, live }) adds a line to Changes noticed.
export async function cityRun(sess, { note, isDay, isActive }) {
  if (busy || !sess.city) return; busy = true;
  const c = sess.city;
  try {
    while (c.queue.length && isActive()) {
      const q = c.queue[0];
      const live = q.live && Date.now() - q.t < 10 * 60e3;
      await placeCheck(c, q, note, isDay(q.t), live);
      c.queue.shift(); c.checks++;
    }
    if (isActive()) await radarCheck(sess, c, note);
  } catch (e) { console.error(e); } finally { busy = false; }
}

async function airAt(lat, lon) {
  const tok = state.settings.keys?.waqi;
  if (tok) {
    try { const w = await api.waqiNearest(tok, lat, lon); if (w && !isNaN(w.aqi) && (w.km == null || w.km <= 5)) return { aqi: w.aqi, station: short(w.name), km: w.km }; } catch { /* model below */ }
  }
  const m = await api.airQuality(lat, lon).catch(() => null);
  return m?.current?.us_aqi != null ? { aqi: Math.round(m.current.us_aqi), model: true } : null;
}

async function placeCheck(c, q, note, day, live) {
  const name = short(await api.localityName(q.lat, q.lon));
  const [air, around] = await Promise.all([airAt(q.lat, q.lon), api.placeAround(q.lat, q.lon).catch(() => null)]);
  const uhi = around ? heatIsland(around, day) : null;

  // 1. A new locality: one line as you enter it.
  if (name && name !== c.cur) {
    c.cur = name;
    if (!c.seen.includes(name)) {
      c.seen.push(name);
      const bits = [];
      if (air) bits.push(`AQI ${air.aqi}${air.model ? ' (model)' : ''}`);
      if (uhi) bits.push(uhi.night >= 1.7 ? `densely built-up, likely ${uhi.night >= 2.5 ? '2 to 3' : '1.5 to 2'}° warmer than open areas`
        : uhi.night >= 1 ? 'built-up, likely about 1° warmer than open areas'
        : uhi.night > 0 ? 'partly built-up, likely a little warmer than open areas' : (around?.green ?? 0) >= 8 ? 'green and open, no extra heat' : 'open, no extra heat');
      const why = [];
      if (air) why.push(air.model ? `Air: model estimate for the area (about 40 km detail), ${aqiWord(air.aqi)}.` : `Air: monitor at ${air.station}${air.km != null ? `, ${air.km} km away` : ''} (WAQI), ${aqiWord(air.aqi)}.`);
      if (uhi) why.push(`Heat: about ${uhi.buildings.toLocaleString('en-IN')} buildings and ${uhi.green} green spaces within 400 m. Places like this run about +${uhi.night}° warmer than open land in the evening and at night${day ? `, about +${uhi.now}° in the daytime air` : ''}. Estimated from map data, not measured.`);
      note(q.t, `${name}${bits.length ? ': ' + bits.join(', ') : ''}`, why.join(' ') || 'You entered this area.', { live, buzz: false });
    }
  }

  // 2. Air much worse than where you started (live monitors only, the model is too coarse for this).
  if (air && !air.model) {
    if (!c.aqBase) c.aqBase = { aqi: air.aqi, station: air.station, place: name || air.station };
    else {
      const b = c.aqBase.aqi;
      if (air.aqi >= b + 40 && air.aqi >= b * 1.35 && !c.aqWorse[air.station]) {
        c.aqWorse[air.station] = q.t;
        note(q.t, `Air worse here: AQI ${air.aqi}, against ${b} at the start`, `Monitor at ${air.station}${air.km != null ? ` (${air.km} km away)` : ''} reads ${aqiWord(air.aqi)}. Busy roads, traffic queues and construction raise it locally. A mask helps on a two-wheeler.`, { live, warn: air.aqi > 150, buzz: true });
      }
    }
  }

  // 3. Lakes, big parks and tree cover you pass (largest one at a time).
  const feats = (around?.features || []).filter(f => !c.feats.includes(f.id) && (f.kind === 'water' ? f.m >= 200 : f.m >= 250) && f.km <= 0.25)
    .sort((a, b) => (b.kind === 'water') - (a.kind === 'water') || b.m - a.m);
  const f = feats.find(x => !x.name || !c.feats.includes('n:' + x.name));
  if (f) {
    feats.forEach(x => { c.feats.push(x.id); if (x.name) c.feats.push('n:' + x.name); });
    const what = f.kind === 'water' ? (f.name || 'a lake') : f.kind === 'park' ? (f.name || 'a large park') : (f.name || 'tree cover');
    let title, why;
    if (f.kind === 'water') {
      title = day ? `Passing ${what}: likely cooler, moister air` : `Passing ${what}: moister air near the water`;
      why = day ? 'Open water warms slowly and gives off moisture, so the air beside it is often 1 to 2° cooler and more humid than the streets around. Estimate from map data, not measured.'
        : 'After dark the water stays warmer than the land and keeps adding moisture, so the air beside it is more humid; mist can form over it near dawn. Estimate from map data, not measured.';
    } else {
      title = `Passing ${what}: likely cooler air`;
      why = day ? 'Shade and leaves giving off water keep the air under trees often 1 to 2° cooler than built-up streets nearby. Estimate from map data, not measured.'
        : 'Grass and trees cool faster than roads and buildings after sunset, so the air here is often 1 to 2° cooler and a little moister than built-up streets nearby. Estimate from map data, not measured.';
    }
    note(q.t, title, why, { live, buzz: false });
  }
}

async function radarCheck(sess, c, note) {
  if (c.radarOff || Date.now() - c.radarAt < RADAR_EVERY) return;
  const p = [...sess.points].reverse().find(x => x.lat != null && Date.now() - x.t < 15 * 60e3);
  if (!p) return;
  c.radarAt = Date.now();
  let r;
  try { r = await radarNear(p.lat, p.lon, RADAR_KM); } catch { return; }
  if (!r.covered) { c.radarOff = true; return; }
  const scan = new Date(r.time).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  if (!r.near) { if (c.radar && Date.now() - c.radar.t > 20 * 60e3) c.radar = null; return; }
  const prev = c.radar;
  const closer = prev && r.near.km <= prev.km - 2;
  if (prev && !closer && Date.now() - prev.t < 20 * 60e3) return;
  c.radar = { km: r.near.km, t: Date.now() };
  const over = r.near.km < 1.2;
  const dir = compass8(r.near.dir);
  note(Date.now(), over ? 'Rain on the radar right where you are' : `Rain on the radar ${round(r.near.km, 0) || 1} km to your ${dir}`,
    `Radar scan at ${scan} (RainViewer). ${over ? 'A shower is over you or very close.' : `The nearest shower is ${dir} of you${r.near.share > 0.25 ? ', and rain covers a good part of the area around' : ''}.`} Showers move, so the Radar map button shows where it is heading.`,
    { live: true, warn: r.near.km <= 3, buzz: true });
}
