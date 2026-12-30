/* MovieFlix service worker - offline app shell for the website only.
 *
 * Deployment rules (read before editing):
 * - Navigation is NETWORK-FIRST. After a web deploy the browser must receive
 *   the new index.html (its /assets/* hashes changed too). A cached
 *   index.html is only ever served when the network fails.
 * - /assets/* are content-hashed by Vite, so CACHE-FIRST is safe and it also
 *   protects an already-open tab from the ERR-3 stale-chunk reload loop: the
 *   old chunk names it still asks for remain in the runtime cache.
 * - /api/* is NEVER intercepted or cached: catalog, posters, streams,
 *   subtitles, OTA and telemetry always go straight to the network.
 * - Bump VERSION when a non-hashed shell file changes (/intro.js,
 *   /theme-boot.js, /fonts/local-fonts.css, icons). Install then re-fetches
 *   the shell; without a bump those files stay as first installed.
 * - Registered by web/src/sw-register.js for PROD web builds only. The
 *   Capacitor APK/TV WebViews skip registration completely (ERR-28: a stale
 *   service worker must never serve an old bundle to the native app).
 */
'use strict';

const VERSION = 'movieflix-v2';
const SHELL_CACHE = VERSION + '-shell';
const ASSET_CACHE = VERSION + '-assets';
const OWN_CACHE_PREFIX = 'movieflix-';
const CURRENT_CACHES = [SHELL_CACHE, ASSET_CACHE];

const OFFLINE_URL = '/offline.html';

/* Files fetched at install, so the shell is complete before the first
 * controlled reload. Hashed build output is intentionally NOT here - it is
 * cached at runtime by /assets/ requests. */
const SHELL_URLS = [
  '/',
  '/index.html',
  OFFLINE_URL,
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-192.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/icon.svg',
  '/icons/icon-monochrome.svg',
  '/intro.js',
  '/theme-boot.js',
  '/fonts/local-fonts.css',
];

const SHELL_PATHS = new Set(SHELL_URLS);

/* A bounded runtime cache: old deploys keep their chunks for open tabs, but
 * the cache cannot grow without limit on a frequently rebuilt site. */
const MAX_ASSET_ENTRIES = 120;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll(SHELL_URLS);
      // Take over immediately so the first page view can finish the shell.
      // The registration script never reloads on controllerchange.
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.indexOf(OWN_CACHE_PREFIX) === 0 && CURRENT_CACHES.indexOf(key) === -1)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }

  // Cross-origin traffic (custom/fallback API hosts, poster CDNs), the API,
  // APK/IPK downloads, and promo kit are never cached or rewritten.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0) return;
  if (
    url.pathname.indexOf('/download') === 0 ||
    url.pathname === '/promo' ||
    url.pathname.indexOf('/promo/') === 0 ||
    /\.(apk|ipk)$/i.test(url.pathname)
  ) return;

  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (url.pathname.indexOf('/assets/') === 0) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
    return;
  }

  if (url.pathname.indexOf('/fonts/') === 0) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
    return;
  }

  if (SHELL_PATHS.has(url.pathname) || url.pathname.indexOf('/icons/') === 0) {
    event.respondWith(cacheFirst(request, SHELL_CACHE));
  }
});

/* Always ask the network first. Online navigations are never answered from
 * cache; if the network fails, answer with the cached shell (the app renders
 * and shows its own connection state) and only then the offline page. */
async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request);
    if (response && (response.ok || response.type === 'opaqueredirect')) return response;
  } catch (err) {
    /* Offline, DNS failure or a network reset: fall through to the cache. */
  }

  const shell = await caches.match('/index.html', { ignoreSearch: true });
  if (shell) return shell;

  const offline = await caches.match(OFFLINE_URL, { ignoreSearch: true });
  if (offline) return offline;

  return new Response(
    '<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>MovieFlix - Offline</title></head><body><h1>You are offline</h1><p>MovieFlix needs a connection to stream. Reconnect and reload this page.</p></body></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

/* Hashed assets and icons: answer from cache, fetch and store on a miss. */
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && response.ok) {
    try {
      await cache.put(request, response.clone());
      await trimCache(cache);
    } catch (err) {
      /* Quota or Vary: * responses are best-effort only. */
    }
  }
  return response;
}

async function trimCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_ASSET_ENTRIES) return;
  const excess = keys.length - MAX_ASSET_ENTRIES;
  for (let i = 0; i < excess; i += 1) {
    await cache.delete(keys[i]);
  }
}

/* ===========================================================================
 * Web Push notifications (new releases / new episodes).
 *
 * These handlers are additive: the install/activate/fetch strategy above is
 * untouched, so push support can never change how the app shell is cached.
 * The server (server/push.js) sends an aes128gcm-encrypted JSON body:
 *   { title, body, url, tag, icon, badge, kind, mediaId }
 * and `url` is a same-origin path such as "/?open=mb_123" which App.jsx uses
 * to open the target title after the click.
 * ========================================================================= */

const DEFAULT_NOTIFICATION_ICON = '/icons/icon-192.png';
const DEFAULT_NOTIFICATION_BADGE = '/icons/icon-monochrome.svg';

function readPushPayload(event) {
  if (!event.data) return null;
  try {
    return event.data.json();
  } catch (err) {
    try {
      const text = event.data.text();
      return text ? { body: String(text).slice(0, 300) } : null;
    } catch (err2) {
      return null;
    }
  }
}

/* Only same-origin app routes are opened from a notification. Anything else
 * (an injected absolute URL, a javascript: scheme) falls back to the home page. */
function safeNotificationUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || '/'), self.location.origin);
    if (url.origin !== self.location.origin) return '/';
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '/';
    return url.pathname + url.search + url.hash;
  } catch (err) {
    return '/';
  }
}

self.addEventListener('push', (event) => {
  const payload = readPushPayload(event) || {};
  const title = String(payload.title || 'MovieFlix').slice(0, 80);
  const targetPath = safeNotificationUrl(payload.url);
  const options = {
    body: String(payload.body || 'Something new is waiting on MovieFlix.').slice(0, 300),
    icon: payload.icon || DEFAULT_NOTIFICATION_ICON,
    badge: payload.badge || DEFAULT_NOTIFICATION_BADGE,
    tag: String(payload.tag || 'movieflix').slice(0, 100),
    renotify: false,
    data: {
      url: targetPath,
      kind: payload.kind || 'title',
      mediaId: payload.mediaId || null
    }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetPath = safeNotificationUrl(data.url);
  const targetUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        let clientOrigin = '';
        try {
          clientOrigin = new URL(client.url).origin;
        } catch (err) {
          clientOrigin = '';
        }
        if (clientOrigin !== self.location.origin) continue;
        try {
          await client.focus();
        } catch (err) {
          /* focus can fail for a backgrounded/browser-restricted window */
        }
        // Navigate the existing tab to the target title instead of opening a
        // duplicate. WindowClient.navigate() is not on old engines - then a
        // plain focus of the target tab is the best available behaviour.
        if (typeof client.navigate === 'function') {
          try {
            await client.navigate(targetUrl);
          } catch (err) {
            /* keep the focused window as-is */
          }
        }
        return;
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});

