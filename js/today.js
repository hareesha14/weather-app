import { state, onData, refreshHome } from './state.js';
import { makeMap, layerButtons } from './map.js';
import { timeline, whyNow, todayDate, pressureTrend, dayIndices } from './rules.js';
import { esc, fmtTemp, fmtWind, windUnit, fmtTime, fmtDay, maxOf, minOf, hourOf, compass8 } from './util.js';
import { alertFromTimeline } from './notify.js';
import { go } from './app.js';
import { makeSlider } from './slide.js';
import { stormSigns, stormAlert } from './storm.js';

let root, mapCtl, panel, slider, selDay = null, built = false;

export function showLoadError(msg) {
  if (!root) return;
  const head = root.querySelector('#t-head .place');
  if (head && head.textContent === 'Loading…') { head.textContent = 'No data yet'; root.querySelector('#t-why').innerHTML = `<li>${esc(msg)}</li>`; }
}

export function initToday(el) {
  root = el;
  root.innerHTML = `
    <div class="map" id="t-map"></div>
    <div class="layers" id="t-layers"></div>
    <button class="topbtn" id="t-set" aria-label="Settings"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></button>
    <div class="stale hidden" id="t-stale"></div>
    <div class="panel" id="t-panel">
      <div class="blue" id="t-blue">
        <div class="handle"></div>
        <div class="headrow" id="t-head"><span class="place">Loading…</span></div>
        <div class="strip nodrag" id="t-strip" role="button" aria-label="Open detailed view"></div>
        <ul class="why" id="t-why"></ul>
      </div>
      <div class="sheet" id="t-sheet">
        <div class="days" id="t-days"></div>
        <div class="daysum" id="t-sum"></div>
        <h3 id="t-tlh">What to expect</h3>
        <ul class="tl" id="t-tl"></ul>
        <div class="credit">Weather data: <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0). Events are readings of forecast models and may not happen.</div>
      </div>
    </div>`;
  root.querySelector('#t-set').onclick = () => go('settings');
  root.querySelector('#t-strip').onclick = e => { e.stopPropagation(); go('detail'); };
  panel = root.querySelector('#t-panel');
  slider = makeSlider(panel, root.querySelector('#t-blue'), root.querySelector('#t-sheet'));
  onData(render);
}

function render(b) {
  if (!b) return;
  const s = state.settings, ctx = b.ctx, c = b.fc.current, i = ctx.i0;
  document.querySelector('meta[name=theme-color]').content = '#0f4f58';
  if (!mapCtl) { mapCtl = makeMap(root.querySelector('#t-map'), { lat: b.lat, lon: b.lon, zoom: 8 }); layerButtons(mapCtl, root.querySelector('#t-layers')); }
  // Keep the dot centred in the part of the map above the panel
  setTimeout(() => { mapCtl.setOffset(root.querySelector('#t-blue').offsetHeight / 2); mapCtl.setView(b.lat, b.lon); }, 50);
  const st = root.querySelector('#t-stale');
  if (b.fc.stale) { st.textContent = 'Offline: showing last saved data'; st.classList.remove('hidden'); } else st.classList.add('hidden');
  // Head row: place · temp · altitude in about the same size
  root.querySelector('#t-head').innerHTML = `<span class="place">${esc(b.name)}</span><span class="dot">·</span><span class="big">${fmtTemp(c.temperature_2m, s)}°</span><span class="dot">·</span><span class="alt">${b.fc.elevation != null ? Math.round(b.fc.elevation) + '<span class="unit">m</span>' : ''}</span>`;
  // Stat strip
  const H = ctx.H; const next3 = [i + 1, i + 2, i + 3];
  const rain = maxOf(next3.map(j => H.precipitation_probability?.[j]));
  const pt = pressureTrend(ctx, i);
  const arrow = pt == null ? '' : pt <= -0.8 ? '↓' : pt >= 0.8 ? '↑' : '→';
  root.querySelector('#t-strip').innerHTML = `
    <div class="s"><b>${rain ?? '–'}<span class="unit">%</span></b><span>Rain 3 h</span></div>
    <div class="s"><b>${fmtWind(c.wind_speed_10m, s)}<span class="unit">${windUnit(s)}</span></b><span>Wind ${compass8(c.wind_direction_10m)}</span></div>
    <div class="s"><b>${Math.round(H.uv_index?.[i] ?? 0)}</b><span>UV</span></div>
    <div class="s"><b>${Math.round(c.pressure_msl)}<span class="unit">${arrow}</span></b><span>Pressure</span></div>
    <div class="go">›</div>`;
  const signs = stormSigns(ctx);
  const extra = streetLines(b, s);
  root.querySelector('#t-why').innerHTML = signs.map(g => `<li class="warn"><b>${esc(g.title)}.</b> ${esc(g.why)}</li>`).join('')
    + whyNow(ctx, b.normals, s).slice(0, signs.length ? 2 : 3).map(t => `<li>${esc(t)}</li>`).join('')
    + extra.map(t => `<li class="src">${esc(t)}</li>`).join('');
  stormAlert(signs, ctx);
  // Day slider
  const today = todayDate(ctx); const dates = ctx.D.time;
  const ti = dates.indexOf(today);
  const avail = dates.slice(Math.max(0, ti - 1), ti + 8).filter(d => dayIndices(ctx, d).length >= 20);
  if (!selDay || !avail.includes(selDay)) selDay = today;
  const lbl = d => d === today ? 'Today' : dates.indexOf(d) === ti - 1 ? 'Yesterday' : dates.indexOf(d) === ti + 1 ? 'Tomorrow' : fmtDay(d).slice(0, 6);
  const days = root.querySelector('#t-days');
  days.innerHTML = avail.map(d => `<button data-d="${d}" class="${d === selDay ? 'on' : ''}">${lbl(d)}</button>`).join('');
  days.onclick = e => { const bt = e.target.closest('button'); if (!bt) return; selDay = bt.dataset.d; renderDay(b); days.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === bt)); };
  renderDay(b);
  // Alerts: warning events in the next 3 hours
  const evNow = timeline(ctx, today, s).filter(e => (new Date(e.time + 'Z') - new Date(H.time[i] + 'Z')) <= 3 * 3600e3);
  alertFromTimeline(evNow, today);
  if (!built) { built = true; requestAnimationFrame(() => slider.set(false)); } else slider.refresh();
}

function renderDay(b) {
  const s = state.settings, ctx = b.ctx; const d = selDay; const today = todayDate(ctx);
  const di = ctx.D.time.indexOf(d);
  const past = d < today;
  const parts = [`${fmtDay(d)}`, `${fmtTemp(ctx.D.temperature_2m_min[di], s)}° to ${fmtTemp(ctx.D.temperature_2m_max[di], s)}°`];
  if (ctx.D.precipitation_probability_max?.[di] != null && !past) parts.push(`rain chance up to ${ctx.D.precipitation_probability_max[di]}%`);
  if (past && ctx.D.precipitation_sum?.[di] != null) parts.push(`${ctx.D.precipitation_sum[di]} mm rain`);
  root.querySelector('#t-sum').textContent = parts.join(' · ');
  root.querySelector('#t-tlh').textContent = past ? 'What happened' : d === today ? 'What to expect' : 'What to expect that day';
  const ev = timeline(ctx, d, s, { fromNow: d === today });
  const tl = root.querySelector('#t-tl');
  if (!ev.length) { tl.innerHTML = `<li><div class="t">No notable changes</div><div class="w">${d === today ? 'The rest of today follows its normal pattern.' : 'A settled day with its normal pattern.'}</div></li>`; return; }
  tl.innerHTML = ev.map(e => {
    const span = e.endTime ? `${fmtTime(e.time)} to ${fmtTime(e.endTime)}` : `${fmtTime(e.time)}${['breeze', 'lowcloud', 'highcloud', 'rain'].includes(e.kind) ? ' onwards' : ''}`;
    const nextDay = e.time.slice(0, 10) !== d ? (hourOf(e.time) < 6 ? 'Tonight, ' : 'Tomorrow, ') : '';
    return `<li class="${e.warn ? 'warn' : ''}"><div class="t">${nextDay}${span}: ${esc(e.title)}</div><div class="w">${esc(e.why)}</div></li>`;
  }).join('');
}

// Lines from your own data sources (Meteomatics street-level weather, WAQI monitor), when set up.
function streetLines(b, s) {
  const out = [];
  const m = b.mm;
  if (m && m.T?.[0] != null) {
    const bits = [`${fmtTemp(m.T[0], s)}°`];
    if (m.RH?.[0] != null) bits.push(`humidity ${Math.round(m.RH[0])}%`);
    if (m.WS?.[0] != null) bits.push(`wind ${fmtWind(m.WS[0], s)} ${windUnit(s)}`);
    const d = m.T[0] - b.fc.current.temperature_2m;
    out.push(`At street level (90 m detail): ${bits.join(', ')}${Math.abs(d) >= 1 ? `, ${Math.abs(Math.round(d * 10) / 10)}° ${d > 0 ? 'warmer' : 'cooler'} than the area forecast` : ''}.`);
  }
  const w = b.waqi;
  if (w && !isNaN(w.aqi)) {
    const cat = w.aqi <= 50 ? 'good' : w.aqi <= 100 ? 'moderate' : w.aqi <= 150 ? 'unhealthy for sensitive people' : w.aqi <= 200 ? 'unhealthy' : 'very unhealthy';
    out.push(`Air monitor ${w.name.split(',')[0]}${w.km != null ? ` (${w.km} km away)` : ''}: AQI ${w.aqi}, ${cat}${w.pm25 != null ? `, PM2.5 index ${w.pm25}` : ''}.`);
  }
  return out;
}
