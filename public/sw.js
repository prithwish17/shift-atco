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

// The opaque receipt belongs to just this delivery. No login session is needed.
async function recordReceipt(token, opened) {
  if (!token) return;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch('/api/supabase/rest/v1/rpc/record_push_receipt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, opened }),
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok || response.status < 500) return;
    } catch {
      // Reporting must never prevent display or opening the app.
    }
  }
}

function notificationUrl(path) {
  try {
    const url = new URL(path || '/', self.location.origin);
    if (url.origin === self.location.origin) return url.href;
  } catch { /* Use the home page. */ }
  return self.location.origin + '/';
}

self.addEventListener('push', (event) => {
  let data;
  try {
    data = event.data?.json() || {};
  } catch {
    data = { body: event.data?.text() || '' };
  }
  event.waitUntil((async () => {
    await self.registration.showNotification(data.title || 'Atcora Notification', {
      body: data.body || '',
      icon: '/web-app-manifest-192x192.png',
      badge: '/favicon-96x96.png',
      data: { url: notificationUrl(data.url), receipt: data.receipt },
      tag: data.tag || undefined,
    });
    await recordReceipt(data.receipt, false);
  })());
});

// The browser replaced or dropped this device's subscription. Everything sent to
// the old address is lost, so register the new one now rather than at next open.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const old = event.oldSubscription;
    let fresh = event.newSubscription;
    if (!fresh) {
      let key = old?.options?.applicationServerKey;
      try {
        const response = await fetch('/api/functions/send-notification', { signal: AbortSignal.timeout(8000) });
        if (response.ok) key = (await response.json()).publicKey || key;
      } catch { /* Use the key this device already had. */ }
      if (key) {
        fresh = await self.registration.pushManager
          .subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => null);
      }
    }
    const before = old?.toJSON();
    const after = fresh?.toJSON();
    if (before?.keys?.auth && after?.keys?.auth) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await fetch('/api/supabase/rest/v1/rpc/rotate_push_subscription', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              old_endpoint: before.endpoint,
              old_auth: before.keys.auth,
              new_endpoint: after.endpoint,
              new_p256dh: after.keys.p256dh,
              new_auth: after.keys.auth,
            }),
            signal: AbortSignal.timeout(8000),
          });
          if (response.ok || response.status < 500) break;
        } catch { /* Retried here, then again when the app is next opened. */ }
      }
    }
    // Some browsers do not say what the old subscription was. An open app can
    // register the new one with its login; a closed one does so when opened.
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    windows.forEach((client) => client.postMessage({ type: 'PUSH_RECONNECT' }));
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, receipt } = event.notification.data || {};
  const destination = notificationUrl(url);
  const openApp = async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = windows.find(c => new URL(c.url).origin === self.location.origin);
    if (client) {
      const navigated = await client.navigate(destination).catch(() => null);
      if (navigated) return navigated.focus();
    }
    return self.clients.openWindow(destination);
  };
  event.waitUntil(Promise.all([openApp(), recordReceipt(receipt, true)]));
});
