// Shell caching: index.html is network-first (instant frontend updates), other shell files cache-first. API is never cached.
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg'];
const CACHE = 'ocgw-v44';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/')) return; // never cache API
  if (e.request.method !== 'GET') return;
  if (url.pathname === '/' || url.pathname === '/index.html') {
    // network-first: always prefer the freshest shell, fall back to cache offline
    e.respondWith(
      fetch(e.request).then((r) => {
        if (r.ok) {
          const clone = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, clone));
        }
        return r;
      }).catch(() => caches.match(e.request))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
      if (r.ok && SHELL.includes(url.pathname)) {
        const clone = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, clone));
      }
      return r;
    }))
  );
});

// ---- web push: execution terminal / blocked events (gateway pushFeed) ----
// tag=<node:sid> keeps one notification per session; renotify makes every replacement alert again.
// NOTE: no visibility-based suppression — iOS PWA visibilityState is unreliable (often stays
// 'visible' in background), which silently swallowed every notification. Always show; iOS
// will render the banner per the user's notification style settings.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = JSON.parse(e.data ? e.data.text() : '{}'); } catch {}
  e.waitUntil((async () => {
    try { await fetch('/api/push/receipt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: Date.now(), sid: d.sid || '' }) }); } catch {} // delivery telemetry: proves the push event reached this device's SW (gateway logs it, no auth by design)
    if (!self.Notification || Notification.permission !== 'granted') return;
    try {
      await self.registration.showNotification(d.title || '任务通知', {
        body: d.body || '',
        tag: `${d.nodeID || ''}:${d.sid || ''}`,
        renotify: true,
        data: d,
      });
    } catch { // Safari may reject renotify/tag options — retry with the plainest form rather than lose the notification
      await self.registration.showNotification(d.title || '任务通知', { body: d.body || '' });
    }
  })());
});
self.addEventListener('notificationclick', (e) => { // v1: just bring the PWA up (deep-link to the session is v1.1)
  e.notification.close();
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (all.length) return all[0].focus();
    return clients.openWindow('/');
  })());
});
// pushsubscriptionchange (iOS rotating the endpoint) is intentionally not handled in v1:
// the SW has no auth token to re-report with; the user toggles 推送通知 off/on to re-subscribe.
