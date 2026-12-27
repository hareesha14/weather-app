// Local notifications. They work while the app is open (or tracking).
// Chrome on Android cannot wake a web app from the background on a schedule we control.
import { state } from './state.js';
import { fmtTime } from './util.js';

const SENT = 'wx.sent.v1';
function sentSet() { try { return new Set(JSON.parse(localStorage.getItem(SENT)) || []); } catch { return new Set(); } }
function remember(k) { const s = [...sentSet(), k].slice(-200); localStorage.setItem(SENT, JSON.stringify(s)); }

export async function askPermission() {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  return await Notification.requestPermission();
}

export async function notify(key, title, body) {
  if (!state.settings.notify || !('Notification' in window) || Notification.permission !== 'granted') return false;
  if (sentSet().has(key)) return false;
  remember(key);
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', tag: key });
    else new Notification(title, { body, icon: 'icons/icon-192.png' });
    return true;
  } catch { return false; }
}

// Alert on warning-level events within the next 3 hours.
export function alertFromTimeline(events, date) {
  const soon = events.filter(e => e.warn);
  for (const e of soon.slice(0, 2)) {
    notify(`${date}.${e.kind}.${e.time}`, `${fmtTime(e.time)}: ${e.title}`, e.why);
  }
}
