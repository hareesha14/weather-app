// Data access. Everything is fetched straight from the phone; no keys, no server.
import { cacheGet, cacheSet, round, mean } from './util.js';
import { NATIVE, Plugins, APP_UA } from './native.js';

export const DEMO = new URLSearchParams(location.search).has('demo');

const HOURLY = ['temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'apparent_temperature', 'precipitation_probability',
  'precipitation', 'weather_code', 'pressure_msl', 'surface_pressure', 'cloud_cover', 'cloud_cover_low', 'cloud_cover_mid',
  'cloud_cover_high', 'visibility', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'uv_index', 'is_day',
  'et0_fao_evapotranspiration', 'vapour_pressure_deficit'];
const HOURLY_EXTRA = ['cape', 'temperature_925hPa', 'relative_humidity_925hPa', 'wind_speed_925hPa', 'wind_direction_925hPa',
  'geopotential_height_925hPa', 'temperature_850hPa', 'relative_humidity_850hPa', 'wind_speed_850hPa', 'wind_direction_850hPa',
  'geopotential_height_850hPa'];
const CURRENT = ['temperature_2m', 'relative_humidity_2m', 'apparent_temperature', 'is_day', 'precipitation', 'weather_code',
  'cloud_cover', 'pressure_msl', 'surface_pressure', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'];
const DAILY = ['weather_code', 'temperature_2m_max', 'temperature_2m_min', 'sunrise', 'sunset', 'uv_index_max', 'precipitation_sum',
  'precipitation_probability_max', 'wind_speed_10m_max', 'wind_direction_10m_dominant', 'et0_fao_evapotranspiration'];

export async function getJSON(url, timeoutMs = 20000, headers = null) {
  // In the Android app, requests go through the phone's own network stack, which keeps working
  // while the app is in the background (the WebView slows its own requests down there).
  if (NATIVE && Plugins.CapacitorHttp) {
    const r = await Plugins.CapacitorHttp.get({ url, headers: { 'User-Agent': APP_UA, Accept: 'application/json', ...(headers || {}) }, connectTimeout: timeoutMs, readTimeout: timeoutMs, responseType: 'json' });
    if (r.status < 200 || r.status >= 300) { const e = new Error('HTTP ' + r.status); e.status = r.status; e.body = r.data; throw e; }
    return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  }
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, ...(headers ? { headers } : {}) });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return await r.json();
  } finally { clearTimeout(t); }
}

const k = (lat, lon, d = 2) => `${lat.toFixed(d)},${lon.toFixed(d)}`;

export async function forecast(lat, lon, { maxAge = 15 * 60e3 } = {}) {
  const key = 'fc.' + k(lat, lon);
  const cached = cacheGet(key, maxAge);
  if (cached) return cached;
  if (DEMO) { const d = demoForecast(lat, lon); cacheSet(key, d); return d; }
  const base = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=auto&past_days=7&forecast_days=16`
    + `&current=${CURRENT}&daily=${DAILY}`;
  let data;
  try { data = await getJSON(base + `&hourly=${HOURLY.concat(HOURLY_EXTRA)}`); }
  catch (e) {
    if (e.status === 400) data = await getJSON(base + `&hourly=${HOURLY}`);
    else { const stale = cacheGet(key); if (stale) return { ...stale, stale: true }; throw e; }
  }
  data.fetchedAt = Date.now();
  cacheSet(key, data);
  return data;
}

export async function airQuality(lat, lon) {
  const key = 'aq.' + k(lat, lon, 1);
  const cached = cacheGet(key, 60 * 60e3); if (cached) return cached;
  if (DEMO) return demoAQ();
  try {
    const d = await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&timezone=auto`
      + `&current=us_aqi,pm2_5,pm10,dust,uv_index&hourly=us_aqi,pm2_5,pm10,dust&past_days=2&forecast_days=2`);
    cacheSet(key, d); return d;
  } catch { return cacheGet(key) || null; }
}

// Ten years of daily history, folded into "normal for this date" (±7 days, all years).
const CLIM_FULL = ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum', 'wind_speed_10m_max', 'relative_humidity_2m_mean', 'pressure_msl_mean', 'cloud_cover_mean'];
const CLIM_CORE = ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum', 'wind_speed_10m_max'];
export async function climate(lat, lon) {
  const key = 'cl2.' + k(lat, lon, 1);
  const cached = cacheGet(key, 90 * 86400e3); if (cached) return cached;
  if (DEMO) { const c = buildNormals(demoHistory()); cacheSet(key, c); return c; }
  const y = new Date().getUTCFullYear() - 1;
  const base = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&start_date=${y - 9}-01-01&end_date=${y}-12-31&timezone=auto`;
  let d;
  try { d = await getJSON(base + `&daily=${CLIM_FULL}`, 40000); }
  catch (e) { if (e.status === 400) d = await getJSON(base + `&daily=${CLIM_CORE}`, 40000); else return cacheGet(key) || null; }
  const c = buildNormals(d.daily);
  cacheSet(key, c);
  return c;
}

function pct(arr, p) { const a = arr.filter(v => v != null).sort((x, y) => x - y); if (!a.length) return null; return round(a[Math.min(a.length - 1, Math.floor(p * a.length))], 0); }

// Normals by month-day ("12-27"), each from the same ±7 day window across all years.
export function buildNormals(daily) {
  const byMD = {};
  const t = daily.time;
  const doy = s => { const d = new Date(s + 'T00:00Z'); return Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5); };
  const idxByDoy = Array.from({ length: 366 }, () => []);
  t.forEach((s, i) => idxByDoy[Math.min(365, doy(s))].push(i));
  const get = (v, i) => daily[v] ? daily[v][i] : null;
  for (let dd = 0; dd < 366; dd++) {
    const idx = [];
    for (let w = -7; w <= 7; w++) idx.push(...idxByDoy[(dd + w + 366) % 366]);
    const col = v => idx.map(i => get(v, i));
    const tmax = col('temperature_2m_max'), tmin = col('temperature_2m_min'), rain = col('precipitation_sum');
    const date = new Date(Date.UTC(2024, 0, 1 + dd)); // leap year to cover 366
    const md = date.toISOString().slice(5, 10);
    byMD[md] = {
      tmax: round(mean(tmax), 1), tmin: round(mean(tmin), 1),
      tmaxLo: pct(tmax, 0.1), tmaxHi: pct(tmax, 0.9), tminLo: pct(tmin, 0.1), tminHi: pct(tmin, 0.9),
      rainDays: round(rain.filter(v => v != null && v >= 1).length / Math.max(1, rain.filter(v => v != null).length), 2),
      rainMean: round(mean(rain), 1),
      wind: round(mean(col('wind_speed_10m_max')), 0),
      rh: daily.relative_humidity_2m_mean ? round(mean(col('relative_humidity_2m_mean')), 0) : null,
      rhLo: daily.relative_humidity_2m_mean ? pct(col('relative_humidity_2m_mean'), 0.1) : null,
      rhHi: daily.relative_humidity_2m_mean ? pct(col('relative_humidity_2m_mean'), 0.9) : null,
      p: daily.pressure_msl_mean ? round(mean(col('pressure_msl_mean')), 1) : null,
      cloud: daily.cloud_cover_mean ? round(mean(col('cloud_cover_mean')), 0) : null,
      years: new Set(idx.map(i => t[i].slice(0, 4))).size
    };
  }
  return byMD;
}

// Forecast cloud layers on a 7 x 7 grid around a point (±1.5°), for the model cloud map.
export async function cloudGrid(lat, lon) {
  const c0 = [Math.round(lat * 2) / 2, Math.round(lon * 2) / 2];
  const key = 'cg.' + c0.join(',');
  const cached = cacheGet(key, 60 * 60e3); if (cached) return cached;
  const lats = [], lons = [];
  for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) { lats.push(c0[0] + i * 0.5); lons.push(c0[1] + j * 0.5); }
  let rows;
  if (DEMO) {
    rows = lats.map((la, k) => ({ hourly: { time: Array.from({ length: 25 }, (_, h) => new Date(Date.now() + 5.5 * 3600e3 + h * 3600e3).toISOString().slice(0, 13) + ':00'),
      cloud_cover_low: Array.from({ length: 25 }, (_, h) => Math.max(0, 80 * Math.sin((la * 3 + lons[k] * 2 + h / 4)))),
      cloud_cover_mid: Array.from({ length: 25 }, (_, h) => Math.max(0, 60 * Math.cos((la * 2 - lons[k] * 3 + h / 5)))),
      cloud_cover_high: Array.from({ length: 25 }, (_, h) => Math.max(0, 90 * Math.sin((lons[k] * 1.5 + h / 6)))) } }));
  } else {
    const d = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&hourly=cloud_cover_low,cloud_cover_mid,cloud_cover_high&forecast_hours=25&timezone=auto`, 30000);
    rows = Array.isArray(d) ? d : [d];
  }
  const g = { lat0: c0[0] - 1.5, lon0: c0[1] - 1.5, step: 0.5, n: 7, times: rows[0].hourly.time,
    low: rows.map(r => r.hourly.cloud_cover_low), mid: rows.map(r => r.hourly.cloud_cover_mid), high: rows.map(r => r.hourly.cloud_cover_high) };
  cacheSet(key, g);
  return g;
}

export async function searchPlaces(q) {
  if (DEMO) return [{ name: 'Munnar', admin1: 'Kerala', country: 'India', latitude: 10.0889, longitude: 77.0595, elevation: 1532 }, { name: 'Mysuru', admin1: 'Karnataka', country: 'India', latitude: 12.2958, longitude: 76.6394, elevation: 763 }];
  const d = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=en&format=json`);
  return d.results || [];
}

// ---------- Streets, areas and landmarks (OpenStreetMap) ----------
const placeSub = (...parts) => [...new Set(parts.filter(Boolean))].slice(0, 3).join(', ');

// Photon (komoot): OpenStreetMap search made for search-as-you-type. Biased toward where you are.
export async function searchPhoton(q, near) {
  if (DEMO) return [{ name: 'Mahatma Gandhi Road', sub: 'Ashok Nagar, Bengaluru', lat: 12.9749, lon: 77.6088, label: 'MG Road, Bengaluru' }];
  const bias = near ? `&lat=${near.lat.toFixed(2)}&lon=${near.lon.toFixed(2)}` : '';
  const d = await getJSON(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lang=en${bias}`, 12000);
  return (d.features || []).map(f => {
    const p = f.properties || {}; const [lon, lat] = f.geometry?.coordinates || [];
    const name = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.city;
    const area = p.district || p.locality || (p.street && p.street !== name ? p.street : '');
    const city = p.city || p.county || '';
    return { name, sub: placeSub(area, city, p.state), lat, lon, label: placeSub(name, area || city) };
  }).filter(p => p.name && p.lat != null);
}

// Nominatim: only for searches you start (Search key), at most one request a second, as its rules ask.
let nomLast = 0;
async function nomWait() { const w = nomLast + 1100 - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w)); nomLast = Date.now(); }
export async function searchNominatim(q, near) {
  if (DEMO) return [{ name: 'Indiranagar', sub: 'Bengaluru, Karnataka', lat: 12.9784, lon: 77.6408, label: 'Indiranagar, Bengaluru' }];
  await nomWait();
  const vb = near ? `&viewbox=${(near.lon - 0.6).toFixed(2)},${(near.lat + 0.6).toFixed(2)},${(near.lon + 0.6).toFixed(2)},${(near.lat - 0.6).toFixed(2)}&bounded=0` : '';
  const d = await getJSON(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&addressdetails=1&limit=8&accept-language=en${vb}`, 15000);
  return (d || []).map(r => {
    const a = r.address || {};
    const name = r.name || String(r.display_name || '').split(',')[0];
    const area = a.suburb || a.neighbourhood || a.quarter || a.city_district || a.village || '';
    const city = a.city || a.town || a.county || a.state_district || '';
    return { name, sub: placeSub(area !== name ? area : '', city, a.state), lat: +r.lat, lon: +r.lon, label: placeSub(name, area && area !== name ? area : city) };
  });
}

// Locality name for a point on a route ("Indiranagar", "Halasuru"), cached for a month.
export async function localityName(lat, lon) {
  const key = 'loc.' + k(lat, lon, 3);
  const c = cacheGet(key, 30 * 86400e3); if (c !== null && c !== undefined) return c;
  if (DEMO) return ['Indiranagar', 'Halasuru', 'Domlur', 'Ulsoor'][Math.abs(Math.round(lat * 1000 + lon * 1000)) % 4];
  let out = '';
  try {
    await nomWait();
    const d = await getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=15&accept-language=en&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, 12000);
    const a = d.address || {};
    out = a.suburb || a.neighbourhood || a.quarter || a.village || a.hamlet || a.town || a.city_district || a.city || a.county || '';
    const city = a.city || a.town || a.state_district || '';
    if (out && city && city !== out && !/bengaluru|bangalore/i.test(out)) out = `${out}, ${city}`;
  } catch { /* try the next service */ }
  if (!out) try { // BigDataCloud free reverse geocoding (meant for apps looking up the phone's own position)
    const d = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&localityLanguage=en`, 10000);
    out = d.locality || d.city || '';
  } catch { return ''; }
  if (!out) return '';
  cacheSet(key, out);
  return out;
}

// ---------- Driving route (OSRM, OpenStreetMap data) ----------
export async function drivingRoute(from, to) {
  if (DEMO) {
    const pts = []; for (let i = 0; i <= 40; i++) { const f = i / 40; pts.push([from.lon + (to.lon - from.lon) * f + Math.sin(f * 6) * 0.004, from.lat + (to.lat - from.lat) * f]); }
    return { distance: distKmPts(pts) * 1000, duration: distKmPts(pts) * 150, coords: pts, roads: ['Old Airport Road', 'Mahatma Gandhi Road'] };
  }
  const d = await getJSON(`https://router.project-osrm.org/route/v1/driving/${from.lon.toFixed(5)},${from.lat.toFixed(5)};${to.lon.toFixed(5)},${to.lat.toFixed(5)}?overview=full&geometries=geojson&steps=true`, 20000);
  const r = d.routes?.[0]; if (!r) throw new Error('No route');
  const roads = []; for (const st of r.legs?.[0]?.steps || []) if (st.name && st.distance > 800 && !roads.includes(st.name)) roads.push(st.name);
  return { distance: r.distance, duration: r.duration, coords: r.geometry.coordinates, roads };
}
function distKmPts(pts) { let d = 0; for (let i = 1; i < pts.length; i++) { const [a, b] = pts[i - 1], [c, e] = pts[i]; d += Math.hypot((c - a) * 111 * Math.cos(b * Math.PI / 180), (e - b) * 111); } return d; }

// ---------- Weather and air for several points in one request ----------
const PT_HOURLY = ['temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'apparent_temperature', 'precipitation_probability', 'precipitation',
  'weather_code', 'pressure_msl', 'cloud_cover', 'cloud_cover_low', 'visibility', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'uv_index', 'is_day', 'cape'];
export async function pointsForecast(points) {
  if (DEMO) return points.map(([la, lo]) => demoForecast(la, lo));
  const d = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${points.map(p => p[0].toFixed(3))}&longitude=${points.map(p => p[1].toFixed(3))}`
    + `&hourly=${PT_HOURLY}&past_days=1&forecast_days=2&timezone=auto`, 30000);
  return Array.isArray(d) ? d : [d];
}
export async function pointsAir(points) {
  if (DEMO) return points.map(() => ({ ...demoAQ(), current: { ...demoAQ().current, carbon_dioxide: 428, nitrogen_dioxide: 38 } }));
  try {
    const d = await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${points.map(p => p[0].toFixed(3))}&longitude=${points.map(p => p[1].toFixed(3))}`
      + `&current=us_aqi,pm2_5,pm10,nitrogen_dioxide,carbon_dioxide&hourly=us_aqi,pm2_5&forecast_days=2&timezone=auto`, 25000);
    return Array.isArray(d) ? d : [d];
  } catch { return points.map(() => null); }
}

// How built-up each place is, from OpenStreetMap: buildings and green spaces within 400 m.
export async function builtUp(points) {
  if (DEMO) return points.map(([a, b], i) => ({ buildings: [2600, 1400, 900, 3100, 500, 2000][i % 6], green: [3, 9, 5, 2, 14, 6][i % 6] }));
  const key = 'bu.' + points.map(p => k(p[0], p[1], 3)).join('|');
  const c = cacheGet(key, 60 * 86400e3); if (c) return c;
  const q = '[out:json][timeout:40];' + points.map(([la, lo]) => {
    const a = `(around:400,${la.toFixed(5)},${lo.toFixed(5)})`;
    return `way["building"]${a};out count;(way["leisure"~"^(park|garden|nature_reserve)$"]${a};way["landuse"~"^(grass|forest|meadow|recreation_ground|village_green|orchard|farmland)$"]${a};way["natural"~"^(wood|scrub|water|wetland|grassland)$"]${a};);out count;`;
  }).join('');
  try {
    const d = await getJSON('https://overpass-api.de/api/interpreter?data=' + encodeURIComponent(q), 45000);
    const counts = (d.elements || []).filter(e => e.type === 'count').map(e => +(e.tags?.total ?? e.tags?.ways ?? 0));
    const out = points.map((_, i) => ({ buildings: counts[i * 2] ?? null, green: counts[i * 2 + 1] ?? null }));
    if (out.every(o => o.buildings != null)) cacheSet(key, out);
    return out;
  } catch { return points.map(() => null); }
}

// What is around a point, from OpenStreetMap (Overpass), for City mode in Analyse:
// buildings and green spaces within 400 m (heat island estimate), and lakes, parks and woods within about 250 m.
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
export async function placeAround(lat, lon) {
  const key = 'pa.' + k(lat, lon, 3);
  const c = cacheGet(key, 30 * 86400e3); if (c) return c;
  if (DEMO) {
    const i = Math.abs(Math.round(lat * 1000 + lon * 1000)) % 4;
    return { buildings: [2600, 1400, 700, 3100][i], green: [3, 9, 14, 2][i], features: i === 2 ? [{ id: 'w1', kind: 'water', name: 'Hebbal Lake', m: 900, km: 0.15 }] : i === 1 ? [{ id: 'p1', kind: 'park', name: 'Lumbini Gardens', m: 400, km: 0.2 }] : [] };
  }
  const L = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  const q = `[out:json][timeout:25];way["building"](around:400,${L});out count;`
    + `(way["leisure"~"^(park|garden|nature_reserve)$"](around:400,${L});way["landuse"~"^(grass|forest|meadow|recreation_ground|village_green|orchard|farmland)$"](around:400,${L});way["natural"~"^(wood|scrub|water|wetland|grassland)$"](around:400,${L}););out count;`
    + `(way["natural"="water"](around:250,${L});relation["natural"="water"](around:250,${L});way["landuse"="reservoir"](around:250,${L});`
    + `way["leisure"~"^(park|nature_reserve)$"](around:200,${L});relation["leisure"~"^(park|nature_reserve)$"](around:200,${L});`
    + `way["landuse"="forest"](around:200,${L});way["natural"="wood"](around:200,${L});relation["natural"="wood"](around:200,${L}););out tags bb;`;
  let d = null;
  for (const url of OVERPASS) { try { d = await getJSON(url + '?data=' + encodeURIComponent(q), 30000); break; } catch { /* next mirror */ } }
  if (!d) return null;
  const els = d.elements || [];
  const counts = els.filter(e => e.type === 'count').map(e => +(e.tags?.total ?? e.tags?.ways ?? 0));
  const features = els.filter(e => e.type !== 'count' && e.bounds).map(e => {
    const t = e.tags || {}, b = e.bounds;
    const kind = t.natural === 'water' || t.landuse === 'reservoir' ? 'water' : t.leisure ? 'park' : 'trees';
    const m = Math.round(distKmPts([[b.minlon, b.minlat], [b.maxlon, b.maxlat]]) * 1000); // size across, from its outline box
    const cl = Math.min(Math.max(lat, b.minlat), b.maxlat), co = Math.min(Math.max(lon, b.minlon), b.maxlon);
    return { id: e.type[0] + e.id, kind, name: t['name:en'] || t.name || '', m, km: Math.round(distKmPts([[lon, lat], [co, cl]]) * 100) / 100 };
  });
  const out = { buildings: counts[0] ?? null, green: counts[1] ?? null, features };
  if (out.buildings != null) cacheSet(key, out);
  return out;
}

// ---------- Your own data keys (stored only on this phone, entered in Settings) ----------
// WAQI: live readings from air quality monitoring stations (aqicn.org). Free token.
export async function waqiStations(token, bbox) { // bbox [south, west, north, east]
  if (!token) return null;
  const key = 'wqb.' + bbox.map(v => v.toFixed(2)).join(',');
  const c = cacheGet(key, 30 * 60e3); if (c) return c;
  const d = await getJSON(`https://api.waqi.info/map/bounds/?latlng=${bbox.map(v => v.toFixed(3)).join(',')}&token=${encodeURIComponent(token)}`, 15000);
  if (d.status !== 'ok') { const e = new Error(String(d.data || 'WAQI error')); e.waqi = true; throw e; }
  const out = (d.data || []).filter(s => s.aqi !== '-' && !isNaN(+s.aqi)).map(s => ({ uid: s.uid, lat: s.lat, lon: s.lon, aqi: +s.aqi, name: s.station?.name || 'Monitor', time: s.station?.time || '' }));
  cacheSet(key, out);
  return out;
}
export async function waqiNearest(token, lat, lon) {
  if (!token) return null;
  const key = 'wqn.' + k(lat, lon, 2);
  const c = cacheGet(key, 30 * 60e3); if (c) return c;
  const d = await getJSON(`https://api.waqi.info/feed/geo:${lat.toFixed(4)};${lon.toFixed(4)}/?token=${encodeURIComponent(token)}`, 15000);
  if (d.status !== 'ok') { const e = new Error(String(d.data || 'WAQI error')); e.waqi = true; throw e; }
  const x = d.data || {}; const g = x.city?.geo || [];
  const iv = n => x.iaqi?.[n]?.v ?? null;
  const out = { aqi: +x.aqi, name: x.city?.name || 'Monitor', lat: g[0], lon: g[1], km: g.length ? Math.round(distKmPts([[lon, lat], [g[1], g[0]]]) * 10) / 10 : null,
    pm25: iv('pm25'), pm10: iv('pm10'), no2: iv('no2'), o3: iv('o3'), dominant: x.dominentpol || '', time: x.time?.s || '', attributions: (x.attributions || []).map(a => a.name).slice(0, 2) };
  cacheSet(key, out);
  return out;
}

// Meteomatics: weather worked out at about 90 m detail. Free basic account: 500 requests a day.
// We keep our own count and stop at 400 a day, and cache answers for 30 minutes.
const MM_DAY = 'wx.mm.count';
export function mmUsedToday() { try { const c = JSON.parse(localStorage.getItem(MM_DAY)); return c && c.day === new Date().toISOString().slice(0, 10) ? c.n : 0; } catch { return 0; } }
function mmCount() { const day = new Date().toISOString().slice(0, 10); localStorage.setItem(MM_DAY, JSON.stringify({ day, n: mmUsedToday() + 1 })); }
const MM_SETS = [
  ['t_2m:C', 'relative_humidity_2m:p', 'wind_speed_10m:kmh', 'wind_dir_10m:d', 'wind_gusts_10m_1h:kmh', 'precip_1h:mm', 'msl_pressure:hPa', 'uv:idx'],
  ['t_2m:C', 'wind_speed_10m:kmh', 'wind_dir_10m:d', 'wind_gusts_10m_1h:kmh', 'precip_1h:mm', 'msl_pressure:hPa'],
  ['t_2m:C', 'wind_speed_10m:kmh', 'precip_1h:mm']
];
const MM_NAMES = { 't_2m:C': 'T', 'relative_humidity_2m:p': 'RH', 'wind_speed_10m:kmh': 'WS', 'wind_dir_10m:d': 'WD', 'wind_gusts_10m_1h:kmh': 'G', 'precip_1h:mm': 'R', 'msl_pressure:hPa': 'P', 'uv:idx': 'UV' };
// points: [[lat, lon], ...]; returns per point { times: [...ISO], T: [...], ... } for now .. now+hours
export async function meteomatics(user, pass, points, hours = 6) {
  if (!user || !pass) return null;
  const key = 'mm.' + points.map(p => k(p[0], p[1], 3)).join('|') + '.' + hours;
  const c = cacheGet(key, 30 * 60e3); if (c) return c;
  if (mmUsedToday() >= 400) { const e = new Error('Daily Meteomatics allowance used'); e.limit = true; throw e; }
  const t0 = new Date(); t0.setUTCMinutes(0, 0, 0);
  const t1 = new Date(t0.getTime() + hours * 3600e3);
  const when = `${t0.toISOString().slice(0, 19)}Z--${t1.toISOString().slice(0, 19)}Z:PT1H`;
  const where = points.map(p => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join('+');
  const auth = { Authorization: 'Basic ' + btoa(unescape(encodeURIComponent(`${user}:${pass}`))) };
  let start = Math.max(0, Math.min(MM_SETS.length - 1, +(localStorage.getItem('wx.mm.set') || 0)));
  let d = null, lastErr = null;
  for (let si = start; si < MM_SETS.length; si++) {
    try {
      mmCount();
      d = await getJSON(`https://api.meteomatics.com/${when}/${MM_SETS[si].join(',')}/${where}/json?model=mix`, 25000, auth);
      localStorage.setItem('wx.mm.set', String(si));
      break;
    } catch (e) {
      lastErr = e;
      if (e.status === 401) { const er = new Error('Meteomatics did not accept the username or password'); er.auth = true; throw er; }
      if (e.status !== 400 && e.status !== 403 && e.status !== 404) throw e; // not a parameter problem
    }
  }
  if (!d) throw lastErr || new Error('Meteomatics error');
  const out = points.map(() => ({ times: [] }));
  for (const par of d.data || []) {
    const nm = MM_NAMES[par.parameter] || par.parameter;
    (par.coordinates || []).forEach((co, i) => {
      if (!out[i]) return;
      out[i][nm] = co.dates.map(x => x.value);
      if (!out[i].times.length) out[i].times = co.dates.map(x => x.date);
    });
  }
  cacheSet(key, out);
  return out;
}

// Reverse geocoding by OpenStreetMap Nominatim, used rarely (home set, moving > 2 km).
export async function placeName(lat, lon) {
  const key = 'rg.' + k(lat, lon, 2);
  const c = cacheGet(key); if (c) return c;
  if (DEMO) return 'Bengaluru';
  let out = null;
  try { // OpenStreetMap Nominatim (low volume, cached; the Android app sends its own name as the rules ask)
    const d = await getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&accept-language=en&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, 10000);
    const a = d.address || {};
    const name = a.suburb || a.neighbourhood || a.quarter || a.village || a.town || a.city_district || a.city || a.county || d.name;
    const city = a.city || a.town || a.state_district || '';
    if (name) out = city && city !== name ? `${name}, ${city}` : name;
  } catch { /* try the next service */ }
  if (!out) try { // BigDataCloud free reverse geocoding (for apps looking up the phone's own position)
    const d = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&localityLanguage=en`, 10000);
    const name = d.locality || d.city; const city = d.city && d.city !== name ? d.city : '';
    if (name) out = city ? `${name}, ${city}` : name;
  } catch { /* fall through */ }
  if (out) { cacheSet(key, out); return out; }
  return 'Your location';
}

// Ground height around a point, to judge hilltop / valley / slope.
export async function terrain(lat, lon) {
  const key = 'tr.' + k(lat, lon, 2);
  const c = cacheGet(key); if (c) return c;
  const pts = [[lat, lon]];
  const rings = [1.5, 4, 10];
  for (const r of rings) for (let b = 0; b < 360; b += 45) {
    const dLat = r / 111 * Math.cos(b * Math.PI / 180);
    const dLon = r / (111 * Math.cos(lat * Math.PI / 180)) * Math.sin(b * Math.PI / 180);
    pts.push([lat + dLat, lon + dLon]);
  }
  let elev;
  if (DEMO) elev = pts.map(([a, b], i) => i === 0 ? 920 : 920 + (b - lon) * 900 - (a - lat) * 600 + (i % 3) * 8);
  else {
    try {
      const d = await getJSON(`https://api.open-meteo.com/v1/elevation?latitude=${pts.map(p => p[0].toFixed(4))}&longitude=${pts.map(p => p[1].toFixed(4))}`);
      elev = d.elevation;
    } catch { return null; }
  }
  const out = { center: elev[0], rings: rings.map((r, ri) => ({ r, h: elev.slice(1 + ri * 8, 9 + ri * 8) })) };
  cacheSet(key, out);
  return out;
}

export async function elevations(points) { // [[lat,lon],...] up to 100
  if (!points.length) return [];
  if (DEMO) return points.map(([a, b]) => 900 + (b - 77.59) * 9000);
  try {
    const d = await getJSON(`https://api.open-meteo.com/v1/elevation?latitude=${points.map(p => p[0].toFixed(5))}&longitude=${points.map(p => p[1].toFixed(5))}`);
    return d.elevation;
  } catch { return points.map(() => null); }
}

let coastCache = null;
export async function coastDistance(lat, lon) {
  if (!coastCache) coastCache = await (await fetch('data/coast.json')).json();
  const r = Math.PI / 180, cosl = Math.cos(lat * r);
  let best = Infinity, bx = 0, by = 0;
  for (const line of coastCache) {
    for (let i = 0; i < line.length - 2; i += 2) {
      // planar approximation in km around the point
      const ax = (line[i] - lon) * 111.32 * cosl, ay = (line[i + 1] - lat) * 110.57;
      const bxp = (line[i + 2] - lon) * 111.32 * cosl, byp = (line[i + 3] - lat) * 110.57;
      if (Math.abs(ax) > 3000 && Math.abs(bxp) > 3000) continue;
      const dx = bxp - ax, dy = byp - ay; const L = dx * dx + dy * dy;
      let tt = L ? -(ax * dx + ay * dy) / L : 0; tt = Math.max(0, Math.min(1, tt));
      const px = ax + tt * dx, py = ay + tt * dy; const d2 = px * px + py * py;
      if (d2 < best) { best = d2; bx = px; by = py; }
    }
  }
  const km = Math.sqrt(best);
  const dirToSea = (Math.atan2(bx, by) / r + 360) % 360; // bearing from place to nearest coast
  return { km: round(km, 0), dirToSea };
}

// ---------- Demo data (only with ?demo=1, for testing without network) ----------
function demoForecast(lat, lon) {
  const now = new Date(Date.now() + 5.5 * 3600e3);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 7));
  const hourly = { time: [] }; HOURLY.concat(HOURLY_EXTRA).forEach(v => hourly[v] = []);
  const N = 23 * 24;
  for (let i = 0; i < N; i++) {
    const t = new Date(start.getTime() + i * 3600e3); const hr = t.getUTCHours(); const day = Math.floor(i / 24);
    hourly.time.push(t.toISOString().slice(0, 16));
    const diur = Math.cos((hr - 15) / 24 * 2 * Math.PI); // peak 3 pm
    const T = 20.5 + 5.5 * diur + (day === 8 ? 1.5 : 0) - (day === 10 && hr > 13 ? 3 : 0) + (hr === 18 || hr === 19 ? -0.8 : 0);
    const RH = Math.max(25, Math.min(98, 62 - 22 * diur + (day === 10 && hr > 13 ? 25 : 0)));
    const Td = T - (100 - RH) / 5;
    const wsp = 9 + 4 * Math.sin((hr - 10) / 24 * 2 * Math.PI) + (hr >= 18 && hr <= 22 ? 5 : 0) + (day === 10 ? 6 : 0);
    const wdir = hr >= 18 && hr <= 23 ? 95 : 60;
    const tide = 1.3 * Math.cos((hr - 10) / 12 * 2 * Math.PI);
    const p = 1013.5 + tide - (day === 7 && hr >= 20 ? 1.8 : 0) - (day === 10 ? 2.5 : 0);
    const sun = Math.max(0, Math.sin((hr - 6.3) / 12 * Math.PI));
    const hi = day === 7 ? Math.min(90, 20 + (hr - 12) * 6) : 25 + 15 * Math.sin(i / 9);
    const lo = day === 8 && hr <= 4 ? 70 : (day === 7 && hr >= 23 ? 55 : 10 + 10 * Math.sin(i / 7));
    const rainP = day === 10 && hr >= 14 && hr <= 18 ? 70 : 5;
    const push = (v, x) => hourly[v].push(x == null ? null : round(x, 1));
    push('temperature_2m', T); push('relative_humidity_2m', RH); push('dew_point_2m', Td); push('apparent_temperature', T - 0.5);
    push('precipitation_probability', rainP); push('precipitation', rainP > 50 ? 1.8 : 0); push('weather_code', rainP > 50 ? 61 : 2);
    push('pressure_msl', p); push('surface_pressure', p - 104); push('cloud_cover', Math.max(hi, lo)); push('cloud_cover_low', lo);
    push('cloud_cover_mid', 10); push('cloud_cover_high', hi); push('visibility', RH > 92 ? 2000 : 24000);
    push('wind_speed_10m', wsp); push('wind_direction_10m', wdir); push('wind_gusts_10m', wsp * 1.8); push('uv_index', 9 * sun);
    push('is_day', hr >= 6 && hr < 18 ? 1 : 0); push('et0_fao_evapotranspiration', 0.42 * sun + 0.02); push('vapour_pressure_deficit', (100 - RH) / 40);
    push('cape', day === 10 ? 1400 : 200); push('temperature_925hPa', T - 2 + (hr < 7 ? 3 : 0)); push('relative_humidity_925hPa', RH - 10);
    push('wind_speed_925hPa', 18); push('wind_direction_925hPa', 70); push('geopotential_height_925hPa', 780);
    push('temperature_850hPa', 17); push('relative_humidity_850hPa', 30); push('wind_speed_850hPa', 24); push('wind_direction_850hPa', 55);
    push('geopotential_height_850hPa', 1520);
  }
  const daily = { time: [] }; DAILY.forEach(v => daily[v] = []);
  for (let d = 0; d < 23; d++) {
    const sl = a => hourly[a].slice(d * 24, d * 24 + 24);
    const t = hourly.time[d * 24].slice(0, 10);
    daily.time.push(t);
    daily.temperature_2m_max.push(Math.max(...sl('temperature_2m'))); daily.temperature_2m_min.push(Math.min(...sl('temperature_2m')));
    daily.sunrise.push(t + 'T06:38'); daily.sunset.push(t + 'T18:05'); daily.uv_index_max.push(Math.max(...sl('uv_index')));
    daily.precipitation_sum.push(round(sl('precipitation').reduce((a, b) => a + b, 0), 1));
    daily.precipitation_probability_max.push(Math.max(...sl('precipitation_probability')));
    daily.wind_speed_10m_max.push(Math.max(...sl('wind_speed_10m'))); daily.wind_direction_10m_dominant.push(65);
    daily.et0_fao_evapotranspiration.push(round(sl('et0_fao_evapotranspiration').reduce((a, b) => a + b, 0), 2));
    daily.weather_code.push(d === 10 ? 61 : 2);
  }
  const ci = 7 * 24 + now.getUTCHours();
  const current = { time: hourly.time[ci] };
  CURRENT.forEach(v => current[v] = hourly[v] ? hourly[v][ci] : null);
  return { latitude: lat, longitude: lon, elevation: 920, utc_offset_seconds: 19800, timezone: 'Asia/Kolkata', current, hourly, daily, fetchedAt: Date.now(), demo: true };
}
function demoAQ() {
  const hourly = { time: [], us_aqi: [], pm2_5: [], pm10: [], dust: [] };
  const now = new Date(Date.now() + 5.5 * 3600e3);
  for (let i = -48; i < 48; i++) {
    const t = new Date(now.getTime() + i * 3600e3); hourly.time.push(t.toISOString().slice(0, 13) + ':00');
    const hr = t.getUTCHours(); const v = 70 + 40 * Math.cos((hr - 8) / 24 * 2 * Math.PI);
    hourly.us_aqi.push(Math.round(v)); hourly.pm2_5.push(Math.round(v / 3)); hourly.pm10.push(Math.round(v / 2)); hourly.dust.push(8);
  }
  return { current: { us_aqi: 92, pm2_5: 31, pm10: 48, dust: 8, uv_index: 4 }, hourly };
}
function demoHistory() {
  const daily = { time: [], temperature_2m_max: [], temperature_2m_min: [], precipitation_sum: [], wind_speed_10m_max: [], relative_humidity_2m_mean: [], pressure_msl_mean: [], cloud_cover_mean: [] };
  for (let y = 2016; y <= 2025; y++) for (let d = 0; d < 365; d++) {
    const dt = new Date(Date.UTC(y, 0, 1 + d)); daily.time.push(dt.toISOString().slice(0, 10));
    const season = Math.cos((d - 105) / 365 * 2 * Math.PI); const mons = Math.max(0, Math.sin((d - 150) / 200 * Math.PI));
    daily.temperature_2m_max.push(28 + 4 * season - 2 * mons + Math.sin(d * 7.1 + y) * 1.5);
    daily.temperature_2m_min.push(18 + 3 * season + Math.sin(d * 3.3 + y) * 1.2);
    daily.precipitation_sum.push(mons > 0.3 && (d + y) % 3 === 0 ? 8 : ((d * y) % 17 === 0 ? 2 : 0));
    daily.wind_speed_10m_max.push(14 + 8 * mons); daily.relative_humidity_2m_mean.push(60 + 20 * mons - 8 * season);
    daily.pressure_msl_mean.push(1012 - 4 * mons); daily.cloud_cover_mean.push(30 + 50 * mons);
  }
  return daily;
}
