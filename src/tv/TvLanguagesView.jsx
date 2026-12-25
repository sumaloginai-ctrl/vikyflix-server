import React, { useEffect, useRef, useState } from 'react';
import { Star, ChevronRight, Film } from 'lucide-react';
import Poster from '../components/Poster';
import { formatCleanTitle, getMediaPoster } from '../utils/mediaUtils';
import { getCardMetaLine, getItemRating, isItemSeries, focusEl } from './tvKeys';

/**
 * TvLanguagesView — Real movie & series poster shelves grouped by language.
 * Replaces flat colored language tiles with immediate browseable artwork rows
 * (Tamil, Telugu, English, Hindi, Malayalam, Kannada, Korean), each ending with
 * a See All tile that opens the full 5-column TvGridView for that language.
 */
export default function TvLanguagesView({
  shelves = [],
  isActive = true,
  initialFocus = null,
  onOpenDetails,
  onSeeAll,
  onRequestRail,
  registerKeyHandler
}) {
  const [rowIdx, setRowIdx] = useState(() => {
    const r = initialFocus ? initialFocus.row || 0 : 0;
    return Math.max(0, Math.min(r, Math.max(0, shelves.length - 1)));
  });
  const [colIdx, setColIdx] = useState(() => (initialFocus ? initialFocus.col || 0 : 0));
  const rowColsRef = useRef({});
  const itemRefs = useRef({});

  const clampedRow = Math.max(0, Math.min(rowIdx, Math.max(0, shelves.length - 1)));
  const maxColForShelf = (s) => (s ? s.items.length + (s.onSeeAll ? 1 : 0) - 1 : 0);
  const clampedCol = Math.max(0, Math.min(colIdx, Math.max(0, maxColForShelf(shelves[clampedRow]))));

  useEffect(() => {
    if (!isActive || !shelves.length) return;
    if (clampedRow === 0) {
      window.scrollTo({ top: 0, behavior: 'auto' });
      focusEl(itemRefs.current['0:' + clampedCol], { block: 'nearest', inline: 'center' });
    } else {
      focusEl(itemRefs.current[clampedRow + ':' + clampedCol], { block: 'center', inline: 'center' });
    }
  }, [isActive, clampedRow, clampedCol, shelves.length]);

  useEffect(() => {
    if (!registerKeyHandler) return undefined;
    const handler = (action) => {
      if (!shelves.length) {
        if (action === 'LEFT' && onRequestRail) { onRequestRail(); return true; }
        return false;
      }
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
        }
        return true;
      }
      if (action === 'OK' && shelf) {
        if (clampedCol < shelf.items.length) {
          onOpenDetails(shelf.items[clampedCol], { row: clampedRow, col: clampedCol });
        } else if (shelf.onSeeAll) {
          onSeeAll(shelf, { row: clampedRow, col: clampedCol });
        }
        return true;
      }
      return false;
    };
    return registerKeyHandler(handler);
  }, [registerKeyHandler, shelves, clampedRow, clampedCol, onOpenDetails, onSeeAll, onRequestRail]);

  return (
    <div className="tvx-lang-page">
      <header className="tvx-lang-header">
        <span className="tvx-stage-eyebrow">REGIONAL CINEMA</span>
        <h1 className="tvx-grid-title">Languages</h1>
      </header>

      {!shelves.length ? (
        <div className="tvx-empty" style={{ margin: '0 40px' }}>
          <Film size={44} aria-hidden="true" />
          <h3>No language shelves yet</h3>
          <p>Wait a moment for the catalog to sync and try again.</p>
        </div>
      ) : (
        <div className="tvx-shelves">
          {shelves.map((shelf, rIdx) => (
            <section key={shelf.id} className="tvx-shelf" aria-label={shelf.title}>
              <div className="tvx-shelf-head">
                <h2 className="tvx-shelf-title">
                  {shelf.code && <span className="tvx-lang-code-pill">{shelf.code}</span>}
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
                  const isFocused = isActive && rIdx === clampedRow && cIdx === clampedCol;
                  const rating = getItemRating(item);
                  const shouldEager = rIdx <= 1 && cIdx < 8;
                  return (
                    <button
                      key={shelf.id + ':' + (item.id || cIdx)}
                      ref={(el) => { itemRefs.current[rIdx + ':' + cIdx] = el; }}
                      type="button"
                      className={'tvx-card' + (isFocused ? ' is-tv-focus' : '')}
                      aria-label={formatCleanTitle(item.title)}
                      onFocus={() => { setRowIdx(rIdx); setColIdx(cIdx); }}
                      onClick={() => onOpenDetails(item, { row: rIdx, col: cIdx })}
                    >
                      <div className="tvx-card-media">
                        <Poster
                          item={item}
                          src={getMediaPoster(item)}
                          alt={formatCleanTitle(item.title)}
                          ratio="2 / 3"
                          width={342}
                          eager={shouldEager}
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

                {shelf.onSeeAll && (
                  <button
                    ref={(el) => { itemRefs.current[rIdx + ':' + shelf.items.length] = el; }}
                    type="button"
                    className={'tvx-seeall-tile tvx-focusable' + (isActive && rIdx === clampedRow && clampedCol === shelf.items.length ? ' is-tv-focus' : '')}
                    onFocus={() => { setRowIdx(rIdx); setColIdx(shelf.items.length); }}
                    onClick={() => onSeeAll(shelf, { row: rIdx, col: shelf.items.length })}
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
      )}
    </div>
  );
}
