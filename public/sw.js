// Service Worker for ATCORA PWA — caching, update lifecycle, and push notifications
//
// React checks /version.json for deployments. Bump the cache namespace
// only for changes to the offline strategy.
const CACHE_VERSION = 'atcora-v5';
const APP_SHELL = ['/', '/index.html'];

// ──── Install: pre-cache app shell, skip waiting immediately if told to ────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

// ──── Activate: purge old app caches, claim clients ────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('atcora-') && k !== CACHE_VERSION).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

// ──── Message: allow app to tell a waiting worker to take over ────
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// ──── Fetch ────
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET, API calls, and Supabase traffic
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname === '/version.json') return;
  if (url.pathname.startsWith('/api/') || url.origin.includes('supabase')) return;
  // The guide video is streamed with range requests; caching it would store
  // megabytes and break seeking. Leave /demo/ files to the browser.
  if (url.pathname.startsWith('/demo/')) return;

  // ── Navigation requests → ALWAYS network-first ──
  // This guarantees the browser gets the latest index.html (with fresh asset hashes)
  // after every deploy.  Offline fallback serves the last cached copy.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then((res) => {
          if (res.ok && !res.redirected && res.headers.get('content-type')?.includes('text/html')) {
            const clone = res.clone();
            event.waitUntil(caches.open(CACHE_VERSION).then((c) => c.put('/index.html', clone)).catch(() => {}));
          }
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // ── Hashed Vite assets (/assets/*) → cache-first (immutable) ──
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((res) => {
            if (res.status !== 200 || res.redirected || res.headers.get('content-type')?.includes('text/html')) return res;
            const clone = res.clone();
            event.waitUntil(caches.open(CACHE_VERSION).then((c) => c.put(request, clone)).catch(() => {}));
            return res;
          })
      )
    );
    return;
  }

  // Other static resources (icons, fonts, manifest): revalidate the resource's
  // own key. Never let a redirected asset or SPA fallback replace the shell.
  const refresh = fetch(request).then(async (res) => {
    if (res.ok && res.status === 200 && !res.redirected && !res.headers.get('content-type')?.includes('text/html')) {
      const clone = res.clone();
      await caches.open(CACHE_VERSION).then((c) => c.put(request, clone)).catch(() => {});
    }
    return res;
  });
  event.waitUntil(refresh.catch(() => {}));
  event.respondWith(caches.match(request).then((cached) => cached || refresh));
});

// ──── Push Notifications ────
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'Atcora Notification', body: event.data?.text() || '' };
  }

  const title = data.title || 'Atcora Notification';
  const options = {
    body: data.body || '',
    icon: '/web-app-manifest-192x192.png',
    badge: '/favicon-96x96.png',
    data: { url: data.url || '/' },
    tag: data.tag || undefined,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if (client.url.includes(self.location.origin) && 'focus' in client) {
            client.navigate(url);
            return client.focus();
          }
        }
        return self.clients.openWindow(url);
      })
  );
});
