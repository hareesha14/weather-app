// Bridges to the Android app. In the browser (GitHub Pages) NATIVE is false and nothing here is used.
export const NATIVE = !!window.Capacitor?.isNativePlatform?.();
export const Plugins = (NATIVE && window.Capacitor.Plugins) || {};

// Small stable number from a text key (notification ids must be 32-bit ints).
// Identifies the app to free map and place-name services, as their usage rules ask.
export const APP_UA = 'WeatherAnalysisApp/2.0 (personal weather app; https://github.com/hareesha14/weather-app)';

export function idFor(key) { let h = 0; for (const c of String(key)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % 2000000000 + 1; }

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
