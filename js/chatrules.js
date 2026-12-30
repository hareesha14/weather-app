// Chat rules: reads a typed question for What, When and Where, then answers from the forecast
// the app already holds. Fixed rules on the phone, no AI and no paid service.
// Plan: "Weather app chat screen plan" (Dec 30). Every answer: verdict, detail with clock times, reason.
import { parseLocal, fmtTime, fmtDay, fmtTemp, fmtWind, windUnit, compass8, mean, minOf, maxOf, sum, round, wetBulb, DAYS, MONTHS } from './util.js';
import { gardenPlan, typicalFor } from './rules.js';

// ---------- time helpers (local "wall clock" ISO strings, like the forecast's own times) ----------
const iso = d => d.toISOString().slice(0, 16);
const addMin = (s, m) => iso(new Date(parseLocal(s).getTime() + m * 60e3));
const dayAdd = (date, n) => iso(new Date(parseLocal(date).getTime() + n * 864e5)).slice(0, 10);
const at = (date, h, m = 0) => `${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
const hourAt = (date, hrs) => addMin(`${date}T00:00`, Math.round(hrs * 60));
const round15 = s => { const d = parseLocal(s); const m = Math.round(d.getUTCMinutes() / 15) * 15; d.setUTCMinutes(0); return addMin(iso(d), m); };
const dow = date => parseLocal(date).getUTCDay();
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;

export const DEFAULT_RANGES = { morning: [6, 12], afternoon: [12, 16], evening: [16, 19], night: [19, 6] };

// ---------- subjects ----------
const SUBJECTS = {
  rain: ['will it rain', 'chance of rain', 'rain chance', 'rain chances', 'heavy rain', 'get wet', 'can i go out', 'safe to go out', 'thunderstorm', 'thunderstorms', 'thunder',
    'storm', 'storms', 'lightning', 'cloudburst', 'downpour', 'pouring', 'pour', 'drizzle', 'showers', 'shower', 'raining', 'rains', 'rainy', 'rain', 'umbrella', 'raincoat', 'wet', 'monsoon'],
  clothes: ['dry clothes', 'dry the clothes', 'dry my clothes', 'drying clothes', 'clothes outside', 'clothes', 'washing', 'laundry'],
  sun: ['clear sky', 'clear skies', 'blue sky', 'good for photos', 'cap needed', 'sunshine', 'sunny', 'sunglasses', 'sun', 'clear', 'bright', 'overcast', 'cloudy', 'clouds', 'cloud', 'gloomy', 'dull', 'grey', 'gray', 'shade'],
  heat: ['humid heat', 'how many degrees', 'feels like', 'temperature', 'temp', 'sweaty', 'muggy', 'boiling', 'hot', 'heat', 'warm', 'warmer', 'cold', 'chilly', 'cooler', 'cool',
    'freezing', 'sweater', 'jacket', 'shawl', 'fan', 'ac', 'degrees', 'low', 'lows'],
  wind: ['strong wind', 'no wind', 'dusty wind', 'sea breeze', 'windy', 'winds', 'wind', 'breezy', 'breeze', 'gusty', 'gusts', 'gust', 'kite'],
  air: ['air quality', 'safe to walk', 'morning walk', 'evening walk', 'run outside', 'pm2.5', 'pm 2.5', 'aqi', 'pollution', 'polluted', 'smog', 'hazy', 'haze', 'dust', 'mask', 'jog', 'jogging', 'breathing', 'air'],
  humidity: ['dry air', 'humidity', 'humid', 'sticky', 'damp', 'moisture', 'foggy', 'fog', 'misty', 'mist', 'dew', 'visibility'],
  garden: ['water the plants', 'should i water', 'cover the plants', 'grow bags', 'grow bag', 'shade net', 'front bed', 'front garden', 'garden', 'plants', 'plant', 'watering', 'water', 'terrace', 'pots', 'seedlings', 'saplings', 'pests', 'fungus'],
  general: ["how is it outside", "how's it outside", "what's it like", 'weather', 'good day for', 'plan', 'outing', 'trip', 'picnic', 'travel', 'drive', 'driving', 'forecast']
};
const ORDER = ['rain', 'clothes', 'sun', 'heat', 'wind', 'air', 'humidity', 'garden', 'general'];
const PHRASES = Object.entries(SUBJECTS).flatMap(([s, ws]) => ws.map(w => [w, s])).sort((a, b) => b[0].length - a[0].length);
const COLD = ['cold', 'chilly', 'cool', 'cooler', 'freezing', 'sweater', 'jacket', 'shawl', 'low', 'lows'];
const HOT = ['hot', 'heat', 'warm', 'warmer', 'sweaty', 'boiling', 'fan', 'ac', 'muggy', 'humid heat'];
const CLOUDY = ['cloudy', 'overcast', 'cloud', 'clouds', 'gloomy', 'dull', 'grey', 'gray', 'shade'];
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const FIX = [[/\b(tmrw|tmr|tmrrw|2moro|2morrow|tomoro|tomorow|tommorow|tommorrow|tomorro|tmw)\b/g, 'tomorrow'], [/\b(tonite|2nite)\b/g, 'tonight'], [/\b2day\b/g, 'today'],
  [/\b(wat|wht)\b/g, 'what'], [/\bwats\b/g, "what's"], [/\bhw\b/g, 'how'], [/\bu\b/g, 'you'], [/\b(pls|plz)\b/g, 'please'], [/\b(weathr|wether)\b/g, 'weather'],
  [/\b(mrng|morng|mornin|mng)\b/g, 'morning'], [/\b(evng|evenin)\b/g, 'evening'], [/\b(aftrnoon|afternun|aftnoon|noonish)\b/g, 'afternoon'], [/\b(humdity|humidty)\b/g, 'humidity'],
  [/\b(temprature|temperture|tempreture)\b/g, 'temperature'], [/\b(umbrela|umbrlla)\b/g, 'umbrella'], [/\b(o clock|oclock)\b/g, "o'clock"]];

export function cleanText(t) {
  let s = String(t || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”"]/g, ' ').replace(/[?!,;]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [re, to] of FIX) s = s.replace(re, to);
  return s;
}

function findSubjects(s) {
  let rest = ' ' + s + ' '; const found = []; const words = [];
  for (const [w, subj] of PHRASES) {
    const re = new RegExp(`(^|[^a-z0-9])${reEsc(w)}(?=[^a-z0-9]|$)`);
    if (re.test(rest)) { found.push(subj); words.push(w); rest = rest.replace(new RegExp(`(^|[^a-z0-9])${reEsc(w)}(?=[^a-z0-9]|$)`, 'g'), '$1 '); }
  }
  let subs = ORDER.filter(x => found.includes(x));
  if (!subs.length && /\bstill\b/.test(s) && !/\bstill (raining|sunny|cloudy|hot|cold)/.test(s)) subs = ['wind'];
  if (subs.includes('clothes')) subs = subs.filter(x => x !== 'rain' && x !== 'garden' && x !== 'sun');
  if (subs.includes('garden')) subs = subs.filter(x => x !== 'rain' && !(x === 'sun' && words.includes('shade')));
  // "water" alone means the garden only when nothing else is asked (not "water bodies" or "water vapour")
  if (subs.includes('garden') && words.every(w => w === 'water') && subs.length > 1) subs = subs.filter(x => x !== 'garden');
  if (subs.includes('air') && subs.includes('humidity') && words.includes('dry air')) subs = subs.filter(x => x !== 'air');
  if (subs.length > 1) subs = subs.filter(x => x !== 'general');
  return { subjects: subs.slice(0, 2), words };
}

// ---------- when ----------
const WEEKDAYS = { sunday: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6 };
const MONTHN = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11 };
const CLOCK = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.|o\'clock|hrs|hr|h)?';
const NOTUNIT = '(?!\\s*(?:days?|km|kms|°|deg|degrees|%|mm|cm|percent|minutes?|mins?|hours?|hrs? (?:ago|from)|weeks?|th|st|nd|rd|kmph|km\\/h))';

function resolveClock(h, m, ap, day, hint, now, defaultDay) {
  h = +h; m = +(m || 0); ap = (ap || '').replace(/\./g, '');
  if (h > 23 || m > 59) return null;
  const today = now.slice(0, 10);
  const mk = (d, H) => at(d, H, m);
  if (ap === 'am' || ap === 'pm') { const H = (h % 12) + (ap === 'pm' ? 12 : 0); const d = day || defaultDay || today; const t = mk(d, H); return !day && t < addMin(now, -30) ? mk(dayAdd(d, 1), H) : t; }
  if (h >= 13 || h === 0 || (m && /^0/.test(String(h)))) { const d = day || today; const t = mk(d, h); return !day && t < addMin(now, -30) ? mk(dayAdd(d, 1), h) : t; }
  let cands = [h % 12, (h % 12) + 12];
  if (hint === 'morning' || hint === 'early') cands = [h % 12];
  else if (hint === 'afternoon' || hint === 'evening') cands = [(h % 12) + 12];
  else if (hint === 'night') cands = h <= 5 || h === 12 ? [h % 12] : [(h % 12) + 12];
  else cands = cands.filter(H => H >= 5 && H <= 22);
  if (!cands.length) cands = [h % 12];
  if (day) {
    const H = cands.find(x => x >= 5 && x <= 22) ?? cands[0];
    return hint === 'night' && H < 6 ? mk(dayAdd(day, 1), H) : mk(day, H);
  }
  const opts = [];
  for (const d of [today, dayAdd(today, 1)]) for (const H of cands) opts.push(mk(d, H));
  return opts.sort().find(t => t >= addMin(now, -30)) || opts[0];
}

function rangeFor(word, date, R) {
  switch (word) {
    case 'early': return [at(date, 4), at(date, 7)];
    case 'morning': return [at(date, R.morning[0]), at(date, R.morning[1])];
    case 'noon': return [at(date, 11, 30), at(date, 13, 30)];
    case 'afternoon': return [at(date, R.afternoon[0]), at(date, R.afternoon[1])];
    case 'evening': return [at(date, R.evening[0]), at(date, R.evening[1])];
    case 'night': return [at(date, R.night[0]), R.night[1] <= R.night[0] ? at(dayAdd(date, 1), R.night[1]) : at(date, R.night[1])];
    case 'late': return [at(date, 22), at(dayAdd(date, 1), 2)];
  }
  return null;
}

export function parseWhen(s, now, R = DEFAULT_RANGES, sunsetOf = null) {
  const today = now.slice(0, 10); let t = ' ' + s.replace(/pm ?2\.5/g, ' ') + ' ';
  const out = { kind: 'span', start: now, end: addMin(now, 180), word: null, fromWords: false, label: 'the next 3 hours' };
  const take = re => { const m = t.match(re); if (m) t = t.replace(m[0], ' '); return m; };
  // Day
  let day = null, dayWord = null;
  if (take(/\b(day after tomorrow|overmorrow|parso)\b/)) { day = dayAdd(today, 2); dayWord = 'day after tomorrow'; }
  else if (take(/\b(tomorrow|tomorrows)\b/)) { day = dayAdd(today, 1); dayWord = 'tomorrow'; }
  else if (take(/\b(today|todays|this day)\b/)) { day = today; dayWord = 'today'; }
  let m;
  if (!day && (m = take(/\b(?:on |this |next |coming )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tues|tue|wed|thurs|thur|thu|fri|sat)\b/))) {
    const want = WEEKDAYS[m[1]]; let n = (want - dow(today) + 7) % 7; if (/next /.test(m[0]) && n === 0) n = 7; day = dayAdd(today, n); dayWord = fmtDay(day);
  }
  if (!day && (m = take(new RegExp(`\\b(?:on )?(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${Object.keys(MONTHN).join('|')})\\b`)) || take(new RegExp(`\\b(?:on )?(${Object.keys(MONTHN).join('|')}) (\\d{1,2})(?:st|nd|rd|th)?\\b`)))) {
    const dnum = /\d/.test(m[1]) ? +m[1] : +m[2], mon = MONTHN[/\d/.test(m[1]) ? m[2] : m[1]];
    let y = +today.slice(0, 4); let d = `${y}-${String(mon + 1).padStart(2, '0')}-${String(dnum).padStart(2, '0')}`;
    if (d < today) d = `${y + 1}${d.slice(4)}`;
    day = d; dayWord = fmtDay(d);
  }
  // Multi-day
  if (take(/\b(this weekend|weekend|the weekend)\b/)) {
    const wd = dow(today); const days = wd === 6 ? [today, dayAdd(today, 1)] : wd === 0 ? [today] : [dayAdd(today, 6 - wd), dayAdd(today, 7 - wd)];
    return { kind: 'days', days, label: 'this weekend', fromWords: true };
  }
  if (take(/\b(this week|next few days|coming days|next 7 days|next week|the week|week)\b/)) return { kind: 'days', days: Array.from({ length: 7 }, (_, k) => dayAdd(today, k)), label: 'this week', fromWords: true };
  // Range words
  let word = null;
  if (take(/\b(early morning|early hours|early|dawn|sunrise)\b/)) word = 'early';
  else if (take(/\b(late night|midnight)\b/)) word = 'late';
  else if (take(/\b(tonight|night|nite)\b/)) word = 'night';
  else if (take(/\b(this morning|morning|forenoon)\b/)) word = 'morning';
  else if (take(/\b(noon|midday|mid day|lunch time|lunchtime|lunch)\b/)) word = 'noon';
  else if (take(/\b(this afternoon|afternoon)\b/)) word = 'afternoon';
  else if (take(/\b(sunset|dusk)\b/)) word = 'sunset';
  else if (take(/\b(this evening|evening)\b/)) word = 'evening';
  const isNow = take(/\b(right now|now|currently|at the moment|at present|this moment)\b/);
  const isSoon = take(/\b(soon|shortly|in a bit|in a while|next few hours|next couple of hours|coming hours|next hours)\b/);
  // Relative times
  if ((m = take(/\b(?:in|after) (an|a|one|half an|\d+(?:\.\d)?) ?(hours?|hrs?|minutes?|mins?)\b/))) {
    const n = m[1] === 'half an' ? 30 : (/an|a|one/.test(m[1]) ? 1 : +m[1]) * (/^h/.test(m[2]) ? 60 : 1);
    const p = addMin(now, n); return { kind: 'point', at: p, start: addMin(p, -30), end: addMin(p, 30), fromWords: true, label: fmtTime(round15(p)) };
  }
  const baseDay = day || (word === 'night' && +now.slice(11, 13) < 6 ? dayAdd(today, -1) : null);
  // Clock ranges
  const hint = word;
  if ((m = take(new RegExp(`\\b(?:between|from)\\s+${CLOCK}\\s*(?:and|to|till|until|-)\\s*${CLOCK}${NOTUNIT}`)) || take(new RegExp(`\\b${CLOCK}\\s*(?:-|to)\\s*${CLOCK}${NOTUNIT}`)))) {
    let ap1 = m[3], ap2 = m[6]; if (!ap1 && /am|pm/.test(ap2 || '')) ap1 = (+m[1] % 12) > (+m[4] % 12) && ap2 === 'pm' ? 'am' : ap2;
    const a = resolveClock(m[1], m[2], ap1, baseDay || day, hint, now, null); let b = a ? resolveClock(m[4], m[5], ap2 || (ap1 && /am|pm/.test(ap1) ? (+m[4] % 12 < +m[1] % 12 && ap1 === 'am' ? 'pm' : ap1) : null), a.slice(0, 10), hint || (a && +a.slice(11, 13) >= 12 ? 'afternoon' : null), now, null) : null;
    if (a && b) { if (b <= a) b = addMin(b, +b.slice(11, 13) < 12 ? 12 * 60 : 24 * 60); return { kind: 'span', start: a, end: b, fromWords: true, label: `${fmtTime(a)} to ${fmtTime(b)}` }; }
  }
  if ((m = take(new RegExp(`\\b(?:before|by|till|until|upto|up to)\\s+${CLOCK}${NOTUNIT}`)))) {
    const b = resolveClock(m[1], m[2], m[3], day, hint, now, null);
    if (b) { const a = day && day !== today ? at(day, 6) : now; return { kind: 'span', start: a, end: b > a ? b : addMin(a, 60), fromWords: true, label: `until ${fmtTime(b)}` }; }
  }
  if ((m = take(new RegExp(`\\b(?:after|from)\\s+${CLOCK}${NOTUNIT}`)))) {
    const a = resolveClock(m[1], m[2], m[3], day, hint, now, null);
    if (a) { const r = word ? rangeFor(word, a.slice(0, 10), R) : null; const end = r && r[1] > a ? r[1] : at(dayAdd(a.slice(0, 10), 1), 0); return { kind: 'span', start: a, end, fromWords: true, label: `after ${fmtTime(a)}` }; }
  }
  if ((m = take(new RegExp(`(?:\\b(?:at|around|by|about|near|@)\\s*)?\\b${CLOCK}${NOTUNIT}`))) && (m[3] || /\b(at|around|by|about|@)\b/.test(m[0]) || m[2])) {
    const p = resolveClock(m[1], m[2], m[3], baseDay && word === 'night' && +m[1] < 6 ? dayAdd(baseDay, 1) : day, hint, now, null);
    if (p) return { kind: 'point', at: p, start: addMin(p, -30), end: addMin(p, 30), fromWords: true, label: fmtTime(p) };
  }
  if (isNow) return { kind: 'span', start: now, end: addMin(now, 60), now: true, fromWords: true, label: 'right now' };
  if (word === 'sunset') {
    const d = day || today; const ss = sunsetOf?.(d) || at(d, 18, 15);
    let a = addMin(ss, -30), b = addMin(ss, 30);
    if (!day && b < now) { const d2 = dayAdd(today, 1); const s2 = sunsetOf?.(d2) || at(d2, 18, 15); a = addMin(s2, -30); b = addMin(s2, 30); }
    return { kind: 'span', start: a, end: b, fromWords: true, label: 'around sunset', word };
  }
  if (word) {
    let d = baseDay || day || today; let [a, b] = rangeFor(word, d, R);
    if (!day && !baseDay && b <= now) { d = dayAdd(d, 1); [a, b] = rangeFor(word, d, R); }
    if (a < now && b > now) a = now;
    return { kind: 'span', start: a, end: b, fromWords: true, label: `${day && day !== today ? dayWord + ' ' : ''}${word === 'early' ? 'early morning' : word === 'late' ? 'late night' : word === 'noon' ? 'midday' : word}`, word };
  }
  if (day) {
    if (day === today) return { kind: 'span', start: now, end: at(dayAdd(today, 1), 0), fromWords: true, label: 'today', day };
    return { kind: 'span', start: at(day, 6), end: at(day, 22), fromWords: true, label: dayWord, day };
  }
  if (isSoon) return { kind: 'span', start: now, end: addMin(now, 180), fromWords: true, label: 'the next 3 hours', soon: true };
  return { ...out, soon: true };
}

// ---------- where ----------
const STOP = new Set(['on', 'by', 'during', 'from', 'with', 'a', 'an', 'the', 'my', 'me', 'us', 'our', 'it', 'its', 'this', 'that', 'there', 'here', 'home', 'house', 'office', 'work', 'school', 'college', 'outside', 'out', 'inside',
  'walk', 'walking', 'run', 'running', 'jog', 'drive', 'driving', 'travel', 'travelling', 'traveling', 'flying', 'photos', 'photo', 'kite', 'cricket', 'picnic', 'outing', 'trip', 'kids', 'dog',
  'clothes', 'plants', 'garden', 'terrace', 'front', 'bed', 'ground', 'pots', 'least', 'all', 'once', 'twice', 'now', 'least', 'case', 'some', 'any', 'next', 'last', 'few', 'while', 'bit',
  'today', 'tomorrow', 'tonight', 'morning', 'evening', 'afternoon', 'night', 'noon', 'midday', 'week', 'weekend', 'hour', 'hours', 'minutes', 'moment', 'present', 'time', 'times', 'what', 'how', 'when',
  'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'lunch', 'sunset', 'sunrise', 'dawn', 'dusk', 'least', 'go', 'going', 'be', 'is', 'will', 'should', 'and', 'or',
  'rain', 'sun', 'wind', 'air', 'heat', 'hot', 'cold', 'fog', 'mist', 'dew', 'least', 'place', 'location', 'area', 'city', 'town', 'village', 'side', 'top', 'roof', 'early', 'late', 'about', 'around',
  'least', 'sure', 'best', 'good', 'safe', 'cycling', 'cycle', 'ride', 'shopping', 'market', 'temple', 'gym', 'park', 'parks', 'lake', 'lakes', 'beach', 'least', 'wedding', 'party', 'function', 'match', 'game',
  'me?', 'myself', 'him', 'her', 'them', 'you', 'we', 'i', 'least', 'water', 'watering']);
const PREP = new Set(['in', 'at', 'near', 'around', 'for', 'to', 'of']);

export function parseWhere(s) {
  if (/\b(front bed|front garden|front ground|open ground|the bed|front)\b/.test(s)) return { kind: 'home', zone: 'ground' };
  if (/\b(terrace|grow bags?|pots|covered)\b/.test(s)) return { kind: 'home', zone: 'terrace' };
  if (/\b(here|where i am|right here|my location|current location|around me|near me|outside|out there)\b/.test(s)) return { kind: 'here' };
  const tok = s.replace(/[^a-z0-9' .-]/g, ' ').split(/\s+/).filter(Boolean);
  for (let k = 0; k < tok.length - 1; k++) {
    if (!PREP.has(tok[k]) || tok[k] === 'of' || tok[k] === 'to' && !/\b(going|go|drive|driving|trip|travel)\b/.test(s)) continue;
    const words = [];
    for (let j = k + 1; j < tok.length && words.length < 4; j++) {
      const w = tok[j].replace(/[.']+$/, '');
      if (PREP.has(w) || STOP.has(w) || /^\d/.test(w) || /^(am|pm)$/.test(w)) break;
      if (SUBJECT_WORDS.has(w)) break;
      words.push(w);
    }
    if (words.length && words.join(' ').length >= 3) return { kind: 'name', name: words.join(' ') };
  }
  return { kind: 'home' };
}
const SUBJECT_WORDS = new Set(PHRASES.map(p => p[0]).filter(w => !w.includes(' ')));

// ---------- whole question ----------
const YESNO = /^(will|is|are|should|can|could|do|does|did|any|would|shall|need|was|am|must|has|have|umbrella|safe|ok|okay)\b/;
export function parseQuestion(text, now, ranges = DEFAULT_RANGES, sunsetOf = null) {
  const clean = cleanText(text);
  const { subjects, words } = findSubjects(clean);
  const when = parseWhen(clean, now, ranges, sunsetOf);
  const where = parseWhere(clean);
  const wh = /^(how|what|what's|whats|when|which|where|why)\b/.test(clean);
  const yesno = !wh && (YESNO.test(clean) || /\?\s*$/.test(String(text).trim())) || /\b(needed|need|ok|okay|safe|good for|enough)\b/.test(clean) && !/^(how|what|when|which|where)\b/.test(clean);
  const target = {
    heat: COLD.some(w => words.includes(w)) && HOT.some(w => words.includes(w)) ? 'both' : COLD.some(w => words.includes(w)) ? 'cold' : HOT.some(w => words.includes(w)) ? 'hot' : null,
    sun: CLOUDY.some(w => words.includes(w)) && !words.some(w => ['sunny', 'sun', 'sunshine', 'clear', 'clear sky', 'clear skies', 'bright'].includes(w)) ? 'cloudy' : 'sunny',
    wind: words.includes('kite') ? 'kite' : words.includes('no wind') || /\bstill\b/.test(clean) ? 'calm' : 'windy',
    umbrella: words.some(w => ['umbrella', 'raincoat'].includes(w)),
    cover: /\bcover\b/.test(clean), water: /\bwater\b/.test(clean),
    walk: words.some(w => ['safe to walk', 'morning walk', 'evening walk', 'run outside', 'jog', 'jogging', 'mask'].includes(w)) || /\b(walk|run|jog|cycle|cycling)\b/.test(clean),
    when: /^(when|what time|at what time|by when|till when|until when)\b/.test(clean)
  };
  if (target.when && !when.fromWords) Object.assign(when, { start: now, end: addMin(now, 48 * 60), label: 'the next 2 days', soon: false });
  return { raw: text, clean, subjects, words, when, where, yesno, target };
}

// Follow-ups ("and tomorrow?", "what about in Mysuru?"): keep the last question's subject.
export function isFollowUp(p) {
  return !p.subjects.length && (p.when.fromWords || p.where.kind === 'name') && /^(and|what about|how about|then|also|same|n|&)\b|^(tomorrow|tonight|today|evening|morning|afternoon|at |in |for )/.test(p.clean);
}

export function mergeFollowUp(p, last) {
  if (!last || !isFollowUp(p)) return p;
  return { ...p, subjects: last.subjects, words: last.words, target: last.target, yesno: last.yesno,
    when: p.when.fromWords ? p.when : last.when, where: p.where.kind === 'home' && !p.where.zone ? last.where : p.where, followUp: true };
}

// ---------- reading the hours ----------
function hoursIn(ctx, start, end) {
  const H = ctx.H; const s = start.slice(0, 13) + ':00';
  let idx = H.time.map((t, i) => i).filter(i => H.time[i] >= s && H.time[i] <= end);
  if (!idx.length) { const i = H.time.findIndex(t => t >= s); if (i >= 0) idx = [i]; }
  return idx;
}
const v = (ctx, k, i) => ctx.H[k]?.[i] ?? null;
function interp(ctx, k, when) {
  const s = when.slice(0, 13) + ':00'; const i = ctx.H.time.indexOf(s); if (i < 0) return null;
  const f = +when.slice(14, 16) / 60; const a = v(ctx, k, i), b = v(ctx, k, i + 1);
  return a == null ? null : b == null ? a : a + (b - a) * f;
}
const tOf = (ctx, i, frac = 0) => round15(addMin(ctx.H.time[i], Math.round(frac * 60)));
// Time a value crosses a threshold between two hours, rounded to 15 minutes.
function edge(ctx, key, i, j, thr) {
  const a = v(ctx, key, i), b = v(ctx, key, j);
  let f = 0.5; if (a != null && b != null && a !== b && thr != null) f = Math.max(0, Math.min(1, (thr - a) / (b - a)));
  return tOf(ctx, i, f * (j - i));
}
function levels(vals, thr) { return vals.map(x => x == null ? null : thr.filter(t => x >= t).length); }
// A label that lasts a single hour between two hours with the same other label is absorbed into them.
function smooth(lv) {
  const a = [...lv];
  if (a.length >= 4) for (let k = 1; k < a.length - 1; k++) if (a[k] !== a[k - 1] && a[k - 1] === a[k + 1]) a[k] = a[k - 1];
  if (a.length >= 5) { if (a[0] !== a[1] && a[1] === a[2]) a[0] = a[1]; const n = a.length; if (a[n - 1] !== a[n - 2] && a[n - 2] === a[n - 3]) a[n - 1] = a[n - 2]; }
  return a;
}
function runs(lv) { const r = []; lv.forEach((x, k) => { if (r.length && r[r.length - 1].lv === x) r[r.length - 1].to = k; else r.push({ lv: x, from: k, to: k }); }); return r; }
function shares(lv) { const c = {}; lv.forEach(x => { if (x != null) c[x] = (c[x] || 0) + 1; }); const n = lv.filter(x => x != null).length || 1; return Object.fromEntries(Object.entries(c).map(([k, x]) => [k, x / n])); }
// Verdict from the share of hours: 75% or more of one label: Yes / No; 40 to 75%: Mostly / Partly; less: Mixed.
function verdict(lv, isTarget) {
  const sh = shares(lv); const [top, share] = Object.entries(sh).sort((a, b) => b[1] - a[1])[0] || [null, 0];
  const yes = isTarget(+top);
  if (share >= 0.75) return yes ? 'Yes' : 'No';
  if (share >= 0.4) return yes ? 'Mostly yes' : 'Mostly not';
  return 'Mixed';
}
function spanText(a, b) { return `${fmtTime(a)} to ${fmtTime(b)}`; }
// Describes up to three runs: "Sunny from 12 pm to 3:15 pm, then partly sunny till 4 pm."
function describeRuns(ctx, idx, lv, names, key, thr, start, end) {
  const rs = runs(lv).filter(r => r.lv != null);
  const tStart = idx[0] != null && ctx.H.time[idx[0]] < start ? start : ctx.H.time[idx[0]];
  const parts = []; let prevEnd = null;
  rs.slice(0, 3).forEach((r, n) => {
    const a = n === 0 ? round15(tStart) : prevEnd;
    const nx = rs[n + 1];
    const b = nx ? edge(ctx, key, idx[r.to], idx[nx.from], thr[Math.max(r.lv, nx.lv) - 1]) : round15(end);
    prevEnd = b;
    parts.push(n === 0 ? `${cap(names[r.lv])} from ${spanText(a, b)}` : `then ${names[r.lv]} till ${fmtTime(b)}`);
  });
  return parts.join(', ') + '.';
}

// ---------- subject answers: { verdict, detail, reason } ----------
function rain(ctx, w, p, extra, s) {
  const idx = hoursIn(ctx, w.start, w.end); const pp = idx.map(i => v(ctx, 'precipitation_probability', i)); const pr = idx.map(i => v(ctx, 'precipitation', i)); const cape = idx.map(i => v(ctx, 'cape', i));
  const lv = smooth(levels(pp, [20, 40])); const maxpp = maxOf(pp) ?? 0;
  const likely = lv.map((x, k) => x === 2 ? k : -1).filter(k => k >= 0); const small = lv.map((x, k) => x === 1 ? k : -1).filter(k => k >= 0);
  const rh850 = mean(idx.map(i => v(ctx, 'relative_humidity_850hPa', i))); const night = idx.every(i => v(ctx, 'is_day', i) === 0);
  const um = p.target.umbrella; let verdict, detail = [], reason;
  const radar = (w.now || w.soon) && extra.radar;
  if (radar?.near && radar.near.km <= 10) {
    verdict = radar.near.km <= 2 ? (um ? 'Yes, take one.' : 'Yes, rain is showing on the radar right around you.') : (um ? 'Yes, take one.' : `Not right here, but radar shows rain about ${Math.max(1, Math.round(radar.near.km))} km to the ${compass8(radar.near.dir)}.`);
    if (radar.near.km > 2 && um) detail.push(`Radar shows rain about ${Math.round(radar.near.km)} km to the ${compass8(radar.near.dir)}.`);
  }
  if (likely.length) {
    const k0 = likely[0], k1 = likely[likely.length - 1];
    const a = k0 > 0 ? edge(ctx, 'precipitation_probability', idx[k0 - 1], idx[k0], 40) : round15(idx[k0] != null && ctx.H.time[idx[k0]] < w.start ? w.start : ctx.H.time[idx[k0]]);
    const b = k1 < idx.length - 1 ? edge(ctx, 'precipitation_probability', idx[k1], idx[k1 + 1], 40) : round15(addMin(ctx.H.time[idx[k1]], 60) > w.end ? w.end : addMin(ctx.H.time[idx[k1]], 60));
    const sel = likely.map(k => pr[k]); const mm = round(sum(sel), 1); const rate = maxOf(sel) ?? 0;
    const kind = rate > 7.5 ? 'heavy rain' : rate >= 2.5 ? 'moderate rain' : likely.length <= 3 ? 'showers' : 'light rain';
    verdict = verdict || (um ? 'Yes, take one.' : p.yesno ? 'Yes, likely.' : 'Rain is likely.');
    detail.push(`${cap(kind)} likely from ${spanText(a, b)} (${maxpp}%${mm >= 0.3 ? `, about ${mm} mm` : ''}).`);
    const tk = likely.filter(k => (cape[k] ?? 0) >= 1000);
    if (tk.length) { const best = tk.reduce((x, y) => (cape[y] > cape[x] ? y : x)); detail.push(`Thunder possible around ${fmtTime(tOf(ctx, idx[best]))}.`); }
    reason = tk.length ? (night ? 'Warm, moist and unstable air can keep storms going tonight.' : 'The day\'s heat is building storm clouds in warm, moist air.')
      : rh850 >= 80 ? 'Moist air through a deep layer, up to about 1.5 km, is feeding rain clouds.' : 'Thick, moist cloud is moving over.';
  } else if (small.length) {
    const kmax = small.reduce((x, y) => (pp[y] > pp[x] ? y : x));
    verdict = verdict || (um ? 'Probably not. A small one in the bag is enough.' : p.yesno ? 'Small chance.' : 'Mostly dry.');
    detail.push(`A small chance of ${(maxOf(pr) ?? 0) >= 2.5 ? 'a shower' : 'light rain'} around ${fmtTime(tOf(ctx, idx[kmax]))} (${pp[kmax]}%). Most of the time stays dry.`);
    reason = 'A few showers may form, but the air is not moist enough for steady rain.';
  } else {
    verdict = verdict || (um ? 'No need.' : p.yesno ? 'No.' : 'Dry.');
    detail.push(w.kind === 'point' ? `The rain chance stays under 20% around ${fmtTime(round15(w.at))}.` : p.target.when ? `No rain is expected in ${w.label || 'that time'}.` : `The rain chance stays under 20% from ${spanText(round15(w.start), round15(w.end))}.`);
    const low = mean(idx.map(i => v(ctx, 'cloud_cover_low', i)));
    reason = rh850 != null && rh850 < 50 ? 'Dry air higher up keeps rain clouds from forming.' : low != null && low < 30 ? 'The clouds are too thin and too few for rain.' : 'The clouds are not deep enough to give rain.';
  }
  return { verdict, detail: detail.join(' '), reason };
}

function sunLevels(ctx, idx) {
  return idx.map(i => {
    const pp = v(ctx, 'precipitation_probability', i) ?? 0, tot = v(ctx, 'cloud_cover', i), lo = v(ctx, 'cloud_cover_low', i) ?? 0, mid = v(ctx, 'cloud_cover_mid', i) ?? 0;
    if (tot == null) return null; if (pp >= 40) return 2;
    if (lo < 30 && mid < 30) return 0; // thin high cloud alone still counts as sunny ("hazy sun")
    return tot <= 30 ? 0 : tot <= 70 ? 1 : 2;
  });
}
function cloudReason(ctx, idx, night) {
  const lo = mean(idx.map(i => v(ctx, 'cloud_cover_low', i))) ?? 0, mid = mean(idx.map(i => v(ctx, 'cloud_cover_mid', i))) ?? 0, hi = mean(idx.map(i => v(ctx, 'cloud_cover_high', i))) ?? 0;
  if (lo < 25 && mid < 25 && hi < 25) return night ? 'Dry air keeps the sky clear.' : 'Dry air keeps the sky clear.';
  if (lo >= mid && lo >= hi && lo >= 30) return night ? 'Moist air near the ground keeps low cloud over the area.' : 'Low cloud from moist air near the ground is blocking the sun.';
  if (mid >= hi && mid >= 30) return 'A layer of middle-level cloud, about 3 to 6 km up, is spreading over.';
  return night ? 'Thin ice cloud high up veils the sky.' : 'Thin ice cloud high up only dims the sun.';
}
function sun(ctx, w, p) {
  let idx = hoursIn(ctx, w.start, w.end); const dayIdx = idx.filter(i => v(ctx, 'is_day', i) === 1);
  const night = dayIdx.length < idx.length / 2; if (!night) idx = dayIdx;
  const lv = smooth(sunLevels(ctx, idx));
  const hazy = !night && idx.some(i => (v(ctx, 'cloud_cover_low', i) ?? 0) < 30 && (v(ctx, 'cloud_cover_mid', i) ?? 0) < 30 && (v(ctx, 'cloud_cover_high', i) ?? 0) > 50);
  const names = night ? ['clear', 'partly cloudy', 'cloudy'] : [hazy ? 'hazy sun' : 'sunny', 'partly sunny', 'cloudy'];
  const target = p.target.sun === 'cloudy' ? x => x === 2 : x => x === 0;
  let vd = verdict(lv, target);
  if (!p.yesno) { const sh = shares(lv); const top = +Object.entries(sh).sort((a, b) => b[1] - a[1])[0][0]; vd = (sh[top] >= 0.75 ? '' : sh[top] >= 0.4 ? 'Mostly ' : 'A mix, ') + (sh[top] >= 0.4 ? names[top] : `${names[0]} and ${names[2]}`); vd = cap(vd.trim()); }
  const start = idx.length && ctx.H.time[idx[0]] > w.start ? ctx.H.time[idx[0]] : w.start;
  const end = idx.length && addMin(ctx.H.time[idx[idx.length - 1]], 60) < w.end ? addMin(ctx.H.time[idx[idx.length - 1]], 60) : w.end;
  const metric = idx.map(i => v(ctx, 'cloud_cover', i));
  let detail = describeRuns(ctx, idx, lv, names, 'cloud_cover', [31, 71], start, end);
  if (night && idx.length && w.word !== 'night' && !w.now) detail = 'It is dark then. ' + detail;
  const maxpp = maxOf(idx.map(i => v(ctx, 'precipitation_probability', i))) ?? 0;
  detail += maxpp < 20 ? ' No rain expected.' : maxpp >= 40 ? ` Rain is likely at times (${maxpp}%).` : ` A small chance of rain (${maxpp}%).`;
  void metric;
  return { verdict: vd + '.', detail, reason: cloudReason(ctx, idx, night) };
}

const HEATN = ['cold', 'cool', 'pleasant', 'warm', 'hot', 'very hot'];
const heatLv = fl => fl == null ? null : fl < 18 ? 0 : fl < 22 ? 1 : fl < 28 ? 2 : fl < 32 ? 3 : fl <= 35 ? 4 : 5;
function heat(ctx, w, p, extra, s, b) {
  const idx = hoursIn(ctx, w.start, w.end);
  const T = idx.map(i => v(ctx, 'temperature_2m', i)), AT = idx.map(i => v(ctx, 'apparent_temperature', i));
  const rep = w.kind === 'point' ? w.at : w.start;
  const tr = w.kind === 'point' ? interp(ctx, 'temperature_2m', w.at) : (w.now || w.soon) ? b.fc.current?.temperature_2m ?? T[0] : T[0];
  const fr = w.kind === 'point' ? interp(ctx, 'apparent_temperature', w.at) : (w.now || w.soon) ? b.fc.current?.apparent_temperature ?? AT[0] : AT[0];
  const kMax = T.reduce((x, y, k) => (y != null && (T[x] == null || y > T[x]) ? k : x), 0), kMin = T.reduce((x, y, k) => (y != null && (T[x] == null || y < T[x]) ? k : x), 0);
  const flMax = maxOf(AT), flMin = minOf(AT);
  const deg = x => `${fmtTemp(x, s)}°`;
  const repTxt = w.now || w.soon ? 'now' : `at ${fmtTime(round15(rep))}`;
  const longDay = idx.length >= 8 && idx.filter(i => v(ctx, 'is_day', i) === 1).length >= idx.length / 2;
  const band = HEATN[heatLv(longDay ? flMax : fr)];
  let vd;
  const tgt = p.target.heat;
  if (p.yesno && tgt === 'both') vd = flMin != null && flMin < 21 ? (flMin < 18 ? 'Sweater, a warm one.' : 'A light sweater.') : flMax >= 28 ? 'Fan.' : 'Neither really, it stays pleasant.';
  else if (p.yesno && tgt === 'cold') vd = flMin < 18 ? 'Yes, a warm layer.' : flMin < 21 ? 'Yes, a light one.' : 'No, it stays mild.';
  else if (p.yesno && tgt === 'hot') vd = flMax > 35 ? 'Yes, very hot.' : flMax >= 32 ? 'Yes, it\'s hot.' : flMax >= 28 ? 'Warm, but not very hot.' : `No, it's ${HEATN[heatLv(flMax)]}.`;
  else vd = cap(band) + ',';
  const detail = [];
  const lead = (p.yesno ? '' : '') + `${deg(tr)} ${repTxt}${fr != null && Math.abs(fr - tr) >= 1 ? `, feels like ${deg(fr)}` : ''}.`;
  detail.push(p.yesno ? cap(lead) : lead);
  const span = idx.length >= 3;
  const nightish = idx.filter(i => v(ctx, 'is_day', i) === 0).length > idx.length / 2;
  if (span && (tgt === 'cold' || nightish) && T[kMin] != null && T[kMin] < tr - 0.5) detail.push(`It drops to ${deg(T[kMin])} by ${fmtTime(tOf(ctx, idx[kMin]))}.`);
  else if (span && T[kMax] != null && T[kMax] > tr + 0.5) detail.push(`It peaks at ${deg(T[kMax])} around ${fmtTime(tOf(ctx, idx[kMax]))}${kMax < idx.length - 2 ? `, then eases` : ''}.`);
  // Compared with normal for the date
  const n = typicalFor(b.normals, w.start.slice(0, 10));
  if (n && span) {
    const d = nightish ? T[kMin] - n.tmin : T[kMax] - n.tmax;
    if (d != null && Math.abs(d) >= 3) detail.push(`That's about ${Math.round(Math.abs(d) * (s?.units?.temp === 'F' ? 1.8 : 1))}° ${d > 0 ? 'above' : 'below'} normal for this date.`);
  }
  const rh = idx.map(i => v(ctx, 'relative_humidity_2m', i));
  if (T.some((t, k) => (wetBulb(t, rh[k]) ?? 0) >= 27)) detail.push('It will feel muggy, as the air is both hot and humid.');
  const cc = mean(idx.map(i => v(ctx, 'cloud_cover', i))) ?? 50, ws = mean(idx.map(i => v(ctx, 'wind_speed_10m', i))) ?? 5;
  const reason = nightish ? (cc < 30 ? 'Clear skies let the ground lose heat fast.' : cc >= 70 ? 'Cloud cover holds in the day\'s warmth.' : 'Some cloud slows the night-time cooling.')
    : cc >= 70 ? 'Thick cloud keeps the sun off.' : ws >= 15 ? 'A steady breeze keeps it from heating up more.' : cc < 30 ? 'Clear sky and light wind let the sun heat the ground.' : 'Passing cloud takes the edge off the sun.';
  if (p.words.some(x => x === 'low' || x === 'lows') && T[kMin] != null) return { verdict: `Low of ${deg(T[kMin])} around ${fmtTime(tOf(ctx, idx[kMin]))}.`, detail: AT[kMin] != null && Math.abs(AT[kMin] - T[kMin]) >= 1 ? `It feels like ${deg(AT[kMin])} then.` : '', reason };
  if (!p.yesno) return { verdict: `${cap(band)}.`, detail: detail.join(' '), reason };
  return { verdict: vd, detail: detail.join(' '), reason };
}

const WINDN = ['calm', 'light', 'breezy', 'windy'];
function wind(ctx, w, p, extra, s) {
  const idx = hoursIn(ctx, w.start, w.end);
  const WS = idx.map(i => v(ctx, 'wind_speed_10m', i)), WD = idx.map(i => v(ctx, 'wind_direction_10m', i)), GU = idx.map(i => v(ctx, 'wind_gusts_10m', i)), PP = idx.map(i => v(ctx, 'precipitation_probability', i) ?? 0);
  const lv = smooth(levels(WS, [5, 15, 25]));
  const kMax = WS.reduce((x, y, k) => ((y ?? -1) > (WS[x] ?? -1) ? k : x), 0); const gMax = maxOf(GU) ?? 0; const kG = GU.indexOf(gMax);
  const u = windUnit(s), f = x => fmtWind(x, s);
  let vd; const detail = [];
  if (p.target.wind === 'kite') {
    const good = WS.map((x, k) => x != null && x >= 12 && x <= 32 && PP[k] < 40 && v(ctx, 'is_day', idx[k]) === 1);
    const ks = good.map((g, k) => g ? k : -1).filter(k => k >= 0);
    if (ks.length) {
      const a = tOf(ctx, idx[ks[0]]), b = tOf(ctx, idx[ks[ks.length - 1]], 1);
      vd = ks.length >= idx.length * 0.75 ? 'Yes.' : `Yes, from ${fmtTime(a)}.`;
      const lo = f(minOf(ks.map(k => WS[k]))), hi = f(maxOf(ks.map(k => WS[k])));
      detail.push(`Steady ${lo === hi ? 'about ' + lo : lo + ' to ' + hi} ${u} from the ${compass8(mean(ks.map(k => WD[k])))} from ${spanText(a, b)}${maxOf(ks.map(k => PP[k])) < 20 ? ', with no rain expected' : ''}.`);
    } else { vd = 'Not really.'; detail.push(`The wind stays ${maxOf(WS) < 12 ? `light, at most ${f(maxOf(WS))} ${u}` : 'gusty or wet'} then.`); }
  } else {
    vd = p.yesno ? verdict(lv, x => p.target.wind === 'calm' ? x <= 1 : x >= 2) + '.' : '';
    const startWS = WS[0];
    const name = WINDN[lv[kMax]] || 'light';
    if (!p.yesno) vd = cap(WINDN[Math.round(mean(lv.filter(x => x != null)))] || name) + '.';
    detail.push(startWS != null && WS[kMax] - startWS >= 5 ? `The wind picks up to ${f(WS[kMax])} ${u} from the ${compass8(WD[kMax])} around ${fmtTime(tOf(ctx, idx[kMax]))}.`
      : `About ${f(WS[kMax])} ${u} from the ${compass8(WD[kMax])}${idx.length > 2 ? ` at most, around ${fmtTime(tOf(ctx, idx[kMax]))}` : ''}.`);
  }
  if (gMax >= 40) detail.push(`Strong gusts near ${f(gMax)} ${u} around ${fmtTime(tOf(ctx, idx[kG]))}.`);
  else if (gMax >= 25) detail.push(`Gusts near ${f(gMax)} ${u}${kG >= 0 ? ` around ${fmtTime(tOf(ctx, idx[kG]))}` : ''}.`);
  const dayMax = v(ctx, 'is_day', idx[kMax]) === 1, ws850 = mean(idx.map(i => v(ctx, 'wind_speed_850hPa', i)));
  const reason = p.target.wind === 'kite' ? (maxOf(WS) < 12 ? 'Light wind near the ground on calm, settled days.' : 'Daytime heating keeps the breeze steady through the afternoon.') : !dayMax && ws850 != null && ws850 > 2 * (mean(WS) || 1) ? 'Stronger wind about 1.5 km up stays above the cool, still layer near the ground at night.'
    : (() => { const hh = +ctx.H.time[idx[kMax]].slice(11, 13); return hh >= 16 && hh <= 19; })() ? 'Wind often peaks in the late afternoon and early evening, after the ground has heated all day.' : dayMax ? 'The day\'s heating stirs the air and brings faster wind down to the ground.' : 'The ground cools at night, so the air near it settles.';
  return { verdict: vd, detail: detail.join(' '), reason };
}

const AQN = ['good', 'moderate', 'poor for sensitive people', 'unhealthy', 'very unhealthy'];
const aqLv = a => a == null ? null : a <= 50 ? 0 : a <= 100 ? 1 : a <= 150 ? 2 : a <= 200 ? 3 : 4;
function air(ctx, w, p, extra, s, b) {
  const aq = b.aq?.hourly; const nowAqi = b.waqi?.aqi != null && !isNaN(b.waqi.aqi) ? +b.waqi.aqi : b.aq?.current?.us_aqi ?? null;
  const src = b.waqi?.aqi != null ? `the ${b.waqi.name.split(',')[0]} monitor` : 'the air model';
  if (!aq?.time?.length || aq.time[aq.time.length - 1] < w.start) {
    return { verdict: 'I can only forecast air quality 2 days ahead.', detail: nowAqi != null ? `Right now it's ${AQN[aqLv(nowAqi)]}, AQI ${nowAqi} (${src}).` : '', reason: '', noData: true };
  }
  const s0 = w.start.slice(0, 13) + ':00';
  let ks = aq.time.map((t, k) => k).filter(k => aq.time[k] >= s0 && aq.time[k] <= w.end);
  if (!ks.length) ks = [aq.time.findIndex(t => t >= s0)].filter(k => k >= 0);
  const vals = ks.map(k => aq.us_aqi[k]);
  let rep = vals[0]; const repT = w.kind === 'point' ? w.at : w.start;
  if ((w.now || w.soon) && nowAqi != null) rep = nowAqi;
  const kB = vals.reduce((x, y, k) => (y != null && y < vals[x] ? k : x), 0), kW = vals.reduce((x, y, k) => (y != null && y > vals[x] ? k : x), 0);
  const cat = AQN[aqLv(rep)] || 'unknown';
  let vd;
  if (p.yesno || p.target.walk) vd = rep <= 50 ? 'Yes, the air is good.' : rep <= 100 ? 'Yes, it\'s fine for most people.' : rep <= 150 ? 'Fine for most, but not great for sensitive people.' : 'Better to stay indoors or wear a good mask.';
  else vd = `${cap(cat)}.`;
  const detail = [`AQI around ${rep} ${w.now || w.soon ? 'now' : `at ${fmtTime(round15(repT))}`}${(w.now || w.soon) && b.waqi ? ` (${src})` : ''}.`];
  if (ks.length >= 3 && vals[kW] - vals[kB] >= 15) detail.push(`It's best around ${fmtTime(aq.time[ks[kB]])}, near ${vals[kB]}, and worst around ${fmtTime(aq.time[ks[kW]])}, near ${vals[kW]}.`);
  // reason
  const i = ctx.H.time.indexOf(aq.time[ks[kW]]);
  const inv = i >= 0 && v(ctx, 'temperature_925hPa', i) != null && v(ctx, 'temperature_2m', i) != null && v(ctx, 'temperature_925hPa', i) > v(ctx, 'temperature_2m', i) - 1;
  const ws = i >= 0 ? v(ctx, 'wind_speed_10m', i) : null;
  const reason = inv && vals[kW] > 50 ? 'A warm layer a few hundred metres up keeps haze near the ground until the sun heats it.'
    : ws != null && ws >= 15 ? 'A steady breeze is mixing and clearing the air.' : vals[kW] > 100 ? 'Light wind lets smoke and dust build up near the ground.' : 'Enough mixing keeps pollution from building up.';
  return { verdict: vd, detail: detail.join(' '), reason };
}

const RHN = ['dry', 'comfortable', 'humid', 'very humid'];
function humidity(ctx, w, p, extra, s) {
  const idx = hoursIn(ctx, w.start, w.end);
  const RH = idx.map(i => round(v(ctx, 'relative_humidity_2m', i))), T = idx.map(i => v(ctx, 'temperature_2m', i)), TD = idx.map(i => v(ctx, 'dew_point_2m', i)), WS = idx.map(i => v(ctx, 'wind_speed_10m', i)), VIS = idx.map(i => v(ctx, 'visibility', i));
  const fogK = idx.map((i, k) => v(ctx, 'is_day', i) === 0 && T[k] != null && TD[k] != null && T[k] - TD[k] <= 1.5 && (WS[k] ?? 99) <= 7 || (VIS[k] != null && VIS[k] < 1000) ? k : -1).filter(k => k >= 0);
  const askFog = p.words.some(x => ['fog', 'foggy', 'mist', 'misty', 'visibility'].includes(x));
  const askDew = p.words.includes('dew');
  const detail = []; let vd;
  const lv = levels(RH, [40, 71, 86]); const rep = RH[0];
  const dewK0 = idx.findIndex((i, k) => v(ctx, 'is_day', i) === 0 && T[k] - TD[k] <= 2 && (v(ctx, 'cloud_cover', i) ?? 100) < 40);
  if (askDew && !askFog) {
    vd = dewK0 >= 0 ? `Yes, dew is likely after ${fmtTime(tOf(ctx, idx[dewK0]))}.` : 'Unlikely.';
    detail.push(dewK0 >= 0 ? `The air cools to within 2° of its dew point under a mostly clear sky.` : `The air stays ${maxOf(T.map((t, k) => TD[k] != null ? t - TD[k] : null)) > 3 ? 'well' : 'just'} above its dew point${mean(idx.map(i => v(ctx, 'cloud_cover', i))) >= 40 ? ', and cloud keeps the ground from cooling enough' : ''}.`);
  } else if (askFog) {
    vd = fogK.length ? (p.yesno ? 'Possible.' : 'Mist or fog is possible.') : (p.yesno ? 'Unlikely.' : 'No fog expected.');
    if (fogK.length) { const a = tOf(ctx, idx[fogK[0]]), b = tOf(ctx, idx[fogK[fogK.length - 1]], 1); detail.push(`Mist likely from ${spanText(a, b)}${fogK[fogK.length - 1] < idx.length - 1 ? `, lifting by ${fmtTime(addMin(b, 60))}` : ''}.`); const vmin = minOf(fogK.map(k => VIS[k])); if (vmin != null && vmin < 5000) detail.push(`Visibility may drop to about ${vmin < 1000 ? Math.round(vmin / 100) * 100 + ' m' : round(vmin / 1000, 1) + ' km'}.`); }
    else detail.push(`The air stays ${maxOf(T.map((t, k) => TD[k] != null ? t - TD[k] : null)) > 3 ? 'well above' : 'just above'} its dew point, with humidity up to ${maxOf(RH)}%.`);
  } else {
    vd = p.yesno ? (verdict(lv, x => x >= 2) + '.') : `${cap(RHN[lv[0]] || 'comfortable')}.`;
    const kMax = RH.reduce((x, y, k) => (y > RH[x] ? k : x), 0), kMin = RH.reduce((x, y, k) => (y < RH[x] ? k : x), 0);
    if (idx.length >= 3 && RH[kMax] - RH[kMin] >= 12) {
      const first = kMin > kMax ? [kMax, kMin, 'falls'] : [kMin, kMax, 'rises'];
      detail.push(`Humidity ${first[2]} from ${RH[first[0]]}% at ${fmtTime(tOf(ctx, idx[first[0]]))} to ${RH[first[1]]}% by ${fmtTime(tOf(ctx, idx[first[1]]))}.`);
    } else detail.push(`Humidity about ${rep}% ${w.now || w.soon ? 'now' : `at ${fmtTime(round15(w.kind === 'point' ? w.at : w.start))}`}.`);
    if (fogK.length) detail.push(`Mist possible around ${fmtTime(tOf(ctx, idx[fogK[0]]))}.`);
  }
  const dewK = idx.findIndex((i, k) => v(ctx, 'is_day', i) === 0 && T[k] - TD[k] <= 2 && (v(ctx, 'cloud_cover', i) ?? 100) < 40);
  if (dewK >= 0 && !fogK.length && !askDew) detail.push(`Dew likely on plants and cars after ${fmtTime(tOf(ctx, idx[dewK]))}.`);
  const nightish = idx.filter(i => v(ctx, 'is_day', i) === 0).length > idx.length / 2;
  const reason = askDew && !askFog ? (dewK0 >= 0 ? 'Clear skies let leaves and car roofs cool below the air around them.' : '') : fogK.length ? 'The air is close to its dew point with almost no wind.' : nightish ? 'The air cools toward its dew point at night, so humidity climbs.' : 'The day\'s heating mixes drier air down and lowers humidity.';
  return { verdict: vd, detail: detail.join(' '), reason };
}

function clothes(ctx, w, p, extra, s) {
  let idx = hoursIn(ctx, w.start, w.end).filter(i => { const hh = +ctx.H.time[i].slice(11, 13); return hh >= 6 && hh <= 19; });
  if (!idx.length) return { verdict: 'Not at night.', detail: 'Clothes dry slowly after dark as the air cools and gets damper.', reason: '' };
  const pp = idx.map(i => v(ctx, 'precipitation_probability', i) ?? 0), rh = idx.map(i => v(ctx, 'relative_humidity_2m', i) ?? 80), ws = idx.map(i => v(ctx, 'wind_speed_10m', i) ?? 0), cc = idx.map(i => v(ctx, 'cloud_cover', i) ?? 50);
  const lv = idx.map((_, k) => pp[k] >= 40 ? 2 : pp[k] < 20 && rh[k] < 75 ? 0 : 1);
  const firstBad = lv.indexOf(2); const goodK = lv.map((x, k) => x === 0 ? k : -1).filter(k => k >= 0);
  let vd; const detail = [];
  if (firstBad === 0) { vd = 'No.'; detail.push(`Rain is likely from ${fmtTime(tOf(ctx, idx[0]))} (${pp[0]}%).`); }
  else if (firstBad > 0) {
    const lastGood = firstBad - 1; const by = edge(ctx, 'precipitation_probability', idx[lastGood], idx[firstBad], 40);
    vd = goodK.length ? `Yes, till ${fmtTime(addMin(by, -30))}.` : 'Only for a short while.';
    detail.push(`Bring them in by ${fmtTime(by)}, as rain is likely from ${fmtTime(tOf(ctx, idx[firstBad]))} (${pp[firstBad]}%).`);
  } else if (goodK.length >= lv.length * 0.6) { vd = 'Yes.'; detail.push(`Humidity stays under ${Math.ceil(maxOf(goodK.map(k => rh[k])) / 5) * 5}%${maxOf(ws) >= 8 ? ' with a light breeze' : ''}, and no rain is expected till ${fmtTime(tOf(ctx, idx[idx.length - 1], 1))}.`); }
  else { vd = 'Slowly.'; detail.push(`Humidity stays around ${Math.round(mean(rh))}%${mean(ws) < 6 ? ' with little wind' : ''}, so clothes will take longer.`); }
  const reason = mean(rh) < 60 && mean(cc) < 50 ? 'Dry air and sunshine help water evaporate quickly.' : mean(rh) >= 75 ? 'Damp air slows the drying.' : 'Some cloud and moderate humidity slow it a little.';
  return { verdict: vd, detail: detail.join(' '), reason };
}

function garden(ctx, w, p, extra, s, b) {
  const date = w.kind === 'days' ? w.days[0] : (w.start > w.end ? w.end : w.start).slice(0, 10);
  const zones = p.where.zone ? [p.where.zone] : ['terrace', 'ground'];
  const plans = zones.map(z => ({ z, pl: gardenPlan(ctx, date, z, s) })).filter(x => x.pl);
  if (!plans.length) return { verdict: 'I don\'t have the garden data for that day.', detail: '', reason: '', noData: true };
  const zn = z => z === 'terrace' ? 'terrace' : 'front bed';
  if (p.target.cover) {
    const rows = plans.map(({ z, pl }) => { const r = pl.timeline.find(e => /rain/.test(e.title)); return { z, warn: r?.warn, r }; });
    const any = rows.find(x => x.warn);
    return { verdict: any ? 'Yes, for the ' + rows.filter(x => x.warn).map(x => zn(x.z)).join(' and ') + '.' : 'Not needed.',
      detail: rows.map(x => x.r ? `${cap(zn(x.z))}: ${x.r.title} around ${fmtTime(x.r.time)}.` : `${cap(zn(x.z))}: no rain likely.`).join(' '),
      reason: zones.includes('terrace') ? 'The roof keeps rain off the terrace unless wind blows it in from an open side.' : '' };
  }
  if (plans.length === 1) {
    const { z, pl } = plans[0];
    const vd = p.yesno ? (pl.step > 0 ? `Yes, ${pl.advice.toLowerCase()}` : pl.advice === 'Skip watering' ? 'No, skip watering' : 'Only lightly') + '.' : `${pl.advice} for the ${zn(z)}${date === w.start.slice(0, 10) ? '' : ' that day'}.`;
    const items = pl.timeline.filter(e => !extra.now || date !== extra.now.slice(0, 10) || (e.endTime || e.time) >= extra.now.slice(0, 13)).slice(0, 2).map(e => `${cap(e.endTime ? `${fmtTime(e.time)} to ${fmtTime(e.endTime)}` : fmtTime(e.time))}: ${e.title}.`);
    return { verdict: vd, detail: items.join(' '), reason: pl.why };
  }
  const t = plans.find(x => x.z === 'terrace')?.pl, g = plans.find(x => x.z === 'ground')?.pl;
  const vd = p.yesno ? ((t?.step || g?.step) ? 'Yes.' : 'Not much needed.') : 'Here is the garden plan.';
  return { verdict: vd, detail: `Terrace: ${t?.advice.toLowerCase()}. Front bed: ${g?.advice.toLowerCase()}.`, reason: t && g ? `${t.why}${g.dry != null ? ` The front bed dries by about ${g.dry} mm${g.rainEff > 0.5 ? `, with about ${g.rainEff} mm of rain that counts` : ''}.` : ''}` : (t || g).why };
}

function general(ctx, w, p, extra, s) {
  let idx = hoursIn(ctx, w.start, w.end); const dayIdx = idx.filter(i => v(ctx, 'is_day', i) === 1); const night = dayIdx.length < idx.length / 2;
  const slv = sunLevels(ctx, night ? idx : dayIdx); const sh = shares(slv); const top = +(Object.entries(sh).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 1);
  const names = night ? ['clear', 'partly cloudy', 'cloudy'] : ['sunny', 'partly sunny', 'cloudy'];
  const T = idx.map(i => v(ctx, 'temperature_2m', i)); const kMin = T.indexOf(minOf(T)), kMax = T.indexOf(maxOf(T));
  const band = HEATN[heatLv(maxOf(idx.map(i => v(ctx, 'apparent_temperature', i))))];
  const vd = `${sh[top] >= 0.75 ? '' : 'Mostly '}${names[top]} and ${band}.`;
  const d = idx.length >= 3 && T[kMax] - T[kMin] >= 1 ? (kMin < kMax ? `${fmtTemp(T[kMin], s)}° at ${fmtTime(tOf(ctx, idx[kMin]))} to ${fmtTemp(T[kMax], s)}° around ${fmtTime(tOf(ctx, idx[kMax]))}.` : `${fmtTemp(T[kMax], s)}° at ${fmtTime(tOf(ctx, idx[kMax]))}, dropping to ${fmtTemp(T[kMin], s)}° by ${fmtTime(tOf(ctx, idx[kMin]))}.`) : `About ${fmtTemp(T[0], s)}°.`;
  const r = rain(ctx, w, { ...p, yesno: false, target: { ...p.target, umbrella: false } }, extra, s);
  const pp = maxOf(idx.map(i => v(ctx, 'precipitation_probability', i))) ?? 0;
  const rl = pp < 20 ? 'No rain expected.' : r.detail.split('. ')[0].replace(/\.$/, '') + '.';
  return { verdict: cap(vd), detail: `${d} ${rl}`, reason: '' };
}

const BUILDERS = { rain, sun, heat, wind, air, humidity, garden, clothes, general };

// ---------- the full answer ----------
// b: data bundle for the place (forecast, air, normals). extra: { radar, placeNote }
export function answerQuestion(p, b, s, extra = {}) {
  const ctx = b.ctx; const w = p.when; const out = { paras: [], log: null };
  const now = extra.now;
  const subj = p.subjects.length ? p.subjects : ['general'];
  const lastFc = ctx.H.time[ctx.H.time.length - 1];
  if (w.kind === 'typical' || (w.day && w.day > lastFc.slice(0, 10)) || (w.kind === 'span' && w.start > lastFc)) {
    const date = (w.day || w.start).slice(0, 10); const n = typicalFor(b.normals, date);
    out.paras.push(n ? `${fmtDay(date)} is beyond the 16-day forecast, so this is what's typical then: ${fmtTemp(n.tmin, s)}° to ${fmtTemp(n.tmax, s)}°, with rain on about ${Math.round(n.rainDays * 100)}% of days${n.rh != null ? ` and humidity around ${n.rh}%` : ''}.` : `${fmtDay(date)} is beyond the 16-day forecast, and the typical figures for that date are not loaded yet.`);
    if (!n) out.log = 'no data';
    return out;
  }
  if (w.kind === 'days') {
    for (const sj of subj) {
      const lines = w.days.filter(d => d <= lastFc.slice(0, 10)).map(d => {
        const ww = { kind: 'span', start: d === now.slice(0, 10) ? now : at(d, 6), end: at(d, 22), day: d };
        const r = BUILDERS[sj](ctx, ww, p, extra, s, b);
        if (r.noData) out.log = 'no data';
        return `${d === now.slice(0, 10) ? 'Today' : d === dayAdd(now.slice(0, 10), 1) ? 'Tomorrow' : fmtDay(d)}: ${r.verdict} ${r.detail.split(/(?<=\.) /)[0]}`.trim();
      });
      out.paras.push(lines.join('\n'));
    }
    return out;
  }
  for (const sj of subj) {
    const r = BUILDERS[sj](ctx, w, p, extra, s, b);
    if (r.noData) out.log = 'no data';
    out.paras.push([r.verdict, r.detail, r.reason].filter(Boolean).join(' ').replace(/\s+/g, ' ').replace(/,\./g, '.'));
  }
  return out;
}

export const FALLBACK = 'I didn\'t catch what you want to know. I can tell you about sun, rain, heat, wind, air, humidity or the garden, for any time in the next 16 days. Try: Will it rain at 6?';
export const CHIPS = ['Rain today', 'Sun this afternoon', 'Tonight\'s low', 'Water the garden?'];
export { DAYS, MONTHS };
