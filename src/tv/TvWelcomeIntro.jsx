import React, { useCallback, useEffect, useRef, useState } from 'react';
import './tv-intro.css';

const HARD_CAP_MS = 6500;
const FALLBACK_MS = 3800;
const EXIT_MS = 580;

/**
 * TvWelcomeIntro — Hollywood studio opening ident for MovieFlix TV.
 * Plays the real 30fps brushed-titanium & champagne-gold MP4 ident
 * (`/tv-intro.mp4`) with stereo cinema boom/chime audio, gracefully falling
 * back to muted autoplay (if blocked) or an animated keyframe still.
 */
export default function TvWelcomeIntro({ catalogReady = false, onDone }) {
  const [exiting, setExiting] = useState(false);
  const [useFallback, setUseFallback] = useState(false);
  const videoRef = useRef(null);
  const doneRef = useRef(false);
  const videoEndedRef = useRef(false);
  const catalogRef = useRef(catalogReady);
  catalogRef.current = catalogReady;

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    const v = videoRef.current;
    if (v) {
      try { v.pause(); } catch (e) {}
    }
    setExiting(true);
    setTimeout(() => {
      if (onDone) onDone();
    }, EXIT_MS);
  }, [onDone]);

  // Respect prefers-reduced-motion cleanly
  useEffect(() => {
    try {
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setUseFallback(true);
        const t = setTimeout(finish, 900);
        return () => clearTimeout(t);
      }
    } catch (e) {}
    return undefined;
  }, [finish]);

  // Start MP4 playback (try with audio first, fall back cleanly to muted autoplay)
  useEffect(() => {
    if (useFallback) return undefined;
    const v = videoRef.current;
    if (!v) return undefined;
    let cancelled = false;
    v.volume = 0.85;
    const p = v.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        if (cancelled) return;
        v.muted = true;
        const p2 = v.play();
        if (p2 && typeof p2.catch === 'function') {
          p2.catch(() => {
            if (!cancelled) setUseFallback(true);
          });
        }
      });
    }
    return () => { cancelled = true; };
  }, [useFallback]);

  // Safety cap + fallback timer
  useEffect(() => {
    const capTimer = setTimeout(finish, HARD_CAP_MS);
    let fbTimer = null;
    if (useFallback) {
      fbTimer = setTimeout(finish, FALLBACK_MS);
    }
    return () => {
      clearTimeout(capTimer);
      if (fbTimer) clearTimeout(fbTimer);
    };
  }, [useFallback, finish]);

  // When catalog becomes ready after the ident video already finished, exit right away
  useEffect(() => {
    if (catalogReady && videoEndedRef.current) {
      finish();
    }
  }, [catalogReady, finish]);

  // Instant skip on OK / Enter / Space / Back / Click
  useEffect(() => {
    const onKey = (e) => {
      const kc = e.keyCode || 0;
      const k = e.key;
      if (
        k === 'Enter' || k === ' ' || k === 'Escape' || k === 'GoBack' || k === 'Backspace' ||
        kc === 13 || kc === 23 || kc === 32 || kc === 66 || kc === 4 || kc === 27
      ) {
        e.preventDefault();
        e.stopPropagation();
        finish();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [finish]);

  return (
    <div
      id="mf-tv-intro"
      className={exiting ? 'is-exiting' : ''}
      role="presentation"
      onClick={finish}
    >
      {!useFallback ? (
        <video
          ref={videoRef}
          className="tvi-video"
          src="/tv-intro.mp4"
          poster="/tv-ident-frame.jpg"
          playsInline
          preload="auto"
          onEnded={() => {
            videoEndedRef.current = true;
            if (catalogRef.current) finish();
            else setTimeout(finish, 1200);
          }}
          onError={() => setUseFallback(true)}
        />
      ) : (
        <img
          src="/tv-ident-frame.jpg"
          alt="MovieFlix TV"
          className="tvi-still"
        />
      )}

      <div className="tvi-skip">Press OK to skip</div>
    </div>
  );
}
