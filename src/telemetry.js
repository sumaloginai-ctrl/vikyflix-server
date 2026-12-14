/**
 * Client failure capture — see docs/telemetry.md.
 *
 * Every user-facing failure is reported as a small structured event:
 * JS crashes, HLS/video errors, API failures, update download/install
 * failures. Events are queued in localStorage (bounded) and shipped in
 * batches to POST /api/telemetry/events; the server answers 204 always.
 *
 * Hard rules:
 *  - capture must never throw into the app, never block rendering/playback;
 *  - no PII, no tokens, no full URLs with secrets (server re-sanitizes too).
 */
import { API_BASE, IS_NATIVE_APP } from './config.js';
import { describeDevice } from './device.js';

const QUEUE_KEY = 'vf_telq_v1';
const SESSION_KEY = 'vf_tsess_v1';
const INSTALL_KEY = 'vf_install_id';
const MAX_QUEUE = 100;
const BATCH = 20;
const FLUSH_MS = 30000;
const DEDUPE_MS = 60000;

let started = false;
let sessionId = 'anon';
let timer = null;
let flushing = false; // one in-flight batch at a time (see flushTelemetry)
const seen = new Map(); // signature -> last report ms (in-memory dedupe)
// ERR-5 retry storm: stale/dead MovieBox ids used to emit one player_error
// per video reload, forever. Cap the whole player_error class at ONE event
// per mediaId per page session (in-memory set = page-session scope).
const playerErrorMediaIds = new Set();

function nowStamp() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function getSessionId() {
  try {
    let s = sessionStorage.getItem(SESSION_KEY);
    if (!s) {
      s = Math.random().toString(36).slice(2) + Date.now().toString(36);
      sessionStorage.setItem(SESSION_KEY, s);
    }
    return s;
  } catch (e) {
    return 'anon';
  }
}

/**
 * Stable-but-anonymous per-install id (random, generated once, stored on the
 * device). No account, name, phone number, email or IP is ever attached.
 * It exists so the server can count "3 installs affected" instead of 30 events.
 */
export function getInstallId() {
  try {
    let id = localStorage.getItem(INSTALL_KEY);
    if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
      id = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : 'vf' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(INSTALL_KEY, id);
    }
    return id;
  } catch (e) {
    return 'anon';
  }
}

/** Short code a user can read to support, e.g. "VF-4A9C21" — not a password. */
export function getSupportCode() {
  try {
    const tail = getInstallId().replace(/[^A-Za-z0-9]/g, '').slice(-6).toUpperCase();
    return `VF-${tail || 'UNKNOWN'}`;
  } catch (e) {
    return 'VF-UNKNOWN';
  }
}

function platformName() {
  try {
    if (IS_NATIVE_APP) {
      const ua = navigator.userAgent || '';
      if (/MovieFlixTV|TV|BRAVIA|AFT|FireTV|Broadcast|Android TV/i.test(ua) || ua.includes('CrKey')) return 'tv';
      return 'android';
    }
  } catch (e) {
    /* ignore */
  }
  return 'web';
}

function appContext() {
  const info = (typeof window !== 'undefined' && window.__VF_APP_INFO) || {};
  let versionName = info.versionName;
  let versionCode = info.versionCode;
  // Failures can happen before the version manifest loads; read the installed
  // APK version from the native bridge so reports always say which build failed.
  try {
    const bridge = typeof window !== 'undefined' ? window.AndroidStreamBridge : null;
    if (!versionName && bridge && typeof bridge.getAppVersionName === 'function') versionName = bridge.getAppVersionName();
    if (!versionCode && bridge && typeof bridge.getAppVersionCode === 'function') versionCode = bridge.getAppVersionCode();
  } catch (e) { /* bridge unavailable on web */ }
  return {
    appVersion: versionName || undefined,
    versionCode: versionCode || undefined
  };
}

function readQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function writeQueue(queue) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue.slice(-MAX_QUEUE)));
  } catch (e) {
    /* quota/full or private mode: drop silently */
  }
}

function sigOf(event) {
  return [event.cls, event.kind, event.code, event.route, event.msg, event.src].join('|');
}

function enqueue(event) {
  const sig = sigOf(event);
  const last = seen.get(sig);
  const t = Date.now();
  if (last && t - last < DEDUPE_MS) return;
  seen.set(sig, t);
  if (seen.size > 200) seen.clear();

  const queue = readQueue();
  queue.push(event);
  writeQueue(queue);
  scheduleFlush();
}

/** Public: report any classified failure. Never throws. */
export function reportFailure(fields) {
  try {
    if (typeof window === 'undefined' || !fields || !fields.cls) return;
    const context = appContext();
    const event = Object.assign({}, context, fields, {
      ts: new Date().toISOString(),
      sessionId,
      installId: getInstallId(),
      device: describeDevice(),
      platform: fields.platform || platformName(),
      // Explicit fields win over the app context so an install event can name
      // the version it was installing (the context names the running build).
      appVersion: fields.appVersion || context.appVersion,
      versionCode: fields.versionCode || context.versionCode
    });
    enqueue(event);
  } catch (e) {
    /* never break the app for telemetry */
  }
}

export function reportApiError(route, status, method) {
  reportFailure({
    cls: 'api_error',
    kind: 'http_error',
    route,
    code: status ? String(status) : 'network_error',
    detail: method ? `${method} ${status || 'network'}` : undefined,
    src: 'fetch'
  });
}

export function reportPlayerError(detail) {
  try {
    const mediaId = detail && detail.mediaId;
    if (mediaId) {
      const key = String(mediaId);
      if (playerErrorMediaIds.has(key)) return; // ERR-5: max 1 per mediaId per page session
      playerErrorMediaIds.add(key);
    }
  } catch (e) {
    /* never break the app for telemetry */
  }
  reportFailure({
    cls: 'player_error',
    kind: (detail && detail.kind) || 'video_error',
    code: detail && detail.code !== undefined ? String(detail.code) : undefined,
    mediaId: detail && detail.mediaId,
    detail: detail && detail.detail
  });
}

export function reportAppError(kind, detail, src) {
  reportFailure({
    cls: 'app_error',
    kind: kind || 'uncaught_error',
    detail,
    src: src || 'window'
  });
}

// ---------------------------------------------------------------------------
// Android APK install telemetry (docs/telemetry.md stage 3)
//
// The native installer (MainActivity + InstallOutcomeStore) reports the exact
// result - success / user cancel / blocked / parse or storage failure - through
// a 'vf-install-outcome' CustomEvent, and persists the last result so the next
// launch can report it after the install replaced this process. The pending
// attempt is mirrored in localStorage because the browser install path (F-48
// fallback) never reaches native code: on the next launch a version change is
// the only success signal available for that channel.
// ---------------------------------------------------------------------------
const INSTALL_PENDING_KEY = 'vf_ota_pending_install_v1';
const INSTALL_ACK_KEY = 'vf_ota_outcome_ack_v1';
// Persistent de-dupe markers for the install lifecycle (2026-12-15 spam fix):
//  - install_started: at most one event per (installId, fromVersion,
//    toVersion, channel), across retries, re-renders and boots;
//  - install_outcome.success inferred from a version change on next launch:
//    at most one per target version, ever.
const INSTALL_STARTED_KEYS = 'vf_ota_started_dedupe_v1';
const INSTALL_SUCCESS_ACK_KEY = 'vf_ota_success_ack_v1';
const INSTALL_ACK_MAX = 12;
const INSTALL_UNKNOWN_AFTER_MS = 10 * 60 * 1000;

function toVersionNumber(value) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function currentVersionCode() {
  try {
    const bridge = typeof window !== 'undefined' ? window.AndroidStreamBridge : null;
    if (bridge && typeof bridge.getAppVersionCode === 'function') {
      return toVersionNumber(bridge.getAppVersionCode());
    }
  } catch (e) { /* bridge unavailable on web */ }
  return 0;
}

function readLocalJson(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    return null;
  }
}

function writeLocalJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) { /* quota/private mode: drop the recovery copy */ }
}

// Outcome ids already reported (native result records and inferred boot
// successes). A bounded list so acknowledging one result can never un-ack a
// different persisted outcome; the old single-string format is still read.
function readInstallAcks() {
  try {
    const raw = localStorage.getItem(INSTALL_ACK_KEY) || '';
    if (!raw) return [];
    if (raw.charAt(0) === '[') {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(x => typeof x === 'string' && x) : [];
    }
    return [raw];
  } catch (e) {
    return [];
  }
}

function hasInstallAck(oid) {
  return Boolean(oid) && readInstallAcks().includes(String(oid));
}

function writeInstallAck(oid) {
  try {
    if (!oid) return;
    const id = String(oid);
    const list = readInstallAcks().filter(x => x !== id);
    list.push(id);
    while (list.length > INSTALL_ACK_MAX) list.shift();
    localStorage.setItem(INSTALL_ACK_KEY, JSON.stringify(list));
  } catch (e) { /* ignore */ }
}

// install_started de-dupe: persisted tuple keys + in-memory mirror for private
// mode / quota failures where localStorage cannot keep the marker.
const startedKeysThisSession = new Set();

function startedDedupeKey(installId, fromVersion, toVersion, channel) {
  return [installId || 'anon', fromVersion, toVersion, channel].join('|');
}

function readStartedKeys() {
  try {
    const raw = localStorage.getItem(INSTALL_STARTED_KEYS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(x => typeof x === 'string') : [];
  } catch (e) {
    return [];
  }
}

function rememberStartedKey(key) {
  try {
    const keys = readStartedKeys().filter(x => x !== key);
    keys.push(key);
    while (keys.length > INSTALL_ACK_MAX) keys.shift();
    localStorage.setItem(INSTALL_STARTED_KEYS, JSON.stringify(keys));
  } catch (e) { /* ignore */ }
}

// "Version change on next launch" success is acknowledged per target version:
// it is not proof of a fresh install, so it must never be re-reported by a
// later boot or by a re-armed pending attempt.
function readSuccessAcks() {
  try {
    const raw = localStorage.getItem(INSTALL_SUCCESS_ACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(v => toVersionNumber(v)).filter(n => n > 0) : [];
  } catch (e) {
    return [];
  }
}

function hasSuccessAck(targetVersion) {
  const target = toVersionNumber(targetVersion);
  return target > 0 && readSuccessAcks().includes(target);
}

function writeSuccessAck(targetVersion) {
  try {
    const target = toVersionNumber(targetVersion);
    if (!target) return;
    const list = readSuccessAcks().filter(n => n !== target);
    list.push(target);
    while (list.length > INSTALL_ACK_MAX) list.shift();
    localStorage.setItem(INSTALL_SUCCESS_ACK_KEY, JSON.stringify(list));
  } catch (e) { /* ignore */ }
}

function clearInstallPending() {
  try {
    localStorage.removeItem(INSTALL_PENDING_KEY);
  } catch (e) { /* ignore */ }
}

/**
 * Clear the mirrored attempt only if it belongs to this result (it started
 * before the outcome). A newer browser-path attempt keeps its marker so its own
 * next-boot success/unknown inference is not swallowed.
 */
function clearPendingForOutcome(detail) {
  const marker = readLocalJson(INSTALL_PENDING_KEY);
  const outcomeAt = toVersionNumber(detail && detail.timestamp);
  if (!marker || !outcomeAt || !toVersionNumber(marker.startedAt)
      || toVersionNumber(marker.startedAt) <= outcomeAt) {
    clearInstallPending();
  }
}

/** Strip control chars and filesystem/URL paths from a native message. */
function cleanInstallMessage(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/(?:[A-Za-z]:\\|\/)[^\s"']*/g, '[path]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function installOutcomeMessage(status, detail) {
  const provided = cleanInstallMessage(detail && detail.message);
  if (provided) return provided;
  switch (status) {
    case 'success': return 'Update installed';
    case 'user_cancelled': return 'User cancelled the installation';
    case 'aborted': return 'Installation was aborted';
    case 'blocked': return 'Installation blocked by the system';
    case 'failure': return 'Installation failed';
    default: return 'Install result not received';
  }
}

/** One install result -> install_outcome event (status + statusCode + version). */
function reportInstallOutcome(detail, source) {
  try {
    if (!detail || !detail.status) return;
    const status = String(detail.status).toLowerCase();
    let code = detail.statusCode === undefined || detail.statusCode === null
      ? ''
      : String(detail.statusCode);
    if (!code) code = status === 'unknown' ? 'no_result' : status;
    const channel = detail.channel ? String(detail.channel).slice(0, 40) : 'unknown';
    const legacy = detail.legacyStatusCode === undefined || detail.legacyStatusCode === null
      ? ''
      : String(detail.legacyStatusCode);
    const toVersion = toVersionNumber(detail.versionCode);
    const fromVersion = toVersionNumber(detail.fromVersionCode);
    const elapsed = toVersionNumber(detail.elapsedMs);
    reportFailure({
      cls: 'install_outcome',
      kind: status,
      code,
      msg: installOutcomeMessage(status, detail),
      versionCode: toVersion || undefined,
      detail: ('channel=' + channel + ';from=' + fromVersion + ';to=' + toVersion
        + ';elapsedMs=' + elapsed + ';legacy=' + legacy + ';via=' + (source || 'native')).slice(0, 280),
      src: source || 'native_bridge'
    });
  } catch (e) { /* never break the app for telemetry */ }
}

/**
 * Report that the installer was launched (native PackageInstaller handoff or
 * the browser fallback) and remember the attempt for next-boot recovery.
 * Called from AppUpdateModal at the exact handoff branches, from the user's
 * Update tap only.
 *
 * At most ONE install_started per (installId, fromVersion, toVersion, channel):
 * the tuple is persisted when the event is first queued, so a modal re-render,
 * a retry tap on the same build, a poll tick or a later boot cannot emit a
 * duplicate. The pending attempt marker is still refreshed so a genuine retry
 * can be confirmed on the next launch.
 */
export function reportInstallStarted(info) {
  try {
    if (typeof window === 'undefined' || !info) return;
    const channel = String(info.channel || 'native').slice(0, 32);
    const toVersion = toVersionNumber(info.toVersionCode);
    const fromVersion = toVersionNumber(info.fromVersionCode) || currentVersionCode();
    const packageName = info.packageName ? String(info.packageName).slice(0, 60) : '';
    writeLocalJson(INSTALL_PENDING_KEY, {
      oid: 'start-' + Date.now().toString(36),
      startedAt: Date.now(),
      channel,
      fromVersionCode: fromVersion,
      toVersionCode: toVersion,
      packageName
    });
    const dedupeKey = startedDedupeKey(getInstallId(), fromVersion, toVersion, channel);
    if (startedKeysThisSession.has(dedupeKey) || readStartedKeys().includes(dedupeKey)) return;
    startedKeysThisSession.add(dedupeKey);
    rememberStartedKey(dedupeKey);
    reportFailure({
      cls: 'install_started',
      kind: channel,
      code: 'installer_launched',
      msg: 'Installer handoff started',
      versionCode: toVersion || undefined,
      detail: ('channel=' + channel + ';from=' + fromVersion + ';to=' + toVersion
        + ';canInstallApks=' + (info.canInstallApks === true ? 'true' : 'false')
        + (packageName ? ';pkg=' + packageName : '')).slice(0, 280),
      src: 'update_modal'
    });
  } catch (e) { /* never break the update flow for telemetry */ }
}

/** Deliver one native result exactly once (de-duped by the record oid). */
function handleInstallOutcome(detail, source) {
  try {
    if (!detail || !detail.status) return;
    const oid = detail.oid ? String(detail.oid) : '';
    if (oid && hasInstallAck(oid)) {
      clearPendingForOutcome(detail);
      return;
    }
    reportInstallOutcome(detail, source || 'native_bridge');
    if (oid) writeInstallAck(oid);
    // A confirmed success for a target version also closes the version-change
    // inference for that target: a later boot must not report success again.
    if (String(detail.status).toLowerCase() === 'success') writeSuccessAck(detail.versionCode);
    // Clear the mirrored attempt only if it belongs to this result (it started
    // before the outcome). A newer browser-path attempt keeps its marker so its
    // own next-boot success/unknown inference is not swallowed.
    clearPendingForOutcome(detail);
  } catch (e) { /* ignore */ }
}

/** Boot-time recovery: native persisted result first, then the web mirror. */
function flushInstallState() {
  try {
    if (typeof window === 'undefined') return;
    let nativeOutcome = null;
    const bridge = window.AndroidStreamBridge;
    if (bridge && typeof bridge.getInstallOutcome === 'function') {
      try {
        const raw = bridge.getInstallOutcome();
        if (raw && raw !== 'null' && raw.length > 2) nativeOutcome = JSON.parse(raw);
      } catch (e) {
        nativeOutcome = null;
      }
    }
    if (nativeOutcome && nativeOutcome.status
        && !hasInstallAck(nativeOutcome.oid)) {
      handleInstallOutcome(nativeOutcome, 'native_boot');
      return;
    }
    const pending = readLocalJson(INSTALL_PENDING_KEY);
    if (!pending || !toVersionNumber(pending.startedAt)) return;
    const target = toVersionNumber(pending.toVersionCode);
    const current = currentVersionCode();
    if (!current) return; // no version source here: keep the marker for the app
    if (target && current >= target) {
      const oid = 'boot-success-' + String(pending.oid || pending.startedAt);
      // One success per target version, ever (persisted acknowledgement): a
      // version change is not proof of a fresh install, so a later boot or a
      // re-armed pending attempt must not emit another install_outcome.success.
      if (!hasSuccessAck(target) && !hasInstallAck(oid)) {
        reportInstallOutcome({
          status: 'success',
          statusCode: 0,
          versionCode: target,
          fromVersionCode: pending.fromVersionCode,
          channel: pending.channel || 'web_boot',
          message: 'Update installed (confirmed by version change on next launch)'
        }, 'web_boot');
        writeSuccessAck(target);
        writeInstallAck(oid);
      }
      clearInstallPending();
      return;
    }
    const age = Date.now() - toVersionNumber(pending.startedAt);
    if (age > INSTALL_UNKNOWN_AFTER_MS) {
      const oid = 'boot-unknown-' + String(pending.oid || pending.startedAt);
      if (!hasInstallAck(oid)) {
        reportInstallOutcome({
          status: 'unknown',
          statusCode: -2,
          versionCode: target,
          fromVersionCode: pending.fromVersionCode,
          channel: pending.channel || 'web_boot',
          message: 'Install result not received'
        }, 'web_boot');
        writeInstallAck(oid);
      }
      clearInstallPending();
    }
  } catch (e) {
    /* boot capture must never break the app */
  }
}

function initInstallOutcomeCapture() {
  try {
    if (typeof window === 'undefined') return;
    window.addEventListener('vf-install-outcome', (event) => {
      try {
        handleInstallOutcome(event && event.detail, 'native_bridge');
      } catch (e) { /* ignore */ }
    });
    flushInstallState();
    // onCreate/onResume can persist a result a moment after the WebView boots;
    // a second pass catches it without a reload (the oid ack de-dupes).
    setTimeout(flushInstallState, 3000);
  } catch (e) {
    /* never block boot */
  }
}

/**
 * Drop exactly the queue entries that were sent, by their `_qid`. `sentEntries`
 * must be the queued originals (with `_qid`), NOT the stripped wire copies:
 * passing the stripped copies made `ids = Set{undefined}`, so no entry ever
 * matched, the queue never drained and its head was re-sent on every flush
 * (the 2026-12-15 install-telemetry spam loop). Entries enqueued while the
 * request was in flight have no/other `_qid` and are kept.
 */
function removeBatch(sentEntries) {
  try {
    const ids = new Set((sentEntries || []).map(e => e._qid).filter(Boolean));
    if (!ids.size) return;
    const queue = readQueue().filter(e => !ids.has(e._qid));
    writeQueue(queue);
  } catch (e) { /* ignore */ }
}

function sendBatch(events, sentEntries) {
  const payload = JSON.stringify({ events });
  const url = `${API_BASE}/api/telemetry/events`;
  const done = () => { flushing = false; };
  try {
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
      cache: 'no-store'
    })
      .then(res => {
        if (res.ok || res.status === 204) removeBatch(sentEntries);
        done();
      })
      .catch(() => { done(); /* keep queued; retried on the next flush */ });
  } catch (e) {
    done(); /* fetch unavailable: keep queued */
  }
}

export function flushTelemetry() {
  try {
    // Never overlap sends: a second flush while the first 204 is still in
    // flight would re-assign `_qid`s and send the same events twice.
    if (flushing) return;
    const queue = readQueue();
    if (!queue.length) return;
    const batch = queue.slice(0, BATCH).map(e => Object.assign({ _qid: nowStamp() }, e));
    // Persist the assigned ids so a successful send can remove exactly these.
    const rest = queue.slice(BATCH);
    writeQueue(batch.concat(rest));
    flushing = true;
    sendBatch(batch.map(e => {
      const copy = Object.assign({}, e);
      delete copy._qid;
      return copy;
    }), batch);
  } catch (e) {
    flushing = false;
  }
}

function scheduleFlush() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    flushTelemetry();
  }, 2500);
}

/** Call once from main.jsx before rendering. Never throws. */
export function initTelemetry() {
  try {
    if (started || typeof window === 'undefined') return;
    started = true;
    sessionId = getSessionId();
    try { window.__VF_SUPPORT_CODE = getSupportCode(); } catch (e) { /* ignore */ }

    window.addEventListener('error', (event) => {
      reportAppError('uncaught_error', event.message || 'unknown error', 'window');
    });

    window.addEventListener('unhandledrejection', (event) => {
      const reason = event.reason;
      const detail = reason && (reason.message || String(reason));
      reportAppError('unhandled_rejection', detail, 'promise');
    });

    window.addEventListener('pagehide', () => flushTelemetry());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushTelemetry();
    });

    initInstallOutcomeCapture();

    setInterval(flushTelemetry, FLUSH_MS);
    setTimeout(flushTelemetry, 4000);
  } catch (e) {
    /* telemetry must never block boot */
  }
}
