// The chat screen: ask a question in your own words, get an answer from the forecast already in the app.
// Opens from the small "Ask" tab at the base of the map on Today. Understanding the question needs no
// internet; a named place ("rain in Mysuru tomorrow?") needs one look-up. Questions it can't answer are
// saved on this phone (Settings, "Questions the chat couldn't answer") so new words can be added later.
import { state, loadBundle } from './state.js';
import * as api from './api.js';
import { esc, h, localNowIso, fmtTime, distKm } from './util.js';
import { parseQuestion, mergeFollowUp, answerQuestion, FALLBACK, CHIPS, DEFAULT_RANGES } from './chatrules.js';
import { icon } from './icons.js';
import { pushBack } from './back.js';
import { swipeDown } from './swipe.js';

const LOG = 'wx.chatlog.v1', MSGS = 'wx.chat.v1';
const loadJ = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch { return d; } };
const saveJ = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
export const chatLog = () => loadJ(LOG, []);
export const setChatLog = a => saveJ(LOG, a);
function logQuestion(q, found, why) { const a = chatLog(); a.unshift({ q, at: Date.now(), found, why }); setChatLog(a.slice(0, 200)); }

let el = null, unBack = null, last = null, busy = false;
const ranges = () => ({ ...DEFAULT_RANGES, ...(state.settings.chatRanges || {}) });

export function openChat() {
  if (el) return;
  el = h('div', { class: 'chat' });
  el.innerHTML = `<div class="chatbg"></div><div class="chatbox" role="dialog" aria-label="Ask about the weather">
    <div class="chathead"><div class="handle"></div><div class="chtop"><div><div class="chtitle">Ask about the weather</div><div class="small chsub" id="c-sub"></div></div><button class="chclose" id="c-close" aria-label="Close">${icon('close')}</button></div></div>
    <div class="chmsgs" id="c-msgs"></div>
    <div class="chchips" id="c-chips"></div>
    <form class="chinput" id="c-form" autocomplete="off"><input type="text" id="c-q" placeholder="Will it rain at 6?" enterkeyhint="send" autocomplete="off" autocapitalize="sentences"><button type="submit" class="chsend" aria-label="Ask">${icon('send')}</button></form>
  </div>`;
  document.body.append(el);
  const box = el.querySelector('.chatbox');
  requestAnimationFrame(() => el.classList.add('on'));
  el.querySelector('.chatbg').onclick = () => closeChat();
  el.querySelector('#c-close').onclick = () => closeChat();
  swipeDown(box, { scroller: el.querySelector('#c-msgs'), grip: el.querySelector('.chathead'), onClose: () => closeChat() });
  unBack = pushBack(() => closeChat(true));
  el.querySelector('#c-form').onsubmit = e => { e.preventDefault(); const i = el.querySelector('#c-q'); const q = i.value.trim(); if (q) { i.value = ''; ask(q); } };
  // Keep the box above the phone's keyboard
  const vv = window.visualViewport;
  const fit = () => { if (!el) return; const kb = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0; box.style.bottom = kb + 'px'; scrollEnd(); };
  vv?.addEventListener('resize', fit); el._unfit = () => vv?.removeEventListener('resize', fit);
  renderHead(); renderMsgs(); renderChips();
}

export function closeChat(fromBack = false) {
  if (!el) return;
  if (!fromBack) unBack?.();
  unBack = null; el._unfit?.();
  const e = el; el = null;
  e.classList.remove('on'); setTimeout(() => e.remove(), 250);
}

function renderHead() {
  const n = chatLog().length; const h0 = state.settings.home;
  el.querySelector('#c-sub').innerHTML = `${esc(h0 ? 'For ' + h0.name + ' unless you name a place' : '')}${n ? ` · <button class="chlog nodrag" id="c-log">${n} question${n === 1 ? '' : 's'} I couldn't answer</button>` : ''}`;
  el.querySelector('#c-log')?.addEventListener('click', async () => { closeChat(); const { go } = await import('./app.js'); go('settings'); setTimeout(() => document.getElementById('s-chatlog')?.scrollIntoView({ behavior: 'smooth' }), 150); });
}
function renderChips() {
  el.querySelector('#c-chips').innerHTML = CHIPS.map(c => `<button class="chip nodrag">${esc(c)}</button>`).join('');
  el.querySelectorAll('#c-chips .chip').forEach(b => b.onclick = () => ask(b.textContent));
}
function bubble(m) {
  if (m.me) return `<div class="msg me">${esc(m.text)}</div>`;
  const paras = m.text.split('\n\n').map(p => {
    const lines = p.split('\n');
    if (lines.length > 1) return `<p>${lines.map(l => { const k = l.indexOf(': '); return k > 0 && k < 14 ? `<b>${esc(l.slice(0, k))}:</b>${esc(l.slice(k + 1))}` : esc(l); }).join('<br>')}</p>`;
    const k = p.search(/[.!?](\s|$)/); return k > 0 ? `<p><b>${esc(p.slice(0, k + 1))}</b>${esc(p.slice(k + 1))}</p>` : `<p>${esc(p)}</p>`;
  }).join('');
  return `<div class="msg bot">${m.where ? `<div class="mwhere">${esc(m.where)}</div>` : ''}${paras}${m.note ? `<div class="mnote">${esc(m.note)}</div>` : ''}</div>`;
}
function renderMsgs() {
  const msgs = loadJ(MSGS, []);
  const box = el.querySelector('#c-msgs');
  box.innerHTML = msgs.length ? msgs.map(bubble).join('') : `<div class="msg bot"><p><b>Ask me about the weather in your own words.</b> Sun, rain, heat, wind, air, humidity or the garden, for any time in the next 16 days.</p><p class="muted small">For example: Umbrella needed today? Fan or sweater tonight? Rain in Mysuru tomorrow?</p></div>`;
  scrollEnd();
}
const scrollEnd = () => { const b = el?.querySelector('#c-msgs'); if (b) b.scrollTop = b.scrollHeight; };
function push(m) { const a = loadJ(MSGS, []); a.push(m); saveJ(MSGS, a.slice(-40)); if (el) { const box = el.querySelector('#c-msgs'); if (a.length === 1) box.innerHTML = ''; box.insertAdjacentHTML('beforeend', bubble(m)); scrollEnd(); } }

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

async function ask(q) {
  if (busy) return; busy = true;
  push({ me: true, text: q });
  const wait = h('div', { class: 'msg bot wait' }, '…'); el?.querySelector('#c-msgs').append(wait); scrollEnd();
  try { push(await answer(q)); }
  catch (e) { console.error(e); push({ text: 'Something went wrong reading the forecast. Try again in a moment.' }); }
  finally { wait.remove(); busy = false; if (el) renderHead(); }
}

async function answer(q) {
  const homeB = state.homeB || state.here;
  if (!homeB) return { text: 'The forecast hasn\'t loaded yet. Check the connection, then ask again.' };
  const sunsetOf = d => { const k = homeB.ctx.D.time.indexOf(d); return k >= 0 ? homeB.ctx.D.sunset?.[k] : null; };
  const now0 = localNowIso(homeB.fc.utc_offset_seconds ?? 19800);
  let p = parseQuestion(q, now0, ranges(), sunsetOf);
  p = mergeFollowUp(p, last);
  if (!p.subjects.length) {
    logQuestion(q, 'nothing', 'no subject');
    return { text: FALLBACK };
  }
  last = p;
  // Where
  let b = homeB, where = '', note = '';
  if (p.subjects.includes('garden')) b = state.homeB || homeB;
  else if (p.where.kind === 'here' && state.here) { b = state.here; if (distKm(b.lat, b.lon, homeB.lat, homeB.lon) > 2) where = `Where you are, ${b.name}`; }
  else if (p.where.kind === 'name') {
    try {
      const r = await withTimeout(api.searchPlaces(p.where.name), 10000);
      const top = r?.[0];
      if (!top) throw new Error('none');
      const label = [top.name, top.admin1].filter(Boolean).join(', ');
      b = await withTimeout(loadBundle(top.latitude, top.longitude, label), 20000);
      where = `For ${label}`;
    } catch (e) {
      logQuestion(q, p.subjects.join(', '), 'place not found');
      note = e.message === 'none' ? `I couldn't find "${p.where.name}", so this is for home.` : `I couldn't look up "${p.where.name}" just now (it needs internet), so this is for home.`;
      b = homeB;
    }
  }
  const now = localNowIso(b.fc.utc_offset_seconds ?? 19800);
  if (now !== now0) p = { ...p, when: parseQuestion(p.followUp ? last.raw : q, now, ranges(), sunsetOf).when };
  // Radar for rain right now or soon
  let radar = null;
  if (p.subjects.includes('rain') && (p.when.now || p.when.soon)) {
    try { const { radarNear } = await import('./map.js'); radar = await withTimeout(radarNear(b.lat, b.lon, 10), 7000); } catch { radar = null; }
  }
  const a = answerQuestion(p, b, state.settings, { now, radar });
  if (a.log) logQuestion(q, p.subjects.join(', '), a.log);
  const age = Date.now() - (b.fc.fetchedAt || Date.now());
  if (age > 3 * 3600e3 || b.fc.stale) note = (note ? note + ' ' : '') + `This uses data from ${fmtTime(new Date(b.fc.fetchedAt + (b.fc.utc_offset_seconds ?? 19800) * 1000))}, the last time the app could update.`;
  return { text: a.paras.join('\n\n'), where, note };
}
