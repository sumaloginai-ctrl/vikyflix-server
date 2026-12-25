import React, { useEffect, useRef, useState } from 'react';
import { History, Play, Trash2 } from 'lucide-react';
import Poster from '../components/Poster';
import { removeFromWatchHistory, writeWatchProgressMap } from '../watchHistory.js';
import { formatCleanTitle, getMediaPoster } from '../utils/mediaUtils';
import { focusEl } from './tvKeys';

/**
 * TvHistoryView — Clean 10-foot Watch History list with Resume / Remove / Clear.
 */
export default function TvHistoryView({
  items = [],
  isActive = true,
  onResume,
  onChanged,
  onRequestRail,
  registerKeyHandler
}) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [rowIdx, setRowIdx] = useState(0);
  const [colIdx, setColIdx] = useState(0); // 0 = Resume, 1 = Remove
  const [topIdx, setTopIdx] = useState(0);
  const [zone, setZone] = useState(items.length ? 'list' : 'top');
  const refs = useRef({});

  const safeRow = items.length ? Math.max(0, Math.min(rowIdx, items.length - 1)) : 0;

  useEffect(() => {
    if (!isActive) return;
    if (zone === 'top' || !items.length) {
      focusEl(refs.current['top:' + topIdx], { block: 'nearest', inline: 'nearest' });
    } else {
      focusEl(refs.current['row:' + safeRow + ':' + colIdx], { block: 'center', inline: 'nearest' });
    }
  }, [isActive, zone, topIdx, safeRow, colIdx, items.length]);

  const removeOne = (id) => {
    removeFromWatchHistory(String(id));
    if (onChanged) onChanged();
  };
  const clearAll = () => {
    writeWatchProgressMap({});
    setConfirmClear(false);
    setZone('top');
    if (onChanged) onChanged();
  };

  useEffect(() => {
    if (!registerKeyHandler) return undefined;
    const handler = (action) => {
      if (zone === 'top' || !items.length) {
        const maxTop = confirmClear ? 1 : 0;
        if (action === 'LEFT') {
          if (topIdx > 0) setTopIdx(topIdx - 1);
          else if (onRequestRail) onRequestRail();
          return true;
        }
        if (action === 'RIGHT') {
          if (topIdx < maxTop) setTopIdx(topIdx + 1);
          return true;
        }
        if (action === 'DOWN' && items.length) {
          setZone('list');
          return true;
        }
        if (action === 'OK' && items.length) {
          if (!confirmClear) { setConfirmClear(true); setTopIdx(0); }
          else if (topIdx === 0) { setConfirmClear(false); }
          else clearAll();
          return true;
        }
        if (action === 'BACK' && confirmClear) {
          setConfirmClear(false);
          return true;
        }
        return false;
      }

      if (action === 'LEFT') {
        if (colIdx > 0) setColIdx(colIdx - 1);
        else if (onRequestRail) onRequestRail();
        return true;
      }
      if (action === 'RIGHT') {
        if (colIdx < 1) setColIdx(1);
        return true;
      }
      if (action === 'DOWN') {
        if (safeRow < items.length - 1) setRowIdx(safeRow + 1);
        return true;
      }
      if (action === 'UP') {
        if (safeRow > 0) setRowIdx(safeRow - 1);
        else { setZone('top'); setTopIdx(0); }
        return true;
      }
      if (action === 'OK') {
        const entry = items[safeRow];
        if (!entry) return true;
        if (colIdx === 0) onResume(entry);
        else removeOne(entry.id);
        return true;
      }
      return false;
    };
    return registerKeyHandler(handler);
  }, [registerKeyHandler, zone, topIdx, safeRow, colIdx, items, confirmClear, onResume, onRequestRail]);

  return (
    <div className="tvx-grid-page">
      <header className="tvx-grid-header">
        <div className="tvx-grid-title-wrap">
          <span className="tvx-stage-eyebrow">WATCH ACTIVITY</span>
          <h1 className="tvx-grid-title">Watch History</h1>
          <p className="tvx-grid-sub">{items.length} {items.length === 1 ? 'title' : 'titles'}</p>
        </div>

        {items.length > 0 && (
          <div className="tvx-filter-bar">
            {confirmClear ? (
              <>
                <button
                  ref={(el) => { refs.current['top:0'] = el; }}
                  type="button"
                  className={'tvx-btn tvx-btn--ghost tvx-btn--sm tvx-focusable' + (isActive && zone === 'top' && topIdx === 0 ? ' is-tv-focus' : '')}
                  onClick={() => setConfirmClear(false)}
                >
                  Cancel
                </button>
                <button
                  ref={(el) => { refs.current['top:1'] = el; }}
                  type="button"
                  className={'tvx-btn tvx-btn--primary tvx-btn--sm tvx-focusable' + (isActive && zone === 'top' && topIdx === 1 ? ' is-tv-focus' : '')}
                  onClick={clearAll}
                >
                  Clear All
                </button>
              </>
            ) : (
              <button
                ref={(el) => { refs.current['top:0'] = el; }}
                type="button"
                className={'tvx-btn tvx-btn--ghost tvx-btn--sm tvx-focusable' + (isActive && zone === 'top' && topIdx === 0 ? ' is-tv-focus' : '')}
                onClick={() => { setConfirmClear(true); setTopIdx(0); }}
              >
                <Trash2 size={15} aria-hidden="true" />
                <span>Clear history</span>
              </button>
            )}
          </div>
        )}
      </header>

      {!items.length ? (
        <div className="tvx-empty">
          <History size={46} aria-hidden="true" />
          <h3>Nothing watched yet</h3>
          <p>Start a movie or episode and it will show up here for one-click resume.</p>
        </div>
      ) : (
        <div className="tvx-hist-list">
          {items.map((item, idx) => {
            const pct = Math.max(0, Math.min(100, Math.round(Number(item.watchPct) || 0)));
            return (
              <div key={item.id} className="tvx-hist-row">
                <div className="tvx-hist-poster">
                  <Poster item={item} src={getMediaPoster(item)} alt={formatCleanTitle(item.title)} ratio="2 / 3" />
                </div>
                <div className="tvx-hist-info">
                  <h3>{formatCleanTitle(item.title)}</h3>
                  <div className="tvx-hist-bar">
                    <div className="tvx-hist-bar-fill" style={{ width: pct + '%' }} />
                  </div>
                  <span className="tvx-grid-sub">{pct}% watched</span>
                </div>
                <div className="tvx-hist-actions">
                  <button
                    ref={(el) => { refs.current['row:' + idx + ':0'] = el; }}
                    type="button"
                    className={'tvx-btn tvx-btn--primary tvx-btn--sm tvx-focusable' + (isActive && zone === 'list' && safeRow === idx && colIdx === 0 ? ' is-tv-focus' : '')}
                    onClick={() => onResume(item)}
                  >
                    <Play size={15} fill="currentColor" aria-hidden="true" />
                    <span>Resume</span>
                  </button>
                  <button
                    ref={(el) => { refs.current['row:' + idx + ':1'] = el; }}
                    type="button"
                    className={'tvx-btn tvx-btn--ghost tvx-btn--sm tvx-focusable' + (isActive && zone === 'list' && safeRow === idx && colIdx === 1 ? ' is-tv-focus' : '')}
                    onClick={() => removeOne(item.id)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
