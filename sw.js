// Service worker: keeps the app shell available offline. Weather data is cached by the app itself.
const V = 'wx-v12';
const SHELL = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css',
  'js/app.js', 'js/util.js', 'js/api.js', 'js/rules.js', 'js/ring.js', 'js/map.js', 'js/state.js', 'js/notify.js', 'js/native.js', 'js/today.js',
  'js/detail.js', 'js/analyse.js', 'js/garden.js', 'js/explore.js', 'js/settings.js', 'js/slide.js', 'js/search.js', 'js/storm.js', 'js/trip.js', 'js/city.js', 'js/theme.js', 'js/icons.js', 'js/back.js', 'js/swipe.js', 'js/chat.js', 'js/chatrules.js', 'data/coast.json', 'icons/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin === location.origin) { // app files: network first so updates arrive, cache when offline
    e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(V).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
  } else if (u.host === 'fonts.googleapis.com' || u.host === 'fonts.gstatic.com') {
    e.respondWith(caches.match(e.request).then(m => m || fetch(e.request).then(r => { const cp = r.clone(); caches.open(V).then(c => c.put(e.request, cp)); return r; })));
  }
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(cs => cs.length ? cs[0].focus() : self.clients.openWindow('./')));
});
