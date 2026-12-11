/**
 * Web Push client (MovieFlix website) - PWA notifications for new releases
 * and new episodes of series you watch.
 *
 * Contract:
 *  - feature detect first: the panel asks isWebPushSupported(); on the
 *    Capacitor APK/TV shell this returns false (those builds use the inert
 *    FCM path in web/android, never a service worker - ERR-28 rule);
 *  - Notification.requestPermission() is called ONLY from enablePush(), which
 *    is wired to an explicit toggle tap (notifications panel). Nothing here
 *    runs or prompts at boot;
 *  - subscribe with the server VAPID public key (GET /api/push/public-key),
 *    then POST the subscription with the anonymous installId;
 *  - unsubscribe is the reverse (server first, browser second), idempotent;
 *  - the service worker (public/sw.js) shows the notification and opens the
 *    target title on click. The app handles the resulting /?open=<id> URL.
 *
 * No third-party scripts, no external hosts: every request resolves through
 * config.getApiBase() and stays same-origin in production.
 */
import { getApiBase, IS_NATIVE_APP } from './config.js';
import { getInstallId, reportApiError } from './telemetry.js';

const STATUS_TIMEOUT_MS = 8000;
const KEY_TIMEOUT_MS = 8000;

let cachedPublicKey = '';

/** Feature detection only - never prompts, never throws. */
export function isWebPushSupported() {
  if (typeof window === 'undefined') return false;
  if (IS_NATIVE_APP) return false;
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return false;
    if (typeof window.isSecureContext === 'boolean' && !window.isSecureContext) return false;
    return true;
  } catch (e) {
    return false;
  }
}

/** True only inside the packaged Android app (FCM path, not web push). */
export function isNativeShell() {
  return Boolean(IS_NATIVE_APP);
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function apiUrl(path) {
  const base = getApiBase();
  return `${base || ''}${path}`;
}

async function apiFetch(path, options = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs || 10000) : null;
  try {
    const response = await fetch(apiUrl(path), {
      method: options.method || 'GET',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller ? controller.signal : undefined
    });
    let data = null;
    try {
      data = await response.json();
    } catch (e) {
      data = null;
    }
    return { ok: response.ok, status: response.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: e && e.message ? e.message : 'network' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The SW is registered by sw-register.js for PROD web builds only. */
async function getReadyRegistration() {
  try {
    if (typeof navigator.serviceWorker.getRegistration !== 'function') return null;
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing && existing.active) return existing;
    // Wait for activation, but never hang the toggle on a registration that
    // will not happen (dev server / native shell / blocked storage).
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 6000));
    return await Promise.race([navigator.serviceWorker.ready, timeout]);
  } catch (e) {
    return null;
  }
}

export async function getServerPublicKey() {
  if (cachedPublicKey) return cachedPublicKey;
  const response = await apiFetch('/api/push/public-key', { timeoutMs: KEY_TIMEOUT_MS });
  if (!response.ok || !response.data || typeof response.data.publicKey !== 'string' || response.data.publicKey.length < 40) {
    return '';
  }
  cachedPublicKey = response.data.publicKey;
  return cachedPublicKey;
}

async function getBrowserSubscription() {
  const registration = await getReadyRegistration();
  if (!registration) return null;
  try {
    return await registration.pushManager.getSubscription();
  } catch (e) {
    return null;
  }
}

/** Counts only (the server intentionally never exposes endpoints). */
export async function getPushServerStatus() {
  const response = await apiFetch('/api/push/status', { timeoutMs: STATUS_TIMEOUT_MS });
  if (!response.ok || !response.data) return null;
  return response.data;
}

/**
 * Full state for the panel's status line. Read-only: safe on mount.
 * `count` is the number of subscribed installs known to the server, or null
 * when the endpoint is unreachable.
 */
export async function getPushState() {
  const supported = isWebPushSupported();
  if (!supported) {
    return {
      supported: false,
      native: isNativeShell(),
      permission: typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
      subscribed: false,
      count: null
    };
  }
  let permission = 'default';
  try {
    permission = Notification.permission;
  } catch (e) {
    permission = 'default';
  }
  const subscription = await getBrowserSubscription();
  const server = subscription ? await getPushServerStatus() : null;
  return {
    supported: true,
    native: false,
    permission,
    subscribed: Boolean(subscription),
    endpoint: subscription ? subscription.endpoint : '',
    count: server && typeof server.subscriptions === 'number' ? server.subscriptions : null,
    quietHours: server ? server.quietHours : null,
    maxPerDay: server ? server.maxPerDay : null
  };
}

/**
 * Explicit user action: request permission (only here), subscribe, register
 * with the server. Returns { ok } or { ok:false, reason } for panel copy.
 * Reasons: native | unsupported | denied | dismissed | no-service-worker |
 *          no-server-key | subscribe-failed | server
 */
export async function enablePush() {
  if (!isWebPushSupported()) {
    return { ok: false, reason: isNativeShell() ? 'native' : 'unsupported' };
  }

  let permission = 'default';
  try {
    permission = Notification.permission;
  } catch (e) {
    return { ok: false, reason: 'unsupported' };
  }
  if (permission === 'denied') return { ok: false, reason: 'denied' };
  if (permission !== 'granted') {
    try {
      permission = await Notification.requestPermission();
    } catch (e) {
      return { ok: false, reason: 'dismissed' };
    }
  }
  if (permission !== 'granted') return { ok: false, reason: 'dismissed' };

  const registration = await getReadyRegistration();
  if (!registration) return { ok: false, reason: 'no-service-worker' };

  const publicKey = await getServerPublicKey();
  if (!publicKey) return { ok: false, reason: 'no-server-key' };

  let subscription = null;
  try {
    subscription = await registration.pushManager.getSubscription();
  } catch (e) {
    subscription = null;
  }
  if (!subscription) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey)
      });
    } catch (e) {
      return { ok: false, reason: 'subscribe-failed', detail: e && e.message ? e.message : 'subscribe failed' };
    }
  }

  const response = await apiFetch('/api/push/subscribe', {
    method: 'POST',
    body: {
      installId: getInstallId(),
      subscription: subscription.toJSON(),
      platform: 'web'
    }
  });
  if (!response.ok) {
    reportApiError('/api/push/subscribe', response.status || 0, 'POST');
    return { ok: false, reason: 'server', status: response.status };
  }
  return {
    ok: true,
    count: response.data && typeof response.data.count === 'number' ? response.data.count : null,
    quietHours: null
  };
}

/** Turn notifications off for this install: server first, then browser. */
export async function disablePush() {
  if (!isWebPushSupported()) return { ok: true, reason: 'unsupported' };
  const subscription = await getBrowserSubscription();
  const response = await apiFetch('/api/push/unsubscribe', {
    method: 'POST',
    body: {
      installId: getInstallId(),
      endpoint: subscription ? subscription.endpoint : ''
    }
  });
  if (!response.ok && response.status !== 0) {
    reportApiError('/api/push/unsubscribe', response.status, 'POST');
  }
  if (subscription) {
    try {
      await subscription.unsubscribe();
    } catch (e) {
      // The server record is already gone; the browser may still hold a dead
      // endpoint until the next successful unsubscribe.
    }
  }
  return { ok: response.ok || response.status === 0, status: response.status };
}

/**
 * Deep-link helper for a notification click: public/sw.js opens
 * /?open=<id>&se=&ep=; App.jsx consumes the same query. Kept here so a future
 * caller that wants the intent without touching App can read it.
 */
export function readOpenIntent() {
  try {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('open') || '';
    if (!id) return null;
    const se = Number(params.get('se')) || 0;
    const ep = Number(params.get('ep')) || 0;
    return { mediaId: id, se: se > 0 ? se : 0, ep: ep > 0 ? ep : 0 };
  } catch (e) {
    return null;
  }
}
