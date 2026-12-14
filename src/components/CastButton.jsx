import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Cast } from 'lucide-react';

import { attach, canCast, watchAvailability } from '../cast';
import '../styles/cast.css';

/**
 * CastButton — the player's "cast to a TV" control, built on the
 * RemotePlayback API (see ../cast.js). No Google Cast SDK: the site's CSP is
 * `script-src 'self'`, so an external SDK could never load. Chrome for Android
 * implements RemotePlayback for real Cast devices; every other browser simply
 * gets no button.
 *
 * Behaviour
 *  - renders ONLY when the API exists AND the availability probe says a target
 *    exists (or cannot say). Desktop Chrome reports the API but usually no
 *    target, so the button stays hidden instead of failing on click.
 *  - joins the existing 44px `ctrl-icon-btn` row; active state while connecting
 *    or connected; aria-label/title always describe the current state.
 *  - a failure shows a short friendly message (mapped DOMException copy), using
 *    the host's toast via `onToast` when provided, otherwise a minimal inline
 *    pill that matches the player's toast idiom.
 *  - TV / unsupported WebViews: no API -> renders nothing.
 *
 * Usage (inside the player, next to the volume / size controls):
 *   <CastButton videoRef={videoRef} />
 *
 * Props
 *   videoRef  React ref object pointing at the <video> element (preferred), OR
 *   video     the element itself.
 *   onToast   optional (message) => void; when omitted the component renders
 *             its own inline message.
 *   className extra class names for the wrapper.
 */

function resolveVideo(videoRef, video) {
  if (videoRef && typeof videoRef === 'object' && 'current' in videoRef) return videoRef.current || null;
  return video || null;
}

export default function CastButton({ videoRef, video = null, onToast, className = '' }) {
  const getVideo = useCallback(() => resolveVideo(videoRef, video), [videoRef, video]);

  // Capability is fixed for the life of the player: the real <video> exists
  // before this control's effects run, and the first render (ref still null)
  // already answers the prototype-level capability question.
  const [supported] = useState(() => canCast(getVideo()));
  const [availability, setAvailability] = useState(null);
  const [remoteState, setRemoteState] = useState('disconnected');
  const [notice, setNotice] = useState(null);

  const handleRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const mountedRef = useRef(true);
  // One prompt per click: while the system picker is open, `remote.state` is
  // still disconnected, so a second tap would ask Chrome to prompt twice.
  const promptingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const element = getVideo();
    if (!element || !canCast(element)) return undefined;

    const handle = attach(element);
    handleRef.current = handle;
    const offState = handle.onchange((next) => setRemoteState(next));
    const offAvailability = watchAvailability(element, (update) => setAvailability(update));

    return () => {
      offState();
      offAvailability();
      handle.destroy();
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [getVideo]);

  const flash = useCallback(
    (message) => {
      if (!mountedRef.current) return;
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
      setNotice(message);
      if (typeof onToast === 'function') {
        try {
          onToast(message);
        } catch {
          // Host toast is best-effort.
        }
        return;
      }
      noticeTimerRef.current = setTimeout(() => {
        noticeTimerRef.current = null;
        if (mountedRef.current) setNotice(null);
      }, 2800);
    },
    [onToast]
  );

  const knownUnavailable = !!(availability && (availability.supported === false || availability.available === false));

  const handleClick = useCallback(async () => {
    if (promptingRef.current) return;
    const handle = handleRef.current;
    if (!handle) {
      flash('Player is not ready yet');
      return;
    }
    const state = handle.state;
    if (state === 'connecting') return; // picker already opening
    if (state === 'connected') {
      // RemotePlayback has no programmatic stop: the Cast control on the
      // device / in the browser owns disconnecting. Say so instead of showing
      // a misleading error.
      flash('Casting is on — stop it from the device');
      return;
    }
    if (knownUnavailable) {
      flash('No cast devices found — connect a Chromecast to the same Wi-Fi');
      return;
    }
    promptingRef.current = true;
    try {
      const result = await handle.prompt();
      if (result && !result.ok && mountedRef.current) flash(result.message);
    } finally {
      promptingRef.current = false;
    }
  }, [flash, knownUnavailable]);

  const active = remoteState === 'connecting' || remoteState === 'connected';

  // The button is shown whenever the browser has the RemotePlayback API, even
  // when no device is currently discoverable (owner feedback 2026-12-15: "I
  // didn't see the cast button in the player"). Hiding it made the feature look
  // absent; instead it stays visible and explains what is missing on tap.
  // Still hidden during the initial probe (no desktop flash) and inside the
  // APK/TV WebViews where the API does not exist at all.
  if (!supported) return null;
  if (!active && availability === null) return null;

  const label = active
    ? remoteState === 'connecting'
      ? 'Casting — connecting to device'
      : 'Casting to a device'
    : 'Cast to a device';
  const title = active
    ? 'Casting — playback is on the remote device'
    : knownUnavailable
      ? 'Cast — no devices found nearby'
      : 'Cast to a TV or speaker';
  const availabilityLabel =
    availability && availability.available === true
      ? 'available'
      : availability && availability.available === false
      ? 'unavailable'
      : 'unknown';

  return (
    <span className={`cast-control${className ? ` ${className}` : ''}`}>
      <button
        type="button"
        className={`cast-btn ctrl-icon-btn${active ? ' active is-casting' : ''}`}
        onClick={handleClick}
        aria-label={label}
        title={title}
        data-state={remoteState}
        data-available={availabilityLabel}
      >
        <Cast size={19} strokeWidth={2} aria-hidden="true" focusable="false" />
      </button>
      {typeof onToast !== 'function' && notice ? (
        <span className="cast-toast" role="status" aria-live="polite">
          {notice}
        </span>
      ) : null}
    </span>
  );
}
