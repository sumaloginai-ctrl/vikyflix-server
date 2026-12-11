/**
 * Offline downloads — persistent storage layer.
 *
 * Two layers, both dependency-free:
 *
 *  1. METADATA — one IndexedDB record per download (`vikyflix_offline` /
 *     `downloads`). Small JSON only: never video bytes.
 *  2. PAYLOAD — the media bytes, through a pluggable backend:
 *       - `opfs` (preferred): Origin Private File System. One real file per
 *         download, written at an absolute offset, so a resumed download
 *         overwrites the interrupted chunk instead of duplicating it and
 *         playback hands <video> a disk-backed File (no giant Blob in RAM).
 *         Chrome 86+ / Android WebView 86+.
 *       - `idb` (fallback): 4-8 MB Blobs in the `chunks` store, keyed by
 *         [downloadId, offset]. Works everywhere IndexedDB does (our boot
 *         floor is Chrome 71); playback assembles one Blob, which costs
 *         memory proportional to the title — acceptable for the SD/HD sizes
 *         the fallback targets and documented as a known limit.
 *       - `memory` (last resort): an unsaved session store when IndexedDB is
 *         unavailable (private mode / hardened WebView). No persistence.
 *
 * UPGRADE PATH (native): `@capacitor/filesystem` is NOT installed in
 * web/package.json, so this task does not add it (no-new-deps rule). When it
 * is added, implement one more payload backend that writes to
 * `Directory.Data` via `Filesystem.writeFile({ path, data, recursive })` /
 * `appendFile`, and have `read()` return a `file://` path; offlineSource.js
 * already returns whatever `source.url` the backend reports, so playback then
 * goes through `Capacitor.convertFileSrc(uri)` and the IndexedDB blob path
 * stays as the browser fallback. Background/foreground delivery on Android
 * still needs a native download service — see WIRING.md.
 *
 * Every call is defensive: a broken/blocked database degrades to the
 * in-memory mirror instead of breaking the Downloads screen. No console
 * noise on the expected failure paths.
 */

const DB_NAME = 'vikyflix_offline';
const DB_VERSION = 1;
const STORE_DOWNLOADS = 'downloads';
const STORE_CHUNKS = 'chunks';
const STORE_META = 'meta';

const OPFS_DIR = 'vf-offline';
const SETTINGS_KEY = 'settings';

// Default user-facing cap for the whole offline library (8 GB).
const DEFAULT_CAP_BYTES = 8 * 1024 * 1024 * 1024;

let dbPromise = null;
let dbUnavailable = false;

// In-session mirror. Writes always land here first, so a rejected IndexedDB
// open still gives the UI a coherent list for the life of the page.
const memoryDownloads = new Map();
const memoryChunks = new Map(); // downloadId -> Map<offset, Blob>
const memoryMeta = new Map();

function nowIdbSupported() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch (e) {
    return false;
  }
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/** Open (once) the offline metadata database. Rejects when unavailable. */
export function openOfflineDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!nowIdbSupported()) {
      reject(new Error('IndexedDB is not available on this device'));
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(e);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_DOWNLOADS)) {
        db.createObjectStore(STORE_DOWNLOADS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        const chunks = db.createObjectStore(STORE_CHUNKS, { keyPath: ['downloadId', 'offset'] });
        chunks.createIndex('byDownload', 'downloadId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'k' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab upgraded the schema: close so it is not blocked.
      db.onversionchange = () => {
        try { db.close(); } catch (e) { /* already closed */ }
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Could not open the downloads database'));
    request.onblocked = () => reject(new Error('The downloads database is blocked by another window'));
  }).catch((err) => {
    // Expected on private-mode / hardened WebViews: one clear state, no retry
    // storm. Callers fall back to the memory mirror.
    dbUnavailable = true;
    throw err;
  });
  return dbPromise;
}

/** True once the metadata database has definitively refused to open. */
export function isOfflineDbUnavailable() {
  return dbUnavailable;
}

/* ------------------------------------------------------------------ */
/* Metadata records                                                    */
/* ------------------------------------------------------------------ */

/** Every persisted download record. Never throws; falls back to memory. */
export async function readAllDownloads() {
  if (!dbUnavailable) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_DOWNLOADS, 'readonly');
      const rows = await requestToPromise(tx.objectStore(STORE_DOWNLOADS).getAll());
      return Array.isArray(rows) ? rows : [];
    } catch (e) { /* fall through to the memory mirror */ }
  }
  return Array.from(memoryDownloads.values());
}

/** Insert or replace one download record. Never throws. */
export async function writeDownloadRecord(record) {
  if (!record || !record.key) return false;
  memoryDownloads.set(record.key, record);
  if (dbUnavailable) return false;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_DOWNLOADS, 'readwrite');
    tx.objectStore(STORE_DOWNLOADS).put(record);
    await transactionDone(tx);
    return true;
  } catch (e) {
    return false;
  }
}

/** Remove one download record. Never throws. */
export async function deleteDownloadRecord(key) {
  if (!key) return false;
  memoryDownloads.delete(key);
  if (dbUnavailable) return false;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_DOWNLOADS, 'readwrite');
    tx.objectStore(STORE_DOWNLOADS).delete(key);
    await transactionDone(tx);
    return true;
  } catch (e) {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function normalizeSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const cap = Number(value.capBytes);
  const concurrency = Math.round(Number(value.concurrency));
  return {
    capBytes: Number.isFinite(cap) && cap > 0 ? Math.round(cap) : DEFAULT_CAP_BYTES,
    concurrency: Number.isFinite(concurrency) && concurrency >= 1 ? Math.min(2, concurrency) : 2
  };
}

export async function readOfflineSettings() {
  if (!dbUnavailable) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_META, 'readonly');
      const row = await requestToPromise(tx.objectStore(STORE_META).get(SETTINGS_KEY));
      return normalizeSettings(row ? row.value : null);
    } catch (e) { /* fall through */ }
  }
  return normalizeSettings(memoryMeta.get(SETTINGS_KEY));
}

export async function writeOfflineSettings(settings) {
  const value = normalizeSettings(settings);
  memoryMeta.set(SETTINGS_KEY, value);
  if (dbUnavailable) return value;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put({ k: SETTINGS_KEY, value });
    await transactionDone(tx);
  } catch (e) { /* memory mirror already updated */ }
  return value;
}

export { DEFAULT_CAP_BYTES };

/* ------------------------------------------------------------------ */
/* Payload backends                                                    */
/* ------------------------------------------------------------------ */

function opfsSupported() {
  try {
    return typeof navigator !== 'undefined' && navigator.storage &&
      typeof navigator.storage.getDirectory === 'function';
  } catch (e) {
    return false;
  }
}

let backendPromise = null;
let backendName = 'pending';

/** Which payload backend this device is using: 'opfs' | 'idb' | 'memory'. */
export function getPayloadBackendName() {
  return backendName;
}

/** Resolve (once) the payload backend. Never rejects. */
export function getPayloadBackend() {
  if (backendPromise) return backendPromise;
  backendPromise = (async () => {
    if (opfsSupported()) {
      try {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle(OPFS_DIR, { create: true });
        backendName = 'opfs';
        return makeOpfsBackend(dir);
      } catch (e) {
        // Quota/blocked OPFS: fall through to IndexedDB.
      }
    }
    if (nowIdbSupported()) {
      backendName = 'idb';
      return makeIdbBackend();
    }
    backendName = 'memory';
    return makeMemoryBackend();
  })();
  return backendPromise;
}

function fileHandleName(downloadId) {
  // downloadId is generated by the engine from [a-z0-9_] only.
  return `${downloadId}.bin`;
}

function makeOpfsBackend(dir) {
  return {
    name: 'opfs',
    /**
     * Reconcile the payload with the persisted checkpoint. Bytes past the
     * checkpoint (a chunk written just before the app died, before its
     * metadata save) are truncated so a resumed chunk overwrites cleanly.
     */
    async prepare(record) {
      const checkpoint = Math.max(0, Number(record.bytes) || 0);
      try {
        const handle = await dir.getFileHandle(fileHandleName(record.id), { create: true });
        const file = await handle.getFile();
        if (file.size > checkpoint) {
          // keepExistingData: a plain createWritable() would truncate the file
          // to zero before we could trim it to the checkpoint.
          const writable = await handle.createWritable({ keepExistingData: true });
          try {
            await writable.truncate(checkpoint);
          } finally {
            await writable.close();
          }
          return { bytes: checkpoint };
        }
        return { bytes: file.size };
      } catch (e) {
        return { bytes: checkpoint };
      }
    },
    /** Write one received chunk at its absolute byte offset. */
    async append(record, blob, offset) {
      const handle = await dir.getFileHandle(fileHandleName(record.id), { create: true });
      const writable = await handle.createWritable({ keepExistingData: true });
      try {
        try {
          await writable.write({ type: 'write', position: offset, data: blob });
        } catch (e) {
          // Older OPFS implementations: seek + write, same result.
          await writable.seek(offset);
          await writable.write(blob);
        }
      } finally {
        await writable.close();
      }
    },
    /** A disk-backed File for <video> / URL.createObjectURL. */
    async read(record) {
      try {
        const handle = await dir.getFileHandle(fileHandleName(record.id));
        const file = await handle.getFile();
        if (!file || file.size <= 0) return null;
        return file;
      } catch (e) {
        return null;
      }
    },
    async remove(record) {
      try {
        await dir.removeEntry(fileHandleName(record.id));
      } catch (e) { /* already gone */ }
    }
  };
}

async function readChunkRows(downloadId) {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_CHUNKS, 'readonly');
  const index = tx.objectStore(STORE_CHUNKS).index('byDownload');
  const rows = await requestToPromise(index.getAll(downloadId));
  return (Array.isArray(rows) ? rows : []).sort((a, b) => a.offset - b.offset);
}

async function writeChunkRow(downloadId, offset, blob) {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_CHUNKS, 'readwrite');
  tx.objectStore(STORE_CHUNKS).put({ downloadId, offset, size: blob.size, data: blob });
  await transactionDone(tx);
}

async function deleteChunkRows(downloadId) {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_CHUNKS, 'readwrite');
  const index = tx.objectStore(STORE_CHUNKS).index('byDownload');
  // Cursor every chunk of this download and delete it inside the SAME
  // readwrite transaction (an awaited getAllKeys would let the transaction
  // auto-commit before the deletes run).
  const request = index.openKeyCursor(IDBKeyRange.only(downloadId));
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    tx.objectStore(STORE_CHUNKS).delete(cursor.primaryKey);
    cursor.continue();
  };
  await transactionDone(tx);
}

function makeIdbBackend() {
  return {
    name: 'idb',
    /**
     * The record's byte count is the checkpoint: chunks are keyed by their
     * byte offset, so a crash between the chunk write and its metadata save
     * leaves an orphan at exactly `record.bytes` — the resumed download
     * re-fetches and overwrites that same key. No gap, no duplicate.
     */
    async prepare(record) {
      return { bytes: Math.max(0, Number(record.bytes) || 0) };
    },
    async append(record, blob, offset) {
      await writeChunkRow(record.id, offset, blob);
    },
    async read(record) {
      try {
        const rows = await readChunkRows(record.id);
        if (!rows.length) return null;
        const parts = rows.map((row) => row.data);
        return new Blob(parts, { type: record.mime || 'video/mp4' });
      } catch (e) {
        return null;
      }
    },
    async remove(record) {
      try {
        await deleteChunkRows(record.id);
      } catch (e) { /* already gone */ }
    }
  };
}

function makeMemoryBackend() {
  return {
    name: 'memory',
    async prepare(record) {
      return { bytes: Math.max(0, Number(record.bytes) || 0) };
    },
    async append(record, blob, offset) {
      let row = memoryChunks.get(record.id);
      if (!row) { row = new Map(); memoryChunks.set(record.id, row); }
      row.set(offset, blob);
    },
    async read(record) {
      const row = memoryChunks.get(record.id);
      if (!row || !row.size) return null;
      const offsets = Array.from(row.keys()).sort((a, b) => a - b);
      return new Blob(offsets.map((k) => row.get(k)), { type: record.mime || 'video/mp4' });
    },
    async remove(record) {
      memoryChunks.delete(record.id);
    }
  };
}

/* ------------------------------------------------------------------ */
/* Device storage estimate                                             */
/* ------------------------------------------------------------------ */

/** Browser-reported { usage, quota } in bytes. Zeros when unsupported. */
export async function estimateStorage() {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage &&
        typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      return {
        usage: Math.max(0, Number(est && est.usage) || 0),
        quota: Math.max(0, Number(est && est.quota) || 0)
      };
    }
  } catch (e) { /* unsupported / blocked */ }
  return { usage: 0, quota: 0 };
}

/**
 * Ask the browser to make this origin's storage persistent (best-effort; the
 * browser decides). Called from the user's "Start download" activation.
 */
export async function requestPersistentStorage() {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage &&
        typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch (e) { /* not granted / unsupported */ }
  return false;
}
