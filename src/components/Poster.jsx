import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Film } from 'lucide-react';
import { getMediaPoster } from '../utils/mediaUtils';

// Global cache of successfully loaded and decoded artwork URLs.
// Avoids re-showing skeletons or triggering redundant state updates on scroll.
const loadedPosterUrls = new Set();
// Maps base artwork URL (without query params) -> last decoded URL (e.g. w=342),
// so opening Details or Hero immediately paints the already-cached card artwork
// underneath while higher-res variants stream in (no blank grey skeleton box).
const loadedPosterByPath = new Map();

function baseArtworkPath(url) {
  return String(url || '').split('?')[0];
}

/**
 * Poster — the single place artwork enters the UI.
 *
 * Optimized for silky 60fps scrolling:
 *  - Fast in-memory cache check: cached artwork renders instantly with no skeleton flash.
 *  - decoding="async" + loading="lazy" for native GPU texture streaming.
 *  - Zero duplicate render cycles during fast scroll.
 *  - Custom React.memo equality to avoid re-renders when parent states change.
 */
function Poster({
  item,
  src,
  alt,
  className = '',
  imgClassName = '',
  ratio = '2 / 3',
  eager = false,
  width = 0,
  placeholderSrc = '',
  hideSkeleton = false,
  onClick
}) {
  const resolved = useMemo(() => {
    const raw = src || getMediaPoster(item);
    if (!raw) return '';
    let trimmed = String(raw).trim();
    if (trimmed.startsWith('//')) trimmed = `https:${trimmed}`;
    // Decouple loading priority (`eager`) from image resolution (`width`).
    // Previously `eager` forced `w=1400` (~244–335 KB each) even on 170–300px
    // cards, saturating the Cloudflare tunnel and ffmpeg queue (ERR-46).
    // Card callers pass `width={342}` (~21–43 KB, matching the pre-warmed
    // cache key shared across Home, Languages, and See All); full-bleed
    // hero/detail backdrops omit `width` and keep 700/1400.
    if (trimmed.includes('/api/moviebox/poster/') && !/[?&]w=/.test(trimmed)) {
      const narrow = typeof window !== 'undefined' && window.innerWidth <= 768;
      const resolvedW = width > 0 ? width : (eager ? (narrow ? 700 : 1400) : 342);
      trimmed += `${trimmed.includes('?') ? '&' : '?'}w=${resolvedW}`;
    }
    return trimmed;
  }, [src, item, eager, width]);

  const title = alt || item?.title || '';
  const imgRef = useRef(null);
  const retryTimerRef = useRef(null);
  const [attempt, setAttempt] = useState(0);

  const finalSrc = useMemo(() => {
    if (!resolved) return '';
    if (attempt > 0) {
      const sep = resolved.includes('?') ? '&' : '?';
      return `${resolved}${sep}retry=${attempt}`;
    }
    return resolved;
  }, [resolved, attempt]);

  const [status, setStatus] = useState(() => {
    if (!resolved) return 'error';
    if (loadedPosterUrls.has(resolved)) return 'ready';
    return 'loading';
  });

  // A new URL resets state and checks if it's already in the decoded cache
  useEffect(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (!resolved) {
      setStatus('error');
    } else if (loadedPosterUrls.has(resolved)) {
      setStatus('ready');
    } else {
      setStatus('loading');
    }
    setAttempt(0);
  }, [resolved]);

  useEffect(() => () => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const handleLoad = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (resolved) {
      loadedPosterUrls.add(resolved);
      const base = baseArtworkPath(resolved);
      if (base) loadedPosterByPath.set(base, resolved);
    }
    if (finalSrc) {
      loadedPosterUrls.add(finalSrc);
      const base = baseArtworkPath(finalSrc);
      if (base) loadedPosterByPath.set(base, finalSrc);
    }
    setStatus('ready');
  }, [resolved, finalSrc]);

  const handleError = useCallback(() => {
    if (attempt < 2 && resolved) {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      const delay = attempt === 0 ? 900 : 2200;
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        setAttempt(a => (a < 2 ? a + 1 : a));
      }, delay);
      return;
    }
    console.warn(`[Poster] failed to load artwork: ${finalSrc}`);
    setStatus('error');
  }, [attempt, resolved, finalSrc]);

  // Synchronous ref callback handles browser-cached images before paint
  const setImgNode = useCallback((img) => {
    imgRef.current = img;
    if (img && img.complete) {
      if (img.naturalWidth > 0) {
        if (resolved) {
          loadedPosterUrls.add(resolved);
          const base = baseArtworkPath(resolved);
          if (base) loadedPosterByPath.set(base, resolved);
        }
        if (finalSrc) {
          loadedPosterUrls.add(finalSrc);
          const base = baseArtworkPath(finalSrc);
          if (base) loadedPosterByPath.set(base, finalSrc);
        }
        setStatus('ready');
      } else if (attempt >= 2) {
        setStatus('error');
      }
    }
  }, [resolved, finalSrc, attempt]);

  const retry = useCallback((e) => {
    e.stopPropagation();
    if (!resolved) return;
    setStatus('loading');
    setAttempt(a => a + 1);
  }, [resolved]);

  const initial = (title || '?').trim().charAt(0).toUpperCase();
  // Height as a percentage of width, for engines without aspect-ratio (see
  // the @supports block next to .vf-poster): "2 / 3" → 150%.
  const ratioPad = useMemo(() => {
    const [w, h] = String(ratio).split('/').map((n) => parseFloat(n));
    return w > 0 && h > 0 ? `${((h / w) * 100).toFixed(4)}%` : '150%';
  }, [ratio]);

  const previewSrc = useMemo(() => {
    if (status === 'ready') return '';
    if (placeholderSrc && loadedPosterUrls.has(placeholderSrc) && placeholderSrc !== finalSrc) {
      return placeholderSrc;
    }
    const base = baseArtworkPath(resolved);
    const cached = base ? loadedPosterByPath.get(base) : '';
    if (cached && cached !== finalSrc) return cached;
    if (placeholderSrc) {
      const pBase = baseArtworkPath(placeholderSrc);
      const cachedP = pBase ? loadedPosterByPath.get(pBase) : '';
      if (cachedP && cachedP !== finalSrc) return cachedP;
    }
    return '';
  }, [status, placeholderSrc, resolved, finalSrc]);

  return (
    <div
      className={`vf-poster ${className}`}
      style={{ aspectRatio: ratio, '--poster-pad': ratioPad }}
      onClick={onClick}
    >
      {status === 'loading' && !hideSkeleton && !previewSrc && <div className="vf-skeleton vf-poster-skeleton" />}

      {previewSrc && status !== 'error' && (
        <img
          src={previewSrc}
          alt=""
          aria-hidden="true"
          role="presentation"
          className={`vf-poster-img ${imgClassName} is-ready vf-poster-preview`}
          style={{ position: 'absolute', inset: 0 }}
          decoding="async"
          referrerPolicy="no-referrer"
        />
      )}

      {resolved && status !== 'error' && (
        <img
          key={`${finalSrc}-${attempt}`}
          ref={setImgNode}
          src={finalSrc}
          alt={title}
          className={`vf-poster-img ${imgClassName} ${status === 'ready' ? 'is-ready' : ''}`}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={eager ? 'high' : 'auto'}
          referrerPolicy="no-referrer"
          onLoad={handleLoad}
          onError={handleError}
        />
      )}

      {status === 'error' && (
        <div className="vf-poster-fallback" onClick={retry} role="img" aria-label={title}>
          <div className="vf-poster-fallback-glow" />
          <div className="vf-poster-fallback-emblem">
            <Film size={24} className="vf-poster-fallback-icon" />
            <span className="vf-poster-fallback-initial">{initial}</span>
          </div>
          <span className="vf-poster-fallback-title">{title}</span>
        </div>
      )}
    </div>
  );
}

function arePosterPropsEqual(prevProps, nextProps) {
  if (prevProps.src !== nextProps.src) return false;
  if (prevProps.alt !== nextProps.alt) return false;
  if (prevProps.className !== nextProps.className) return false;
  if (prevProps.imgClassName !== nextProps.imgClassName) return false;
  if (prevProps.ratio !== nextProps.ratio) return false;
  if (prevProps.eager !== nextProps.eager) return false;
  if (prevProps.width !== nextProps.width) return false;
  if (prevProps.placeholderSrc !== nextProps.placeholderSrc) return false;
  if (prevProps.hideSkeleton !== nextProps.hideSkeleton) return false;
  if (prevProps.onClick !== nextProps.onClick) return false;

  const prevId = prevProps.item?.id || prevProps.item?.title;
  const nextId = nextProps.item?.id || nextProps.item?.title;
  if (prevId !== nextId) return false;

  const prevPoster = prevProps.item?.poster || prevProps.item?.posterUrl || prevProps.item?.cover;
  const nextPoster = nextProps.item?.poster || nextProps.item?.posterUrl || nextProps.item?.cover;
  if (prevPoster !== nextPoster) return false;

  return true;
}

export default React.memo(Poster, arePosterPropsEqual);
