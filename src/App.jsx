import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { App as CapApp } from '@capacitor/app';
import { StatusBar } from '@capacitor/status-bar';
// Legacy stylesheet first: every component stylesheet (shell/catalog/details/
// home/player) and the Aurora system must be able to override it.
import './App.css';
// The player is its own bundle and loads when something is played: hls.js
// alone is ~590 KB minified, a third of what every visitor used to download
// before the first shelf could appear. An idle-time warm-up below means
// pressing Play normally does not wait for it.
const VideoPlayer = React.lazy(() => import('./VideoPlayer'));
// Offline library (download engine + Downloads screen) is its own on-demand
// bundle: nothing on boot pays for storage code, and the engine stays out of
// the player chunk. Entry point: the My List header (44px Downloads button).
const DownloadsView = React.lazy(() => import('./components/DownloadsView'));
// Watch History screen (on-demand bundle): renders the same joined entries as
// the Continue Watching rail. Entry point: the My List header History button.
const HistoryView = React.lazy(() => import('./components/HistoryView'));
import Navbar from './components/Navbar';
import BottomNav from './components/BottomNav';
import HeroBillboard from './components/HeroBillboard';
import ShelfRow from './components/ShelfRow';
import MovieCard from './components/MovieCard';
import AllMoviesView from './components/AllMoviesView';
import WebSeriesView from './components/WebSeriesView';
import SeriesDetailsView from './components/SeriesDetailsView';
import MovieDetailsView from './components/MovieDetailsView';
import SearchModal from './components/SearchModal';
import AppUpdateModal from './components/AppUpdateModal';
import CwSyncModal from './components/CwSyncModal';
import NotificationsPanel from './components/NotificationsPanel';
import VikyFlixLogo from './components/VikyFlixLogo';
import { decorateOnlineMovie, getItemRecency, isNewReleaseItem, isRecentlyAddedItem, isFutureDatedItem, isHolidayItem, cleanCatalogTitle, normalizedSectionTitle, dedupeSectionItems, mapCatalogGenres, scanPolicyKeywords, orderGenresForDisplay, pickPrimaryGenre, mergePlayableLanguages, sortLanguageItems } from './onlineLibrary';
import { reportFailure, getSupportCode } from './telemetry.js';
import {
  Film,
  Tv,
  Bookmark,
  Play,
  Crown,
  Layers,
  Languages as LangIcon,
  ArrowRight,
  Flame,
  Star,
  Check,
  X,
  Wifi,
  WifiOff,
  Clapperboard,
  MonitorSmartphone,
  Download,
  History
} from 'lucide-react';
import { API_BASE, getApiBase, IS_NATIVE_APP } from './config';
import { useTvNavigation, IS_TV } from './tv';

// TV perf (ERR-37 follow-up, owner report 2026-12-16 "very slow in the TV +
// alignment issue"): a TV chip cannot build 282 shelf cards or parse a
// 6000-title catalog smoothly. On TV each home shelf is capped at 12 cards,
// only the first 3 genre shelves render, and the catalog request is 3000
// titles. The rows also no longer reserve wrong intrinsic heights (CSS below).
const TV_SHELF_CAP = 12;
const shelfCap = (n) => (IS_TV ? Math.min(n, TV_SHELF_CAP) : n);
import { consumeBack, backDepth, onBackDepthChange } from './backNav';
import { getMediaPoster, formatCleanTitle } from './utils/mediaUtils';
import { isCompactCatalog, expandCompactCatalog } from './catalogCompact';
import { startCwSync } from './watchHistory.js';
import Poster from './components/Poster';
import TvApp from './tv/TvApp';

/**
 * Home shelf series card — the unified home rows fold a few web series into
 * the movie shelves; series open the full details page.
 */
const HomeSeriesCard = React.memo(function HomeSeriesCard({ show, onOpen, onPlayEpisode }) {
  const firstEp = show.seasons?.[0]?.episodes?.[0];
  const isOnlineSeries = show._online || show.source === 'MovieBox' || String(show.id || '').startsWith('mb_');

  const handlePlay = useCallback(() => {
    if (isOnlineSeries) onOpen(show);
    else if (firstEp) onPlayEpisode(firstEp, show);
    else onOpen(show);
  }, [isOnlineSeries, onOpen, firstEp, onPlayEpisode, show]);

  const handleOpenDetails = useCallback(() => {
    onOpen(show);
  }, [onOpen, show]);

  return (
    <MovieCard
      movie={show}
      layout="portrait"
      onPlay={handlePlay}
      onOpenDetails={handleOpenDetails}
    />
  );
});

function SectionHead({ eyebrow, title, count, action }) {
  return (
    <div className="vf-section-head">
      <span className="vf-section-eyebrow">{eyebrow}</span>
      <h2 className="vf-section-title">{title}</h2>
      {count != null && <span className="vf-section-count">{count}</span>}
      {action || null}
    </div>
  );
}

const GENRE_RULES = [
  { id: 'Action', label: 'Action', icon: '🔥', color: 'linear-gradient(135deg, #ef4444, #b91c1c)', keywords: ['action', 'superhero', 'martial', 'fight', 'war', 'mission', 'combat', 'avengers', 'strike', 'soldier', 'battle', 'army', 'gun', 'furious', 'agent', 'spy', 'assassin', 'drive', 'fast', 'hunt', 'deadpool', 'batman', 'spider', 'iron', 'thor', 'captain', 'rambo', 'terminator', 'die hard', 'matrix', 'bond', 'wick'] },
  { id: 'Sci-Fi', label: 'Sci-Fi', icon: '🚀', color: 'linear-gradient(135deg, #06b6d4, #0284c7)', keywords: ['sci-fi', 'science fiction', 'alien', 'cyber', 'space', 'future', 'robot', 'planet', 'galaxy', 'time travel', 'matrix', 'avatar', 'dystopia', 'star wars', 'interstellar', 'apocalypse', 'jurassic', 'terminator', 'dune', 'ai', 'clone', 'superhuman', 'mars'] },
  { id: 'Thriller', label: 'Thriller', icon: '😱', color: 'linear-gradient(135deg, #8b5cf6, #6d28d9)', keywords: ['thriller', 'mystery', 'suspense', 'detective', 'murder', 'investigation', 'heist', 'conspiracy', 'hostage', 'stalker', 'killer', 'secret', 'clue', 'dark', 'revenge', 'psycho', 'shutter', 'gone girl', 'zodiac', 'se7en', 'knives', 'trap'] },
  { id: 'Comedy', label: 'Comedy', icon: '😂', color: 'linear-gradient(135deg, #f59e0b, #d97706)', keywords: ['comedy', 'humorous', 'sitcom', 'spoof', 'hilarious', 'laugh', 'satirical', 'parody', 'funny', 'fun', 'party', 'ted', 'hangover', 'friends', 'joke', 'dictator', 'borat', 'deadpool', 'superbad', 'dumb', 'crazy'] },
  { id: 'Drama', label: 'Drama', icon: '🎭', color: 'linear-gradient(135deg, #ec4899, #be185d)', keywords: ['drama', 'tragedy', 'emotional', 'historical', 'biographical', 'struggle', 'family', 'courtroom', 'heartfelt', 'life', 'story', 'journey', 'biography', 'award', 'godfather', 'shawshank', 'forrest', 'schindler', 'fight club', 'oppenheimer'] },
  { id: 'Horror', label: 'Horror', icon: '👻', color: 'linear-gradient(135deg, #64748b, #334155)', keywords: ['horror', 'ghost', 'haunted', 'demon', 'zombie', 'monster', 'witch', 'possessed', 'slasher', 'vampire', 'terror', 'evil', 'conjuring', 'creepy', 'curse', 'nightmare', 'evil', 'blood', 'annabelle', 'insidious', 'nun', 'saw', 'scream', 'exorcist', 'it', 'quiet'] },
  { id: 'Romance', label: 'Romance', icon: '❤️', color: 'linear-gradient(135deg, #f43f5e, #e11d48)', keywords: ['romance', 'romantic', 'love', 'couple', 'affair', 'wedding', 'lover', 'passion', 'relationship', 'kiss', 'valentine', 'titanic', 'notebook', 'la la land', 'fault', 'me before you', 'pride', 'about time'] },
  { id: 'Crime', label: 'Crime', icon: '🕵️', color: 'linear-gradient(135deg, #475569, #1e293b)', keywords: ['crime', 'gangster', 'mafia', 'cartel', 'robbery', 'drug', 'police', 'mob', 'underworld', 'godfather', 'cop', 'prison', 'jail', 'law', 'heist', 'irishman', 'scarface', 'goodfellas', 'narcos', 'peaky', 'detective', 'fbi'] },
  { id: 'Fantasy', label: 'Fantasy', icon: '🧙', color: 'linear-gradient(135deg, #a855f7, #7e22ce)', keywords: ['fantasy', 'magic', 'wizard', 'mythical', 'dragon', 'kingdom', 'fairy', 'legend', 'potter', 'rings', 'hobbit', 'beast', 'witch', 'lord of the rings', 'game of thrones', 'narnia', 'percy', 'avatar', 'aladdin', 'wonder'] },
  // Documentary & factual is its own shelf: ~3k documentaries, sports and
  // music films previously appeared in NO genre section at all.
  { id: 'Documentary', label: 'Documentary', icon: '🎞️', color: 'linear-gradient(135deg, #0891b2, #155e75)', keywords: ['documentary', 'biography', 'history', 'sport', 'sports', 'music', 'concert', 'true story', 'true crime'] }
];

// Featured surfaces (Spotlight / Top 10 / Curated) must surface films people
// recognise. No upstream signal identifies them (ratings are inflated across
// the board, the popularity feed is junk-dominated), so these surfaces apply
// an editorial layer: within the recent window, titles from major franchises
// — or led by major stars — rank first, newest premiere first.
const FEATURED_FRANCHISE_RE = /\b(resident evil|conjuring|insidious|jurassic|predator|alien|mission:? ?impossible|superman|batman|spider[- ]?man|avengers|deadpool|wolverine|gladiator|now you see me|tron|wicked|frankenstein|dracula|mummy|avatar|dune|star wars|john wick|ballerina|fast x|fast and furious|transformers|naked gun|the meg|bad boys|karate kid|final destination|inception|tenet|oppenheimer|titanic|baahubali|kantara|kgf|pushpa|rrr|salaar|jawan|pathaan|war 2|coolie|vikram|jailer|vettaiyan|indian 2|indian 3|vidaamuyarchi|good bad ugly|thug life|raja saab|akhanda|devara|game changer|kalki|dunki|tiger 3|singham|sooryavanshi|chhaava|sikandar|rajinikanth|ajith|suriya|allu arjun|prabhas|ram charan|mahesh babu|pawan kalyan|chiranjeevi|balakrishna|mammootty|mohanlal|dulquer|fahadh|shah rukh|salman|aamir|hrithik|ranbir|ranveer|akshay)\b/i;
const NICHE_GENRE_RE = /^(documentary|music|musical|sport|sports|reality|talk[- ]?show|short|news|biography|history)$/i;

/**
 * What the screen shows between pressing Play and the player code arriving
 * (the player is an on-demand bundle; on a warm cache this is never seen).
 * A designed state, not a blank one: a short sentence on the surface the
 * video is about to paint on. Back still closes it — it is the same
 * "player open" state the back chain already knows.
 */
function PlayerBoot() {
  return (
    <div className="player-boot" role="status" aria-live="polite">
      <div className="player-boot__bar" aria-hidden="true"><span /></div>
      <p className="player-boot__text">Getting the player ready…</p>
    </div>
  );
}

// --- Catalog deduplication helpers (local + MovieBox editions) ---
function _catalogYear(item) {
  if (!item) return 0;
  const raw = item.metadata?.year || item.year || (item.releaseDate ? String(item.releaseDate).slice(0, 4) : 0);
  const p = parseInt(raw, 10);
  return !isNaN(p) && p > 1900 ? p : 0;
}

const _CANONICAL_GENRES = new Set(['Action', 'Sci-Fi', 'Thriller', 'Comedy', 'Drama', 'Horror', 'Romance', 'Crime', 'Fantasy', 'Documentary']);
function _canonGenre(g) {
  const s = String(g || '').trim();
  if (!s) return s;
  for (const c of _CANONICAL_GENRES) {
    if (c.toLowerCase() === s.toLowerCase()) return c;
  }
  return s;
}

function dedupeCatalogItems(items) {
  if (!Array.isArray(items) || items.length === 0) return items || [];
  const groups = new Map();
  let anonymousIndex = 0;
  for (const m of items) {
    const base = normalizedSectionTitle(m?.title || '');
    const year = _catalogYear(m);
    // Never group unrelated non-Latin titles that all normalized to an empty
    // ASCII key, or same-titled records whose year is unknown.
    const key = base && year
      ? `${base}|${year}`
      : `unique:${m?.id || m?.subjectId || anonymousIndex++}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  const applyGenreOrder = (item, genres) => {
    if (!item) return item;
    const ordered = orderGenresForDisplay(genres);
    if (!ordered.length) return item;
    return {
      ...item,
      _genres: ordered,
      _primaryGenre: pickPrimaryGenre(ordered),
      metadata: item.metadata ? { ...item.metadata, genres: ordered } : item.metadata
    };
  };
  const result = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      const only = group[0];
      const gs = only?._genres
        || only?.metadata?.genres
        || (typeof only?.genre === 'string' ? [only.genre] : []);
      result.push(applyGenreOrder(only, Array.isArray(gs) ? gs : []));
      continue;
    }
    const score = (m) => {
      let s = 0;
      if (!m?._online) s += 100;
      const hasPoster = Boolean(m?.poster || m?.posterUrl || m?.image || m?.metadata?.poster);
      if (hasPoster) s += 50;
      const r = parseFloat(m?.metadata?.rating || m?.rating);
      if (!isNaN(r)) s += r;
      if (Array.isArray(m?.audioVersions) && m.audioVersions.length > 1) s += 5;
      return s;
    };
    const sorted = group.slice().sort((a, b) => score(b) - score(a));
    const kept = { ...sorted[0] };
    const genreSet = new Set();
    const genreList = [];
    const addGenre = (g) => {
      const c = _canonGenre(g);
      if (!c) return;
      const lc = c.toLowerCase();
      if (genreSet.has(lc)) return;
      genreSet.add(lc);
      genreList.push(c);
    };
    for (const m of group) {
      const gs = m?._genres || m?.metadata?.genres || (typeof m?.genre === 'string' ? [m.genre] : []);
      if (Array.isArray(gs)) for (const g of gs) addGenre(g);
      if (Array.isArray(m?.metadata?.genres)) for (const g of m.metadata.genres) addGenre(g);
    }
    if (genreList.length) {
      const ordered = orderGenresForDisplay(genreList);
      kept._genres = ordered;
      kept._primaryGenre = pickPrimaryGenre(ordered);
      if (kept.metadata) kept.metadata = { ...kept.metadata, genres: ordered };
    }
    // Language = the PRIMARY card's classification only. Unioning languages
    // across the group made a Tamil-dubbed sibling edition file an English
    // film under "Tamil" (and vice versa) — dubs are audio options, not the
    // film's category.
    if (!Array.isArray(kept._languages) || kept._languages.length === 0) {
      const withLang = group.find(m => Array.isArray(m?._languages) && m._languages.length > 0);
      if (withLang) kept._languages = withLang._languages;
    }
    const avMap = new Map();
    for (const m of group) {
      if (Array.isArray(m?.audioVersions)) {
        for (const v of m.audioVersions) {
          if (v && v.language && !avMap.has(v.language)) avMap.set(v.language, v);
        }
      }
    }
    if (avMap.size) {
      const mergedAv = [...avMap.values()];
      if (!kept.audioVersions || mergedAv.length >= (kept.audioVersions?.length || 0)) {
        kept.audioVersions = mergedAv;
      }
      kept._allLanguages = mergePlayableLanguages(kept._allLanguages || kept._languages, kept.audioVersions);
    }
    result.push(kept);
  }
  return result;
}

const LANGUAGE_CARDS = [
  { name: 'Tamil', label: 'Tamil Cinema', code: 'TAM', bg: 'linear-gradient(135deg, #0c4a6e, #0284c7)', icon: '🎬' },
  { name: 'Telugu', label: 'Telugu Cinema', code: 'TEL', bg: 'linear-gradient(135deg, #831843, #db2777)', icon: '⚡' },
  { name: 'English', label: 'Hollywood English', code: 'ENG', bg: 'linear-gradient(135deg, #14532d, #16a34a)', icon: '🌐' },
  { name: 'Hindi', label: 'Bollywood Hindi', code: 'HIN', bg: 'linear-gradient(135deg, #581c87, #9333ea)', icon: '✨' },
  { name: 'Malayalam', label: 'Malayalam Cinema', code: 'MAL', bg: 'linear-gradient(135deg, #7c2d12, #ea580c)', icon: '🌴' },
  { name: 'Kannada', label: 'Kannada Cinema', code: 'KAN', bg: 'linear-gradient(135deg, #312e81, #6366f1)', icon: '🌟' },
  { name: 'Korean', label: 'K-Drama & Korean', code: 'KOR', bg: 'linear-gradient(135deg, #881337, #e11d48)', icon: '🏮' }
];

const LANGUAGE_NAMES = {
  eng: 'English', tam: 'Tamil', tel: 'Telugu', hin: 'Hindi', mal: 'Malayalam',
  kan: 'Kannada', kor: 'Korean', jpn: 'Japanese', jap: 'Japanese',
  fre: 'French', fra: 'French', ger: 'German', deu: 'German', spa: 'Spanish',
  ind: 'Indonesian', chi: 'Chinese', zho: 'Chinese', rus: 'Russian',
  ita: 'Italian', por: 'Portuguese', ara: 'Arabic', tha: 'Thai',
  vie: 'Vietnamese', mar: 'Marathi', pan: 'Punjabi',
  guj: 'Gujarati', lit: 'Lithuanian'
};

const LANGUAGE_KEYWORDS = [
  ['Tamil', 'tamil'], ['Telugu', 'telugu'], ['Hindi', 'hindi'],
  ['Malayalam', 'malayalam'], ['Kannada', 'kannada'], ['Korean', 'korean'],
  ['Japanese', 'japanese'], ['English', 'english'], ['Spanish', 'spanish'],
  ['French', 'french'], ['Chinese', 'chinese'], ['German', 'german'],
  ['Russian', 'russian']
];

// Precompiled genre keyword matchers with word boundaries. The old code
// used plain substring matching, so short keywords polluted everything:
// Horror's keyword "it" matched every title containing the letters "it",
// Comedy's "fun" matched "function" etc.
const GENRE_KEYWORD_RES = GENRE_RULES.map(g => ({
  id: g.id,
  // Keywords are plain words/phrases (a-z, 0-9, space, hyphen) so no
  // regex escaping is needed; boundaries keep 'it'/'fun'/'gun' honest.
  re: new RegExp('(^|[^a-z0-9])(' + g.keywords.join('|') + ')(?=$|[^a-z0-9])', 'i')
}));

function getMovieGenres(movie) {
  if (Array.isArray(movie.metadata?.genres) && movie.metadata.genres.length > 0) {
    return mapCatalogGenres(movie.metadata.genres);
  }
  if (typeof movie.metadata?.genre === 'string' && movie.metadata.genre.length > 0) {
    const list = movie.metadata.genre.split(',').map(s => s.trim()).filter(Boolean);
    if (list.length > 0) return mapCatalogGenres(list);
  }
  const textToScan = `${movie.title || ''} ${movie.filename || ''} ${movie.metadata?.summary || ''} ${movie.metadata?.stars || ''}`.toLowerCase();
  const matched = [];
  for (const g of GENRE_KEYWORD_RES) {
    if (g.re.test(textToScan)) {
      matched.push(g.id);
      if (matched.length >= 2) break;
    }
  }
  // No real signal = no genre. Never invent one: the old code assigned a
  // pseudo-random pair from a title hash, which put untagged titles into
  // completely wrong category shelves.
  return matched;
}

function getMovieLanguages(movie) {
  const langs = new Set();
  const tracks = movie.tracks?.audioTracks || [];
  for (const t of tracks) {
    const code = String(t.language || '').toLowerCase();
    if (!code) continue;
    langs.add(LANGUAGE_NAMES[code] || code);
  }
  // Title tags and keyword markers catch items without probed tracks
  // (online catalog rows in particular): "[Hindi]", trailing "English"…
  for (const [name, kw] of LANGUAGE_KEYWORDS) {
    const re = new RegExp('(^|[^a-z0-9])' + kw + '(?=$|[^a-z0-9])', 'i');
    if (re.test(movie.title || '')) langs.add(name);
  }
  return [...langs];
}

// Catalog persistence keys + helper. (These were referenced but no longer
// defined after a refactor — the ReferenceErrors silently froze client
// catalog syncing: stamps never advanced and boot caches never persisted.)
// Bumped to v3 with the language-category rebuild: rows cached by older
// builds carry no originalLanguage stamps, so painting from them showed the
// old (wrong) categories even after the fix shipped. The new key makes every
// client drop its stale copy exactly once and re-fetch fresh rows.
const CATALOG_CACHE_KEY = 'vikyflix_cached_catalog_v4';
const CATALOG_STAMP_KEY = 'vikyflix_cached_catalog_synced_at';
const CATALOG_DB_NAME = 'movieflix-catalog-db';
const CATALOG_DB_STORE = 'catalog';

function openCatalogDb() {
  return new Promise((resolve) => {
    try {
      const rq = indexedDB.open(CATALOG_DB_NAME, 1);
      rq.onupgradeneeded = () => {
        if (!rq.result.objectStoreNames.contains(CATALOG_DB_STORE)) {
          rq.result.createObjectStore(CATALOG_DB_STORE);
        }
      };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => resolve(null);
      rq.onblocked = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}

async function readFullCatalogCache() {
  const db = await openCatalogDb();
  if (!db) return [];
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(CATALOG_DB_STORE, 'readonly');
      const request = tx.objectStore(CATALOG_DB_STORE).get('latest');
      request.onsuccess = () => resolve(Array.isArray(request.result?.movies) ? request.result.movies : []);
      request.onerror = () => reject(request.error || new Error('Could not read catalog cache'));
    });
  } finally {
    db.close();
  }
}

// The catalog is cached as the response TEXT, not as parsed objects. IndexedDB
// clones a 70 MB string in ~0.15 s but 65,000 objects in ~0.7 s on the way in
// and again on the way out (measured with the engine's own serialiser), so
// the object cache made every launch pay more than parsing the text does —
// and with the compact encoding the text is under a third of the size.
// Older builds left their object cache under 'latest'; it is read once as a
// fallback and then replaced.
const CATALOG_TEXT_KEY = 'text';

function parseCatalogText(text) {
  try {
    const data = JSON.parse(text);
    return isCompactCatalog(data) ? expandCompactCatalog(data) : data;
  } catch (e) {
    return null;
  }
}

async function readCatalogTextCache() {
  const db = await openCatalogDb();
  if (!db) return null;
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(CATALOG_DB_STORE, 'readonly').objectStore(CATALOG_DB_STORE).get(CATALOG_TEXT_KEY);
      request.onsuccess = () => resolve(typeof request.result?.text === 'string' ? request.result : null);
      request.onerror = () => reject(request.error || new Error('Could not read catalog cache'));
    });
  } finally {
    db.close();
  }
}

async function writeCatalogTextCache(text, fetchedAt) {
  const db = await openCatalogDb();
  if (!db) return false;
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CATALOG_DB_STORE, 'readwrite');
      const store = tx.objectStore(CATALOG_DB_STORE);
      // patches = incremental deltas applied on top of this base text (see
      // appendCatalogPatch); a fresh full sync always resets the chain.
      store.put({ text, fetchedAt, patches: [], savedAt: Date.now() }, CATALOG_TEXT_KEY);
      store.delete('latest');                       // the object cache of older builds
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('Could not persist catalog cache'));
      tx.onabort = () => reject(tx.error || new Error('Catalog cache write aborted'));
    });
    return true;
  } finally {
    db.close();
  }
}

// Incremental sync (GET /api/moviebox/catalog/delta) appends its tiny compact
// response to the cached base text instead of rewriting ~46 MB. Once the
// chain gets long or heavy the DB copy is dropped, so the next launch does one
// clean full sync (which also prunes dead rows).
const CATALOG_PATCH_MAX = 24;
const CATALOG_PATCH_MAX_CHARS = 6 * 1024 * 1024;

// Returns 'ok' | 'overflow' (record dropped; next launch does a full sync) |
// 'missing' (nothing to append to).
async function appendCatalogPatch(deltaText, fetchedAt) {
  const db = await openCatalogDb();
  if (!db) return 'missing';
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(CATALOG_DB_STORE, 'readwrite');
      const store = tx.objectStore(CATALOG_DB_STORE);
      const getReq = store.get(CATALOG_TEXT_KEY);
      let outcome = 'missing';
      getReq.onerror = () => reject(getReq.error || new Error('Could not read catalog cache'));
      getReq.onsuccess = () => {
        const rec = getReq.result;
        if (!rec || typeof rec.text !== 'string') { outcome = 'missing'; return; }
        const patches = Array.isArray(rec.patches) ? rec.patches.slice() : [];
        patches.push({ text: deltaText, fetchedAt });
        const chars = patches.reduce((sum, p) => sum + ((p && p.text && p.text.length) || 0), 0);
        if (patches.length > CATALOG_PATCH_MAX || chars > CATALOG_PATCH_MAX_CHARS) {
          store.delete(CATALOG_TEXT_KEY);
          outcome = 'overflow';
          return;
        }
        // Keep the base's `fetchedAt`: the replay below advances the cursor
        // via the patches themselves, so a broken chain rewinds to the last
        // patch that actually applied instead of trusting the newest stamp.
        store.put({ ...rec, patches, savedAt: Date.now() }, CATALOG_TEXT_KEY);
        outcome = 'ok';
      };
      tx.oncomplete = () => resolve(outcome);
      tx.onerror = () => reject(tx.error || new Error('Could not persist catalog patch'));
      tx.onabort = () => reject(tx.error || new Error('Catalog patch write aborted'));
    });
  } finally {
    db.close();
  }
}

// Fold a delta into a catalog list: changed rows replace in place, removed ids
// drop out, and rows this device has never seen go to the front (the server
// returns them in its recency order).
function applyCatalogDelta(list, changedMovies, removedIds) {
  const previous = Array.isArray(list) ? list : [];
  const changed = (Array.isArray(changedMovies) ? changedMovies : []).filter(Boolean);
  const changedById = new Map(changed.map((m) => [String(m.id), m]));
  const removed = new Set((Array.isArray(removedIds) ? removedIds : []).map(String));
  // Present in `changed` wins over a stale removal tombstone.
  for (const id of changedById.keys()) removed.delete(id);
  const prevIds = new Set();
  const next = [];
  for (const m of previous) {
    const id = String(m.id);
    prevIds.add(id);
    if (removed.has(id)) continue;
    next.push(changedById.get(id) || m);
  }
  const fresh = [];
  for (const m of changed) {
    if (!prevIds.has(String(m.id))) fresh.push(m);
  }
  return {
    list: fresh.length ? [...fresh, ...next] : next,
    added: fresh.length,
    changed: changed.length
  };
}

// Instant-boot snapshot kept in localStorage; the full catalog lives in
// IndexedDB. Must stay small — localStorage has a ~5MB quota and a quota
// throw used to skip the sync-stamp write below, freezing client updates.
// Also the size of the first page a cold install paints from.
const CATALOG_BOOT_LIMIT = 3000;

function buildCatalogBootCache(list) {
  return list.slice(0, CATALOG_BOOT_LIMIT).map((m) => ({
    id: m.id,
    subjectId: m.subjectId,
    title: m.title,
    year: m.year,
    releaseDate: m.releaseDate,
    addedAt: m.addedAt,
    genres: m.genres,
    rating: m.rating,
    poster: m.poster,
    backdrop: m.backdrop,
    subjectType: m.subjectType,
    duration: m.duration,
    isSeries: m.isSeries,
    hasResource: m.hasResource,
    corner: m.corner,
    countryName: m.countryName,
    detailPath: m.detailPath,
    description: m.description,
    ...(m.audioVersions ? { audioVersions: m.audioVersions } : {})
  }));
}

function readCatalogSyncedAt() {
  try {
    const value = Number(localStorage.getItem(CATALOG_STAMP_KEY));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch (e) {
    return 0;
  }
}

export default function App() {
  useTvNavigation();
  const [movies, setMovies] = useState([]);
  const [series, setSeries] = useState([]);
  const readySignaledRef = useRef(false);
  const [loadError, setLoadError] = useState(false);
  // A tab in the URL hash (#movies, #series, #genres, #languages, #watchlist)
  // reopens that tab, so a refresh keeps your place and the links are shareable.
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const t = String(window.location.hash || '').replace('#', '');
      return ['movies', 'series', 'genres', 'languages', 'watchlist'].indexOf(t) >= 0 ? t : 'home';
    } catch (e) {
      return 'home';
    }
  }); // 'home' | 'movies' | 'series' | 'genres' | 'languages' | 'watchlist'
  
  // Navigation filters passed to the catalog views (quality dropdown removed)
  const [catalogInitialGenre, setCatalogInitialGenre] = useState(null);
  const [catalogInitialLanguage, setCatalogInitialLanguage] = useState(null);
  const [catalogInitialSection, setCatalogInitialSection] = useState(null);

  // Modals & Overlays
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  // Continue Watching cross-device sync: sheet flag + a tick that re-runs
  // the rail builder when the boot pull-merge changed the store.
  const [isCwSyncOpen, setIsCwSyncOpen] = useState(false);
  const [cwSyncTick, setCwSyncTick] = useState(0);
  // Offline Downloads screen (on-demand bundle; state/queue live in src/offline).
  const [isDownloadsOpen, setIsDownloadsOpen] = useState(false);
  // Watch History screen (on-demand bundle): same entries as Continue Watching,
  // with Resume / Remove / Clear history over the shared progress store.
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  // Title-page Download action (owner 2026-12-15): when set, the Downloads
  // view opens its confirmation sheet pre-filled with this title.
  const [downloadTarget, setDownloadTarget] = useState(null);
  const [selectedMovieForDetails, setSelectedMovieForDetails] = useState(null);
  const [selectedSeriesForDetails, setSelectedSeriesForDetails] = useState(null);
  const [activePlayingMovie, setActivePlayingMovie] = useState(null);
  // Miniplayer contract with VideoPlayer (dev-player owns the corner-window
  // UI + gestures; the shell only tracks the flag). Every close and every
  // new open below resets it, so a stale minimized state never leaks into
  // the next playback session.
  const [playerMinimized, setPlayerMinimized] = useState(false);

  // Instant scroll-to-top details navigation
  const lastFocusedBeforeDetailRef = useRef(null);
  const restoreDetailFocus = useCallback(() => {
    if (!document.documentElement.classList.contains('tv-mode')) return;
    setTimeout(() => {
      const prev = lastFocusedBeforeDetailRef.current;
      lastFocusedBeforeDetailRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus({ preventScroll: true });
        prev.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
        return;
      }
      const fallback =
        document.querySelector('.home-hero__actions .vf-btn.primary') ||
        document.querySelector('.home-shelf .cine-card, .home-shelf .top10-poster-card');
      if (fallback && typeof fallback.focus === 'function') fallback.focus({ preventScroll: true });
    }, 60);
  }, []);

  const handleOpenMovieDetails = useCallback((m) => {
    if (document.activeElement && document.activeElement !== document.body) {
      lastFocusedBeforeDetailRef.current = document.activeElement;
    }
    setSelectedSeriesForDetails(null);
    setSelectedMovieForDetails(m);
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
  }, []);

  const handleOpenSeriesDetails = useCallback((show) => {
    if (document.activeElement && document.activeElement !== document.body) {
      lastFocusedBeforeDetailRef.current = document.activeElement;
    }
    setSelectedMovieForDetails(null);
    setSelectedSeriesForDetails(show);
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
  }, []);
  // Hide Android Status Bar across the app for true full-screen cinema mode
  useEffect(() => {
    try {
      StatusBar.hide().catch(() => {});
    } catch (e) {}
  }, []);

  // Continue Watching cross-device sync (pairing code, no accounts): installs
  // the write watcher and, when a household code is set + enabled, merges the
  // shared list ONCE on boot. The tick bumps only when the merge changed the
  // store, re-running the rail builder below so pulled entries appear without
  // waiting for the next catalog pass.
  useEffect(() => {
    startCwSync().then((r) => { if (r && r.changed) setCwSyncTick(Date.now()); }).catch(() => {});
  }, []);

  // ---- Back navigation: one chain for every platform ----
  // Android hardware back, the browser Back button and Back on a TV remote
  // all unwind the same stack: player → update sheet → movie detail → series
  // detail → search → drilled-in view → tab → exit. Until now only Android
  // had this chain; in a browser, Back from a movie simply left the site.
  const runBack = useCallback(() => {
    if (activePlayingMovie) {
      if (typeof window.__vfPlayerBack === 'function' && window.__vfPlayerBack()) {
        return true;
      }
      // Back closes the player — never leave it minimized for the next one.
      setActivePlayingMovie(null);
      setPlayerMinimized(false);
      return true;
    }
    if (showUpdateModal) { setShowUpdateModal(false); return true; }
    if (isCwSyncOpen) { setIsCwSyncOpen(false); return true; }
    if (selectedMovieForDetails) { setSelectedMovieForDetails(null); restoreDetailFocus(); return true; }
    if (selectedSeriesForDetails) { setSelectedSeriesForDetails(null); restoreDetailFocus(); return true; }
    if (isSearchOpen) { setIsSearchOpen(false); return true; }
    // A sheet inside the Downloads view (picker / offline player) or the
    // History clear-confirm closes first; only a bare screen closes itself here.
    if (consumeBack()) return true;          // a drilled-in view (e.g. a See All grid)
    if (isHistoryOpen) { setIsHistoryOpen(false); return true; }
    if (isDownloadsOpen) { setIsDownloadsOpen(false); setDownloadTarget(null); return true; }
    if (activeTab !== 'home') { setActiveTab('home'); return true; }
    return false;
  }, [activePlayingMovie, showUpdateModal, isCwSyncOpen, selectedMovieForDetails, selectedSeriesForDetails, isSearchOpen, isHistoryOpen, isDownloadsOpen, activeTab, restoreDetailFocus]);

  useEffect(() => {
    // Dedicated TV shell (TvApp.jsx) owns Android TV hardware Back.
    if (IS_TV) return undefined;
    let listenerPromise = null;
    try {
      listenerPromise = CapApp.addListener('backButton', () => {
        if (!runBack()) CapApp.exitApp();
      });
    } catch (e) {}

    return () => {
      if (listenerPromise && typeof listenerPromise.then === 'function') {
        listenerPromise.then(l => l && l.remove && l.remove()).catch(() => {});
      }
    };
  }, [runBack]);

  // Warm the player bundle once the first screen is up and the main thread
  // has nothing urgent left: after the shelves have settled, then at idle.
  // Boot never pays for it, and by the time Play is pressed it is in cache.
  useEffect(() => {
    let idleId = 0;
    const warm = () => { import('./VideoPlayer').catch(() => {}); };
    const ric = typeof window !== 'undefined' && window.requestIdleCallback;
    const timer = setTimeout(() => {
      idleId = ric ? window.requestIdleCallback(warm, { timeout: 6000 }) : setTimeout(warm, 0);
    }, 4000);
    return () => {
      clearTimeout(timer);
      if (ric) window.cancelIdleCallback(idleId); else clearTimeout(idleId);
    };
  }, []);

  // ---- Browser history mirror ----
  // Every layer the user opens gets one history entry, so Back/Forward and
  // the TV remote behave like a native app instead of leaving the site.
  const [drillDepth, setDrillDepth] = useState(() => backDepth());
  useEffect(() => onBackDepthChange(setDrillDepth), []);
  const navDepth =
    (activePlayingMovie ? 1 : 0) + (showUpdateModal ? 1 : 0) +
    (isCwSyncOpen ? 1 : 0) + (isDownloadsOpen ? 1 : 0) + (isHistoryOpen ? 1 : 0) +
    (selectedMovieForDetails ? 1 : 0) + (selectedSeriesForDetails ? 1 : 0) +
    (isSearchOpen ? 1 : 0) + drillDepth + (activeTab !== 'home' ? 1 : 0);
  const navDepthRef = useRef(navDepth);
  navDepthRef.current = navDepth;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const runBackRef = useRef(runBack);
  runBackRef.current = runBack;
  const syncHistoryRef = useRef(() => {});

  useEffect(() => {
    if (typeof window === 'undefined' || !window.history || !window.history.pushState) return undefined;
    const pushedRef = { at: 0 };
    const unwinding = { on: false };
    let lastTabUrl = null;

    const depthOf = (state) => (state && typeof state.mfNav === 'number' ? state.mfNav : 0);

    // Keep the address bar honest: the current tab is reflected in the hash,
    // so a refresh (or a bookmark) lands back on the same tab.
    const syncTabUrl = () => {
      const tab = activeTabRef.current;
      if (tab === lastTabUrl) return;
      lastTabUrl = tab;
      const base = window.location.pathname + window.location.search;
      try {
        window.history.replaceState({ mfNav: pushedRef.at }, '', tab === 'home' ? base : `${base}#${tab}`);
      } catch (e) {}
    };

    // Make the number of history entries match the number of open layers.
    const sync = () => {
      if (unwinding.on) return;                         // a traversal is already in flight
      const target = navDepthRef.current;
      if (target > pushedRef.at) {
        for (let i = pushedRef.at; i < target; i++) window.history.pushState({ mfNav: i + 1 }, '');
        pushedRef.at = target;
      } else if (target < pushedRef.at) {
        // A layer was closed through the UI: drop its entry without also
        // running the back chain (the layer is already gone).
        unwinding.on = true;
        window.history.back();
        return;
      }
      syncTabUrl();
    };

    const onPop = () => {
      const at = depthOf(window.history.state);
      if (unwinding.on) {
        unwinding.on = false;
        pushedRef.at = at;
        if (pushedRef.at > navDepthRef.current) {
          unwinding.on = true;
          window.history.back();
          return;
        }
        sync();
        return;
      }
      if (at > pushedRef.at) {                          // Forward: nothing to reopen
        pushedRef.at = at;
        return;
      }
      pushedRef.at = at;
      runBackRef.current();
    };

    try {
      if (depthOf(window.history.state) !== 0) window.history.replaceState({ mfNav: 0 }, '');
    } catch (e) {}
    syncHistoryRef.current = sync;
    window.addEventListener('popstate', onPop);
    sync();
    return () => {
      syncHistoryRef.current = () => {};
      window.removeEventListener('popstate', onPop);
    };
  }, []);
  // Re-sync when the tab changes too: moving between two tabs keeps the same
  // depth, and the address bar has to follow the tab you are actually on.
  useEffect(() => { syncHistoryRef.current(); }, [navDepth, activeTab]);


  // Theme & Watchlist State
  const [theme, setTheme] = useState(() => localStorage.getItem('vickyflix_theme') || 'dark');
  const [watchlist, setWatchlist] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('vickyflix_watchlist') || '[]');
    } catch (e) {
      return [];
    }
  });

  // Continue Watching Progress
  const [continueWatchingList, setContinueWatchingList] = useState([]);

  // Connectivity state — designed offline / reconnected feedback
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const [reconnected, setReconnected] = useState(false);
  useEffect(() => {
    const goOnline = () => {
      setIsOnline(true);
      setReconnected(true);
      window.setTimeout(() => setReconnected(false), 2600);
    };
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const [isRescanning, setIsRescanning] = useState(false);

  // Sync theme
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.body.className = `theme-${theme}`;
    localStorage.setItem('vickyflix_theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => prev === 'light' ? 'dark' : 'light');
  };

  // Watchlist persistence
  const toggleWatchlist = (movie) => {
    setWatchlist((prev) => {
      const exists = prev.includes(movie.id);
      const next = exists ? prev.filter(id => id !== movie.id) : [...prev, movie.id];
      localStorage.setItem('vickyflix_watchlist', JSON.stringify(next));
      return next;
    });
  };

  // The app is cloud-first: the build PC's local library was discontinued.
  // Boot readiness signals immediately and the catalog hydrates from the
  // MovieBox sync (fetchCatalog) + the on-device IndexedDB boot cache.
  const fetchMovies = async () => {
    setMovies([]);
    setSeries([]);
    setLoadError(false);
    if (!readySignaledRef.current) {
      readySignaledRef.current = true;
      window.dispatchEvent(new Event('movieflix-ready'));
    }
  };

  // Check for in-app APK updates
  const checkAppUpdate = useCallback(async (isManual = false) => {
    try {
      // The TV APK updates from its own track — never from the mobile build.
      const platform = IS_TV ? 'tv' : 'mobile';
      const endpoints = [
        `${API_BASE}/api/app/version?t=${Date.now()}&platform=${platform}`,
        `https://vikyflix.uk/api/app/version?t=${Date.now()}&platform=${platform}`,
        `https://vikyflix-server.onrender.com/api/app/version?t=${Date.now()}&platform=${platform}`
      ];
      for (const ep of endpoints) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 6000);
          const res = await fetch(ep, { signal: ctrl.signal });
          clearTimeout(timer);
          if (res.ok) {
            const data = await res.json();
            window.__VF_APP_INFO = data;
            const serverCode = parseInt(data.versionCode, 10) || 0;
            let localCode = 0;

            if (window.AndroidStreamBridge?.getAppVersionCode) {
              try {
                localCode = window.AndroidStreamBridge.getAppVersionCode();
              } catch (e) {}
            }
            if (!localCode) {
              try {
                const info = await CapApp.getInfo();
                localCode = parseInt(info.build, 10) || 0;
              } catch (e) {}
            }

            // Fallback for native Android container
            const isNative = Boolean(
              IS_NATIVE_APP ||
              window.AndroidStreamBridge ||
              (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) ||
              /Android/i.test(navigator.userAgent)
            );
            if (!localCode && isNative) {
              // Retry once — right after an update reinstall the Capacitor
              // bridge can lag, and an unreadable version must not trigger
              // the "update available" modal on an already-newer build.
              await new Promise(r => setTimeout(r, 1500));
              if (window.AndroidStreamBridge?.getAppVersionCode) {
                try { localCode = window.AndroidStreamBridge.getAppVersionCode(); } catch (e) {}
              }
              if (!localCode) {
                try {
                  const info2 = await CapApp.getInfo();
                  localCode = parseInt(info2.build, 10) || 0;
                } catch (e) {}
              }
            }
            if (!localCode && isNative) {
              // Still unreadable: if we just installed exactly this server
              // version, we're almost certainly on it — don't nag.
              const installedCode = parseInt(localStorage.getItem('vf_installed_version_code') || '0', 10);
              if (installedCode === serverCode) return false;
              console.warn('[AppUpdate] Local version unreadable — skipping prompt this cycle');
              return false;
            }

            console.log(`[AppUpdate] Server: ${serverCode}, Local: ${localCode}, isNative: ${isNative}`);

            if (!(serverCode > localCode && isNative)) {
              // Healthy check says we're current — close any stale modal that
              // an earlier failed read left open (the update-nag loop fix).
              setAvailableUpdate(null);
              setShowUpdateModal(false);
              return false;
            }
            setAvailableUpdate(data);
            setShowUpdateModal(true);
            return true;
          }
        } catch (e) {}
      }
    } catch (e) {}
    return false;
  }, []);

  const handleRescan = async () => {
    setIsRescanning(true);
    try {
      const hasUpdate = await checkAppUpdate(true);
      await fetchCatalog(true);
      if (!hasUpdate) {
        setCatalogUpdateToast('✨ Latest catalog synced!');
        setTimeout(() => setCatalogUpdateToast(null), 5000);
      }
    } catch (err) {
      alert('Error syncing the catalog');
    } finally {
      setIsRescanning(false);
    }
  };

  useEffect(() => {
    fetchMovies();
    const t1 = setTimeout(checkAppUpdate, 1500);
    const t2 = setTimeout(checkAppUpdate, 5000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkAppUpdate();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [checkAppUpdate]);

  // Keyboard shortcut Ctrl+K for search
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setIsSearchOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Decorate movies once with genres/languages
  const decoratedMovies = useMemo(() => {
    return movies.map(m => ({
      ...m,
      _genres: getMovieGenres(m),
      _languages: getMovieLanguages(m)
    }));
  }, [movies]);

  // Decorate series once with genres/languages
  const decoratedSeries = useMemo(() => {
    return series.map(s => {
      const firstEp = s.seasons?.[0]?.episodes?.[0];
      return {
        ...s,
        _genres: mapCatalogGenres(s.metadata?.genres || (s.metadata?.genre ? s.metadata.genre.split(',').map(x=>x.trim()) : ['Drama', 'Thriller'])),
        _languages: firstEp ? getMovieLanguages(firstEp) : ['English']
      };
    });
  }, [series]);

  // Online library (MovieBox catalog) — instant boot from a compact local
  // snapshot, then a freshness-checked sync against the live server.
  const [catalogUpdateToast, setCatalogUpdateToast] = useState(null);
  // How much of the catalog is on screen, published as html[data-catalog]:
  // "empty" | "partial" (the boot snapshot or a cold start's first page — the
  // newest few thousand titles) | "full". Tests wait for "full" before
  // asserting on search or counts, and styles can flag a partial state.
  const [catalogScope, setCatalogScope] = useState(null);
  const [onlineTitles, setOnlineTitles] = useState(() => {
    try {
      localStorage.removeItem('vikyflix_cached_catalog'); // Clean legacy stale cache
      localStorage.removeItem('vikyflix_cached_catalog_v2');
      localStorage.removeItem('vikyflix_cached_catalog_v3'); // 500-item truncated snapshot // pre-language-rebuild rows
      const cached = localStorage.getItem(CATALOG_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {}
    return [];
  });
  const onlineTitlesRef = useRef(onlineTitles);
  useEffect(() => { onlineTitlesRef.current = onlineTitles; }, [onlineTitles]);
  const catalogHydratedRef = useRef(false);      // full live catalog loaded this session?
  const catalogTextCacheRef = useRef(false);     // IndexedDB base text exists (delta patches can append)
  const catalogCacheRepairRef = useRef(false);   // cached text replay broke: force a full sync now
  const catalogFetchInFlightRef = useRef(false);
  const catalogPageOnlyRef = useRef(false);      // only the cold-start first page is showing
  useEffect(() => {
    // Until a sync says otherwise, whatever titles are on screen are a partial
    // catalog (the boot snapshot).
    document.documentElement.setAttribute('data-catalog', catalogScope || (onlineTitles.length ? 'partial' : 'empty'));
  }, [catalogScope, onlineTitles.length]);

  const fetchCatalog = useCallback(async (force = false) => {
    if (catalogFetchInFlightRef.current) return false;
    catalogFetchInFlightRef.current = true;
    try {
      // Already hydrated this session? Poll the tiny metadata probe first and
      // skip the multi-megabyte download when nothing changed server-side.
      if (!force && catalogHydratedRef.current && !catalogCacheRepairRef.current) {
        try {
          const metaCtrl = new AbortController();
          const metaTimer = setTimeout(() => metaCtrl.abort(), 5000);
          let metaRes;
          try {
            metaRes = await fetch(`${API_BASE}/api/moviebox/catalog/meta`, { signal: metaCtrl.signal, cache: 'no-store' });
          } finally {
            clearTimeout(metaTimer);
          }
          if (metaRes.ok) {
            const meta = await metaRes.json();
            const serverStamp = Date.parse(meta.fetchedAt || '') || 0;
            if (!serverStamp || serverStamp === readCatalogSyncedAt()) return true;
          }
        } catch (e) {}
      }

      // The live catalog is large; a short timeout used to abort it mid-flight
      // and silently swap in a days-old mirror snapshot — which is exactly how
      // new releases "stopped syncing". Give the live server real time, and
      // use the mirrors only on a cold install where nothing exists yet.
      const hasBootCache = (() => {
        try { return (localStorage.getItem(CATALOG_CACHE_KEY) || '').length > 2; } catch (e) { return false; }
      })();
      const syncedAt = readCatalogSyncedAt();

      // TV browsers/weak devices: parse a bounded catalog (the server
      // returns the most recent N with the true total). 40 MB of JSON on a
      // TV chip froze the UI and made remote presses feel dead.
      // Single source of TV detection (tv.js): TV APK UA, TV device UAs and
      // ?tv=1 — the same flag that drives spatial navigation, so the bounded
      // catalog and the TV navigator can never disagree (ERR-36).
      const isTvDevice = IS_TV;      const catalogQs = (limit, withForce) => [
        withForce && force ? 'refresh=1' : '',
        limit ? `limit=${limit}` : (isTvDevice ? 'limit=6000' : ''),
        // The compact encoding (web/src/catalogCompact.js): the same catalog,
        // a fifth smaller and quicker to read. A server that predates it
        // ignores the parameter and answers in the full format, which is
        // read just the same.
        'compact=1',
      ].filter(Boolean).join('&');
      const candidates = [
        { base: `${API_BASE}/api/moviebox/catalog`, timeout: force ? 120000 : 90000 },
        { base: 'https://vikyflix.uk/api/moviebox/catalog', timeout: force ? 120000 : 90000 },
        // Always-on cloud fallback (Render): catalog + updates keep working
        // when the build PC is offline. Playback itself resolves on-device.
        { base: 'https://vikyflix-server.onrender.com/api/moviebox/catalog', timeout: 90000 }
      ];
      // As before, the deadline guards the connection phase; the body of a
      // multi-megabyte download is allowed to take as long as the network
      // needs. The small first page below opts into a deadline on both.
      // Returns the parsed catalog and the response text (kept for the cache).
      const loadCatalog = async (url, timeout, deadlineCoversBody = false) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeout);
        let res;
        try {
          res = await fetch(url, { signal: ctrl.signal, cache: 'no-cache' });
        } finally {
          if (!deadlineCoversBody) clearTimeout(timer);
        }
        try {
          if (!res.ok) return null;
          const text = await res.text();
          const data = parseCatalogText(text);
          return data ? { data, text } : null;
        } finally {
          if (deadlineCoversBody) clearTimeout(timer);
        }
      };

      // Incremental sync: when this device already holds the full catalog, ask
      // for only the rows that changed since its stamp instead of pulling the
      // whole ~20 MB gzipped catalog through the tunnel again. Falls through
      // to the full download below when the server has no delta history (just
      // restarted, or client older than its journal), when the route is
      // missing (older server), or when the merge cannot be applied.
      if (!force && catalogTextCacheRef.current && catalogHydratedRef.current && syncedAt > 0 && onlineTitlesRef.current.length > 0) {
        for (const { base } of candidates) {
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 30000);
            let res;
            try {
              res = await fetch(`${base}/delta?since=${encodeURIComponent(syncedAt)}&compact=1`, { signal: ctrl.signal, cache: 'no-store' });
            } finally {
              clearTimeout(timer);
            }
            if (!res.ok) continue;
            const text = await res.text();
            const data = parseCatalogText(text);
            if (!data) continue;                      // old server / SPA HTML
            if (data.full === true) break;            // clean full sync below
            if (data.delta !== 1) continue;
            const incomingAt = Date.parse(data.fetchedAt || '') || 0;
            if (!incomingAt) continue;
            if (data.unchanged === true) {
              try { localStorage.setItem(CATALOG_STAMP_KEY, String(incomingAt)); } catch (e) {}
              return true;
            }
            if (!Array.isArray(data.movies)) continue;
            const merged = applyCatalogDelta(onlineTitlesRef.current, data.movies, data.removed);
            if (!merged.list.length) break;
            onlineTitlesRef.current = merged.list;
            catalogHydratedRef.current = true;
            catalogCacheRepairRef.current = false;
            catalogPageOnlyRef.current = false;
            setOnlineTitles(merged.list);
            setCatalogScope('full');
            if (merged.added > 0) {
              setCatalogUpdateToast(`✨ ${merged.added} new title${merged.added > 1 ? 's' : ''} added!`);
              setTimeout(() => setCatalogUpdateToast(null), 6000);
            }
            // Persist as a small patch on top of the cached base text. Awaited
            // so a failed write stops the chain (the cached base + earlier
            // patches still replay to the previous version; never append a
            // later patch past a gap). If the chain is full the DB copy is
            // dropped so the next launch does one clean full sync.
            try {
              const outcome = await appendCatalogPatch(text, incomingAt);
              if (outcome !== 'ok') {
                catalogTextCacheRef.current = false;
                if (outcome === 'overflow') console.warn('[CatalogSync] Patch chain full; next launch refreshes the catalog copy.');
                else console.warn('[CatalogSync] Catalog base missing; next sync refreshes the catalog copy.');
              }
            } catch (err) {
              catalogTextCacheRef.current = false;
              console.warn('[CatalogSync] Could not persist catalog patch:', err);
            }
            try { localStorage.setItem(CATALOG_STAMP_KEY, String(incomingAt)); } catch (e) {}
            try {
              localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(buildCatalogBootCache(merged.list)));
            } catch (e) {
              console.warn('[CatalogSync] Boot cache too large; IndexedDB copy is authoritative.');
            }
            return true;
          } catch (err) {
            // Try the next tier, then the full download below.
          }
        }
      }

      // Cold install (nothing cached on this device yet): paint from the
      // newest few thousand titles as soon as the first server that answers
      // is in, then carry on for the whole catalog below. The page is neither
      // stamped nor persisted, so the full sync always follows it; if that
      // sync then fails on every tier, the `finally` below says so instead of
      // leaving a silently partial catalog.
      if (!hasBootCache && !onlineTitlesRef.current.length) {
        for (const { base } of candidates) {
          try {
            const page = (await loadCatalog(`${base}?${catalogQs(CATALOG_BOOT_LIMIT, false)}`, 20000, true))?.data;
            const list = Array.isArray(page?.movies) ? page.movies : [];
            if (!list.length) continue;
            onlineTitlesRef.current = list;
            // On TV, the boot limit (3000) IS the TV catalog limit — finish
            // right here instead of downloading the same 3000 rows twice.
            if (isTvDevice) {
              const incomingAt = Date.parse(page?.fetchedAt || '') || 0;
              catalogHydratedRef.current = true;
              catalogPageOnlyRef.current = false;
              setCatalogScope('full');
              setOnlineTitles(list);
              if (incomingAt) {
                try { localStorage.setItem(CATALOG_STAMP_KEY, String(incomingAt)); } catch (e) {}
              }
              try {
                localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(buildCatalogBootCache(list)));
              } catch (e) {}
              return true;
            }
            catalogPageOnlyRef.current = true;
            setCatalogScope('partial');
            setOnlineTitles(list);
            break;
          } catch (err) {
            // The next tier gets its chance; the full fetch decides success.
          }
        }
      }

      const tried = new Set();
      for (const { base, timeout } of candidates) {
        const url = `${base}?${catalogQs(0, true)}`;
        if (tried.has(url)) continue; // API_BASE can already be the production domain
        tried.add(url);
        try {
          const loaded = await loadCatalog(url, timeout);
          if (!loaded) continue;
          const { data, text } = loaded;
          const list = Array.isArray(data.movies) ? data.movies : (Array.isArray(data) ? data : []);
          if (!list.length) continue;

          const incomingAt = Date.parse(data.fetchedAt || '') || 0;
          if (syncedAt && incomingAt && incomingAt < syncedAt) {
            // Older than what this device already synced — never downgrade.
            continue;
          }

          const previous = onlineTitlesRef.current;
          if (previous.length && previous.length >= list.length * 0.8) {
            const prevSet = new Set(previous.map((m) => m.id));
            const newItems = list.filter((m) => !prevSet.has(m.id));
            if (newItems.length > 0) {
              setCatalogUpdateToast(`✨ ${newItems.length} new title${newItems.length > 1 ? 's' : ''} added!`);
              setTimeout(() => setCatalogUpdateToast(null), 6000);
            }
          }

          setOnlineTitles(list);
          onlineTitlesRef.current = list;
          catalogHydratedRef.current = true;
          catalogCacheRepairRef.current = false;
          catalogPageOnlyRef.current = false;
          setCatalogScope('full');
          // Keep the catalog in IndexedDB as text (not localStorage's small
          // quota) so future cold starts can meta-check and avoid
          // re-downloading it. Awaited so a failed/refused write disables
          // appending patches onto a stale base record.
          try {
            const ok = await writeCatalogTextCache(text, incomingAt);
            catalogTextCacheRef.current = !!ok;
          } catch (err) {
            catalogTextCacheRef.current = false;
            console.warn('[CatalogSync] Could not persist catalog cache:', err);
          }
          // Stamp FIRST and independently: if the boot-cache write ever hits
          // a storage quota, sync state must still advance.
          try { localStorage.setItem(CATALOG_STAMP_KEY, String(incomingAt || Date.now())); } catch (e) {}
          try {
            localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(buildCatalogBootCache(list)));
          } catch (e) {
            console.warn('[CatalogSync] Boot cache too large; IndexedDB copy is authoritative.');
          }
          return true;
        } catch (err) {
          // Try the next tier quietly.
        }
      }
      return false;
    } finally {
      if (!onlineTitlesRef.current.length) {
        // No cache and every tier failed: the designed error screen was never
        // reachable before (setLoadError was never called), and the failure
        // monitor needs the signal before a user reports it.
        setLoadError(true);
        reportFailure({ cls: 'catalog_fetch_failed', kind: 'all_tiers_failed', route: '/api/moviebox/catalog' });
      } else if (catalogPageOnlyRef.current) {
        // Only the cold-start first page arrived: the shelves show the newest
        // few thousand titles. Say so — a quietly partial catalog is how
        // "the movie count is too low" complaints start.
        reportFailure({ cls: 'catalog_fetch_failed', kind: 'first_page_only', route: '/api/moviebox/catalog' });
        setCatalogUpdateToast('Showing the newest titles for now — the full catalog did not load. Sync catalog to retry.');
        setTimeout(() => setCatalogUpdateToast(null), 10000);
      }
      catalogFetchInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const hydrateAndSync = async () => {
      try {
        // Preferred: the text cache (cheap to read, see writeCatalogTextCache).
        let cachedList = null;
        const cachedText = await readCatalogTextCache();
        if (!cancelled && cachedText) {
          const fromText = parseCatalogText(cachedText.text);
          if (Array.isArray(fromText?.movies) && fromText.movies.length) {
            let list = fromText.movies;
            let effectiveAt = Date.parse(cachedText.fetchedAt || fromText.fetchedAt || '') || 0;
            let replayOk = true;
            // Replay the incremental patches appended since the base text was
            // written. A broken/foreign patch stops the replay at the last
            // good state (never drops the base cache) and disables appending
            // so the next sync rewrites a clean base instead of stacking more
            // patches behind the unreadable one.
            for (const patch of (Array.isArray(cachedText.patches) ? cachedText.patches : [])) {
              const decoded = typeof patch?.text === 'string' ? parseCatalogText(patch.text) : null;
              if (!decoded || decoded.delta !== 1 || !Array.isArray(decoded.movies)) {
                replayOk = false;
                break;
              }
              list = applyCatalogDelta(list, decoded.movies, decoded.removed).list;
              effectiveAt = Math.max(effectiveAt, Date.parse(patch.fetchedAt || decoded.fetchedAt || '') || 0);
            }
            // (fall through to the legacy object cache below)
            cachedList = list;
            catalogTextCacheRef.current = replayOk;
            catalogCacheRepairRef.current = !replayOk;
            // The sync cursor must match the data actually loaded — a stamp
            // that ran ahead of a failed cache write (app killed, quota, patch
            // chain dropped) would ask the delta for changes this copy never
            // received. Rewinding it makes the next delta self-heal.
            if (effectiveAt && effectiveAt !== readCatalogSyncedAt()) {
              try { localStorage.setItem(CATALOG_STAMP_KEY, String(effectiveAt)); } catch (e) {}
            }
          }
        }
        if (!cancelled && !cachedList) {
          // Once, for installs whose cache was written by an older build.
          const legacy = await readFullCatalogCache();
          if (Array.isArray(legacy) && legacy.length) cachedList = legacy;
        }
        if (!cancelled && cachedList) {
          onlineTitlesRef.current = cachedList;
          catalogHydratedRef.current = true;
          setCatalogScope('full');
          setOnlineTitles(cachedList);
        }
      } catch (err) {
        console.warn('[CatalogSync] Catalog cache unavailable; fetching fresh catalog:', err);
      }
      if (!cancelled) fetchCatalog(false);
    };
    hydrateAndSync();
    // Auto-refresh catalog when app gains focus / becomes visible
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        fetchCatalog(false);
        fetchMovies();
      }
    };
    // Periodic background sync every 10 minutes while app is running
    const syncInterval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchCatalog(false);
      }
    }, 10 * 60 * 1000);

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      cancelled = true;
      clearInterval(syncInterval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [fetchCatalog]);

  
// Title-language scoring for the content we never show: Philippines/Tagalog
// and Nollywood/Igbo titles often arrive with blank country + generic
// "Drama" genre, so grammar markers are the only reliable signal.
const __TAG_STRONG = /\b(ang|ng|mga|alindog|dilag|lihim|pag-ibig|pagibig|puso|sinta|halik|tinik|baliw|tahanan|akong|ikaw|vivamax|teleserye|pinoy|kagandahan|kahindik)\b/i;
const __TAG_WEAK = /\b(si|ni|sa|kay|ko|mo|ka|rin|din|daw|ba|yung|nung|ako|siya|kami|tayo|sila|ito|iyan|iyon|doon|dito|kung|dahil|namin|amin|iyo|kanila|pala|naman|at)\b/gi;
const __NG_STRONG = /\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood|onye|odinaka|chineke|chukwu|ekene|ikenga|odogwu|olorisa|orisa|orisha|obatala|iyami|aladura|abeni|ayaba|sango|osun)\b/i;
const __NG_WEAK = /\b(emeka|ngozi|uche|ife|nwa|obi|ezinne|amaka|somto)\b/gi;
function __foreignTitle(title) {
  const t = String(title || '').toLowerCase();
  if (__TAG_STRONG.test(t) || __NG_STRONG.test(t)) return true;
  const tagWeak = new Set((t.match(__TAG_WEAK) || []).map(w => w.toLowerCase()));
  if (tagWeak.size >= 2) return true;
  const ngWeak = new Set((t.match(__NG_WEAK) || []).map(w => w.toLowerCase()));
  return ngWeak.size >= 2;
}

function _isExcludedItemImpl(t) {
    if (!t) return false;
    const title = String(t.title || '');
    const desc = String(t.metadata?.summary || t.description || '');
    const country = String(t.countryName || '');
    const langs = (t._languages || []).join(' ');
    // One keyword scan for every rule below (see scanPolicyKeywords). Rules
    // that read only the title and synopsis re-check a keyword that turned up
    // solely in the language list against those two fields, so each verdict
    // is exactly the original rule's (qa/content-filter-parity.mjs).
    const hit = scanPolicyKeywords(title, desc, langs);
    const any = (...words) => words.some(w => hit.has(w));
    const inText = (re, words) => words.some(w => hit.has(w)) && (re.test(title) || re.test(desc));
    // Bengali / Bangla
    if (any('bengali', 'bangla')) return true;
    if (/[\u0980-\u09FF]/.test(title) || /[\u0980-\u09FF]/.test(desc)) return true;
    if (/bangladesh/i.test(country)) return true;
    // Urdu / Pakistani
    if (any('urdu')) return true;
    if (/pakistan/i.test(country) && !/india/i.test(title)) return true;
    // Nigerian / Nollywood / African Web Uploads
    if (/nigeria|ghana|ivory coast|côte d'ivoire|congo|cameroon|south africa|kenya|tanzania|uganda|zambia|zimbabwe|senegal|ethiopia|mozambique|botswana|namibia|rwanda|somalia/i.test(country)) return true;
    if (inText(/\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood|african movie)\b/i, ['nollywood', 'yoruba', 'igbo', 'hausa', 'naija', 'nigerian', 'ghallywood', 'african movie'])) return true;
    // Exclude unrated 0.0 titles
    const rVal = parseFloat(t.metadata?.rating || t.rating);
    if (!isNaN(rVal) && rVal <= 0) return true;
    if (t.rating === '0.0' || t.rating === '0') return true;
    if (!country && (!t.rating || rVal <= 0)) return true;
    // Indonesian
    if (/indonesia/i.test(country) || inText(/\b(indonesia|indonesian|bahasa|sinetron)\b/i, ['indonesia', 'indonesian', 'bahasa', 'sinetron'])) return true;
    // Philippines / Filipino / Tagalog
    if (/philippines|filipino|tagalog/i.test(country) || inText(/\b(philippines|filipino|tagalog|pinoy|vivaone|vivamax|teleserye|calapan)\b/i, ['philippines', 'filipino', 'tagalog', 'pinoy', 'vivaone', 'vivamax', 'teleserye', 'calapan'])) return true;

    // Punjabi / Pollywood
    if (any('punjabi', 'pollywood')) return true;
    if (/[\u0A00-\u0A7F]/.test(title) || /[\u0A00-\u0A7F]/.test(desc)) return true;
    // Marathi
    return any('marathi');
  }

  const isExcludedItem = (t) => _isExcludedItemImpl(t) || (t && __foreignTitle(t.title));


  const onlineDecorated = useMemo(
    () => onlineTitles.map(decorateOnlineMovie).filter(t => t && !isExcludedItem(t)),
    [onlineTitles]
  );

  const getMediaYear = (m) => {
    if (!m) return 0;
    const raw = m.metadata?.year || m.year || (m.releaseDate ? String(m.releaseDate).slice(0, 4) : 0);
    const parsed = parseInt(raw, 10);
    return !isNaN(parsed) && parsed > 1900 ? parsed : 0;
  };

  // The merged catalog pools for the dedicated pages (online movies + series),
  // sorted strictly with the newest year and most recent releases first!
  // onlineDecorated is policy-filtered where it is built (see above), so only
  // the local-library items need the scan here; it used to run over every
  // online title a second time.
  const allCatalogMovies = useMemo(
    () => {
      const combined = [...decoratedMovies.filter(m => !isExcludedItem(m)), ...onlineDecorated.filter(t => t.subjectType !== 2)];
      const deduped = dedupeCatalogItems(combined);
      return deduped.sort((a, b) => {
        const ya = getMediaYear(a);
        const yb = getMediaYear(b);
        if (ya !== yb) return yb - ya;
        return getItemRecency(b) - getItemRecency(a);
      });
    },
    [decoratedMovies, onlineDecorated]
  );
  const allCatalogSeries = useMemo(
    () => {
      const combined = [...decoratedSeries.filter(s => !isExcludedItem(s)), ...onlineDecorated.filter(t => t.subjectType === 2)];
      const deduped = dedupeCatalogItems(combined);
      return deduped.sort((a, b) => {
        const ya = getMediaYear(a);
        const yb = getMediaYear(b);
        if (ya !== yb) return yb - ya;
        return getItemRecency(b) - getItemRecency(a);
      });
    },
    [decoratedSeries, onlineDecorated]
  );

  // Play a specific episode of a series. For online (MovieBox) series the
  // show's identity rides along so the player resolves the proxy stream for
  // exactly that season/episode (+ ?audio= edition switching keeps working).
  const handlePlayEpisode = useCallback((episode, show) => {
    const isOnline = Boolean(
      show?._online ||
      show?.source === 'MovieBox' ||
      String(show?.id || '').startsWith('mb_')
    );
    // New playback session: always start full-screen, never corner-windowed.
    setPlayerMinimized(false);
    setActivePlayingMovie({
      ...show,
      ...episode,
      id: show?.id || episode.id,
      subjectId: show?.subjectId || episode.subjectId,
      detailPath: show?.detailPath || episode.detailPath,
      seriesTitle: show?.title || episode.seriesTitle,
      title: episode.title && episode.title !== 'Episode' ? `${show?.title || ''} - ${episode.title}` : (show?.title || episode.title),
      seasonNumber: episode.seasonNumber || 1,
      episodeNumber: episode.episodeNumber || 1,
      isSeries: true,
      subjectType: 2,
      source: isOnline ? 'MovieBox' : (show?.source || 'Local'),
      _online: isOnline,
      poster: show?.poster || episode.localThumbUrl,
      backdrop: show?.backdrop || show?.poster
    });
  }, []);

  const handlePlayAnyMedia = useCallback((m) => {
    if (!m) return;
    if (m.subjectType === 2 || m.isSeries === true) {
      handlePlayEpisode({
        id: `${m.subjectId || m.id}-1-1`,
        seasonNumber: m.seasonNumber || 1,
        episodeNumber: m.episodeNumber || 1,
        title: 'Episode 1',
        filename: 'Episode 1'
      }, m);
    } else {
      // New playback session: always start full-screen, never corner-windowed.
      setPlayerMinimized(false);
      setActivePlayingMovie(m);
    }
  }, [handlePlayEpisode]);



  const removeContinueWatching = (movieId, e) => {
    if (e) e.stopPropagation();
    try {
      const stored = JSON.parse(localStorage.getItem('vickyflix_watch_progress') || '{}');
      delete stored[movieId];
      localStorage.setItem('vickyflix_watch_progress', JSON.stringify(stored));
      setContinueWatchingList(prev => prev.filter(m => m.id !== movieId));
    } catch (err) {}
  };

  // One resume path for the Continue Watching rail and the Watch History view:
  // series reopen at the saved season/episode with the saved position; movies
  // start full-screen (never corner-windowed).
  const handleResumeWatch = useCallback((movie) => {
    if (!movie) return;
    if (movie.isSeries || movie.subjectType === 2) {
      handlePlayEpisode({
        seasonNumber: movie.seasonNumber || 1,
        episodeNumber: movie.episodeNumber || 1,
        watchProgress: movie.watchProgress
      }, movie);
    } else {
      setPlayerMinimized(false);
      setActivePlayingMovie(movie);
    }
  }, [handlePlayEpisode]);

  // Switch to All Movies tab with specific pre-filter or section
  const navigateToAllMovies = useCallback((options = {}) => {
    setCatalogInitialGenre(options.genre || null);
    setCatalogInitialLanguage(options.language || null);
    setCatalogInitialSection(options.section || null);
    setActiveTab('movies');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Home shelves draw from the UNIFIED catalog (local + online movies and
  // series) — mirroring the merged library instead of the old local-only pool.
  const unifiedCatalog = useMemo(() => {
    const combined = [...allCatalogMovies, ...allCatalogSeries].sort((a, b) => {
      const ya = getMediaYear(a);
      const yb = getMediaYear(b);
      if (ya !== yb) return yb - ya;
      return getItemRecency(b) - getItemRecency(a);
    });
    // Collapse accidental cross-type duplicates of the same work (e.g. a show
    // uploaded once as subjectType=1 and once as subjectType=2 with identical
    // title + exact premiere date/country), while preserving distinct movies/series
    // that happen to share a common title in the same year.
    const out = [];
    const byDateKey = new Map();
    const byCountryKey = new Map();
    for (let i = 0; i < combined.length; i++) {
      const item = combined[i];
      const norm = normalizedSectionTitle(item.title);
      const year = _catalogYear(item);
      const rd = item.releaseDate ? String(item.releaseDate).slice(0, 10) : '';
      const country = String(item.countryName || '').trim().toLowerCase();
      if (norm && year) {
        const dk = rd ? `${norm}|${rd}` : '';
        const ck = country ? `${norm}|${year}|${country}` : '';
        if ((dk && byDateKey.has(dk)) || (ck && byCountryKey.has(ck))) {
          continue;
        }
        if (dk) byDateKey.set(dk, item);
        if (ck) byCountryKey.set(ck, item);
      }
      out.push(item);
    }
    return out;
  }, [allCatalogMovies, allCatalogSeries]);

  // Web Push notification click: the service worker opens /?open=<titleId>
  // (see public/sw.js + web/src/push.js). Open that title once the catalog is
  // ready, then strip the parameter so Back/refresh stay in-app. No-op for
  // every normal visit (no ?open in the URL).
  const pushOpenHandledRef = useRef(false);
  useEffect(() => {
    if (pushOpenHandledRef.current) return;
    let openId = '';
    try {
      openId = new URLSearchParams(window.location.search).get('open') || '';
    } catch (e) {
      openId = '';
    }
    if (!openId) return;
    const wantedId = openId.startsWith('mb_') ? openId : `mb_${openId}`;
    const match = unifiedCatalog.find(
      (m) => String(m.id) === openId || String(m.id) === wantedId || `mb_${m.subjectId}` === wantedId
    );
    if (!match) return;                       // catalog still loading: retry on next render
    pushOpenHandledRef.current = true;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('open');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    } catch (e) {}
    if (match.subjectType === 2 || match.isSeries === true) handleOpenSeriesDetails(match);
    else handleOpenMovieDetails(match);
  }, [unifiedCatalog, handleOpenMovieDetails, handleOpenSeriesDetails]);

  // Load Continue Watching from localStorage
  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('vickyflix_watch_progress') || '{}');
      const items = Object.values(stored)
        .map(item => {
          // Look across the unified catalog so online (MovieBox) titles resume too
          const m = unifiedCatalog.find(x => x.id === item.movieId) || decoratedMovies.find(x => x.id === item.movieId);
          if (!m) return null;
          const isItemSeries = Boolean(item.isSeries || m.isSeries || m.subjectType === 2 || m.seriesTitle);
          return {
            ...m,
            watchProgress: item.currentTime,
            watchDuration: item.duration,
            seasonNumber: isItemSeries ? (item.seasonNumber || m.seasonNumber || 1) : null,
            episodeNumber: isItemSeries ? (item.episodeNumber || m.episodeNumber || 1) : null,
            isSeries: isItemSeries,
            watchPct: item.duration > 0 ? Math.min(100, Math.round((item.currentTime / item.duration) * 100)) : 0,
            lastWatched: item.lastWatched || 0
          };
        })
        .filter(Boolean)
        .sort((a, b) => b.lastWatched - a.lastWatched);
      setContinueWatchingList(items);
    } catch (e) {}
  }, [unifiedCatalog, decoratedMovies, activePlayingMovie, cwSyncTick]);

  const isSeriesItem = useCallback((m) => (
    m._online ? String(m.subjectType) === '2' : Array.isArray(m.seasons) && m.seasons.length > 0
  ), []);

  const itemHasPoster = useCallback((m) => {
    if (!m) return false;
    // Online (MovieBox) items must actually carry artwork — the poster proxy
    // can only serve what the upstream catalog has. Without this check,
    // artless entries render as placeholder cards in every shelf.
    if (m._online) {
      return Boolean((m.poster || m.posterUrl || m.image || m.metadata?.poster) && (m.id || m.subjectId));
    }
    return Boolean(m.poster || m.posterUrl || m.image || m.metadata?.poster || m.localThumbUrl);
  }, []);

  // A themed home row: strictly sorted by year from recent to older across the unified catalog.
  // New titles are NOT hidden here. A country backfill marks every freshly
  // harvested row as "new", so the old isItemNew() gate left shelves showing
  // last year's films while this year's premieres waited a week to appear.
  const buildMixedShelf = useCallback((predicate) => {
    const filtered = unifiedCatalog
      .filter(m => predicate(m) && itemHasPoster(m) && !isExcludedItem(m) && !isFutureDatedItem(m))
      .sort((a, b) => {
        const ya = getMediaYear(a);
        const yb = getMediaYear(b);
        if (ya !== yb) return yb - ya;
        return getItemRecency(b) - getItemRecency(a);
      });
    return dedupeSectionItems(filtered).slice(0, shelfCap(18));
  }, [unifiedCatalog, itemHasPoster]);

  // The chart leads with what's actually watched on MovieFlix (server's
  // activity log, last 7 days, ranked by watch time). The source's own
  // ratings and vote counts are uniformly inflated for low-exposure titles,
  // so no rating-derived ranking is credible; real usage leads, and the
  // premiere-based list below fills in until the watch log matures.
  const [watchChart, setWatchChart] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(getApiBase() + '/api/moviebox/top-chart', { cache: 'no-store' })
        .then(r => r.json())
        .then(d => { if (alive && d && Array.isArray(d.items)) setWatchChart(d); })
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 5 * 60000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // 1. Hero Spotlight — the best of what's NEW: recent premieres and fresh
  // arrivals with a real community rating. The old pool was the whole
  // catalog, so blanket arrival stamps surfaced obscure re-added rows
  // ("The History of Concrete") over actual new releases.
  const notableRecents = useMemo(() => {
    const now = Date.now();
    const relTs = (m) => m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
    const discTs = (m) => typeof m.discoveredAt === 'number' ? m.discoveredAt : 0;
    const rating = (m) => parseFloat(m.metadata?.rating || m.rating || 0) || 0;
    // Future-dated rows (source junk "2027") never enter — they would pin
    // the spotlight's top slot forever in a newest-first sort.
    const futureCut = Date.now() + 2 * 86400000;
    return allCatalogMovies.filter(m => {
      const rel = m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
      if (rel > futureCut) return false;
      if (!itemHasPoster(m) || m.posterDead) return false;
      const genres = (m._genres || m.genres || []).map(g => String(g).toLowerCase());
      if (genres.includes('reality') || genres.includes('talk-show')) return false;
      const r = rating(m);
      if (r < 4.5 || r > 9.5) return false;          // source junk: unrated or inflated
      const inPremiere = relTs(m) > 0 && now - relTs(m) <= 30 * 86400000;
      const inArrival = discTs(m) > 0 && now - discTs(m) <= 10 * 86400000;
      return inPremiere || inArrival;
    });
  }, [allCatalogMovies, itemHasPoster]);

  const heroSpotlightMovies = useMemo(() => {
    if (watchChart && watchChart.sufficient && watchChart.items.length) {
      const byId = new Map(allCatalogMovies.map(m => [String(m.id || m.subjectId || ''), m]));
      const charted = dedupeSectionItems(
        watchChart.items
          .map(c => byId.get(String(c.mediaId || '')))
          .filter(Boolean)
      );
      if (charted.length >= 3) return charted.slice(0, 5);
    }
    // The spotlight is THE LATEST: the newest premieres of the last 3
    // months, strictly by premiere date. No franchise weighting, no rating
    // ordering — newest first, rating only breaks exact-date ties.
    const relTs = (m) => m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
    const rating = (m) => parseFloat(m.metadata?.rating || m.rating || 0) || 0;
    const isNiche = (m) => (m._genres || m.genres || []).some(g => NICHE_GENRE_RE.test(String(g)));
    const sorted = [...notableRecents]
      .filter(m => !isNiche(m) && relTs(m) > 0 && relTs(m) <= Date.now() + 2 * 86400000 && Date.now() - relTs(m) <= 90 * 86400000)
      .sort((a, b) => {
        const r = relTs(b) - relTs(a);
        if (r !== 0) return r;
        return rating(b) - rating(a);
      });
    return dedupeSectionItems(sorted).slice(0, 5);
  }, [notableRecents, watchChart, allCatalogMovies]);

  // 2. Top 10 Blockbusters (strictly 10)
  // Top 10 — ROLLING. Ranking only among recently released/added titles so
  // the shelf refreshes as new films arrive; all-time greats only fill the
  // remaining slots. (Before this, the whole catalog was ranked by all-time
  // rating, so the list could not change for months.)

  const top10Movies = useMemo(() => {
    const byId = new Map(allCatalogMovies.map(m => [String(m.id || m.subjectId || ''), m]));
    const charted = (watchChart && watchChart.sufficient && watchChart.items.length)
      ? dedupeSectionItems(
          watchChart.items
            .map(c => byId.get(String(c.mediaId || '')))
            .filter(m => m && itemHasPoster(m) && !m.posterDead)
        )
      : [];
    const leadCharted = charted.length >= 5 ? charted.slice(0, 10) : [];
    if (leadCharted.length >= 10) return leadCharted;

    // Top 10 = real watched leaders (when sufficient) backfilled to 10 slots
    // by rolling highest-rated NEW movies (premiered within 30 days or arrived
    // within 10 days), with broad high-rated catalog fallback if needed.
    const now = Date.now();
    const futureCut = now + 2 * 86400000;
    const relTs = (m) => m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
    const discTs = (m) => typeof m.discoveredAt === 'number' ? m.discoveredAt : 0;
    const rating = (m) => parseFloat(m.metadata?.rating || m.rating || 0) || 0;
    const isNiche = (m) => (m._genres || m.genres || []).some(g => NICHE_GENRE_RE.test(String(g)));
    const rankSort = (a, b) => {
      const r = rating(b) - rating(a);
      if (r !== 0) return r;
      return Math.max(discTs(b), relTs(b)) - Math.max(discTs(a), relTs(a));
    };
    const eligible = allCatalogMovies.filter(m => {
      if (!itemHasPoster(m) || m.posterDead || isNiche(m)) return false;
      const rel = relTs(m);
      if (rel > futureCut) return false;
      const r = rating(m);
      return r >= 4.5 && r <= 9.9;
    });
    const rollingSorted = eligible
      .filter(m => (relTs(m) > 0 && now - relTs(m) <= 30 * 86400000) ||
                   (discTs(m) > 0 && now - discTs(m) <= 10 * 86400000))
      .sort(rankSort);
    const combined = dedupeSectionItems([...leadCharted, ...rollingSorted]);
    if (combined.length >= 10) return combined.slice(0, 10);
    const broadSorted = [...eligible].sort(rankSort);
    return dedupeSectionItems([...combined, ...broadSorted]).slice(0, 10);
  }, [allCatalogMovies, itemHasPoster, watchChart]);

  // 3. New Releases — premiered recently OR just arrived on the source.
  // A pure 7-day-discovery window hid every big title captured before the
  // discovery stamp existed (Resident Evil 2026, Conjuring: Last Rites,
  // Baahubali: The Epic…): new to a viewer, old to the timestamp.
  const freshReleasesShelf = useMemo(() => {
    // New Releases = cinema/release date within 30 days, newest first.
    const premiereTs = (m) => {
      const rel = m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
      return !isNaN(rel) && rel > 0 ? rel : 0;
    };
    const sorted = unifiedCatalog
      .filter(m => isNewReleaseItem(m) && itemHasPoster(m) && !m.posterDead && !isExcludedItem(m))
      .sort((a, b) => {
        const r = premiereTs(b) - premiereTs(a);
        if (r !== 0) return r;
        return (parseFloat(b.metadata?.rating || b.rating || 0)) - (parseFloat(a.metadata?.rating || a.rating || 0));
      });
    return dedupeSectionItems(sorted).slice(0, shelfCap(24));
  }, [unifiedCatalog, itemHasPoster]);

  // Recently Added = what entered OUR app this week, arrival order.
  const recentlyAddedShelf = useMemo(() => {
    const sorted = unifiedCatalog
      .filter(m => isRecentlyAddedItem(m) && !isNewReleaseItem(m) && itemHasPoster(m) && !m.posterDead && !isExcludedItem(m))
      .sort((a, b) => (b.discoveredAt || 0) - (a.discoveredAt || 0));
    return dedupeSectionItems(sorted).slice(0, shelfCap(24));
  }, [unifiedCatalog, itemHasPoster]);

  // 5. Action & High-Octane — merged shelf: movies + a few series
  const actionShelf = useMemo(
    () => buildMixedShelf(m => (m._genres || []).includes('Action')),
    [buildMixedShelf]
  );

  // 6. South Cinema Showcase (Tamil / Telugu / Malayalam / Kannada) — merged
  // Origin only. A language-tagged row is an AUDIO edition, not proof of the
  // film's nationality: MovieBox ships "Chaalchitro [Tamil]" (a Bengali
  // series) and "Student of the Year 3 [Malayalam]" (a Hindi film), and the
  // old dub-evidence rule pulled both into this shelf. The original-language
  // stamp is authoritative; when it is missing, decorateOnlineMovie marks
  // mixed-dub editions as unknown and they stay out rather than guessing.
  const southCinemaShelf = useMemo(
    () => buildMixedShelf(m => {
      const originLangs = (m._languages && m._languages.length)
        ? m._languages
        : (m.originalLanguage ? [m.originalLanguage] : []);
      if (!originLangs.some(l => ['Tamil', 'Telugu', 'Malayalam', 'Kannada'].includes(l))) return false;
      return m.countryName === 'India' || (!m.countryName && !m._online) || ['Kollywood', 'Tollywood', 'Mollywood', 'Sandalwood'].includes(m._industry);
    }),
    [buildMixedShelf]
  );

  // 7. Sci-Fi & Mind-Bending — merged
  const sciFiShelf = useMemo(
    () => buildMixedShelf(m => (m._genres || []).includes('Sci-Fi')),
    [buildMixedShelf]
  );

  // 8. Dark Thrillers & Mystery — merged
  const thrillerShelf = useMemo(
    () => buildMixedShelf(m => (m._genres || []).includes('Thriller')),
    [buildMixedShelf]
  );

  // Watchlist movies
  const watchlistMovies = useMemo(() => {
    return [...allCatalogMovies, ...allCatalogSeries].filter(m => watchlist.includes(m.id));
  }, [allCatalogMovies, allCatalogSeries, watchlist]);

  // Genre counts calculation (merged catalog so the tabs show real totals)
  const genreCounts = useMemo(() => {
    const counts = {};
    for (const m of unifiedCatalog) {
      const primary = m._primaryGenre || pickPrimaryGenre(m._genres || []);
      if (primary) counts[primary] = (counts[primary] || 0) + 1;
    }
    return counts;
  }, [unifiedCatalog]);

  // Language counts calculation (merged catalog so the tabs show real totals)
  const langCounts = useMemo(() => {
    const counts = {};
    for (const m of unifiedCatalog) {
      for (const l of (m._allLanguages || m._languages || [])) {
        counts[l] = (counts[l] || 0) + 1;
      }
    }
    return counts;
  }, [unifiedCatalog]);

  // Curators' Choice Bento Block items
  const curatorBentoData = useMemo(() => {
    // Curated draws straight from the chart pool — the old secondary picks
    // came from the year-sorted catalog and surfaced obscure docs.
    const featured = top10Movies[1] || top10Movies[0] || allCatalogMovies[1] || null;
    const secondary = [top10Movies[3], top10Movies[4]].filter(Boolean);
    return { featured, secondary };
  }, [top10Movies, allCatalogMovies]);

  // Indian Movies shelf — country India or an Indian-language original.
  const indianMoviesShelf = useMemo(() => {
    const INDIAN = ['Hindi', 'Tamil', 'Telugu', 'Malayalam', 'Kannada', 'Punjabi', 'Gujarati', 'Marathi', 'Bengali'];
    const isIndian = (m) => {
      if (String(m.countryName || '').trim() === 'India') return true;
      if (INDIAN.includes(m.originalLanguage || '')) return true;
      return (m._languages || []).some(l => INDIAN.includes(l));
    };
    const filtered = unifiedCatalog
      .filter(m => isIndian(m) && itemHasPoster(m) && !isExcludedItem(m))
      .sort((a, b) => {
        const ya = getMediaYear(a);
        const yb = getMediaYear(b);
        if (ya !== yb) return yb - ya;
        return getItemRecency(b) - getItemRecency(a);
      });
    return dedupeSectionItems(filtered).slice(0, shelfCap(18));
  }, [unifiedCatalog, itemHasPoster]);

  // Holiday collection — Christmas & festive, seasonal shelf.
  const holidayShelf = useMemo(() => {
    const filtered = unifiedCatalog
      .filter(m => isHolidayItem(m) && itemHasPoster(m) && !isExcludedItem(m))
      .sort((a, b) => {
        const ya = getMediaYear(a);
        const yb = getMediaYear(b);
        if (ya !== yb) return yb - ya;
        return getItemRecency(b) - getItemRecency(a);
      });
    return dedupeSectionItems(filtered).slice(0, shelfCap(18));
  }, [unifiedCatalog, itemHasPoster]);


  // Home mirrors the Movies page: one shelf per genre, same order.
  const homeGenreShelves = useMemo(() => {
    const shelves = [];
    for (const g of GENRE_RULES) {
      const filtered = unifiedCatalog
        .filter(m => (m._primaryGenre || pickPrimaryGenre(m._genres || [])) === g.id && itemHasPoster(m) && !isExcludedItem(m) && !isFutureDatedItem(m))
        .sort((a, b) => {
          const ya = getMediaYear(a);
          const yb = getMediaYear(b);
          if (ya !== yb) return yb - ya;
          return getItemRecency(b) - getItemRecency(a);
        });
      const items = dedupeSectionItems(filtered).slice(0, shelfCap(18));
      if (items.length >= 2) shelves.push({ id: g.id, title: g.label + ' Movies', icon: g.icon, items });
    }
    return shelves;
  }, [unifiedCatalog, itemHasPoster]);

  if (IS_TV) {
    return (
      <TvApp
        VideoPlayer={VideoPlayer}
        PlayerBoot={PlayerBoot}
        allCatalogMovies={allCatalogMovies}
        allCatalogSeries={allCatalogSeries}
        unifiedCatalog={unifiedCatalog}
        heroSpotlightMovies={heroSpotlightMovies}
        continueWatchingList={continueWatchingList}
        freshReleasesShelf={freshReleasesShelf}
        top10Movies={top10Movies}
        recentlyAddedShelf={recentlyAddedShelf}
        indianMoviesShelf={indianMoviesShelf}
        holidayShelf={holidayShelf}
        homeGenreShelves={homeGenreShelves}
        watchlist={watchlist}
        watchlistMovies={watchlistMovies}
        genresList={GENRE_RULES}
        languagesList={LANGUAGE_CARDS}
        onToggleWatchlist={toggleWatchlist}
        onPlayAnyMedia={handlePlayAnyMedia}
        onPlayEpisode={handlePlayEpisode}
        onResumeWatch={handleResumeWatch}
        activePlayingMovie={activePlayingMovie}
        onClosePlayer={() => {
          setPlayerMinimized(false);
          setActivePlayingMovie(null);
        }}
        onRescan={handleRescan}
        isRescanning={isRescanning}
        isOnline={isOnline}
        loadError={loadError}
        onRetryConnection={() => { setLoadError(false); fetchMovies(); fetchCatalog(true); }}
        supportCode={getSupportCode()}
        availableUpdate={availableUpdate}
        showUpdateModal={showUpdateModal}
        onOpenUpdate={() => setShowUpdateModal(true)}
        onCloseUpdate={() => setShowUpdateModal(false)}
        onHistoryChanged={() => setCwSyncTick(Date.now())}
        catalogReady={Boolean(movies.length || onlineTitles.length)}
      />
    );
  }

  return (
    <div className="cine-platform-root">
      {catalogUpdateToast && (
        <div className="catalog-update-toast">
          <span>{catalogUpdateToast}</span>
        </div>
      )}

      {/* Launch animation: single ignition intro lives in index.html (app only). */}

      {/* Universal Top Glass Navbar */}
      {!selectedSeriesForDetails && !selectedMovieForDetails && !activePlayingMovie && !isDownloadsOpen && !isHistoryOpen && (
        <Navbar
          activeTab={selectedSeriesForDetails ? 'series' : activeTab}
          onTabChange={(tab) => {
            setSelectedSeriesForDetails(null);
            setIsDownloadsOpen(false);
            setIsHistoryOpen(false);
            setCatalogInitialGenre(null);
            setCatalogInitialLanguage(null);
            setCatalogInitialSection(null);
            setActiveTab(tab);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          onOpenSearch={() => setIsSearchOpen(true)}
          theme={theme}
          onToggleTheme={toggleTheme}
          onRescan={handleRescan}
          isRescanning={isRescanning}
          watchlistCount={watchlist.length}
          onReplayIntro={() => window.location.reload()}
          updateAvailable={Boolean(availableUpdate)}
          onOpenUpdate={() => setShowUpdateModal(true)}
        />
      )}

      {/* Connectivity feedback */}
      {!isOnline && (
        <div className="vf-net-banner is-offline" role="status">
          <WifiOff size={15} />
          <span>You’re offline — showing what’s already loaded</span>
        </div>
      )}
      {isOnline && reconnected && (
        <div className="vf-net-banner is-online" role="status">
          <Wifi size={15} />
          <span>Back online</span>
        </div>
      )}

      {/* Main Experience Viewport */}
      <main className={`cine-main-viewport ${activeTab === 'home' || selectedSeriesForDetails || selectedMovieForDetails || isDownloadsOpen || isHistoryOpen ? 'is-bleed' : ''}`}>
        {/* Branded first-load state. Shown until the first titles exist: it
            used to depend on `loading`, which is cleared at boot, so a cold
            start showed an empty viewport until the catalog page arrived. */}
        {!movies.length && !onlineTitles.length && !loadError && !selectedSeriesForDetails && !selectedMovieForDetails && (
          <div className="vf-splash" role="status" aria-live="polite">
            <div className="vf-splash-mark" style={{ background: 'transparent', boxShadow: 'none' }}>
              <VikyFlixLogo size={38} variant="mark" animated glow />
            </div>
            <span className="vf-splash-word">MOVIE<span>FLIX</span></span>
            <div className="vf-splash-bar" />
            <span className="vf-splash-note">Preparing your cinema</span>
          </div>
        )}
        {loadError && !movies.length && !onlineTitles.length && (
          <div className="all-movies-empty" style={{ marginTop: '6rem' }}>
            <Film size={50} />
            <h3>Can't reach MovieFlix servers</h3>
            <p>The connection failed after several attempts. Check your internet and try again.</p>
            <p style={{ opacity: 0.65, fontSize: '0.75rem', marginTop: '0.25rem' }}>
              Support code: {getSupportCode()}
            </p>
            {/* Retry must actually re-request the catalog; fetchMovies alone
                only clears flags (the button did nothing visible). */}
            <button className="hero-btn-primary" onClick={() => { setLoadError(false); fetchMovies(); fetchCatalog(true); }}>
              Retry Connection
            </button>
          </div>
        )}
        {isHistoryOpen ? (
          /* ========================================================
              WATCH HISTORY (on-demand bundle)
             ======================================================== */
          <React.Suspense fallback={(
            <div className="all-movies-empty" role="status">
              <History size={50} />
              <h3>Opening watch history</h3>
              <p>Gathering the titles you have started...</p>
            </div>
          )}>
            <HistoryView
              items={continueWatchingList}
              onPlay={handleResumeWatch}
              onBack={() => {
                setIsHistoryOpen(false);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onBrowse={() => {
                setIsHistoryOpen(false);
                setActiveTab('home');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onRemove={(id) => {
                // HistoryView already removed the entry from the progress store;
                // refresh the shared list and re-run the Continue Watching builder.
                setContinueWatchingList(prev => prev.filter(m => String(m.id) !== String(id)));
                setCwSyncTick(Date.now());
              }}
              onClear={() => {
                setContinueWatchingList([]);
                setCwSyncTick(Date.now());
              }}
            />
          </React.Suspense>
        ) : isDownloadsOpen ? (
          /* ========================================================
              OFFLINE DOWNLOADS LIBRARY (on-demand bundle)
             ======================================================== */
          <React.Suspense fallback={(
            <div className="all-movies-empty" role="status">
              <Download size={50} />
              <h3>Opening downloads</h3>
              <p>Getting your offline library ready…</p>
            </div>
          )}>
            <DownloadsView
              items={watchlistMovies}
              catalogItems={allCatalogMovies}
              initialItem={downloadTarget}
              onInitialSeeded={() => setDownloadTarget(null)}
              onBack={() => {
                setIsDownloadsOpen(false);
                setDownloadTarget(null);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onBrowse={() => {
                setIsDownloadsOpen(false);
                setDownloadTarget(null);
                setActiveTab('home');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            />
          </React.Suspense>
        ) : selectedSeriesForDetails ? (
          /* ========================================================
              FULL-PAGE IMMERSIVE SERIES DETAILS VIEW
             ======================================================== */
          <SeriesDetailsView
            key={selectedSeriesForDetails.id}
            series={selectedSeriesForDetails}
            onBack={() => {
              setSelectedSeriesForDetails(null);
              restoreDetailFocus();
              window.scrollTo({ top: 0, behavior: IS_TV ? 'auto' : 'smooth' });
            }}
            onPlayEpisode={handlePlayEpisode}
            isWatchlist={watchlist.includes(selectedSeriesForDetails.id)}
            onToggleWatchlist={toggleWatchlist}
            allSeries={allCatalogSeries}
            onSelectSeries={(show) => {
              setSelectedSeriesForDetails(show);
              window.scrollTo({ top: 0, behavior: IS_TV ? 'auto' : 'smooth' });
            }}
          />
        ) : selectedMovieForDetails ? (
          /* ========================================================
              FULL-PAGE IMMERSIVE FILM DETAILS VIEW
             ======================================================== */
          <MovieDetailsView
            key={selectedMovieForDetails.id}
            movie={selectedMovieForDetails}
            onClose={() => {
              setSelectedMovieForDetails(null);
              restoreDetailFocus();
              window.scrollTo({ top: 0, behavior: IS_TV ? 'auto' : 'smooth' });
            }}
            onPlay={handlePlayAnyMedia}
            isWatchlist={watchlist.includes(selectedMovieForDetails.id)}
            onToggleWatchlist={toggleWatchlist}
            onDownload={(item) => {
              setDownloadTarget(item || selectedMovieForDetails);
              setIsDownloadsOpen(true);
              window.scrollTo({ top: 0, behavior: 'instant' });
            }}
            allMovies={allCatalogMovies}
            onSelectMovie={(m) => {
              setSelectedMovieForDetails(m);
              window.scrollTo({ top: 0, behavior: IS_TV ? 'auto' : 'smooth' });
            }}
            resumePercent={
              continueWatchingList.find((x) => x.id === selectedMovieForDetails.id)?.watchPct ?? null
            }
          />
        ) : (
          <>
            {/* ========================================================
                TAB 1: HOME (Curated, Clean, Limited Showcase)
               ======================================================== */}
            {activeTab === 'home' && (
          <div className="cine-tab-home">
            {/* Cinematic Hero Spotlight Carousel */}
            {heroSpotlightMovies.length > 0 && (
              <HeroBillboard
                movies={heroSpotlightMovies}
                onPlay={handlePlayAnyMedia}
                onOpenDetails={handleOpenMovieDetails}
                watchlist={watchlist}
                onToggleWatchlist={toggleWatchlist}
              />
            )}



            {/* Content Rails Container */}
            <div className="cine-shelves-container">
              {/* 1. Continue Watching Rail (Only if user has active history) */}
              {continueWatchingList.length > 0 && (
                <ShelfRow 
                  title="Continue Watching" 
                  icon="⏱️" 
                >
                  {continueWatchingList.map((movie) => {
                    return (
                      <div 
                        key={movie.id} 
                        className="continue-card"
                        tabIndex={0}
                        role="button"
                        aria-label={`Resume ${formatCleanTitle(movie.title)}`}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleResumeWatch(movie);
                          }
                        }}
                        onClick={() => handleResumeWatch(movie)}
                      >
                        <div className="continue-card-media">
                          <Poster
                            item={movie}
                            alt={movie.title}
                            className="continue-card-poster"
                            imgClassName="continue-card-img"
                            ratio="16 / 9"
                          />
                          <div className="continue-card-overlay">
                            <button className="continue-play-circle" aria-label="Resume playback">
                              <Play size={22} fill="#ffffff" />
                            </button>
                            <button 
                              className="continue-remove-btn" 
                              onClick={(e) => removeContinueWatching(movie.id, e)}
                              title="Remove from history"
                            >
                              <X size={14} />
                            </button>
                          </div>
                          <span className="continue-badge">RESUME</span>
                          <div className="continue-progress-track">
                            <div className="continue-progress-fill" style={{ width: `${movie.watchPct}%` }} />
                          </div>
                        </div>

                        <div className="continue-card-meta">
                          <h4 className="continue-title">{formatCleanTitle(movie.title)}</h4>
                          <span className="continue-subtitle">{movie.watchPct}% completed</span>
                        </div>
                      </div>
                    );
                  })}
                </ShelfRow>
              )}

              {/* 2. New Releases — premiered recently or just arrived on the source */}
              {freshReleasesShelf.length > 0 && (
                <ShelfRow
                  title="New Releases"
                  icon="✨"
                  count={`${freshReleasesShelf.length} titles`}
                  onViewAll={() => navigateToAllMovies({ section: 'new-releases' })}
                >
                  {freshReleasesShelf.map((item) => isSeriesItem(item) ? (
                    <HomeSeriesCard
                      key={item.id}
                      show={item}
                      onOpen={handleOpenSeriesDetails}
                      onPlayEpisode={handlePlayEpisode}
                    />
                  ) : (
                    <MovieCard
                      key={item.id}
                      movie={item}
                      onPlay={handlePlayAnyMedia}
                      onOpenDetails={handleOpenMovieDetails}
                    />
                  ))}
                </ShelfRow>
              )}

              {/* 3. Top 10 Blockbusters on MovieFlix (Strictly Top 10) */}
              {top10Movies.length > 0 && (
                <ShelfRow 
                  title="Top 10 on MovieFlix" 
                  icon="🏆" 
                  onViewAll={() => navigateToAllMovies({ section: 'top-10' })}
                >
                  {top10Movies.map((movie, rankIdx) => {
                    return (
                      <div 
                        key={movie.id} 
                        className="top10-poster-card"
                        tabIndex={0}
                        role="button"
                        aria-label={`Top ${rankIdx + 1}: ${formatCleanTitle(movie.title)}`}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleOpenMovieDetails(movie);
                          }
                        }}
                        onClick={() => handleOpenMovieDetails(movie)}
                      >
                        <div className="top10-num-badge">{rankIdx + 1}</div>
                        <div className="top10-poster-wrap">
                          <Poster
                            item={movie}
                            alt={movie.title}
                            className="top10-poster"
                            imgClassName="top10-poster-img"
                            ratio="2 / 3"
                          />
                          <div className="top10-hover-overlay">
                            <button 
                              className="top10-quick-play"
                              onClick={(e) => {
                                e.stopPropagation();
                                handlePlayAnyMedia(movie);
                              }}
                              aria-label="Play movie"
                            >
                              <Play size={20} fill="#ffffff" />
                            </button>
                          </div>
                          <span className="top10-pill-rank">TOP #{rankIdx + 1}</span>
                          <div className="top10-info-caption">
                            <h4>{formatCleanTitle(movie.title)}</h4>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </ShelfRow>
              )}



              {/* 1b. Recently Added — titles that just entered our catalog */}
              {recentlyAddedShelf.length > 0 && (
                <ShelfRow
                  title="Recently Added"
                  icon="🆕"
                  onViewAll={() => navigateToAllMovies({ section: 'recently-added' })}
                >
                  {recentlyAddedShelf.map((item) => isSeriesItem(item) ? (
                    <HomeSeriesCard
                      key={item.id}
                      show={item}
                      onOpen={handleOpenSeriesDetails}
                      onPlayEpisode={handlePlayEpisode}
                    />
                  ) : (
                    <MovieCard
                      key={item.id}
                      movie={item}
                      onPlay={handlePlayAnyMedia}
                      onOpenDetails={handleOpenMovieDetails}
                    />
                  ))}
                </ShelfRow>
              )}

              {/* Holiday collection — Christmas & festive titles */}
              {holidayShelf.length > 0 && (
                <ShelfRow
                  title="🎅 Holiday Movies"
                  icon="🎅"
                  onViewAll={() => navigateToAllMovies({ section: 'holiday' })}
                >
                  {holidayShelf.map((item) => isSeriesItem(item) ? (
                    <HomeSeriesCard
                      key={item.id}
                      show={item}
                      onOpen={handleOpenSeriesDetails}
                      onPlayEpisode={handlePlayEpisode}
                    />
                  ) : (
                    <MovieCard
                      key={item.id}
                      movie={item}
                      onPlay={handlePlayAnyMedia}
                      onOpenDetails={handleOpenMovieDetails}
                    />
                  ))}
                </ShelfRow>
              )}

              {/* South Cinema Gems — kept ahead of the genre rows */}
              {southCinemaShelf.length > 0 && (
                <ShelfRow
                  title="South Cinema Gems"
                  icon="⭐"
                  onViewAll={() => navigateToAllMovies({ language: 'Tamil' })}
                >
                  {southCinemaShelf.map((item) => isSeriesItem(item) ? (
                    <HomeSeriesCard
                      key={item.id}
                      show={item}
                      onOpen={handleOpenSeriesDetails}
                      onPlayEpisode={handlePlayEpisode}
                    />
                  ) : (
                    <MovieCard
                      key={item.id}
                      movie={item}
                      onPlay={handlePlayAnyMedia}
                      onOpenDetails={handleOpenMovieDetails}
                    />
                  ))}
                </ShelfRow>
              )}

              {/* Indian Movies — all Indian-language cinema */}
              {indianMoviesShelf.length > 0 && (
                <ShelfRow
                  title="Indian Movies"
                  icon="🇮🇳"
                  onViewAll={() => navigateToAllMovies({ section: 'indian-movies' })}
                >
                  {indianMoviesShelf.map((item) => isSeriesItem(item) ? (
                    <HomeSeriesCard
                      key={item.id}
                      show={item}
                      onOpen={handleOpenSeriesDetails}
                      onPlayEpisode={handlePlayEpisode}
                    />
                  ) : (
                    <MovieCard
                      key={item.id}
                      movie={item}
                      onPlay={handlePlayAnyMedia}
                      onOpenDetails={handleOpenMovieDetails}
                    />
                  ))}
                </ShelfRow>
              )}

              {/* Genre shelves — one row per genre, mirroring the Movies page */}
              {homeGenreShelves.map((shelf) => (
                <ShelfRow
                  key={shelf.id}
                  title={shelf.title}
                  icon={shelf.icon}
                  onViewAll={() => navigateToAllMovies({ genre: shelf.id })}
                >
                  {shelf.items.map((item) => isSeriesItem(item) ? (
                    <HomeSeriesCard
                      key={item.id}
                      show={item}
                      onOpen={handleOpenSeriesDetails}
                      onPlayEpisode={handlePlayEpisode}
                    />
                  ) : (
                    <MovieCard
                      key={item.id}
                      movie={item}
                      onPlay={handlePlayAnyMedia}
                      onOpenDetails={handleOpenMovieDetails}
                    />
                  ))}
                </ShelfRow>
              ))}
            </div>
          </div>
        )}

        {/* ========================================================
            TAB 2: DEDICATED ALL MOVIES CATALOG VIEW
           ======================================================== */}
        {activeTab === 'movies' && (
          <AllMoviesView
            movies={allCatalogMovies}
            genresList={GENRE_RULES}
            languagesList={LANGUAGE_CARDS}
            top10Movies={top10Movies}
            initialGenre={catalogInitialGenre}
            initialLanguage={catalogInitialLanguage}
            initialSection={catalogInitialSection}
            onPlay={handlePlayAnyMedia}
            onOpenDetails={handleOpenMovieDetails}
            watchlist={watchlist}
            onToggleWatchlist={toggleWatchlist}
          />
        )}

        {/* ========================================================
            TAB 2.5: DEDICATED WEB SERIES VIEW
           ======================================================== */}
        {activeTab === 'series' && (
          <WebSeriesView
            seriesList={allCatalogSeries}
            genresList={GENRE_RULES}
            languagesList={LANGUAGE_CARDS}
            onOpenSeriesDetails={handleOpenSeriesDetails}
            onPlay={handlePlayAnyMedia}
            onPlayEpisode={handlePlayEpisode}
          />
        )}

        {/* ========================================================
            TAB 3: GENRES DIRECTORY
           ======================================================== */}
        {activeTab === 'genres' && (
          <div className="all-movies-view">
            <SectionHead
              eyebrow="Genre Universe"
              title="Browse by Genre"
              count={`${GENRE_RULES.length} collections`}
            />

            {/* Genre Tiles Grid */}
            <div className="cine-genre-grid">
              {GENRE_RULES.map((genre) => (
                <div
                  key={genre.id}
                  className="universe-tile-card"
                  data-genre={genre.id}
                  style={{ background: genre.color }}
                  tabIndex={0}
                  role="button"
                  aria-label={`${genre.label} movies`}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigateToAllMovies({ genre: genre.id });
                    }
                  }}
                  onClick={() => navigateToAllMovies({ genre: genre.id })}
                >
                  <div className="universe-tile-top">
                    <span className="universe-tile-icon">{genre.icon}</span>
                  </div>
                  <div className="universe-tile-bottom">
                    <span className="universe-tile-name">{genre.label}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Preview shelves per genre — drawn from the merged catalog */}
            <div className="cine-shelves-container">
              {GENRE_RULES.map((genre) => {
                const genreMovies = dedupeSectionItems(allCatalogMovies.filter(m => (m._genres || []).includes(genre.id))).slice(0, 8);
                if (genreMovies.length === 0) return null;
                return (
                  <ShelfRow
                    key={genre.id}
                    title={`${genre.icon} ${genre.label} Movies`}
                    onViewAll={() => navigateToAllMovies({ genre: genre.id })}
                  >
                    {genreMovies.map((movie) => (
                      <MovieCard
                        key={movie.id}
                        movie={movie}
                        onPlay={handlePlayAnyMedia}
                        onOpenDetails={handleOpenMovieDetails}
                        isWatchlist={watchlist.includes(movie.id)}
                        onToggleWatchlist={toggleWatchlist}
                      />
                    ))}
                  </ShelfRow>
                );
              })}
            </div>
          </div>
        )}

        {/* ========================================================
            TAB 4: LANGUAGES DIRECTORY
           ======================================================== */}
        {activeTab === 'languages' && (
          <div className="all-movies-view">
            <SectionHead
              eyebrow="Regional Collections"
              title="Browse by Language"
              count={`${LANGUAGE_CARDS.length} languages`}
            />

            {/* Language Hub Cards Grid */}
            <div className="cine-lang-grid">
              {LANGUAGE_CARDS.map((lang) => (
                <div
                  key={lang.name}
                  className="lang-hub-card"
                  data-lang={lang.name}
                  data-code={lang.code}
                  style={{ background: lang.bg }}
                  tabIndex={0}
                  role="button"
                  aria-label={`${lang.name} collection`}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigateToAllMovies({ language: lang.name });
                    }
                  }}
                  onClick={() => navigateToAllMovies({ language: lang.name })}
                >
                  <div className="lang-hub-top">
                    <span className="lang-hub-flag">{lang.icon}</span>
                    <span className="lang-hub-code">{lang.code}</span>
                  </div>
                  <div className="lang-hub-bottom">
                    <span className="lang-hub-name">{lang.name}</span>
                    <span className="lang-hub-sub">{lang.label}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Preview shelves per language — drawn from the merged catalog */}
            <div className="cine-shelves-container">
              {LANGUAGE_CARDS.map((lang) => {
                const langMovies = sortLanguageItems(dedupeSectionItems(allCatalogMovies.filter(m => (m._allLanguages || m._languages || []).includes(lang.name))), lang.name).slice(0, 8);
                if (langMovies.length === 0) return null;
                return (
                  <ShelfRow
                    key={lang.name}
                    title={`${lang.icon} ${lang.label}`}
                    onViewAll={() => navigateToAllMovies({ language: lang.name })}
                  >
                    {langMovies.map((movie) => (
                      <MovieCard
                        key={movie.id}
                        movie={movie}
                        onPlay={handlePlayAnyMedia}
                        onOpenDetails={handleOpenMovieDetails}
                        isWatchlist={watchlist.includes(movie.id)}
                        onToggleWatchlist={toggleWatchlist}
                      />
                    ))}
                  </ShelfRow>
                );
              })}
            </div>
          </div>
        )}

        {/* ========================================================
            TAB 5: MY LIST (Personal Watchlist)
           ======================================================== */}
        {activeTab === 'watchlist' && (
          <div className="all-movies-view">
            <SectionHead
              eyebrow="Personal Watchlist"
              title="My List"
              count={`${watchlistMovies.length} saved`}
              action={(
                <>
                  <button
                    type="button"
                    className="vf-btn ghost"
                    onClick={() => setIsCwSyncOpen(true)}
                    aria-label="Sync Continue Watching across devices"
                    title="Sync Continue Watching across devices"
                    style={{ marginLeft: 'auto', width: '44px', padding: 0, flexShrink: 0 }}
                  >
                    <MonitorSmartphone size={17} />
                  </button>
                  <button
                    type="button"
                    className="vf-btn ghost"
                    onClick={() => { setIsHistoryOpen(true); window.scrollTo({ top: 0, behavior: 'instant' }); }}
                    aria-label="Watch history"
                    title="Watch history"
                    style={{ marginLeft: '8px', width: '44px', padding: 0, flexShrink: 0 }}
                  >
                    <History size={17} />
                  </button>
                  <button
                    type="button"
                    className="vf-btn ghost"
                    onClick={() => { setDownloadTarget(null); setIsDownloadsOpen(true); }}
                    aria-label="Open downloads"
                    title="Downloads"
                    style={{ marginLeft: '8px', width: '44px', padding: 0, flexShrink: 0 }}
                  >
                    <Download size={17} />
                  </button>
                </>
              )}
            />

            {watchlistMovies.length === 0 ? (
              <div className="all-movies-empty">
                <Bookmark size={50} />
                <h3>Your List is Empty</h3>
                <p>Tap “My List” on any movie, series or detail page to save it here.</p>
                <button className="hero-btn-primary" onClick={() => setActiveTab('home')}>
                  Explore the catalog
                </button>
              </div>
            ) : (
              <div className="cine-catalog-grid">
                {watchlistMovies.map((movie) => (
                  <MovieCard
                    key={movie.id}
                    movie={movie}
                    onPlay={handlePlayAnyMedia}
                    onOpenDetails={(m) => {
                      // Series in the list open the full series page, not the movie sheet
                      if (m.subjectType === 2 || m.isSeries === true || (Array.isArray(m.seasons) && m.seasons.length > 0)) {
                        setSelectedSeriesForDetails(m);
                      } else {
                        setSelectedMovieForDetails(m);
                      }
                    }}
                    isWatchlist={true}
                    onToggleWatchlist={toggleWatchlist}
                  />
                ))}
              </div>
            )}

            {/* New release alerts (Web Push). The panel renders NOTHING where
                push cannot work (TV browsers, the Capacitor APK/TV shell,
                insecure origins), so those surfaces are unchanged. */}
            <NotificationsPanel />
          </div>
        )}

          </>
        )}
      </main>

      {/* Floating Mobile Bottom Navigation Dock */}
      <BottomNav
        activeTab={selectedSeriesForDetails ? 'series' : activeTab}
        onTabChange={(tab) => {
          setSelectedSeriesForDetails(null);
          setIsDownloadsOpen(false);
          setIsHistoryOpen(false);
          setActiveTab(tab);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onOpenSearch={() => setIsSearchOpen(true)}
        watchlistCount={watchlist.length}
      />

      {/* Command Palette Live Search Modal */}
      <SearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        movies={allCatalogMovies}
        series={allCatalogSeries}
        onPlay={handlePlayAnyMedia}
        onOpenDetails={handleOpenMovieDetails}
        onOpenSeriesDetails={handleOpenSeriesDetails}
      />

      {/* Continue Watching cross-device sync (pairing code, no accounts) */}
      <CwSyncModal
        isOpen={isCwSyncOpen}
        onClose={() => setIsCwSyncOpen(false)}
      />

      {/* Pro Video Player (on-demand bundle — see the lazy import at the top) */}
      {activePlayingMovie && (
        <React.Suspense fallback={<PlayerBoot />}>
          <VideoPlayer
            movie={activePlayingMovie}
            isMinimized={playerMinimized}
            onMinimizeRequest={(v) => setPlayerMinimized(Boolean(v))}
            onClose={() => {
              setPlayerMinimized(false);
              setActivePlayingMovie(null);
            }}
          />
        </React.Suspense>
      )}

      {/* User-confirmed APK download handoff */}
      {availableUpdate && showUpdateModal && (
        <AppUpdateModal
          updateInfo={availableUpdate}
          onClose={() => setShowUpdateModal(false)}
        />
      )}
    </div>
  );
}
