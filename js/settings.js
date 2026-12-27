import { state, setSettings, refreshHome, notifyListeners } from './state.js';
import * as api from './api.js';
import { esc, toast } from './util.js';
import { askPermission, notify } from './notify.js';
import { NATIVE } from './native.js';
import { go } from './app.js';

let root;
export function initSettings(el) { root = el; }

export function showSettings({ onboarding = false } = {}) {
  const s = state.settings; const z = s.zones;
  const sides = (key) => ['N', 'E', 'S', 'W'].map(d => `<label><input type="checkbox" data-zone="${key}" data-side="${d}" ${z[key].open[d] ? 'checked' : ''}> ${d}</label>`).join('');
  root.innerHTML = `<div class="scroll"><div class="page">
    ${onboarding ? `<h2>Welcome</h2><p class="muted">Set your home place first. It is saved only on this phone.</p>` : `<div class="dhead" style="padding:0 0 4px"><button class="back" id="s-back">‹ Back</button></div><h2>Settings</h2>`}
    <h3>Home place</h3>
    <div class="card">
      <div id="s-home" class="${s.home ? '' : 'muted'}">${s.home ? `<b>${esc(s.home.name)}</b><div class="small muted">${s.home.lat.toFixed(3)}, ${s.home.lon.toFixed(3)}</div>` : 'Not set yet'}</div>
      <div class="btnrow" style="margin-top:10px"><button class="btn" id="s-gps">Use my location</button></div>
      ${onboarding ? '' : `<label class="checks" style="margin-top:12px"><span><input type="checkbox" id="s-follow" ${s.followGps !== false ? 'checked' : ''}> Today shows where I am right now (GPS)</span></label><div class="small muted">Garden always uses the home place.</div>`}
      <div class="field" style="margin:12px 0 0"><label for="s-q">Or search</label><input type="search" id="s-q" placeholder="Town or area" autocomplete="off"></div>
      <ul class="results hidden" id="s-res"></ul>
    </div>
    ${onboarding ? '' : `
    <h3>Units</h3>
    <div class="card">
      <div class="field"><label>Temperature</label><div class="seg" id="s-t"><button data-v="C" class="${s.units.temp === 'C' ? 'on' : ''}">°C</button><button data-v="F" class="${s.units.temp === 'F' ? 'on' : ''}">°F</button></div></div>
      <div class="field" style="margin:0"><label>Wind</label><div class="seg" id="s-w"><button data-v="kmh" class="${s.units.wind === 'kmh' ? 'on' : ''}">km/h</button><button data-v="ms" class="${s.units.wind === 'ms' ? 'on' : ''}">m/s</button></div></div>
    </div>
    <h3>Alerts</h3>
    <div class="card">
      <div class="field"><label>How many events to show and alert on</label><div class="seg" id="s-a">${['fewer', 'normal', 'more'].map(v => `<button data-v="${v}" class="${s.alertLevel === v ? 'on' : ''}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</div></div>
      <label class="checks" style="margin-bottom:8px"><span><input type="checkbox" id="s-n" ${s.notify ? 'checked' : ''}> Notifications for warnings</span></label>
      <div class="small muted">Alerts come while the app is open or tracking. A web app can't check the weather on its own in the background.</div>
      <div class="btnrow" style="margin-top:10px"><button class="btn ghost" id="s-test">Send a test alert</button></div>
    </div>
    <h3>Garden zones</h3>
    <div class="card">
      <b>${esc(z.terrace.name)}</b>
      <div class="small muted" style="margin:2px 0 8px">Translucent roof. Rain does not count as watering. Open sides:</div>
      <div class="checks">${sides('terrace')}</div>
      <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
      <b>${esc(z.ground.name)}</b>
      <div class="small muted" style="margin:2px 0 8px">Rain counts. Direct sun window:</div>
      <div class="btnrow" style="align-items:center">From <input type="number" min="0" max="23" id="s-sf" value="${z.ground.sunFrom}" style="width:64px;padding:8px;border:1px solid var(--line);border-radius:10px"> to <input type="number" min="1" max="24" id="s-st" value="${z.ground.sunTo}" style="width:64px;padding:8px;border:1px solid var(--line);border-radius:10px"> h</div>
      <div class="small muted" style="margin:10px 0 8px">Open sides:</div>
      <div class="checks">${sides('ground')}</div>
    </div>
    <h3>Data and credits</h3>
    <div class="card small">
      <p>Weather, air quality, history, elevation and place search: <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo.com</a>, CC BY 4.0, free for non-commercial use.</p>
      <p>Satellite imagery: NASA GIBS / Worldview. Radar: RainViewer (personal use). Map and place names: © OpenStreetMap contributors (Nominatim). Coastlines: Natural Earth.</p>
      <p>Your home place, garden zones and sessions are stored only on this phone.</p>
      <div class="btnrow"><button class="btn ghost" id="s-refresh">Refresh data now</button><button class="btn ghost" id="s-clear">Clear all saved data</button></div>
    </div>`}
  </div></div>`;
  const back = root.querySelector('#s-back'); if (back) back.onclick = () => go('today');
  const setHome = async (lat, lon, name) => {
    name = name || await api.placeName(lat, lon);
    setSettings({ home: { name, lat: +lat.toFixed(4), lon: +lon.toFixed(4) } });
    toast('Home set to ' + name);
    go('today'); refreshHome({ force: true }).catch(e => toast(e.status === 429 ? 'The free weather service limit was reached. It resets tomorrow.' : 'Could not load weather. Check the connection.'));
  };
  root.querySelector('#s-gps').onclick = () => {
    if (!navigator.geolocation) return toast('Location is not available in this browser.');
    toast('Finding your location…');
    navigator.geolocation.getCurrentPosition(p => setHome(p.coords.latitude, p.coords.longitude), e => toast('Location blocked: ' + (e.message || 'allow it in Chrome settings')), { enableHighAccuracy: true, timeout: 20000 });
  };
  const q = root.querySelector('#s-q'), res = root.querySelector('#s-res'); let tmr;
  q.oninput = () => { clearTimeout(tmr); if (q.value.trim().length < 2) return res.classList.add('hidden'); tmr = setTimeout(async () => {
    try { const list = await api.searchPlaces(q.value.trim());
      res.innerHTML = list.map((p, k) => `<li data-k="${k}"><b>${esc(p.name)}</b> <span class="muted small">${esc([p.admin1, p.country].filter(Boolean).join(', '))}</span></li>`).join('') || '<li class="muted">No places found</li>';
      res.classList.remove('hidden');
      res.onclick = e => { const li = e.target.closest('li[data-k]'); if (!li) return; const p = list[+li.dataset.k]; setHome(p.latitude, p.longitude, p.name); };
    } catch { toast('Search needs a connection'); } }, 350); };
  if (onboarding) return;
  const seg = (id, fn) => root.querySelector(id).onclick = e => { const b = e.target.closest('button'); if (!b) return; b.parentNode.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); fn(b.dataset.v); notifyListeners(); };
  seg('#s-t', v => setSettings({ units: { ...state.settings.units, temp: v } }));
  seg('#s-w', v => setSettings({ units: { ...state.settings.units, wind: v } }));
  seg('#s-a', v => setSettings({ alertLevel: v }));
  root.querySelector('#s-follow').onchange = e => { setSettings({ followGps: e.target.checked }); refreshHome().catch(() => {}); };
  root.querySelector('#s-n').onchange = async e => {
    if (e.target.checked) { const r = await askPermission(); if (r !== 'granted') { e.target.checked = false; toast(NATIVE ? 'Notifications are blocked. Allow them for Weather analysis in your phone settings, under Apps.' : 'Notifications are blocked. Allow them for this app in Chrome.'); return; } }
    setSettings({ notify: e.target.checked });
  };
  root.querySelector('#s-test').onclick = async () => {
    if (!state.settings.notify) return toast('Turn on notifications first.');
    const ok = await notify('test.' + Date.now(), 'Test alert', 'Alerts from your weather app will look like this.');
    if (!ok) toast('Could not show a notification.');
  };
  root.querySelectorAll('input[data-zone]').forEach(cb => cb.onchange = () => {
    const zones = structuredClone(state.settings.zones); zones[cb.dataset.zone].open[cb.dataset.side] = cb.checked; setSettings({ zones }); notifyListeners();
  });
  const sun = () => { const zones = structuredClone(state.settings.zones); zones.ground.sunFrom = +root.querySelector('#s-sf').value; zones.ground.sunTo = +root.querySelector('#s-st').value; setSettings({ zones }); notifyListeners(); };
  root.querySelector('#s-sf').onchange = sun; root.querySelector('#s-st').onchange = sun;
  root.querySelector('#s-refresh').onclick = () => { refreshHome({ force: true }).then(() => toast('Updated')).catch(() => toast('Could not update. Check the connection.')); };
  root.querySelector('#s-clear').onclick = () => { if (confirm('Delete your home place, garden settings, sessions and saved data from this phone?')) { localStorage.clear(); location.reload(); } };
}
