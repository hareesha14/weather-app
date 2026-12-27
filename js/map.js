// Map layers: near-live geostationary satellite (NASA GIBS, Himawari every 10 min),
// daily true-colour satellite (NASA GIBS, VIIRS), RainViewer radar and OpenStreetMap.
/* global L */

const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const gibsCredit = 'Imagery: <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noopener">NASA GIBS</a>';
const osmCredit = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

function satDate() { // daily true-colour image; tiles are complete several hours after the last pass
  return new Date(Date.now() - 20 * 3600e3).toISOString().slice(0, 10);
}
function geoTime() { // geostationary frames every 10 min, about 40–50 min behind real time
  const d = new Date(Date.now() - 50 * 60e3); d.setUTCMinutes(Math.floor(d.getUTCMinutes() / 10) * 10, 0, 0);
  return d.toISOString().slice(0, 19) + 'Z';
}
function sunUp(lon) { const solar = (new Date().getUTCHours() + new Date().getUTCMinutes() / 60 + lon / 15 + 24) % 24; return solar >= 7.3 && solar <= 16.7; }
function liveLabel(lon) { const t = geoTime(); const local = new Date(new Date(t).getTime() + 5.5 * 3600e3).toISOString().slice(11, 16); return `${sunUp(lon) ? 'visible' : 'infrared'}, ${local} IST`; }

let rvCache = null;
async function radarTemplate() {
  if (rvCache && Date.now() - rvCache.t < 5 * 60e3) return rvCache.url;
  const r = await fetch('https://api.rainviewer.com/public/weather-maps.json');
  const j = await r.json(); const frames = j.radar?.past || [];
  if (!frames.length) return null;
  const url = `${j.host}${frames[frames.length - 1].path}/256/{z}/{x}/{y}/2/1_1.png`;
  rvCache = { t: Date.now(), url }; return url;
}

export function makeMap(el, { lat, lon, zoom = 8, layer = 'live', interactive = true, maxZoom = 12 } = {}) {
  const map = L.map(el, { zoomControl: false, attributionControl: true, dragging: interactive, scrollWheelZoom: interactive, tap: interactive, minZoom: 4, maxZoom, worldCopyJump: true }).setView([lat, lon], zoom);
  map.attributionControl.setPrefix(false);
  map.attributionControl.setPosition('topright');
  const mk = {
    live: () => sunUp(lon)
      ? L.tileLayer(`${GIBS}/Himawari_AHI_Band3_Red_Visible_1km/default/${geoTime()}/GoogleMapsCompatible_Level7/{z}/{y}/{x}.jpg`, { maxNativeZoom: 7, maxZoom: 12, className: 'vis', attribution: `${gibsCredit} (Himawari ${liveLabel(lon)})` })
      : L.tileLayer(`${GIBS}/Himawari_AHI_Band13_Clean_Infrared/default/${geoTime()}/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png`, { maxNativeZoom: 6, maxZoom: 12, attribution: `${gibsCredit} (Himawari ${liveLabel(lon)})` }),
    colour: () => L.tileLayer(`${GIBS}/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/${satDate()}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`, { maxNativeZoom: 9, maxZoom: 12, attribution: `${gibsCredit} (VIIRS true colour, ${satDate()})` }),
    map: () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: osmCredit }),
  };
  const labels = L.tileLayer(`${GIBS}/Reference_Labels_15m/default/GoogleMapsCompatible_Level13/{z}/{y}/{x}.png`, { maxNativeZoom: 13, maxZoom: 13, pane: 'overlayPane' });
  const borders = L.tileLayer(`${GIBS}/Coastlines_15m/default/GoogleMapsCompatible_Level13/{z}/{y}/{x}.png`, { maxNativeZoom: 13, maxZoom: 13, pane: 'overlayPane', opacity: 0.7 });
  let base = null, baseName = null, radar = null, radarOn = false;
  const show = async (name) => {
    if (name === 'radar') {
      radarOn = !radarOn;
      if (radarOn) {
        try {
          const tpl = await radarTemplate(); if (!tpl) throw new Error('no radar');
          radar = L.tileLayer(tpl, { maxNativeZoom: 7, maxZoom: 12, opacity: 0.75, attribution: 'Radar: <a href="https://www.rainviewer.com" target="_blank" rel="noopener">RainViewer</a>' }).addTo(map);
        } catch { radarOn = false; return false; }
      } else if (radar) map.removeLayer(radar);
      return radarOn;
    }
    if (base) map.removeLayer(base);
    base = mk[name](); base.addTo(map); base.bringToBack(); baseName = name;
    const sat = name !== 'map';
    [borders, labels].forEach(l => { if (sat && !map.hasLayer(l)) l.addTo(map); if (!sat && map.hasLayer(l)) map.removeLayer(l); });
    if (radar && radarOn) radar.bringToFront();
    return true;
  };
  show(layer);
  // Refresh the near-live layer every 10 minutes while it is shown
  setInterval(() => { if (baseName === 'live' && document.visibilityState === 'visible') show('live'); }, 10 * 60e3);
  const dot = L.circleMarker([lat, lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#2f9c9f', fillOpacity: 1 }).addTo(map);
  let center = [lat, lon], centerZoom = zoom, offsetY = 0;
  const ctl = {
    map, show, dot,
    setView(a, b, z) { center = [a, b]; if (z != null) centerZoom = z; dot.setLatLng(center); ctl.recentre(); },
    setOffset(px) { offsetY = px; },
    recentre() {
      map.invalidateSize();
      map.setView(center, centerZoom, { animate: false });
      if (offsetY) map.panBy([0, offsetY], { animate: false });
    }
  };
  // Recentre button
  const btn = document.createElement('button');
  btn.className = 'recentre'; btn.setAttribute('aria-label', 'Back to my location');
  btn.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';
  btn.onclick = e => { e.stopPropagation(); ctl.recentre(); };
  el.parentNode.append(btn);
  ctl.button = btn;
  return ctl;
}

export function layerButtons(ctl, root, initial = 'live') {
  const btns = [['live', 'Clouds now'], ['colour', 'Colour'], ['radar', 'Radar'], ['map', 'Map']];
  root.innerHTML = btns.map(([k, t]) => `<button data-k="${k}" class="${k === initial ? 'on' : ''}">${t}</button>`).join('');
  root.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; e.stopPropagation();
    const k = b.dataset.k; const ok = await ctl.show(k);
    if (k === 'radar') { b.classList.toggle('on', !!ok); if (!ok) { b.textContent = 'Radar n/a'; setTimeout(() => b.textContent = 'Radar', 2500); } return; }
    root.querySelectorAll('button').forEach(x => { if (x.dataset.k !== 'radar') x.classList.toggle('on', x === b); });
  });
}
