// Storm watch: looks for the signs that often come before a storm or squall, even under a clear sky.
// - In the app (Today): read from the forecast for where you are, every time the data refreshes.
// - In the Android app, also with the app closed: the phone checks about every 30 minutes on its own
//   (StormWatch in the Android code uses the same rules, plus the phone's pressure sensor if it has one).
import { state } from './state.js';
import { pressureTrend, pressureAhead } from './rules.js';
import { mean, maxOf, round, fmtWind, windUnit, fmtTime, compass8 } from './util.js';
import { NATIVE, Plugins } from './native.js';
import { notify } from './notify.js';

const THUNDER = new Set([95, 96, 99]);

// Signs for now and the next 6 hours, strongest first. Each: { kind, title, why, warn }
export function stormSigns(ctx) {
  const H = ctx.H, i = ctx.i0, s = state.settings; const out = [];
  if (!H.pressure_msl || H.wind_speed_10m?.[i] == null) return out;
  const pt = pressureTrend(ctx, i), pa = pressureAhead(ctx, i);
  const fall = Math.min(pt ?? 0, pa ?? 0);
  const next = k => [1, 2, 3].map(d => H[k]?.[i + d]);
  const next6 = k => [1, 2, 3, 4, 5, 6].map(d => H[k]?.[i + d]);
  const ws = H.wind_speed_10m; const wNext = maxOf([ws[i], ...next('wind_speed_10m')]);
  const usual = mean([1, 2, 3, 4, 5, 6, 7].map(d => ws[i - 24 * d]).filter(v => v != null));
  const gMax = maxOf(next6('wind_gusts_10m'));
  const ppMax = maxOf(next('precipitation_probability')) ?? 0;
  const cape = maxOf(next6('cape')) ?? 0;
  const thunderAt = [1, 2, 3, 4, 5, 6].map(d => i + d).find(j => THUNDER.has(H.weather_code?.[j]));
  const cloud = H.cloud_cover?.[i];
  const clearNow = cloud != null && cloud < 40;
  const wU = windUnit(s), W = v => fmtWind(v, s);
  const fallTxt = `${Math.abs(round(fall, 1))} hPa in 3 hours beyond its normal daily swing`;
  if (fall <= -1.5 && ((usual != null && wNext >= usual + 8) || (gMax ?? 0) >= 35)) {
    out.push({ kind: 'storm', warn: true, title: 'Storm signs: pressure falling while the wind picks up',
      why: `Pressure is dropping ${fallTxt}, and wind is rising to ${W(wNext)} ${wU}${usual != null ? ` (usually about ${W(usual)} at this hour)` : ''}${gMax ? `, gusts to ${W(gMax)}` : ''}. This pattern often comes before a storm or squall${clearNow ? ', even though the sky looks fairly clear now' : ''}.` });
  }
  if (thunderAt != null || (cape >= 1500 && ppMax >= 40)) {
    out.push({ kind: 'thunder', warn: true, title: thunderAt != null ? `Thunderstorms possible from ${fmtTime(H.time[thunderAt])}` : 'Air is unstable: thunderstorms can build',
      why: `${cape >= 1000 ? `The air has a lot of rising energy (CAPE ${Math.round(cape)} J/kg), so tall storm clouds can grow fast. ` : ''}Rain chance up to ${ppMax}% in the next 3 hours.${clearNow ? ' Storm clouds can build quickly from a clear sky on days like this.' : ''}` });
  }
  if (!out.length && fall <= -2.5) {
    out.push({ kind: 'pfall', warn: true, title: 'Pressure is falling fast',
      why: `Down ${fallTxt}. A fall this quick often comes before wind, cloud or rain within the next half day.` });
  }
  if ((gMax ?? 0) >= 50 && !out.some(o => o.kind === 'storm')) {
    const j = [1, 2, 3, 4, 5, 6].map(d => i + d).find(x => H.wind_gusts_10m?.[x] === gMax);
    out.push({ kind: 'gust', warn: true, title: `Strong gusts up to ${W(gMax)} ${wU}`, why: `Expected ${j != null ? 'around ' + fmtTime(H.time[j]) : 'in the next 6 hours'}, from the ${compass8(H.wind_direction_10m?.[j ?? i])}. Secure loose things outdoors.` });
  }
  return out;
}

// Alerts while the app is open. Each kind alerts at most once in 6 hours.
export function stormAlert(signs, ctx) {
  const s = state.settings;
  if (W() && s.stormWatch !== false && s.notify) return; // the phone's own storm watch sends these
  const block = Math.floor(Date.now() / (6 * 3600e3));
  for (const sg of signs.slice(0, 2)) notify(`storm.${sg.kind}.${block}`, sg.title, sg.why);
}

// ---------- Android background watch ----------
const W = () => NATIVE && Plugins.StormWatch;
export async function configureStormWatch() {
  if (!W()) return;
  const s = state.settings; const h = s.home;
  try {
    await Plugins.StormWatch.configure({ enabled: !!(s.stormWatch !== false && s.notify && h), lat: h?.lat ?? 0, lon: h?.lon ?? 0, name: h?.name ?? '', useGps: s.followGps !== false });
  } catch (e) { console.error(e); }
}
export async function stormStatus() {
  if (!W()) return null;
  try {
    const st = await Plugins.StormWatch.status();
    if (!st.enabled) return state.settings.notify ? 'Storm watch is off.' : 'Turn on notifications above to use storm watch.';
    if (!st.lastCheckAt) return 'On. The first check runs within 30 minutes.';
    const t = new Date(st.lastCheckAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    return `On. Last check ${t}${st.lastPlace ? ' for ' + st.lastPlace : ''}: ${st.lastResult || 'all calm'}.${st.barometer ? ' Your phone\'s pressure sensor is used too.' : ''}`;
  } catch { return null; }
}
export async function stormCheckNow() {
  if (!W()) return null;
  try { return (await Plugins.StormWatch.checkNow()).result; } catch { return null; }
}
