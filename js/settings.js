import { state, setSettings, refreshHome, notifyListeners } from './state.js';
import * as api from './api.js';
import { esc, toast } from './util.js';
import { askPermission, notify } from './notify.js';
import { NATIVE } from './native.js';
import { go } from './app.js';
import { attachSearch } from './search.js';
import { stormStatus, configureStormWatch, stormCheckNow } from './storm.js';
import { THEMES, themeKey } from './theme.js';
import { chatLog, setChatLog } from './chat.js';
import { DEFAULT_RANGES } from './chatrules.js';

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
      <div class="field" style="margin:12px 0 0"><label for="s-q">Or search</label><input type="search" id="s-q" placeholder="Town, area or street" autocomplete="off"></div>
      <ul class="results hidden" id="s-res"></ul>
    </div>
    ${onboarding ? '' : `
    <h3>Units</h3>
    <div class="card">
      <div class="field"><label>Temperature</label><div class="seg" id="s-t"><button data-v="C" class="${s.units.temp === 'C' ? 'on' : ''}">°C</button><button data-v="F" class="${s.units.temp === 'F' ? 'on' : ''}">°F</button></div></div>
      <div class="field" style="margin:0"><label>Wind</label><div class="seg" id="s-w"><button data-v="kmh" class="${s.units.wind === 'kmh' ? 'on' : ''}">km/h</button><button data-v="ms" class="${s.units.wind === 'ms' ? 'on' : ''}">m/s</button></div></div>
    </div>
    <h3>Colours</h3>
    <div class="card">
      <div class="themes" id="s-theme">${Object.entries(THEMES).map(([k, t]) => `<button data-v="${k}" class="${themeKey() === k ? 'on' : ''}"><i style="background:linear-gradient(135deg, ${t.swatch[0]}, ${t.swatch[1]})"></i>${esc(t.name)}</button>`).join('')}</div>
      <div class="small muted" style="margin-top:8px">Garden keeps its own green.</div>
    </div>
    <h3>Alerts</h3>
    <div class="card">
      <div class="field"><label>How many events to show and alert on</label><div class="seg" id="s-a">${['fewer', 'normal', 'more'].map(v => `<button data-v="${v}" class="${s.alertLevel === v ? 'on' : ''}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</div></div>
      <label class="checks" style="margin-bottom:8px"><span><input type="checkbox" id="s-n" ${s.notify ? 'checked' : ''}> Notifications for warnings</span></label>
      ${NATIVE ? `<label class="checks" style="margin:4px 0 6px"><span><input type="checkbox" id="s-storm" ${s.stormWatch !== false ? 'checked' : ''}> Storm watch: check every 30 minutes, also when the app is closed</span></label>
      <div class="small muted" id="s-stormst">Warns when pressure falls fast, wind picks up, or storms build, even if the sky still looks clear.</div>
      <div class="btnrow" style="margin-top:8px"><button class="btn ghost" id="s-stormnow">Check now</button></div>` : `<div class="small muted">Alerts come while the app is open or tracking. The Android app can also check every 30 minutes when it is closed.</div>`}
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
    <h3 id="s-chatlog">Chat</h3>
    <div class="card">
      <div class="small muted" style="margin-bottom:8px">Times of day the chat uses for words like evening (hours, 0 to 24):</div>
      ${['morning', 'afternoon', 'evening', 'night'].map(k => { const r = (s.chatRanges || {})[k] || DEFAULT_RANGES[k]; return `<div class="rangerow"><span>${k[0].toUpperCase() + k.slice(1)}</span><input type="number" min="0" max="24" data-r="${k}" data-e="0" value="${r[0]}"> to <input type="number" min="0" max="24" data-r="${k}" data-e="1" value="${r[1]}"></div>`; }).join('')}
      <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
      <b>Questions the chat couldn't answer</b>
      <div class="small muted" style="margin:2px 0 8px">Kept only on this phone. Copy them and send them over, so the next version understands them.</div>
      <div id="s-log"></div>
    </div>
    <h3>Extra data sources</h3>
    <div class="card">
      <div class="small muted" style="margin-bottom:10px">Optional. Your own free logins give finer city detail. They are saved only on this phone, never in the app's code. The app works without them.</div>
      <b>Meteomatics</b> <span class="small muted">weather at about 90 m detail</span>
      <div class="field" style="margin:8px 0 8px"><label for="s-mmu">API username</label><input type="text" id="s-mmu" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(s.keys?.mmUser || '')}"></div>
      <div class="field" style="margin:0 0 6px"><label for="s-mmp">API password</label><input type="password" id="s-mmp" autocomplete="off" value="${esc(s.keys?.mmPass || '')}"></div>
      <div class="small muted" id="s-mmst" style="margin-bottom:12px"></div>
      <b>WAQI</b> <span class="small muted">live readings from air quality monitors</span>
      <div class="field" style="margin:8px 0 6px"><label for="s-wq">Token</label><input type="text" id="s-wq" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(s.keys?.waqi || '')}"></div>
      <div class="small muted" id="s-wqst" style="margin-bottom:10px"></div>
      <div class="btnrow"><button class="btn" id="s-keys">Save and test</button><button class="btn ghost" id="s-keysclear">Remove</button></div>
    </div>
    <h3>Data and credits</h3>
    <div class="card small">
      <p>Weather, air quality, history, elevation and place search: Open-Meteo.com, CC BY 4.0, free for non-commercial use.</p>
      <p>Place search: OpenStreetMap via Photon (komoot) and Nominatim. Routes: OSRM. Built-up areas: OpenStreetMap via Overpass.</p>
      <p>Optional: Meteomatics weather (with your own account) and air quality monitors from the World Air Quality Index Project (aqicn.org) and the agencies that run them.</p>
      <p>Satellite imagery: NASA GIBS / Worldview. Radar: RainViewer (personal use). Map and place names: © OpenStreetMap contributors (Nominatim). Coastlines: Natural Earth.</p>
      <p>Your home place, garden zones and sessions are stored only on this phone.</p>
      <div class="btnrow"><button class="btn ghost" id="s-refresh">Refresh data now</button><button class="btn ghost" id="s-clear">Clear all saved data</button></div>
    </div>`}
  </div></div>`;
  const back = root.querySelector('#s-back'); if (back) back.onclick = () => go('today');
  const setHome = async (lat, lon, name) => {
    name = name || await api.placeName(lat, lon);
    setSettings({ home: { name, lat: +lat.toFixed(4), lon: +lon.toFixed(4) } });
    toast('Home set to ' + name); configureStormWatch();
    go('today'); refreshHome({ force: true }).catch(e => toast(e.status === 429 ? 'The free weather service limit was reached. It resets tomorrow.' : 'Could not load weather. Check the connection.'));
  };
  root.querySelector('#s-gps').onclick = () => {
    if (!navigator.geolocation) return toast('Location is not available in this browser.');
    toast('Finding your location…');
    navigator.geolocation.getCurrentPosition(p => setHome(p.coords.latitude, p.coords.longitude), e => toast('Location blocked: ' + (e.message || 'allow it in Chrome settings')), { enableHighAccuracy: true, timeout: 20000 });
  };
  attachSearch(root.querySelector('#s-q'), root.querySelector('#s-res'), p => setHome(p.lat, p.lon, p.label || p.name));
  if (onboarding) return;
  const seg = (id, fn) => root.querySelector(id).onclick = e => { const b = e.target.closest('button'); if (!b) return; b.parentNode.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); fn(b.dataset.v); notifyListeners(); };
  seg('#s-t', v => setSettings({ units: { ...state.settings.units, temp: v } }));
  seg('#s-w', v => setSettings({ units: { ...state.settings.units, wind: v } }));
  seg('#s-a', v => setSettings({ alertLevel: v }));
  root.querySelector('#s-theme').onclick = e => { const b = e.target.closest('button'); if (!b || b.classList.contains('on')) return; setSettings({ theme: b.dataset.v }); sessionStorage.setItem('wx.reopen', 'settings'); location.reload(); };
  root.querySelectorAll('input[data-r]').forEach(inp => inp.onchange = () => {
    const k = inp.dataset.r; const cr = { ...(state.settings.chatRanges || {}) }; const r = [...(cr[k] || DEFAULT_RANGES[k])];
    r[+inp.dataset.e] = Math.max(0, Math.min(24, Math.round(+inp.value || 0))); cr[k] = r; setSettings({ chatRanges: cr });
  });
  const drawLog = () => {
    const a = chatLog(); const el = root.querySelector('#s-log');
    el.innerHTML = a.length ? `<ul class="loglist">${a.map((x, k) => `<li><div><div>“${esc(x.q)}”</div><div class="small muted">${new Date(x.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · found: ${esc(x.found)} · ${esc(x.why)}</div></div><button class="logdel" data-k="${k}" aria-label="Delete">×</button></li>`).join('')}</ul>
      <div class="btnrow" style="margin-top:10px"><button class="btn ghost" id="s-logcopy">Copy all</button><button class="btn ghost" id="s-logclear">Delete all</button></div>` : '<div class="small muted">None yet.</div>';
    el.querySelectorAll('.logdel').forEach(b => b.onclick = () => { const l = chatLog(); l.splice(+b.dataset.k, 1); setChatLog(l); drawLog(); });
    el.querySelector('#s-logcopy')?.addEventListener('click', async () => {
      const txt = chatLog().map(x => `${new Date(x.at).toLocaleString('en-IN')} | ${x.q} | found: ${x.found} | ${x.why}`).join('\n');
      try { await navigator.clipboard.writeText(txt); toast('Copied'); } catch { prompt('Copy these questions:', txt); }
    });
    el.querySelector('#s-logclear')?.addEventListener('click', () => { if (confirm('Delete all saved questions?')) { setChatLog([]); drawLog(); } });
  };
  drawLog();
  root.querySelector('#s-follow').onchange = e => { setSettings({ followGps: e.target.checked }); refreshHome().catch(() => {}); };
  root.querySelector('#s-n').onchange = async e => {
    if (e.target.checked) { const r = await askPermission(); if (r !== 'granted') { e.target.checked = false; toast(NATIVE ? 'Notifications are blocked. Allow them for Weather analysis in your phone settings, under Apps.' : 'Notifications are blocked. Allow them for this app in Chrome.'); return; } }
    setSettings({ notify: e.target.checked }); configureStormWatch();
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
  const storm = root.querySelector('#s-storm');
  if (storm) {
    storm.onchange = async e => {
      if (e.target.checked) { const r = await askPermission(); if (r !== 'granted') { e.target.checked = false; toast('Notifications are blocked. Allow them for Weather analysis in your phone settings, under Apps.'); return; } setSettings({ notify: true }); }
      setSettings({ stormWatch: e.target.checked }); await configureStormWatch(); showStormStatus();
    };
    const showStormStatus = async () => { const st = await stormStatus(); const el = root.querySelector('#s-stormst'); if (el && st) el.textContent = st; };
    showStormStatus();
    root.querySelector('#s-stormnow').onclick = async () => {
      if (!state.settings.notify || state.settings.stormWatch === false) return toast('Turn on notifications and storm watch first.');
      await configureStormWatch(); toast('Checking…');
      const r = await stormCheckNow(); toast(r ? 'Storm watch: ' + r : 'Could not check just now.'); showStormStatus();
    };
  }
  root.querySelector('#s-keys').onclick = async () => {
    const keys = { mmUser: root.querySelector('#s-mmu').value.trim(), mmPass: root.querySelector('#s-mmp').value, waqi: root.querySelector('#s-wq').value.trim() };
    setSettings({ keys });
    const mmst = root.querySelector('#s-mmst'), wqst = root.querySelector('#s-wqst'); const h = state.here || s.home;
    if (keys.mmUser && keys.mmPass) {
      mmst.textContent = 'Testing…';
      try { const r = await api.meteomatics(keys.mmUser, keys.mmPass, [[h.lat, h.lon]], 1); const t = r?.[0]?.T?.[0]; mmst.textContent = t != null ? `Working: ${Math.round(t * 10) / 10}° right here now. Used today: ${api.mmUsedToday()} of 400.` : 'Connected, but no data came back.'; }
      catch (e) { mmst.textContent = e.auth ? 'Meteomatics did not accept this username and password.' : e.limit ? 'Today\'s allowance is used up. It resets tomorrow.' : NATIVE ? 'Could not reach Meteomatics. Check the connection and try again.' : 'Meteomatics works in the Android app; this browser blocked the request.'; }
    } else mmst.textContent = keys.mmUser || keys.mmPass ? 'Enter both the username and the password.' : '';
    if (keys.waqi) {
      wqst.textContent = 'Testing…';
      try { const r = await api.waqiNearest(keys.waqi, h.lat, h.lon); wqst.textContent = `Working: nearest monitor ${r.name}${r.km != null ? ` (${r.km} km)` : ''}, AQI ${r.aqi}.`; }
      catch (e) { wqst.textContent = e.waqi ? 'WAQI did not accept this token.' : 'Could not reach WAQI. Check the connection and try again.'; }
    } else wqst.textContent = '';
    refreshHome({ force: true }).catch(() => {});
  };
  root.querySelector('#s-keysclear').onclick = () => { setSettings({ keys: {} }); showSettings(); toast('Removed'); };
  root.querySelector('#s-refresh').onclick = () => { refreshHome({ force: true }).then(() => toast('Updated')).catch(() => toast('Could not update. Check the connection.')); };
  root.querySelector('#s-clear').onclick = () => { if (confirm('Delete your home place, garden settings, sessions and saved data from this phone?')) { localStorage.clear(); location.reload(); } };
}
