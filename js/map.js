// Maps: the street map (OpenStreetMap) is always underneath. Weather goes on top as light overlays:
// - Satellite: near-live Himawari clouds (NASA GIBS, every 10 min), turned into soft see-through cloud,
// - Model: forecast cloud by height (low / middle / high) from Open-Meteo, for the next 24 hours,
// - Radar: RainViewer, past 2 hours,
// - Photo: daily true-colour satellite photo (NASA GIBS, VIIRS) instead of the street map.
/* global L */
import * as api from './api.js';
import { fmtTime, toast } from './util.js';
import { NATIVE, Plugins } from './native.js';

const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const gibsCredit = 'Imagery: <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noopener">NASA GIBS</a>';
const osmCredit = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
const REGION_ZOOM = 9; // satellite clouds are about 1–2 km per pixel: make sense up to about this zoom

function satDate() { return new Date(Date.now() - 20 * 3600e3).toISOString().slice(0, 10); }
function geoTime() { const d = new Date(Date.now() - 50 * 60e3); d.setUTCMinutes(Math.floor(d.getUTCMinutes() / 10) * 10, 0, 0); return d.toISOString().slice(0, 19) + 'Z'; }
function sunUp(lon) { const solar = (new Date().getUTCHours() + new Date().getUTCMinutes() / 60 + lon / 15 + 24) % 24; return solar >= 7.3 && solar <= 16.7; }
function istLabel(t) { return new Date(new Date(t).getTime() + 5.5 * 3600e3).toISOString().slice(11, 16); }

let rvCache = null;
async function radarFrame() {
  if (rvCache && Date.now() - rvCache.at < 5 * 60e3) return rvCache;
  const j = await api.getJSON('https://api.rainviewer.com/public/weather-maps.json', 15000);
  const frames = j.radar?.past || []; if (!frames.length) return null;
  const f = frames[frames.length - 1];
  rvCache = { at: Date.now(), host: j.host, path: f.path, time: f.time * 1000, url: `${j.host}${f.path}/256/{z}/{x}/{y}/2/1_1.png` };
  return rvCache;
}

// Loads a tile so its pixels can be read (in the Android app through the phone's own network stack).
async function readableImage(url) {
  let src = url;
  if (NATIVE && Plugins.CapacitorHttp) {
    const r = await Plugins.CapacitorHttp.get({ url, responseType: 'blob' });
    if (r.status !== 200 || typeof r.data !== 'string') throw new Error('tile ' + r.status);
    src = 'data:image/png;base64,' + r.data;
  }
  return await new Promise((res, rej) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => res(im); im.onerror = rej; im.src = src; });
}
function pixels(im) { const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d'); x.drawImage(im, 0, 0, 256, 256); return x.getImageData(0, 0, 256, 256).data; }

// Is this place inside radar range, and is any rain showing within about 150 km?
async function radarCheck(frame, lat, lon) {
  const z = 6, n = 2 ** z;
  const fx = (lon + 180) / 360 * n; const r = lat * Math.PI / 180;
  const fy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
  const tx = Math.floor(fx), ty = Math.floor(fy), px = Math.floor((fx - tx) * 256), py = Math.floor((fy - ty) * 256);
  const [cov, rad] = await Promise.all([
    readableImage(`${frame.host}/v2/coverage/0/256/${z}/${tx}/${ty}/0/0_0.png`).then(pixels),
    readableImage(`${frame.host}${frame.path}/256/${z}/${tx}/${ty}/2/1_1.png`).then(pixels)
  ]);
  const covered = cov[(py * 256 + px) * 4 + 3] < 60; // the coverage map is dark outside radar range
  const R = Math.round(150 / (40075 * Math.cos(r) / n / 256)); // 150 km in pixels
  let rain = false;
  for (let y = Math.max(0, py - R); y < Math.min(256, py + R) && !rain; y++)
    for (let x = Math.max(0, px - R); x < Math.min(256, px + R); x++)
      if ((x - px) ** 2 + (y - py) ** 2 <= R * R && rad[(y * 256 + x) * 4 + 3] > 40) { rain = true; break; }
  return { covered, rain };
}
const hhmm = t => new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
// Rain on the radar near a place (for City mode in Analyse): nearest echo within `km`, its direction and how
// much of the circle has rain. Uses the newest radar scan. Returns { covered, near: null | { km, dir, share }, time }.
export async function radarNear(lat, lon, km = 8) {
  const frame = await radarFrame(); if (!frame) throw new Error('no radar');
  const z = 7, n = 2 ** z, r = lat * Math.PI / 180;
  const fx = (lon + 180) / 360 * n, fy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
  const kmPx = 40075 * Math.cos(r) / n / 256; const R = Math.ceil(km / kmPx);
  const gx = Math.floor(fx * 256), gy = Math.floor(fy * 256); // pixel in the whole-world grid at this zoom
  const tiles = new Map();
  for (const tx of new Set([Math.floor((gx - R) / 256), Math.floor((gx + R) / 256)]))
    for (const ty of new Set([Math.floor((gy - R) / 256), Math.floor((gy + R) / 256)])) tiles.set(`${tx},${ty}`, null);
  await Promise.all([...tiles.keys()].map(async key => {
    const [tx, ty] = key.split(',').map(Number);
    try { tiles.set(key, pixels(await readableImage(`${frame.host}${frame.path}/256/${z}/${tx}/${ty}/2/1_1.png`))); } catch { tiles.set(key, undefined); }
  }));
  if ([...tiles.values()].every(v => v === undefined)) throw new Error('radar tiles unreadable');
  let cov = null;
  try { cov = pixels(await readableImage(`${frame.host}/v2/coverage/0/256/${z}/${Math.floor(gx / 256)}/${Math.floor(gy / 256)}/0/0_0.png`)); } catch {}
  const covered = cov ? cov[((gy % 256) * 256 + (gx % 256)) * 4 + 3] < 60 : true;
  let best = null, wet = 0, all = 0;
  for (let y = gy - R; y <= gy + R; y++) for (let x = gx - R; x <= gx + R; x++) {
    const d2 = (x - gx) ** 2 + (y - gy) ** 2; if (d2 > R * R) continue;
    const t = tiles.get(`${Math.floor(x / 256)},${Math.floor(y / 256)}`); if (!t) continue;
    all++;
    if (t[(((y % 256) + 256) % 256 * 256 + ((x % 256) + 256) % 256) * 4 + 3] > 40) { wet++; if (!best || d2 < best.d2) best = { d2, dx: x - gx, dy: y - gy }; }
  }
  const near = best ? { km: Math.round(Math.sqrt(best.d2) * kmPx * 10) / 10, dir: (Math.atan2(best.dx, -best.dy) * 180 / Math.PI + 360) % 360, share: all ? wet / all : 0 } : null;
  return { covered, near, time: frame.time };
}


// Satellite tiles redrawn as soft white cloud with see-through clear sky.
// Tiles are always read at the satellite's own resolution and enlarged smoothly, so no hard pixel squares.
const CloudLayer = L.GridLayer.extend({
  initialize(opts) { L.setOptions(this, opts); this._cache = new Map(); this._soft = new Map(); },
  _img(z, x, y) {
    const k = `${z}/${x}/${y}`; if (this._cache.has(k)) return this._cache.get(k);
    const p = new Promise(res => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => res(im); im.onerror = () => res(null); im.src = this.options.url(z, x, y); });
    this._cache.set(k, p); if (this._cache.size > 120) this._cache.delete(this._cache.keys().next().value);
    return p;
  },
  // A native tile blurred together with its 8 neighbours, so the blur has no seams at tile edges.
  _softTile(z, x, y) {
    const k = `${z}/${x}/${y}`; if (this._soft.has(k)) return this._soft.get(k);
    const p = (async () => {
      const N = 2 ** z; const big = document.createElement('canvas'); big.width = big.height = 768; const b = big.getContext('2d');
      const ims = await Promise.all([-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => (y + dy < 0 || y + dy >= N) ? null : this._img(z, (x + dx + N) % N, y + dy))));
      if (!ims[4]) return null;
      ims.forEach((im, i) => { if (im) b.drawImage(im, (i % 3) * 256, Math.floor(i / 3) * 256); });
      const out = document.createElement('canvas'); out.width = out.height = 256; const o = out.getContext('2d');
      o.filter = `blur(${this.options.blur}px)`; o.drawImage(big, -256, -256); o.filter = 'none';
      return out;
    })();
    this._soft.set(k, p); if (this._soft.size > 40) this._soft.delete(this._soft.keys().next().value);
    return p;
  },
  createTile(c, done) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 256;
    const n = this.options.native; const dz = Math.max(0, c.z - n); const s = 2 ** dz; const pz = c.z - dz;
    const px = Math.floor(c.x / s), py = Math.floor(c.y / s); const sub = 256 / s;
    const sx = (c.x - px * s) * sub, sy = (c.y - py * s) * sub;
    this._softTile(pz, px, py).then(im => {
      if (!im) { done(null, cv); return; }
      const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(im, sx, sy, sub, sub, 0, 0, 256, 256);
      try {
        const d = ctx.getImageData(0, 0, 256, 256); const a = d.data; const { lo, hi, maxA } = this.options;
        for (let i = 0; i < a.length; i += 4) {
          const r = a[i], g = a[i + 1], b = a[i + 2]; const v = 0.3 * r + 0.59 * g + 0.11 * b; const sat = Math.max(r, g, b) - Math.min(r, g, b);
          let t = sat > 60 ? 1 : Math.max(0, Math.min(1, (v - lo) / (hi - lo))); t = t * t * (3 - 2 * t);
          if (sat > 60) { a[i] = 160; a[i + 1] = 225; a[i + 2] = 255; } else { a[i] = a[i + 1] = a[i + 2] = 255; } // very cold storm tops: light blue
          a[i + 3] = Math.round(t * maxA * 255);
        }
        ctx.putImageData(d, 0, 0);
      } catch { if (!this._plain) { this._plain = true; this.setOpacity(0.55); } } // image not readable: show it lightly as is
      done(null, cv);
    }).catch(() => done(null, cv));
    return cv;
  }
});

// Model clouds: forecast low / middle / high cloud on a grid, drawn smoothly over the map.
const LAYERS = { low: { rgb: [255, 255, 255], maxA: 0.85, name: 'Low' }, mid: { rgb: [178, 222, 255], maxA: 0.7, name: 'Middle' }, high: { rgb: [226, 210, 255], maxA: 0.55, name: 'High' } };
function drawModel(g, hour, show) {
  const W = 180, cv = document.createElement('canvas'); cv.width = cv.height = W; const ctx = cv.getContext('2d');
  const img = ctx.createImageData(W, W); const a = img.data; const n = g.n;
  const val = (arr, i, j) => (arr[i * n + j]?.[hour] ?? 0) / 100;
  for (let py = 0; py < W; py++) for (let px = 0; px < W; px++) {
    const fi = (1 - py / (W - 1)) * (n - 1), fj = px / (W - 1) * (n - 1); // row 0 = south
    const i0 = Math.min(n - 2, Math.floor(fi)), j0 = Math.min(n - 2, Math.floor(fj)); const ti = fi - i0, tj = fj - j0;
    let R = 0, G = 0, B = 0, A = 0;
    for (const k of ['high', 'mid', 'low']) {
      if (!show[k]) continue; const arr = g[k];
      const v = (val(arr, i0, j0) * (1 - tj) + val(arr, i0, j0 + 1) * tj) * (1 - ti) + (val(arr, i0 + 1, j0) * (1 - tj) + val(arr, i0 + 1, j0 + 1) * tj) * ti;
      const al = Math.max(0, Math.min(1, (v - 0.1) / 0.8)) * LAYERS[k].maxA; const [r, gg, b] = LAYERS[k].rgb;
      R = r * al + R * (1 - al); G = gg * al + G * (1 - al); B = b * al + B * (1 - al); A = al + A * (1 - al);
    }
    const edge = Math.min(px, py, W - 1 - px, W - 1 - py) / (W * 0.08); const fade = Math.min(1, edge);
    const o = (py * W + px) * 4; a[o] = R / (A || 1); a[o + 1] = G / (A || 1); a[o + 2] = B / (A || 1); a[o + 3] = A * fade * 255;
  }
  ctx.putImageData(img, 0, 0);
  return cv.toDataURL();
}

export function makeMap(el, { lat, lon, zoom = 8, overlay = 'sat', interactive = true, maxZoom = 13 } = {}) {
  const map = L.map(el, { zoomControl: false, dragging: interactive, scrollWheelZoom: interactive, tap: interactive, minZoom: 4, maxZoom, worldCopyJump: true }).setView([lat, lon], zoom);
  map.attributionControl.setPrefix(false); map.attributionControl.setPosition('topright');
  const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: osmCredit, className: 'osm' }).addTo(map);
  const photo = () => L.tileLayer(`${GIBS}/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/${satDate()}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`, { maxNativeZoom: 9, maxZoom: 13, attribution: `${gibsCredit} (VIIRS photo, ${satDate()})` });
  const sat = () => {
    const t = geoTime(), day = sunUp(lon);
    return new CloudLayer({
      url: day ? (z, x, y) => `${GIBS}/Himawari_AHI_Band3_Red_Visible_1km/default/${t}/GoogleMapsCompatible_Level7/${z}/${y}/${x}.jpg`
        : (z, x, y) => `${GIBS}/Himawari_AHI_Band13_Clean_Infrared/default/${t}/GoogleMapsCompatible_Level6/${z}/${y}/${x}.png`,
      native: day ? 7 : 6, blur: day ? 1.6 : 4, lo: day ? 55 : 115, hi: day ? 165 : 215, maxA: 0.88, maxZoom: 13, className: 'cloudsat', zIndex: 5,
      attribution: `${gibsCredit} (Himawari ${day ? 'visible' : 'infrared'}, ${istLabel(t)} IST)`
    });
  };
  const st = { sat: null, model: null, radar: null, photo: null, modelOn: false, modelHour: 0, modelShow: { low: true, mid: true, high: true }, grid: null };
  // Model cloud controls
  const bar = document.createElement('div'); bar.className = 'modelbar hidden';
  bar.innerHTML = `<div class="mrow">${Object.entries(LAYERS).map(([k, v]) => `<button data-m="${k}" class="on"><i style="background:rgb(${v.rgb})"></i>${v.name}</button>`).join('')}</div>
    <div class="mrow"><input type="range" min="0" max="24" step="1" value="0" aria-label="Hours ahead"><span class="mt">Now</span></div>`;
  el.parentNode.append(bar);
  const dim = () => el.classList.toggle('dim', !!(st.sat || st.modelOn || st.radar) && !st.photo);
  async function renderModel() {
    if (!st.modelOn) return;
    try { st.grid = await api.cloudGrid(lat, lon); } catch { st.grid = null; }
    if (!st.grid || !st.modelOn) { bar.querySelector('.mt').textContent = 'Model clouds unavailable'; return; }
    const g = st.grid; const url = drawModel(g, st.modelHour, st.modelShow);
    const b = [[g.lat0, g.lon0], [g.lat0 + g.step * (g.n - 1), g.lon0 + g.step * (g.n - 1)]];
    if (st.model) st.model.setUrl(url); else st.model = L.imageOverlay(url, b, { opacity: 1, className: 'cloudmodel', attribution: 'Model clouds: Open-Meteo' }).addTo(map);
    bar.querySelector('.mt').textContent = st.modelHour === 0 ? 'Now' : `${fmtTime(g.times[st.modelHour])} (+${st.modelHour} h)`;
  }
  bar.querySelector('input').oninput = e => { st.modelHour = +e.target.value; renderModel(); };
  bar.querySelectorAll('[data-m]').forEach(b => b.onclick = e => { e.stopPropagation(); const k = b.dataset.m; st.modelShow[k] = !st.modelShow[k]; b.classList.toggle('on', st.modelShow[k]); renderModel(); });
  const regional = () => { if (map.getZoom() > REGION_ZOOM) map.setZoom(REGION_ZOOM - 1); };

  const toggle = async (name, force) => {
    const on = force ?? !(name === 'model' ? st.modelOn : st[name]);
    if (name === 'sat') {
      if (st.sat) { map.removeLayer(st.sat); st.sat = null; }
      if (on) { if (st.modelOn) await toggle('model', false); st.sat = sat().addTo(map); regional(); }
    } else if (name === 'model') {
      st.modelOn = on; bar.classList.toggle('hidden', !on);
      if (!on && st.model) { map.removeLayer(st.model); st.model = null; }
      if (on) { if (st.sat) await toggle('sat', false); regional(); await renderModel(); }
    } else if (name === 'radar') {
      if (st.radar) { map.removeLayer(st.radar); st.radar = null; }
      if (on) {
        let frame;
        try { frame = await radarFrame(); if (!frame) throw 0; st.radar = L.tileLayer(frame.url, { maxNativeZoom: 7, maxZoom: 13, opacity: 0.8, zIndex: 8, attribution: `Radar: <a href="https://www.rainviewer.com" target="_blank" rel="noopener">RainViewer</a> (${hhmm(frame.time)})` }).addTo(map); }
        catch { dim(); toast('The rain radar could not be loaded just now. Try again in a few minutes.'); return false; }
        if (map.getZoom() > 8) map.setView(map.getCenter(), 8, { animate: false });
        const c = map.getCenter();
        radarCheck(frame, c.lat, c.lng).then(({ covered, rain }) => {
          if (!st.radar) return;
          if (!covered) toast('Rain radar does not reach this area. Satellite and Cloud layers still show the clouds.', 6000);
          else if (!rain) toast(`No rain on the radar within about 150 km (scan at ${hhmm(frame.time)}). Rain shows here in blue when it comes.`, 6000);
        }).catch(() => { if (st.radar) toast('Rain shows in blue on the radar. If nothing appears, there is no rain near you right now.', 5000); });
      }
    } else if (name === 'photo') {
      if (st.photo) { map.removeLayer(st.photo); st.photo = null; }
      if (on) { st.photo = photo().addTo(map); st.photo.setZIndex(1); }
    }
    dim();
    return name === 'model' ? st.modelOn : !!st[name];
  };
  if (overlay) toggle(overlay, true);
  // Keep the satellite layer near-live
  setInterval(() => { if (st.sat && document.visibilityState === 'visible') toggle('sat', true); }, 10 * 60e3);

  const dot = L.circleMarker([lat, lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#2f9c9f', fillOpacity: 1 }).addTo(map);
  let center = [lat, lon], centerZoom = zoom, offsetY = 0;
  const ctl = {
    map, toggle, dot, state: st,
    setView(a, b, z) { center = [a, b]; lat = a; lon = b; if (z != null) centerZoom = z; dot.setLatLng(center); ctl.recentre(); if (st.modelOn) renderModel(); },
    setOffset(px) { offsetY = px; },
    recentre() { map.invalidateSize(); map.setView(center, (st.sat || st.modelOn) ? Math.min(centerZoom, REGION_ZOOM) : centerZoom, { animate: false }); if (offsetY) map.panBy([0, offsetY], { animate: false }); }
  };
  const btn = document.createElement('button');
  btn.className = 'recentre'; btn.setAttribute('aria-label', 'Back to my location');
  btn.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';
  btn.onclick = e => { e.stopPropagation(); ctl.recentre(); };
  el.parentNode.append(btn);
  return ctl;
}

export function layerButtons(ctl, root) {
  const btns = [['sat', 'Satellite'], ['model', 'Cloud layers'], ['radar', 'Radar'], ['photo', 'Photo']];
  const sync = () => root.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.k === 'model' ? ctl.state.modelOn : !!ctl.state[b.dataset.k]));
  root.innerHTML = btns.map(([k, t]) => `<button data-k="${k}">${t}</button>`).join('');
  sync();
  root.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; e.stopPropagation();
    const ok = await ctl.toggle(b.dataset.k);
    if (b.dataset.k === 'radar' && ok === false && !ctl.state.radar) { b.textContent = 'Radar n/a'; setTimeout(() => b.textContent = 'Radar', 2500); }
    sync();
  });
}
