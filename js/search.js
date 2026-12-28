// One place search for every search box: towns and cities, but also streets, areas and landmarks.
// - While typing: Open-Meteo place names (towns, cities) + Photon (OpenStreetMap, made for search-as-you-type).
// - On the keyboard's Search key, or the last row: OpenStreetMap Nominatim as well (finds streets like
//   "M g road Bangalore"; its rules allow searches you ask for, not search-as-you-type).
import * as api from './api.js';
import { state } from './state.js';
import { esc, distKm } from './util.js';

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function merge(lists) {
  const out = [];
  for (const p of lists.flat()) {
    if (!p || p.lat == null) continue;
    if (out.some(o => norm(o.name) === norm(p.name) && distKm(o.lat, o.lon, p.lat, p.lon) < 2)) continue;
    if (out.some(o => distKm(o.lat, o.lon, p.lat, p.lon) < 0.05)) continue;
    out.push(p);
  }
  return out.slice(0, 10);
}

export function attachSearch(input, list, onPick, { placeholder } = {}) {
  if (placeholder) input.placeholder = placeholder;
  let tmr, seq = 0, results = [], deepDone = '', deepFailed = false;
  const near = () => { const h = state.here || state.settings.home; return h ? { lat: h.lat, lon: h.lon } : null; };
  const draw = (term, busy) => {
    const rows = results.map((p, k) => `<li data-k="${k}"><b>${esc(p.name)}</b> <span class="muted small">${esc(p.sub || '')}</span></li>`);
    if (busy) rows.push('<li class="muted">Searching…</li>');
    else if (deepDone !== term) rows.push(`<li data-deep="1" class="deep">${results.length ? 'More: search streets, areas and landmarks' : `No quick matches. Tap to search streets and areas for “${esc(term)}”`}</li>`);
    else if (!results.length) rows.push(deepFailed ? '<li class="muted">The street search service is busy. Try again in a minute.</li>' : '<li class="muted">No places found. Try adding the city, e.g. “Indiranagar, Bengaluru”.</li>');
    list.innerHTML = rows.join('');
    list.classList.remove('hidden');
  };
  async function quick(term) {
    const my = ++seq; results = []; draw(term, true);
    const r = await Promise.allSettled([api.searchPlaces(term), api.searchPhoton(term, near())]);
    if (my !== seq) return;
    const om = (r[0].value || []).map(p => ({ name: p.name, sub: [p.admin1, p.country].filter(Boolean).join(', '), lat: p.latitude, lon: p.longitude, label: p.name + (p.admin1 ? ', ' + p.admin1 : '') }));
    results = merge([r[1].value || [], om]);
    if (r[0].status === 'rejected' && r[1].status === 'rejected') { list.innerHTML = '<li class="muted">Search needs a connection</li>'; list.classList.remove('hidden'); return; }
    draw(term, false);
  }
  async function deep(term) {
    const my = ++seq; draw(term, true);
    let found = [], failed = false;
    try { found = await api.searchNominatim(term, near()); } catch { failed = true; }
    if (my !== seq) return;
    deepDone = term; deepFailed = failed;
    results = merge([found, results]);
    draw(term, false);
  }
  input.setAttribute('enterkeyhint', 'search');
  input.addEventListener('input', () => {
    clearTimeout(tmr); const term = input.value.trim();
    if (term.length < 2) { list.classList.add('hidden'); seq++; return; }
    tmr = setTimeout(() => quick(term), 400);
  });
  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); clearTimeout(tmr); const term = input.value.trim(); if (term.length < 2) return;
    Promise.resolve(results.length ? null : quick(term)).then(() => deep(term));
  });
  list.addEventListener('click', e => {
    const li = e.target.closest('li'); if (!li) return;
    if (li.dataset.deep) { deep(input.value.trim()); return; }
    if (li.dataset.k == null) return;
    const p = results[+li.dataset.k]; list.classList.add('hidden'); input.blur();
    onPick(p);
  });
  return { clear() { input.value = ''; list.classList.add('hidden'); results = []; } };
}
