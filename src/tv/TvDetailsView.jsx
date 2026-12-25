import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Play, Plus, Check, Star, Volume2, Clock } from 'lucide-react';
import Poster from '../components/Poster';
import { API_BASE } from '../config';
import { formatCleanTitle, getMediaBackdrop, getMediaPoster } from '../utils/mediaUtils';
import {
  getCardMetaLine,
  getItemGenres,
  getItemRating,
  getItemRuntime,
  getItemSynopsis,
  getItemYear,
  isItemSeries,
  focusEl
} from './tvKeys';

const EP_COLS = 5;

/**
 * TvDetailsView — Dedicated full-bleed 10-foot details screen for Movies & Series.
 * Focus ALWAYS lands straight on Play (Play S1:E1 for series) on open.
 * Deterministic row navigation: actions <-> audio <-> seasons <-> episodes <-> recs.
 */
export default function TvDetailsView({
  item,
  isWatchlist = false,
  allItems = [],
  onPlayMovie,
  onPlayEpisode,
  onToggleWatchlist,
  onSelectItem,
  onBack,
  registerKeyHandler
}) {
  const isSeries = isItemSeries(item);
  const isOnline = Boolean(
    item && (item._online || item.source === 'MovieBox' || String(item.id || '').indexOf('mb_') === 0)
  );
  const subjectId = item ? item.subjectId : null;

  const [selectedAudioIdx, setSelectedAudioIdx] = useState(0);
  const [onlineSeasons, setOnlineSeasons] = useState(null);
  const [selectedSeasonNum, setSelectedSeasonNum] = useState(1);

  useEffect(() => {
    setSelectedAudioIdx(0);
    setOnlineSeasons(null);
    setSelectedSeasonNum(
      (item && Array.isArray(item.seasons) && item.seasons[0] && item.seasons[0].seasonNumber) || 1
    );
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [item && item.id]);

  // Fetch online episodes (with native AndroidStreamBridge fallback)
  useEffect(() => {
    if (!isSeries || !isOnline || !subjectId) return undefined;
    let dead = false;
    const parseSeasons = (d) => ((d && d.seasons) || [])
      .map((s) => ({
        seasonNumber: s.se,
        episodes: Array.from({ length: s.maxEp || 0 }, (_, i) => ({
          id: subjectId + '-' + s.se + '-' + (i + 1),
          episodeNumber: i + 1,
          seasonNumber: s.se,
          title: 'Episode ' + (i + 1),
          filename: 'Episode'
        }))
      }))
      .filter((s) => s.episodes.length);

    const loadFromBridge = () => {
      try {
        if (!window.AndroidStreamBridge || !window.AndroidStreamBridge.fetchEpisodes) return null;
        const raw = window.AndroidStreamBridge.fetchEpisodes(item.detailPath || String(subjectId));
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        const list = parseSeasons(parsed);
        return list.length ? list : null;
      } catch (e) {
        return null;
      }
    };

    fetch(API_BASE + '/api/moviebox/episodes/' + subjectId)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        if (dead) return;
        const list = parseSeasons(d);
        if (list.length) {
          setOnlineSeasons(list);
          setSelectedSeasonNum(list[0].seasonNumber);
        } else {
          const bridged = loadFromBridge();
          setOnlineSeasons(bridged || []);
          if (bridged && bridged.length) setSelectedSeasonNum(bridged[0].seasonNumber);
        }
      })
      .catch(() => {
        if (dead) return;
        const bridged = loadFromBridge();
        setOnlineSeasons(bridged || []);
        if (bridged && bridged.length) setSelectedSeasonNum(bridged[0].seasonNumber);
      });
    return () => { dead = true; };
  }, [isSeries, isOnline, subjectId, item && item.detailPath]);

  const audioVersions = useMemo(() => {
    if (!item) return [];
    if (Array.isArray(item.audioVersions) && item.audioVersions.length > 0) return item.audioVersions;
    const fromCat = Array.isArray(item._languages) ? item._languages : [];
    if (fromCat.length > 0) {
      return fromCat.map((lang, idx) => ({ language: lang, subjectId: item.id || idx }));
    }
    return [];
  }, [item]);

  const seasons = useMemo(() => {
    if (!isSeries) return [];
    const list = isOnline ? onlineSeasons : (item && item.seasons);
    return Array.isArray(list) ? list : [];
  }, [isSeries, isOnline, onlineSeasons, item]);

  const activeSeason = seasons.find((s) => s.seasonNumber === selectedSeasonNum) || seasons[0] || null;
  const episodes = activeSeason ? (activeSeason.episodes || []) : [];

  const recommendations = useMemo(() => {
    if (!item || !allItems.length) return [];
    const g0 = getItemGenres(item)[0] || '';
    return allItems
      .filter((m) => m && m.id !== item.id && isItemSeries(m) === isSeries && (!g0 || getItemGenres(m).indexOf(g0) >= 0))
      .slice(0, 12);
  }, [item, allItems, isSeries]);

  const zones = useMemo(() => {
    const z = ['actions'];
    if (audioVersions.length > 1) z.push('audio');
    if (isSeries && seasons.length > 1) z.push('seasons');
    if (isSeries && episodes.length > 0) z.push('episodes');
    if (recommendations.length > 0) z.push('recs');
    return z;
  }, [audioVersions.length, isSeries, seasons.length, episodes.length, recommendations.length]);

  const [zone, setZone] = useState('actions');
  const [idx, setIdx] = useState(0); // 0 = Play, 1 = Add to List, 2 = Back (in 'actions')
  const refs = useRef({});

  // Reset focus straight onto Play whenever opening/switching title.
  useEffect(() => {
    setZone('actions');
    setIdx(0);
    const t = setTimeout(() => {
      focusEl(refs.current['actions:0'], { block: 'nearest', inline: 'nearest' });
    }, 30);
    return () => clearTimeout(t);
  }, [item && item.id]);

  useEffect(() => {
    focusEl(refs.current[zone + ':' + idx], {
      block: zone === 'actions' ? 'nearest' : 'center',
      inline: 'nearest'
    });
  }, [zone, idx]);

  const triggerPlay = (ep) => {
    if (!item) return;
    const rowSubjectId = String(item.subjectId || String(item.id || '').replace(/^mb_/, ''));
    const chosen = audioVersions[selectedAudioIdx];
    const chosenId = chosen ? String(chosen.subjectId || '') : '';
    const isOtherEdition = Boolean(chosenId && chosenId !== rowSubjectId && chosenId !== String(item.id || ''));
    const payload = isOtherEdition
      ? Object.assign({}, item, {
          preferredAudioSubjectId: chosenId,
          audioLanguage: chosen.language,
          detailPath: chosen.detailPath || item.detailPath
        })
      : item;

    if (isSeries) {
      const targetEp = ep || episodes[0] || null;
      if (targetEp && onPlayEpisode) {
        onPlayEpisode(targetEp, payload);
      } else if (onPlayMovie) {
        onPlayMovie(payload);
      }
    } else if (onPlayMovie) {
      onPlayMovie(payload);
    }
  };

  useEffect(() => {
    if (!registerKeyHandler) return undefined;
    const handler = (action) => {
      if (action === 'BACK') {
        onBack();
        return true;
      }
      const zPos = zones.indexOf(zone);
      const countFor = (z) => {
        if (z === 'actions') return 3; // Play, Add to List, Back
        if (z === 'audio') return audioVersions.length;
        if (z === 'seasons') return seasons.length;
        if (z === 'episodes') return episodes.length;
        if (z === 'recs') return recommendations.length;
        return 1;
      };

      if (zone === 'episodes') {
        const col = idx % EP_COLS;
        if (action === 'LEFT') { if (col > 0) setIdx(idx - 1); return true; }
        if (action === 'RIGHT') { if (idx < episodes.length - 1 && col < EP_COLS - 1) setIdx(idx + 1); return true; }
        if (action === 'DOWN') {
          if (idx + EP_COLS < episodes.length) setIdx(idx + EP_COLS);
          else if (zPos < zones.length - 1) { setZone(zones[zPos + 1]); setIdx(0); }
          return true;
        }
        if (action === 'UP') {
          if (idx >= EP_COLS) setIdx(idx - EP_COLS);
          else if (zPos > 0) { setZone(zones[zPos - 1]); setIdx(0); }
          return true;
        }
        if (action === 'OK') { triggerPlay(episodes[idx]); return true; }
        return false;
      }

      if (action === 'LEFT') {
        if (idx > 0) setIdx(idx - 1);
        return true;
      }
      if (action === 'RIGHT') {
        if (idx < countFor(zone) - 1) setIdx(idx + 1);
        return true;
      }
      if (action === 'DOWN') {
        if (zPos < zones.length - 1) { setZone(zones[zPos + 1]); setIdx(0); }
        return true;
      }
      if (action === 'UP') {
        if (zPos > 0) { setZone(zones[zPos - 1]); setIdx(0); }
        return true;
      }
      if (action === 'OK') {
        if (zone === 'actions') {
          if (idx === 0) triggerPlay(null);
          else if (idx === 1 && onToggleWatchlist) onToggleWatchlist(item);
          else if (idx === 2) onBack();
        } else if (zone === 'audio') {
          setSelectedAudioIdx(idx);
        } else if (zone === 'seasons' && seasons[idx]) {
          setSelectedSeasonNum(seasons[idx].seasonNumber);
        } else if (zone === 'recs' && recommendations[idx] && onSelectItem) {
          onSelectItem(recommendations[idx]);
        }
        return true;
      }
      return false;
    };
    return registerKeyHandler(handler);
  }, [registerKeyHandler, zones, zone, idx, audioVersions, seasons, episodes, recommendations, item, onBack, onToggleWatchlist, onSelectItem, triggerPlay]);

  if (!item) return null;

  const title = formatCleanTitle(item.title);
  const year = getItemYear(item);
  const rating = getItemRating(item);
  const genres = getItemGenres(item).slice(0, 3);
  const runtime = getItemRuntime(item);
  const synopsis = getItemSynopsis(item) || 'Watch in high definition on MovieFlix TV.';
  const poster = getMediaPoster(item);
  const backdrop = getMediaBackdrop(item) || poster;
  const playLabel = isSeries && episodes[0]
    ? 'Play S' + (activeSeason ? activeSeason.seasonNumber : 1) + ':E' + episodes[0].episodeNumber
    : 'Play';

  return (
    <div className="tvx-det">
      <section className="tvx-det-hero">
        <div className="tvx-stage-art" aria-hidden="true">
          <Poster item={item} src={backdrop} alt="" ratio="16 / 9" eager className="tvx-det-backdrop" />
          <div className="tvx-det-scrim" />
        </div>

        <div className="tvx-det-top">
          <span className="tvx-stage-eyebrow">{isSeries ? 'SERIES DETAILS' : 'MOVIE DETAILS'}</span>
        </div>

        <div className="tvx-det-body">
          <div className="tvx-det-poster">
            <Poster item={item} src={poster} alt={title} ratio="2 / 3" width={700} eager />
          </div>

          <div className="tvx-det-info">
            <h1 className="tvx-det-title">{title}</h1>

            <div className="tvx-stage-meta">
              {rating && (
                <span className="tvx-pill tvx-pill--gold">
                  <Star size={12} fill="currentColor" aria-hidden="true" />
                  {rating}
                </span>
              )}
              {year && <span>{year}</span>}
              {genres.length > 0 && <span>{'\u00B7 ' + genres.join(' / ')}</span>}
              {runtime && !isSeries && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Clock size={13} aria-hidden="true" /> {runtime}
                </span>
              )}
              {isSeries && seasons.length > 0 && (
                <span>{'\u00B7 ' + seasons.length + (seasons.length === 1 ? ' Season' : ' Seasons')}</span>
              )}
            </div>

            <p className="tvx-det-synopsis">{synopsis}</p>

            {/* Primary action buttons */}
            <div className="tvx-det-row">
              <button
                ref={(el) => { refs.current['actions:0'] = el; }}
                type="button"
                className={'tvx-btn tvx-btn--primary tvx-focusable' + (zone === 'actions' && idx === 0 ? ' is-tv-focus' : '')}
                onClick={() => triggerPlay(null)}
              >
                <Play size={18} fill="currentColor" aria-hidden="true" />
                <span>{playLabel}</span>
              </button>

              <button
                ref={(el) => { refs.current['actions:1'] = el; }}
                type="button"
                className={'tvx-btn tvx-btn--ghost tvx-focusable' + (zone === 'actions' && idx === 1 ? ' is-tv-focus' : '')}
                onClick={() => onToggleWatchlist && onToggleWatchlist(item)}
              >
                {isWatchlist ? <Check size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}
                <span>{isWatchlist ? 'In My List' : 'Add to List'}</span>
              </button>

              <button
                ref={(el) => { refs.current['actions:2'] = el; }}
                type="button"
                className={'tvx-btn tvx-btn--ghost tvx-focusable' + (zone === 'actions' && idx === 2 ? ' is-tv-focus' : '')}
                onClick={onBack}
              >
                <ArrowLeft size={18} aria-hidden="true" />
                <span>Back</span>
              </button>
            </div>

            {/* Audio Editions */}
            {audioVersions.length > 1 && (
              <div className="tvx-det-row" style={{ marginTop: 8 }}>
                <span className="tvx-det-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Volume2 size={14} aria-hidden="true" /> AUDIO
                </span>
                {audioVersions.map((ver, aIdx) => (
                  <button
                    key={(ver.subjectId || aIdx) + ':' + aIdx}
                    ref={(el) => { refs.current['audio:' + aIdx] = el; }}
                    type="button"
                    className={
                      'tvx-btn tvx-btn--sm tvx-btn--chip tvx-focusable' +
                      (selectedAudioIdx === aIdx ? ' is-selected' : '') +
                      (zone === 'audio' && idx === aIdx ? ' is-tv-focus' : '')
                    }
                    onClick={() => setSelectedAudioIdx(aIdx)}
                  >
                    {ver.language || ('Edition ' + (aIdx + 1))}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Series Seasons */}
      {isSeries && seasons.length > 1 && (
        <section className="tvx-det-section">
          <h2 className="tvx-det-section-title">Seasons</h2>
          <div className="tvx-det-row">
            {seasons.map((s, sIdx) => (
              <button
                key={s.seasonNumber}
                ref={(el) => { refs.current['seasons:' + sIdx] = el; }}
                type="button"
                className={
                  'tvx-btn tvx-btn--sm tvx-btn--chip tvx-focusable' +
                  (activeSeason && activeSeason.seasonNumber === s.seasonNumber ? ' is-selected' : '') +
                  (zone === 'seasons' && idx === sIdx ? ' is-tv-focus' : '')
                }
                onClick={() => setSelectedSeasonNum(s.seasonNumber)}
              >
                {'Season ' + s.seasonNumber + ' (' + s.episodes.length + ')'}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Series Episodes */}
      {isSeries && episodes.length > 0 && (
        <section className="tvx-det-section">
          <h2 className="tvx-det-section-title">
            {'Episodes \u00B7 Season ' + (activeSeason ? activeSeason.seasonNumber : 1)}
          </h2>
          <div className="tvx-ep-grid">
            {episodes.map((ep, eIdx) => (
              <button
                key={ep.id}
                ref={(el) => { refs.current['episodes:' + eIdx] = el; }}
                type="button"
                className={'tvx-ep-card tvx-focusable' + (zone === 'episodes' && idx === eIdx ? ' is-tv-focus' : '')}
                onClick={() => triggerPlay(ep)}
              >
                <div className="tvx-ep-num">{ep.episodeNumber}</div>
                <div className="tvx-ep-meta">
                  <strong>{ep.title || ('Episode ' + ep.episodeNumber)}</strong>
                  <span>{'Season ' + (ep.seasonNumber || 1) + ' \u00B7 Play'}</span>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* More Like This */}
      {recommendations.length > 0 && (
        <section className="tvx-det-section">
          <h2 className="tvx-det-section-title">More Like This</h2>
          <div className="tvx-rail-track" style={{ paddingLeft: 4, paddingRight: 4 }}>
            {recommendations.map((rec, rIdx) => (
              <button
                key={(rec.id || '') + ':' + rIdx}
                ref={(el) => { refs.current['recs:' + rIdx] = el; }}
                type="button"
                className={'tvx-card' + (zone === 'recs' && idx === rIdx ? ' is-tv-focus' : '')}
                onClick={() => onSelectItem && onSelectItem(rec)}
              >
                <div className="tvx-card-media">
                  <Poster item={rec} src={getMediaPoster(rec)} alt={formatCleanTitle(rec.title)} ratio="2 / 3" width={342} className="tvx-card-poster" />
                </div>
                <div className="tvx-card-info">
                  <p className="tvx-card-title">{formatCleanTitle(rec.title)}</p>
                  <p className="tvx-card-meta">{getCardMetaLine(rec)}</p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
