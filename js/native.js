// Bridges to the Android app. In the browser (GitHub Pages) NATIVE is false and nothing here is used.
export const NATIVE = !!window.Capacitor?.isNativePlatform?.();
export const Plugins = (NATIVE && window.Capacitor.Plugins) || {};

// Small stable number from a text key (notification ids must be 32-bit ints).
export function idFor(key) { let h = 0; for (const c of String(key)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % 2000000000 + 1; }

// Barometer: the phone's own air-pressure sensor, if it has one.
let baroOn = false;
export async function baroStart() {
  if (!NATIVE || !Plugins.Barometer) return false;
  try { const { available } = await Plugins.Barometer.isAvailable(); if (!available) return false; await Plugins.Barometer.start(); baroOn = true; return true; } catch { return false; }
}
export async function baroRead() {
  if (!baroOn) return null;
  try { const r = await Plugins.Barometer.getLatest(); return r && r.pressure != null && Date.now() - r.time < 60e3 ? r.pressure : null; } catch { return null; }
}
export async function baroStop() { if (baroOn) { baroOn = false; try { await Plugins.Barometer.stop(); } catch {} } }

// Tells the user once when a newer Android build has been published on GitHub.
export async function checkForUpdate(toast) {
  if (!NATIVE) return;
  try {
    const mine = (await (await fetch('build.json')).json()).build || 0;
    if (!mine) return;
    const day = new Date().toISOString().slice(0, 10);
    if (localStorage.getItem('wx.updchk') === day) return;
    localStorage.setItem('wx.updchk', day);
    const r = await Plugins.CapacitorHttp.get({ url: 'https://api.github.com/repos/hareesha14/weather-app/releases/latest', headers: { Accept: 'application/vnd.github+json' } });
    const m = /build[-\s]?(\d+)/i.exec(r?.data?.tag_name || '');
    if (m && +m[1] > mine) toast('A newer version of the app is ready. Download it from the GitHub releases page to update.');
  } catch { /* offline or rate limited: try again tomorrow */ }
}
