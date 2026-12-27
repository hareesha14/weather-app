import { state } from './state.js';
import { loadBundle } from './state.js';
import * as api from './api.js';
import { makeMap, layerButtons } from './map.js';
import { timeline, typicalFor, placeAbout, todayDate, dayIndices } from './rules.js';
import { ring } from './ring.js';
import { esc, fmtTemp, fmtWind, windUnit, fmtTime, fmtDay, mean, round, minOf, maxOf, distKm } from './util.js';

let root, mapCtl, place = null, date = null, homeB = null;
const W = { fill: 'rgba(255,255,255,.16)', accent: '#ffd25c', track: 'rgba(255,255,255,.22)', halo: 'rgba(255,255,255,.08)', light: true, size: 76 };

export function initExplore(el) {
  root = el;
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  date = today;
  root.innerHTML = `<div class="eTop"><input type="search" id="e-q" placeholder="Search a place" autocomplete="off" enterkeyhint="search"><input type="date" id="e-date" value="${today}"></div>
    <ul class="results eRes hidden" id="e-res"></ul>
    <div class="emap"><div class="map" id="e-map"></div><div class="layers" id="e-layers"></div></div>
    <div class="ebot"><div class="blue" id="e-blue"><div class="headrow"><span class="place">Search any place</span></div><div class="small" style="opacity:.8;margin-top:6px">Pick a date up to 15 days ahead for the forecast, or any later date for what is typical then.</div></div><div class="sheet" id="e-sheet"></div></div>`;
  const q = root.querySelector('#e-q'), res = root.querySelector('#e-res');
  let tmr;
  q.addEventListener('input', () => { clearTimeout(tmr); if (q.value.trim().length < 2) { res.classList.add('hidden'); return; } tmr = setTimeout(() => search(q.value.trim()), 350); });
  q.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(tmr); search(q.value.trim()); } });
  root.querySelector('#e-date').addEventListener('change', e => { date = e.target.value || today; if (place) show(); });
  async function search(term) {
    try {
      const list = await api.searchPlaces(term);
      res.innerHTML = list.length ? list.map((p, k) => `<li data-k="${k}"><b>${esc(p.name)}</b> <span class="muted small">${esc([p.admin1, p.country].filter(Boolean).join(', '))}</span></li>`).join('') : '<li class="muted">No places found</li>';
      res.classList.remove('hidden');
      res.onclick = e => { const li = e.target.closest('li[data-k]'); if (!li) return; const p = list[+li.dataset.k]; res.classList.add('hidden'); q.value = p.name; q.blur();
        place = { name: p.name + (p.admin1 ? ', ' + p.admin1 : ''), lat: p.latitude, lon: p.longitude }; show(); };
    } catch { res.innerHTML = '<li class="muted">Search needs a connection</li>'; res.classList.remove('hidden'); }
  }
}
export function showExplore() {
  if (!mapCtl) {
    const h0 = state.settings.home;
    mapCtl = makeMap(root.querySelector('#e-map'), { lat: h0?.lat ?? 20, lon: h0?.lon ?? 78, zoom: 6 });
    layerButtons(mapCtl, root.querySelector('#e-layers'));
  }
  setTimeout(() => mapCtl.map.invalidateSize(), 60);
}

async function show() {
  const s = state.settings; const sheet = root.querySelector('#e-sheet'); const blue = root.querySelector('#e-blue');
  mapCtl.setView(place.lat, place.lon, 9);
  blue.innerHTML = `<div class="headrow"><span class="place">${esc(place.name)}</span></div><div class="small" style="opacity:.8;margin-top:6px">Loading…</div>`;
  sheet.innerHTML = '<div class="loading" style="position:relative;padding:30px"><div><div class="spin"></div>Reading the place…</div></div>';
  let b;
  try { b = await loadBundle(place.lat, place.lon, place.name); } catch { blue.querySelector('.small').textContent = 'Could not load data. Check the connection.'; sheet.innerHTML = ''; return; }
  const ctx = b.ctx; const today = todayDate(ctx);
  const daysAhead = Math.round((new Date(date + 'T00:00Z') - new Date(today + 'T00:00Z')) / 864e5);
  const isFc = daysAhead >= 0 && daysAhead <= 15 && ctx.D.time.includes(date);
  const n = typicalFor(b.normals, date);
  const di = ctx.D.time.indexOf(date);
  const elev = b.fc.elevation;
  // Headline temp: forecast high, or typical high
  const tHead = isFc ? ctx.D.temperature_2m_max[di] : n?.tmax;
  const idx = isFc ? dayIndices(ctx, date) : [];
  const rhDay = isFc ? round(mean(idx.map(i => ctx.H.relative_humidity_2m[i])), 0) : n?.rh;
  const rainP = isFc ? ctx.D.precipitation_probability_max[di] : (n ? Math.round(n.rainDays * 100) : null);
  const wind = isFc ? ctx.D.wind_speed_10m_max[di] : n?.wind;
  blue.innerHTML = `<div class="headrow"><span class="place">${esc(place.name)}</span><span class="dot">·</span><span class="big">${tHead != null ? fmtTemp(tHead, s) + '°' : '–'}</span><span class="dot">·</span><span class="alt">${elev != null ? Math.round(elev) + '<span class="unit">m</span>' : ''}</span></div>
    <span class="label">${isFc ? 'Forecast for ' + fmtDay(date) : 'Typical for ' + fmtDay(date).slice(4) + (n ? ` (${n.years} years)` : '')}</span>
    <div class="rings4">
      <div>${ring({ ...W, value: tHead != null ? fmtTemp(tHead, s) : '–', unit: '°', cur: tHead, min: n?.tminLo, max: n?.tmaxHi, minLabel: n ? fmtTemp(n.tminLo, s) : '', maxLabel: n ? fmtTemp(n.tmaxHi, s) : '' })}<div>High</div></div>
      <div>${ring({ ...W, value: rhDay ?? '–', unit: '%', cur: rhDay, min: n?.rhLo ?? 0, max: n?.rhHi ?? 100, minLabel: n?.rhLo ?? 0, maxLabel: n?.rhHi ?? 100 })}<div>Humidity</div></div>
      <div>${ring({ ...W, value: rainP ?? '–', unit: '%', cur: rainP, min: 0, max: 100, minLabel: 0, maxLabel: 100 })}<div>Rain ${isFc ? 'chance' : 'days'}</div></div>
      <div>${ring({ ...W, value: wind != null ? fmtWind(wind, s) : '–', unit: windUnit(s), cur: wind, min: 0, max: Math.max(40, (n?.wind ?? 0) * 2), minLabel: 0, maxLabel: '' })}<div>Wind peak</div></div>
    </div>`;
  // Sheet
  const about = placeAbout({ elev, coast: b.coast, terrain: b.terrain, lat: place.lat });
  let hl = [];
  if (isFc) {
    hl = timeline(ctx, date, s, { fromNow: date === today }).map(e => `<li class="${e.warn ? 'warn' : ''}"><div class="t">${fmtTime(e.time)}: ${esc(e.title)}</div><div class="w">${esc(e.why)}</div></li>`);
    if (n) { const d = ctx.D.temperature_2m_max[di] - n.tmax; if (Math.abs(d) >= 2) hl.unshift(`<li class="${Math.abs(d) >= 4 ? 'warn' : ''}"><div class="t">About ${Math.round(Math.abs(d))}° ${d > 0 ? 'warmer' : 'cooler'} than usual for the date</div><div class="w">Typical high is ${fmtTemp(n.tmax, s)}°.</div></li>`); }
  } else if (n) {
    hl = [
      `<li><div class="t">Days usually reach ${fmtTemp(n.tmax, s)}°, nights fall to ${fmtTemp(n.tmin, s)}°</div><div class="w">Most years the high stays between ${fmtTemp(n.tmaxLo, s)}° and ${fmtTemp(n.tmaxHi, s)}°.</div></li>`,
      `<li><div class="t">Rain on about ${Math.round(n.rainDays * 10)} of 10 days</div><div class="w">${n.rainDays >= 0.5 ? 'A wet time of year here: plan for showers.' : n.rainDays >= 0.2 ? 'Some days bring showers.' : 'Usually a dry time of year.'}</div></li>`,
      n.rh != null ? `<li><div class="t">Humidity around ${n.rh}%</div><div class="w">${n.rh >= 75 ? 'Feels sticky; mornings may be misty.' : n.rh <= 45 ? 'Dry air: big gap between day and night temperatures.' : 'Moderate.'}</div></li>` : '',
      `<li><div class="t">Wind usually peaks near ${fmtWind(n.wind, s)} ${windUnit(s)}</div><div class="w">Based on the daily highest wind.</div></li>`
    ].filter(Boolean);
  }
  // Compared with home
  let cmp = '';
  const h0 = s.home;
  if (h0 && distKm(h0.lat, h0.lon, place.lat, place.lon) > 2) {
    try {
      homeB = state.here && Math.abs(state.here.lat - h0.lat) < 1e-6 ? state.here : await loadBundle(h0.lat, h0.lon, h0.name);
      const hc = homeB.ctx; const hdi = hc.D.time.indexOf(date); const hn = typicalFor(homeB.normals, date);
      const hv = isFc && hdi >= 0 ? { hi: hc.D.temperature_2m_max[hdi], lo: hc.D.temperature_2m_min[hdi], rain: hc.D.precipitation_probability_max[hdi], rh: round(mean(dayIndices(hc, date).map(i => hc.H.relative_humidity_2m[i])), 0) } : { hi: hn?.tmax, lo: hn?.tmin, rain: hn ? Math.round(hn.rainDays * 100) : null, rh: hn?.rh };
      const pv = isFc ? { hi: ctx.D.temperature_2m_max[di], lo: ctx.D.temperature_2m_min[di], rain: rainP, rh: rhDay } : { hi: n?.tmax, lo: n?.tmin, rain: rainP, rh: n?.rh };
      const row = (l, a, c2, u) => `<tr><td>${l}</td><td>${a ?? '–'}${a != null ? u : ''}</td><td>${c2 ?? '–'}${c2 != null ? u : ''}</td></tr>`;
      cmp = `<h3>Compared with home</h3><div class="card"><table class="cmp"><tr><th></th><th>${esc(place.name.split(',')[0])}</th><th>Home</th></tr>
        ${row('High', pv.hi != null ? fmtTemp(pv.hi, s) : null, hv.hi != null ? fmtTemp(hv.hi, s) : null, '°')}
        ${row('Low', pv.lo != null ? fmtTemp(pv.lo, s) : null, hv.lo != null ? fmtTemp(hv.lo, s) : null, '°')}
        ${row('Humidity', pv.rh, hv.rh, '%')}
        ${row(isFc ? 'Rain chance' : 'Rain days', pv.rain, hv.rain, '%')}
        ${row('Height', elev != null ? Math.round(elev) : null, homeB.fc.elevation != null ? Math.round(homeB.fc.elevation) : null, ' m')}</table></div>`;
    } catch { cmp = ''; }
  }
  sheet.innerHTML = `<h3>About this place</h3><div class="card about">${about.map(p => `<p>${esc(p)}</p>`).join('')}</div>
    <h3>On your date</h3>${hl.length ? `<ul class="tl">${hl.join('')}</ul>` : '<div class="empty">No notable changes expected.</div>'}
    ${cmp}
    <div class="credit">${isFc ? 'Forecast' : 'Typical values from 10 years of ERA5 history (±7 days around the date)'} via Open-Meteo.com (CC BY 4.0). Coast distance from Natural Earth coastlines.</div>`;
}
