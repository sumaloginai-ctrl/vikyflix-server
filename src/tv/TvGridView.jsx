import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Star, Film } from 'lucide-react';
import Poster from '../components/Poster';
import { formatCleanTitle, getMediaPoster } from '../utils/mediaUtils';
import { getCardMetaLine, getItemGenres, getItemRating, getItemYearNum, isItemSeries, focusEl } from './tvKeys';
import { dedupeSectionItems } from '../onlineLibrary';

const COLS = 5;
const BATCH = 30;
const SORT_OPTIONS = [
  { id: 'recent', label: 'Latest' },
  { id: 'rating', label: 'Top Rated' },
  { id: 'title', label: 'A–Z' },
  { id: 'year', label: 'Year' }
];

/**
 * TvGridView — Dedicated 5-column 10-foot Browse & "See All" grid.
 * Fixes the real-TV photo issues: generous overscan padding (row 1 never
 * touches a header), unclipped `2026 · Action` metadata, guaranteed focus on
 * open, deterministic +/-5 D-pad math, and Back restores caller focus.
 */
export default function TvGridView({
  title,
  subtitle = '',
  items = [],
  showBack = true,
  showFilters = true,
  genres = [],
  isActive = true,
  initialFocus = null,
  onOpenDetails,
  onBack,
  onRequestRail,
  registerKeyHandler
}) {
  const [sortBy, setSortBy] = useState('recent');
  const [genreFilter, setGenreFilter] = useState('All');
  const [visibleCount, setVisibleCount] = useState(BATCH);

  const filtered = useMemo(() => {
    let list = Array.isArray(items) ? dedupeSectionItems(items) : [];
    if (genreFilter && genreFilter !== 'All') {
      const target = genreFilter.toLowerCase();
      list = list.filter((m) => getItemGenres(m).some((g) => g.toLowerCase() === target));
    }
    if (sortBy === 'recent') return list;
    const copy = list.slice();
    if (sortBy === 'rating') {
      copy.sort((a, b) => (parseFloat(getItemRating(b)) || 0) - (parseFloat(getItemRating(a)) || 0));
    } else if (sortBy === 'title') {
      copy.sort((a, b) => formatCleanTitle(a.title).localeCompare(formatCleanTitle(b.title)));
    } else if (sortBy === 'year') {
      copy.sort((a, b) => getItemYearNum(b) - getItemYearNum(a));
    }
    return copy;
  }, [items, genreFilter, sortBy]);

  const shown = filtered.slice(0, visibleCount);

  // Focus zones: 'bar' (back + sort pills), 'genres' (optional), 'grid'
  const barItems = useMemo(() => {
    const out = [];
    if (showBack) out.push({ id: 'back', type: 'back', label: 'Back' });
    if (showFilters) {
      SORT_OPTIONS.forEach((opt) => out.push({ id: 'sort:' + opt.id, type: 'sort', value: opt.id, label: opt.label }));
    }
    return out;
  }, [showBack, showFilters]);

  const genreChips = useMemo(() => {
    if (!showFilters || !genres.length) return [];
    return ['All'].concat(genres.map((g) => g.id));
  }, [showFilters, genres]);

  const [zone, setZone] = useState(() => {
    if (initialFocus && initialFocus.zone) return initialFocus.zone;
    return shown.length ? 'grid' : (barItems.length ? 'bar' : 'grid');
  });
  const [barIdx, setBarIdx] = useState(0);
  const [genreIdx, setGenreIdx] = useState(0);
  const [gridIdx, setGridIdx] = useState(() => (initialFocus ? initialFocus.gridIdx || 0 : 0));

  const barRefs = useRef([]);
  const genreRefs = useRef([]);
  const cardRefs = useRef([]);

  const safeGridIdx = shown.length ? Math.max(0, Math.min(gridIdx, shown.length - 1)) : 0;

  // Load more tiles smoothly before reaching the bottom row.
  useEffect(() => {
    if (safeGridIdx >= visibleCount - COLS * 2 && visibleCount < filtered.length) {
      setVisibleCount((n) => Math.min(filtered.length, n + BATCH));
    }
  }, [safeGridIdx, visibleCount, filtered.length]);

  // Keep real DOM focus synced and scrolled cleanly clear of the top edge.
  useEffect(() => {
    if (!isActive) return;
    if (zone === 'grid' && shown.length) {
      focusEl(cardRefs.current[safeGridIdx], { block: 'center', inline: 'nearest' });
    } else if (zone === 'genres' && genreChips.length) {
      focusEl(genreRefs.current[genreIdx], { block: 'nearest', inline: 'nearest' });
    } else if (barItems.length) {
      focusEl(barRefs.current[barIdx], { block: 'nearest', inline: 'nearest' });
    }
  }, [isActive, zone, safeGridIdx, barIdx, genreIdx, shown.length, genreChips.length, barItems.length]);

  // Reset grid cursor cleanly when sort/filter changes.
  const applySort = (id) => {
    setSortBy(id);
    setVisibleCount(BATCH);
    setGridIdx(0);
  };
  const applyGenre = (g) => {
    setGenreFilter(g);
    setVisibleCount(BATCH);
    setGridIdx(0);
  };

  useEffect(() => {
    if (!registerKeyHandler) return undefined;
    const handler = (action) => {
      if (action === 'BACK' && showBack && onBack) {
        onBack();
        return true;
      }
      if (zone === 'bar') {
        if (action === 'LEFT') {
          if (barIdx > 0) setBarIdx(barIdx - 1);
          else if (onRequestRail) onRequestRail();
          return true;
        }
        if (action === 'RIGHT') {
          if (barIdx < barItems.length - 1) setBarIdx(barIdx + 1);
          return true;
        }
        if (action === 'DOWN') {
          if (genreChips.length) setZone('genres');
          else if (shown.length) setZone('grid');
          return true;
        }
        if (action === 'OK') {
          const item = barItems[barIdx];
          if (item && item.type === 'back' && onBack) onBack();
          else if (item && item.type === 'sort') applySort(item.value);
          return true;
        }
        return false;
      }
      if (zone === 'genres') {
        if (action === 'LEFT') {
          if (genreIdx > 0) setGenreIdx(genreIdx - 1);
          else if (onRequestRail) onRequestRail();
          return true;
        }
        if (action === 'RIGHT') {
          if (genreIdx < genreChips.length - 1) setGenreIdx(genreIdx + 1);
          return true;
        }
        if (action === 'UP') {
          if (barItems.length) setZone('bar');
          return true;
        }
        if (action === 'DOWN') {
          if (shown.length) setZone('grid');
          return true;
        }
        if (action === 'OK') {
          applyGenre(genreChips[genreIdx]);
          return true;
        }
        return false;
      }

      // zone === 'grid'
      if (!shown.length) {
        if (action === 'LEFT' && onRequestRail) { onRequestRail(); return true; }
        if (action === 'UP' && (genreChips.length || barItems.length)) {
          setZone(genreChips.length ? 'genres' : 'bar');
          return true;
        }
        return false;
      }
      const col = safeGridIdx % COLS;
      if (action === 'LEFT') {
        if (col > 0) setGridIdx(safeGridIdx - 1);
        else if (onRequestRail) onRequestRail();
        return true;
      }
      if (action === 'RIGHT') {
        if (safeGridIdx < shown.length - 1 && col < COLS - 1) setGridIdx(safeGridIdx + 1);
        return true;
      }
      if (action === 'DOWN') {
        const next = safeGridIdx + COLS;
        if (next < shown.length) setGridIdx(next);
        else if (safeGridIdx < shown.length - 1) setGridIdx(shown.length - 1);
        return true;
      }
      if (action === 'UP') {
        if (safeGridIdx >= COLS) setGridIdx(safeGridIdx - COLS);
        else if (genreChips.length) setZone('genres');
        else if (barItems.length) setZone('bar');
        return true;
      }
      if (action === 'OK') {
        onOpenDetails(shown[safeGridIdx], { zone: 'grid', gridIdx: safeGridIdx });
        return true;
      }
      return false;
    };
    return registerKeyHandler(handler);
  }, [registerKeyHandler, zone, barIdx, genreIdx, safeGridIdx, barItems, genreChips, shown, showBack, onBack, onOpenDetails, onRequestRail]);

  return (
    <div className="tvx-grid-page">
      <header className="tvx-grid-header">
        <div className="tvx-grid-header-left">
          {showBack && (
            <button
              ref={(el) => { barRefs.current[0] = el; }}
              type="button"
              className={'tvx-btn tvx-btn--ghost tvx-btn--sm tvx-focusable' + (isActive && zone === 'bar' && barIdx === 0 ? ' is-tv-focus' : '')}
              onClick={() => onBack && onBack()}
            >
              <ArrowLeft size={16} aria-hidden="true" />
              <span>Back</span>
            </button>
          )}
          <div className="tvx-grid-title-wrap">
            <h1 className="tvx-grid-title">{title}</h1>
            <p className="tvx-grid-sub">
              {subtitle || (filtered.length + (filtered.length === 1 ? ' title' : ' titles'))}
              {genreFilter !== 'All' ? ' \u00B7 ' + genreFilter : ''}
            </p>
          </div>
        </div>

        {showFilters && (
          <div className="tvx-filter-bar" role="group" aria-label="Sort titles">
            {SORT_OPTIONS.map((opt, idx) => {
              const bIndex = (showBack ? 1 : 0) + idx;
              const isFocused = isActive && zone === 'bar' && barIdx === bIndex;
              return (
                <button
                  key={opt.id}
                  ref={(el) => { barRefs.current[bIndex] = el; }}
                  type="button"
                  className={
                    'tvx-btn tvx-btn--sm tvx-btn--chip tvx-focusable' +
                    (sortBy === opt.id ? ' is-selected' : '') +
                    (isFocused ? ' is-tv-focus' : '')
                  }
                  onClick={() => applySort(opt.id)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {genreChips.length > 0 && (
        <div className="tvx-filter-bar" role="group" aria-label="Filter by genre">
          {genreChips.map((g, idx) => (
            <button
              key={g}
              ref={(el) => { genreRefs.current[idx] = el; }}
              type="button"
              className={
                'tvx-btn tvx-btn--sm tvx-btn--chip tvx-focusable' +
                (genreFilter === g ? ' is-selected' : '') +
                (isActive && zone === 'genres' && genreIdx === idx ? ' is-tv-focus' : '')
              }
              onClick={() => applyGenre(g)}
            >
              {g}
            </button>
          ))}
        </div>
      )}

      {!shown.length ? (
        <div className="tvx-empty">
          <Film size={44} aria-hidden="true" />
          <h3>Nothing here yet</h3>
          <p>Try a different genre filter or press Left to browse other collections.</p>
        </div>
      ) : (
        <div className="tvx-grid">
          {shown.map((item, idx) => {
            const isFocused = isActive && zone === 'grid' && idx === safeGridIdx;
            const rating = getItemRating(item);
            return (
              <button
                key={(item.id || '') + ':' + idx}
                ref={(el) => { cardRefs.current[idx] = el; }}
                type="button"
                className={'tvx-card' + (isFocused ? ' is-tv-focus' : '')}
                aria-label={formatCleanTitle(item.title)}
                onFocus={() => { setZone('grid'); setGridIdx(idx); }}
                onClick={() => onOpenDetails(item, { zone: 'grid', gridIdx: idx })}
              >
                <div className="tvx-card-media">
                  <Poster
                    item={item}
                    src={getMediaPoster(item)}
                    alt={formatCleanTitle(item.title)}
                    ratio="2 / 3"
                    width={342}
                    eager={idx < Math.max(30, safeGridIdx + 20)}
                    className="tvx-card-poster"
                  />
                  {rating && (
                    <span className="tvx-card-rating">
                      <Star size={10} fill="currentColor" aria-hidden="true" />
                      {rating}
                    </span>
                  )}
                </div>
                <div className="tvx-card-info">
                  <p className="tvx-card-title">{formatCleanTitle(item.title)}</p>
                  <p className="tvx-card-meta">{getCardMetaLine(item) || (isItemSeries(item) ? 'Series' : 'Movie')}</p>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
