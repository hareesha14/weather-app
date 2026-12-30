// Analyse has two parts:
// 1. Track as you move: Start/Stop sessions that take a reading every 2 minutes while you move and every
//    10 minutes while you stay put (position, height, the phone's barometer if it has one) and note
//    meaningful changes. Weather data changes every 15 to 60 minutes, so more often only uses battery.
// 2. Trip check (trip.js): pick a destination and see what to expect along the route.
// - Android app: the phone's own recorder service takes the readings and writes them to a file, so the
//   session keeps going with the screen off and survives the app view being closed. The app reads the file.
// - Browser: readings are taken while the page is open (we hold a screen wake lock).
// Sessions are saved as they run, so a crash or a closed app never loses the log.
/* global L */
import { state } from './state.js';
import { makeMap, layerButtons } from './map.js';
import * as api from './api.js';
import { prep, pressureTrend, terrainKind } from './rules.js';
import { ring } from './ring.js';
import { esc, fmtTemp, fmtWind, windUnit, distKm, minOf, maxOf, round, compass8, angDiff, h } from './util.js';
import { notify } from './notify.js';
import { NATIVE, Plugins } from './native.js';
import { makeSlider } from './slide.js';
import { attachSearch } from './search.js';
import { runTrip, tripHead, tripSheet } from './trip.js';
import { MODES, CITY_KM, newCity, cityPosition, cityRun } from './city.js';
import { T as theme } from './theme.js';
import { pushBack, registerPanel } from './back.js';
import { swipeDown } from './swipe.js';

const KEY = 'wx.sessions.v1';
const ACTIVE = 'wx.active.v1';
const STILL = 600;    // seconds between readings while staying put (both modes)
const MODEKEY = 'wx.amode.v1'; // City or Long trip, and whether you picked it yourself
const LAPSE = 6.5;
const REC = () => NATIVE && Plugins.Recorder;
const DRIVE = api.DEMO && new URLSearchParams(location.search).has('drive');
let root, mapCtl, route, slider, mode = 'track', tripLayer = null, tripRes = null, tripBusy = false, sess = null, watchId = null, wake = null, tick = null, pullTimer = null, sampler = null;
let lastFix = null, pulling = false, pullAgain = false, processing = false, processAgain = false, saveT = null, recStatus = null, listening = false, sheetSig = '', blueSig = '';

const loadPick = () => { try { return { m: 'city', manual: false, why: '', ...JSON.parse(localStorage.getItem(MODEKEY)) }; } catch { return { m: 'city', manual: false, why: '' }; } };
const savePick = p => { try { localStorage.setItem(MODEKEY, JSON.stringify(p)); } catch {} };
const cfg = () => MODES[sess?.mode] || MODES.long; // sessions from before the modes existed run as Long trip
const loadSessions = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
const saveSessions = a => { try { localStorage.setItem(KEY, JSON.stringify(a.slice(0, 30))); } catch {} };
const time = t => new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

// ---------- saving the running session ----------
function saveActive(now = false) {
  if (!sess) return;
  clearTimeout(saveT);
  const write = () => { if (sess) try { localStorage.setItem(ACTIVE, JSON.stringify(sess)); } catch { /* storage full: keep going */ } };
  if (now) write(); else saveT = setTimeout(write, 1500);
}
const loadActive = () => { try { return JSON.parse(localStorage.getItem(ACTIVE)); } catch { return null; } };
const newSession = (t, mode = 'long', manual = false) => ({ mode, modeManual: manual, city: mode === 'city' ? newCity() : null, ref: null, baroBuf: [], start: t, points: [], route: [], notes: [], flags: {}, lastNoteH: null, baroRef: null, lastHour: null, done: 0, nativeIdx: 0, lastH: null, fcPos: null, fcAt: 0 });

export function initAnalyse(el) {
  root = el;
  root.innerHTML = `<div class="amap"><div class="map" id="a-map"></div><div class="layers" id="a-layers"></div></div>
    <div class="panel" id="a-panel"><div class="mapfoot"><div class="rbtns" id="a-rbtns"></div></div><div class="blue" id="a-blue"><div class="handle"></div><div id="a-head"></div></div><div class="sheet" id="a-sheet"></div></div>`;
  slider = makeSlider(root.querySelector('#a-panel'), root.querySelector('#a-blue'), root.querySelector('#a-sheet'));
  registerPanel('analyse', slider);
  renderIdle();
  restore();
}

export function showAnalyse() {
  const h0 = state.settings.home;
  if (!mapCtl) {
    mapCtl = makeMap(root.querySelector('#a-map'), { lat: h0?.lat ?? 20, lon: h0?.lon ?? 78, zoom: 14, overlay: null, maxZoom: 17, ctlHost: root.querySelector('#a-rbtns') });
    layerButtons(mapCtl, root.querySelector('#a-layers'));
    mapCtl.setOffset(Math.round(root.querySelector('#a-blue').offsetHeight / 2));
    route = L.polyline(sess ? sess.route : [], { color: theme().route, weight: 5, opacity: .9 }).addTo(mapCtl.map);
    const lastPt = sess?.route?.[sess.route.length - 1];
    if (lastPt) mapCtl.setView(lastPt[0], lastPt[1], 15);
  }
  // Not tracking: show where you are now, not an old session's route.
  if (!sess && mode === 'track') resetMap();
  setTimeout(() => { mapCtl.map.invalidateSize(); slider.refresh(); }, 60);
  if (sess) { pull(); renderRunning(true); }
}

// Clears any past route and centres the map on the phone's position (or home when there is no fix).
function resetMap() {
  if (!mapCtl) return;
  route?.setLatLngs([]);
  const h0 = state.settings.home, here = state.here?.gps;
  if (here) mapCtl.setView(here.lat, here.lon, 14); else if (h0) mapCtl.setView(h0.lat, h0.lon, 14);
  if (navigator.geolocation) navigator.geolocation.getCurrentPosition(p => { if (!sess && mode === 'track') mapCtl.setView(p.coords.latitude, p.coords.longitude, 14); }, () => {}, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60e3 });
}

function renderIdle() {
  const tabs = `<div class="seg modes nodrag"><button data-m="track" class="${mode === 'track' ? 'on' : ''}">Track as I move</button><button data-m="trip" class="${mode === 'trip' ? 'on' : ''}">Check a trip</button></div>`;
  const head = root.querySelector('#a-head');
  if (mode === 'trip') {
    head.innerHTML = tabs + (tripRes ? `<div style="margin-top:12px">${tripHead(tripRes, state.settings)}</div>` : `<div class="lbl" style="margin-top:12px">Where are you going?</div>`)
      + `<div class="tripq"><input type="search" id="a-dest" placeholder="${tripRes ? 'Check another place' : 'Destination, e.g. MG Road, Bengaluru'}" autocomplete="off"><ul class="results hidden" id="a-res"></ul></div>`;
    attachSearch(head.querySelector('#a-dest'), head.querySelector('#a-res'), p => checkTrip(p));
    head.querySelector('#a-dest').addEventListener('focus', () => slider.set(true));
  } else {
    const pk = loadPick();
    const what = pk.m === 'city'
      ? 'Notes each locality you enter, its air and heat, lakes and parks you pass, rain nearby and small changes.'
      : 'Notes big height changes, hills, the coast and weather changes on the way.';
    head.innerHTML = tabs + `<div class="ready" style="margin-top:12px"><div><div class="lbl">Ready</div><div class="sub">${what} ${REC() ? 'Keeps going with the screen off.' : 'Keep the app open while tracking.'}</div></div><button class="startbtn" id="a-start">Start</button></div>
      <div class="amoderow"><div class="seg amode mini nodrag" id="a-mode"><button data-am="city" class="${pk.m === 'city' ? 'on' : ''}">City</button><button data-am="long" class="${pk.m === 'long' ? 'on' : ''}">Long trip</button></div>
      <div class="small amodewhy">${esc(pk.manual ? 'Your pick' : pk.why || 'City unless a trip check says the trip is long')}</div></div>`;
    head.querySelector('#a-start').onclick = start;
    head.querySelectorAll('#a-mode button').forEach(b => b.onclick = () => { savePick({ m: b.dataset.am, manual: true, why: '' }); renderIdle(); });
  }
  head.querySelectorAll('.modes button').forEach(b => b.onclick = () => { mode = b.dataset.m; renderIdle(); if (mode === 'track') { tripLayer?.remove(); tripLayer = null; if (!sess) resetMap(); } if (mode === 'trip' && tripRes) drawTrip(tripRes); });
  if (mode === 'trip') {
    root.querySelector('#a-sheet').innerHTML = tripRes ? tripSheet(tripRes, state.settings)
      : `<h3>Trip check</h3><div class="card small">Type a destination and pick it. I'll take the usual driving route from where you are, check the weather at the destination and at the main places on the way, at the time you'd pass each one, and list anything to watch for: rain, storms, gusts, fog, heat, poor air and heat islands.</div>`;
  } else {
    const list = loadSessions();
    root.querySelector('#a-sheet').innerHTML = `<h3>Past sessions</h3>` + (list.length ? `<div class="card">${list.map((s, k) => `
      <div class="sess" data-k="${k}"><div><b>${new Date(s.start).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${time(s.start)}</b><div class="small muted">${esc(s.summary?.line || '')}</div></div><div class="small muted">${esc(s.summary?.dur || '')}</div></div>`).join('')}</div>`
      : `<div class="empty">No sessions yet. Tap Start before a walk, a drive up a hill or a trip to the coast. For the weather at home, Today keeps watch and warns you.</div>`);
    root.querySelectorAll('.sess').forEach(e => e.onclick = () => showSummary(loadSessions()[+e.dataset.k]));
  }
  sheetSig = '';
  requestAnimationFrame(() => slider?.refresh());
}

// ---------- trip check ----------
async function checkTrip(dest) {
  if (tripBusy) return; tripBusy = true;
  const head = root.querySelector('#a-head'), sheet = root.querySelector('#a-sheet');
  const tabs = head.querySelector('.modes')?.outerHTML || '';
  head.innerHTML = tabs + `<div class="lbl" style="margin-top:12px">${esc(dest.name)}</div><div class="small" id="a-prog" style="opacity:.85;margin-top:4px">Starting…</div>`;
  sheet.innerHTML = '<div class="loading" style="position:relative;padding:30px"><div><div class="spin"></div>Checking the route…</div></div>';
  slider.set(false);
  try {
    tripRes = await runTrip(dest, msg => { const el = root.querySelector('#a-prog'); if (el) el.textContent = msg; });
    const m = tripRes.km <= CITY_KM ? 'city' : 'long';
    savePick({ m, manual: false, why: `${m === 'city' ? 'City' : 'Long trip'}, picked from your trip check (${tripRes.km >= 20 ? Math.round(tripRes.km) : tripRes.km} km)` });
    if (!sess) { renderIdle(); drawTrip(tripRes); }
  } catch (e) {
    console.error(e);
    head.innerHTML = tabs + `<div class="lbl" style="margin-top:12px">${esc(dest.name)}</div><div class="small" style="opacity:.9;margin-top:4px">${esc(e.here ? 'You are already there.' : e.status === 429 ? 'A free service is busy right now. Try again in a minute.' : e.message === 'No route' ? 'No driving route found to this place.' : 'Could not check this trip. Check the connection and try again.')}</div><div class="tripq"><input type="search" id="a-dest" placeholder="Try another place" autocomplete="off"><ul class="results hidden" id="a-res"></ul></div>`;
    attachSearch(head.querySelector('#a-dest'), head.querySelector('#a-res'), p => checkTrip(p));
    head.querySelector('#a-dest').addEventListener('focus', () => slider.set(true));
    head.querySelectorAll('.modes button').forEach(b => b.onclick = () => { mode = b.dataset.m; renderIdle(); });
    sheet.innerHTML = '';
  } finally { tripBusy = false; }
}
function drawTrip(res) {
  if (!mapCtl) return;
  tripLayer?.remove();
  tripLayer = L.layerGroup().addTo(mapCtl.map);
  const line = L.polyline(res.route.coords.map(([lo, la]) => [la, lo]), { color: theme().cobalt, weight: 6, opacity: .85 }).addTo(tripLayer);
  res.pts.forEach(p => {
    const warn = p.warns.some(w => w.warn);
    L.circleMarker([p.lat, p.lon], { radius: p.role === 'via' ? 6 : 8, color: '#fff', weight: 2, fillColor: warn ? '#f2b705' : p.role === 'dest' ? theme().cobalt : theme().sky, fillOpacity: 1 })
      .bindTooltip(esc(p.short), { permanent: true, direction: 'top', className: 'triptip', offset: [0, -6] }).addTo(tripLayer);
  });
  try { mapCtl.map.fitBounds(line.getBounds(), { paddingTopLeft: [30, 70], paddingBottomRight: [30, root.querySelector('#a-blue').offsetHeight + 30], maxZoom: 15 }); } catch {}
}

// ---------- start, restore, stop ----------
async function start() {
  if (!REC() && !navigator.geolocation) { alert('This phone browser has no location access.'); return; }
  const pk = loadPick(); const M = MODES[pk.m] || MODES.city;
  if (REC()) {
    let r;
    try { r = await Plugins.Recorder.start({ intervalSec: M.moveSec, stillSec: STILL, routeM: pk.m === 'city' ? 250 : 500 }); }
    catch (e) {
      if (e?.code === 'NOT_AUTHORIZED') { if (confirm('Weather analysis needs your location to track. Open its settings now?')) Plugins.Recorder.openAppSettings(); }
      else alert(e?.message || 'Tracking could not start.');
      return;
    }
    sess = newSession(r.startedAt || Date.now(), pk.m, pk.manual);
  } else {
    sess = newSession(Date.now(), pk.m, pk.manual);
  }
  route?.setLatLngs([]); tripLayer?.remove(); tripLayer = null;
  saveActive(true);
  run();
  if (REC()) checkRecorder(true);
}

// Called at app start: carries on a session that was running when the app was closed.
async function restore() {
  const saved = loadActive();
  if (REC()) {
    let st; try { st = await Plugins.Recorder.status(); } catch { return; }
    if (!st.active) { if (saved) { sess = saved; stop(true); } return; }
    sess = saved && Math.abs(saved.start - st.startedAt) < 5000 ? saved : newSession(st.startedAt, loadPick().m, loadPick().manual);
    if (!st.running) { try { await Plugins.Recorder.resume(); } catch { /* shows as a gap in readings */ } }
    run();
    checkRecorder(false);
  } else if (saved) {
    sess = saved; run(); // browser: carry on after a reload; the gap shows in the notes
  }
}

function run() {
  if (REC()) {
    if (!listening) { listening = true; Plugins.Recorder.addListener('sample', () => pull()); }
    clearInterval(pullTimer); pullTimer = setInterval(pull, 15000);
    pull();
  } else {
    acquireWake();
    watchId = navigator.geolocation.watchPosition(p => {
      lastFix = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, alt: p.coords.altitude, t: p.timestamp };
      // light route point every ~500 m while moving, so the route keeps its shape
      const lr = sess?.route[sess.route.length - 1];
      const city = sess?.mode === 'city';
      if (sess && lr && distKm(lr[0], lr[1], lastFix.lat, lastFix.lon) > (city ? 0.25 : 0.5) && Date.now() - (sess.lastRouteT || 0) > (city ? 30e3 : 60e3)) { sess.lastRouteT = Date.now(); ingest({ t: Date.now(), lat: lastFix.lat, lon: lastFix.lon, acc: lastFix.acc, r: 1 }, true); saveActive(); }
    }, err => sess && !DRIVE && addNote(null, 'Location problem', err.message || 'Could not read location.'), { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
    // every 30 s: is a reading due? 2 min while moving, 10 min while staying put
    clearInterval(sampler); sampler = setInterval(() => {
      const lp = [...(sess?.points || [])].reverse().find(q => q.lat != null) || sess?.points[sess.points.length - 1];
      const moving = lastFix && lp && lp.lat != null && distKm(lp.lat, lp.lon, lastFix.lat, lastFix.lon) > 0.15;
      if (!lp || Date.now() - lp.t >= ((moving ? cfg().moveSec : STILL) * 1000 - 1500)) webSample();
    }, 30000);
    setTimeout(webSample, 3000);
    if (DRIVE) { clearInterval(sampler); sampler = setInterval(webSample, 4000); }
  }
  document.addEventListener('visibilitychange', onVisible);
  clearInterval(tick); tick = setInterval(() => renderRunning(), 1000);
  renderRunning(true);
}

function onVisible() { if (document.visibilityState === 'visible' && sess) { if (REC()) { pull(); checkRecorder(false); } else acquireWake(); } }
async function acquireWake() { try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; } }

async function checkRecorder(atStart) {
  try { recStatus = await Plugins.Recorder.status(); } catch { recStatus = null; }
  if (recStatus && sess && recStatus.active && !recStatus.running) { try { await Plugins.Recorder.resume(); recStatus.running = true; } catch {} }
  if (atStart && recStatus && !recStatus.batteryUnrestricted) {
    if (confirm('For long or overnight sessions, the phone should let Weather analysis run in the background without battery limits. Allow that now?')) Plugins.Recorder.openBatterySettings();
  }
  renderRunning(true);
}

// Switch between City and Long trip while a session runs.
async function setMode(m, manual = true) {
  if (!sess || sess.mode === m) return;
  sess.mode = m; sess.modeManual = manual || sess.modeManual; sess.ref = null;
  if (m === 'city' && !sess.city) sess.city = newCity();
  if (manual) {
    savePick({ m, manual: true, why: '' });
    addNote(Date.now(), `Switched to ${MODES[m].label} mode`, m === 'city' ? 'Notes now cover each locality, its air and heat, lakes and parks, rain nearby and small changes.' : 'Notes now look for big height changes, hills, the coast and weather changes.', false, false, false);
  }
  if (REC()) { try { await Plugins.Recorder.setIntervals({ intervalSec: MODES[m].moveSec, stillSec: STILL, routeM: m === 'city' ? 250 : 500 }); } catch { /* older app build: keeps its reading times */ } }
  saveActive(true); renderRunning(true);
  if (m === 'city') process();
}

// Browser: one reading from the latest position.
function webSample() {
  if (!sess || REC()) return;
  const s = { t: Date.now() };
  if (DRIVE) { // test only (?demo=1&drive=1): a pretend drive across north-east Bengaluru, 300 m a reading
    const k = sess.points.length; lastFix = { lat: 13.045 - k * 0.0019, lon: 77.612 + k * 0.0016, acc: 8, alt: 900 + (k % 7) * 6, t: Date.now() };
  }
  if (lastFix) Object.assign(s, { lat: lastFix.lat, lon: lastFix.lon, acc: Math.round(lastFix.acc), alt: lastFix.alt != null ? Math.round(lastFix.alt) : undefined });
  ingest(s, true); saveActive(); process();
}

// Android: read the new lines of the recorder's file.
async function pull() {
  if (!sess || !REC()) return;
  if (pulling) { pullAgain = true; return; }
  pulling = true;
  try {
    do {
      pullAgain = false;
      const r = await Plugins.Recorder.read({ from: sess.nativeIdx, max: 2000 });
      const list = r.samples || [];
      for (const s of list) ingest(s, Date.now() - s.t < 10 * 60e3);
      sess.nativeIdx = r.next ?? sess.nativeIdx + list.length;
      if (list.length) { saveActive(); process(); }
      if (list.length >= 2000) pullAgain = true;
    } while (pullAgain && sess);
  } catch { /* try again on the next reading */ } finally { pulling = false; }
}

async function stop(silent = false) {
  if (!sess) return;
  if (REC()) {
    await pull();
    try { await Plugins.Recorder.stop(); } catch {}
    clearInterval(pullTimer);
  } else {
    if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    clearInterval(sampler);
    try { wake?.release(); } catch {} wake = null;
  }
  clearInterval(tick); document.removeEventListener('visibilitychange', onVisible);
  await process();
  const H = stats('h'), T = stats('T'); const n = sess.points.length;
  const end = sess.points[n - 1]?.t || Date.now();
  let gain = 0; const hs = sess.points.map(p => p.h).filter(x => x != null); for (let i = 1; i < hs.length; i++) if (hs[i] - hs[i - 1] > 3) gain += hs[i] - hs[i - 1];
  const km = round(dist(), 1);
  const summary = {
    dur: dur(end - sess.start), km, readings: n, mode: sess.mode,
    line: `${sess.mode === 'city' ? 'City · ' : sess.mode === 'long' ? 'Long trip · ' : ''}${km >= 0.2 ? km + ' km' : 'Stayed in one place'} · ${n} readings · ${sess.notes.length} notes`,
    hmin: H.min, hmax: H.max, gain: Math.round(gain), tmin: T.min, tmax: T.max
  };
  const thin = sess.points.filter(p => p.lat != null).filter((p, i, a) => a.length < 400 || i % Math.ceil(a.length / 400) === 0).map(p => ({ t: p.t, lat: round(p.lat, 5), lon: round(p.lon, 5), h: p.h }));
  const rte = sess.route.length < 600 ? sess.route : sess.route.filter((_, i, a) => i % Math.ceil(a.length / 600) === 0);
  const rec = { start: sess.start, end, summary, notes: sess.notes, points: thin, route: rte };
  const list = loadSessions(); list.unshift(rec); saveSessions(list);
  localStorage.removeItem(ACTIVE);
  sess = null; clearTimeout(saveT); renderIdle();
  if (!silent) showSummary(rec); else resetMap();
}

// ---------- readings and analysis ----------
function ingest(s, live) {
  if (s.r) { // route point only: draws the route, no weather reading
    if (s.lat == null) return;
    const last = sess.route[sess.route.length - 1];
    if (!last || distKm(last[0], last[1], s.lat, s.lon) * 1000 > 30) { sess.route.push([round(s.lat, 5), round(s.lon, 5)]); route?.addLatLng([s.lat, s.lon]); if (live && mapCtl && document.visibilityState === 'visible') mapCtl.setView(s.lat, s.lon); }
    if (sess.mode === 'city') cityPosition(sess, { t: s.t, lat: s.lat, lon: s.lon, acc: s.acc, live });
    return;
  }
  const pt = { t: s.t, lat: s.lat ?? null, lon: s.lon ?? null, acc: s.acc ?? null, gpsAlt: s.alt ?? null, baro: s.b ?? null, h: null, live };
  const prev = sess.points[sess.points.length - 1];
  if (prev && pt.t - prev.t > (STILL * 2 + 120) * 1000) {
    addNote(prev.t + 1000, `No readings from ${time(prev.t)} to ${time(pt.t)}`,
      REC() ? 'The phone paused the app in the background. Letting the app run without battery limits helps (see the tip above).' : 'The page was closed or the screen went off.', false, false);
  }
  sess.points.push(pt);
  if (pt.lat != null) {
    const last = sess.route[sess.route.length - 1];
    if (!last || distKm(last[0], last[1], pt.lat, pt.lon) * 1000 > Math.max(30, (pt.acc || 30) * 0.8)) {
      sess.route.push([round(pt.lat, 5), round(pt.lon, 5)]);
      route?.addLatLng([pt.lat, pt.lon]);
      if (live && mapCtl && document.visibilityState === 'visible') mapCtl.setView(pt.lat, pt.lon);
    }
    if (sess.mode === 'city') cityPosition(sess, pt);
  }
}

async function process() {
  if (processing) { processAgain = true; return; }
  processing = true;
  try {
    do {
      processAgain = false;
      await resolveHeights();
      await ensureWeather();
      while (sess && sess.done < sess.points.length) { analysePoint(sess.points[sess.done]); sess.done++; }
      saveActive();
      renderRunning();
      if (sess?.mode === 'city') runCity();
    } while (processAgain && sess);
  } catch (e) { console.error(e); } finally { processing = false; }
}

// City mode: place, air, lake and radar checks run beside the weather analysis (they wait on the network).
function runCity() {
  const S = sess;
  cityRun(S, {
    isActive: () => sess === S && S.mode === 'city',
    isDay: t => { const m = S.ctx ? modelAt(t) : null; const d = m ? S.ctx.H.is_day?.[m.j] : null; if (d != null) return d === 1; const hr = (new Date(t).getUTCHours() + 5.5) % 24; return hr >= 6.5 && hr < 18.5; },
    note: (t, title, why, o = {}) => { if (sess === S) addNote(t, title, why, !!o.warn, o.live !== false, o.buzz ?? null); }
  }).then(() => { if (sess === S) saveActive(); });
}

const hKey = p => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
async function resolveHeights() {
  if (!sess) return;
  const todo = sess.points.filter(p => p.h == null && p.lat != null && !p.hTried);
  if (!todo.length) return;
  const known = {}; sess.points.forEach(p => { if (p.h != null && p.lat != null) known[hKey(p)] = p.h; });
  const need = []; const seen = new Set();
  for (const p of todo) { const k = hKey(p); if (known[k] != null) p.h = known[k]; else if (!seen.has(k)) { seen.add(k); need.push(p); } }
  for (let i = 0; i < need.length; i += 100) {
    const batch = need.slice(i, i + 100);
    const hs = await api.elevations(batch.map(p => [p.lat, p.lon]));
    batch.forEach((p, k) => { const v = hs[k] ?? (p.gpsAlt != null ? Math.round(p.gpsAlt) : null); if (v != null) known[hKey(p)] = v; });
  }
  for (const p of todo) { if (p.h == null) p.h = known[hKey(p)] ?? null; p.hTried = true; }
}

// Forecast for where you are (hourly, includes past days, so readings read late can still be analysed).
async function ensureWeather() {
  if (!sess) return;
  const p = [...sess.points].reverse().find(q => q.lat != null) || (state.settings.home ? { lat: state.settings.home.lat, lon: state.settings.home.lon } : null);
  if (!p) return;
  const moved = !sess.fcPos || distKm(sess.fcPos[0], sess.fcPos[1], p.lat, p.lon) > 3;
  if (!moved && sess.ctx && Date.now() - sess.fcAt < 30 * 60e3) return;
  try {
    const fc = await api.forecast(p.lat, p.lon, { maxAge: 30 * 60e3 });
    const tr = terrainKind(await api.terrain(p.lat, p.lon).catch(() => null));
    const coast = await api.coastDistance(p.lat, p.lon).catch(() => null);
    // ctx is kept out of the saved copy (it is large and is fetched again after a restart)
    Object.defineProperty(sess, 'ctx', { value: prep(fc, { terrain: tr, coast }), writable: true, configurable: true, enumerable: false });
    sess.fcPos = [p.lat, p.lon]; sess.fcAt = Date.now();
    placeNotes(tr, coast);
  } catch { /* offline: keep recording, analyse the weather later */ }
}

// Model values at time t, interpolated between hours, for the forecast place.
function modelAt(t) {
  const ctx = sess.ctx; if (!ctx) return null;
  const H = ctx.H; const off = (ctx.fc.utc_offset_seconds || 0) * 1000;
  const iso = new Date(t + off).toISOString();
  const j = H.time.indexOf(iso.slice(0, 13) + ':00'); if (j < 0) return null;
  const f = Number(iso.slice(14, 16)) / 60;
  const v = k => { const a = H[k]; if (!a || a[j] == null) return null; const b = a[j + 1]; return b == null ? a[j] : a[j] + (b - a[j]) * f; };
  return { j, T: v('temperature_2m'), P: v('pressure_msl'), WS: v('wind_speed_10m'), WD: H.wind_direction_10m?.[j] ?? null };
}

function analysePoint(p) {
  const M = cfg();
  if (p.h != null) sess.lastH = p.h;
  const h = p.h ?? sess.lastH ?? sess.ctx?.elev ?? null; // no GPS fix yet: use the forecast place's height
  const m = modelAt(p.t);
  if (m && h != null && m.T != null) {
    const dz = h - (sess.ctx.elev ?? h);
    p.T = round(m.T - dz * LAPSE / 1000, 1);
    p.P = round(m.P * Math.pow(1 - 2.25577e-5 * h, 5.25588), 1); // pressure at your height (estimate)
    p.WS = round(m.WS, 1); p.WD = m.WD;
  }
  // A City session that turns into a long drive switches itself to Long trip (unless you picked City yourself).
  if (sess.mode === 'city' && !sess.modeManual && p.lat != null) {
    const s0 = sess.points.find(q => q.lat != null);
    if (s0 && distKm(s0.lat, s0.lon, p.lat, p.lon) > CITY_KM) {
      setMode('long', false);
      addNote(p.t, `Switched to Long trip: you are over ${CITY_KM} km from the start`, 'From here the notes look for big height changes, hills, the coast and weather changes. You can switch back with the City button.', false, p.live, false);
    }
  }
  if (p.baro != null) baroNotes(p, h);
  if (p.h != null) {
    if (sess.lastNoteH == null) sess.lastNoteH = p.h;
    const dz = p.h - sess.lastNoteH;
    if (Math.abs(dz) >= M.heightM) {
      const dT = dz * LAPSE / 1000; const dP = dz * 0.115;
      const big = Math.abs(dz) >= 100;
      addNote(p.t, `${dz > 0 ? 'Climbed' : 'Dropped'} ${Math.round(Math.abs(dz))} m: ${big || Math.abs(dT) >= 0.5 ? `expect about ${round(Math.abs(dT), 1)}° ${dz > 0 ? 'cooler' : 'warmer'}` : `about ${round(Math.abs(dT), 1)}° ${dz > 0 ? 'cooler' : 'warmer'} from height alone`}`,
        `Air cools about 6.5° per 1,000 m of height. Pressure at your height is about ${Math.round(Math.abs(dP))} hPa ${dz > 0 ? 'lower' : 'higher'} because of the height change, not the weather.${big ? '' : ' Ground heights come from a 90 m map, so small bumps can be a few metres off.'}`, false, p.live, big ? null : false);
      sess.lastNoteH = p.h;
    }
  }
  if (sess.mode === 'city') cityChanges(p, h);
  // Weather changes hour by hour where you are, also when you don't move.
  if (m && m.j !== sess.lastHour) { const first = sess.lastHour == null; sess.lastHour = m.j; hourNotes(m.j, p, first); }
}

// City: small changes in temperature and wind since the last note of that kind, whether from moving,
// from height, or from the hour changing. The forecast comes in squares of about 10 km, corrected for your height.
function cityChanges(p, h) {
  const M = MODES.city; const s = state.settings;
  if (p.T == null) return;
  const r = sess.ref || (sess.ref = { T: p.T, h, tT: p.t, WS: p.WS, WD: p.WD, tW: p.t, place: sess.city?.cur || null });
  const dT = round(p.T - r.T, 1);
  if (Math.abs(dT) >= M.tempC) {
    const fromH = r.h != null && h != null ? -(h - r.h) * LAPSE / 1000 : 0;
    const since = `${time(r.tT)}${r.place ? ` in ${r.place}` : ''}`;
    addNote(p.t, `${dT < 0 ? 'Cooler' : 'Warmer'} by ${fmtTemp(Math.abs(dT), s)}° than at ${since}: now ${fmtTemp(p.T, s)}°`,
      Math.abs(fromH) >= Math.abs(dT) * 0.6 ? `Mostly from height: you are ${Math.round(Math.abs(h - r.h))} m ${h > r.h ? 'higher' : 'lower'}, and air cools about 0.65° per 100 m.`
        : `${(p.t - r.tT) > 40 * 60e3 ? (dT < 0 ? 'The air is cooling as the day goes on' : 'The air is warming as the day goes on') : 'You moved into another forecast square'}. Forecast model (about 10 km detail), corrected for the ground height under you.`, false, p.live, false);
    Object.assign(r, { T: p.T, h, tT: p.t, place: sess.city?.cur || r.place });
  }
  if (p.WS == null) return;
  const dW = p.WS - r.WS; const turn = p.WD != null && r.WD != null ? angDiff(p.WD, r.WD) : 0;
  if (Math.abs(dW) >= M.windKmh || (turn >= M.turnDeg && Math.max(p.WS, r.WS) >= M.turnMinKmh)) {
    const wU = windUnit(s);
    const title = turn >= M.turnDeg && Math.max(p.WS, r.WS) >= M.turnMinKmh ? `Wind turned to the ${compass8(p.WD)}: ${fmtWind(p.WS, s)} ${wU}`
      : `Wind ${dW > 0 ? 'picking up' : 'easing'}: ${fmtWind(p.WS, s)} ${wU} (was ${fmtWind(r.WS, s)} at ${time(r.tW)})`;
    addNote(p.t, title, dW > 0 ? 'More air flow is reaching the ground. Between tall buildings it funnels and gusts; in sheltered streets it feels calmer.' : 'Lighter wind lets heat and traffic fumes linger at street level.', false, p.live, false);
    Object.assign(r, { WS: p.WS, WD: p.WD, tW: p.t });
  }
}

// Measured pressure from the phone. Height alone moves pressure by about 0.12 hPa per metre and
// pressure has a normal daily swing; both are taken out, and what is left is the weather.
function baroNotes(p, h) {
  const M = cfg();
  // middle of the last three readings, so one odd value (a door, a tunnel, a bump in the ground map) doesn't count
  const buf = sess.baroBuf || (sess.baroBuf = []); buf.push(p.baro + (h ?? 0) * 0.12); if (buf.length > 3) buf.shift();
  const adj = [...buf].sort((a, b) => a - b)[Math.floor(buf.length / 2)];
  if (!sess.baroRef) { sess.baroRef = { adj, t: p.t }; return; }
  const ref = sess.baroRef; const hrs = (p.t - ref.t) / 3600e3;
  if (hrs < M.baroMinMin / 60) return;
  const d = adj - ref.adj - (sess.ctx ? tideChange(ref.t, p.t) : 0); const rate = d / Math.max(hrs, 1) * 3;
  const span = hrs < 1.5 ? Math.round(hrs * 60) + ' min' : round(hrs, 1) + ' h';
  const lim = M.baroHpa;
  if (d <= -lim && rate <= -lim) {
    addNote(p.t, `Air pressure is falling: ${round(-d, 1)} hPa in ${span}`, 'Measured by your phone, after taking out height changes and the normal daily pressure swing. A steady fall often comes before wind, cloud or rain.', rate <= -3, p.live);
    sess.baroRef = { adj, t: p.t };
  } else if (d >= lim && rate >= lim) {
    addNote(p.t, `Air pressure is rising: ${round(d, 1)} hPa in ${span}`, 'Measured by your phone, after taking out height changes and the normal daily swing. Rising pressure usually means settling, clearer weather.', false, p.live);
    sess.baroRef = { adj, t: p.t };
  } else if (hrs > 3) sess.baroRef = { adj, t: p.t };
}
function tideChange(t0, t1) {
  const ctx = sess.ctx; const off = (ctx.fc.utc_offset_seconds || 0) * 1000;
  const hr = t => { const d = new Date(t + off); return d.getUTCHours() + d.getUTCMinutes() / 60; };
  const at = x => { const a = Math.floor(x) % 24, b = (a + 1) % 24, f = x - Math.floor(x); return ctx.tide[a] + (ctx.tide[b] - ctx.tide[a]) * f; };
  return at(hr(t1)) - at(hr(t0));
}

function onceIn(key, t, hours) { const last = sess.flags[key]; if (last && t - last < hours * 3600e3) return false; sess.flags[key] = t; return true; }

function hourNotes(j, p, first) {
  const ctx = sess.ctx; const H = ctx.H; const live = p.live; const t = p.t; const s = state.settings;
  const T = H.temperature_2m, WD = H.wind_direction_10m, WS = H.wind_speed_10m, G = H.wind_gusts_10m, DP = H.dew_point_2m, PP = H.precipitation_probability;
  const day = H.is_day?.[j] === 1; const M = cfg(); const city = sess.mode === 'city';
  if (first) {
    addNote(t, `Watching the weather here: ${fmtTemp(T[j], s)}°, wind ${compass8(WD[j])} ${fmtWind(WS[j], s)} ${windUnit(s)}`,
      city ? `City mode: I'll note each locality you enter with its air and heat, lakes and parks you pass, rain nearby, and changes of ${fmtTemp(1, s)}° or ${fmtWind(5, s)} ${windUnit(s)}, also if you don't move.${p.baro != null ? ' Your phone\'s pressure sensor is being read too.' : ''}`
        : `Long trip mode: I'll note big height changes, hills and the coast, and changes in temperature, wind, pressure, moisture and rain chance as they come.${p.baro != null ? ' Your phone\'s pressure sensor is being read too.' : ''}`, false, false);
  }
  if (!city && T[j - 1] != null && T[j] - T[j - 1] <= -M.hourTempDrop && onceIn('tdrop', t, 2)) addNote(t, `Temperature dropping fast: about ${Math.round(T[j - 1] - T[j])}° in an hour`, 'Cooler air is moving in: maybe a breeze, rain-cooled air, or a clear sky letting heat escape.', true, live);
  if (!city && T[j - 1] != null && T[j] - T[j - 1] >= M.hourTempRise && onceIn('trise', t, 2)) addNote(t, `Warming quickly: about ${Math.round(T[j] - T[j - 1])}° in an hour`, day ? 'Strong sun is heating the ground and the air above it.' : 'Warmer air is moving in, or wind is mixing down warmer air from above.', false, live);
  if (!city && WD[j - 1] != null && angDiff(WD[j], WD[j - 1]) >= M.turnDeg && WS[j] >= M.turnMinKmh && onceIn('wshift', t, 2)) addNote(t, `Wind turned to the ${compass8(WD[j])}`, 'A wind shift can mark a front, a sea breeze or a change of air arriving.', false, live);
  if (!city && WS[j - 1] != null && WS[j] - WS[j - 1] >= M.windKmh && onceIn('wup', t, 2)) addNote(t, `Wind picking up: ${fmtWind(WS[j], s)} ${windUnit(s)}`, G?.[j] ? `Gusts up to ${fmtWind(G[j], s)} ${windUnit(s)}.` : 'Stronger air flow is reaching the ground.', (G?.[j] ?? 0) >= 40, live);
  if (!day && DP?.[j] != null && T[j] - DP[j] <= 1.5 && WS[j] < 8 && onceIn('mist', t, 10)) addNote(t, 'Dew or mist likely now', `The air is close to saturation (temperature ${fmtTemp(T[j], s)}°, dew point ${fmtTemp(DP[j], s)}°) and the wind is light.`, false, live);
  const pt = pressureTrend(ctx, j);
  if (pt != null && pt <= -1.2 && onceIn('pfall', t, 3)) addNote(t, 'Pressure is falling beyond its daily swing', `About ${pt} hPa in 3 hours (forecast model). A change of weather may follow in the next half day.`, pt <= -2, live);
  const pp = Math.max(...[1, 2].map(k => PP?.[j + k] ?? 0));
  if (pp >= 50 && onceIn('rain', t, 3)) addNote(t, `Rain likely within 2 hours (${pp}%)`, 'Forecast for where you are now.', true, live);
}

function placeNotes(tr, coast) {
  const day = sess.ctx?.fc?.current?.is_day === 1; const t = Date.now();
  if (tr && tr.relief > 150 && !sess.flags.slope) {
    sess.flags.slope = t;
    addNote(null, day ? 'Sunny slopes here: upslope breeze likely' : 'Hilly ground here: cool air drains downhill',
      day ? 'Sun-warmed air creeps up the slopes in the daytime (anabatic wind), so the wind may blow up the valley toward the hills.' : `After dark, air cooling on the slopes slides down toward the ${tr.downhill} (katabatic wind), and hollows get colder.`, false, false);
  }
  if (coast && coast.km <= 30 && !sess.flags.coast) {
    sess.flags.coast = t;
    addNote(null, `Within ${coast.km} km of the sea`, day ? 'In the afternoon a sea breeze can set in, bringing cooler, moister air.' : 'At night a land breeze may blow out toward the sea.', false, false);
  }
}

// buzz: true always sends a phone notification, false never (the note still shows here), null: warnings and the first 15 notes.
function addNote(t, title, why, warn = false, live = true, buzz = null) {
  if (!sess) return;
  const n = { t: t || Date.now(), title, why, warn };
  sess.notes.push(n); sess.notes.sort((a, b) => b.t - a.t);
  if (live && (buzz === true || (buzz !== false && (warn || sess.notes.length <= 15)))) notify('a.' + n.t + '.' + title.length, title, why);
  saveActive();
}

// ---------- screen ----------
function stats(key) { const v = sess.points.map(p => p[key]).filter(x => x != null); return { min: minOf(v), max: maxOf(v), cur: v[v.length - 1] ?? null }; }
function dist() { let d = 0; const r = sess.route; for (let i = 1; i < r.length; i++) d += distKm(r[i - 1][0], r[i - 1][1], r[i][0], r[i][1]); return d; }
const dur = ms => { const m = Math.floor(ms / 60e3), hh = Math.floor(m / 60); return hh ? `${hh} h ${m % 60} min` : `${m} min`; };

function renderRunning(force = false) {
  if (!sess) return; const s = state.settings;
  const el = Date.now() - sess.start; const hh = Math.floor(el / 3600e3), mm = Math.floor(el / 60e3) % 60, ss = Math.floor(el / 1000) % 60;
  const useBaro = sess.points.some(p => p.baro != null);
  const H = stats('h'), T = stats('T'), W = stats('WS'), P = useBaro ? stats('baro') : stats('P');
  const last = sess.points[sess.points.length - 1];
  const ago = last ? Math.round((Date.now() - last.t) / 60e3) : null;
  const timerTxt = `${hh ? hh + ':' : ''}${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  const agoTxt = last ? (ago < 1 ? 'Last reading just now' : `Last reading ${ago} min ago`) : 'Waiting for the first reading…';
  // Only the clock changes every second; the rest is redrawn when there is new data, so Stop stays easy to tap.
  const place = sess.mode === 'city' && sess.city?.cur ? ` · ${sess.city.cur}` : '';
  const bsig = `${sess.points.length}|${sess.done}|${useBaro}|${sess.mode}|${place}`;
  if (!force && bsig === blueSig && root.querySelector('#a-timer')) {
    root.querySelector('#a-timer').textContent = timerTxt; root.querySelector('#a-ago').textContent = agoTxt;
  } else {
  blueSig = bsig;
  const B = { fill: 'rgba(255,255,255,.16)', accent: theme().light, track: 'rgba(255,255,255,.22)', halo: 'rgba(255,255,255,.08)', light: true, size: 76 };
  // Stop and the mode switch stay in place; only the numbers around them are redrawn, so they are easy to tap.
  const head = root.querySelector('#a-head');
  if (!head.querySelector('#a-stop')) {
    head.innerHTML = `<div class="ready"><div id="a-info"></div><div class="stopcol"><button class="stopbtn" id="a-stop">Stop</button><div class="seg amode mini nodrag" id="a-rmode"><button data-am="city">City</button><button data-am="long">Long trip</button></div></div></div><div class="rings4" id="a-rings"></div>`;
    head.querySelector('#a-stop').onclick = () => stop();
    head.querySelectorAll('#a-rmode button').forEach(b => b.onclick = () => setMode(b.dataset.am, true));
  }
  head.querySelectorAll('#a-rmode button').forEach(b => b.classList.toggle('on', (b.dataset.am === 'city') === (sess.mode === 'city')));
  head.querySelector('#a-info').innerHTML = `<div class="small" style="opacity:.8">Tracking · ${round(dist(), 1)} km · ${sess.points.length} readings${esc(place)}</div><div class="timer" id="a-timer">${timerTxt}</div><div class="small" style="opacity:.75" id="a-ago">${agoTxt}</div>`;
  head.querySelector('#a-rings').innerHTML = `
      <div>${ring({ ...B, value: H.cur != null ? Math.round(H.cur) : '–', unit: 'm', cur: H.cur, min: H.min, max: H.max, minLabel: H.min != null ? Math.round(H.min) : '', maxLabel: H.max != null ? Math.round(H.max) : '' })}<div>Height</div></div>
      <div>${ring({ ...B, value: T.cur != null ? fmtTemp(T.cur, s) : '–', unit: '°', cur: T.cur, min: T.min, max: T.max, minLabel: T.min != null ? fmtTemp(T.min, s) : '', maxLabel: T.max != null ? fmtTemp(T.max, s) : '' })}<div>Temp</div></div>
      <div>${ring({ ...B, value: W.cur != null ? fmtWind(W.cur, s) : '–', unit: windUnit(s), cur: W.cur, min: W.min, max: W.max, minLabel: W.min != null ? fmtWind(W.min, s) : '', maxLabel: W.max != null ? fmtWind(W.max, s) : '' })}<div>Wind</div></div>
      <div>${ring({ ...B, value: P.cur != null ? Math.round(P.cur) : '–', unit: 'hPa', cur: P.cur, min: P.min, max: P.max, minLabel: P.min != null ? Math.round(P.min) : '', maxLabel: P.max != null ? Math.round(P.max) : '' })}<div>${useBaro ? 'Pressure (phone)' : 'Pressure'}</div></div>
`;
  }
  // The sheet below is rebuilt only when it changes, so its buttons stay tappable.
  const tipBatt = REC() && recStatus && !recStatus.batteryUnrestricted, tipLoc = REC() && recStatus && !recStatus.bgLocation;
  const noBaro = REC() && recStatus && recStatus.barometer === false;
  const sig = `${sess.notes.length}|${sess.notes[0]?.t}|${tipBatt}|${tipLoc}|${useBaro}|${!!wake}|${sess.mode}|${noBaro}|${sess.city?.radarOff}`;
  if (!force && sig === sheetSig) return;
  sheetSig = sig;
  const tips = (tipBatt ? `<div class="card small"><b>For long or overnight sessions</b><div class="muted">Let the app run in the background without battery limits, so the phone doesn't pause it.</div><div class="btnrow" style="margin-top:8px"><button class="btn ghost" id="a-batt">Allow</button></div></div>` : '')
    + (tipLoc ? `<div class="card small"><b>If the phone ever stops the app</b><div class="muted">Setting Location to "Allow all the time" lets tracking restart by itself.</div><div class="btnrow" style="margin-top:8px"><button class="btn ghost" id="a-loc">Open settings</button></div></div>` : '');
  root.querySelector('#a-sheet').innerHTML = tips + `<h3>Changes noticed</h3>` + (sess.notes.length ? `<ul class="tl">${sess.notes.map(n => `<li class="${n.warn ? 'warn' : ''}"><div class="t">${time(n.t)}: ${esc(n.title)}</div><div class="w">${esc(n.why)}</div></li>`).join('')}</ul>` : `<div class="empty">Nothing yet. Notes appear when height, wind, pressure, moisture or temperature change in a meaningful way.</div>`)
    + `<div class="credit">${useBaro ? 'Pressure is measured by your phone at your height. Temperature, wind and moisture come from the forecast model for where you are, corrected for the ground height under you.' : 'Temperature and pressure are estimated for your height from the forecast model and the ground height under you, not measured by the phone.'} Ground heights: Open-Meteo elevation (90 m grid).${noBaro ? ' This phone has no pressure sensor, so pressure is the forecast estimate.' : ''}${sess.mode === 'city' ? ` City notes: place names from OpenStreetMap Nominatim, air from WAQI monitors${state.settings.keys?.waqi ? '' : ' (add a free token in Settings; until then a model estimate)'}, lakes, parks and buildings from OpenStreetMap, rain from RainViewer radar${sess.city?.radarOff ? ' (radar does not reach this area)' : ''}. Heat and lake effects are estimates.` : ''}${REC() ? ' Readings continue with the screen off and are saved as they come.' : !wake ? ' Screen wake lock is not available, so keep the screen on yourself.' : ''}</div>`;
  root.querySelector('#a-batt')?.addEventListener('click', async () => { await Plugins.Recorder.openBatterySettings(); setTimeout(() => checkRecorder(false), 4000); });
  root.querySelector('#a-loc')?.addEventListener('click', () => { Plugins.Recorder.openAppSettings(); setTimeout(() => checkRecorder(false), 6000); });
}

function showSummary(rec) {
  if (!rec) return; const s = state.settings; const sm = rec.summary;
  let unBack = null;
  const close = (fromBack = false) => { if (!m.isConnected) return; if (!fromBack) unBack?.(); m.remove(); if (!sess && mode === 'track') resetMap(); };
  const m = h('div', { class: 'modal', onclick: e => { if (e.target === m) close(); } });
  m.innerHTML = `<div class="box"><div class="handle dark"></div><h2 style="margin:0 0 6px;font-weight:500">Session summary</h2>
    <div class="muted small">${new Date(rec.start).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · ${esc(sm.dur)}</div>
    <table class="cmp" style="margin:12px 0"><tr><td>Distance</td><td>${sm.km} km</td></tr>${sm.readings ? `<tr><td>Readings</td><td>${sm.readings}</td></tr>` : ''}<tr><td>Height</td><td>${sm.hmin != null ? Math.round(sm.hmin) + ' to ' + Math.round(sm.hmax) + ' m' : 'n/a'}</td></tr><tr><td>Climbed in total</td><td>${sm.gain} m</td></tr><tr><td>Temperature (estimated)</td><td>${sm.tmin != null ? fmtTemp(sm.tmin, s) + '° to ' + fmtTemp(sm.tmax, s) + '°' : 'n/a'}</td></tr></table>
    <h3>What changed</h3>${rec.notes.length ? `<ul class="tl">${[...rec.notes].reverse().map(n => `<li class="${n.warn ? 'warn' : ''}"><div class="t">${time(n.t)}: ${esc(n.title)}</div><div class="w">${esc(n.why)}</div></li>`).join('')}</ul>` : '<div class="empty">No meaningful changes were noticed.</div>'}
    <div class="btnrow" style="margin-top:12px"><button class="btn" id="m-close">Close</button><button class="btn ghost" id="m-del">Delete session</button></div></div>`;
  document.body.append(m);
  unBack = pushBack(() => close(true));
  swipeDown(m.querySelector('.box'), { scroller: m.querySelector('.box'), onClose: () => close() });
  m.querySelector('#m-close').onclick = () => close();
  m.querySelector('#m-del').onclick = () => { saveSessions(loadSessions().filter(x => x.start !== rec.start)); close(); renderIdle(); };
  const line = rec.route?.length ? rec.route : rec.points?.map(p => [p.lat, p.lon]);
  if (line?.length && route && mapCtl) { route.setLatLngs(line); try { mapCtl.map.fitBounds(route.getBounds(), { padding: [30, 30], maxZoom: 15 }); } catch {} }
}
