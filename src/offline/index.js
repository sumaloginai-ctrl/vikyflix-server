/**
 * Offline downloads — public entry point.
 *
 * Import from here in app code:
 *   import { initOffline, subscribeOffline, getOfflineSnapshot, ... } from '../offline';
 *   import { getOfflineSource } from '../offline/downloadEngine.js'; // player hook
 *
 * The engine is dependency-free (no Capacitor plugin, no new npm package).
 * See storage.js for the OPFS/IndexedDB decision and WIRING.md for the
 * player integration lines.
 */

export {
  initOffline,
  subscribeOffline,
  getOfflineSnapshot,
  probeSource,
  enqueueDownload,
  pauseDownload,
  resumeDownload,
  deleteDownload,
  setStorageCapBytes,
  setDownloadConcurrency,
  refreshStorageEstimate,
  suggestLruFor,
  getOfflineSource,
  revokeOfflineSource,
  hasOfflineCopy,
  listDownloads
} from './downloadEngine.js';

export {
  OFFLINE_QUALITIES,
  DEFAULT_OFFLINE_QUALITY,
  downloadSupport,
  estimateBytes,
  formatRuntime,
  isOnlineMedia,
  isSeriesMedia
} from './source.js';

export {
  DEFAULT_CAP_BYTES,
  estimateStorage,
  getPayloadBackendName
} from './storage.js';
