// Small line icons (24 x 24, drawn with strokes). Used in the timelines ("What to expect",
// "What happened", "Changes noticed", garden and trip lists) inside solid coloured circles,
// and as plain icons beside each row of the detailed view.
const P = {
  rain: '<path d="M7 15a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17 8a3.5 3.5 0 0 1 .5 7"/><path d="M9 17l-1 3M13 17l-1 3M17 17l-1 3"/>',
  storm: '<path d="M7 14a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17 7a3.5 3.5 0 0 1 .5 7"/><path d="M12.5 12l-2.5 4.5h3L11 21"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 0 1-.7-8.95A6 6 0 0 1 17.6 9.2 4.4 4.4 0 0 1 17 18z"/>',
  highcloud: '<path d="M4 9h11a3 3 0 1 0-3-3"/><path d="M3 14h15a3 3 0 1 1-3 3"/><path d="M6 19h6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  wind: '<path d="M3 8h11a3 3 0 1 0-3-3"/><path d="M3 12h16a3 3 0 1 1-3 3"/><path d="M3 16h8"/>',
  gust: '<path d="M3 7h9a2.5 2.5 0 1 0-2.5-2.5"/><path d="M3 12h14a3 3 0 1 1-3 3"/><path d="M3 17h6a2 2 0 1 1-2 2"/>',
  heat: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 9v7"/><path d="M18 4l2-1M18 8h2.5"/>',
  cold: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 12v4"/><path d="M18 6l2 2M20 6l-2 2"/>',
  temp: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 10v6"/>',
  drop: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
  dew: '<path d="M8 4s4 4.3 4 7.3a4 4 0 0 1-8 0C4 8.3 8 4 8 4z"/><path d="M17 11s3 3.2 3 5.5a3 3 0 0 1-6 0c0-2.3 3-5.5 3-5.5z"/>',
  fog: '<path d="M4 8h16M3 12h18M5 16h14M8 20h8"/>',
  pdown: '<circle cx="12" cy="12" r="8"/><path d="M12 8v8M8.5 12.5L12 16l3.5-3.5"/>',
  pup: '<circle cx="12" cy="12" r="8"/><path d="M12 16V8M8.5 11.5L12 8l3.5 3.5"/>',
  gauge: '<path d="M4.5 17a8.5 8.5 0 1 1 15 0"/><path d="M12 13l3.5-4"/><circle cx="12" cy="13" r="1"/>',
  uv: '<circle cx="12" cy="10" r="3.5"/><path d="M12 2.5V4M5 10H3.5M20.5 10H19M6.7 4.7l1 1M17.3 4.7l-1 1"/><path d="M7 17v2.5a2 2 0 0 0 4 0V17M14 17l2 4.5 2-4.5"/>',
  air: '<path d="M4 10h10a3 3 0 1 0-3-3"/><circle cx="17" cy="15" r="1.2"/><circle cx="12" cy="17" r="1.2"/><circle cx="7" cy="15" r="1.2"/>',
  layers: '<path d="M12 4l9 5-9 5-9-5z"/><path d="M3 14l9 5 9-5"/>',
  mountain: '<path d="M3 19l6-10 4 6 2.5-3.5L21 19z"/>',
  water: '<path d="M3 10c2 0 2-1.5 4.5-1.5S10 10 12 10s2-1.5 4.5-1.5S19 10 21 10"/><path d="M3 15c2 0 2-1.5 4.5-1.5S10 15 12 15s2-1.5 4.5-1.5S19 15 21 15"/>',
  tree: '<path d="M12 21v-6"/><path d="M12 3l5 7h-3l4 5H6l4-5H7z"/>',
  pin: '<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  can: '<path d="M5 9h9v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/><path d="M14 11l5-3M18.5 6.5l1.5 2.5"/><path d="M7.5 9V7a2 2 0 0 1 4 0v2"/>',
  leaf: '<path d="M12 21V11"/><path d="M12 11C12 7 9 4 5 4c0 4 3 7 7 7z"/><path d="M12 14c0-3 2.5-6 7-6 0 4-3 6-7 6z"/>',
  shade: '<path d="M3 12a9 9 0 0 1 18 0z"/><path d="M12 12v7a2 2 0 0 0 4 0"/>',
  clothes: '<path d="M8 4l-4 3 2 3 2-1v11h8V9l2 1 2-3-4-3a4 4 0 0 1-8 0z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  clear: '<path d="M14.5 5.5a6 6 0 1 0 4 9.5 5 5 0 0 1-4-9.5z"/><path d="M5 5l1 1M4 10h1.5M19 4v2M18 5h2"/>',
  dot: '<circle cx="12" cy="12" r="3"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  send: '<path d="M4 12l16-8-6 16-2.5-6.5z"/><path d="M11.5 13.5L20 4"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>'
};

export function icon(name, cls = 'ico') {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[name] || P.dot}</svg>`;
}

// Event kinds from the rules engine
const KIND = { rain: 'rain', fog: 'fog', dew: 'dew', gust: 'gust', breeze: 'wind', turn: 'wind', heat: 'heat', cold: 'cold', tdrop: 'cold',
  highcloud: 'highcloud', lowcloud: 'cloud', clear: 'clear', uv: 'uv', dry: 'drop', pdrop: 'pdown', prise: 'pup', inv: 'layers', place: 'pin', storm: 'storm' };

// Picks an icon from an event kind, or else from the words of its title.
export function iconFor(kind, text = '') {
  if (kind && KIND[kind]) return KIND[kind];
  const t = String(text).toLowerCase();
  const has = (...w) => w.some(x => t.includes(x));
  if (has('thunder', 'storm', 'lightning')) return 'storm';
  if (has('water once', 'watering', 'water twice', 'soak', 'water at the base', 'skip watering', 'water lightly')) return 'can';
  if (has('shade')) return 'shade';
  if (has('clothes', 'washing')) return 'clothes';
  if (has('rain', 'shower', 'drizzle', 'radar')) return 'rain';
  if (has('fog', 'mist')) return 'fog';
  if (has('dew')) return 'dew';
  if (has('gust')) return 'gust';
  if (has('pressure fall', 'pressure drop', 'pressure is falling', 'falls fast', 'pressure may dip')) return 'pdown';
  if (has('pressure rise', 'pressure is rising')) return 'pup';
  if (has('pressure')) return 'gauge';
  if (has('air quality', 'aqi', 'pm2.5', 'haze', 'smog', 'dust', 'air gets', 'poorer air', 'cleaner air')) return 'air';
  if (has('lake', 'river', 'tank', 'water body', 'coast', 'sea')) return 'water';
  if (has('park', 'garden', 'trees', 'green', 'wood', 'forest')) return 'tree';
  if (has('slope', 'climb', 'height', 'hill', 'descend', 'higher', 'lower ground', 'm up', 'm down', 'valley', 'ridge')) return 'mountain';
  if (has('breeze', 'wind')) return 'wind';
  if (has('uv', 'strong sun')) return 'uv';
  if (has('heat', 'hot', 'warm', 'wilting')) return 'heat';
  if (has('cool', 'cold', 'chill', 'drops to')) return 'cold';
  if (has('humid', 'damp', 'moist', 'dry air', 'drier')) return 'drop';
  if (has('high cloud', 'high layer', 'ice cloud')) return 'highcloud';
  if (has('cloud')) return 'cloud';
  if (has('clear', 'sun gets through', 'sunny', 'sunshine')) return 'sun';
  if (has('stake', 'seedling', 'plant')) return 'leaf';
  if (has('gap', 'no reading', 'paused', 'resumed', 'location problem')) return 'clock';
  if (has('watching the weather', 'switched to')) return 'gauge';
  if (has('entering', 'entered', 'locality', 'now in ', 'arrived', 'started', 'start')) return 'pin';
  return 'info';
}

// Adds an icon circle to every timeline row that does not have one yet. Rows can name their
// kind with data-kind; otherwise the title's words decide.
function decorate(root) {
  root.querySelectorAll?.('.tl > li:not([data-ico])').forEach(li => {
    li.dataset.ico = '1';
    const name = iconFor(li.dataset.kind, li.querySelector('.t')?.textContent || li.textContent);
    li.insertAdjacentHTML('afterbegin', `<span class="tli">${icon(name)}</span>`);
  });
}
export function watchTimelines() {
  decorate(document);
  new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) decorate(n.matches?.('.tl > li') ? n.parentNode : n); })
    .observe(document.body, { childList: true, subtree: true });
}
