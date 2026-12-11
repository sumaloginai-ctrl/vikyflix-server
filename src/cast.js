/**
 * RemotePlayback ("Cast") support — CSP-safe, no Google Cast SDK.
 *
 * The site ships a strict CSP (`script-src 'self'`, see server/index.js), so
 * the Cast SDK cannot be loaded from gstatic.com. Chrome implements the
 * RemotePlayback API on <video> elements instead: on Chrome for Android that is
 * the SAME system device picker the Cast button would open, with no external
 * script and no new dependency.
 *
 * Honest support matrix (see the task handoff for the full table):
 *  - Chrome Android + a Cast target -> supported, watchAvailability reports a
 *    target and prompt() opens the system picker.
 *  - Desktop Chrome without the Cast integration -> `remote` exists but
 *    watchAvailability reports `available: false`, so the UI hides itself.
 *  - iOS Safari / Firefox / older WebViews / most Android WebViews -> `remote`
 *    does not exist, every helper is a safe no-op and the button never renders.
 *
 * Nothing here throws on an unsupported browser: every entry point may be
 * called unconditionally, including with a null element.
 */

/** RemotePlayback states (`video.remote.state`). */
export const CAST_STATES = Object.freeze(['disconnected', 'connecting', 'connected']);

/**
 * Friendly copy for the errors Chromium rejects prompt()/watchAvailability()
 * with, keyed by DOMException name. Exported so tests and callers can reuse the
 * exact strings.
 */
export const CAST_ERROR_MESSAGES = Object.freeze({
  NotSupportedError: 'Casting is not available in this browser',
  NotFoundError: 'No cast devices found',
  NotAllowedError: 'Casting is blocked — allow it in this browser',
  InvalidStateError: 'Casting is not available right now',
  AbortError: 'Cast was cancelled'
});

// Legacy numeric DOMException codes, for engines that expose code but no name.
const CAST_ERROR_CODES = Object.freeze({
  8: 'NotFoundError', // NOT_FOUND_ERR
  9: 'NotSupportedError', // NOT_SUPPORTED_ERR
  11: 'InvalidStateError', // INVALID_STATE_ERR
  18: 'NotAllowedError', // NOT_ALLOWED_ERR
  20: 'AbortError' // ABORT_ERR
});

const GENERIC_ERROR_MESSAGE = 'Could not start casting';
const NO_VIDEO_MESSAGE = 'Player is not ready yet';

// How long watchAvailability() may stay silent before the caller is told the
// target state is unknown. Silence must not mean "hide the button": some
// engines register the watcher without reporting the current state.
const AVAILABILITY_UNKNOWN_TIMEOUT_MS = 2000;

function errorName(error) {
  if (!error) return '';
  if (error.name) return String(error.name);
  const mapped = CAST_ERROR_CODES[Number(error.code)];
  return mapped || '';
}

/** Map a RemotePlayback/DOMException failure to user-facing copy. */
export function castErrorMessage(error) {
  return CAST_ERROR_MESSAGES[errorName(error)] || GENERIC_ERROR_MESSAGE;
}

function remoteOf(videoEl) {
  try {
    return videoEl && videoEl.remote ? videoEl.remote : null;
  } catch {
    return null;
  }
}

/**
 * Feature detection.
 *
 * Without an element this is the advertised capability check:
 * `typeof HTMLVideoElement !== 'undefined' && 'remote' in HTMLMediaElement.prototype`.
 * With an element it also requires `remote.prompt` to be callable, which walks
 * around stub/broken implementations in old WebViews.
 *
 * A true result does NOT mean a cast target exists — pair it with
 * watchAvailability() before showing UI (desktop Chrome reports the API but
 * usually has nowhere to cast to).
 */
export function canCast(videoEl) {
  try {
    if (typeof HTMLVideoElement === 'undefined' || typeof HTMLMediaElement === 'undefined') return false;
    if (videoEl && typeof videoEl === 'object') {
      const remote = videoEl.remote;
      return Boolean(remote && typeof remote.prompt === 'function');
    }
    return 'remote' in HTMLMediaElement.prototype;
  } catch {
    return false;
  }
}

/** Current cast state: disconnected | connecting | connected. Never throws. */
export function castState(videoEl) {
  const remote = remoteOf(videoEl);
  if (!remote) return 'disconnected';
  try {
    const state = remote.state;
    return CAST_STATES.indexOf(state) >= 0 ? state : 'disconnected';
  } catch {
    return 'disconnected';
  }
}

/** True while a cast connection is being established or already connected. */
export function isCasting(videoEl) {
  const state = castState(videoEl);
  return state === 'connecting' || state === 'connected';
}

function cancelWatchAvailability(remote, watchId) {
  if (!remote || typeof remote.cancelWatchAvailability !== 'function') return;
  try {
    const result = watchId == null ? remote.cancelWatchAvailability() : remote.cancelWatchAvailability(watchId);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    // The watcher already went away (InvalidStateError) — nothing to do.
  }
}

/**
 * Report whether a cast target is available for this element.
 *
 * `onUpdate` is called with one of:
 *   { supported: false, available: false, reason: 'unsupported' }
 *   { supported: true,  available: true|false, reason: 'available'|'unavailable' }
 *   { supported: true,  available: null, unknown: true, reason: 'unknown' }
 *     (capability present but the probe is missing, or it stayed silent)
 * `available === false` means "definitely hide the control" (desktop Chrome
 * with no cast integration answers this way). `available === null` means the
 * caller may keep the control visible and let prompt() decide.
 *
 * Returns an unsubscribe function; it cancels the availability watcher.
 */
export function watchAvailability(videoEl, onUpdate) {
  const emit = (update) => {
    try {
      if (typeof onUpdate === 'function') onUpdate(update);
    } catch {
      // A listener bug must never break casting.
    }
  };

  if (!canCast(videoEl)) {
    emit({ supported: false, available: false, unknown: false, reason: 'unsupported' });
    return () => {};
  }

  const remote = remoteOf(videoEl);
  if (!remote || typeof remote.watchAvailability !== 'function') {
    emit({ supported: true, available: null, unknown: true, reason: 'unknown' });
    return () => {};
  }

  let cancelled = false;
  let watchId = null;
  let unknownTimer = null;
  let sawEvent = false;

  const clearUnknownTimer = () => {
    if (unknownTimer) {
      clearTimeout(unknownTimer);
      unknownTimer = null;
    }
  };

  const report = (update) => {
    if (!cancelled) emit(update);
  };

  try {
    const promise = remote.watchAvailability((available) => {
      if (cancelled) return;
      sawEvent = true;
      clearUnknownTimer();
      report({
        supported: true,
        available: Boolean(available),
        unknown: false,
        reason: available ? 'available' : 'unavailable'
      });
    });

    if (promise && typeof promise.then === 'function') {
      promise
        .then((id) => {
          watchId = id;
          if (cancelled) {
            cancelWatchAvailability(remote, id);
            return;
          }
          if (sawEvent) return;
          unknownTimer = setTimeout(() => {
            unknownTimer = null;
            if (!cancelled && !sawEvent) {
              report({ supported: true, available: null, unknown: true, reason: 'unknown' });
            }
          }, AVAILABILITY_UNKNOWN_TIMEOUT_MS);
        })
        .catch((error) => {
          if (cancelled) return;
          clearUnknownTimer();
          // Desktop Chrome without a Cast target: the API exists, the picker
          // never opens. The control must hide instead of failing on click.
          report({
            supported: true,
            available: false,
            unknown: false,
            reason: 'unsupported',
            error,
            message: castErrorMessage(error)
          });
        });
    }
  } catch (error) {
    report({
      supported: true,
      available: false,
      unknown: false,
      reason: 'unsupported',
      error,
      message: castErrorMessage(error)
    });
  }

  return () => {
    cancelled = true;
    clearUnknownTimer();
    if (watchId != null) cancelWatchAvailability(remote, watchId);
  };
}

/**
 * Attach to a <video> element and return a cast handle.
 *
 * The element is expected to exist (call this from an effect, after React has
 * assigned the ref). A missing element is tolerated: the handle reports
 * `supported: false`, stays in 'disconnected' and prompt() resolves with a
 * friendly "player is not ready" result.
 *
 * Handle API:
 *   supported   boolean — capability of this element
 *   state       'disconnected' | 'connecting' | 'connected' (live)
 *   onchange(fn) subscribe to state changes; fn(state) runs immediately and on
 *               every connect/disconnect event; returns an unsubscribe fn.
 *   prompt()    Promise<{ ok: true, state } | { ok: false, reason, message,
 *               error? }> — NEVER rejects. Calls video.remote.prompt()
 *               synchronously so the click's user activation is preserved.
 *   destroy()   remove the event listeners; further calls are no-ops.
 */
export function attach(videoEl) {
  const supported = canCast(videoEl);
  const listeners = new Set();
  let destroyed = false;

  const currentState = () => (destroyed ? 'disconnected' : castState(videoEl));

  const notify = () => {
    if (destroyed) return;
    const state = currentState();
    listeners.forEach((listener) => {
      try {
        listener(state);
      } catch {
        // One broken subscriber must not starve the others.
      }
    });
  };

  const handleConnect = () => notify();
  const handleDisconnect = () => notify();

  if (supported && videoEl && typeof videoEl.addEventListener === 'function') {
    try {
      videoEl.addEventListener('connect', handleConnect);
      videoEl.addEventListener('disconnect', handleDisconnect);
    } catch {
      // Non-standard stub: stay quiet, prompt() still works if available.
    }
  }

  function prompt() {
    if (!videoEl) {
      return Promise.resolve({
        ok: false,
        state: 'disconnected',
        reason: 'no-video',
        message: NO_VIDEO_MESSAGE
      });
    }
    const remote = remoteOf(videoEl);
    if (!supported || !remote || typeof remote.prompt !== 'function') {
      return Promise.resolve({
        ok: false,
        state: currentState(),
        reason: 'unsupported',
        message: CAST_ERROR_MESSAGES.NotSupportedError
      });
    }
    try {
      // Called synchronously on purpose: Chrome requires transient user
      // activation, which only survives inside the click handler.
      const result = remote.prompt();
      return Promise.resolve(result).then(
        () => ({ ok: true, state: currentState() }),
        (error) => ({
          ok: false,
          state: currentState(),
          reason: errorName(error) || 'UnknownError',
          error,
          message: castErrorMessage(error)
        })
      );
    } catch (error) {
      return Promise.resolve({
        ok: false,
        state: currentState(),
        reason: errorName(error) || 'UnknownError',
        error,
        message: castErrorMessage(error)
      });
    }
  }

  function onchange(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    try {
      listener(currentState());
    } catch {
      // Same rule as notify(): a listener bug is the listener's problem.
    }
    return () => {
      listeners.delete(listener);
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    listeners.clear();
    if (supported && videoEl && typeof videoEl.removeEventListener === 'function') {
      try {
        videoEl.removeEventListener('connect', handleConnect);
        videoEl.removeEventListener('disconnect', handleDisconnect);
      } catch {
        // Ignore.
      }
    }
  }

  return {
    get supported() {
      return supported;
    },
    get state() {
      return currentState();
    },
    onchange,
    prompt,
    destroy
  };
}
