import { state, onData } from './state.js';
import { detailRows } from './rules.js';
import { ring } from './ring.js';
import { esc } from './util.js';
import { go } from './app.js';
import { icon } from './icons.js';
import { T } from './theme.js';

const DICON = { temp: 'temp', rh: 'drop', wind: 'wind', aloft: 'mountain', p: 'gauge', cloud: 'cloud', uv: 'uv', aq: 'air' };
let root;
export function initDetail(el) {
  root = el;
  root.innerHTML = `<div class="scroll"><div class="dhead"><button class="back" id="d-back">‹ Back</button><h2>Why it's like this</h2></div><div class="rows" id="d-rows"><div class="empty">Loading…</div></div>
  <div class="rows credit">Rings show the last 24 hours: lowest at the left end, highest at the right end, dot = now. Compared with the last 7 days at this hour and with the 10-year normal for this date (Open-Meteo historical data). Air quality: CAMS model via Open-Meteo; monitor readings from the World Air Quality Index Project (aqicn.org) when set up.</div></div>`;
  root.querySelector('#d-back').onclick = () => go('today');
  onData(render);
}
function render(b) {
  if (!b || !root) return;
  const rows = detailRows(b.ctx, b.normals, b.aq, state.settings);
  const aqr = rows.find(r => r.key === 'aq'), tr = rows.find(r => r.key === 'temp');
  if (aqr && b.waqi) { aqr.reason += ` Nearest monitor, ${b.waqi.name.split(',')[0]}${b.waqi.km != null ? ' (' + b.waqi.km + ' km)' : ''}: AQI ${b.waqi.aqi}${b.waqi.dominant ? ', mainly ' + b.waqi.dominant.toUpperCase().replace('PM25', 'PM2.5') : ''}.`; aqr.tags.push('monitor reading: WAQI'); }
  if (tr && b.mm?.T?.[0] != null) { tr.reason += ` At street level (90 m detail, Meteomatics) it is ${Math.round(b.mm.T[0] * 10) / 10}°.`; }
  root.querySelector('#d-rows').innerHTML = rows.map((r, k) => `
    <div class="row">
      ${ring({ value: r.value ?? '–', unit: r.unit, cur: r.cur, min: r.rmin, max: r.rmax, minLabel: r.min, maxLabel: r.max, fill: T().shades[k % 4], accent: T().sky, size: 96, label: r.title, dir: r.dir ?? null })}
      <div class="txt">
        <div class="ttl">${icon(DICON[r.key] || 'dot', 'ico dico')}<span>${esc(r.title)}</span></div>
        <div class="mean">${esc(r.meaning)}</div>
        <div class="rsn">${esc(r.reason)}</div>
        ${r.tags.length ? `<div class="tags">${r.tags.map(t => `<span class="tag ${r.warn ? 'warn' : ''}">${esc(t)}</span>`).join('')}</div>` : ''}
      </div>
    </div>`).join('');
}
