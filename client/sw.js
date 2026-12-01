/* Ash Tasks service worker. Generated into dist/client/sw.js at build time
   (vite.config.ts fills in the version and the precache list).

   · Precaches the app shell: the HTML, scripts, styles, fonts and icons, so the
     app opens offline and repeat visits are instant.
   · Pages: network first (so updates arrive), falling back to the cached shell.
   · Hashed assets: cache first (their names change when their content does).
   · The API is never cached here: data belongs to the app's own cache and the
     server, so a stale answer can never masquerade as a fresh one.
   · Push: shows the notification (its tag replaces an earlier copy, so a retry
     never shows twice), opens the right page when tapped, and handles its
     buttons (Done, Snooze) by asking the server. A subscription the browser
     replaces is sent to the server again. */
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

// ── push notifications ────────────────────────────────────────────────────

self.addEventListener('push', (event) => {
  let msg = { title: 'Ash Tasks', body: '', tag: 'ash', url: '/', id: 0, actions: false };
  try { msg = { ...msg, ...event.data.json() }; } catch { /* an empty push: show the generic one */ }
  event.waitUntil(self.registration.showNotification(msg.title, {
    body: msg.body,
    tag: msg.tag,
    renotify: false,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: msg.url, id: msg.id },
    actions: msg.actions ? [{ action: 'done', title: 'Done' }, { action: 'snooze', title: 'In an hour' }] : [],
  }));
});

const ask = (id, body) => fetch(`/api/notifications/${id}/act`, {
  method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-ash-tasks': '1' }, body: JSON.stringify(body),
});

self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  const { url = '/', id = 0 } = n.data || {};
  n.close();
  if (event.action === 'done' && id) { event.waitUntil(ask(id, { action: 'done' }).catch(() => undefined)); return; }
  if (event.action === 'snooze' && id) { event.waitUntil(ask(id, { action: 'snooze', minutes: 60 }).catch(() => undefined)); return; }
  event.waitUntil((async () => {
    if (id) fetch('/api/notifications/read', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-ash-tasks': '1' }, body: JSON.stringify({ ids: [id] }) }).catch(() => undefined);
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find((c) => new URL(c.url).origin === self.location.origin);
    if (open) { await open.focus(); if ('navigate' in open) await open.navigate(url); return; }
    await self.clients.openWindow(url);
  })());
});

// the browser replaced the subscription (keys rotated): tell the server, so pushes keep arriving
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const sub = event.newSubscription || await self.registration.pushManager.subscribe(event.oldSubscription ? event.oldSubscription.options : undefined).catch(() => null);
    if (!sub) return;
    const j = sub.toJSON();
    await fetch('/api/push/subscriptions', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-ash-tasks': '1' }, body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys }) }).catch(() => undefined);
  })());
});
