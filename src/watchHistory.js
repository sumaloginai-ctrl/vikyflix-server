/**
 * Continue Watching history helpers (localStorage-backed).
 *
 * The player persists resume positions under `vickyflix_watch_progress`;
 * the Home "Continue Watching" rail reads the same store (see App.jsx).
 *
 * ERR-5: clients kept stale/dead MovieBox ids in this store, so the player
 * resolved them on every visit and looped player_error telemetry. Dropping
 * an id here stops it resurfacing. Best-effort by design — every failure
 * is swallowed so history pruning can never break playback.
 *
 * ---- Cross-device sync (pairing code, no accounts) ----
 * Each device can CREATE a 6-char household code (A-Z minus I/O, digits
 * 2-9 — readable across a room, typeable on a TV remote) or JOIN an existing
 * one. While a code is set and sync is enabled:
 *   - writes to the progress store push to the server, best-effort and
 *     debounced ~5s (PUSH_DEBOUNCE_MS, at most one per PUSH_MIN_GAP_MS);
 *   - pullCwSync() fetches the shared list and merges NEWEST-WINS per
 *     mediaId into localStorage, which stays the offline source of truth.
 * The player (VideoPlayer.jsx) writes the store directly, so a light 5s
 * fingerprint poll detects those writes without touching the player: the
 * poll is what makes "push on write" true for its saves. Toggling sync off
 * stops both directions — every push/pull call re-checks the flag.
 * Entries carry only { mediaId, title, se, ep, percent, ts } — the same
 * anonymous contract as the activity sink; no accounts, no PII beyond it.
 */
import { getApiBase } from './config.js';

const WATCH_KEY = 'vickyflix_watch_progress';
const SYNC_CODE_KEY = 'vf_cw_sync_code';
const SYNC_ON_KEY = 'vf_cw_sync_on';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const CODE_LENGTH = 6;

const PUSH_DEBOUNCE_MS = 5000;  // ~5s after a detected write (per DESIGN)
const PUSH_MIN_GAP_MS = 10000;  // steady-state ceiling: ≤6 pushes/min/device
const BACKOFF_MS = 60000;       // one failed push waits a minute before retry
const FETCH_TIMEOUT_MS = 8000;
const POLL_MS = 5000;           // foreign-write detector cadence
const MAX_SYNC_ENTRIES = 200;   // mirrors the server cap
const MAX_MEDIA_ID = 120;
const MAX_TITLE = 140;
const MAX_SEASON_EP = 10000;

let pushTimer = null;
let lastPushAt = 0;
let backoffUntil = 0;
let watcherId = null;
let lastSeenRaw = null;

/** Remove one media id from the Continue Watching history. Never throws. */
export function removeFromWatchHistory(mediaId) {
  if (!mediaId) return;
  try {
    const raw = localStorage.getItem(WATCH_KEY);
    if (!raw) return;
    const stored = JSON.parse(raw);
    if (!stored || typeof stored !== 'object' || !(mediaId in stored)) return;
    delete stored[mediaId];
    localStorage.setItem(WATCH_KEY, JSON.stringify(stored));
  } catch (e) {
    /* best-effort: private mode, quota, corrupt JSON */
  }
}

/* ---- Progress map accessors (the store stays a plain JSON map) ---- */

/** Read the whole progress map. Returns {} on any failure. Never throws. */
export function readWatchProgressMap() {
  try {
    const stored = JSON.parse(localStorage.getItem(WATCH_KEY) || '{}');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  } catch (e) {
    return {};
  }
}

/**
 * Write the whole progress map, then arm the debounced sync push.
 * Never throws. Callers own merge decisions — this only persists.
 */
export function writeWatchProgressMap(map) {
  try {
    const clean = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
    localStorage.setItem(WATCH_KEY, JSON.stringify(clean));
    scheduleCwPush();
    return true;
  } catch (e) {
    return false;
  }
}

/* ---- Pairing code + enabled flag (localStorage-backed) ---- */

export function isValidCwSyncCode(code) {
  return typeof code === 'string' && CODE_RE.test(code);
}

export function getCwSyncCode() {
  try {
    const code = localStorage.getItem(SYNC_CODE_KEY) || '';
    return CODE_RE.test(code) ? code : null;
  } catch (e) {
    return null;
  }
}

/** Store (or with null/'', forget) this device's household code. */
export function setCwSyncCode(code) {
  try {
    if (code === null || code === '') {
      localStorage.removeItem(SYNC_CODE_KEY);
      return true;
    }
    if (!isValidCwSyncCode(code)) return false;
    localStorage.setItem(SYNC_CODE_KEY, code);
    return true;
  } catch (e) {
    return false;
  }
}

export function isCwSyncEnabled() {
  try {
    return localStorage.getItem(SYNC_ON_KEY) === '1';
  } catch (e) {
    return false;
  }
}

/** Toggle the master switch. Off stops both directions immediately. */
export function setCwSyncEnabled(on) {
  try {
    localStorage.setItem(SYNC_ON_KEY, on ? '1' : '0');
    if (!on && pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
    return true;
  } catch (e) {
    return false;
  }
}

/** Random household code; 32 chars divide 256 evenly, so no modulo bias. */
export function generateCwSyncCode() {
  let out = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint8Array(CODE_LENGTH);
      crypto.getRandomValues(buf);
      for (let i = 0; i < CODE_LENGTH; i++) out += CODE_CHARS[buf[i] % CODE_CHARS.length];
      return out;
    }
  } catch (e) { /* fall through to Math.random */ }
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return out;
}

function syncActive() {
  return Boolean(getCwSyncCode() && isCwSyncEnabled());
}

/* ---- Push (store → server), best-effort and debounced ---- */

function clampPercent(item) {
  const duration = Number(item.duration) || 0;
  const currentTime = Number(item.currentTime) || 0;
  let percent = duration > 0
    ? Math.round((currentTime / duration) * 100)
    : Number(item.syncPercent) || 0;
  return Math.max(0, Math.min(100, percent));
}

/** Encode the local store as anonymous sync entries, newest first, capped. */
export function buildSyncEntries(map) {
  const out = [];
  for (const [mediaId, item] of Object.entries(map || {})) {
    if (!mediaId || !item || typeof item !== 'object') continue;
    const ts = Number(item.lastWatched) || 0;
    if (!ts) continue;
    const isSeries = Boolean(item.isSeries);
    const title = typeof item.movieTitle === 'string' ? item.movieTitle : '';
    out.push({
      mediaId: String(mediaId).slice(0, MAX_MEDIA_ID),
      title: title.slice(0, MAX_TITLE),
      // syncPercent carries a pulled entry's progress until this device
      // knows the real duration (see mergeCwEntriesIntoStore).
      se: isSeries ? (Number(item.seasonNumber) || null) : null,
      ep: isSeries ? (Number(item.episodeNumber) || null) : null,
      percent: clampPercent(item),
      ts
    });
  }
  out.sort((a, b) => b.ts - a.ts);
  return out.slice(0, MAX_SYNC_ENTRIES);
}

/**
 * Arm the debounced push. Earliest-deadline-wins: a burst of writes (the
 * player saves every ~5s) results in ONE push ~5s after the first write,
 * not one per write — bounded requests, converging state.
 */
export function scheduleCwPush(delayMs = PUSH_DEBOUNCE_MS) {
  if (!syncActive() || pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    pushCwNow();
  }, delayMs);
}

/**
 * Push the current list now. Best-effort: never throws, backs off for a
 * minute on failure/429 so an offline device does not hammer the server.
 * An empty list is NOT pushed — a fresh device joining a household must
 * not clear the bucket another device has filled.
 */
export async function pushCwNow({ force = false } = {}) {
  const code = getCwSyncCode();
  if (!code || !isCwSyncEnabled()) return { ok: false, skipped: true };
  const now = Date.now();
  if (now < backoffUntil) return { ok: false, backoff: true };
  if (!force && now - lastPushAt < PUSH_MIN_GAP_MS) {
    scheduleCwPush(PUSH_MIN_GAP_MS - (now - lastPushAt));
    return { ok: false, deferred: true };
  }
  const entries = buildSyncEntries(readWatchProgressMap());
  if (!entries.length) return { ok: true, pushed: 0, empty: true };
  lastPushAt = now;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    const res = await fetch(`${getApiBase()}/api/cw/${code}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, entries }),
      signal: ctrl.signal,
      cache: 'no-store',
      keepalive: true
    });
    clearTimeout(timer);
    if (res.status === 429 || res.status >= 500) {
      backoffUntil = now + BACKOFF_MS;
      return { ok: false, status: res.status };
    }
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, pushed: entries.length };
  } catch (e) {
    backoffUntil = now + BACKOFF_MS;
    return { ok: false, error: true };
  }
}

/* ---- Pull + merge (server → store), newest-wins per mediaId ---- */

function sanitizeRemoteEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const mediaId = typeof raw.mediaId === 'string' ? raw.mediaId.trim() : '';
  if (!mediaId || mediaId.length > MAX_MEDIA_ID) return null;
  const ts = Number(raw.ts);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const percent = Number(raw.percent);
  const se = Number(raw.se);
  const ep = Number(raw.ep);
  const title = typeof raw.title === 'string'
    ? raw.title.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, MAX_TITLE)
    : '';
  return {
    mediaId,
    title,
    se: Number.isFinite(se) ? Math.max(0, Math.min(MAX_SEASON_EP, Math.round(se))) : null,
    ep: Number.isFinite(ep) ? Math.max(0, Math.min(MAX_SEASON_EP, Math.round(ep))) : null,
    percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : 0,
    ts
  };
}

/**
 * Patch an existing store entry from a newer remote one: keep every local
 * field the remote cannot know (poster, detailPath, real duration), move
 * the position to the remote percent when a local duration is known, and
 * refresh lastWatched so the rail re-sorts.
 */
function patchStoredFromRemote(entry, existing) {
  if (!existing) {
    // Thin entry: this device has never played the title, so its duration
    // is unknown. currentTime stays 0 (the player then starts fresh rather
    // than seeking to a fabricated second) and syncPercent carries the
    // progress until the first local play writes a real duration.
    return {
      movieId: entry.mediaId,
      subjectId: null,
      detailPath: null,
      movieTitle: entry.title,
      poster: null,
      isSeries: entry.se != null || entry.ep != null,
      seasonNumber: entry.se,
      episodeNumber: entry.ep,
      currentTime: 0,
      duration: 0,
      syncPercent: entry.percent,
      lastWatched: entry.ts
    };
  }
  const duration = Number(existing.duration) || 0;
  const remotePosition = duration > 0
    ? Math.min(duration - 1, Math.round((entry.percent / 100) * duration))
    : (Number(existing.currentTime) || 0);
  return {
    ...existing,
    movieTitle: existing.movieTitle || entry.title,
    isSeries: Boolean(existing.isSeries || entry.se != null || entry.ep != null),
    seasonNumber: entry.se != null ? entry.se : existing.seasonNumber,
    episodeNumber: entry.ep != null ? entry.ep : existing.episodeNumber,
    currentTime: remotePosition,
    syncPercent: entry.percent,
    lastWatched: entry.ts
  };
}

/**
 * Merge remote entries into the local store, NEWEST-WINS per mediaId
 * (tie → the local entry stays: deterministic, no churn). An entry that is
 * ≥95% watched means "finished on the other device" — the writer already
 * drops such entries locally, so the merge removes it here too. Returns
 * { changed, entries } with the merged list re-encoded for display/tests.
 */
export function mergeCwEntriesIntoStore(remoteEntries) {
  const map = readWatchProgressMap();
  let changed = 0;
  for (const raw of Array.isArray(remoteEntries) ? remoteEntries : []) {
    const entry = sanitizeRemoteEntry(raw);
    if (!entry) continue;
    const existing = map[entry.mediaId];
    const localTs = existing ? (Number(existing.lastWatched) || 0) : 0;
    if (existing && entry.ts <= localTs) continue; // newest-wins; tie → local
    if (entry.percent >= 95) {
      // Finished on the other device: drop it here. No local copy → nothing
      // to drop, and a completed title must never be re-created thin.
      if (existing) {
        delete map[entry.mediaId];
        changed++;
      }
      continue;
    }
    map[entry.mediaId] = patchStoredFromRemote(entry, existing || null);
    changed++;
  }
  if (changed) writeWatchProgressMap(map); // arms the debounced push-back
  return { changed, entries: buildSyncEntries(map) };
}

/**
 * Fetch the household list and merge it (newest-wins) into the local store.
 * Never throws; failures return ok:false and leave localStorage untouched.
 */
export async function pullCwSync() {
  const code = getCwSyncCode();
  if (!code || !isCwSyncEnabled()) return { ok: false, skipped: true, changed: 0, entries: [] };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    const res = await fetch(`${getApiBase()}/api/cw/${code}?t=${Date.now()}`, {
      signal: ctrl.signal,
      cache: 'no-store'
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, status: res.status, changed: 0, entries: [] };
    const data = await res.json();
    const remote = data && Array.isArray(data.entries) ? data.entries : [];
    const { changed, entries } = mergeCwEntriesIntoStore(remote);
    return { ok: true, changed, entries };
  } catch (e) {
    return { ok: false, error: true, changed: 0, entries: [] };
  }
}

/**
 * Boot/enable hook (App.jsx calls this once on mount):
 *   - installs the write watcher (idempotent): every POLL_MS it fingerprints
 *     the store; a change arms the debounced push. This is what notices the
 *     player's direct localStorage saves without touching VideoPlayer.jsx.
 *   - registers a last-chance flush when the page is hidden or closed, so a
 *     phone's last progress reaches the household before the WebView dies;
 *   - when a code is set and enabled, merges the household list once
 *     (best-effort) and returns that pull's result for the caller to act on.
 */
export function startCwSync() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  try { lastSeenRaw = localStorage.getItem(WATCH_KEY); } catch (e) { /* keep null */ }
  if (watcherId == null) {
    watcherId = setInterval(() => {
      try {
        if (!syncActive()) return;
        const raw = localStorage.getItem(WATCH_KEY);
        if (raw === lastSeenRaw) return;
        lastSeenRaw = raw;
        scheduleCwPush();
      } catch (e) { /* best-effort */ }
    }, POLL_MS);
    const flush = () => {
      try {
        if (!syncActive()) return;
        if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
        pushCwNow({ force: true });
      } catch (e) { /* best-effort */ }
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }
  return syncActive() ? pullCwSync() : Promise.resolve(null);
}
