import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Clock, History, Play, Trash2 } from 'lucide-react';

import Poster from './Poster';
import { useBackHandler } from '../backNav';
import { removeFromWatchHistory, writeWatchProgressMap } from '../watchHistory.js';
import { formatCleanTitle } from '../utils/mediaUtils';
import '../styles/history.css';

/**
 * HistoryView — the Watch History screen.
 *
 * A full in-app view over the same entries the Home "Continue Watching" rail
 * uses: App passes the already-joined `items` (catalog metadata + saved
 * position + lastWatched), so this view never re-reads the catalog or the
 * progress store to render a row. Storage writes go through watchHistory.js:
 *
 *   - Remove drops ONE entry with removeFromWatchHistory(id), then tells the
 *     parent (onRemove) so the rail and this list re-derive from the store;
 *   - Clear history asks first ("Clear watch history? This cannot be undone"
 *     -> Cancel / Clear, the same inline confirm pattern DownloadsView uses),
 *     then empties the store and tells the parent (onClear).
 *
 * Every control is a real <button> (or a role="button" card with tabIndex 0)
 * at >= 44px, so the TV spatial navigator (tv.js) can reach it. The global
 * .tv-mode focus outline is deliberately not overridden here.
 */

const UNTITLED = 'Untitled';

function cleanTitle(item) {
  const raw = String((item && (item.title || item.name)) || '').trim();
  if (!raw) return UNTITLED;
  try {
    return formatCleanTitle(raw) || raw;
  } catch (e) {
    return raw;
  }
}

/** Saved position as an integer 0-100. Thin synced entries may lack a duration. */
function watchPercent(item) {
  if (!item) return 0;
  let pct = Number(item.watchPct);
  if (!Number.isFinite(pct)) {
    const duration = Number(item.watchDuration) || 0;
    const current = Number(item.watchProgress) || 0;
    pct = duration > 0 ? (current / duration) * 100 : 0;
  }
  if (!Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/** Human relative time for lastWatched (ms epoch). '' when unavailable. */
function relativeTime(timestamp) {
  const value = Number(timestamp) || 0;
  if (value <= 0) return '';
  const diff = Date.now() - value;
  if (diff < 60000) return 'Just now'; // includes small clock skew: never "in 2 min"
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 30) return days + ' days ago';
  try {
    return new Date(value).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
  } catch (e) {
    return '';
  }
}

function yearLabel(item) {
  if (!item) return '';
  const raw = (item.metadata && item.metadata.year) || item.year || item.releaseDate || '';
  const match = String(raw).match(/\d{4}/);
  return match ? match[0] : '';
}

/** "2024 · Season 1 · Episode 2" for series, "2024" for films; '' when unknown. */
function metaLine(item) {
  if (!item) return '';
  const parts = [];
  const year = yearLabel(item);
  if (year) parts.push(year);
  const isSeries = Boolean(item.isSeries || item.subjectType === 2 || item.seriesTitle);
  if (isSeries) {
    const season = Number(item.seasonNumber) || 1;
    const episode = Number(item.episodeNumber) || 1;
    parts.push('Season ' + season);
    parts.push('Episode ' + episode);
  }
  return parts.join(' \u00B7 ');
}

export default function HistoryView({
  items = [],
  onPlay = null,
  onBack = null,
  onBrowse = null,
  onRemove = null,
  onClear = null
}) {
  const [confirmClear, setConfirmClear] = useState(false);
  // Only used when the parent passes no onRemove/onClear callback (standalone
  // mount): the row still disappears after removeFromWatchHistory. In the app
  // the parent filters its own list and re-derives it from the store.
  const [dismissed, setDismissed] = useState(() => new Set());

  const source = Array.isArray(items) ? items : [];
  const visibleItems = dismissed.size
    ? source.filter((item) => item && !dismissed.has(String(item.id)))
    : source;
  const count = visibleItems.length;

  const cancelClear = useCallback(() => {
    setConfirmClear(false);
    return true;
  }, []);

  // Back (Android hardware, browser Back, TV remote) cancels an open confirm
  // first; App's runBack closes the view itself once nothing is confirmed.
  useBackHandler(Boolean(confirmClear), cancelClear);

  useEffect(() => {
    if (!confirmClear) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelClear();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmClear, cancelClear]);

  // Removing the last row (or clearing from elsewhere) closes a stale confirm.
  useEffect(() => {
    if (count === 0) setConfirmClear(false);
  }, [count]);

  const handleResume = useCallback((item) => {
    if (typeof onPlay === 'function') onPlay(item);
  }, [onPlay]);

  const handleRemove = useCallback((item) => {
    const id = String((item && item.id) || '');
    if (!id) return;
    // Remove only this entry from the persisted progress map, never the list.
    removeFromWatchHistory(id);
    if (typeof onRemove === 'function') {
      onRemove(id);
    } else {
      setDismissed((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });
    }
  }, [onRemove]);

  const handleClear = useCallback(() => {
    // Empty the whole progress map (including entries the catalog can no
    // longer join, which are not listed here but still live in the store).
    writeWatchProgressMap({});
    setConfirmClear(false);
    setDismissed(new Set());
    if (typeof onClear === 'function') {
      onClear();
    } else {
      setDismissed(new Set(source.map((item) => String(item.id))));
    }
  }, [onClear, source]);

  return (
    <div className="hist-page">
      <header className="hist-header">
        <div className="hist-shell hist-header-inner">
          <button
            type="button"
            className="vf-btn ghost hist-back"
            onClick={onBack}
            aria-label="Back to My List"
          >
            <ArrowLeft size={18} aria-hidden="true" />
            <span>Back</span>
          </button>
          <div className="hist-heading">
            <span className="hist-eyebrow">Watch activity</span>
            <h1 className="hist-title">Watch History</h1>
            <p className="hist-subtitle">
              Every title you have started, newest first. Resume in one press, remove a single entry,
              or clear the whole list.
            </p>
          </div>
        </div>
      </header>

      <div className="hist-shell hist-body">
        <div className="hist-toolbar">
          <span className="hist-count" aria-live="polite">
            {count} {count === 1 ? 'title' : 'titles'}
          </span>
          {count > 0 && (confirmClear ? (
            <div className="hist-confirm" role="group" aria-label="Confirm clear watch history">
              <span className="hist-confirm-text">Clear watch history? This cannot be undone</span>
              <button
                type="button"
                className="vf-btn ghost hist-action"
                onClick={cancelClear}
              >
                Cancel
              </button>
              <button
                type="button"
                className="vf-btn primary hist-action"
                onClick={handleClear}
              >
                Clear
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="vf-btn ghost hist-action hist-clear"
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 size={16} aria-hidden="true" />
              <span>Clear history</span>
            </button>
          ))}
        </div>

        {count === 0 ? (
          <section className="hist-empty" aria-live="polite">
            <div className="hist-empty-icon" aria-hidden="true">
              <History size={38} />
            </div>
            <h2>Nothing watched yet</h2>
            <p>
              Start a movie or an episode and it shows up here, so you can pick up right where you
              left off on any screen.
            </p>
            <div className="hist-empty-actions">
              {typeof onBrowse === 'function' && (
                <button type="button" className="vf-btn primary hist-browse" onClick={onBrowse}>
                  <span>Browse catalog</span>
                </button>
              )}
            </div>
          </section>
        ) : (
          <div className="hist-list" role="list" aria-label="Watch history">
            {visibleItems.map((item) => {
              const key = String(item.id);
              const title = cleanTitle(item);
              const pct = watchPercent(item);
              const meta = metaLine(item);
              const watched = relativeTime(item.lastWatched);
              return (
                <article key={key} className="hist-row vf-surface" role="listitem">
                  {/* Artwork is the row's card: focusable on TV and acts like Resume. */}
                  <div
                    className="hist-row-media"
                    role="button"
                    tabIndex={0}
                    onClick={() => handleResume(item)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        handleResume(item);
                      }
                    }}
                    aria-label={'Resume ' + title}
                  >
                    <Poster
                      item={item}
                      alt={title}
                      ratio="2 / 3"
                      className="hist-row-poster"
                    />
                  </div>

                  <div className="hist-row-main">
                    <div className="hist-row-heading">
                      <h3 className="hist-row-title">{title}</h3>
                    </div>
                    {meta && <p className="hist-row-meta">{meta}</p>}
                    <div className="hist-progress">
                      <div
                        className="hist-progress-bar"
                        role="progressbar"
                        aria-label={'Watch progress for ' + title}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={pct}
                        aria-valuetext={pct + '% watched'}
                      >
                        <span className="hist-progress-fill" style={{ width: pct + '%' }} />
                      </div>
                      <div className="hist-progress-meta">
                        <span className="hist-progress-pct">{pct}% watched</span>
                        {watched && (
                          <span className="hist-progress-time">
                            <Clock size={13} aria-hidden="true" />
                            <span>Last watched {watched}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="hist-row-actions">
                    <button
                      type="button"
                      className="vf-btn primary hist-action"
                      onClick={() => handleResume(item)}
                      aria-label={'Resume ' + title}
                    >
                      <Play size={16} fill="currentColor" aria-hidden="true" />
                      <span>Resume</span>
                    </button>
                    <button
                      type="button"
                      className="vf-btn ghost hist-action hist-remove"
                      onClick={() => handleRemove(item)}
                      aria-label={'Remove ' + title + ' from watch history'}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
