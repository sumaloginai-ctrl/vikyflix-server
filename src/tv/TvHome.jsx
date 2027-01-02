import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Info, Star, ChevronRight } from 'lucide-react';
import Poster from '../components/Poster';
import { formatCleanTitle, getMediaBackdrop, getMediaPoster } from '../utils/mediaUtils';
import {
  getCardMetaLine,
  getItemGenres,
  getItemLanguages,
  getItemRating,
  getItemRuntime,
  getItemSynopsis,
  getItemYear,
  isItemSeries,
  focusEl
} from './tvKeys';

/**
 * TvHome — Living-room Cinema Stage + bottom horizontal poster rails.
 * As the user moves across ANY card on ANY shelf, the top stage updates live
 * with that title's backdrop, rating, runtime, languages and synopsis.
 */
export default function TvHome({
  shelves = [],
  heroFallback = null,
  isActive = true,
  onOpenDetails,
  onPlayItem,
  onSeeAll,
  onRequestRail,
  initialFocus = null,
  registerKeyHandler
}) {
  const [zone, setZone] = useState(initialFocus ? initialFocus.zone : 'shelf'); // 'hero' | 'shelf'
  const [heroCol, setHeroCol] = useState(0);
  const [rowIdx, setRowIdx] = useState(() => {
    const r = initialFocus ? initialFocus.row : 0;
    return Math.max(0, Math.min(r, Math.max(0, shelves.length - 1)));
  });
  const [colIdx, setColIdx] = useState(() => (initialFocus ? initialFocus.col : 0));
  // Batch shelf mounting in 4-row slices with 45ms yields so low-GPU Android
  // TV WebViews process D-pad keys smoothly without >5s ANR on cold boot.
  const [mountedCount, setMountedCount] = useState(4);
  const rowColsRef = useRef({});
  const itemRefs = useRef({});
  const heroBtnRefs = useRef([]);

  const clampedRow = Math.max(0, Math.min(rowIdx, Math.max(0, shelves.length - 1)));
  const neededShelves = Math.min(shelves.length, Math.max(4, clampedRow + 4));
  useEffect(() => {
    if (mountedCount < neededShelves) {
      setMountedCount(neededShelves);
      return undefined;
    }
    if (mountedCount >= shelves.length) return undefined;
    const t = setTimeout(() => {
      setMountedCount((n) => Math.min(shelves.length, n + 4));
    }, 45);
    return () => clearTimeout(t);
  }, [mountedCount, neededShelves, shelves.length]);

  const visibleShelves = useMemo(
    () => (mountedCount >= shelves.length ? shelves : shelves.slice(0, mountedCount)),
    [shelves, mountedCount]
  );
  const activeShelf = shelves[clampedRow] || null;
  const maxColForShelf = (s) => (s ? s.items.length + (s.onSeeAll ? 1 : 0) - 1 : 0);
  const clampedCol = Math.max(0, Math.min(colIdx, Math.max(0, maxColForShelf(activeShelf))));

  const focusedItem = useMemo(() => {
    if (zone === 'shelf' && activeShelf && clampedCol < activeShelf.items.length) {
      return activeShelf.items[clampedCol];
    }
    return heroFallback || (shelves[0] && shelves[0].items[0]) || null;
  }, [zone, activeShelf, clampedCol, heroFallback, shelves]);

  // Apply real DOM focus whenever state changes and this view owns focus.
  useEffect(() => {
    if (!isActive || !shelves.length) return;
    if (zone === 'hero') {
      window.scrollTo({ top: 0, behavior: 'auto' });
      focusEl(heroBtnRefs.current[heroCol]);
    } else if (clampedRow === 0) {
      // Horizontal align card 0:col first, then lock vertical scroll to 0 so
      // the top stage title & buttons stay 100% unclipped across TV DPI modes.
      focusEl(itemRefs.current['0:' + clampedCol], { block: 'nearest', inline: 'center' });
      window.scrollTo({ top: 0, behavior: 'auto' });
    } else {
      const key = clampedRow + ':' + clampedCol;
      focusEl(itemRefs.current[key], { block: 'center', inline: 'center' });
    }
  }, [isActive, zone, heroCol, clampedRow, clampedCol, shelves.length]);

  useEffect(() => {
    if (!registerKeyHandler) return undefined;
    const handler = (action) => {
      if (!shelves.length) {
        if (action === 'LEFT' && onRequestRail) { onRequestRail(); return true; }
        return false;
      }
      if (zone === 'hero') {
        if (action === 'LEFT') {
          if (heroCol > 0) setHeroCol(heroCol - 1);
          else if (onRequestRail) onRequestRail();
          return true;
        }
        if (action === 'RIGHT') {
          if (heroCol < 1) setHeroCol(heroCol + 1);
          return true;
        }
        if (action === 'DOWN') {
          setZone('shelf');
          return true;
        }
        if (action === 'OK') {
          if (focusedItem) {
            if (heroCol === 0) onPlayItem(focusedItem, { zone, row: clampedRow, col: clampedCol });
            else onOpenDetails(focusedItem, { zone, row: clampedRow, col: clampedCol });
          }
          return true;
        }
        return false;
      }

      // zone === 'shelf'
      const shelf = shelves[clampedRow];
      const maxCol = maxColForShelf(shelf);
      if (action === 'LEFT') {
        if (clampedCol > 0) {
          const next = clampedCol - 1;
          rowColsRef.current[clampedRow] = next;
          setColIdx(next);
        } else if (onRequestRail) {
          onRequestRail();
        }
        return true;
      }
      if (action === 'RIGHT') {
        if (clampedCol < maxCol) {
          const next = clampedCol + 1;
          rowColsRef.current[clampedRow] = next;
          setColIdx(next);
        }
        return true;
      }
      if (action === 'DOWN') {
        if (clampedRow < shelves.length - 1) {
          const nr = clampedRow + 1;
          const saved = rowColsRef.current[nr] || 0;
          setRowIdx(nr);
          setColIdx(Math.min(saved, maxColForShelf(shelves[nr])));
        }
        return true;
      }
      if (action === 'UP') {
        if (clampedRow > 0) {
          const nr = clampedRow - 1;
          const saved = rowColsRef.current[nr] || 0;
          setRowIdx(nr);
          setColIdx(Math.min(saved, maxColForShelf(shelves[nr])));
        } else {
          setZone('hero');
          setHeroCol(0);
        }
        return true;
      }
      if (action === 'OK' && shelf) {
        if (clampedCol < shelf.items.length) {
          const item = shelf.items[clampedCol];
          if (shelf.isContinue) {
            onPlayItem(item, { zone: 'shelf', row: clampedRow, col: clampedCol });
          } else {
            onOpenDetails(item, { zone: 'shelf', row: clampedRow, col: clampedCol });
          }
        } else if (shelf.onSeeAll) {
          onSeeAll(shelf, { zone: 'shelf', row: clampedRow, col: clampedCol });
        }
        return true;
      }
      return false;
    };
    return registerKeyHandler(handler);
  }, [registerKeyHandler, shelves, zone, heroCol, clampedRow, clampedCol, focusedItem, onOpenDetails, onPlayItem, onSeeAll, onRequestRail]);

  const stageTitle = focusedItem ? formatCleanTitle(focusedItem.title) : 'MovieFlix';
  const stageYear = getItemYear(focusedItem);
  const stageRating = getItemRating(focusedItem);
  const stageGenre = getItemGenres(focusedItem)[0] || '';
  const stageRuntime = getItemRuntime(focusedItem);
  const stageLangs = getItemLanguages(focusedItem).slice(0, 3);
  const stageSynopsis = getItemSynopsis(focusedItem) || 'Browse thousands of movies and series curated for your living room.';
  const stageBackdrop = focusedItem ? (getMediaBackdrop(focusedItem) || getMediaPoster(focusedItem)) : '';
  const stageSeries = isItemSeries(focusedItem);

  return (
    <div className="tvx-home">
      {/* Live preview cinema stage */}
      <section className="tvx-stage" aria-label="Featured preview">
        <div className="tvx-stage-art" aria-hidden="true">
          {focusedItem && (
            <Poster
              item={focusedItem}
              src={stageBackdrop}
              alt=""
              ratio="16 / 9"
              eager
              className="tvx-stage-backdrop"
            />
          )}
          <div className="tvx-stage-scrim-left" />
          <div className="tvx-stage-scrim-bottom" />
        </div>

        <div className="tvx-stage-content">
          <div className="tvx-stage-eyebrow">
            <span>{activeShelf ? activeShelf.title : 'FEATURED'}</span>
            {stageSeries && <span className="tvx-pill">SERIES</span>}
          </div>

          <h1 className="tvx-stage-title">{stageTitle}</h1>

          <div className="tvx-stage-meta">
            {stageRating && (
              <span className="tvx-pill tvx-pill--accent">
                <Star size={12} fill="currentColor" aria-hidden="true" />
                {stageRating}
              </span>
            )}
            {stageYear && <span>{stageYear}</span>}
            {stageGenre && <span>{'\u00B7 ' + stageGenre}</span>}
            {stageRuntime && <span>{'\u00B7 ' + stageRuntime}</span>}
            {stageLangs.map((l) => (
              <span key={l} className="tvx-pill">{l}</span>
            ))}
          </div>

          <p className="tvx-stage-synopsis">{stageSynopsis}</p>

          <div className="tvx-stage-actions">
            <button
              ref={(el) => { heroBtnRefs.current[0] = el; }}
              type="button"
              className={'tvx-btn tvx-btn--primary tvx-focusable' + (isActive && zone === 'hero' && heroCol === 0 ? ' is-tv-focus' : '')}
              onClick={() => focusedItem && onPlayItem(focusedItem, { zone: 'hero', row: clampedRow, col: clampedCol })}
            >
              <Play size={18} fill="currentColor" aria-hidden="true" />
              <span>{stageSeries ? 'Watch / Episodes' : 'Watch Now'}</span>
            </button>
            <button
              ref={(el) => { heroBtnRefs.current[1] = el; }}
              type="button"
              className={'tvx-btn tvx-btn--ghost tvx-focusable' + (isActive && zone === 'hero' && heroCol === 1 ? ' is-tv-focus' : '')}
              onClick={() => focusedItem && onOpenDetails(focusedItem, { zone: 'hero', row: clampedRow, col: clampedCol })}
            >
              <Info size={18} aria-hidden="true" />
              <span>Details</span>
            </button>
          </div>
        </div>
      </section>

      {/* Horizontal poster rails */}
      <div className="tvx-shelves">
        {visibleShelves.map((shelf, rIdx) => (
          <section key={shelf.id} className="tvx-shelf" aria-label={shelf.title}>
            <div className="tvx-shelf-head">
              <h2 className="tvx-shelf-title">
                <span>{shelf.title}</span>
              </h2>
              {shelf.onSeeAll && (
                <span className="tvx-shelf-seeall" aria-hidden="true">
                  See all <ChevronRight size={14} />
                </span>
              )}
            </div>

            <div className="tvx-rail-track">
              {shelf.items.map((item, cIdx) => {
                const isFocused = isActive && zone === 'shelf' && rIdx === clampedRow && cIdx === clampedCol;
                const rating = getItemRating(item);
                const meta = shelf.isContinue && item.watchPct != null
                  ? item.watchPct + '% watched'
                  : getCardMetaLine(item);
                const shouldEager = rIdx === 0 || (rIdx <= 2 && cIdx < 8);
                return (
                  <button
                    key={shelf.id + ':' + (item.id || cIdx)}
                    ref={(el) => { itemRefs.current[rIdx + ':' + cIdx] = el; }}
                    type="button"
                    className={'tvx-card' + (shelf.isContinue ? ' tvx-card--wide' : '') + (isFocused ? ' is-tv-focus' : '')}
                    aria-label={formatCleanTitle(item.title)}
                    onFocus={() => { setZone('shelf'); setRowIdx(rIdx); setColIdx(cIdx); }}
                    onClick={() => {
                      if (shelf.isContinue) onPlayItem(item, { zone: 'shelf', row: rIdx, col: cIdx });
                      else onOpenDetails(item, { zone: 'shelf', row: rIdx, col: cIdx });
                    }}
                  >
                    <div className="tvx-card-media">
                      <Poster
                        item={item}
                        src={shelf.isContinue ? (getMediaBackdrop(item) || getMediaPoster(item)) : getMediaPoster(item)}
                        alt={formatCleanTitle(item.title)}
                        ratio={shelf.isContinue ? '16 / 9' : '2 / 3'}
                        width={342}
                        eager={shouldEager}
                        className="tvx-card-poster"
                      />
                      {rating && !shelf.isTop10 && (
                        <span className="tvx-card-rating">
                          <Star size={10} fill="currentColor" aria-hidden="true" />
                          {rating}
                        </span>
                      )}
                      {shelf.isTop10 && (
                        <span className="tvx-card-rank">{cIdx + 1}</span>
                      )}
                      {shelf.isContinue && item.watchPct != null && (
                        <div className="tvx-card-progress">
                          <div className="tvx-card-progress-fill" style={{ width: Math.min(100, item.watchPct) + '%' }} />
                        </div>
                      )}
                    </div>
                    <div className="tvx-card-info">
                      <p className="tvx-card-title">{formatCleanTitle(item.title)}</p>
                      <p className="tvx-card-meta">{meta || (isItemSeries(item) ? 'Series' : 'Movie')}</p>
                    </div>
                  </button>
                );
              })}

              {shelf.onSeeAll && (
                <button
                  ref={(el) => { itemRefs.current[rIdx + ':' + shelf.items.length] = el; }}
                  type="button"
                  className={'tvx-seeall-tile tvx-focusable' + (isActive && zone === 'shelf' && rIdx === clampedRow && clampedCol === shelf.items.length ? ' is-tv-focus' : '')}
                  onFocus={() => { setZone('shelf'); setRowIdx(rIdx); setColIdx(shelf.items.length); }}
                  onClick={() => onSeeAll(shelf, { zone: 'shelf', row: rIdx, col: shelf.items.length })}
                >
                  <ChevronRight size={34} aria-hidden="true" />
                  <span>See All</span>
                  <small>{shelf.title}</small>
                </button>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
