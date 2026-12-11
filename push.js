/**
 * Push notifications - Web Push (VAPID) today, FCM token storage for the
 * Android app once the owner supplies Firebase.
 *
 * What this module owns:
 *  - VAPID keypair: generated ONCE and appended to server/.env (gitignored).
 *    GET /api/push/public-key exposes only the public half.
 *  - Subscription store: server/cache/push-subs.json (runtime, gitignored,
 *    atomic tmp+rename writes). One subscription per anonymous installId.
 *  - Routes: GET /api/push/public-key, POST /api/push/subscribe,
 *    POST /api/push/unsubscribe, GET /api/push/status, POST /api/push/fcm-token.
 *  - Triggers: afterCatalogRefresh() diffs the MovieBox catalog snapshot and
 *    queues "new title" notifications; afterSeriesSeasons() / the periodic
 *    watched-series check queue "new episode" notifications for installs that
 *    played that series in the last 60 days (server/logs/activity-*.jsonl).
 *  - Delivery: quiet hours (default 22:00-08:00 IST, env-configurable), hard
 *    per-install per-day cap, dedupe per install per title/episode, dead
 *    subscription pruning on 404/410, retry x3 on transient send errors.
 *
 * Transport is implemented with Node's built-in crypto only: no `web-push`
 * dependency was available, so this file carries the full RFC 8291/8188
 * aes128gcm body encryption and the ES256 VAPID JWT. Every send is
 * asynchronous and fire-and-forget from the ingestion path; a push problem can
 * never slow down or fail a catalog refresh.
 *
 * Environment (see server/.env.example):
 *   VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT  (auto-generated)
 *   PUSH_QUIET_START=22:00  PUSH_QUIET_END=08:00  PUSH_QUIET_TZ_OFFSET=+05:30
 *   PUSH_MAX_PER_DAY=3
 *   PUSH_ENV_FILE / PUSH_STORE_FILE / ACTIVITY_DIR  (overrides, testing/sandbox)
 *   PUSH_ALLOW_INSECURE_ENDPOINTS=1  (loopback http endpoints for tests only)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Never derive these from the request: the store, the .env file and the
// activity log live on the server's own disk.
const ENV_FILE = process.env.PUSH_ENV_FILE || path.join(__dirname, '.env');
const CACHE_DIR = process.env.CACHE_DIR || path.join(__dirname, 'cache');
const STORE_FILE = process.env.PUSH_STORE_FILE || path.join(CACHE_DIR, 'push-subs.json');
const ACTIVITY_DIR = process.env.ACTIVITY_DIR || path.join(__dirname, 'logs');

// Subscriptions are push-service endpoints (FCM/Mozilla/WNS) and the store is
// a bounded runtime file; both caps keep a hostile client from growing it.
const MAX_SUBSCRIPTIONS = 200;
const MAX_FCM_TOKENS = 200;
const MAX_PENDING = 500;
const MAX_PENDING_PER_INSTALL = 8;
const MAX_SEND_ATTEMPTS = 3;
const MAX_SEEN_PER_INSTALL = 400;
const SEEN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;      // dedupe memory
const NOTIFICATION_TTL_MS = 24 * 60 * 60 * 1000;         // stale queued news is dropped
const MAX_NEW_TITLES_PER_CYCLE = 8;
const MAX_SERIES_PER_CYCLE = 8;
const SERIES_CHECK_MS = 30 * 60 * 1000;                  // watched-series episode check
const SERIES_RECHECK_MS = 6 * 60 * 60 * 1000;            // do not re-ask earlier than this
const ACTIVITY_LOOKBACK_DAYS = 60;
const INSTALL_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const MAX_PER_DAY = Math.max(1, Math.min(20, parseInt(process.env.PUSH_MAX_PER_DAY || '3', 10) || 3));

const VAPID_SUBJECT = String(process.env.VAPID_SUBJECT || 'mailto:push@vikyflix.uk').slice(0, 200);
const ALLOW_INSECURE = process.env.PUSH_ALLOW_INSECURE_ENDPOINTS === '1';

function parseClock(raw, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw || '').trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return fallback;
  return h * 60 + min;
}

function parseOffset(raw) {
  const fallback = 5 * 60 + 30;                          // IST
  const m = /^([+-])(\d{1,2}):(\d{2})$/.exec(String(raw || '').trim());
  if (!m) return fallback;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (h > 14 || min > 59) return fallback;
  return (m[1] === '-' ? -1 : 1) * (h * 60 + min);
}

const QUIET_START_MIN = parseClock(process.env.PUSH_QUIET_START, 22 * 60);
const QUIET_END_MIN = parseClock(process.env.PUSH_QUIET_END, 8 * 60);
const TZ_OFFSET_MIN = parseOffset(process.env.PUSH_QUIET_TZ_OFFSET || '+05:30');

const fmtClock = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const fmtOffset = (minutes) => {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const nowIso = () => new Date().toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isValidPublicRaw(buf) {
  if (!Buffer.isBuffer(buf) || buf.length !== 65 || buf[0] !== 0x04) return false;
  try {
    crypto.createPublicKey({ key: rawPublicToJwk(buf), format: 'jwk' });
    return true;
  } catch (e) {
    return false;
  }
}

function rawPublicToJwk(raw) {
  return {
    kty: 'EC',
    crv: 'P-256',
    x: raw.slice(1, 33).toString('base64url'),
    y: raw.slice(33, 65).toString('base64url')
  };
}

function publicRawFromKey(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
}

function decodeBase64Url(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || !/^[A-Za-z0-9_-]+={0,2}$/.test(raw)) return null;
  try {
    const buf = Buffer.from(raw, 'base64url');
    return buf.length ? buf : null;
  } catch (e) {
    return null;
  }
}

// Push-provider style hosts only. The subscription endpoint becomes an
// outbound POST target for this server, so an endpoint aimed at the LAN or
// loopback would turn us into a request proxy (SSRF). Loopback http is allowed
// ONLY for the sandbox test flag.
function isPrivatePushHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '0.0.0.0' || host === '::' || host === '::1') return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  const m = /^172\.(\d{1,3})\./.exec(host);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return true;
  }
  // IPv6 link-local / unique-local / loopback
  if (/^f[cd][0-9a-f]{2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) return true;
  return false;
}

/**
 * Validate a browser PushSubscription JSON body. Returns
 * { subscription } or { error, code } - the route must not 500 on bad input.
 */
function validateSubscription(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'subscription object required', code: 400 };
  const endpointRaw = String(raw.endpoint || '').trim();
  if (endpointRaw.length < 12 || endpointRaw.length > 1000) return { error: 'endpoint length is not valid', code: 400 };

  let endpoint;
  try {
    endpoint = new URL(endpointRaw);
  } catch (e) {
    return { error: 'endpoint is not a URL', code: 400 };
  }
  if (endpoint.username || endpoint.password) return { error: 'endpoint must not carry credentials', code: 400 };
  if (endpoint.hash) return { error: 'endpoint must not carry a fragment', code: 400 };

  const insecureTest = ALLOW_INSECURE && (endpoint.hostname === '127.0.0.1' || endpoint.hostname === 'localhost');
  if (endpoint.protocol === 'https:') {
    if (isPrivatePushHost(endpoint.hostname)) return { error: 'endpoint host is not public', code: 400 };
    if (endpoint.port && endpoint.port !== '443') return { error: 'endpoint port is not valid', code: 400 };
  } else if (insecureTest && endpoint.protocol === 'http:') {
    if (endpoint.port !== '80' && !endpoint.port) return { error: 'test endpoint needs an explicit port', code: 400 };
  } else {
    return { error: 'endpoint must be https', code: 400 };
  }

  const keys = raw.keys && typeof raw.keys === 'object' ? raw.keys : null;
  if (!keys) return { error: 'subscription keys required', code: 400 };
  const p256dh = decodeBase64Url(keys.p256dh);
  const auth = decodeBase64Url(keys.auth);
  if (!p256dh || !isValidPublicRaw(p256dh)) return { error: 'keys.p256dh is not a P-256 public key', code: 400 };
  if (!auth || auth.length !== 16) return { error: 'keys.auth must be 16 bytes', code: 400 };

  return {
    subscription: {
      endpoint: endpoint.href,
      keys: { p256dh: keys.p256dh.trim(), auth: keys.auth.trim() }
    }
  };
}

function validateFcmToken(rawToken) {
  const token = String(rawToken || '');
  if (token.length < 20 || token.length > 4096) return null;
  if (!/^[A-Za-z0-9_:.\-]+$/.test(token)) return null;
  return token;
}

// ---------------------------------------------------------------------------
// VAPID key management (generate once, persist to .env, never commit)
// ---------------------------------------------------------------------------

let vapidPrivateKey = null;
let vapidPublicRaw = null;
let vapidPublicB64 = '';

function loadVapidFromEnv() {
  const pubB64 = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const privB64 = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  if (!pubB64 || !privB64) return null;
  try {
    const raw = decodeBase64Url(pubB64);
    const der = decodeBase64Url(privB64);
    if (!raw || !isValidPublicRaw(raw) || !der || der.length < 80) return null;
    const privateKey = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const derived = publicRawFromKey(crypto.createPublicKey(privateKey));
    if (!derived.equals(raw)) return null;               // mismatched pair: never half-trust it
    return { raw, privateKey };
  } catch (e) {
    return null;
  }
}

function appendEnvEntries(entries) {
  try {
    let content = '';
    try {
      content = fs.readFileSync(ENV_FILE, 'utf8');
    } catch (e) {
      content = '';
    }
    const missing = Object.keys(entries).filter((key) => !new RegExp('^' + key + '=', 'm').test(content));
    if (!missing.length) return;
    const prefix = content && !content.endsWith('\n') ? '\n' : '';
    const block = `${prefix}\n# Web Push (VAPID) - generated once by server/push.js. NEVER commit this file.\n` +
      missing.map((key) => `${key}=${entries[key]}`).join('\n') + '\n';
    fs.appendFileSync(ENV_FILE, block, 'utf8');
  } catch (e) {
    console.warn('[Push] Could not persist VAPID keys to .env:', e.message);
  }
}

function ensureVapidKeys() {
  const loaded = loadVapidFromEnv();
  if (loaded) {
    vapidPrivateKey = loaded.privateKey;
    vapidPublicRaw = loaded.raw;
    vapidPublicB64 = vapidPublicRaw.toString('base64url');
    return;
  }

  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  vapidPublicRaw = publicRawFromKey(pair.publicKey);
  vapidPublicB64 = vapidPublicRaw.toString('base64url');
  vapidPrivateKey = pair.privateKey;
  const privateDer = pair.privateKey.export({ type: 'pkcs8', format: 'der' });
  const entries = {
    VAPID_PUBLIC_KEY: vapidPublicB64,
    VAPID_PRIVATE_KEY: privateDer.toString('base64url'),
    VAPID_SUBJECT
  };
  // process.env wins for this run even if the file write fails; the next boot
  // generates a fresh pair only if neither the file nor the env has one.
  process.env.VAPID_PUBLIC_KEY = vapidPublicB64;
  process.env.VAPID_PRIVATE_KEY = entries.VAPID_PRIVATE_KEY;
  process.env.VAPID_SUBJECT = VAPID_SUBJECT;
  appendEnvEntries(entries);
  console.log('[Push] Generated a new VAPID keypair and persisted it to .env (path not printed).');
}

// ---------------------------------------------------------------------------
// Subscription store (runtime file, atomic writes)
// ---------------------------------------------------------------------------

function defaultStore() {
  return {
    schema: 'push-store/1',
    updatedAt: null,
    subs: {},
    fcm: {},
    seen: {},
    daily: {},
    pending: [],
    series: {},
    stats: { queued: 0, sent: 0, pruned: 0, dropped: 0 }
  };
}

let store = defaultStore();
let saveTimer = null;
let saving = false;
let saveQueued = false;

function normalizeStore(parsed) {
  const next = Object.assign(defaultStore(), parsed || {});
  if (!next.subs || typeof next.subs !== 'object' || Array.isArray(next.subs)) next.subs = {};
  if (!next.fcm || typeof next.fcm !== 'object' || Array.isArray(next.fcm)) next.fcm = {};
  if (!next.seen || typeof next.seen !== 'object' || Array.isArray(next.seen)) next.seen = {};
  if (!next.daily || typeof next.daily !== 'object' || Array.isArray(next.daily)) next.daily = {};
  if (!next.series || typeof next.series !== 'object' || Array.isArray(next.series)) next.series = {};
  if (!Array.isArray(next.pending)) next.pending = [];
  next.pending = next.pending.filter((n) => n && typeof n === 'object' && n.installId && n.key).slice(-MAX_PENDING);
  next.stats = Object.assign({ queued: 0, sent: 0, pruned: 0, dropped: 0 }, next.stats || {});
  return next;
}

function loadStore() {
  try {
    if (!fs.existsSync(STORE_FILE)) return;
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    if (!raw.trim()) return;
    store = normalizeStore(JSON.parse(raw));
  } catch (e) {
    console.warn('[Push] Subscription store unreadable, starting empty:', e.message);
    store = defaultStore();
  }
}

function pruneSeen() {
  const cutoff = Date.now() - SEEN_RETENTION_MS;
  for (const installId of Object.keys(store.seen)) {
    const seen = store.seen[installId];
    if (!seen || typeof seen !== 'object') {
      delete store.seen[installId];
      continue;
    }
    const entries = Object.entries(seen).filter(([, at]) => Number(at) >= cutoff);
    if (entries.length > MAX_SEEN_PER_INSTALL) entries.sort((a, b) => b[1] - a[1]);
    store.seen[installId] = Object.fromEntries(entries.slice(0, MAX_SEEN_PER_INSTALL));
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveStoreNow();
  }, 300);
  if (saveTimer.unref) saveTimer.unref();
}

/** tmp file + rename: a crash mid-write can never truncate the live store. */
async function saveStoreNow() {
  if (saving) {
    saveQueued = true;
    return;
  }
  saving = true;
  try {
    pruneSeen();
    store.updatedAt = nowIso();
    await fs.promises.mkdir(path.dirname(STORE_FILE), { recursive: true });
    const tmp = `${STORE_FILE}.tmp-${process.pid}-${Date.now()}`;
    await fs.promises.writeFile(tmp, JSON.stringify(store), 'utf8');
    await fs.promises.rename(tmp, STORE_FILE);
  } catch (e) {
    console.warn('[Push] Store write failed:', e.message);
  } finally {
    saving = false;
    if (saveQueued) {
      saveQueued = false;
      scheduleSave();
    }
  }
}

// ---------------------------------------------------------------------------
// Quiet hours / daily cap maths (exported for tests through __test)
// ---------------------------------------------------------------------------

function localMinutes(nowMs, offsetMin) {
  const d = new Date(nowMs + offsetMin * 60000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/**
 * True while notifications must be held (not dropped). start === end disables
 * quiet hours. Handles a window that crosses midnight (22:00-08:00).
 */
function isQuietHours(nowMs = Date.now(), cfg = null) {
  const start = cfg && Number.isFinite(cfg.start) ? cfg.start : QUIET_START_MIN;
  const end = cfg && Number.isFinite(cfg.end) ? cfg.end : QUIET_END_MIN;
  const offset = cfg && Number.isFinite(cfg.offset) ? cfg.offset : TZ_OFFSET_MIN;
  if (start === end) return false;
  const m = localMinutes(nowMs, offset);
  return start < end ? (m >= start && m < end) : (m >= start || m < end);
}

function dayKey(nowMs = Date.now(), offsetMin = TZ_OFFSET_MIN) {
  return new Date(nowMs + offsetMin * 60000).toISOString().slice(0, 10);
}

function dailyFor(installId, day) {
  let daily = store.daily[installId];
  if (!daily || daily.day !== day) {
    daily = { day, count: 0, lastAt: 0 };
    store.daily[installId] = daily;
  }
  return daily;
}

// ---------------------------------------------------------------------------
// Web Push transport: RFC 8291 (message encryption) + RFC 8188 (aes128gcm)
// + RFC 8292 (VAPID ES256 JWT). Node crypto only; no third-party `web-push`.
// ---------------------------------------------------------------------------

function vapidAuthorization(endpoint, nowMs = Date.now()) {
  const aud = new URL(endpoint).origin;
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    aud,
    exp: Math.floor(nowMs / 1000) + 12 * 3600,
    sub: VAPID_SUBJECT
  })).toString('base64url');
  const signingInput = `${header}.${payload}`;
  // ES256 JWT needs the raw r||s form (ieee-p1363), not DER.
  const signature = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: vapidPrivateKey,
    dsaEncoding: 'ieee-p1363'
  });
  return `vapid t=${signingInput}.${signature.toString('base64url')}, k=${vapidPublicB64}`;
}

/**
 * Encrypt one push message body for one subscription.
 * Layout: salt(16) | rs(4, big-endian) | idlen(1) | keyid(65) | ciphertext | tag(16)
 */
function encryptWebPush(payload, p256dhB64, authB64) {
  const uaPublic = Buffer.from(p256dhB64, 'base64url');
  const authSecret = Buffer.from(authB64, 'base64url');
  if (!isValidPublicRaw(uaPublic) || authSecret.length !== 16) throw new Error('invalid subscription keys');

  const ephemeral = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const asPublic = publicRawFromKey(ephemeral.publicKey);
  const uaKey = crypto.createPublicKey({ key: rawPublicToJwk(uaPublic), format: 'jwk' });
  const ecdhSecret = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: uaKey });

  // RFC 8291 section 3.2: IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" || ua_public || as_public, 32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const plain = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  // Single (last) record: append the 0x02 padding delimiter, no extra padding.
  const padded = Buffer.concat([plain, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final()]);
  const tag = cipher.getAuthTag();

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, recordSize, Buffer.from([uaPublic.length]), asPublic]);
  return Buffer.concat([header, ciphertext, tag]);
}

/**
 * POST one encrypted message to the subscription's push service.
 * Returns { ok, status } | { gone: true, status } (prune) | { ok:false, error }.
 */
async function sendWebPush(subscription, payloadObject) {
  if (!vapidPrivateKey) throw new Error('VAPID keys are not ready');
  if (!subscription || !subscription.endpoint || !subscription.keys) throw new Error('subscription is incomplete');

  let json = JSON.stringify(payloadObject);
  let payload = Buffer.from(json, 'utf8');
  if (payload.length > 3600) {
    // The aes128gcm record has ~3990 bytes of room after the header/tag; keep
    // a safety margin and trim the body instead of sending an oversized body.
    json = JSON.stringify(Object.assign({}, payloadObject, { body: String(payloadObject.body || '').slice(0, 200) }));
    payload = Buffer.from(json, 'utf8');
  }

  const body = encryptWebPush(payload, subscription.keys.p256dh, subscription.keys.auth);
  const response = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      'Authorization': vapidAuthorization(subscription.endpoint),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '86400',
      'Urgency': 'normal'
    },
    body,
    signal: AbortSignal.timeout(15000)
  });
  const status = response.status;
  await response.arrayBuffer().catch(() => {});
  if (status >= 200 && status < 300) return { ok: true, status };
  if (status === 404 || status === 410) return { gone: true, status };
  return { ok: false, status, error: `HTTP ${status}` };
}

// ---------------------------------------------------------------------------
// Queue + delivery
// ---------------------------------------------------------------------------

let notifySeq = 0;
let delivering = false;
let deliveryTimer = null;

function removePending(notification) {
  const idx = store.pending.findIndex((n) => n.id === notification.id);
  if (idx >= 0) store.pending.splice(idx, 1);
}

function pendingForInstall(installId) {
  return store.pending.filter((n) => n.installId === installId);
}

function notificationPayload(notification) {
  return {
    title: notification.title,
    body: notification.body,
    url: notification.url,
    tag: notification.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-monochrome.svg',
    kind: notification.kind,
    mediaId: notification.mediaId || null
  };
}

/**
 * Queue one notification for every listed install that has a live
 * subscription. Dedupe happens HERE (per install + key) so a title/episode
 * can never be announced twice even if a trigger fires repeatedly.
 */
function queueNotification({ installIds, key, title, body, url, tag, kind, mediaId }) {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const targets = Array.isArray(installIds) ? installIds : [];
  let queued = 0;
  for (const installId of targets) {
    if (!store.subs[installId]) continue;
    if (!store.seen[installId] || typeof store.seen[installId] !== 'object') store.seen[installId] = {};
    const seen = store.seen[installId];
    if (seen[key]) continue;
    seen[key] = now;

    let pending = pendingForInstall(installId);
    while (pending.length >= MAX_PENDING_PER_INSTALL) {
      removePending(pending[0]);
      store.stats.dropped += 1;
      pending = pendingForInstall(installId);
    }

    store.pending.push({
      id: `${now}-${++notifySeq}`,
      installId,
      key,
      kind: kind || 'title',
      title: String(title || 'MovieFlix').slice(0, 80),
      body: String(body || '').slice(0, 300),
      url: String(url || '/').slice(0, 400),
      tag: String(tag || key).slice(0, 100),
      mediaId: mediaId ? String(mediaId).slice(0, 80) : null,
      createdAt: iso,
      expiresAt: now + NOTIFICATION_TTL_MS,
      attempts: 0
    });
    queued += 1;
  }
  if (queued) {
    store.stats.queued += queued;
    scheduleSave();
    if (!deliveryTimer) {
      deliveryTimer = setTimeout(() => {
        deliveryTimer = null;
        void deliverPending();
      }, 250);
      if (deliveryTimer.unref) deliveryTimer.unref();
    }
  }
  return queued;
}

/**
 * Send what is due. Holds everything during quiet hours (not dropped), drops
 * notifications an install already hit today's cap for, prunes 404/410
 * subscriptions, retries transient failures up to MAX_SEND_ATTEMPTS.
 */
async function deliverPending() {
  if (delivering || !store.pending.length) return 0;
  const now = Date.now();
  store.pending = store.pending.filter((n) => Number(n.expiresAt) > now);
  if (!store.pending.length || isQuietHours(now)) return 0;

  delivering = true;
  let sent = 0;
  try {
    const day = dayKey(now);
    for (const notification of store.pending.slice()) {
      const sub = store.subs[notification.installId];
      if (!sub) {
        removePending(notification);
        continue;
      }
      const daily = dailyFor(notification.installId, day);
      if (daily.count >= MAX_PER_DAY) {
        // Hard cap: news that missed its day is dropped, never delivered late.
        removePending(notification);
        store.stats.dropped += 1;
        continue;
      }
      let result;
      try {
        result = await sendWebPush(sub, notificationPayload(notification));
      } catch (e) {
        result = { ok: false, error: e && e.message ? e.message : String(e) };
      }
      if (result.ok) {
        daily.count += 1;
        daily.lastAt = Date.now();
        store.stats.sent += 1;
        removePending(notification);
        sent += 1;
      } else if (result.gone) {
        console.warn(`[Push] Pruning dead subscription (HTTP ${result.status})`);
        delete store.subs[notification.installId];
        delete store.fcm[notification.installId];
        delete store.seen[notification.installId];
        removePending(notification);
        store.stats.pruned += 1;
      } else {
        notification.attempts = Number(notification.attempts || 0) + 1;
        notification.lastError = String(result.error || result.status || 'send failed').slice(0, 120);
        if (notification.attempts >= MAX_SEND_ATTEMPTS) {
          removePending(notification);
          store.stats.dropped += 1;
        }
      }
    }
  } catch (e) {
    console.warn('[Push] Delivery loop error:', e.message);
  } finally {
    delivering = false;
    scheduleSave();
  }
  return sent;
}

// ---------------------------------------------------------------------------
// Catalog snapshot access (lazy require avoids an import cycle)
// ---------------------------------------------------------------------------

let snapshotRef = null;
let snapshotMap = new Map();

function getCatalogRows() {
  try {
    const { getMovieBoxCatalogSnapshot } = require('./moviebox');
    const rows = getMovieBoxCatalogSnapshot();
    return Array.isArray(rows) ? rows : null;
  } catch (e) {
    return null;
  }
}

function catalogMap() {
  const rows = getCatalogRows();
  if (!rows) return snapshotMap;
  if (rows !== snapshotRef) {
    snapshotRef = rows;
    snapshotMap = new Map();
    for (const row of rows) {
      if (!row) continue;
      const id = String(row.id || (row.subjectId ? `mb_${row.subjectId}` : ''));
      if (id) snapshotMap.set(id, row);
    }
  }
  return snapshotMap;
}

function findCatalogRow(id) {
  const key = String(id || '');
  const map = catalogMap();
  return map.get(key) || map.get(key.startsWith('mb_') ? key : `mb_${key}`) || null;
}

// ---------------------------------------------------------------------------
// Trigger 1: new titles (called after every catalog ingestion pass)
// ---------------------------------------------------------------------------

let catalogSeeded = false;
let catalogBaseline = new Set();
let lastCatalogRefreshAt = 0;

/**
 * Diff the live catalog snapshot against the previous one. The FIRST call
 * only seeds the baseline (otherwise every boot would announce the whole
 * catalog). Fire-and-forget from index.js; never throws into ingestion.
 */
async function afterCatalogRefresh(rowsOverride) {
  try {
    const rows = Array.isArray(rowsOverride) ? rowsOverride : getCatalogRows();
    if (!Array.isArray(rows) || !rows.length) return 0;
    lastCatalogRefreshAt = Date.now();

    const seenIds = new Set();
    const entries = [];
    for (const row of rows) {
      if (!row) continue;
      const id = String(row.id || (row.subjectId ? `mb_${row.subjectId}` : ''));
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      entries.push({
        id,
        series: Number(row.subjectType) === 2,
        title: String(row.title || '').slice(0, 120),
        year: row.year ? String(row.year).slice(0, 4) : ''
      });
    }
    if (!entries.length) return 0;

    if (!catalogSeeded) {
      catalogSeeded = true;
      catalogBaseline = seenIds;
      return 0;
    }

    const newTitles = entries.filter((entry) => !catalogBaseline.has(entry.id));
    catalogBaseline = seenIds;
    const installIds = Object.keys(store.subs);
    if (!newTitles.length || !installIds.length) return 0;

    let queued = 0;
    for (const title of newTitles.slice(0, MAX_NEW_TITLES_PER_CYCLE)) {
      const label = `${title.title}${title.year ? ` (${title.year})` : ''}`;
      queued += queueNotification({
        installIds,
        key: `title:${title.id}`,
        kind: 'title',
        title: title.series ? 'New series on MovieFlix' : 'New on MovieFlix',
        body: title.series
          ? `${label} is now available to stream.`
          : `${label} has just arrived on MovieFlix.`,
        url: `/?open=${encodeURIComponent(title.id)}`,
        tag: `mf-new-${title.id}`,
        mediaId: title.id
      });
    }
    if (queued) {
      console.log(`[Push] ${newTitles.length} genuinely new title(s) detected; ${queued} notification(s) queued (quiet hours: ${isQuietHours() ? 'yes, held' : 'no'}).`);
    }
    return queued;
  } catch (e) {
    console.warn('[Push] Catalog trigger failed:', e.message);
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Trigger 2: new episodes for series an install actually watched (60 days)
// ---------------------------------------------------------------------------

let watchedCache = { at: 0, map: new Map() };

function activityFiles(days) {
  try {
    if (!fs.existsSync(ACTIVITY_DIR)) return [];
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const cutoffStamp = new Date(cutoff).toISOString().slice(0, 10);
    // fs-sync-scan: ok - retention listing of the activity log folder at most once per 10 min
    return fs.readdirSync(ACTIVITY_DIR)
      .filter((name) => /^activity-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .map((name) => ({ name, day: name.slice(9, 19) }))
      .filter((file) => file.day >= cutoffStamp)
      .sort((a, b) => (a.day < b.day ? -1 : 1))
      .slice(-120)
      .map((file) => path.join(ACTIVITY_DIR, file.name));
  } catch (e) {
    return [];
  }
}

/**
 * mediaId -> { title, installs:Set, lastAt } for series episodes played in the
 * last 60 days, from server/logs/activity-*.jsonl ("play" events with se/ep).
 * QA-tagged events are ignored; only installs that still hold a subscription
 * are considered, so an abandoned device cannot wake up upstream traffic.
 * Reads are async: the scan runs off the request path, and the result is
 * cached for 10 minutes.
 */
async function buildWatchedMap() {
  const now = Date.now();
  if (watchedCache.at && now - watchedCache.at < 10 * 60 * 1000) return watchedCache.map;
  const map = new Map();
  for (const file of activityFiles(ACTIVITY_LOOKBACK_DAYS)) {
    let raw = '';
    try {
      raw = await fs.promises.readFile(file, 'utf8');
    } catch (e) {
      continue;
    }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch (e) {
        continue;
      }
      if (!event || event.type !== 'play' || event.qa === true) continue;
      const installId = String(event.installId || '');
      if (!INSTALL_ID_RE.test(installId) || !store.subs[installId]) continue;
      const mediaId = String(event.mediaId || '');
      if (!mediaId) continue;
      if (!(Number(event.se) > 0 && Number(event.ep) > 0)) continue;  // series episode only
      const entry = map.get(mediaId) || { title: '', installs: new Set(), lastAt: 0 };
      entry.installs.add(installId);
      const ts = Date.parse(event.ts || '') || 0;
      if (ts > entry.lastAt) {
        entry.lastAt = ts;
        if (event.title) entry.title = String(event.title).slice(0, 160);
      }
      map.set(mediaId, entry);
    }
  }
  watchedCache = { at: now, map };
  return map;
}

async function watchedInstallsFor(mediaId) {
  const entry = (await buildWatchedMap()).get(String(mediaId));
  if (!entry) return [];
  return [...entry.installs].filter((installId) => Boolean(store.subs[installId]));
}

/**
 * Compare a series' season map against the stored baseline and queue one
 * notification per season whose max episode grew. First sighting only seeds
 * the baseline. `installsOverride` is for the sandbox proof.
 */
async function afterSeriesSeasons(mediaId, seasons, installsOverride) {
  try {
    const id = String(mediaId || '');
    if (!id || !Array.isArray(seasons) || !seasons.length) return 0;
    const normalized = {};
    for (const season of seasons) {
      const se = Number(season && season.se);
      const maxEp = Number(season && season.maxEp);
      if (se > 0 && maxEp > 0) normalized[String(se)] = maxEp;
    }
    if (!Object.keys(normalized).length) return 0;

    const previous = store.series[id];
    if (!previous || !previous.seasons || typeof previous.seasons !== 'object') {
      store.series[id] = {
        seasons: normalized,
        checkedAt: Date.now(),
        title: String((findCatalogRow(id) || {}).title || '').slice(0, 120)
      };
      scheduleSave();
      return 0;
    }

    const installIds = Array.isArray(installsOverride) ? installsOverride : await watchedInstallsFor(id);
    const row = findCatalogRow(id) || {};
    const title = String(row.title || previous.title || 'A series you watch').slice(0, 120);
    let queued = 0;

    for (const seasonKey of Object.keys(normalized)) {
      const newMax = normalized[seasonKey];
      const oldMax = Number(previous.seasons[seasonKey] || 0);
      if (newMax <= oldMax) continue;
      // Older episodes are marked seen silently; only the newest episode is
      // announced, so a backfill cannot produce a burst of notifications.
      for (let ep = oldMax + 1; ep < newMax; ep += 1) {
        const key = `episode:${id}:${seasonKey}:${ep}`;
        for (const installId of installIds) {
          if (!store.subs[installId]) continue;
          if (!store.seen[installId]) store.seen[installId] = {};
          if (!store.seen[installId][key]) store.seen[installId][key] = Date.now();
        }
      }
      queued += queueNotification({
        installIds,
        key: `episode:${id}:${seasonKey}:${newMax}`,
        kind: 'episode',
        title: 'New episode',
        body: `${title} S${seasonKey} E${newMax} is out now.`,
        url: `/?open=${encodeURIComponent(id)}&se=${encodeURIComponent(seasonKey)}&ep=${newMax}`,
        tag: `mf-ep-${id}-${seasonKey}-${newMax}`,
        mediaId: id
      });
    }

    previous.seasons = Object.assign({}, previous.seasons, normalized);
    previous.checkedAt = Date.now();
    if (!previous.title && title) previous.title = title;
    scheduleSave();
    if (queued) console.log(`[Push] New episode(s) for ${title} (${id}); ${queued} notification(s) queued.`);
    return queued;
  } catch (e) {
    console.warn('[Push] Episode trigger failed:', e.message);
    return 0;
  }
}

let checkingSeries = false;

/** Periodic "episode refresh": pulls episode maps for watched series. */
async function checkWatchedSeries() {
  if (checkingSeries) return;
  if (!Object.keys(store.subs).length) return;
  checkingSeries = true;
  try {
    const watched = await buildWatchedMap();
    if (!watched.size) return;
    const { fetchSeriesSeasons } = require('./moviebox');
    const now = Date.now();
    const candidates = [...watched.entries()]
      .filter(([mediaId, entry]) => {
        if (![...entry.installs].some((installId) => Boolean(store.subs[installId]))) return false;
        const row = findCatalogRow(mediaId);
        if (!row) return false;                            // no longer in the catalog
        if (Number(row.subjectType) !== 2 && row.isSeries !== true) return false;
        const previous = store.series[mediaId];
        return !previous || !previous.checkedAt || now - previous.checkedAt > SERIES_RECHECK_MS;
      })
      .sort((a, b) => (b[1].lastAt || 0) - (a[1].lastAt || 0))
      .slice(0, MAX_SERIES_PER_CYCLE);

    for (const [mediaId, entry] of candidates) {
      const row = findCatalogRow(mediaId) || {};
      try {
        const seasons = await fetchSeriesSeasons(row.detailPath || String(mediaId).replace(/^mb_/, ''));
        const installs = [...entry.installs].filter((installId) => Boolean(store.subs[installId]));
        await afterSeriesSeasons(mediaId, seasons, installs);
      } catch (e) {
        // Upstream miss: retry on a later cycle, never break the loop.
        store.series[mediaId] = Object.assign({ seasons: null }, store.series[mediaId] || {}, { checkedAt: Date.now() });
      }
      await sleep(400);                                    // stay polite upstream
    }
    scheduleSave();
  } catch (e) {
    console.warn('[Push] Watched-series check failed:', e.message);
  } finally {
    checkingSeries = false;
  }
}

// ---------------------------------------------------------------------------
// HTTP routes (mounted by index.js at /api/push, before the SPA fallback)
// ---------------------------------------------------------------------------

const router = express.Router();

router.get('/public-key', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res.json({ publicKey: vapidPublicB64, subject: VAPID_SUBJECT });
});

router.post('/subscribe', (req, res) => {
  try {
    const body = req.body || {};
    const installId = String(body.installId || '').trim();
    if (!INSTALL_ID_RE.test(installId)) return res.status(400).json({ error: 'valid installId required' });
    const validated = validateSubscription(body.subscription);
    if (validated.error) return res.status(validated.code || 400).json({ error: validated.error });

    const existing = store.subs[installId];
    if (!existing && Object.keys(store.subs).length >= MAX_SUBSCRIPTIONS) {
      return res.status(429).json({ error: 'subscription limit reached' });
    }
    // One subscription per install: a re-subscribe replaces the endpoint of
    // the old (revoked) browser subscription instead of growing the store.
    store.subs[installId] = {
      installId,
      endpoint: validated.subscription.endpoint,
      keys: validated.subscription.keys,
      platform: String(body.platform || 'web').slice(0, 20),
      createdAt: existing ? existing.createdAt : nowIso(),
      updatedAt: nowIso(),
      failures: 0
    };
    scheduleSave();
    console.log(`[Push] Subscribed web push for install ...${installId.slice(-6)} (${Object.keys(store.subs).length} total).`);
    return res.json({ ok: true, count: Object.keys(store.subs).length });
  } catch (e) {
    console.warn('[Push] Subscribe error:', e.message);
    return res.status(500).json({ error: 'subscribe failed' });
  }
});

router.post('/unsubscribe', (req, res) => {
  try {
    const body = req.body || {};
    const installId = String(body.installId || '').trim();
    if (!INSTALL_ID_RE.test(installId) || !store.subs[installId]) {
      // Idempotent answer: removing something that is already gone is a success.
      return res.json({ ok: true, count: Object.keys(store.subs).length });
    }
    delete store.subs[installId];
    delete store.fcm[installId];
    delete store.seen[installId];
    for (const notification of pendingForInstall(installId)) removePending(notification);
    scheduleSave();
    console.log(`[Push] Unsubscribed install ...${installId.slice(-6)} (${Object.keys(store.subs).length} left).`);
    return res.json({ ok: true, count: Object.keys(store.subs).length });
  } catch (e) {
    console.warn('[Push] Unsubscribe error:', e.message);
    return res.status(500).json({ error: 'unsubscribe failed' });
  }
});

router.get('/status', (req, res) => {
  // Counts only - never endpoint URLs, keys or install ids.
  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    enabled: true,
    webPush: true,
    subscriptions: Object.keys(store.subs).length,
    fcmTokens: Object.keys(store.fcm).length,
    pending: store.pending.length,
    quietHours: {
      start: fmtClock(QUIET_START_MIN),
      end: fmtClock(QUIET_END_MIN),
      offset: fmtOffset(TZ_OFFSET_MIN),
      active: isQuietHours()
    },
    maxPerDay: MAX_PER_DAY,
    lastCatalogRefreshAt: lastCatalogRefreshAt ? new Date(lastCatalogRefreshAt).toISOString() : null
  });
});

/**
 * FCM token registration (Android). Stored next to web subscriptions; the
 * FCM send path stays inert until the owner supplies a Firebase service
 * account (docs/push-setup.md) - this route only keeps tokens ready.
 */
router.post('/fcm-token', (req, res) => {
  try {
    const body = req.body || {};
    const installId = String(body.installId || '').trim();
    if (!INSTALL_ID_RE.test(installId)) return res.status(400).json({ error: 'valid installId required' });
    const token = validateFcmToken(body.token);
    if (!token) return res.status(400).json({ error: 'valid FCM token required' });
    if (!store.fcm[installId] && Object.keys(store.fcm).length >= MAX_FCM_TOKENS) {
      return res.status(429).json({ error: 'token limit reached' });
    }
    const existing = store.fcm[installId];
    store.fcm[installId] = {
      installId,
      token,
      platform: String(body.platform || 'android').slice(0, 20),
      createdAt: existing ? existing.createdAt : nowIso(),
      updatedAt: nowIso()
    };
    scheduleSave();
    console.log(`[Push] Stored FCM token for install ...${installId.slice(-6)} (${Object.keys(store.fcm).length} total).`);
    return res.json({ ok: true, count: Object.keys(store.fcm).length });
  } catch (e) {
    console.warn('[Push] FCM token error:', e.message);
    return res.status(500).json({ error: 'fcm token store failed' });
  }
});

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

let started = false;

function start() {
  if (started) return;
  started = true;
  console.log(
    `[Push] Web Push ready - ${Object.keys(store.subs).length} subscription(s), ` +
    `quiet hours ${fmtClock(QUIET_START_MIN)}-${fmtClock(QUIET_END_MIN)} ${fmtOffset(TZ_OFFSET_MIN)}, ` +
    `cap ${MAX_PER_DAY}/day/install.`
  );
  const delivery = setInterval(() => { void deliverPending(); }, 45000);
  const episode = setInterval(() => { void checkWatchedSeries(); }, SERIES_CHECK_MS);
  const firstEpisode = setTimeout(() => { void checkWatchedSeries(); }, 120 * 1000);
  const firstDelivery = setTimeout(() => { void deliverPending(); }, 5000);
  for (const timer of [delivery, episode, firstEpisode, firstDelivery]) {
    if (timer.unref) timer.unref();
  }
}

// Boot work: keys + store must exist before the first request can hit the
// routes. Synchronous on purpose - this runs once, during startup.
ensureVapidKeys();
loadStore();

module.exports = {
  router,
  start,
  afterCatalogRefresh,
  afterSeriesSeasons,
  ensureVapidKeys,
  // Support-code style identification for logs/reports, never the private key.
  getPublicKey: () => vapidPublicB64,
  __test: {
    getStore: () => store,
    getStoreFile: () => STORE_FILE,
    subscribe: (installId, subscription, platform) => {
      const validated = validateSubscription(subscription);
      if (validated.error) return validated;
      const existing = store.subs[installId];
      store.subs[installId] = {
        installId,
        endpoint: validated.subscription.endpoint,
        keys: validated.subscription.keys,
        platform: platform || 'test',
        createdAt: existing ? existing.createdAt : nowIso(),
        updatedAt: nowIso()
      };
      scheduleSave();
      // Flush synchronously for assertions right after a call.
      void saveStoreNow();
      return { ok: true, count: Object.keys(store.subs).length };
    },
    unsubscribe: (installId) => {
      delete store.subs[installId];
      delete store.fcm[installId];
      delete store.seen[installId];
      scheduleSave();
      void saveStoreNow();
      return { ok: true };
    },
    queueTitleNotifications: (rows) => afterCatalogRefresh(rows),
    queueEpisodeNotifications: (mediaId, seasons, installs) => afterSeriesSeasons(mediaId, seasons, installs),
    queueNotification,
    deliverPending,
    isQuietHours,
    dayKey,
    localMinutes,
    encryptWebPush,
    vapidAuthorization,
    sendWebPush,
    validateSubscription,
    validateFcmToken,
    saveNow: saveStoreNow,
    stats: () => Object.assign({}, store.stats)
  }
};
