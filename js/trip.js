// Trip check: pick a destination, get the usual driving route, and read the weather at the
// destination and at a few named places on the way (localities, not every kilometre).
// Lists what to expect at each place at the time you'd pass it, with warnings and their reasons.
import * as api from './api.js';
import { state } from './state.js';
import { esc, fmtTemp, fmtWind, windUnit, distKm, round, maxOf, compass8 } from './util.js';

const THUNDER = new Set([95, 96, 99]);
const clock = t => new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

// Evenly spaced points along a line of [lon, lat] pairs, at the given distances (km) from the start.
function pointsAt(coords, kms) {
  const out = []; let acc = 0, j = 0;
  for (let i = 1; i < coords.length && j < kms.length; i++) {
    const [lo1, la1] = coords[i - 1], [lo2, la2] = coords[i];
    const seg = distKm(la1, lo1, la2, lo2);
    while (j < kms.length && acc + seg >= kms[j]) {
      const f = seg ? (kms[j] - acc) / seg : 0;
      out.push({ lat: la1 + (la2 - la1) * f, lon: lo1 + (lo2 - lo1) * f, km: kms[j] }); j++;
    }
    acc += seg;
  }
  return out;
}

// Heat island estimate from how built-up a place is (buildings and green spaces within 400 m, OpenStreetMap).
// Rough guide from city studies: dense, grey areas run about 1.5 to 3° warmer than open land in the
// evening and at night; by day the extra heat sits mostly in roofs and roads, and the air difference is smaller.
export function heatIsland(bu, isDay) {
  if (!bu || bu.buildings == null) return null;
  const perKm2 = bu.buildings / 0.503;
  let night = perKm2 < 150 ? 0 : perKm2 < 600 ? 0.5 : perKm2 < 1500 ? 1 : perKm2 < 3000 ? 1.7 : 2.5;
  if (bu.green >= 10) night -= 0.5; else if (bu.green >= 5) night -= 0.25;
  night = round(Math.max(0, night), 1);
  const now = isDay ? round(night * 0.45, 1) : night;
  const level = night >= 1.7 ? 'high' : night >= 1 ? 'moderate' : night > 0 ? 'low' : 'none';
  return { night, now, level, buildings: bu.buildings, green: bu.green };
}

export async function runTrip(dest, onProgress = () => {}) {
  const s = state.settings; const keys = s.keys || {};
  onProgress('Finding where you are…');
  const from = await currentPlace();
  onProgress('Getting the usual driving route…');
  const route = await api.drivingRoute(from, dest);
  const D = route.distance / 1000;
  if (D < 0.3) throw Object.assign(new Error('You are already there.'), { here: true });
  // Candidate points: about every 2.5 km in town, fewer but more spread on long drives.
  const n = Math.max(2, Math.min(10, Math.round(D / 2.5)));
  const cand = pointsAt(route.coords, Array.from({ length: n }, (_, k) => D * (k + 1) / (n + 1)));
  onProgress('Naming the places on the way…');
  const destName = dest.name.split(',')[0];
  const named = [];
  for (let k = 0; k < cand.length; k++) {
    const nm = await api.localityName(cand[k].lat, cand[k].lon);
    onProgress(`Naming the places on the way (${k + 1} of ${cand.length})…`);
    const short = (nm || '').split(',')[0];
    if (!short || short === from.short || short === destName || named.some(x => x.short === short)) continue;
    named.push({ ...cand[k], name: nm, short });
  }
  // Keep at most 6 places in between, spread along the route.
  let stops = named;
  if (stops.length > 6) stops = Array.from({ length: 6 }, (_, k) => named[Math.round(k * (named.length - 1) / 5)]);
  const t0 = Date.now(); const dur = route.duration * 1000 * 1.15; // a little extra for city traffic
  const pts = [
    { lat: from.lat, lon: from.lon, km: 0, name: from.name, short: from.short, role: 'start' },
    ...stops.map(p => ({ ...p, role: 'via' })),
    { lat: dest.lat, lon: dest.lon, km: D, name: dest.label || dest.name, short: destName, role: 'dest' }
  ].map(p => ({ ...p, eta: t0 + dur * (p.km / D) }));
  onProgress('Reading the weather and air along the route…');
  const ll = pts.map(p => [p.lat, p.lon]);
  const pad = 0.04; const lats = ll.map(p => p[0]), lons = ll.map(p => p[1]);
  const bbox = [Math.min(...lats) - pad, Math.min(...lons) - pad, Math.max(...lats) + pad, Math.max(...lons) + pad];
  const hoursAhead = Math.min(24, Math.ceil(dur / 3600e3) + 2);
  const [fc, air, bu, wq, mm] = await Promise.allSettled([
    api.pointsForecast(ll), api.pointsAir(ll), api.builtUp(ll),
    keys.waqi ? api.waqiStations(keys.waqi, bbox) : null,
    keys.mmUser && keys.mmPass ? api.meteomatics(keys.mmUser, keys.mmPass, ll, hoursAhead) : null
  ]);
  if (fc.status !== 'fulfilled') throw new Error('Could not read the weather. Check the connection.');
  pts.forEach((p, k) => {
    p.fc = fc.value[k]; p.air = air.value?.[k] || null; p.bu = bu.value?.[k] || null; p.mm = mm.value?.[k] || null;
    if (wq.value?.length) {
      const near = wq.value.map(st => ({ ...st, km: distKm(p.lat, p.lon, st.lat, st.lon) })).sort((a, b) => a.km - b.km)[0];
      if (near && near.km <= 5) p.station = { ...near, km: round(near.km, 1) };
    }
    readPoint(p, s);
  });
  return { from, dest, route, pts, km: round(D, 1), min: Math.round(dur / 60e3), made: t0,
    sources: { mm: mm.status === 'fulfilled' && !!mm.value, mmErr: mm.status === 'rejected' ? mm.reason : null, waqi: !!wq.value, waqiErr: wq.status === 'rejected' ? wq.reason : null, built: bu.value?.some(Boolean) } };
}

async function currentPlace() {
  const h = state.settings.home;
  const fix = await new Promise(res => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lon: p.coords.longitude }), () => res(null), { enableHighAccuracy: true, timeout: 12000, maximumAge: 5 * 60e3 });
  });
  if (fix) {
    const near = h && distKm(fix.lat, fix.lon, h.lat, h.lon) < 1;
    const name = near ? h.name : (state.here && distKm(fix.lat, fix.lon, state.here.lat, state.here.lon) < 1 ? state.here.name : await api.placeName(fix.lat, fix.lon));
    return { ...fix, name, short: String(name).split(',')[0] };
  }
  if (!h) throw new Error('Set your home place in Settings first.');
  return { lat: h.lat, lon: h.lon, name: h.name + ' (home)', short: h.name.split(',')[0] };
}

// Values at the hour you'd pass the place, and what they mean.
function readPoint(p, s) {
  const H = p.fc.hourly; const off = (p.fc.utc_offset_seconds || 0) * 1000;
  const iso = new Date(p.eta + off + 30 * 60e3).toISOString().slice(0, 13) + ':00'; // nearest hour
  let j = H.time.indexOf(iso); if (j < 0) j = 0;
  const v = k => H[k]?.[j] ?? null;
  const day = v('is_day') === 1;
  p.v = { T: v('temperature_2m'), FT: v('apparent_temperature'), RH: v('relative_humidity_2m'), PP: v('precipitation_probability'), R: v('precipitation'),
    code: v('weather_code'), WS: v('wind_speed_10m'), WD: v('wind_direction_10m'), G: v('wind_gusts_10m'), VIS: v('visibility'), UV: v('uv_index'), CAPE: v('cape'), CC: v('cloud_cover'), day };
  const pp3 = maxOf([0, 1, 2].map(d => H.precipitation_probability?.[j + d]));
  const dp = H.pressure_msl?.[j] != null && H.pressure_msl?.[j - 3] != null ? H.pressure_msl[j] - H.pressure_msl[j - 3] : null;
  if (p.mm?.times?.length) { // street-level value at the same hour
    const mi = p.mm.times.findIndex(t => Math.abs(new Date(t) - p.eta) <= 31 * 60e3);
    if (mi >= 0) p.street = { T: p.mm.T?.[mi], RH: p.mm.RH?.[mi], WS: p.mm.WS?.[mi], G: p.mm.G?.[mi], R: p.mm.R?.[mi] };
  }
  const aqi = p.station ? p.station.aqi : p.air?.current?.us_aqi ?? null;
  p.uhi = heatIsland(p.bu, day);
  const W = []; const wU = windUnit(s);
  const R = p.street?.R ?? p.v.R;
  if (THUNDER.has(p.v.code) || ((p.v.CAPE ?? 0) >= 1500 && (pp3 ?? 0) >= 40))
    W.push({ warn: true, t: 'Thunderstorm risk', w: `Unstable air${p.v.CAPE ? ` (CAPE ${Math.round(p.v.CAPE)} J/kg)` : ''} can build storm clouds quickly. Rain chance ${pp3 ?? 0}%.` });
  else if ((p.v.PP ?? 0) >= 50 || (R ?? 0) >= 0.5)
    W.push({ warn: true, t: `Rain likely (${p.v.PP ?? '–'}%)`, w: `${R ? `About ${round(R, 1)} mm in that hour. ` : ''}Roads may be wet and slow; low spots can flood in heavy showers.` });
  else if ((p.v.PP ?? 0) >= 30) W.push({ warn: false, t: `Chance of a shower (${p.v.PP}%)`, w: 'Keep an umbrella handy.' });
  const G = p.street?.G ?? p.v.G;
  if ((G ?? 0) >= 40) W.push({ warn: true, t: `Gusty: up to ${fmtWind(G, s)} ${wU}`, w: `From the ${compass8(p.v.WD)}. Two-wheelers feel it most; watch for falling branches.` });
  if (p.v.VIS != null && p.v.VIS < 2000) W.push({ warn: true, t: `Mist or fog: visibility about ${p.v.VIS < 1000 ? Math.round(p.v.VIS) + ' m' : round(p.v.VIS / 1000, 1) + ' km'}`, w: 'Moist air near the ground has cooled to its dew point. Drive with low beams.' });
  else if (p.v.VIS != null && p.v.VIS < 5000) W.push({ warn: false, t: 'Hazy', w: `Visibility about ${round(p.v.VIS / 1000, 1)} km.` });
  if ((p.v.FT ?? 0) >= 38) W.push({ warn: true, t: `Very hot: feels like ${fmtTemp(p.v.FT, s)}°`, w: 'Carry water and avoid long waits in the sun.' });
  else if ((p.v.FT ?? 0) >= 34) W.push({ warn: false, t: `Hot: feels like ${fmtTemp(p.v.FT, s)}°`, w: 'Heat builds up in traffic and on open roads.' });
  if (day && (p.v.UV ?? 0) >= 8) W.push({ warn: false, t: `UV very high (${Math.round(p.v.UV)})`, w: 'Cover up if you will be outside for long.' });
  if (aqi != null && aqi > 100) W.push({ warn: aqi > 150, t: `Air ${aqi > 200 ? 'very unhealthy' : aqi > 150 ? 'unhealthy' : 'unhealthy for sensitive people'}: AQI ${aqi}`,
    w: p.station ? `Monitor reading at ${p.station.name.split(',')[0]}, ${p.station.km} km away. A mask helps on two-wheelers.` : 'Model estimate for the area (about 40 km detail). A mask helps on two-wheelers.' });
  if (p.uhi && p.uhi.night >= 1) W.push({ warn: false, t: `Heat island: ${p.uhi.level} (estimate)`,
    w: `About ${p.uhi.buildings.toLocaleString('en-IN')} buildings and ${p.uhi.green} green spaces within 400 m. Built-up areas like this run about +${p.uhi.night}° warmer than open land in the evening and at night${day ? `, about +${p.uhi.now}° in the daytime air` : ''}. Estimated from map data, not measured.` });
  if (dp != null && dp <= -2) W.push({ warn: true, t: 'Pressure falling fast', w: `Down ${round(-dp, 1)} hPa in 3 hours here, which can come before wind and rain.` });
  p.warns = W;
}

// ---------- screen ----------
export function tripHead(res, s) {
  const warn = res.pts.flatMap(p => p.warns.filter(w => w.warn).map(w => ({ ...w, p })));
  const d = res.pts[res.pts.length - 1];
  const verdict = !warn.length ? 'All clear for this trip' : warn.length === 1 ? `Watch for: ${warn[0].t.toLowerCase()} at ${warn[0].p.short}` : `${warn.length} things to watch on the way`;
  return `<div class="headrow"><span class="place">${esc(d.short)}</span><span class="dot">·</span><span class="big">${d.street?.T != null ? fmtTemp(d.street.T, s) : fmtTemp(d.v.T, s)}°</span><span class="dot">·</span><span class="alt">${res.km >= 20 ? Math.round(res.km) : res.km}<span class="unit">km</span></span></div>
    <div class="small" style="opacity:.85;margin-top:4px">About ${res.min < 60 ? res.min + ' min' : Math.floor(res.min / 60) + ' h ' + (res.min % 60) + ' min'} by road${res.route.roads?.length ? ' via ' + esc(res.route.roads.slice(0, 2).join(' and ')) : ''}. Arrive about ${clock(d.eta)}.</div>
    <div class="verdict ${warn.length ? 'warn' : ''}">${esc(verdict)}</div>`;
}

export function tripSheet(res, s) {
  const wU = windUnit(s);
  const allWarn = res.pts.flatMap(p => p.warns.filter(w => w.warn).map(w => `<li class="warn"><div class="t">${esc(p.short)}, about ${clock(p.eta)}: ${esc(w.t)}</div><div class="w">${esc(w.w)}</div></li>`));
  const hot = res.pts.filter(p => p.uhi).sort((a, b) => b.uhi.night - a.uhi.night)[0];
  const temps = res.pts.map(p => p.street?.T ?? p.v.T).filter(v => v != null);
  const spread = temps.length ? Math.max(...temps) - Math.min(...temps) : 0;
  const notes = [];
  if (hot && hot.uhi.night >= 1) notes.push(`<li><div class="t">Most built-up on the way: ${esc(hot.short)}</div><div class="w">Heat island estimate +${hot.uhi.night}° in the evening compared with open land.</div></li>`);
  if (spread >= 1.5) { const a = res.pts.reduce((m, p) => ((p.street?.T ?? p.v.T) > (m.street?.T ?? m.v.T) ? p : m)); notes.push(`<li><div class="t">Warmest stretch near ${esc(a.short)}</div><div class="w">Temperatures along the route differ by about ${round(spread, 1)}°.</div></li>`); }
  const summary = allWarn.length ? `<h3>Warnings</h3><ul class="tl">${allWarn.join('')}</ul>` : `<h3>Summary</h3><ul class="tl"><li><div class="t">No warnings on this route</div><div class="w">No rain, storms, strong gusts, fog or poor air expected at the times you'd pass.</div></li>${notes.join('')}</ul>`;
  const stops = res.pts.map(p => {
    const T = p.street?.T ?? p.v.T; const RH = p.street?.RH ?? p.v.RH; const WS = p.street?.WS ?? p.v.WS;
    const aqi = p.station ? p.station.aqi : p.air?.current?.us_aqi;
    const facts = [`${fmtTemp(T, s)}°`, RH != null ? `humidity ${Math.round(RH)}%` : '', WS != null ? `wind ${fmtWind(WS, s)} ${wU}` : '', p.v.PP != null ? `rain ${p.v.PP}%` : '', aqi != null ? `AQI ${aqi}${p.station ? '' : ' (model)'}` : ''].filter(Boolean).join(' · ');
    const role = p.role === 'start' ? 'Start' : p.role === 'dest' ? 'Destination' : `${round(p.km, 1)} km`;
    const list = p.warns.length ? p.warns.map(w => `<div class="tw ${w.warn ? 'warn' : ''}"><b>${esc(w.t)}.</b> ${esc(w.w)}</div>`).join('') : '<div class="tw">Clear: nothing notable.</div>';
    return `<li class="${p.warns.some(w => w.warn) ? 'warn' : ''}"><div class="t">${clock(p.eta)} · ${esc(p.short)} <span class="muted small">${role}</span></div><div class="w">${facts}${p.street ? ' <span class="srcchip">90 m</span>' : ''}</div>${list}</li>`;
  }).join('');
  const co2 = res.pts[0].air?.current?.carbon_dioxide;
  const src = res.sources;
  const srcNote = [
    src.mm ? 'Street-level weather (90 m): Meteomatics.' : src.mmErr ? `Meteomatics not used: ${esc(src.mmErr.auth ? 'login not accepted' : src.mmErr.limit ? 'daily allowance used' : 'could not be reached')}.` : '',
    src.waqi ? 'Air monitors: World Air Quality Index Project (aqicn.org) and the agencies that run them; used when a monitor is within 5 km.' : src.waqiErr ? 'Air monitors not used: WAQI token not accepted or unreachable.' : 'Air quality is a model estimate. Add a free WAQI token in Settings for live monitor readings.',
    src.built ? 'Heat island: estimated from buildings and green spaces on OpenStreetMap (Overpass).' : 'Heat island estimate unavailable just now (map data service busy).'
  ].filter(Boolean).join(' ');
  return `${summary}
    <h3>On the way</h3><ul class="tl trip">${stops}</ul>
    ${co2 != null ? `<div class="card small"><b>CO₂ (area-wide): about ${Math.round(co2)} ppm</b><div class="muted">From the CAMS model on a grid about 40 km wide, so every place on this route gets the same value. No service measures CO₂ street by street; busy junctions in slow traffic have more locally.</div></div>` : ''}
    <div class="credit">Route: OSRM (OpenStreetMap), usual driving route without live traffic. Times are estimates. Weather: Open-Meteo.com (CC BY 4.0). ${srcNote} Checked at ${clock(res.made)}.</div>`;
}
