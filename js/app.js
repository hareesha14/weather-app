import { state, refreshHome } from './state.js';
import { initToday, showLoadError } from './today.js';
import { initDetail } from './detail.js';
import { initAnalyse, showAnalyse } from './analyse.js';
import { initGarden } from './garden.js';
import { initExplore, showExplore } from './explore.js';
import { initSettings, showSettings } from './settings.js';
import { toast } from './util.js';
import { DEMO } from './api.js';
import { NATIVE, checkForUpdate } from './native.js';
import { configureStormWatch } from './storm.js';
import { askPermission } from './notify.js';
import { setSettings } from './state.js';
import { applyTheme, T } from './theme.js';
import { watchTimelines } from './icons.js';
import { closeTop } from './back.js';

applyTheme();
// Test page only (?demo=1): show script errors on screen.
if (DEMO) { const show = m => setTimeout(() => toast('Error: ' + m, 9000), 500); window.addEventListener('error', e => show(e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno)); window.addEventListener('unhandledrejection', e => show(String(e.reason?.stack || e.reason).slice(0, 200))); }

const screens = ['today', 'detail', 'analyse', 'garden', 'explore', 'settings'];
let currentScreen = null;

export function go(name, { push = true } = {}) {
  if (!state.settings.home && name !== 'settings') name = 'settings';
  screens.forEach(s => document.getElementById('scr-' + s).classList.toggle('on', s === name));
  const navName = name === 'detail' || name === 'settings' ? 'today' : name;
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.go === navName));
  document.getElementById('nav').classList.toggle('garden', name === 'garden');
  if (name === 'analyse') showAnalyse();
  if (name === 'explore') showExplore();
  if (name === 'settings') showSettings({ onboarding: !state.settings.home });
  if (name === 'garden') document.querySelector('meta[name=theme-color]').content = '#1f6b3a';
  else document.querySelector('meta[name=theme-color]').content = T().meta;
  if (push && currentScreen && name !== currentScreen) history.pushState({ s: name, depth: (history.state?.depth || 0) + 1 }, '', '#' + name);
  currentScreen = name;
}
// Browser back (and the installed web app's back gesture): close what is open on top first.
window.addEventListener('popstate', e => {
  if (closeTop(currentScreen)) { history.pushState({ s: currentScreen, depth: (e.state?.depth || 0) + 1 }, '', '#' + currentScreen); return; }
  go(e.state?.s || 'today', { push: false });
});
// Android app: the phone's back gesture calls this. Returns false when there is nothing left to go back to,
// so the app goes to the background as usual.
window.wxBack = () => {
  if (closeTop(currentScreen)) return true;
  if ((history.state?.depth || 0) > 0) { history.back(); return true; }
  if (currentScreen && currentScreen !== 'today') { go('today', { push: false }); return true; }
  return false;
};

function boot() {
  if (DEMO && !state.settings.home) state.settings.home = { name: 'Bengaluru (demo)', lat: 12.9716, lon: 77.5946 };
  initToday(document.getElementById('scr-today'));
  initDetail(document.getElementById('scr-detail'));
  initAnalyse(document.getElementById('scr-analyse'));
  initGarden(document.getElementById('scr-garden'));
  initExplore(document.getElementById('scr-explore'));
  initSettings(document.getElementById('scr-settings'));
  document.getElementById('nav').onclick = e => { const b = e.target.closest('button'); if (b) go(b.dataset.go); };
  history.replaceState({ s: 'today', depth: 0 }, '', location.pathname + location.search);
  watchTimelines();
  go('today', { push: false });
  if (sessionStorage.getItem('wx.reopen') === 'settings' && state.settings.home) { sessionStorage.removeItem('wx.reopen'); go('settings'); }
  if (state.settings.home) load();
  setInterval(() => { if (document.visibilityState === 'visible' && state.settings.home) load(); }, 15 * 60e3);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.settings.home) load(); });
  if ('serviceWorker' in navigator && !DEMO && !NATIVE) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (NATIVE) { document.documentElement.classList.add('native'); setTimeout(() => checkForUpdate(toast), 5000); setTimeout(stormOnboard, 4000); }
}
let loading = false;
async function load() {
  if (loading) return; loading = true;
  try { await refreshHome(); configureStormWatch(); }
  catch (e) { console.error(e); const msg = e.status === 429 ? 'The free weather service limit was reached. It resets tomorrow.' : 'Could not load the weather. Check the connection, then reopen the app to try again.'; toast(msg); showLoadError(msg); }
  finally { loading = false; }
}
boot();

// Version 2: offer storm watch once (it needs notifications).
async function stormOnboard() {
  if (!state.settings.home || localStorage.getItem('wx.storm.asked')) { configureStormWatch(); return; }
  localStorage.setItem('wx.storm.asked', '1');
  if (!state.settings.notify && confirm('New: storm watch. The app can check the weather every 30 minutes, also when it is closed, and warn you when pressure falls fast with rising wind or storms build. Allow notifications for it?')) {
    const r = await askPermission();
    if (r === 'granted') { setSettings({ notify: true, stormWatch: true }); toast('Storm watch is on. You can change it in Settings.'); }
  }
  configureStormWatch();
}
