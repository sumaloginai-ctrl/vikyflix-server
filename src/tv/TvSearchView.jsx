import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Star, Film } from 'lucide-react';
import Poster from '../components/Poster';
import { API_BASE } from '../config';
import { formatCleanTitle, getMediaPoster } from '../utils/mediaUtils';
import { getCardMetaLine, getItemRating, isItemSeries, focusEl } from './tvKeys';
import { dedupeSectionItems, parseSearchQuery, matchSearchScore } from '../onlineLibrary';

const KBD_ROWS = [
  ['A', 'B', 'C', 'D', 'E', 'F'],
  ['G', 'H', 'I', 'J', 'K', 'L'],
  ['M', 'N', 'O', 'P', 'Q', 'R'],
  ['S', 'T', 'U', 'V', 'W', 'X'],
  ['Y', 'Z', '0', '1', '2', '3'],
  ['4', '5', '6', '7', '8', '9'],
  ['SPACE', 'DEL', 'CLEAR']
];
const QUICK_PICKS = ['Action', 'Thriller', 'Comedy', 'Tamil', 'Telugu', 'Hindi', 'Korean', 'Horror'];

const getSearchCols = () =>
  (typeof window !== 'undefined' && (window.innerWidth <= 1120 || window.innerHeight <= 640)) ? 3 : 4;

/**
 * TvSearchView — Netflix/YouTube TV side-by-side search:
 * Left: query display + 6x6 keypad; Right: live 4-column poster results.
 * Never drops focus even when 0 results match.
 */
export default function TvSearchView({
  movies = [],
  series = [],
  isActive = true,
  onOpenDetails,
  onRequestRail,
  registerKeyHandler
}) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [remoteState, setRemoteState] = useState({ query: '', items: [] });
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [resCols, setResCols] = useState(getSearchCols);
  const [pane, setPane] = useState('kbd'); // 'kbd' | 'results' | 'picks'
  const [kRow, setKRow] = useState(0);
  const [kCol, setKCol] = useState(0);
  const [resIdx, setResIdx] = useState(0);
  const [pickIdx, setPickIdx] = useState(0);

  const keyRefs = useRef({});
  const resRefs = useRef([]);
  const pickRefs = useRef([]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 150);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncCols = () => setResCols(getSearchCols());
    window.addEventListener('resize', syncCols);
    return () => window.removeEventListener('resize', syncCols);
  }, []);

  // Query the server's full 80k+ policy-filtered catalog + source so Android TV
  // can find every allowed title beyond its fast 6,000-title local browse cache.
  useEffect(() => {
    const q = debounced.trim();
    if (q.length < 2) {
      setRemoteState({ query: '', items: [] });
      setSearchingRemote(false);
      return undefined;
    }
    const ctl = new AbortController();
    let dead = false;
    setRemoteState({ query: '', items: [] });
    setSearchingRemote(true);
    const t = setTimeout(() => {
      fetch(`${API_BASE}/api/moviebox/search?q=${encodeURIComponent(q)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (dead) return;
          setRemoteState({ query: q.toLowerCase(), items: Array.isArray(d?.results) ? d.results : [] });
        })
        .catch(() => {
          if (!dead) setRemoteState({ query: q.toLowerCase(), items: [] });
        })
        .finally(() => {
          if (!dead) setSearchingRemote(false);
        });
    }, 180);
    return () => {
      dead = true;
      clearTimeout(t);
      try { ctl.abort(); } catch (e) {}
    };
  }, [debounced]);

  const index = useMemo(() => {
    const pack = (list) => (list || []).map((item) => ({
      item,
      title: String(item.title || '').toLowerCase(),
      hay: [
        item.title,
        (item._genres || item.genres || (item.metadata && item.metadata.genres) || []).join(' '),
        (item._allLanguages || item._languages || []).join(' '),
        Array.isArray(item.audioVersions) ? item.audioVersions.map((v) => v && v.language).filter(Boolean).join(' ') : '',
        (item.metadata && item.metadata.year) || item.year || ''
      ].join(' ').toLowerCase()
    }));
    return pack(series).concat(pack(movies));
  }, [movies, series]);

  const results = useMemo(() => {
    const parsed = parseSearchQuery(debounced);
    if (!parsed.q) return [];
    const remoteResults = remoteState.query === parsed.q ? remoteState.items : [];
    const scored = [];
    const seen = new Set();
    for (let i = 0; i < index.length; i++) {
      const e = index[i];
      const score = matchSearchScore(e.item, e.title, e.hay, parsed);
      if (score <= 0) continue;
      const id = String(e.item.subjectId || e.item.id || '');
      if (id) seen.add(id);
      scored.push({ item: e.item, score });
    }
    for (let j = 0; j < remoteResults.length; j++) {
      const item = remoteResults[j];
      if (!item) continue;
      const id = String(item.subjectId || item.id || '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      const t = String(item.title || '').toLowerCase();
      const hay = [
        t,
        (item.genres || []).join(' '),
        (item._allLanguages || item._languages || []).join(' '),
        Array.isArray(item.audioVersions) ? item.audioVersions.map((v) => v && v.language).filter(Boolean).join(' ') : '',
        item.year || ''
      ].join(' ').toLowerCase();
      const score = matchSearchScore(item, t, hay, parsed) || 10;
      scored.push({ item, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return dedupeSectionItems(scored.map((x) => x.item)).slice(0, 36);
  }, [debounced, index, remoteState]);

  useEffect(() => {
    setResIdx(0);
    if (pane === 'results' && !results.length) setPane('kbd');
  }, [debounced, results.length, pane]);

  useEffect(() => {
    if (!isActive) return;
    if (pane === 'kbd') {
      focusEl(keyRefs.current[kRow + ':' + kCol], { block: 'nearest', inline: 'nearest' });
    } else if (pane === 'results' && results.length) {
      focusEl(resRefs.current[resIdx], { block: 'center', inline: 'nearest' });
    } else if (pane === 'picks') {
      focusEl(pickRefs.current[pickIdx], { block: 'nearest', inline: 'nearest' });
    }
  }, [isActive, pane, kRow, kCol, resIdx, pickIdx, results.length]);

  const pressKey = (label) => {
    if (label === 'SPACE') setQuery((q) => q + ' ');
    else if (label === 'DEL') setQuery((q) => q.slice(0, -1));
    else if (label === 'CLEAR') setQuery('');
    else setQuery((q) => q + label.toLowerCase());
  };

  useEffect(() => {
    if (!registerKeyHandler) return undefined;
    const handler = (action) => {
      if (pane === 'kbd') {
        const row = KBD_ROWS[kRow] || KBD_ROWS[0];
        if (action === 'LEFT') {
          if (kCol > 0) setKCol(kCol - 1);
          else if (onRequestRail) onRequestRail();
          return true;
        }
        if (action === 'RIGHT') {
          if (kCol < row.length - 1) setKCol(kCol + 1);
          else if (results.length) { setPane('results'); setResIdx(0); }
          else if (!query.trim()) { setPane('picks'); setPickIdx(0); }
          return true;
        }
        if (action === 'DOWN') {
          if (kRow < KBD_ROWS.length - 1) {
            const nr = kRow + 1;
            const nextRow = KBD_ROWS[nr];
            setKRow(nr);
            setKCol(Math.min(kCol, nextRow.length - 1));
          }
          return true;
        }
        if (action === 'UP') {
          if (kRow > 0) {
            const nr = kRow - 1;
            const nextRow = KBD_ROWS[nr];
            setKRow(nr);
            setKCol(Math.min(kCol, nextRow.length - 1));
          }
          return true;
        }
        if (action === 'OK') {
          pressKey(row[kCol]);
          return true;
        }
        return false;
      }

      if (pane === 'picks') {
        if (action === 'LEFT') {
          if (pickIdx > 0) setPickIdx(pickIdx - 1);
          else setPane('kbd');
          return true;
        }
        if (action === 'RIGHT') {
          if (pickIdx < QUICK_PICKS.length - 1) setPickIdx(pickIdx + 1);
          return true;
        }
        if (action === 'OK') {
          setQuery(QUICK_PICKS[pickIdx].toLowerCase());
          return true;
        }
        return false;
      }

      // pane === 'results'
      const col = resIdx % resCols;
      if (action === 'LEFT') {
        if (col > 0) setResIdx(resIdx - 1);
        else setPane('kbd');
        return true;
      }
      if (action === 'RIGHT') {
        if (resIdx < results.length - 1 && col < resCols - 1) setResIdx(resIdx + 1);
        return true;
      }
      if (action === 'DOWN') {
        if (resIdx + resCols < results.length) setResIdx(resIdx + resCols);
        else if (resIdx < results.length - 1) setResIdx(results.length - 1);
        return true;
      }
      if (action === 'UP') {
        if (resIdx >= resCols) setResIdx(resIdx - resCols);
        return true;
      }
      if (action === 'OK' && results[resIdx]) {
        onOpenDetails(results[resIdx]);
        return true;
      }
      return false;
    };
    return registerKeyHandler(handler);
  }, [registerKeyHandler, pane, kRow, kCol, resIdx, resCols, pickIdx, results, query, onOpenDetails, onRequestRail]);

  return (
    <div className="tvx-search">
      <div className="tvx-search-left">
        <div className="tvx-search-query" aria-live="polite">
          <Search size={22} aria-hidden="true" style={{ color: 'var(--tvx-accent, #7dd3fc)', flexShrink: 0 }} />
          {query ? (
            <span>{query}</span>
          ) : (
            <span className="tvx-search-placeholder">Search movies, series, languages…</span>
          )}
        </div>

        <div className="tvx-kbd">
          {KBD_ROWS.map((row, r) => (
            <div key={r} className={'tvx-kbd-row' + (row.length === 3 ? ' tvx-kbd-row--wide' : '')}>
              {row.map((label, c) => {
                const display = label === 'SPACE' ? 'Space' : label === 'DEL' ? 'Del' : label === 'CLEAR' ? 'Clear' : label;
                const focused = isActive && pane === 'kbd' && kRow === r && kCol === c;
                return (
                  <button
                    key={label}
                    ref={(el) => { keyRefs.current[r + ':' + c] = el; }}
                    type="button"
                    className={'tvx-key tvx-focusable' + (row.length === 3 ? ' tvx-key--wide' : '') + (focused ? ' is-tv-focus' : '')}
                    onClick={() => pressKey(label)}
                  >
                    {display}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="tvx-search-right">
        <div className="tvx-grid-title-wrap">
          <span className="tvx-stage-eyebrow">{query.trim() ? 'SEARCH RESULTS' : 'POPULAR SEARCHES'}</span>
          <h1 className="tvx-grid-title">
            {query.trim()
              ? (results.length + ' results for “' + query.trim() + '”' + (searchingRemote ? ' · Searching full library…' : ''))
              : 'Explore'}
          </h1>
        </div>

        {!query.trim() ? (
          <div className="tvx-filter-bar">
            {QUICK_PICKS.map((word, pIdx) => (
              <button
                key={word}
                ref={(el) => { pickRefs.current[pIdx] = el; }}
                type="button"
                className={'tvx-btn tvx-btn--ghost tvx-btn--sm tvx-focusable' + (isActive && pane === 'picks' && pickIdx === pIdx ? ' is-tv-focus' : '')}
                onClick={() => setQuery(word.toLowerCase())}
              >
                {word}
              </button>
            ))}
          </div>
        ) : !results.length ? (
          <div className="tvx-empty">
            <Film size={42} aria-hidden="true" />
            <h3>No matches found</h3>
            <p>Try a shorter title, genre, or language using the keypad on the left.</p>
          </div>
        ) : (
          <div className="tvx-search-grid">
            {results.map((item, idx) => {
              const rating = getItemRating(item);
              const focused = isActive && pane === 'results' && resIdx === idx;
              return (
                <button
                  key={(item.id || '') + ':' + idx}
                  ref={(el) => { resRefs.current[idx] = el; }}
                  type="button"
                  className={'tvx-card' + (focused ? ' is-tv-focus' : '')}
                  onClick={() => onOpenDetails(item)}
                >
                  <div className="tvx-card-media">
                    <Poster item={item} src={getMediaPoster(item)} alt={formatCleanTitle(item.title)} ratio="2 / 3" width={342} eager={idx < 12} className="tvx-card-poster" />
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
    </div>
  );
}
