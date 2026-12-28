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

export async function getJSON(url, timeoutMs = 20000) {
  // In the Android app, requests go through the phone's own network stack, which keeps working
  // while the app is in the background (the WebView slows its own requests down there).
  if (NATIVE && Plugins.CapacitorHttp) {
    const r = await Plugins.CapacitorHttp.get({ url, headers: { 'User-Agent': APP_UA, Accept: 'application/json' }, connectTimeout: timeoutMs, readTimeout: timeoutMs, responseType: 'json' });
    if (r.status < 200 || r.status >= 300) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  }
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal });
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
