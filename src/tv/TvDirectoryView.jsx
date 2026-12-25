import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { focusEl } from './tvKeys';

/**
 * TvDirectoryView — Balanced 10-foot tile grid for Genres (5x2) & Languages (4-col).
 * Deterministic +/-cols D-pad movement; Left from column 0 opens the Left Rail.
 */
export default function TvDirectoryView({
  eyebrow = 'COLLECTIONS',
  title = 'Browse',
  cols = 4,
  tiles = [],
  isActive = true,
  initialFocus = null,
  onSelectTile,
  onRequestRail,
  registerKeyHandler
}) {
  const [idx, setIdx] = useState(() => {
    const start = initialFocus && typeof initialFocus.idx === 'number' ? initialFocus.idx : 0;
    return Math.max(0, Math.min(start, Math.max(0, tiles.length - 1)));
  });
  const tileRefs = useRef([]);
  const safeIdx = tiles.length ? Math.max(0, Math.min(idx, tiles.length - 1)) : 0;

  useEffect(() => {
    if (!isActive || !tiles.length) return;
    focusEl(tileRefs.current[safeIdx], { block: 'center', inline: 'nearest' });
  }, [isActive, safeIdx, tiles.length]);

  useEffect(() => {
    if (!registerKeyHandler) return undefined;
    const handler = (action) => {
      if (!tiles.length) {
        if (action === 'LEFT' && onRequestRail) { onRequestRail(); return true; }
        return false;
      }
      const col = safeIdx % cols;
      if (action === 'LEFT') {
        if (col > 0) setIdx(safeIdx - 1);
        else if (onRequestRail) onRequestRail();
        return true;
      }
      if (action === 'RIGHT') {
        if (safeIdx < tiles.length - 1 && col < cols - 1) setIdx(safeIdx + 1);
        return true;
      }
      if (action === 'DOWN') {
        const next = safeIdx + cols;
        if (next < tiles.length) setIdx(next);
        else if (safeIdx < tiles.length - 1) setIdx(tiles.length - 1);
        return true;
      }
      if (action === 'UP') {
        if (safeIdx >= cols) setIdx(safeIdx - cols);
        return true;
      }
      if (action === 'OK') {
        onSelectTile(tiles[safeIdx], { idx: safeIdx });
        return true;
      }
      return false;
    };
    return registerKeyHandler(handler);
  }, [registerKeyHandler, tiles, safeIdx, cols, onSelectTile, onRequestRail]);

  return (
    <div className="tvx-grid-page">
      <header className="tvx-grid-header">
        <div className="tvx-grid-title-wrap">
          <span className="tvx-stage-eyebrow">{eyebrow}</span>
          <h1 className="tvx-grid-title">{title}</h1>
          <p className="tvx-grid-sub">{tiles.length} collections</p>
        </div>
      </header>

      <div className={'tvx-dir-grid tvx-dir-grid--' + cols}>
        {tiles.map((tile, i) => {
          const isFocused = isActive && i === safeIdx;
          return (
            <button
              key={tile.id}
              ref={(el) => { tileRefs.current[i] = el; }}
              type="button"
              className={'tvx-dir-tile tvx-focusable' + (isFocused ? ' is-tv-focus' : '')}
              style={{ background: tile.bg }}
              onFocus={() => setIdx(i)}
              onClick={() => onSelectTile(tile, { idx: i })}
            >
              <div className="tvx-dir-tile-top">
                {tile.code && <span className="tvx-dir-tile-code">{tile.code}</span>}
                <ChevronRight size={20} className="tvx-dir-tile-arrow" aria-hidden="true" />
              </div>
              <div>
                <div className="tvx-dir-tile-name">{tile.label}</div>
                <div className="tvx-dir-tile-sub">{tile.sub || (tile.count + ' titles')}</div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
