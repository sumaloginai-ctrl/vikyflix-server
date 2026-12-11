/**
 * Continue Watching cross-device sync — pairing-code router (no accounts).
 *
 *   GET /api/cw/:code  →  { entries: [ { mediaId, title, se, ep, percent, ts } ] }
 *   PUT /api/cw/:code  →  body { code, entries: [ … ] }  →  { ok: true, stored: <n> }
 *
 * A household pairs devices with a short code (6 chars, A-Z minus the
 * ambiguous I/O, digits 2-9 minus 0/1). Each device pushes its whole local
 * Continue Watching list (best-effort, debounced) and pulls + merges
 * newest-wins per mediaId on app open; localStorage stays each device's
 * offline source of truth. The server is just a tiny shared bucket.
 *
 * Storage: server/cache/cw-sync/<code>.json — runtime cache, NEVER committed
 * (same rule as the rest of server/cache/). A fresh code answers an empty
 * list so a second device can join before the first one has pushed.
 *
 * No PII: entries carry only mediaId / title / se / ep / percent / ts — the
 * same anonymous contract as the activity sink (docs/activity.md). The entry
 * whitelist below is what makes that true; unknown fields are dropped, never
 * stored. No accounts, no names, no device identifiers.
 *
 * Self-contained on purpose: this module requires only express/fs/path, so
 * wiring it is one line in server/index.js (above the SPA fallback — below it
 * the path is swallowed and unknown /api/* 404s):
 *
 *   app.use('/api', require('./cw-sync'));   // GET/PUT /api/cw/:code
 *
 * The routes are additionally registered under /api/cw/:code so a root mount
 * (app.use(require('./cw-sync')) without a prefix) answers the same URLs.
 *
 * ERR-23 rule: no synchronous fs call anywhere here — every read/write is
 * fs.promises, so a busy disk can never freeze /api/health behind this router.
 */
'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');

const router = express.Router();
const fsp = fs.promises;

// ---- Contract constants ----
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/; // 6 chars: A-Z minus I/O, 2-9 (no 0/1)
const MAX_ENTRIES = 200;
const MAX_TITLE = 140;   // same cap as the activity sink's title field
const MAX_MEDIA_ID = 120;
const MAX_SEASON_EP = 10000;
const NO_STORE = 'no-cache, no-store, must-revalidate'; // personal + mutable, like /api/movies
const STORE_DIR = process.env.CW_SYNC_DIR || path.join(__dirname, 'cache', 'cw-sync');

// ---- Minimal in-memory rate limiter (fixed window, per IP + global cap) ----
// Deliberate copy of the one in server/index.js: this module must stay
// require()-able with zero project imports, and the limiter is small enough
// to read in one sitting. The global cap bounds abuse even when a client
// rotates spoofed forwarding headers.
function clientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).split(',')[0].trim().slice(0, 64);
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim().slice(0, 64);
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function rateLimit({ windowMs, max, globalMax = 0 }) {
  const hits = new Map();
  let globalHits = 0;
  let globalStart = Date.now();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 5000) hits.clear();
    if (now - globalStart > windowMs) { globalStart = now; globalHits = 0; }
    const key = clientIp(req);
    const h = hits.get(key) || { count: 0, start: now };
    if (now - h.start > windowMs) { h.count = 0; h.start = now; }
    h.count += 1;
    globalHits += 1;
    hits.set(key, h);
    if (h.count > max || (globalMax && globalHits > globalMax)) {
      res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }
    return next();
  };
}

// 30 req/min per IP covers one household's push cadence (≤6/min/device) plus
// boot pulls, with headroom for two devices sharing a NAT IP.
// PATH-SCOPED (2026-12-11, ERR-30): mounted at /api, this router sees EVERY
// api request (posters, catalog, streams) before they fall through — a
// router-level limiter here throttled the whole app (86 poster 429s in one
// desktop page load, caught by the first UI watch). Scoping to the cw paths
// only counts this router's own traffic.
router.use(['/cw/:code', '/api/cw/:code'], rateLimit({ windowMs: 60000, max: 30, globalMax: 600 }));

// ---- Entry sanitization ----
function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const s = value
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .trim();
  return s.length > max ? s.slice(0, max) : s;
}

function finiteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Whitelist-copy of one sync entry: ONLY the six contract fields survive.
 * Returns null when the entry has no usable identity (mediaId) or merge key
 * (ts) — such an entry could never be merged or resumed, so it is dropped
 * rather than stored. Everything else is clamped, never rejected.
 */
function sanitizeEntry(raw) {
  const mediaId = typeof raw.mediaId === 'string' ? raw.mediaId.trim() : String(raw.mediaId == null ? '' : raw.mediaId);
  if (!mediaId || mediaId.length > MAX_MEDIA_ID) return null;
  const ts = finiteNumber(raw.ts);
  if (ts === null || ts <= 0 || ts > 1e15) return null;
  const percent = finiteNumber(raw.percent);
  const se = finiteNumber(raw.se);
  const ep = finiteNumber(raw.ep);
  return {
    mediaId,
    title: cleanText(typeof raw.title === 'string' ? raw.title : String(raw.title == null ? '' : raw.title), MAX_TITLE),
    se: se === null ? null : Math.max(0, Math.min(MAX_SEASON_EP, Math.round(se))),
    ep: ep === null ? null : Math.max(0, Math.min(MAX_SEASON_EP, Math.round(ep))),
    percent: percent === null ? 0 : Math.max(0, Math.min(100, Math.round(percent))),
    ts: Math.round(ts)
  };
}

/** Order newest-first and cap at MAX_ENTRIES — a cap must keep the newest. */
function normalizeEntries(list) {
  const entries = [];
  for (const raw of list) {
    const e = sanitizeEntry(raw);
    if (e) entries.push(e);
  }
  entries.sort((a, b) => b.ts - a.ts);
  return entries.slice(0, MAX_ENTRIES);
}

// ---- Bucket storage (server/cache/cw-sync/<code>.json, all async) ----
function bucketFile(code) {
  // code is CODE_RE-validated before this is called: no traversal surface.
  return path.join(STORE_DIR, `${code}.json`);
}

async function readBucket(code) {
  try {
    const raw = await fsp.readFile(bucketFile(code), 'utf8');
    const data = JSON.parse(raw);
    const list = Array.isArray(data && data.entries) ? data.entries : [];
    // Re-sanitize on the way out: the cache dir is runtime state nobody
    // hand-edits, but a torn or tampered file must never leak junk fields.
    return normalizeEntries(list);
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      console.error('[CwSync] Read failed:', err && err.message);
    }
    return [];
  }
}

async function writeBucket(code, entries) {
  const file = bucketFile(code);
  const tmp = `${file}.tmp`;
  await fsp.mkdir(STORE_DIR, { recursive: true });
  await fsp.writeFile(tmp, JSON.stringify({ code, updatedAt: Date.now(), entries }), 'utf8');
  // Rename is atomic: a concurrent GET never reads a half-written bucket.
  await fsp.rename(tmp, file);
}

// ---- Handlers (Express 4: every async handler owns its errors) ----
async function handleGet(req, res) {
  const code = String(req.params.code || '');
  if (!CODE_RE.test(code)) return res.status(400).json({ error: 'Invalid sync code' });
  const entries = await readBucket(code);
  res.setHeader('Cache-Control', NO_STORE);
  return res.json({ entries });
}

async function handlePut(req, res) {
  const code = String(req.params.code || '');
  if (!CODE_RE.test(code)) return res.status(400).json({ error: 'Invalid sync code' });
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Invalid body' });
  }
  // The body repeats the code so a logged/misrouted payload is self-describing;
  // it must agree with the URL or the request is refused.
  if (String(body.code || '') !== code) {
    return res.status(400).json({ error: 'Code mismatch' });
  }
  if (!Array.isArray(body.entries)) {
    return res.status(400).json({ error: 'entries must be an array' });
  }
  for (const raw of body.entries) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return res.status(400).json({ error: 'Entries must be plain objects' });
    }
  }
  const stored = normalizeEntries(body.entries);
  await writeBucket(code, stored);
  return res.json({ ok: true, stored: stored.length });
}

/** Wrap: an async throw must answer 500, never hang the request. */
function wrap(handler) {
  return (req, res) => {
    handler(req, res).catch((err) => {
      console.error('[CwSync] Handler failed:', err && err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Continue-watching sync failed', message: err && err.message });
      }
    });
  };
}

// Canonical mount: app.use('/api', require('./cw-sync')) → /api/cw/:code.
router.get('/cw/:code', wrap(handleGet));
router.put('/cw/:code', wrap(handlePut));
// Root-mount alias: app.use(require('./cw-sync')) answers the same URLs.
router.get('/api/cw/:code', wrap(handleGet));
router.put('/api/cw/:code', wrap(handlePut));

module.exports = router;
