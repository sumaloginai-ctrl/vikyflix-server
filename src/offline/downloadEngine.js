/**
 * Offline download engine.
 *
 * Downloads a MovieBox title through the existing stream proxy
 * (/api/moviebox/stream/:id) with HTTP Range requests, so the SAME resolved
 * stream the player uses is saved as one local file. Design:
 *
 *  - RESOLVE: one HEAD against the resolve endpoint first, mirroring the
 *    player's ERR-5 dead-title probe (404 = unavailable, one cache-buster
 *    retry per title). Then one no-Range GET whose headers give the exact
 *    byte size (Content-Length is a CORS-safelisted response header, so it is
 *    readable cross-origin from the APK/WebView too) and the true status for
 *    dead titles; the body is cancelled immediately.
 *  - CHUNKS: 4 MB Range requests (`Range: bytes=start-end`). The proxy
 *    forwards Range upstream; every chunk is checked against its
 *    Content-Length and, when exposed (same-origin), Content-Range. Retries
 *    with backoff on network/429/5xx; abortable at any point.
 *  - RESUME: the byte count is checkpointed after every chunk. OPFS writes at
 *    an absolute offset; IndexedDB chunks are keyed by offset — either way a
 *    resumed download overwrites the interrupted chunk instead of appending a
 *    duplicate, and the total byte count is verified before the title is
 *    marked done.
 *  - QUEUE: concurrency 1-2 (default 2), FIFO. Pause/resume/cancel/delete.
 *    Nothing auto-starts after an app restart: in-flight downloads and
 *    restored queue entries become `paused` so a phone unlocking on mobile
 *    data never starts a surprise transfer. Cap default 8 GB; when a start
 *    would cross it the engine refuses and returns an LRU suggestion — it
 *    NEVER deletes anything by itself.
 *  - STORAGE: see storage.js (OPFS preferred, IndexedDB fallback; no new npm
 *    dependency, `@capacitor/filesystem` is not installed in this repo).
 *
 * Public API (also re-exported by ./index.js):
 *   initOffline, subscribeOffline, getOfflineSnapshot
 *   probeSource, enqueueDownload, pauseDownload, resumeDownload, deleteDownload
 *   setStorageCapBytes, setDownloadConcurrency, refreshStorageEstimate
 *   getOfflineSource, revokeOfflineSource
 */

import {
  DEFAULT_CAP_BYTES,
  readAllDownloads,
  writeDownloadRecord,
  deleteDownloadRecord,
  readOfflineSettings,
  writeOfflineSettings,
  getPayloadBackend,
  getPayloadBackendName,
  isOfflineDbUnavailable,
  estimateStorage,
  requestPersistentStorage
} from './storage';
import { getApiBase } from '../config';
import {
  DEFAULT_OFFLINE_QUALITY,
  OFFLINE_QUALITIES,
  buildStreamUrl,
  defaultEditionSubjectId,
  downloadSupport,
  estimateBytes,
  resolveEdition,
  streamPathForParts
} from './source';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

// 4 MB keeps a chunk short enough that pause/stop reacts quickly, while the
// proxy still streams one contiguous upstream range per request.
const CHUNK_SIZE = 4 * 1024 * 1024;
const CHUNK_RETRIES = 4;
const RETRY_DELAYS_MS = [800, 2000, 4500];
const CHUNK_TIMEOUT_MS = 120000;       // one chunk, headers + body
const PROBE_TIMEOUT_MS = 45000;        // resolve can legitimately take ~30s cold
const HEAD_TIMEOUT_MS = 3000;          // matches the player's resolve probe
const WHOLE_STALL_TIMEOUT_MS = 90000;  // no-range fallback: 90s without a byte
const EMIT_THROTTLE_MS = 150;
const MIN_CAP_BYTES = 512 * 1024 * 1024;      // 512 MB
const MAX_CAP_BYTES = 512 * 1024 * 1024 * 1024; // 512 GB

/* ------------------------------------------------------------------ */
/* Module state                                                        */
/* ------------------------------------------------------------------ */

let initialized = false;
let initPromise = null;
let storageError = '';
let downloads = [];
let settings = { capBytes: DEFAULT_CAP_BYTES, concurrency: 2 };
let deviceStorage = { usage: 0, quota: 0 };
let snapshot = null;
let snapshotVersion = 0;
let emitTimer = null;
const listeners = new Set();
const activeRuns = new Map(); // downloadId -> { controller, promise }
const deletedIds = new Set();
const sourceCache = new Map(); // downloadId -> offline source object

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function cloneRecord(record) {
  return { ...record };
}

function isTracked(record) {
  if (!record || deletedIds.has(record.id)) return false;
  return downloads.indexOf(record) >= 0;
}

function emit(immediate) {
  if (immediate) {
    if (emitTimer) { clearTimeout(emitTimer); emitTimer = null; }
    snapshot = buildSnapshot();
    notify();
    return;
  }
  if (emitTimer) return;
  emitTimer = setTimeout(() => {
    emitTimer = null;
    snapshot = buildSnapshot();
    notify();
  }, EMIT_THROTTLE_MS);
}

function emitProgress() {
  emit(false);
}

function notify() {
  listeners.forEach((fn) => {
    try { fn(); } catch (e) { /* a subscriber must never break the engine */ }
  });
}

function buildSummary() {
  const counts = { queued: 0, downloading: 0, paused: 0, done: 0, failed: 0 };
  let downloadBytes = 0;
  let doneBytes = 0;
  for (let i = 0; i < downloads.length; i++) {
    const rec = downloads[i];
    if (counts[rec.status] != null) counts[rec.status] += 1;
    downloadBytes += Math.max(0, Number(rec.bytes) || 0);
    if (rec.status === 'done') doneBytes += Math.max(0, Number(rec.bytes) || 0);
  }
  const capBytes = settings.capBytes;
  return {
    counts,
    count: downloads.length,
    downloadBytes,
    doneBytes,
    capBytes,
    freeBytes: Math.max(0, capBytes - downloadBytes),
    overCap: downloadBytes > capBytes,
    activeCount: counts.downloading + counts.queued
  };
}

function buildSnapshot() {
  snapshotVersion += 1;
  return {
    version: snapshotVersion,
    ready: initialized,
    downloads: downloads.map(cloneRecord),
    settings: { ...settings },
    summary: buildSummary(),
    deviceStorage: { ...deviceStorage },
    storageBackend: getPayloadBackendName(),
    storageError
  };
}

function persistRecord(record) {
  if (!record || deletedIds.has(record.id)) return Promise.resolve(false);
  return writeDownloadRecord(cloneRecord(record));
}

function streamUrlFor(record) {
  return `${getApiBase()}${streamPathForParts(record.mediaId, record.audioSubjectId, record.quality)}`;
}

function retryDelay(attempt, signal) {
  const base = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
  const delay = base + Math.floor(Math.random() * 250);
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(abortError()); return; }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, delay);
    const onAbort = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(abortError());
    };
    if (signal) signal.addEventListener('abort', onAbort);
  });
}

function abortError() {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function readHeaderNumber(response, name) {
  try {
    const raw = response.headers.get(name);
    if (!raw) return 0;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch (e) {
    return 0;
  }
}

/** Parse `Content-Range: bytes start-end/total` when the browser exposes it. */
function readContentRange(response) {
  try {
    const raw = response.headers.get('content-range');
    if (!raw) return null;
    const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(raw).trim());
    if (!match) return null;
    const total = match[3] === '*' ? 0 : Number(match[3]);
    return {
      start: Number(match[1]),
      end: Number(match[2]),
      total: Number.isFinite(total) ? total : 0
    };
  } catch (e) {
    return null;
  }
}

function makeRecordKey(mediaId, audioSubjectId, quality) {
  return `${String(mediaId)}::${audioSubjectId || 'original'}::${quality}`;
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!raw.key || !raw.id || !raw.mediaId) return null;
  const record = { ...raw };
  record.bytes = Math.max(0, Number(record.bytes) || 0);
  record.totalBytes = Math.max(0, Number(record.totalBytes) || 0);
  record.estimatedBytes = Math.max(0, Number(record.estimatedBytes) || 0);
  record.runtime = Math.max(0, Number(record.runtime) || 0);
  record.createdAt = Number(record.createdAt) || Date.now();
  record.updatedAt = Number(record.updatedAt) || record.createdAt;
  record.downloadedAt = Number(record.downloadedAt) || 0;
  record.lastAccessAt = Number(record.lastAccessAt) || 0;
  record.audioIndex = record.audioIndex == null ? null : Number(record.audioIndex);
  record.isDefaultEdition = record.isDefaultEdition !== false;
  record.audioSubjectId = record.audioSubjectId ? String(record.audioSubjectId) : null;
  record.title = String(record.title || 'Untitled');
  record.poster = String(record.poster || '');
  record.year = String(record.year || '');
  record.audioLabel = String(record.audioLabel || 'Original audio');
  record.quality = OFFLINE_QUALITIES.some((q) => q.id === record.quality)
    ? record.quality
    : DEFAULT_OFFLINE_QUALITY;
  record.mime = String(record.mime || 'video/mp4');
  record.resolution = String(record.resolution || '');
  record.error = String(record.error || '');
  if (['queued', 'downloading', 'paused', 'done', 'failed'].indexOf(record.status) < 0) {
    record.status = 'paused';
  }
  if (record.status === 'done' && !record.downloadedAt) record.downloadedAt = record.updatedAt;
  return record;
}

/* ------------------------------------------------------------------ */
/* Init + subscription                                                 */
/* ------------------------------------------------------------------ */

/**
 * Load persisted downloads/settings once. Safe to call from anywhere; never
 * rejects. Restored `downloading`/`queued` rows become `paused` (no surprise
 * background transfer after an app restart).
 */
export function initOffline() {
  if (initialized) return Promise.resolve(getOfflineSnapshot());
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const results = await Promise.all([
        readAllDownloads(),
        readOfflineSettings(),
        estimateStorage()
      ]);
      settings = results[1] || settings;
      deviceStorage = results[2] || deviceStorage;
      // Resolve the payload backend now (OPFS / IndexedDB / memory) so the
      // storage line in the UI tells the truth on the first paint instead of
      // showing a "preparing" placeholder until the first download.
      await getPayloadBackend();
      if (isOfflineDbUnavailable()) {
        storageError = 'This browser blocked the downloads database, so downloads only last until this tab closes.';
      }
      const restored = [];
      const rows = Array.isArray(results[0]) ? results[0] : [];
      for (let i = 0; i < rows.length; i++) {
        const record = normalizeRecord(rows[i]);
        if (!record) continue;
        if (record.status === 'downloading' || record.status === 'queued') {
          record.status = 'paused';
          record.error = record.error || 'Paused when the app closed.';
          record.updatedAt = Date.now();
          restored.push(record);
        }
        downloads.push(record);
      }
      downloads.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      await Promise.all(restored.map((record) => persistRecord(record)));
    } catch (e) {
      storageError = 'Offline storage could not be opened on this device.';
      downloads = [];
    }
    initialized = true;
    emit(true);
    return getOfflineSnapshot();
  })().catch((e) => {
    // Belt and braces: the block above already catches; this keeps the
    // promise from ever rejecting into a caller.
    initialized = true;
    storageError = storageError || 'Offline storage is unavailable.';
    emit(true);
    return getOfflineSnapshot();
  });
  return initPromise;
}

/** Subscribe to engine state. Returns an unsubscribe function. */
export function subscribeOffline(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Stable snapshot for useSyncExternalStore — same object until state changes. */
export function getOfflineSnapshot() {
  if (!snapshot) snapshot = buildSnapshot();
  return snapshot;
}

/* ------------------------------------------------------------------ */
/* Availability probe ("what will be downloaded")                      */
/* ------------------------------------------------------------------ */

/**
 * One HEAD, mirroring VideoPlayer.jsx's ERR-5 resolve probe: 404 means the
 * title has no playable stream (the proxy answers that for dead ids and for
 * "no playable stream (checked recently)"). Busy hosts (5xx) and an
 * unreadable probe (CORS/native bridge) are inconclusive — the GET probe that
 * follows is decisive. One cache-busting retry per call.
 */
async function headGate(url) {
  const once = async (target) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try { controller.abort(); } catch (e) { /* already aborted */ }
    }, HEAD_TIMEOUT_MS);
    try {
      const res = await fetch(target, { method: 'HEAD', cache: 'no-store', signal: controller.signal });
      if (res.ok || res.status === 206 || res.status === 416) return 'ok';
      if (res.status === 404) return '404';
      return 'inconclusive';
    } catch (e) {
      return 'inconclusive';
    } finally {
      clearTimeout(timer);
    }
  };
  const first = await once(url);
  if (first !== '404') return first;
  const bustUrl = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'r=' + Date.now();
  const second = await once(bustUrl);
  if (second === 'ok') return 'ok';
  return second === '404' ? 'unavailable' : 'inconclusive';
}

/** Bytes of completed downloads, the cap, and the LRU suggestion. */
export function suggestLruFor(neededBytes) {
  const needed = Math.max(0, Number(neededBytes) || 0);
  const used = downloads.reduce((sum, rec) => sum + Math.max(0, Number(rec.bytes) || 0), 0);
  const shortage = Math.max(0, used + needed - settings.capBytes);
  if (shortage <= 0) return { ids: [], titles: [], freedBytes: 0 };
  const candidates = downloads
    .filter((rec) => rec.status === 'done')
    .sort((a, b) => (a.lastAccessAt || a.downloadedAt || a.createdAt) -
      (b.lastAccessAt || b.downloadedAt || b.createdAt));
  const picks = [];
  let freed = 0;
  for (let i = 0; i < candidates.length; i++) {
    const rec = candidates[i];
    picks.push({ id: rec.id, title: rec.title, bytes: rec.bytes });
    freed += Math.max(0, Number(rec.bytes) || 0);
    if (freed >= shortage) break;
  }
  return {
    ids: picks.map((p) => p.id),
    titles: picks.map((p) => p.title),
    freedBytes: freed,
    shortageBytes: shortage
  };
}

/**
 * Check a title + edition + quality BEFORE anything is saved: is it
 * available, how big is it, and does it still fit the storage cap?
 * Returns `{ ok, availability, totalBytes, estimatedBytes, ... }`; never
 * throws (a network failure is a retryable result, not an exception).
 */
export async function probeSource({ media, audioIndex, quality }) {
  await initOffline();
  const support = downloadSupport(media);
  if (!support.supported) {
    return { ok: false, availability: 'unsupported', error: support.reason };
  }
  const chosenQuality = OFFLINE_QUALITIES.some((q) => q.id === quality)
    ? quality
    : DEFAULT_OFFLINE_QUALITY;
  const edition = resolveEdition(media, audioIndex);
  const url = buildStreamUrl(media, edition.audioSubjectId, chosenQuality);
  const estimatedBytes = estimateBytes(media, chosenQuality);

  const gate = await headGate(url);
  if (gate === 'unavailable') {
    return {
      ok: false,
      availability: 'unavailable',
      error: 'This title has no playable stream right now, so it can\u2019t be downloaded.'
    };
  }

  // Size + real status: a plain GET resolves the stream and exposes
  // Content-Length (CORS-safelisted). The body is cancelled at the headers.
  let totalBytes = 0;
  let mime = 'video/mp4';
  let resolution = '';
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try { controller.abort(); } catch (e) { /* already aborted */ }
  }, PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
    const status = res.status;
    totalBytes = readHeaderNumber(res, 'content-length');
    const contentType = res.headers.get('content-type') || '';
    if (contentType.indexOf('video/') === 0) mime = contentType.split(';')[0].trim();
    resolution = res.headers.get('x-stream-resolution') || '';
    try {
      if (res.body && typeof res.body.cancel === 'function') await res.body.cancel();
    } catch (e) { /* headers are all we needed */ }
    if (status === 404 || status === 410) {
      return {
        ok: false,
        availability: 'unavailable',
        error: 'This title has no playable stream right now, so it can\u2019t be downloaded.'
      };
    }
    if (status === 429 || status >= 500) {
      return {
        ok: false,
        availability: 'retryable',
        error: 'The stream host is busy right now (' + status + '). Try again in a moment.'
      };
    }
    if (status !== 200 && status !== 206) {
      return {
        ok: false,
        availability: 'retryable',
        error: 'The stream host answered ' + status + '. Try again in a moment.'
      };
    }
  } catch (e) {
    try { controller.abort(); } catch (e2) { /* already aborted */ }
    const timedOut = controller.signal.aborted && e && e.name === 'AbortError';
    return {
      ok: false,
      availability: 'retryable',
      error: timedOut
        ? 'The stream host took too long to answer. Try again.'
        : 'Could not reach the stream host. Check your connection and try again.'
    };
  } finally {
    clearTimeout(timer);
  }

  const sizeForCap = totalBytes > 0 ? totalBytes : estimatedBytes;
  const summary = buildSummary();
  if (summary.downloadBytes + sizeForCap > settings.capBytes) {
    const lru = suggestLruFor(sizeForCap);
    return {
      ok: false,
      availability: 'cap',
      totalBytes,
      estimatedBytes,
      lruSuggestion: lru,
      error: 'This download would cross your storage cap. Free up ' +
        formatBytesShort(lru.shortageBytes || 0) + ' or raise the cap first.'
    };
  }

  return {
    ok: true,
    availability: 'available',
    totalBytes,
    estimatedBytes,
    sizeKnown: totalBytes > 0,
    mime,
    resolution,
    quality: chosenQuality,
    edition,
    sizeForCap
  };
}

function formatBytesShort(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value >= 1024 * 1024 * 1024) return (value / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  if (value >= 1024 * 1024) return Math.round(value / (1024 * 1024)) + ' MB';
  return Math.round(value / 1024) + ' KB';
}

/* ------------------------------------------------------------------ */
/* Queue                                                               */
/* ------------------------------------------------------------------ */

/** Add one edition+quality of a title to the queue and start what fits. */
export async function enqueueDownload({ media, audioIndex, quality, probe }) {
  await initOffline();
  const support = downloadSupport(media);
  if (!support.supported) return { ok: false, code: 'unsupported', error: support.reason };
  const chosenQuality = OFFLINE_QUALITIES.some((q) => q.id === quality)
    ? quality
    : DEFAULT_OFFLINE_QUALITY;
  const edition = resolveEdition(media, audioIndex);
  const key = makeRecordKey(media.id, edition.audioSubjectId, chosenQuality);
  const existing = downloads.find((rec) => rec.key === key);
  if (existing) {
    return {
      ok: false,
      code: 'exists',
      error: 'This edition is already in your downloads.',
      download: cloneRecord(existing)
    };
  }
  const sizeForCap = (probe && probe.totalBytes) || (probe && probe.estimatedBytes) ||
    estimateBytes(media, chosenQuality);
  const summary = buildSummary();
  if (summary.downloadBytes + sizeForCap > settings.capBytes) {
    const lru = suggestLruFor(sizeForCap);
    return {
      ok: false,
      code: 'cap',
      error: 'This download would cross your storage cap. Free up ' +
        formatBytesShort(lru.shortageBytes || 0) + ' or raise the cap first.',
      lruSuggestion: lru
    };
  }
  const record = {
    key,
    id: 'dl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
    mediaId: String(media.id),
    subjectId: String(media.subjectId || String(media.id).replace(/^mb_/, '')),
    audioSubjectId: edition.audioSubjectId,
    audioIndex: edition.audioIndex,
    isDefaultEdition: edition.isDefaultEdition,
    audioLabel: edition.audioLabel,
    quality: chosenQuality,
    resolution: (probe && probe.resolution) || '',
    title: String(media.title || 'Untitled'),
    poster: media.poster || media.posterUrl || (media.metadata && media.metadata.poster) || '',
    year: String(media.year || (media.metadata && media.metadata.year) || ''),
    runtime: Math.max(0, Number(media.duration) || 0),
    formattedDuration: typeof media.formattedDuration === 'string' ? media.formattedDuration : '',
    bytes: 0,
    totalBytes: Math.max(0, Number(probe && probe.totalBytes) || 0),
    estimatedBytes: Math.max(0, Number(probe && probe.estimatedBytes) || 0),
    downloadedAt: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastAccessAt: 0,
    status: 'queued',
    error: '',
    mime: (probe && probe.mime) || 'video/mp4'
  };
  downloads.unshift(record);
  await persistRecord(record);
  emit(true);
  // Best-effort: ask the browser to keep this origin's storage. Called from
  // the user's Start-download activation, when browsers allow the prompt.
  requestPersistentStorage().catch(() => {});
  pump();
  return { ok: true, download: cloneRecord(record) };
}

function pump() {
  if (!initialized) return;
  while (activeRuns.size < settings.concurrency) {
    const next = pickNextQueued();
    if (!next) return;
    startRun(next);
  }
}

function pickNextQueued() {
  let best = null;
  for (let i = 0; i < downloads.length; i++) {
    const rec = downloads[i];
    if (rec.status !== 'queued' || activeRuns.has(rec.id)) continue;
    if (!best || (rec.createdAt || 0) < (best.createdAt || 0)) best = rec;
  }
  return best;
}

function startRun(record) {
  if (!isTracked(record) || activeRuns.has(record.id)) return;
  const controller = new AbortController();
  record.status = 'downloading';
  record.error = '';
  record.updatedAt = Date.now();
  persistRecord(record);
  emit(true);
  const promise = runDownload(record, controller);
  activeRuns.set(record.id, { controller, promise });
  promise.then(
    () => { activeRuns.delete(record.id); pump(); },
    () => { activeRuns.delete(record.id); pump(); }
  );
}

/* ------------------------------------------------------------------ */
/* The download itself                                                 */
/* ------------------------------------------------------------------ */

async function runDownload(record, controller) {
  try {
    const backend = await getPayloadBackend();
    const prepared = await backend.prepare(record);
    let received = Math.max(0, Number(prepared && prepared.bytes) || 0);
    record.bytes = received;
    let total = Math.max(0, Number(record.totalBytes) || 0);
    if (total > 0 && received > total) {
      await backend.remove(record);
      received = 0;
      record.bytes = 0;
    }
    persistRecord(record);
    emitProgress();

    while (true) {
      if (controller.signal.aborted) { await finishPaused(record); return; }
      if (total > 0 && received >= total) break;
      const otherBytes = totalBytesOfOthers(record.id);
      if (otherBytes + received > settings.capBytes) {
        await pauseForCap(record);
        return;
      }
      const start = received;
      const end = total > 0 ? Math.min(start + CHUNK_SIZE - 1, total - 1) : start + CHUNK_SIZE - 1;
      const chunk = await fetchChunk(streamUrlFor(record), start, end, controller.signal);
      if (!chunk) {
        await failDownload(record, 'The connection dropped during the download — Resume to retry.');
        return;
      }
      if (chunk.status === 404 || chunk.status === 410) {
        await failDownload(record, 'This title is no longer available to download.');
        return;
      }
      if (chunk.status === 416) {
        // Range past EOF: with no known total this is how streaming ends.
        if (start > 0) {
          if (total <= 0) { total = received; record.totalBytes = received; }
          break;
        }
        await failDownload(record, 'The stream host rejected the download request.');
        return;
      }
      if (chunk.status === 200) {
        // The proxy/CDN ignored Range: the body is the whole file from byte 0.
        // A fresh start is required (this response is not a resume range).
        if (received > 0) {
          await backend.remove(record);
          received = 0;
          record.bytes = 0;
        }
        if (chunk.contentLength > 0) { total = chunk.contentLength; record.totalBytes = total; }
        const whole = await downloadWholeFile(record, backend, controller, chunk.body);
        if (!whole) {
          await failDownload(record, 'The stream host did not send the full file — Resume to retry.');
          return;
        }
        if (whole.aborted) { await finishPaused(record); return; }
        if (whole.short) {
          await failDownload(record, 'The stream ended before the whole file arrived — Resume to retry.');
          return;
        }
        received = whole.received;
        if (whole.total > 0) { total = whole.total; record.totalBytes = whole.total; }
        else if (total <= 0) { total = received; record.totalBytes = received; }
        break;
      }
      if (chunk.status !== 206) {
        await failDownload(record, 'The stream host is busy right now (HTTP ' + chunk.status + '). Resume to retry.');
        return;
      }

      const blob = chunk.blob;
      if (!blob || blob.size <= 0) {
        await failDownload(record, 'The stream returned no data — Resume to retry.');
        return;
      }
      const expected = end - start + 1;
      if (chunk.contentLength > 0 && blob.size < chunk.contentLength) {
        await failDownload(record, 'The stream ended before the chunk arrived — Resume to retry.');
        return;
      }
      if (chunk.contentRange && chunk.contentRange.start !== start) {
        // The host answered a different range than requested: accepting it
        // would write bytes at the wrong offset.
        await failDownload(record, 'The stream host answered an unexpected byte range. Delete and retry.');
        return;
      }
      if (chunk.contentRange && chunk.contentRange.total > 0) {
        total = chunk.contentRange.total;
        record.totalBytes = total;
      }
      if (!record.resolution && chunk.resolution) record.resolution = chunk.resolution;
      if (chunk.mime && chunk.mime.indexOf('video/') === 0) record.mime = chunk.mime;
      await backend.append(record, blob, start);
      received += blob.size;
      record.bytes = received;
      record.updatedAt = Date.now();
      persistRecord(record);
      emitProgress();
      if (total <= 0 && blob.size < expected) {
        // Short final chunk: the stream ended. The byte count IS the total.
        total = received;
        record.totalBytes = received;
        break;
      }
    }

    if (total > 0 && received !== total) {
      await failDownload(record, 'The saved size did not match the stream (' +
        formatBytesShort(received) + ' of ' + formatBytesShort(total) + '). Delete and retry.');
      return;
    }
    record.bytes = received;
    record.totalBytes = total > 0 ? total : received;
    record.status = 'done';
    record.downloadedAt = Date.now();
    record.lastAccessAt = record.downloadedAt;
    record.updatedAt = record.downloadedAt;
    record.error = '';
    await persistRecord(record);
    refreshStorageEstimate();
    emit(true);
  } catch (err) {
    if (controller.signal.aborted) { await finishPaused(record); return; }
    if (!isTracked(record)) return;
    const quota = err && (err.name === 'QuotaExceededError' ||
      /quota|storage/i.test(String(err.message || '')));
    await failDownload(record, quota
      ? 'Not enough device storage for this download. Delete something and Resume.'
      : 'The download stopped unexpectedly — Resume to retry.');
  }
}

function totalBytesOfOthers(ownId) {
  let sum = 0;
  for (let i = 0; i < downloads.length; i++) {
    const rec = downloads[i];
    if (rec.id === ownId) continue;
    sum += Math.max(0, Number(rec.bytes) || 0);
  }
  return sum;
}

async function finishPaused(record) {
  if (!isTracked(record)) return;
  if (record.status !== 'paused') {
    record.status = 'paused';
    record.updatedAt = Date.now();
    await persistRecord(record);
  }
  emit(true);
}

async function pauseForCap(record) {
  if (!isTracked(record)) return;
  record.status = 'paused';
  record.error = 'Storage cap reached — free up space or raise the cap, then Resume.';
  record.updatedAt = Date.now();
  await persistRecord(record);
  emit(true);
}

async function failDownload(record, message) {
  if (!isTracked(record)) return;
  record.status = 'failed';
  record.error = message;
  record.updatedAt = Date.now();
  await persistRecord(record);
  emit(true);
}

/**
 * One Range request with retries. Returns:
 *   { status: 206, blob, contentLength, contentRange, mime, resolution }
 *   { status: 200, body: ReadableStream }   (Range ignored — whole file)
 *   { status: 404|410|416|... }             (no body)
 *   null                                    (network gave up)
 */
async function fetchChunk(url, start, end, parentSignal) {
  for (let attempt = 0; attempt < CHUNK_RETRIES; attempt++) {
    if (parentSignal && parentSignal.aborted) throw abortError();
    const controller = new AbortController();
    const onParentAbort = () => {
      try { controller.abort(); } catch (e) { /* already aborted */ }
    };
    if (parentSignal) parentSignal.addEventListener('abort', onParentAbort);
    const timer = setTimeout(() => {
      try { controller.abort(); } catch (e) { /* already aborted */ }
    }, CHUNK_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: { Range: 'bytes=' + start + '-' + end },
        cache: 'no-store',
        signal: controller.signal
      });
      const contentLength = readHeaderNumber(res, 'content-length');
      const contentType = res.headers.get('content-type') || '';
      const mime = contentType.indexOf('video/') === 0 ? contentType.split(';')[0].trim() : '';
      const resolution = res.headers.get('x-stream-resolution') || '';
      if (res.status === 200) {
        // Hand the body to the whole-file fallback; the timer above is
        // cleared in `finally`, the fallback owns its own stall watchdog.
        return { status: 200, body: res.body, contentLength, mime, resolution };
      }
      if (res.status === 206) {
        const buffer = await res.arrayBuffer();
        return {
          status: 206,
          blob: new Blob([buffer], { type: mime || 'video/mp4' }),
          contentLength,
          contentRange: readContentRange(res),
          mime,
          resolution
        };
      }
      try {
        if (res.body && typeof res.body.cancel === 'function') await res.body.cancel();
      } catch (e) { /* headers only */ }
      if (res.status === 429 || res.status >= 500) {
        if (attempt < CHUNK_RETRIES - 1) {
          await retryDelay(attempt, parentSignal);
          continue;
        }
      }
      return { status: res.status, contentLength, mime, resolution };
    } catch (err) {
      if (parentSignal && parentSignal.aborted) throw abortError();
      if (attempt >= CHUNK_RETRIES - 1) return null;
      try {
        await retryDelay(attempt, parentSignal);
      } catch (abortErr) {
        throw abortErr;
      }
    } finally {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
  return null;
}

/**
 * No-Range fallback (upstream CDN ignored Range): stream the whole response
 * to the payload backend, writing 4 MB groups. The first response already
 * started from byte 0; the caller resets any partial payload before this.
 * Returns { received, total } or { aborted: true }.
 */
async function downloadWholeFile(record, backend, parentSignal, body) {
  if (!body || typeof body.getReader !== 'function') return null;
  const reader = body.getReader();
  let received = 0;
  let pending = [];
  let pendingBytes = 0;
  let total = Math.max(0, Number(record.totalBytes) || 0);
  let stallTimer = null;
  // Pause/cancel during the fallback: cancel the reader so read() rejects and
  // the run loop's abort handler pauses the record immediately.
  const onParentAbort = () => {
    try { reader.cancel(); } catch (e) { /* already cancelled */ }
  };
  if (parentSignal) parentSignal.addEventListener('abort', onParentAbort);
  const armStall = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      // No byte for 90s: cancel the reader; the outer catch fails the record
      // with a Resume-to-retry message.
      try { reader.cancel(); } catch (e) { /* already cancelled */ }
    }, WHOLE_STALL_TIMEOUT_MS);
  };
  const flush = async () => {
    if (!pendingBytes) return;
    const blob = new Blob(pending, { type: record.mime || 'video/mp4' });
    pending = [];
    pendingBytes = 0;
    await backend.append(record, blob, received);
    received += blob.size;
    record.bytes = received;
    record.updatedAt = Date.now();
    persistRecord(record);
    emitProgress();
  };
  try {
    armStall();
    while (true) {
      if (parentSignal && parentSignal.aborted) {
        try { await reader.cancel(); } catch (e) { /* already cancelled */ }
        return { aborted: true, received };
      }
      const step = await reader.read();
      if (step.done) break;
      const value = step.value;
      if (!value || !value.length) continue;
      pending.push(value);
      pendingBytes += value.length;
      armStall();
      if (pendingBytes >= CHUNK_SIZE) await flush();
    }
    await flush();
    if (total > 0 && received < total) return { received, total, short: true };
    if (total <= 0) total = received;
    return { received, total };
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
    if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
  }
}

/* ------------------------------------------------------------------ */
/* User actions                                                        */
/* ------------------------------------------------------------------ */

/** Pause a queued or running download (checkpoint stays; Resume continues). */
export async function pauseDownload(id) {
  await initOffline();
  const record = downloads.find((rec) => rec.id === id);
  if (!record) return { ok: false, error: 'This download is no longer in the library.' };
  if (record.status === 'done') return { ok: false, error: 'This download is already complete.' };
  if (record.status === 'paused') return { ok: true };
  record.status = 'paused';
  record.error = '';
  record.updatedAt = Date.now();
  const run = activeRuns.get(id);
  if (run) {
    try { run.controller.abort(); } catch (e) { /* already aborted */ }
  }
  await persistRecord(record);
  emit(true);
  return { ok: true };
}

/** Put a paused/failed/queued download back in the queue. */
export async function resumeDownload(id) {
  await initOffline();
  const record = downloads.find((rec) => rec.id === id);
  if (!record) return { ok: false, error: 'This download is no longer in the library.' };
  if (record.status === 'done') return { ok: false, error: 'This download is already complete.' };
  if (record.status === 'downloading') return { ok: true };
  record.status = 'queued';
  record.error = '';
  record.updatedAt = Date.now();
  await persistRecord(record);
  emit(true);
  pump();
  return { ok: true };
}

/**
 * Remove a download and its saved bytes. Aborts a running transfer first,
 * then waits for that run to settle so a late chunk write cannot recreate
 * the payload. Never auto-called: only the user's Delete/Cancel action.
 */
export async function deleteDownload(id) {
  await initOffline();
  const index = downloads.findIndex((rec) => rec.id === id);
  if (index < 0) return { ok: false, error: 'This download is no longer in the library.' };
  const record = downloads[index];
  deletedIds.add(record.id);
  downloads.splice(index, 1);
  const cached = sourceCache.get(record.id);
  if (cached) revokeOfflineSource(cached);
  const run = activeRuns.get(id);
  if (run) {
    try { run.controller.abort(); } catch (e) { /* already aborted */ }
    try { await run.promise; } catch (e) { /* run handles its own errors */ }
    activeRuns.delete(id);
  }
  try {
    const backend = await getPayloadBackend();
    await backend.remove(record);
  } catch (e) { /* orphan payload is harmless; metadata is gone */ }
  await deleteDownloadRecord(record.key);
  emit(true);
  refreshStorageEstimate();
  pump();
  return { ok: true };
}

export async function setStorageCapBytes(bytes) {
  await initOffline();
  const value = Math.round(Number(bytes) || 0);
  settings.capBytes = Math.min(MAX_CAP_BYTES, Math.max(MIN_CAP_BYTES, value || DEFAULT_CAP_BYTES));
  await writeOfflineSettings(settings);
  emit(true);
  return settings.capBytes;
}

export async function setDownloadConcurrency(value) {
  await initOffline();
  const count = Math.round(Number(value) || 0);
  settings.concurrency = Math.min(2, Math.max(1, count || 2));
  await writeOfflineSettings(settings);
  emit(true);
  pump();
  return settings.concurrency;
}

/** Refresh the browser-reported device usage/quota shown in the UI. */
export async function refreshStorageEstimate() {
  const estimate = await estimateStorage();
  deviceStorage = estimate;
  emit(false);
  return estimate;
}

/* ------------------------------------------------------------------ */
/* Offline playback hook                                               */
/* ------------------------------------------------------------------ */

function matchRecordForPlayback(mediaOrId, audioIndex) {
  const movie = mediaOrId && typeof mediaOrId === 'object' ? mediaOrId : null;
  const mediaId = String(movie ? (movie.id || '') : (mediaOrId || ''));
  if (!mediaId) return null;
  const done = downloads.filter((rec) => rec.mediaId === mediaId && rec.status === 'done');
  if (!done.length) return null;
  if (movie) {
    const fallbackId = defaultEditionSubjectId(movie);
    const versions = Array.isArray(movie.audioVersions) ? movie.audioVersions : [];
    const index = audioIndex == null ? null : Number(audioIndex);
    let wanted = fallbackId;
    if (index != null && Number.isFinite(index) && versions[index] && versions[index].subjectId != null) {
      wanted = String(versions[index].subjectId);
    }
    const exact = done.find((rec) => (rec.audioSubjectId || fallbackId) === wanted);
    if (exact) return exact;
    // One local file is still better than nothing when the user is offline.
    return done.length === 1 ? done[0] : null;
  }
  const index = audioIndex == null ? null : Number(audioIndex);
  if (index == null) {
    const original = done.find((rec) => rec.isDefaultEdition);
    if (original) return original;
    return done.length === 1 ? done[0] : null;
  }
  const exact = done.find((rec) => rec.audioIndex === index);
  if (exact) return exact;
  return done.length === 1 ? done[0] : null;
}

function touchRecord(record) {
  record.lastAccessAt = Date.now();
  persistRecord(record);
}

/**
 * OFFLINE PLAYBACK HOOK.
 *
 * Returns `{ url, size, duration, mime, title, downloadId, revoke }` for a
 * completed download of this title/audio edition, or `null` when there is no
 * local copy (the player then falls back to streaming exactly as before).
 *
 * `mediaOrId` accepts the player's `media` object (best: the audio edition is
 * resolved exactly through audioVersions) or a plain media id. `audioIndex` is
 * the player's `selectedAudioIndex` (null = the title's default edition).
 * The URL is a blob: URL over the stored file. It stays alive for the life of
 * the page (cached per download); call `revokeOfflineSource(source)` when the
 * player closes if you want to release it early.
 *
 * Player wiring (NOT applied in this increment; dev-playerq owns the file):
 * see web/src/offline/WIRING.md.
 */
export async function getOfflineSource(mediaOrId, audioIndex) {
  await initOffline();
  const record = matchRecordForPlayback(mediaOrId, audioIndex);
  if (!record) return null;
  const cached = sourceCache.get(record.id);
  if (cached) {
    touchRecord(record);
    return cached;
  }
  const backend = await getPayloadBackend();
  const file = await backend.read(record);
  if (!file) return null;
  let url = '';
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      url = URL.createObjectURL(file);
    }
  } catch (e) {
    url = '';
  }
  if (!url) return null;
  touchRecord(record);
  const source = {
    url,
    size: Math.max(0, Number(record.bytes) || 0),
    duration: Math.max(0, Number(record.runtime) || 0),
    mime: record.mime || 'video/mp4',
    title: record.title,
    downloadId: record.id,
    quality: record.quality,
    audioLabel: record.audioLabel,
    downloadedAt: record.downloadedAt
  };
  source.revoke = () => revokeOfflineSource(source);
  sourceCache.set(record.id, source);
  return source;
}

/** Release a blob URL returned by getOfflineSource. Safe to call twice. */
export function revokeOfflineSource(source) {
  if (!source) return;
  try {
    if (source.url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(source.url);
    }
  } catch (e) { /* already revoked */ }
  if (source.downloadId) sourceCache.delete(source.downloadId);
}

/** True when a completed local copy exists (no URL created). */
export async function hasOfflineCopy(mediaOrId, audioIndex) {
  await initOffline();
  return Boolean(matchRecordForPlayback(mediaOrId, audioIndex));
}

/** Snapshot of just the download list (plain records; safe to render). */
export function listDownloads() {
  return downloads.map(cloneRecord);
}
