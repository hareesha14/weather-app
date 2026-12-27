import { state, onData } from './state.js';
import { gardenPlan, todayDate } from './rules.js';
import { ring } from './ring.js';
import { esc, fmtTime, fmtDay } from './util.js';
import { notify } from './notify.js';

let root, zone = 'terrace', day = null, last = null;
const G = { fill: '#14532d', accent: '#7fd49b', track: 'rgba(255,255,255,.22)', halo: 'rgba(255,255,255,.10)', light: true };

export function initGarden(el) {
  root = el;
  root.innerHTML = `<div class="scroll">
    <div class="gpanel">
      <div class="seg" id="g-zone"><button data-z="terrace" class="on">Covered terrace</button><button data-z="ground">Open ground</button></div>
      <div class="advice" id="g-adv">…</div>
      <div class="rings4" id="g-rings"></div>
      <div class="gwhy" id="g-why"></div>
    </div>
    <div class="sheet">
      <div class="days" id="g-days"></div>
      <h3>What to do</h3>
      <ul class="tl" id="g-tl"></ul>
      <div class="credit">Drying is estimated from FAO-56 evapotranspiration (Open-Meteo), adjusted for each zone: the terrace roof cuts sun but grow bags dry fast, and rain never counts there; the open ground gets full sun only in its sun window, and expected rain counts. Change zone facts in Settings.</div>
    </div></div>`;
  root.querySelector('#g-zone').onclick = e => { const b = e.target.closest('button'); if (!b) return; zone = b.dataset.z; root.querySelectorAll('#g-zone button').forEach(x => x.classList.toggle('on', x === b)); render(last); };
  onData(render);
}

function render(b) {
  if (!b || !root) return; b = state.homeB || b; last = b;
  const s = state.settings, ctx = b.ctx; const today = todayDate(ctx);
  const dates = ctx.D.time; const ti = dates.indexOf(today); const avail = dates.slice(ti, ti + 4);
  if (!day || !avail.includes(day)) day = today;
  const lbl = d => d === today ? 'Today' : dates.indexOf(d) === ti + 1 ? 'Tomorrow' : fmtDay(d).slice(0, 6);
  const days = root.querySelector('#g-days');
  days.innerHTML = avail.map(d => `<button data-d="${d}" class="${d === day ? 'on' : ''}">${lbl(d)}</button>`).join('');
  days.onclick = e => { const bt = e.target.closest('button'); if (!bt) return; day = bt.dataset.d; render(last); };
  const p = gardenPlan(ctx, day, zone, s); if (!p) return;
  root.querySelector('#g-adv').textContent = p.advice;
  root.querySelector('#g-why').textContent = p.why;
  const r = p.rings;
  root.querySelector('#g-rings').innerHTML = [
    ['Drying', ring({ ...G, value: r.dry.cur, unit: 'mm', cur: r.dry.cur, min: 0, max: 8, minLabel: 0, maxLabel: 8, size: 78 })],
    ['Humidity', ring({ ...G, value: r.rh.cur ?? '–', unit: '%', cur: r.rh.cur, min: r.rh.min, max: r.rh.max, minLabel: r.rh.min, maxLabel: r.rh.max, size: 78 })],
    ['UV peak', ring({ ...G, value: r.uv.cur ?? 0, unit: '', cur: r.uv.cur, min: 0, max: 12, minLabel: 0, maxLabel: 12, size: 78 })],
    ['Rain', ring({ ...G, value: r.rain.cur, unit: '%', cur: r.rain.cur, min: 0, max: 100, minLabel: 0, maxLabel: 100, size: 78 })]
  ].map(([t, svg]) => `<div>${svg}<div>${t}</div></div>`).join('');
  const tl = root.querySelector('#g-tl');
  tl.innerHTML = p.timeline.length ? p.timeline.map(e => `<li class="${e.warn ? 'warn' : ''}"><div class="t">${e.endTime ? fmtTime(e.time) + ' to ' + fmtTime(e.endTime) : fmtTime(e.time)}: ${esc(e.title)}</div><div class="w">${esc(e.why)}</div></li>`).join('')
    : `<li><div class="t">Nothing special today</div><div class="w">Check the soil with a finger before watering.</div></li>`;
  // Alerts for today's warnings (both zones), once each
  if (day === today) for (const z of ['terrace', 'ground']) {
    const pz = z === zone ? p : gardenPlan(ctx, today, z, s);
    pz?.timeline.filter(e => e.warn && e.time >= ctx.H.time[ctx.i0]).slice(0, 2).forEach(e => notify(`g.${z}.${e.time}.${e.title.slice(0, 20)}`, `${s.zones[z].name}: ${e.title}`, `${fmtTime(e.time)}. ${e.why}`));
  }
}
