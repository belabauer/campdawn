// campdawn service worker (generated at build time from src/sw-template.js).
// Stores every app file at install so the app opens with no network.
// Elevation and map tiles of offline areas live in IndexedDB, not here.
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `campdawn-app-${VERSION}`;

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache. GitHub Pages lets index.html be cached for
  // 10 minutes; an old index.html stored with new assets would point at files no longer there.
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('campdawn-app-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // USGS data and tiles go straight to the network
  if (req.mode === 'navigate') {
    const index = new URL('index.html', self.registration.scope).href;
    event.respondWith(caches.match(index, { ignoreVary: true }).then((r) => r || fetch(req)));
    return;
  }
  // ignoreVary: servers may send "Vary: Origin", and module scripts are requested with an Origin header
  // that the install-time requests did not have.
  event.respondWith(caches.match(req, { ignoreSearch: true, ignoreVary: true }).then((r) => r || fetch(req)));
});
