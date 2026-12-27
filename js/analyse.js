// Analyse: Start/Stop sessions that log position, height and readings and note meaningful changes.
// In the browser a web app only runs while it is open, so tracking needs the screen on (we hold a wake lock).
// In the Android app a foreground service keeps GPS running with the screen off, shown by a "Tracking" notification,
// and the phone's barometer (if it has one) gives measured pressure.
/* global L */
import { state } from './state.js';
import { makeMap, layerButtons } from './map.js';
import * as api from './api.js';
import { prep, pressureTrend, terrainKind } from './rules.js';
import { ring } from './ring.js';
import { esc, fmtTemp, fmtWind, windUnit, distKm, minOf, maxOf, round, compass8, angDiff, h, fmtTime } from './util.js';
import { notify, askPermission } from './notify.js';
import { NATIVE, Plugins, baroStart, baroRead, baroStop } from './native.js';

const KEY = 'wx.sessions.v1';
const LAPSE = 6.5;
let root, mapCtl, route, sess = null, watchId = null, nativeWatch = null, wake = null, tick = null, busy = false;
const BG = () => NATIVE && Plugins.BackgroundGeolocation;

const loadSessions = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
const saveSessions = a => { try { localStorage.setItem(KEY, JSON.stringify(a.slice(0, 30))); } catch {} };

export function initAnalyse(el) {
  root = el;
  root.innerHTML = `<div class="amap"><div class="map" id="a-map"></div><div class="layers" id="a-layers"></div></div>
    <div class="abot"><div class="blue" id="a-blue"></div><div class="sheet" id="a-sheet"></div></div>`;
  renderIdle();
}
export function showAnalyse() {
  const h0 = state.settings.home;
  if (!mapCtl) {
    mapCtl = makeMap(root.querySelector('#a-map'), { lat: h0?.lat ?? 20, lon: h0?.lon ?? 78, zoom: 14, overlay: null, maxZoom: 17 });
    layerButtons(mapCtl, root.querySelector('#a-layers'));
    route = L.polyline([], { color: '#1f9ea3', weight: 5, opacity: .9 }).addTo(mapCtl.map);
    if (!sess && navigator.geolocation) navigator.geolocation.getCurrentPosition(p => mapCtl.setView(p.coords.latitude, p.coords.longitude, 14), () => {}, { enableHighAccuracy: true, timeout: 15000 });
  }
  setTimeout(() => mapCtl.map.invalidateSize(), 60);
}

function renderIdle() {
  root.querySelector('#a-blue').innerHTML = `<div class="ready"><div><div class="lbl">Ready</div><div class="sub">Logs your route, height and the weather around you, and notes what changes. ${BG() ? 'Keeps going with the screen off.' : 'Keep the app open while tracking.'}</div></div><button class="startbtn" id="a-start">Start</button></div>`;
  root.querySelector('#a-start').onclick = start;
  const list = loadSessions();
  root.querySelector('#a-sheet').innerHTML = `<h3>Past sessions</h3>` + (list.length ? `<div class="card">${list.map((s, k) => `
    <div class="sess" data-k="${k}"><div><b>${new Date(s.start).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${new Date(s.start).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</b><div class="small muted">${s.summary?.line || ''}</div></div><div class="small muted">${s.summary?.dur || ''}</div></div>`).join('')}</div>`
    : `<div class="empty">No sessions yet. Tap Start before a walk, a drive up a hill or a trip to the coast.</div>`);
  root.querySelectorAll('.sess').forEach(e => e.onclick = () => showSummary(loadSessions()[+e.dataset.k]));
}

async function start() {
  if (!BG() && !navigator.geolocation) { alert('This phone browser has no location access.'); return; }
  sess = { start: Date.now(), points: [], notes: [], lastNoteH: null, fc: null, fcAt: 0, fcPos: null, base: null, lastWind: null, baro: false, baro0: null };
  route.setLatLngs([]);
  if (BG()) {
    // Android 13+ needs notification permission to show the "Tracking" notification that keeps GPS alive.
    await askPermission();
    try {
      nativeWatch = await Plugins.BackgroundGeolocation.addWatcher({
        backgroundTitle: 'Tracking',
        backgroundMessage: 'Weather analysis is logging your route. Open the app and tap Stop to end.',
        requestPermissions: true, stale: false, distanceFilter: 10
      }, (loc, err) => {
        if (err) {
          if (err.code === 'NOT_AUTHORIZED' && sess) {
            addNote(null, 'Location is not allowed', 'Allow location for Weather analysis to track your route.');
            if (confirm('Weather analysis needs your location to track. Open its settings now?')) Plugins.BackgroundGeolocation.openSettings();
          }
          return;
        }
        if (loc && sess) onPos({ timestamp: loc.time || Date.now(), coords: { latitude: loc.latitude, longitude: loc.longitude, altitude: loc.altitude, accuracy: loc.accuracy ?? 30 } });
      });
    } catch (e) { addNote(null, 'Could not start tracking', e?.message || 'Location could not be started.'); }
    sess.baro = await baroStart();
  } else {
    try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; }
    document.addEventListener('visibilitychange', rewake);
    watchId = navigator.geolocation.watchPosition(onPos, err => addNote(null, 'Location problem', err.message || 'Could not read location.'), { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  }
  tick = setInterval(() => { renderRunning(); if (Date.now() - sess.fcAt > 10 * 60e3) refreshWeather(true); }, 1000);
  renderRunning();
}
async function rewake() { if (sess && document.visibilityState === 'visible') { try { wake = await navigator.wakeLock?.request('screen'); } catch {} } }

function addNote(t, title, why, warn = false) {
  const n = { t: t || Date.now(), title, why, warn }; sess.notes.unshift(n);
  if (warn || sess.notes.length <= 12) notify('a.' + n.t, title, why);
  renderRunning();
}

async function onPos(p) {
  const c = p.coords; const pt = { t: p.timestamp, lat: c.latitude, lon: c.longitude, gpsAlt: c.altitude, acc: c.accuracy, h: null };
  const prev = sess.points[sess.points.length - 1];
  if (prev && distKm(prev.lat, prev.lon, pt.lat, pt.lon) * 1000 < Math.max(25, c.accuracy * 0.6) && pt.t - prev.t < 60e3) return; // ignore jitter
  if (sess.baro) pt.baro = await baroRead();
  sess.points.push(pt); route.addLatLng([pt.lat, pt.lon]); mapCtl.setView(pt.lat, pt.lon);
  if (!busy) resolveHeights();
  // Timers are slowed down while the screen is off, so new positions also trigger the 10-minute weather refresh.
  if (!sess.fcPos || distKm(sess.fcPos[0], sess.fcPos[1], pt.lat, pt.lon) > 3 || Date.now() - sess.fcAt > 10 * 60e3) refreshWeather();
}

async function resolveHeights() {
  busy = true;
  try {
    const todo = sess.points.filter(p => p.h == null).slice(-100);
    if (todo.length) {
      const hs = await api.elevations(todo.map(p => [p.lat, p.lon]));
      todo.forEach((p, k) => { p.h = hs[k] ?? (p.gpsAlt != null ? Math.round(p.gpsAlt) : null); });
      analyse();
    }
  } finally { busy = false; }
}

async function refreshWeather(timed = false) {
  const p = sess.points[sess.points.length - 1]; if (!p) return;
  sess.fcPos = [p.lat, p.lon]; sess.fcAt = Date.now();
  try {
    const fc = await api.forecast(p.lat, p.lon, { maxAge: 10 * 60e3 });
    const prevFc = sess.fc; sess.fc = fc;
    const tr = terrainKind(await api.terrain(p.lat, p.lon));
    const coast = await api.coastDistance(p.lat, p.lon).catch(() => null);
    sess.ctx = prep(fc, { terrain: tr, coast });
    if (!sess.base) sess.base = { T: fc.current.temperature_2m, P: fc.current.pressure_msl, WD: fc.current.wind_direction_10m, WS: fc.current.wind_speed_10m };
    weatherNotes(prevFc, fc, tr, coast);
    analyse();
  } catch { /* offline: keep logging position */ }
}

// Estimated readings at the user's own height: model value corrected with the lapse rate.
function readingsAt(p) {
  if (!sess.fc || p.h == null) return null;
  const c = sess.fc.current; const dz = p.h - (sess.fc.elevation ?? p.h);
  const T = c.temperature_2m - dz * LAPSE / 1000;
  const P = c.pressure_msl * Math.pow(1 - 2.25577e-5 * p.h, 5.25588); // pressure at your height
  return { T, P, WS: c.wind_speed_10m, WD: c.wind_direction_10m };
}

function analyse() {
  const pts = sess.points.filter(p => p.h != null); if (!pts.length) return;
  const p = pts[pts.length - 1]; const r = readingsAt(p); if (r) { p.T = r.T; p.P = r.P; p.WS = r.WS; }
  if (p.baro != null) { p.P = p.baro; baroNotes(p); }
  if (sess.lastNoteH == null) sess.lastNoteH = p.h;
  const dz = p.h - sess.lastNoteH;
  if (Math.abs(dz) >= 100) {
    const dT = dz * LAPSE / 1000; const dP = dz * 0.115;
    addNote(p.t, `${dz > 0 ? 'Climbed' : 'Dropped'} ${Math.round(Math.abs(dz))} m: expect about ${round(Math.abs(dT), 1)}° ${dz > 0 ? 'cooler' : 'warmer'}`,
      `Air cools about 6.5° per 1,000 m of height. Pressure at your height is about ${Math.round(Math.abs(dP))} hPa ${dz > 0 ? 'lower' : 'higher'} because of the height change, not the weather.`);
    sess.lastNoteH = p.h;
  }
  renderRunning();
}

// Measured pressure from the phone. Height changes alone move pressure by about 0.12 hPa per metre,
// so we take that out and look at what is left: that part is the weather.
function baroNotes(p) {
  const adj = p.baro + p.h * 0.12;
  if (!sess.baro0) { sess.baro0 = { adj, t: p.t }; sess.baroRef = { adj, t: p.t }; return; }
  const ref = sess.baroRef; const hrs = (p.t - ref.t) / 3600e3;
  if (hrs < 0.5) return;
  const d = adj - ref.adj; const rate = d / Math.max(hrs, 1) * 3; // hPa per 3 hours
  if (d <= -1.5 && rate <= -1.5) {
    addNote(p.t, `Air pressure is falling: ${round(-d, 1)} hPa in ${hrs < 1.5 ? Math.round(hrs * 60) + ' min' : round(hrs, 1) + ' h'}`,
      'Measured by your phone, with the effect of your height changes taken out. A steady fall often comes before wind, cloud or rain.', rate <= -3);
    sess.baroRef = { adj, t: p.t };
  } else if (d >= 1.5 && rate >= 1.5) {
    addNote(p.t, `Air pressure is rising: ${round(d, 1)} hPa`, 'Measured by your phone. Rising pressure usually means settling, clearer weather.');
    sess.baroRef = { adj, t: p.t };
  } else if (hrs > 3) sess.baroRef = { adj, t: p.t };
}

function weatherNotes(prev, fc, tr, coast) {
  const c = fc.current; const s = state.settings; const day = c.is_day === 1;
  if (tr && tr.relief > 150 && !sess.slopeNoted) {
    sess.slopeNoted = true;
    addNote(null, day ? 'Sunny slopes here: upslope breeze likely' : 'Hilly ground here: cool air drains downhill',
      day ? 'Sun-warmed air creeps up the slopes in the daytime (anabatic wind), so the wind may blow up the valley toward the hills.' : `After dark, air cooling on the slopes slides down toward the ${tr.downhill} (katabatic wind), and hollows get colder.`);
  }
  if (coast && coast.km <= 30 && !sess.coastNoted) {
    sess.coastNoted = true;
    addNote(null, `Within ${coast.km} km of the sea`, day ? 'In the afternoon a sea breeze can set in, bringing cooler, moister air.' : 'At night a land breeze may blow out toward the sea.');
  }
  if (prev) {
    const pc = prev.current;
    if (angDiff(c.wind_direction_10m, pc.wind_direction_10m) >= 70 && c.wind_speed_10m >= 8) addNote(null, `Wind turned to the ${compass8(c.wind_direction_10m)}`, 'A wind shift with falling pressure can mark a front or a sea breeze arriving.');
    if (c.temperature_2m - pc.temperature_2m <= -2) addNote(null, 'Temperature dropped about ' + Math.round(pc.temperature_2m - c.temperature_2m) + '° around you', 'Cooler air is moving through, maybe rain-cooled air or a breeze.', true);
  }
  const ctx = sess.ctx; const pt = ctx ? pressureTrend(ctx, ctx.i0) : null;
  if (pt != null && pt <= -1.2 && !sess.pNoted) { sess.pNoted = true; addNote(null, 'Pressure is falling beyond its daily tide', `About ${pt} hPa in 3 hours. A change of weather may follow in the next half day.`, pt <= -2); }
  const pp = ctx ? Math.max(...[1, 2].map(k => ctx.H.precipitation_probability?.[ctx.i0 + k] ?? 0)) : 0;
  if (pp >= 50 && !sess.rainNoted) { sess.rainNoted = true; addNote(null, `Rain likely within 2 hours (${pp}%)`, 'Forecast for where you are now.', true); }
}

function stats(key) { const v = sess.points.map(p => p[key]).filter(x => x != null); return { min: minOf(v), max: maxOf(v), cur: v[v.length - 1] ?? null }; }
function dist() { let d = 0; for (let i = 1; i < sess.points.length; i++) d += distKm(sess.points[i - 1].lat, sess.points[i - 1].lon, sess.points[i].lat, sess.points[i].lon); return d; }
const dur = ms => { const m = Math.floor(ms / 60e3), hh = Math.floor(m / 60); return hh ? `${hh} h ${m % 60} min` : `${m} min`; };

function renderRunning() {
  if (!sess) return; const s = state.settings;
  const el = Date.now() - sess.start; const hh = Math.floor(el / 3600e3), mm = Math.floor(el / 60e3) % 60, ss = Math.floor(el / 1000) % 60;
  // With the phone's barometer, the pressure ring shows only measured values (not a mix with forecast estimates).
  const H = stats('h'), T = stats('T'), W = stats('WS'), P = sess.baro && sess.points.some(p => p.baro != null) ? stats('baro') : stats('P');
  const B = { fill: 'rgba(255,255,255,.16)', accent: '#a8e3df', track: 'rgba(255,255,255,.22)', halo: 'rgba(255,255,255,.08)', light: true, size: 76 };
  root.querySelector('#a-blue').innerHTML = `<div class="ready"><div><div class="small" style="opacity:.8">Tracking · ${round(dist(), 1)} km</div><div class="timer">${hh ? hh + ':' : ''}${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}</div></div><button class="stopbtn" id="a-stop">Stop</button></div>
    <div class="rings4">
      <div>${ring({ ...B, value: H.cur ?? '–', unit: 'm', cur: H.cur, min: H.min, max: H.max, minLabel: H.min != null ? Math.round(H.min) : '', maxLabel: H.max != null ? Math.round(H.max) : '' })}<div>Height</div></div>
      <div>${ring({ ...B, value: T.cur != null ? fmtTemp(T.cur, s) : '–', unit: '°', cur: T.cur, min: T.min, max: T.max, minLabel: T.min != null ? fmtTemp(T.min, s) : '', maxLabel: T.max != null ? fmtTemp(T.max, s) : '' })}<div>Temp</div></div>
      <div>${ring({ ...B, value: W.cur != null ? fmtWind(W.cur, s) : '–', unit: windUnit(s), cur: W.cur, min: W.min, max: W.max, minLabel: W.min != null ? fmtWind(W.min, s) : '', maxLabel: W.max != null ? fmtWind(W.max, s) : '' })}<div>Wind</div></div>
      <div>${ring({ ...B, value: P.cur != null ? Math.round(P.cur) : '–', unit: 'hPa', cur: P.cur, min: P.min, max: P.max, minLabel: P.min != null ? Math.round(P.min) : '', maxLabel: P.max != null ? Math.round(P.max) : '' })}<div>${sess.baro ? 'Pressure (phone)' : 'Pressure'}</div></div>
    </div>`;
  root.querySelector('#a-stop').onclick = stop;
  root.querySelector('#a-sheet').innerHTML = `<h3>Changes noticed</h3>` + (sess.notes.length ? `<ul class="tl">${sess.notes.map(n => `<li class="${n.warn ? 'warn' : ''}"><div class="t">${new Date(n.t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}: ${esc(n.title)}</div><div class="w">${esc(n.why)}</div></li>`).join('')}</ul>` : `<div class="empty">Nothing yet. Notes appear when height, wind, pressure or temperature change in a meaningful way.</div>`)
    + `<div class="credit">${sess.baro ? 'Pressure is measured by your phone at your height. Temperature is estimated for your height from the forecast model and the ground height under you.' : 'Temperature and pressure are estimated for your height from the forecast model and the ground height under you, not measured by the phone.'} Ground heights: Open-Meteo elevation (90 m grid).${BG() ? ' Tracking continues with the screen off.' : !wake ? ' Screen wake lock is not available, so keep the screen on yourself.' : ''}</div>`;
}

function stop() {
  if (nativeWatch != null) { Plugins.BackgroundGeolocation.removeWatcher({ id: nativeWatch }).catch(() => {}); nativeWatch = null; baroStop(); }
  if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  clearInterval(tick); document.removeEventListener('visibilitychange', rewake);
  try { wake?.release(); } catch {} wake = null;
  const H = stats('h'), T = stats('T'); const s = state.settings;
  let gain = 0; const hs = sess.points.map(p => p.h).filter(x => x != null); for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i - 1]) gain += hs[i] - hs[i - 1];
  const summary = {
    dur: dur(Date.now() - sess.start), km: round(dist(), 1),
    line: `${round(dist(), 1)} km · ${H.min != null ? `${Math.round(H.min)}–${Math.round(H.max)} m` : 'height n/a'} · ${sess.notes.length} notes`,
    hmin: H.min, hmax: H.max, gain: Math.round(gain), tmin: T.min, tmax: T.max
  };
  const thin = sess.points.filter((p, i, a) => a.length < 400 || i % Math.ceil(a.length / 400) === 0).map(p => ({ t: p.t, lat: round(p.lat, 5), lon: round(p.lon, 5), h: p.h }));
  const rec = { start: sess.start, end: Date.now(), summary, notes: sess.notes, points: thin };
  const list = loadSessions(); list.unshift(rec); saveSessions(list);
  sess = null; renderIdle(); showSummary(rec);
}

function showSummary(rec) {
  if (!rec) return; const s = state.settings; const sm = rec.summary;
  const m = h('div', { class: 'modal', onclick: e => { if (e.target === m) m.remove(); } });
  m.innerHTML = `<div class="box"><h2 style="margin:0 0 6px;font-weight:500">Session summary</h2>
    <div class="muted small">${new Date(rec.start).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · ${sm.dur}</div>
    <table class="cmp" style="margin:12px 0"><tr><td>Distance</td><td>${sm.km} km</td></tr><tr><td>Height</td><td>${sm.hmin != null ? Math.round(sm.hmin) + ' to ' + Math.round(sm.hmax) + ' m' : 'n/a'}</td></tr><tr><td>Climbed in total</td><td>${sm.gain} m</td></tr><tr><td>Temperature (estimated)</td><td>${sm.tmin != null ? fmtTemp(sm.tmin, s) + '° to ' + fmtTemp(sm.tmax, s) + '°' : 'n/a'}</td></tr></table>
    <h3>What changed</h3>${rec.notes.length ? `<ul class="tl">${[...rec.notes].reverse().map(n => `<li class="${n.warn ? 'warn' : ''}"><div class="t">${new Date(n.t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}: ${esc(n.title)}</div><div class="w">${esc(n.why)}</div></li>`).join('')}</ul>` : '<div class="empty">No meaningful changes were noticed.</div>'}
    <div class="btnrow" style="margin-top:12px"><button class="btn" id="m-close">Close</button><button class="btn ghost" id="m-del">Delete session</button></div></div>`;
  document.body.append(m);
  m.querySelector('#m-close').onclick = () => m.remove();
  m.querySelector('#m-del').onclick = () => { saveSessions(loadSessions().filter(x => x.start !== rec.start)); m.remove(); renderIdle(); };
  if (rec.points?.length && route) { route.setLatLngs(rec.points.map(p => [p.lat, p.lon])); try { mapCtl.map.fitBounds(route.getBounds(), { padding: [30, 30] }); } catch {} }
}
