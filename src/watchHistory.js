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
 */
const WATCH_KEY = 'vickyflix_watch_progress';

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
