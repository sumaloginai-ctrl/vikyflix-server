/**
 * Offline downloads — media source helpers.
 *
 * Everything that turns a catalog title into the stream URL the player would
 * use lives here, so the download engine and the availability pre-flight
 * cannot drift apart:
 *
 *   /api/moviebox/stream/<catalog id>[?audio=<subjectId>][&res=<quality>]
 *
 * That is the exact URL shape `VideoPlayer.jsx` builds for a MovieBox title
 * (getStreamUrl, online branch): the title id stays the catalog id, and an
 * alternate audio edition rides as `?audio=<edition subjectId>` — an edition
 * is never used as the title id. Quality is fixed per download (`res`), and
 * `auto` is deliberately not offered: the server would pick a resolution
 * that could change between chunks.
 *
 * The local-library/HLS branch of the player (/api/stream/<id>/index.m3u8) is
 * a legacy transcode path with no server route today; downloading it is not
 * supported in this increment and is reported as such instead of attempted.
 *
 * IMPORTANT (no duplicate resolve logic): the "is this title available?" gate
 * used here mirrors the player's ERR-5 probe — one HEAD against the resolve
 * endpoint, 404 = unavailable, one cache-busting retry per title. The
 * player's probe is private to a lazy 650 KB bundle (importing VideoPlayer.jsx
 * from here would pull hls.js into the Downloads chunk), so the probe is
 * re-stated in downloadEngine.js against the SAME endpoint and the same
 * status contract, with a comment pointing at the player implementation.
 */
import { getApiBase } from '../config';

/** Fixed-quality menu for offline downloads (no "auto": a download is one file). */
export const OFFLINE_QUALITIES = [
  { id: '1080', label: '1080p', hint: 'Full HD · largest file' },
  { id: '720', label: '720p', hint: 'HD · best balance' },
  { id: '480', label: '480p', hint: 'SD · smaller file' },
  { id: '360', label: '360p', hint: 'Data saver · smallest file' }
];

export const DEFAULT_OFFLINE_QUALITY = '720';

// Candidate bitrates (Mbit/s) for the size estimate shown before a download.
// Used only when the byte size cannot be read from the stream response (a
// cross-origin response hides Content-Range; see downloadEngine.js).
const ESTIMATE_MBPS = { '1080': 4.5, '720': 2.6, '480': 1.2, '360': 0.7 };

export function isOnlineMedia(media) {
  if (!media) return false;
  return media.source === 'MovieBox' || media._online === true ||
    String(media.id || '').indexOf('mb_') === 0;
}

export function isSeriesMedia(media) {
  if (!media) return false;
  return Boolean(media.isSeries || media.subjectType === 2 ||
    (Array.isArray(media.seasons) && media.seasons.length > 0));
}

/**
 * Can this title be downloaded on this device? Returns a clear reason the
 * Downloads UI shows instead of silently doing nothing.
 */
export function downloadSupport(media) {
  if (!media || !media.id) {
    return { supported: false, code: 'no-title', reason: 'Pick a title first.' };
  }
  if (!isOnlineMedia(media)) {
    return {
      supported: false,
      code: 'not-online',
      reason: 'Downloads support online MovieBox titles only on this device.'
    };
  }
  if (isSeriesMedia(media)) {
    return {
      supported: false,
      code: 'series',
      reason: 'Episode downloads arrive in the next update — save movies for offline now.'
    };
  }
  return { supported: true, code: 'ok', reason: '' };
}

/** The edition a plain Play uses when no audio menu choice was made. */
export function defaultEditionSubjectId(media) {
  if (!media) return '';
  if (media.subjectId) return String(media.subjectId);
  return String(media.id || '').replace(/^mb_/, '');
}

/**
 * Map the player's `selectedAudioIndex` (index into media.audioVersions) to
 * the edition id the stream URL needs. `null`/missing = the title's default
 * edition (no ?audio= at all). `isDefaultEdition` records that the chosen
 * edition IS the title's own stream, so offline matching works whether the
 * player reports null or that edition's index.
 */
export function resolveEdition(media, audioIndex) {
  const versions = media && Array.isArray(media.audioVersions) ? media.audioVersions : [];
  const idx = audioIndex == null ? null : Number(audioIndex);
  const version = idx != null && Number.isFinite(idx) && versions[idx] &&
    versions[idx].subjectId != null ? versions[idx] : null;
  const fallbackLabel = 'Original audio';
  if (!version) {
    return {
      audioSubjectId: null,
      audioLabel: fallbackLabel,
      audioIndex: null,
      isDefaultEdition: true
    };
  }
  const subjectId = String(version.subjectId);
  const label = typeof version.language === 'string' && version.language.trim()
    ? version.language.trim()
    : fallbackLabel;
  if (subjectId === defaultEditionSubjectId(media)) {
    return { audioSubjectId: null, audioLabel: label, audioIndex: null, isDefaultEdition: true };
  }
  return { audioSubjectId: subjectId, audioLabel: label, audioIndex: idx, isDefaultEdition: false };
}

/**
 * The relative resolve URL for one edition/quality. `buildStreamPath` takes a
 * media object; `streamPathForParts` takes the persisted record's fields so a
 * download resumed after an app restart rebuilds the exact same URL.
 */
export function streamPathForParts(mediaId, audioSubjectId, quality) {
  const qs = new URLSearchParams();
  if (audioSubjectId) qs.set('audio', String(audioSubjectId));
  if (OFFLINE_QUALITIES.some((q) => q.id === quality)) qs.set('res', quality);
  const query = qs.toString();
  return `/api/moviebox/stream/${encodeURIComponent(String(mediaId || ''))}${query ? `?${query}` : ''}`;
}

export function buildStreamPath(media, audioSubjectId, quality) {
  return streamPathForParts(media && media.id, audioSubjectId, quality);
}

export function buildStreamUrl(media, audioSubjectId, quality) {
  return `${getApiBase()}${buildStreamPath(media, audioSubjectId, quality)}`;
}

/** Estimated bytes from the runtime and the fixed-quality bitrate table. */
export function estimateBytes(media, quality) {
  const runtime = Number(media && (media.duration || media.runtimeSeconds)) || 0;
  const mbps = ESTIMATE_MBPS[quality] || ESTIMATE_MBPS[DEFAULT_OFFLINE_QUALITY];
  if (runtime <= 0) return 0;
  return Math.round((runtime * mbps * 1000000) / 8);
}

/** Display runtime: prefer the catalog's formatted string, else seconds. */
export function formatRuntime(media) {
  if (!media) return '';
  if (typeof media.formattedDuration === 'string' && media.formattedDuration.trim()) {
    return media.formattedDuration.trim();
  }
  const seconds = Number(media.duration) || 0;
  if (seconds < 60) return '';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
