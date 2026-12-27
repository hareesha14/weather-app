import { state, onData, refreshHome } from './state.js';
import { makeMap, layerButtons } from './map.js';
import { timeline, whyNow, todayDate, pressureTrend, dayIndices } from './rules.js';
import { esc, fmtTemp, fmtWind, windUnit, fmtTime, fmtDay, maxOf, minOf, hourOf, compass8 } from './util.js';
import { alertFromTimeline } from './notify.js';
import { go } from './app.js';

let root, mapCtl, panel, selDay = null, built = false;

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
        <div class="strip" id="t-strip" role="button" aria-label="Open detailed view"></div>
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
  setupDrag();
  onData(render);
}

function collapsedOffset() {
  const blue = root.querySelector('#t-blue');
  return Math.max(0, panel.offsetHeight - blue.offsetHeight);
}
let expanded = false;
function setPanel(exp) {
  expanded = exp;
  panel.style.transform = exp ? 'translateY(0)' : `translateY(${collapsedOffset()}px)`;
}
function setupDrag() {
  const blue = root.querySelector('#t-blue');
  let y0 = null, base = 0, moved = false;
  blue.addEventListener('pointerdown', e => { if (e.target.closest('#t-strip')) return; y0 = e.clientY; base = expanded ? 0 : collapsedOffset(); moved = false; panel.classList.add('dragging'); blue.setPointerCapture(e.pointerId); });
  blue.addEventListener('pointermove', e => {
    if (y0 == null) return; const dy = e.clientY - y0; if (Math.abs(dy) > 6) moved = true;
    const t = Math.max(0, Math.min(collapsedOffset(), base + dy)); panel.style.transform = `translateY(${t}px)`;
  });
  const end = e => {
    if (y0 == null) return; panel.classList.remove('dragging');
    const dy = e.clientY - y0; y0 = null;
    if (!moved) setPanel(!expanded); else setPanel(dy < 0 ? (Math.abs(dy) > 40 ? true : expanded) : (dy > 40 ? false : expanded));
  };
  blue.addEventListener('pointerup', end); blue.addEventListener('pointercancel', end);
  // swipe down on the sheet top to collapse
  const sheet = root.querySelector('#t-sheet'); let sy = null;
  sheet.addEventListener('touchstart', e => { sy = sheet.scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
  sheet.addEventListener('touchmove', e => { if (sy != null && e.touches[0].clientY - sy > 70) { setPanel(false); sy = null; } }, { passive: true });
  window.addEventListener('resize', () => setPanel(expanded));
}

function render(b) {
  if (!b) return;
  const s = state.settings, ctx = b.ctx, c = b.fc.current, i = ctx.i0;
  const night = c.is_day === 0;
  root.querySelector('#t-blue').classList.toggle('night', night);
  document.querySelector('meta[name=theme-color]').content = night ? '#0f1f5c' : '#1e3fae';
  if (!mapCtl) { mapCtl = makeMap(root.querySelector('#t-map'), { lat: b.lat, lon: b.lon, zoom: 7 }); layerButtons(mapCtl, root.querySelector('#t-layers')); }
  else mapCtl.setView(b.lat, b.lon);
  // Leaflet: keep the dot visible above the panel
  setTimeout(() => { mapCtl.map.invalidateSize(); const off = (root.querySelector('#t-blue').offsetHeight) / 2; mapCtl.map.panBy([0, off], { animate: false }); }, 50);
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
  root.querySelector('#t-why').innerHTML = whyNow(ctx, b.normals, s).map(t => `<li>${esc(t)}</li>`).join('');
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
  if (!built) { built = true; requestAnimationFrame(() => setPanel(false)); } else setPanel(expanded);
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
    const nextDay = e.time.slice(0, 10) !== d ? (hourOf(e.time) < 6 ? ' tonight' : ' tomorrow') : '';
    return `<li class="${e.warn ? 'warn' : ''}"><div class="t">${span}${nextDay}: ${esc(e.title)}</div><div class="w">${esc(e.why)}</div></li>`;
  }).join('');
}
