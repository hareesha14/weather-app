// Map layers: NASA GIBS satellite (clouds), RainViewer radar, OpenStreetMap.
/* global L */

const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const gibsCredit = 'Imagery: <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noopener">NASA GIBS</a>';
const osmCredit = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

function satDate() { // daily true-colour image
  // Tiles for the whole day are only complete several hours after the last pass, so lag by about 20 h.
  return new Date(Date.now() - 20 * 3600e3).toISOString().slice(0, 10);
}
function irTime() { // geostationary infrared every 10 min, about 40 min behind
  const d = new Date(Date.now() - 50 * 60e3); d.setUTCMinutes(Math.floor(d.getUTCMinutes() / 10) * 10, 0, 0);
  return d.toISOString().slice(0, 19) + 'Z';
}

let rvCache = null;
async function radarTemplate() {
  if (rvCache && Date.now() - rvCache.t < 5 * 60e3) return rvCache.url;
  const r = await fetch('https://api.rainviewer.com/public/weather-maps.json');
  const j = await r.json(); const frames = j.radar?.past || [];
  if (!frames.length) return null;
  const url = `${j.host}${frames[frames.length - 1].path}/256/{z}/{x}/{y}/2/1_1.png`;
  rvCache = { t: Date.now(), url }; return url;
}

export function makeMap(el, { lat, lon, zoom = 8, layer = 'clouds', interactive = true } = {}) {
  const map = L.map(el, { zoomControl: false, attributionControl: true, dragging: interactive, scrollWheelZoom: interactive, tap: interactive, minZoom: 3, maxZoom: 13 }).setView([lat, lon], zoom);
  map.attributionControl.setPrefix(false);
  map.attributionControl.setPosition('topright');
  const layers = {
    clouds: L.tileLayer(`${GIBS}/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/${satDate()}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`, { maxNativeZoom: 9, maxZoom: 13, attribution: gibsCredit + ' (VIIRS, ' + satDate() + ')' }),
    ir: L.tileLayer(`${GIBS}/Himawari_AHI_Band13_Clean_Infrared/default/${irTime()}/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png`, { maxNativeZoom: 6, maxZoom: 13, opacity: 0.85, attribution: gibsCredit + ' (Himawari infrared)' }),
    labels: L.tileLayer(`${GIBS}/Reference_Labels_15m/default/GoogleMapsCompatible_Level13/{z}/{y}/{x}.png`, { maxNativeZoom: 13, maxZoom: 13, pane: 'overlayPane' }),
    map: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: osmCredit }),
    radar: null
  };
  let current = null; let radarOn = false;
  const show = async (name) => {
    if (name === 'radar') {
      radarOn = !radarOn;
      if (radarOn) {
        try {
          const tpl = await radarTemplate();
          if (!tpl) throw new Error('no radar');
          layers.radar = L.tileLayer(tpl, { maxNativeZoom: 7, maxZoom: 13, opacity: 0.75, attribution: 'Radar: <a href="https://www.rainviewer.com" target="_blank" rel="noopener">RainViewer</a>' }).addTo(map);
        } catch { radarOn = false; return false; }
      } else if (layers.radar) { map.removeLayer(layers.radar); }
      return radarOn;
    }
    if (current) map.removeLayer(layers[current]);
    if (name !== 'map' && !map.hasLayer(layers.labels)) layers.labels.addTo(map);
    if (name === 'map' && map.hasLayer(layers.labels)) map.removeLayer(layers.labels);
    if (name === 'ir') { layers.clouds.addTo(map); layers.ir.addTo(map); current = 'ir'; layers.clouds.bringToBack(); return true; }
    if (current === 'ir' && map.hasLayer(layers.clouds) && name !== 'clouds') map.removeLayer(layers.clouds);
    layers[name].addTo(map); layers[name].bringToBack(); current = name;
    if (layers.radar && radarOn) layers.radar.bringToFront();
    return true;
  };
  show(layer);
  const dot = L.circleMarker([lat, lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#3a86ff', fillOpacity: 1 }).addTo(map);
  return { map, show, dot, setView: (a, b, z) => { map.setView([a, b], z ?? map.getZoom()); dot.setLatLng([a, b]); } };
}

export function layerButtons(ctl, root, initial = 'clouds') {
  const btns = [['clouds', 'Clouds'], ['ir', 'Live IR'], ['radar', 'Radar'], ['map', 'Map']];
  root.innerHTML = btns.map(([k, t]) => `<button data-k="${k}" class="${k === initial ? 'on' : ''}">${t}</button>`).join('');
  root.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; e.stopPropagation();
    const k = b.dataset.k; const ok = await ctl.show(k);
    if (k === 'radar') { b.classList.toggle('on', !!ok); if (!ok) b.textContent = 'Radar n/a'; setTimeout(() => b.textContent = 'Radar', 2500); return; }
    root.querySelectorAll('button').forEach(x => { if (x.dataset.k !== 'radar') x.classList.toggle('on', x === b); });
  });
}
