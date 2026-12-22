/* Reel service worker */
const VERSION = 'reel-v6';
const SHELL_CACHE = VERSION + '-shell';
const IMG_CACHE = VERSION + '-img';
const API_CACHE = VERSION + '-api';
const IMG_MAX = 600;
const API_MAX = 800;

const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'config.js', 'seed.js', 'data.js', 'ui-kit.js', 'detail.js', 'detail.css', 'stats.js', 'stats.css', 'person.js', 'person.css', 'app.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(SHELL_CACHE);
      // Per-file so one missing file never fails the install.
      await Promise.all(SHELL.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    } catch (e) { /* ignore */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keep = [SHELL_CACHE, IMG_CACHE, API_CACHE];
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !keep.includes(k)).map((k) => caches.delete(k)));
    } catch (e) { /* ignore */ }
    await self.clients.claim();
  })());
});

async function trim(cacheName, max) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys(); // insertion order: oldest first
    if (keys.length > max) {
      await Promise.all(keys.slice(0, keys.length - max).map((k) => cache.delete(k)));
    }
  } catch (e) { /* ignore */ }
}

async function staleWhileRevalidate(event, req) {
  let cache;
  try { cache = await caches.open(SHELL_CACHE); } catch (e) { return fetch(req); }
  let cached;
  try {
    cached = await cache.match(req, { ignoreSearch: true });
    // Navigations fall back to the cached index.html
    if (!cached && req.mode === 'navigate') cached = await cache.match('index.html') || await cache.match('./');
  } catch (e) { /* ignore */ }
  const network = fetch(req).then((res) => {
    if (res && res.ok && res.type === 'basic') {
      const copy = res.clone();
      cache.put(req, copy).catch(() => {});
    }
    return res;
  });
  if (cached) {
    event.waitUntil(network.catch(() => {}));
    return cached;
  }
  return network;
}

async function cacheFirst(event, req) {
  try {
    const cache = await caches.open(IMG_CACHE);
    const cached = await cache.match(req);
    if (cached) return cached;
    const res = await fetch(req);
    // Opaque (no-cors) image responses are status 0 but still usable.
    if (res && (res.ok || res.type === 'opaque')) {
      cache.put(req, res.clone()).then(() => trim(IMG_CACHE, IMG_MAX)).catch(() => {});
    }
    return res;
  } catch (e) {
    return fetch(req);
  }
}

async function networkFirst(event, req) {
  let cache = null;
  try { cache = await caches.open(API_CACHE); } catch (e) { /* ignore */ }
  try {
    const res = await fetch(req);
    if (cache && res && res.ok) {
      const copy = res.clone();
      event.waitUntil(cache.put(req, copy).then(() => trim(API_CACHE, API_MAX)).catch(() => {}));
    }
    return res;
  } catch (err) {
    if (cache) {
      try { const cached = await cache.match(req); if (cached) return cached; } catch (e) { /* ignore */ }
    }
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  // Never cache GitHub (sync reads/writes must always hit the network).
  if (url.hostname === 'api.github.com' || url.hostname.endsWith('githubusercontent.com')) return;

  if (url.origin === 'https://image.tmdb.org') {
    event.respondWith(cacheFirst(event, req).catch(() => fetch(req)));
    return;
  }
  if (url.origin === 'https://api.themoviedb.org' || url.origin === 'https://www.omdbapi.com') {
    event.respondWith(networkFirst(event, req));
    return;
  }
  if (url.origin === self.location.origin) {
    event.respondWith(staleWhileRevalidate(event, req).catch(() => fetch(req)));
  }
  // Everything else: default browser handling.
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});
