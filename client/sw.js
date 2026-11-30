/* Ash Tasks service worker. Generated into dist/client/sw.js at build time
   (vite.config.ts fills in the version and the precache list).

   · Precaches the app shell: the HTML, scripts, styles, fonts and icons, so the
     app opens offline and repeat visits are instant.
   · Pages: network first (so updates arrive), falling back to the cached shell.
   · Hashed assets: cache first (their names change when their content does).
   · The API is never cached here: data belongs to the app's own cache and the
     server, so a stale answer can never masquerade as a fresh one.
   Later phases add push notifications and notification actions. */
const VERSION = '__VERSION__';
const CACHE = `ash-tasks-${VERSION}`;
const PRECACHE = __PRECACHE__;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('ash-tasks-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz' || url.pathname === '/sw.js') return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) (await caches.open(CACHE)).put('/index.html', res.clone());
        return res;
      } catch {
        return (await caches.match('/index.html')) ?? Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const hit = await caches.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && url.pathname.startsWith('/assets/')) (await caches.open(CACHE)).put(req, res.clone());
    return res;
  })());
});
