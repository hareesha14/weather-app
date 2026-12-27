// The rules engine: turns raw forecast numbers into events, reasons and advice.
// Everything here runs on the phone. Wording stays cautious ("may", "likely"),
// because these are readings of a forecast model, not certainties.
import { mean, minOf, maxOf, sum, round, compass, compass8, angDiff, fmtTime, hourOf, dateOf, wetBulb, fmtTemp, fmtWind, windUnit, tempDelta } from './util.js';

const LAPSE = 6.5; // °C per km, standard environmental lapse rate

export function prep(fc, extra = {}) {
  const H = fc.hourly;
  const curHour = (fc.current?.time || H.time[0]).slice(0, 13) + ':00';
  let i0 = H.time.indexOf(curHour); if (i0 < 0) i0 = Math.min(H.time.length - 1, 7 * 24);
  const ctx = { fc, H, D: fc.daily, i0, elev: fc.elevation ?? null, lat: fc.latitude, lon: fc.longitude, ...extra };
  ctx.tide = buildTide(H, i0);
  return ctx;
}
const val = (ctx, v, i) => ctx.H[v] ? ctx.H[v][i] : null;
export const dayIndices = (ctx, date) => ctx.H.time.map((t, i) => [t, i]).filter(([t]) => t.startsWith(date)).map(([, i]) => i);
export const todayDate = ctx => ctx.H.time[ctx.i0].slice(0, 10);

// ---------- Pressure: remove the normal twice-daily tide ----------
// Tropical pressure rises and falls about 2–3 hPa twice a day on its own (peaks near 10 am and 10 pm).
// We learn this cycle from the past 7 days and subtract it, so only unusual change counts.
function buildTide(H, i0) {
  const p = H.pressure_msl; const cyc = Array(24).fill(0); const cnt = Array(24).fill(0);
  if (!p) return cyc;
  for (let i = 12; i < Math.min(i0, p.length - 12); i++) {
    const win = p.slice(i - 12, i + 12); if (win.some(v => v == null)) continue;
    const m = win.reduce((a, b) => a + b, 0) / 24; const hr = hourOf(H.time[i]);
    cyc[hr] += p[i] - m; cnt[hr]++;
  }
  if (cnt.filter(Boolean).length < 20) { // not enough history: use a textbook tide
    for (let h = 0; h < 24; h++) cyc[h] = 1.2 * Math.cos((h - 10) / 12 * 2 * Math.PI);
    return cyc;
  }
  return cyc.map((s, h) => cnt[h] ? s / cnt[h] : 0);
}
export function pressureTrend(ctx, i, span = 3) {
  const p = ctx.H.pressure_msl; if (!p || p[i] == null || p[i - span] == null) return null;
  const adj = j => p[j] - ctx.tide[hourOf(ctx.H.time[j])];
  return round(adj(i) - adj(i - span), 1);
}
export function pressureAhead(ctx, i, span = 3) {
  const p = ctx.H.pressure_msl; if (!p || p[i + span] == null) return null;
  const adj = j => p[j] - ctx.tide[hourOf(ctx.H.time[j])];
  return round(adj(i + span) - adj(i), 1);
}

// Helpers about the place
function onshore(ctx, dir) { // wind blowing from the sea toward land?
  if (!ctx.coast || ctx.coast.km > 80 || dir == null) return false;
  return angDiff(dir, ctx.coast.dirToSea) <= 60; // wind direction is where it comes FROM
}
function offshore(ctx, dir) {
  if (!ctx.coast || ctx.coast.km > 80 || dir == null) return false;
  return angDiff(dir, (ctx.coast.dirToSea + 180) % 360) <= 60;
}
export function aloftHeight(ctx, level) { // metres above ground of a pressure level, now
  const g = val(ctx, `geopotential_height_${level}hPa`, ctx.i0);
  if (g == null) return level === 850 ? 1500 : 800;
  return Math.max(50, Math.round((g - (ctx.elev || 0)) / 50) * 50);
}
function inversionAt(ctx, i) { // °C warmer at 925 hPa than at the ground?
  const t925 = val(ctx, 'temperature_925hPa', i), t2 = val(ctx, 'temperature_2m', i), g = val(ctx, 'geopotential_height_925hPa', i);
  if (t925 == null || t2 == null || g == null) return null;
  const above = g - (ctx.elev || 0); if (above < 80) return null; // level is under or at the ground
  return { strength: t925 - t2, height: Math.round(above / 50) * 50 };
}
export function terrainKind(tr) {
  if (!tr) return null;
  const c = tr.center; const r1 = mean(tr.rings[0].h), r2 = mean(tr.rings[1].h), r3 = mean(tr.rings[2].h);
  const relief = maxOf(tr.rings.flatMap(r => r.h)) - minOf(tr.rings.flatMap(r => r.h));
  const rel = c - mean([r1, r2, r3]);
  // Downhill direction: where the 4 km ring is lowest
  let lowB = 0, lowH = Infinity; tr.rings[1].h.forEach((hh, k) => { if (hh < lowH) { lowH = hh; lowB = k * 45; } });
  let kind = 'flat ground';
  if (relief < 40) kind = 'flat ground';
  else if (rel > 60) kind = 'hilltop or ridge';
  else if (rel < -60) kind = 'valley or basin';
  else if (relief > 150) kind = 'hillside';
  else kind = 'gently rolling ground';
  return { kind, relief: Math.round(relief), rel: Math.round(rel), downhill: compass8(lowB), downhillDeg: lowB };
}

// ---------- "What to expect" timeline ----------
const LIMITS = { fewer: 4, normal: 6, more: 9 };
export function timeline(ctx, date, settings, { fromNow = true } = {}) {
  const idx = dayIndices(ctx, date);
  if (!idx.length) return [];
  const level = settings?.alertLevel || 'normal';
  const strict = level === 'fewer' ? 1.3 : level === 'more' ? 0.8 : 1;
  let start = idx[0]; if (fromNow && date === todayDate(ctx)) start = Math.max(start, ctx.i0 + 1);
  // For today, also look into the early hours of tomorrow (the night ahead).
  let end = idx[idx.length - 1] + 1; if (date === todayDate(ctx)) end = Math.min(ctx.H.time.length, end + 7);
  const ev = []; const seen = new Set();
  const add = (i, kind, title, why, score, warn = false, endI = null) => {
    if (seen.has(kind)) return; if (i < start) i = start;
    if (kind === 'prise' && seen.has('pdrop')) return; if (kind === 'pdrop' && seen.has('prise')) return;
    seen.add(kind);
    ev.push({ i, time: ctx.H.time[i], endTime: endI != null ? ctx.H.time[endI] : null, kind, title, why, score, warn });
  };
  const H = ctx.H; const g = v => H[v] || [];
  const T = g('temperature_2m'), RH = g('relative_humidity_2m'), Td = g('dew_point_2m'), WS = g('wind_speed_10m'), WD = g('wind_direction_10m'),
    GU = g('wind_gusts_10m'), PP = g('precipitation_probability'), PR = g('precipitation'), LO = g('cloud_cover_low'), HI = g('cloud_cover_high'),
    CC = g('cloud_cover'), UV = g('uv_index'), DAY = g('is_day'), CAPE = g('cape');
  const s = settings;
  for (let i = Math.max(start, 3); i < end; i++) {
    const hr = hourOf(H.time[i]); const night = DAY[i] === 0;
    // Breeze sets in
    if (WS[i] != null && WS[i] - WS[i - 2] >= 6 * strict && WS[i] >= 10) {
      const cools = T[i + 2] != null && T[i + 2] <= T[i] - 1;
      let kindTxt = cools ? 'a cool breeze' : 'a breeze', why = `Wind picks up from about ${fmtWind(WS[i - 2], s)} to ${fmtWind(WS[i], s)} ${windUnit(s)}.`;
      if (!night && onshore(ctx, WD[i])) { kindTxt = 'a sea breeze'; why = `The land has warmed more than the sea ${ctx.coast.km} km away, so cooler sea air flows in.`; }
      else if (night && offshore(ctx, WD[i])) { kindTxt = 'a land breeze'; why = 'The land cools faster than the sea at night, so air drains out toward the coast.'; }
      else if (ctx.terrain && ctx.terrain.relief > 150 && night) { kindTxt = 'a cool downslope breeze'; why = `Air cooling on the slopes around you slides downhill (towards the ${ctx.terrain.downhill}).`; }
      add(i, 'breeze', `${kindTxt} sets in from the ${compass8(WD[i])}`, why, 7, false);
    }
    // Wind turns
    if (WS[i] >= 8 && WD[i] != null && WD[i - 3] != null && angDiff(WD[i], WD[i - 3]) >= 70) {
      const pt = pressureTrend(ctx, i);
      const why = pt != null && pt <= -0.8 ? 'Along with falling pressure, this can mean a change of air mass, like a trough or front.' : 'A shift in the local air flow.';
      add(i, 'turn', `wind turns to come from the ${compass8(WD[i])}`, why, 5);
    }
    // Gusts
    if (GU[i] >= 40 * strict && (GU[i - 1] ?? 0) < 40 * strict) add(i, 'gust', `gusts up to ${fmtWind(GU[i], s)} ${windUnit(s)}`, CAPE[i] > 800 ? 'Unstable air can bring sudden strong gusts near storms.' : 'Stronger winds mix down from higher up.', 8, true);
    // Pressure
    const pt = pressureTrend(ctx, i);
    if (pt != null && pt <= -1.2 * strict) add(i - 1, 'pdrop', 'pressure may dip more than its usual daily swing', `After removing the normal twice-daily tide, pressure falls about ${Math.abs(pt)} hPa in 3 hours. That often comes before cloud, wind or rain.`, 8, pt <= -2);
    if (pt != null && pt >= 1.5 * strict) add(i - 1, 'prise', 'pressure rises steadily', `About +${pt} hPa in 3 hours beyond the daily tide, usually a sign of settling, drier air.`, 4);
    // Rain
    if (PP[i] >= 40 && (PP[i - 1] ?? 0) < 40) {
      const storm = CAPE[i] >= 1000;
      let j = i; while (j + 1 < end && PP[j + 1] >= 40) j++;
      add(i, 'rain', storm ? `thunderstorms possible (${PP[i]}%)` : `rain possible (${maxOf(PP.slice(i, j + 1))}%)`,
        storm ? `The air is unstable (CAPE ${Math.round(CAPE[i])} J/kg), so rising warm air can build storm clouds.` : `The models give ${round(sum(PR.slice(i, j + 1)), 1)} mm over this spell.`, 9, true, j > i ? j + 1 : null);
    }
    // Clouds
    if (LO[i] >= 50 && (LO[i - 3] ?? 100) < 30 && HI[i] >= 30) add(i, 'lowcloud', 'low clouds may cover the high layer', `Low cloud grows from ${Math.round(LO[i - 3])}% to ${Math.round(LO[i])}% under the high cloud, often from moist air near the ground.`, 6);
    else if (HI[i] >= 60 && (HI[i - 3] ?? 100) < 30) add(i, 'highcloud', 'thin high cloud spreads in', 'High ice cloud often runs ahead of a change in weather by a day or so.', 5);
    if (CC[i] <= 25 && (CC[i - 3] ?? 0) >= 60) add(i, 'clear', night ? 'skies clear, so it cools faster' : 'skies clear and the sun gets through', night ? 'With no cloud blanket, the ground loses heat to space quickly.' : 'Cloud breaks up as drier air moves in.', 5);
    // Temperature
    if (T[i] - T[i - 1] <= -1.5 * strict && !(hr >= 17 && hr <= 19)) add(i, 'tdrop', `temperature drops quickly, about ${Math.round(tempDelta(T[i - 1] - T[i], s))}° in an hour`, PP[i] >= 30 ? 'Rain-cooled air spreading out.' : 'A change of air mass or a cool outflow.', 7, true);
    // Mist, fog, dew
    if (night && T[i] - Td[i] <= 1.5 && WS[i] <= 7) add(i, 'fog', 'mist or fog possible', `The air is close to saturation (dew point ${fmtTemp(Td[i], s)}°) with light wind.`, 6);
    else if (night && T[i] - Td[i] <= 2.5 && CC[i] < 30) add(i, 'dew', 'dew likely on plants and cars', 'Clear sky lets surfaces cool below the dew point.', 3);
    // Inversion
    const inv = inversionAt(ctx, i);
    if (inv && inv.strength >= 0 && (hr <= 9 || hr >= 21)) add(i, 'inv', `a warm layer at about ${inv.height} m traps cool air and haze`, 'Air above is warmer than at the ground, so smoke and haze stay low until the sun heats the ground.', 4);
    // UV
    if (UV[i] >= 8 && (UV[i - 1] ?? 0) < 8) { let j = i; while (j + 1 < end && UV[j + 1] >= 8) j++; add(i, 'uv', `UV very high (${Math.round(maxOf(UV.slice(i, j + 1)))})`, 'High sun angle and few clouds.', 4, false, j + 1); }
    // Heat stress
    const wb = wetBulb(T[i], RH[i]);
    if (wb != null && wb >= 27) add(i, 'heat', `muggy heat (wet-bulb ${round(wb, 0)}°)`, 'Sweat evaporates slowly in this humid heat, so the body cools poorly.', 8, true);
    // Drying
    if (RH[i] - RH[i - 3] <= -20 * strict) add(i, 'dry', 'drier air arrives', `Humidity falls from ${Math.round(RH[i - 3])}% to ${Math.round(RH[i])}% in 3 hours.`, 5);
  }
  // Coldest point of the coming night (gives a useful anchor)
  const nightIdx = []; for (let i = start; i < end; i++) { const hr = hourOf(H.time[i]); if (hr >= 0 && hr <= 8 && (i > ctx.i0 || date !== todayDate(ctx))) nightIdx.push(i); }
  if (nightIdx.length >= 3) {
    let mi = nightIdx[0]; nightIdx.forEach(i => { if (T[i] < T[mi]) mi = i; });
    const cloudy = CC[mi] >= 70;
    add(mi, 'cold', `coldest point, about ${fmtTemp(T[mi], s)}°`, cloudy ? 'Cloud cover holds in some warmth tonight.' : 'Ground keeps losing heat until just before sunrise.', 2);
  }
  const cap = LIMITS[level] || 6;
  const top = ev.sort((a, b) => b.score - a.score).slice(0, cap).sort((a, b) => a.time.localeCompare(b.time));
  return top;
}

// ---------- "Why it's like this now" ----------
export function normalNow(ctx, normals) {
  if (!normals) return null;
  const md = ctx.H.time[ctx.i0].slice(5, 10); return normals[md] || null;
}
function normalTempAt(n, hr) { // rough hourly normal from normal max/min
  if (!n) return null;
  const f = (Math.cos((hr - 15) / 24 * 2 * Math.PI) + 1) / 2; // 1 at 3 pm, 0 at 3 am
  const g = hr >= 3 && hr < 6 ? 0 : f; // coldest near dawn
  return n.tmin + (n.tmax - n.tmin) * g;
}
export function whyNow(ctx, normals, settings) {
  const i = ctx.i0, s = settings; const lines = [];
  const T = val(ctx, 'temperature_2m', i), RH = val(ctx, 'relative_humidity_2m', i), WD = val(ctx, 'wind_direction_10m', i),
    CC = val(ctx, 'cloud_cover', i), day = val(ctx, 'is_day', i) === 1;
  const n = normalNow(ctx, normals); const hr = hourOf(ctx.H.time[i]);
  const nT = normalTempAt(n, hr);
  const d850 = val(ctx, 'wind_direction_850hPa', i), rh850 = val(ctx, 'relative_humidity_850hPa', i);
  const h850 = aloftHeight(ctx, 850), h925 = aloftHeight(ctx, 925);
  // Temperature compared with normal
  if (nT != null && T != null && Math.abs(T - nT) >= 2) {
    const warm = T > nT; let cause = '';
    if (warm && day && CC < 25) cause = 'clear skies let the sun heat the ground';
    else if (warm && !day && CC >= 70) cause = 'cloud cover is holding in the day\'s warmth';
    else if (!warm && day && CC >= 70) cause = 'thick cloud is keeping the sun off';
    else if (!warm && rh850 != null && rh850 < 40) cause = `dry air from the ${compass8(d850)} at about ${h850} m lets heat escape`;
    else if (!warm && !day && CC < 30) cause = 'a clear sky lets heat escape to space';
    else if (onshore(ctx, WD)) cause = 'air is coming in from the sea';
    lines.push({ score: 9, text: `About ${Math.round(Math.abs(tempDelta(T - nT, s)))}° ${warm ? 'warmer' : 'cooler'} than usual for this date${cause ? ', as ' + cause : ''}.` });
  }
  // Humidity source
  if (RH != null) {
    if (RH < 45 && rh850 != null && rh850 < 45) lines.push({ score: 7, text: `Dry air from the ${compass8(d850)} at about ${h850} m keeps humidity low (${RH}%).` });
    else if (RH >= 80 && onshore(ctx, WD)) lines.push({ score: 7, text: `Moist sea air from the ${compass8(WD)} keeps it humid (${RH}%).` });
    else if (RH >= 85 && !day) lines.push({ score: 4, text: `Cooling night air holds less moisture, so humidity climbs to ${RH}%.` });
  }
  // Night sky / day cloud
  if (!lines.some(l => l.text.includes('cloud') || l.text.includes('sky'))) {
    if (!day && CC != null && CC < 25) lines.push({ score: 5, text: 'A clear sky lets the ground lose heat, so it keeps cooling until dawn.' });
    if (!day && CC >= 75) lines.push({ score: 5, text: 'Cloud overhead acts like a blanket, so the night stays mild.' });
    if (day && CC >= 80) lines.push({ score: 5, text: 'Thick cloud is cutting the sunshine.' });
  }
  // Inversion now
  const inv = inversionAt(ctx, i); if (inv && inv.strength >= 0.5) lines.push({ score: 6, text: `Air at about ${inv.height} m is ${round(inv.strength, 0)}° warmer than at the ground, trapping haze below it.` });
  // Breeze now
  const ws = val(ctx, 'wind_speed_10m', i);
  if (ws >= 8 && day && onshore(ctx, WD)) lines.push({ score: 6, text: `A sea breeze from the ${compass8(WD)} is cooling the afternoon.` });
  // Elevation
  if (ctx.elev != null && ctx.elev > 400) lines.push({ score: 3, text: `At ${Math.round(ctx.elev)} m above sea level, it runs about ${Math.round(tempDelta(ctx.elev * LAPSE / 1000, s))}° cooler than the plains at sea level.` });
  // Pressure
  const pt = pressureTrend(ctx, i);
  if (pt != null && pt <= -1.2) lines.push({ score: 8, text: `Pressure is falling (${pt} hPa in 3 h beyond the daily tide), so a change may be coming.` });
  if (!lines.length) lines.push({ score: 1, text: 'Conditions are close to normal for this date and time.' });
  return lines.sort((a, b) => b.score - a.score).slice(0, 3).map(l => l.text);
}

// ---------- Detailed view rows ----------
function last24(ctx, v) { const a = ctx.H[v]; if (!a) return []; return a.slice(Math.max(0, ctx.i0 - 23), ctx.i0 + 1); }
function sameHourPast(ctx, v) { const a = ctx.H[v]; if (!a) return null; const out = []; for (let d = 1; d <= 7; d++) { const j = ctx.i0 - 24 * d; if (j >= 0 && a[j] != null) out.push(a[j]); } return mean(out); }
function tagText(diff, unit, label) { if (diff == null) return null; const r = Math.round(diff); if (r === 0) return `same as ${label}`; return `${r > 0 ? '+' : ''}${r}${unit} vs ${label}`; }

export function detailRows(ctx, normals, aq, settings) {
  const s = settings, i = ctx.i0; const rows = []; const n = normalNow(ctx, normals); const hr = hourOf(ctx.H.time[i]);
  const day = val(ctx, 'is_day', i) === 1;
  const ring = v => ({ min: minOf(last24(ctx, v)), max: maxOf(last24(ctx, v)) });
  // Temperature
  {
    const T = val(ctx, 'temperature_2m', i); const p7 = sameHourPast(ctx, 'temperature_2m'); const nT = normalTempAt(n, hr);
    const anom = nT != null ? T - nT : null;
    const meaning = anom == null ? 'Temperature right now' : anom >= 2 ? 'Warmer than usual' : anom <= -2 ? 'Cooler than usual' : 'About normal for the date';
    const why = whyNow(ctx, normals, s).find(t => /warmer|cooler|sky|cloud|sea level/.test(t)) || 'Following its normal daily rise and fall.';
    const r = ring('temperature_2m');
    const ft = val(ctx, 'apparent_temperature', i); const wb = wetBulb(T, val(ctx, 'relative_humidity_2m', i));
    rows.push({
      key: 'temp', title: 'Temperature', value: fmtTemp(T, s), unit: '°', min: fmtTemp(r.min, s), max: fmtTemp(r.max, s), cur: T, rmin: r.min, rmax: r.max,
      meaning, reason: why + ` Feels like ${fmtTemp(ft, s)}°, wet-bulb ${fmtTemp(wb, s)}°.`,
      tags: [tagText(p7 != null ? tempDelta(T - p7, s) : null, '°', 'last 7 days'), tagText(anom != null ? tempDelta(anom, s) : null, '°', 'normal')].filter(Boolean),
      warn: anom != null && Math.abs(anom) >= 3.5
    });
  }
  // Humidity
  {
    const RH = val(ctx, 'relative_humidity_2m', i); const Td = val(ctx, 'dew_point_2m', i);
    const rh850 = val(ctx, 'relative_humidity_850hPa', i), d850 = val(ctx, 'wind_direction_850hPa', i), d925 = val(ctx, 'wind_direction_925hPa', i), rh925 = val(ctx, 'relative_humidity_925hPa', i);
    const meaning = RH < 35 ? 'Very dry air' : RH < 55 ? 'Dry, comfortable air' : RH < 75 ? 'Moderately humid' : RH < 90 ? 'Humid air' : 'Near saturation';
    let reason;
    if (RH < 55 && rh925 != null && rh925 < 50) reason = `Dry air from the ${compass8(d925)} at about ${aloftHeight(ctx, 925)} m is mixing down.`;
    else if (RH < 55 && rh850 != null && rh850 < 50) reason = `The air at about ${aloftHeight(ctx, 850)} m is dry (${rh850}%), coming from the ${compass8(d850)}.`;
    else if (RH >= 75 && onshore(ctx, val(ctx, 'wind_direction_10m', i))) reason = `Moist air is arriving from the sea, ${ctx.coast.km} km away.`;
    else if (RH >= 75 && !day) reason = 'Night cooling brings the air close to its dew point.';
    else reason = day ? 'Daytime heating lowers relative humidity even when moisture stays the same.' : 'Humidity follows the night cooling.';
    reason += ` Dew point ${fmtTemp(Td, s)}°.`;
    const p7 = sameHourPast(ctx, 'relative_humidity_2m'); const r = ring('relative_humidity_2m');
    rows.push({ key: 'rh', title: 'Humidity', value: Math.round(RH), unit: '%', min: Math.round(r.min), max: Math.round(r.max), cur: RH, rmin: r.min, rmax: r.max, meaning, reason,
      tags: [tagText(p7 != null ? RH - p7 : null, '%', 'last 7 days'), n?.rh != null ? tagText(RH - n.rh, '%', 'normal (daily mean)') : null].filter(Boolean),
      warn: n?.rhLo != null && (RH < n.rhLo - 10 || RH > n.rhHi + 10) });
  }
  // Wind
  {
    const WS = val(ctx, 'wind_speed_10m', i), WD = val(ctx, 'wind_direction_10m', i), G = val(ctx, 'wind_gusts_10m', i);
    const todayMax = ctx.D ? ctx.D.wind_speed_10m_max[ctx.D.time.indexOf(todayDate(ctx))] : null;
    const meaning = WS < 6 ? 'Almost calm' : WS < 15 ? `Light wind from the ${compass8(WD)}` : WS < 30 ? `Breezy, from the ${compass8(WD)}` : `Strong wind from the ${compass8(WD)}`;
    let reason;
    const d850 = val(ctx, 'wind_direction_850hPa', i);
    if (day && onshore(ctx, WD) && WS >= 6) reason = `A sea breeze: the land is warmer than the sea ${ctx.coast.km} km away.`;
    else if (!day && offshore(ctx, WD)) reason = 'A land breeze: the land cools faster than the sea at night.';
    else if (ctx.terrain && ctx.terrain.relief > 150) reason = day ? 'On sunny slopes, warmed air creeps uphill (anabatic wind).' : `Cooling air drains downslope toward the ${ctx.terrain.downhill} (katabatic wind).`;
    else if (d850 != null && angDiff(WD, d850) <= 45) reason = `It follows the larger flow from the ${compass8(d850)} higher up.`;
    else reason = 'Local heating and friction near the ground steer it away from the flow higher up.';
    reason += ` Gusts to ${fmtWind(G, s)}.`;
    const r = ring('wind_speed_10m');
    rows.push({ key: 'wind', title: 'Wind', value: fmtWind(WS, s), unit: windUnit(s), min: fmtWind(r.min, s), max: fmtWind(r.max, s), cur: WS, rmin: r.min, rmax: r.max, dir: WD, meaning, reason,
      tags: [n?.wind != null && todayMax != null ? (Math.abs(todayMax - n.wind) < 4 ? 'today\'s peak is average for the date' : tagText(todayMax - n.wind, ' ' + windUnit(s), 'normal daily peak')) : null].filter(Boolean),
      warn: n?.wind != null && todayMax != null && todayMax - n.wind > 12 });
  }
  // Wind aloft
  if (val(ctx, 'wind_speed_850hPa', i) != null) {
    const WS = val(ctx, 'wind_speed_850hPa', i), WD = val(ctx, 'wind_direction_850hPa', i), h8 = aloftHeight(ctx, 850);
    const m = Number(ctx.H.time[i].slice(5, 7)); const sw = WD >= 180 && WD <= 290, ne = WD <= 90 || WD >= 330;
    let reason = `At about ${h8 >= 1000 ? round(h8 / 1000, 1) + ' km' : h8 + ' m'} above you, this is the flow that carries weather in.`;
    if ((m >= 6 && m <= 9) && sw) reason += ' South-west winds aloft are typical of the summer monsoon.';
    else if ((m >= 10 || m <= 2) && ne) reason += ' North-east winds aloft are typical for this season in India.';
    const sfc = val(ctx, 'wind_direction_10m', i); if (sfc != null && angDiff(sfc, WD) > 60) reason += ' The surface wind differs, so it is being shaped locally.';
    const r = ring('wind_speed_850hPa');
    rows.push({ key: 'aloft', title: 'Wind aloft', value: fmtWind(WS, s), unit: windUnit(s), min: fmtWind(r.min, s), max: fmtWind(r.max, s), cur: WS, rmin: r.min, rmax: r.max, dir: WD,
      meaning: `Flow from the ${compass8(WD)} higher up`, reason, tags: [`${h8} m above ground`], warn: WS > 50 });
  }
  // Pressure
  {
    const P = val(ctx, 'pressure_msl', i); const pt = pressureTrend(ctx, i); const pa = pressureAhead(ctx, i);
    const meaning = pt == null ? 'Sea-level pressure' : pt <= -1.2 ? 'Falling beyond the daily tide' : pt >= 1.2 ? 'Rising beyond the daily tide' : 'Steady apart from the daily tide';
    const tide = ctx.tide[hr]; const tideTxt = Math.abs(tide) >= 0.5 ? ` Right now the normal daily tide is ${tide > 0 ? 'raising' : 'lowering'} it by about ${round(Math.abs(tide), 1)} hPa.` : '';
    let reason = `Tropical pressure rises and falls twice a day on its own, peaking near 10 am and 10 pm.${tideTxt}`;
    if (pt != null) reason += ` Without the tide it changed ${pt > 0 ? '+' : ''}${pt} hPa in 3 h${pa != null ? `, and the next 3 h look ${pa <= -1 ? 'lower' : pa >= 1 ? 'higher' : 'steady'}` : ''}.`;
    const r = ring('pressure_msl');
    rows.push({ key: 'p', title: 'Pressure', value: Math.round(P), unit: 'hPa', min: Math.round(r.min), max: Math.round(r.max), cur: P, rmin: r.min, rmax: r.max, meaning, reason,
      tags: [n?.p != null ? tagText(P - n.p, ' hPa', 'normal') : null, pt != null ? `${pt > 0 ? '+' : ''}${pt} hPa / 3 h` : null].filter(Boolean),
      warn: pt != null && pt <= -2 });
  }
  // Clouds
  {
    const C = val(ctx, 'cloud_cover', i), L = val(ctx, 'cloud_cover_low', i), M = val(ctx, 'cloud_cover_mid', i), Hh = val(ctx, 'cloud_cover_high', i);
    const meaning = C < 15 ? 'Clear sky' : C < 45 ? 'Some cloud' : C < 80 ? 'Mostly cloudy' : 'Overcast';
    let reason = `Low ${Math.round(L)}%, middle ${Math.round(M)}%, high ${Math.round(Hh)}%.`;
    if (Hh >= 50 && L < 30) reason += ' Mostly thin high ice cloud, which can run ahead of a change.';
    else if (L >= 50) reason += ' Low cloud forms where moist air near the ground is lifted or cooled.';
    else if (C < 15) reason += ' Sinking dry air above is keeping clouds from forming.';
    const r = ring('cloud_cover');
    rows.push({ key: 'cloud', title: 'Clouds', value: Math.round(C), unit: '%', min: Math.round(r.min), max: Math.round(r.max), cur: C, rmin: r.min, rmax: r.max, meaning, reason,
      tags: [n?.cloud != null ? tagText(C - n.cloud, '%', 'normal') : null].filter(Boolean), warn: false });
  }
  // UV
  {
    const U = val(ctx, 'uv_index', i); const dmax = ctx.D ? ctx.D.uv_index_max[ctx.D.time.indexOf(todayDate(ctx))] : null;
    const cat = u => u < 3 ? 'Low' : u < 6 ? 'Moderate' : u < 8 ? 'High' : u < 11 ? 'Very high' : 'Extreme';
    let reason = day ? `Today peaks at ${round(dmax, 0)} (${cat(dmax).toLowerCase()}).` : `No UV at night. Today peaked at ${round(dmax, 0)}.`;
    if (ctx.elev > 800) reason += ` Height adds a little: UV rises about 10% for every 1,000 m.`;
    if (day && val(ctx, 'cloud_cover', i) >= 70) reason += ' Thick cloud is cutting it down.';
    const r = ring('uv_index');
    rows.push({ key: 'uv', title: 'UV', value: round(U, 0), unit: '', min: round(r.min, 0), max: round(r.max, 0), cur: U, rmin: r.min, rmax: r.max, meaning: day ? cat(U) : 'No UV at night', reason, tags: [], warn: U >= 8 });
  }
  // Air quality
  if (aq?.current?.us_aqi != null) {
    const A = aq.current.us_aqi; const series = (aq.hourly?.us_aqi || []); const nowIdx = aq.hourly?.time?.indexOf(ctx.H.time[i]) ?? -1;
    const w = nowIdx > 0 ? series.slice(Math.max(0, nowIdx - 23), nowIdx + 1) : series.slice(0, 24);
    const cat = a => a <= 50 ? 'Good' : a <= 100 ? 'Moderate' : a <= 150 ? 'Unhealthy for sensitive people' : a <= 200 ? 'Unhealthy' : 'Very unhealthy';
    const inv = inversionAt(ctx, i); const ws = val(ctx, 'wind_speed_10m', i);
    let reason = `PM2.5 ${round(aq.current.pm2_5, 0)} µg/m³, PM10 ${round(aq.current.pm10, 0)}.`;
    if (inv && inv.strength >= 0) reason += ` A warm layer at about ${inv.height} m is trapping smoke and dust near the ground.`;
    else if (ws < 6) reason += ' Light wind lets pollution build up.';
    else if (ws >= 15) reason += ' A steady wind is spreading pollution out.';
    if (aq.current.dust >= 50) reason += ' Dust in the air adds to it.';
    rows.push({ key: 'aq', title: 'Air quality', value: A, unit: 'AQI', min: minOf(w), max: maxOf(w), cur: A, rmin: minOf(w), rmax: maxOf(w), meaning: cat(A), reason, tags: ['US AQI scale (model estimate)'], warn: A > 150 });
  }
  return rows;
}

// ---------- Garden ----------
const SIDE_DEG = { N: 0, E: 90, S: 180, W: 270 };
function fromOpenSide(zone, dir) { if (dir == null) return null; return Object.entries(zone.open).filter(([, o]) => o).map(([k]) => k).find(k => angDiff(dir, SIDE_DEG[k]) <= 55) || null; }

export function gardenPlan(ctx, date, zoneKey, settings) {
  const zone = settings.zones[zoneKey]; const idx = dayIndices(ctx, date); const s = settings;
  if (!idx.length) return null;
  const g = v => idx.map(i => val(ctx, v, i));
  const hrs = idx.map(i => hourOf(ctx.H.time[i]));
  const et = g('et0_fao_evapotranspiration'), rh = g('relative_humidity_2m'), uv = g('uv_index'), pp = g('precipitation_probability'), pr = g('precipitation'),
    ws = g('wind_speed_10m'), wd = g('wind_direction_10m'), T = g('temperature_2m'), gu = g('wind_gusts_10m'), lo = g('cloud_cover_low');
  // Drying (mm of water lost by the soil/pot)
  let dry = 0;
  idx.forEach((_, k) => {
    let f = 1;
    if (zone.covered) { f = 0.7 * 1.3; if (fromOpenSide(zone, wd[k]) && ws[k] > 10) f *= 1.1; } // roof cuts sun, grow bags dry faster
    else if (!(hrs[k] >= zone.sunFrom && hrs[k] < zone.sunTo)) f = 0.5; // shaded hours
    dry += (et[k] || 0) * f;
  });
  dry = round(dry, 1);
  const rainEff = zone.covered ? 0 : round(sum(pr.map((p, k) => p * Math.min(1, (pp[k] ?? 50) / 100) * 0.8)), 1);
  const need = Math.max(0, dry - rainEff);
  const rhMean = mean(rh), rhMin = minOf(rh), uvMax = maxOf(uv), rainMax = maxOf(pp), tMax = maxOf(T);
  let step = need < 1.2 ? 0 : need < 3.2 ? 1 : 2;
  if (rhMean > 80 && step > 0) step--; if (rhMin < 35 && need >= 2.6) step = 2;
  const advice = step === 0 ? (rainEff >= dry && rainEff > 0.5 ? 'Skip watering' : 'Water lightly') : step === 1 ? 'Water once' : 'Water twice';
  let why;
  if (step === 0 && rainEff > 0.5) why = `About ${rainEff} mm of rain should cover today's ${dry} mm of drying.`;
  else if (rhMean > 80) why = `Humid air (${Math.round(rhMean)}%) slows drying to about ${dry} mm, so water less.`;
  else why = `${rhMin < 45 ? `Dry air (down to ${rhMin}%)` : `Humidity around ${Math.round(rhMean)}%`}${uvMax >= 6 ? ` and strong sun (UV ${round(uvMax, 0)})` : ''} will dry ${zone.covered ? 'the grow bags' : 'the bed'} by about ${dry} mm.`;
  if (zone.covered && rainMax >= 40) why += ' The roof keeps rain off, so it does not count as watering here.';
  // Timeline
  const tl = [];
  const at = h => `${date}T${String(h).padStart(2, '0')}:00`;
  if (step >= 1) tl.push({ time: at(7), title: step === 2 ? 'first watering, soak the grow bags well' : 'water once, in the cool of the morning', why: 'Morning watering loses less to evaporation and lets leaves dry before night.' });
  // Shade
  if (zone.covered) {
    const morn = idx.map((i, k) => k).filter(k => hrs[k] >= 7 && hrs[k] <= 10);
    const uvM = maxOf(morn.map(k => uv[k])), loM = mean(morn.map(k => lo[k]));
    if (zone.open.E && uvM >= 4 && loM < 50) tl.push({ time: at(7), endTime: at(10), title: 'low morning sun reaches the east edge, shade seedlings there', why: `The east side is open, so slanting sun gets under the roof (UV up to ${round(uvM, 0)}).` });
  } else {
    const strong = idx.map((i, k) => k).filter(k => hrs[k] >= zone.sunFrom && hrs[k] < zone.sunTo && uv[k] >= 8);
    if (strong.length) tl.push({ time: at(hrs[strong[0]]), endTime: at(hrs[strong[strong.length - 1]] + 1), title: `strong sun on the bed, shade seedlings`, why: `UV reaches ${round(maxOf(strong.map(k => uv[k])), 0)} during your ${zone.sunFrom}–${zone.sunTo} sun window.` });
  }
  // Rain
  const rk = pp.findIndex(p => p >= 40);
  if (rk >= 0) {
    if (zone.covered) {
      const side = fromOpenSide(zone, wd[rk]);
      if (side && ws[rk] >= 10) tl.push({ time: ctx.H.time[idx[rk]], title: `rain may blow in on the ${side === 'N' ? 'north' : side === 'E' ? 'east' : side === 'S' ? 'south' : 'west'} edge, move seedlings inward`, why: `Wind from the ${compass8(wd[rk])} at ${fmtWind(ws[rk], s)} ${windUnit(s)} can push rain under the roof on that open side.`, warn: true });
      else tl.push({ time: ctx.H.time[idx[rk]], title: 'rain nearby, but the wind keeps it off the terrace', why: `Wind from the ${compass8(wd[rk])} hits the closed sides. Water as planned.` });
    } else tl.push({ time: ctx.H.time[idx[rk]], title: `rain likely (${pp[rk]}%), cover seedlings`, why: 'Heavy drops can flatten young seedlings and wash out seeds.', warn: true });
  }
  if (tMax >= 35) tl.push({ time: at(15), title: 'afternoon heat, check pots for wilting', why: `It reaches about ${fmtTemp(tMax, s)}°.`, warn: true });
  const gk = gu.findIndex(x => x >= 35);
  if (gk >= 0 && (!zone.covered || fromOpenSide(zone, wd[gk]))) tl.push({ time: ctx.H.time[idx[gk]], title: `gusts to ${fmtWind(gu[gk], s)}, stake tall plants`, why: 'Tomatoes and tall flowers can snap in gusts.', warn: true });
  const damp = rh.filter(x => x >= 90).length;
  if (damp >= 8) tl.push({ time: at(20), title: 'long damp spell tonight, water at the base only', why: `About ${damp} hours above 90% humidity favour fungus on wet leaves.` });
  if (step === 2) tl.push({ time: at(17) + '', title: 'second watering', why: 'Grow bags lose water fast on dry, sunny days.' });
  tl.sort((a, b) => a.time.localeCompare(b.time));
  return {
    advice, why, dry, rainEff, step,
    rings: { dry: { cur: dry, min: 0, max: 8 }, rh: { cur: round(rhMean, 0), min: rhMin, max: maxOf(rh) }, uv: { cur: round(uvMax, 0), min: 0, max: 12 }, rain: { cur: rainMax ?? 0, min: 0, max: 100 } },
    timeline: tl
  };
}

// ---------- Explore: typical day ----------
export function typicalFor(normals, isoDate) { if (!normals) return null; return normals[isoDate.slice(5, 10)] || null; }

export function placeAbout(place) { // place: {elev, coast, terrain, lat}
  const out = [];
  if (place.elev != null) out.push(`About ${Math.round(place.elev)} m above sea level${place.elev > 300 ? `, so roughly ${round(place.elev * LAPSE / 1000, 0)}° cooler than it would be at the coast` : ''}.`);
  if (place.coast) {
    const km = place.coast.km;
    if (km <= 15) out.push(`Right by the sea (${km} km to the ${compass8(place.coast.dirToSea)} coast). The sea keeps days and nights close in temperature and brings afternoon sea breezes.`);
    else if (km <= 80) out.push(`${km} km from the sea to the ${compass8(place.coast.dirToSea)}. Sea breezes can reach here in the afternoon.`);
    else out.push(`${km} km from the sea, so days heat up and nights cool down more than on the coast.`);
  }
  if (place.terrain) {
    const t = place.terrain;
    const txt = { 'hilltop or ridge': 'Sits on a hilltop or ridge. Cold air drains away at night, so nights are milder than in nearby valleys, and winds are stronger.',
      'valley or basin': 'Sits in a valley or basin. Cold air pools here on calm, clear nights, which can bring fog and colder mornings.',
      'hillside': `On a hillside sloping down to the ${t.downhill}. Expect upslope winds on sunny days and cool downslope air at night.`,
      'gently rolling ground': 'On gently rolling ground. The land shape has only a small effect on its weather.',
      'flat ground': 'On flat ground, so large-scale weather and the sea or land around it matter most.' }[t.kind];
    out.push(txt + (t.relief > 40 ? ` The land within 10 km varies by about ${t.relief} m.` : ''));
  }
  if (place.lat != null && Math.abs(place.lat) < 23.5) out.push('Inside the tropics, so the daily rhythm of sun and the monsoon season shape the weather more than passing fronts.');
  return out;
}
