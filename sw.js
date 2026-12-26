/* Reel service worker.
   The app's own files are served from one complete, versioned set: an update replaces all of them or none.
   VERSION must change with every release, or installed copies never see it: run `node tools/bump-sw.js` before committing. */
const VERSION = 'reel-d2345fe78d';
const SHELL_CACHE = VERSION + '-shell';
// Posters and API answers outlive updates.
const IMG_CACHE = 'reel-img';
const API_CACHE = 'reel-api';
const IMG_MAX = 600;
const API_MAX = 800;
const SLOW = 5000; // a stalled connection gets this long before the saved answer is used

const SHELL = [
  'index.html', 'styles.css', 'manifest.webmanifest',
  'config.js', 'seed.js', 'data.js', 'ui-kit.js', 'detail.js', 'detail.css', 'stats.js', 'stats.css', 'person.js', 'person.css', 'app.js',
];
const ICONS = ['icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const fresh = (u) => new Request(u, { cache: 'reload' });
    try {
      const cache = await caches.open(SHELL_CACHE);
      // One missing file = no update; the installed version keeps running. ?v= gets past copies kept by the host's own cache.
      await Promise.all(SHELL.map(async (u) => {
        const res = await fetch(fresh(u + '?v=' + VERSION));
        if (!res.ok) throw new Error(u + ' ' + res.status);
        await cache.put(u, res);
      }));
      await Promise.all(ICONS.map((u) => cache.add(fresh(u)).catch(() => {})));
    } catch (e) {
      await caches.delete(SHELL_CACHE);
      throw e;
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keep = [SHELL_CACHE, IMG_CACHE, API_CACHE];
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('reel-') && !keep.includes(k)).map((k) => caches.delete(k)));
    } catch (e) { /* ignore */ }
    await self.clients.claim();
  })());
});

async function trim(cache, max) {
  const keys = await cache.keys(); // insertion order: oldest first
  await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((k) => cache.delete(k)));
}
function save(event, cache, req, res, max) {
  if (cache && res.ok && !/season%2F/i.test(req.url || req)) event.waitUntil(cache.put(req, res.clone()).then(() => trim(cache, max)).catch(() => {}));
}
const open = (name) => caches.open(name).catch(() => null);

async function appFile(req) {
  const cache = await open(SHELL_CACHE);
  const hit = cache && await cache.match(req.mode === 'navigate' ? 'index.html' : req, { ignoreSearch: true });
  return hit || fetch(req);
}

async function image(event, req) {
  const cache = await open(IMG_CACHE);
  const hit = cache && await cache.match(req.url);
  if (hit) return hit;
  let res;
  // Asked for with CORS so a failed download is recognisable and never saved as if it were the poster.
  try { res = await fetch(req.url, { mode: 'cors', credentials: 'omit' }); } catch (e) { return fetch(req); }
  save(event, cache, req.url, res, IMG_MAX);
  return res;
}

// (Answers with whole seasons in them are large and needed only once: not kept.)
async function api(event, req) {
  const cache = await open(API_CACHE);
  const net = fetch(req).then((res) => { save(event, cache, req, res, API_MAX); return res; });
  const hit = cache && await cache.match(req);
  if (!hit) return net;
  return Promise.race([net.then((res) => (res.status >= 500 ? hit : res), () => hit), new Promise((r) => setTimeout(() => r(hit), SLOW))]);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === 'https://image.tmdb.org') event.respondWith(image(event, req));
  else if (url.origin === 'https://api.themoviedb.org' || url.origin === 'https://www.omdbapi.com') event.respondWith(api(event, req));
  else if (url.origin === self.location.origin) event.respondWith(appFile(req));
  // Everything else, GitHub sync above all, goes straight to the network.
});
