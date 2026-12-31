import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { useBackHandler } from '../backNav';
import ShelfRow from './ShelfRow';
import Poster from './Poster';
import {
  Grid,
  List,
  Play,
  Star,
  SearchX,
  ArrowLeft,
  LayoutGrid
} from 'lucide-react';

import { getMediaPoster, formatCleanTitle } from '../utils/mediaUtils';
import { getItemRecency, isNewReleaseItem, isRecentlyAddedItem, isFutureDatedItem, isHolidayItem, pickPrimaryGenre, dedupeSectionItems, compareLanguagePriority } from '../onlineLibrary';
import '../styles/catalog.css';

const getMediaYear = (m) => {
  if (!m) return 0;
  const raw = m.metadata?.year || m.year || (m.releaseDate ? String(m.releaseDate).slice(0, 4) : 0);
  const parsed = parseInt(raw, 10);
  return !isNaN(parsed) && parsed > 1900 ? parsed : 0;
};

const SORT_OPTIONS = [
  { id: 'recent', label: 'Latest Releases' },
  { id: 'rating-desc', label: 'Highest Rated' },
  { id: 'title-asc', label: 'Title (A → Z)' },
  { id: 'title-desc', label: 'Title (Z → A)' },
  { id: 'year-desc', label: 'Year (Newest First)' },
  { id: 'year-asc', label: 'Year (Oldest First)' },
  { id: 'duration-desc', label: 'Runtime (Longest)' },
  { id: 'duration-asc', label: 'Runtime (Shortest)' }
];

const PAGE_SIZE = 36;

// Indian cinema: country India, or an Indian-language original stamp.
const INDIAN_LANGUAGES = ['Hindi', 'Tamil', 'Telugu', 'Malayalam', 'Kannada', 'Punjabi', 'Gujarati', 'Marathi', 'Bengali'];
function isIndianTitle(m) {
  if (!m) return false;
  if (String(m.countryName || '').trim() === 'India') return true;
  if (INDIAN_LANGUAGES.includes(m.originalLanguage || '')) return true;
  return (m._languages || []).some(l => INDIAN_LANGUAGES.includes(l));
}

/**
 * Catalog poster card — one line of title, one line of meta, hover lift and
 * a 3% artwork zoom. Artwork is clean: only a small rating is allowed on it.
 */
const CatalogMovieCard = React.memo(function CatalogMovieCard({ movie, rank, onOpen, onPlay, className = '' }) {
  const poster = getMediaPoster(movie);
  const title = formatCleanTitle(movie.title);
  const year = movie.metadata?.year || movie.year || '';
  const genre = (movie._genres || movie.metadata?.genres || [])[0] || '';
  const rating = movie.metadata?.rating || movie.rating;

  const meta = [year, genre].filter(Boolean).join(' · ') || 'Feature';

  return (
    <article
      className={`cat-card ${className}`}
      role="button"
      tabIndex={0}
      aria-label={title}
      onClick={() => onOpen && onOpen(movie)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (onOpen) onOpen(movie);
        }
      }}
    >
      <div className="cat-card-media">
        <Poster
          item={movie}
          src={poster}
          alt={title}
          className="cat-card-poster"
          imgClassName="cat-card-img"
          ratio="2 / 3"
        />

        <div className="cine-card-top-badges">
          {rank ? (
            <div className="cat-card-rank-badge">
              #{rank}
            </div>
          ) : <div />}
          {rating && parseFloat(rating) > 0 && (
            <div className="cat-card-badge">
              <Star size={11} fill="currentColor" />
              <span>{rating}</span>
            </div>
          )}
        </div>

        <div className="cat-card-overlay">
          <button
            className="cat-card-play"
            onClick={(e) => {
              e.stopPropagation();
              if (onPlay) onPlay(movie);
            }}
            title="Play now"
            aria-label={`Play ${title}`}
          >
            <Play size={20} fill="currentColor" />
          </button>
        </div>
      </div>

      <div className="cat-card-caption">
        <h3 className="cat-card-title" title={title}>{title}</h3>
        <p className="cat-card-meta">{meta}</p>
      </div>
    </article>
  );
});

/**
 * Detailed list row for the alternate 'list' view mode.
 */
const CatalogMovieRow = React.memo(function CatalogMovieRow({ movie, isSaved, onOpen, onPlay, onToggleWatchlist }) {
  const poster = getMediaPoster(movie);
  const title = formatCleanTitle(movie.title);
  const year = movie.metadata?.year || movie.year || '';
  const genres = movie._genres || movie.metadata?.genres || [];
  const rating = movie.metadata?.rating || movie.rating;
  const duration = movie.duration ? `${Math.floor(movie.duration / 60)} min` : '';

  return (
    <div
      className="cat-row"
      role="button"
      tabIndex={0}
      onClick={() => onOpen && onOpen(movie)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (onOpen) onOpen(movie);
        }
      }}
    >
      <Poster
        item={movie}
        src={poster}
        alt={title}
        className="cat-row-poster"
        imgClassName="cat-row-img"
        ratio="2 / 3"
      />
      <div className="cat-row-info">
        <h4 className="cat-row-title">{title}</h4>
        <div className="cat-row-chips">
          {rating && parseFloat(rating) > 0 && (
            <span className="cat-row-chip rating">
              <Star size={11} fill="currentColor" />
              <span>{rating}</span>
            </span>
          )}
          {year && <span className="cat-row-chip">{year}</span>}
          {duration && <span className="cat-row-chip">{duration}</span>}
          {genres.slice(0, 2).map((g) => (
            <span key={g} className="cat-row-chip">{g}</span>
          ))}
        </div>
      </div>
      <div className="cat-row-actions">
        <button
          className="cat-row-btn play"
          onClick={(e) => {
            e.stopPropagation();
            if (onPlay) onPlay(movie);
          }}
          title="Play now"
          aria-label={`Play ${title}`}
        >
          <Play size={15} fill="currentColor" />
          <span>Play</span>
        </button>
      </div>
    </div>
  );
});

export default function AllMoviesView({
  movies = [],
  genresList = [],
  languagesList = [],
  top10Movies = null,
  initialGenre = null,
  initialLanguage = null,
  initialSection = null,
  onPlay,
  onOpenDetails,
  watchlist = [],
  onToggleWatchlist
}) {
  const [selectedGenres, setSelectedGenres] = useState(initialGenre ? [initialGenre] : []);
  const [selectedLanguages, setSelectedLanguages] = useState(initialLanguage ? [initialLanguage] : []);
  const [selectedSection, setSelectedSection] = useState(initialSection || null);

  // Back inside ANY opened grid (a section, a genre, a language or the
  // full grid) returns to the category list. This used to register only for
  // sections, so hardware Back in a genre grid skipped straight to Home.
  const backToCatalog = useCallback(() => {
    setSelectedSection(null);
    setSelectedGenres([]);
    setSelectedLanguages([]);
    setSearchQuery('');
    setViewLayout('sections');
    window.scrollTo({ top: 0, behavior: 'auto' });
    return true;
  }, []);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('recent');
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'list'
  const [viewLayout, setViewLayout] = useState(
    initialGenre || initialLanguage || initialSection ? 'grid' : 'sections'
  );
  const isGridOpen = Boolean(selectedSection) || selectedGenres.length > 0 || selectedLanguages.length > 0 || viewLayout === 'grid';
  useBackHandler(isGridOpen, backToCatalog);

  // Progressive pagination — auto-loaded as the user scrolls (no button).
  const [displayCount, setDisplayCount] = useState(PAGE_SIZE);
  const [showSortMenu, setShowSortMenu] = useState(false);
  const loadMoreRef = useRef(null);
  const sortRef = useRef(null);
  useEffect(() => {
    if (!showSortMenu) return undefined;
    const onDoc = (e) => {
      if (sortRef.current && !sortRef.current.contains(e.target)) setShowSortMenu(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setShowSortMenu(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [showSortMenu]);

  // Strictly Top 10 blockbusters — prefer the app's watch-chart-backed
  // Top 10 so "See All" matches Home 1:1, with deduplicated rolling fallback.
  const top10List = useMemo(() => {
    if (Array.isArray(top10Movies) && top10Movies.length) {
      return dedupeSectionItems(top10Movies).slice(0, 10);
    }
    const withPoster = movies.filter(m => Boolean(m.poster || m.posterUrl || m.image || m.metadata?.poster || (m._online && (m.id || m.subjectId))) && !m.posterDead && !isFutureDatedItem(m));
    const now = Date.now();
    const RECENT_WINDOW = 30 * 86400000;
    const tsOf = (m) => {
      if (typeof m.discoveredAt === 'number' && m.discoveredAt > 0) return m.discoveredAt;
      const t = getItemRecency(m);
      return t > 0 ? t : 0;
    };
    const rank = (pool) => dedupeSectionItems(
      [...pool].sort((a, b) => {
        const rA = parseFloat(a.metadata?.rating || a.rating) || 0;
        const rB = parseFloat(b.metadata?.rating || b.rating) || 0;
        if (rB !== rA) return rB - rA;
        return tsOf(b) - tsOf(a);
      })
    ).slice(0, 10);
    const fresh = withPoster.filter(m => now - tsOf(m) <= RECENT_WINDOW && tsOf(m) > 0);
    const list = rank(fresh);
    if (list.length < 10) {
      const broad = rank(withPoster);
      return dedupeSectionItems([...list, ...broad]).slice(0, 10);
    }
    return list;
  }, [movies, top10Movies]);

  const top10IdSet = useMemo(() => new Set(top10List.map(m => m.id)), [top10List]);

  // Sync if initial props change
  useEffect(() => {
    if (initialGenre) {
      setSelectedGenres([initialGenre]);
      setSelectedSection(null);
      setViewLayout('grid');
    }
  }, [initialGenre]);

  useEffect(() => {
    if (initialLanguage) {
      setSelectedLanguages([initialLanguage]);
      setSelectedSection(null);
      setViewLayout('grid');
    }
  }, [initialLanguage]);

  useEffect(() => {
    if (initialSection) {
      setSelectedSection(initialSection);
      setSelectedGenres([]);
      setSelectedLanguages([]);
      setViewLayout('grid');
    } else {
      setSelectedSection(null);
    }
  }, [initialSection]);

  // Reset page size when filters change
  useEffect(() => {
    setDisplayCount(PAGE_SIZE);
  }, [selectedGenres, selectedLanguages, selectedSection, sortBy, searchQuery]);

  const toggleGenre = useCallback((g) => {
    setSelectedSection(null);
    setSelectedGenres(prev => {
      const next = prev.includes(g) ? prev.filter(x => x !== g) : [...prev, g];
      if (next.length > 0) setViewLayout('grid');
      return next;
    });
  }, []);

  const toggleLanguage = useCallback((l) => {
    setSelectedSection(null);
    setSelectedLanguages(prev => {
      const next = prev.includes(l) ? prev.filter(x => x !== l) : [...prev, l];
      if (next.length > 0) setViewLayout('grid');
      return next;
    });
  }, []);

  const handleSearchChange = useCallback((val) => {
    setSearchQuery(val);
    if (val.trim()) setViewLayout('grid');
  }, []);

  const resetAllFilters = useCallback(() => {
    setSearchQuery('');
    setSelectedGenres([]);
    setSelectedLanguages([]);
    setSelectedSection(null);
    setSortBy('recent');
    setViewLayout('sections');
  }, []);

  const handleOpenGenreGrid = useCallback((genreId) => {
    setSelectedSection(null);
    setSelectedGenres([genreId]);
    setViewLayout('grid');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Filter & Sort Pipeline
  // Comparable runtime in MINUTES: MovieBox carries seconds, local library
  // files carry minutes — mixing them made every MovieBox title outrank the
  // entire local library in the runtime sorts.
  const normDuration = (m) => Math.round(
    (m._online || m.source === 'MovieBox') ? ((m.duration || 0) / 60) : (m.duration || 0)
  );

  const filteredMovies = useMemo(() => {
    // If user selected top-10 section, preserve top 10 order unless search is active
    if (selectedSection === 'top-10' && !searchQuery.trim()) {
      return top10List;
    }

    const q = searchQuery.toLowerCase().trim();
    const filteredList = movies
      .filter((movie) => {
        if (selectedSection === 'new-releases') {
          if (!isNewReleaseItem(movie)) return false;
        } else if (selectedSection === 'recently-added') {
          if (!isRecentlyAddedItem(movie) || isNewReleaseItem(movie)) return false;
        } else if (selectedSection === 'holiday') {
          if (!isHolidayItem(movie)) return false;
        } else if (selectedSection === 'indian-movies') {
          if (!isIndianTitle(movie)) return false;
        } else if (selectedSection === 'top-10') {
          if (!top10IdSet.has(movie.id)) return false;
        }

        if (q) {
          const title = String(movie.title || '').toLowerCase();
          const year = String(movie.metadata?.year || movie.year || '');
          const genres = (movie._genres || []).join(' ').toLowerCase();
          if (!title.includes(q) && !genres.includes(q) && !year.includes(q)) return false;
        }

        // A genre grid is a PRIMARY-genre grid, matching the row it came
        // from. Without this, "Comedy" showed horror-comedies that the home
        // Comedy row (which assigns one primary genre) did not.
        if (selectedGenres.length > 0) {
          const primary = movie._primaryGenre || pickPrimaryGenre(movie._genres || []);
          if (!selectedGenres.includes(primary)) return false;
        }

        if (selectedLanguages.length > 0 && !selectedLanguages.some(l => (movie._allLanguages || movie._languages || []).includes(l))) {
          return false;
        }

        return true;
      })
      .sort((a, b) => {
        switch (sortBy) {
          case 'recent': {
            if (selectedLanguages.length === 1) {
              const langDiff = compareLanguagePriority(a, b, selectedLanguages[0]);
              if (langDiff !== 0) return langDiff;
            }
            // "Latest Releases" should rank by when a title actually entered
            // the catalog, not by its printed year.
            const r = getItemRecency(b) - getItemRecency(a);
            if (r !== 0) return r;
            const ay = getMediaYear(a);
            const by = getMediaYear(b);
            return by - ay;
          }
          case 'rating-desc': {
            const r = (parseFloat(b.metadata?.rating) || 0) - (parseFloat(a.metadata?.rating) || 0);
            return r !== 0 ? r : getItemRecency(b) - getItemRecency(a);
          }
          case 'title-asc':
            return a.title.localeCompare(b.title);
          case 'title-desc':
            return b.title.localeCompare(a.title);
          case 'year-desc': {
            const ay = getMediaYear(a);
            const by = getMediaYear(b);
            if (ay !== by) return by - ay;
            return getItemRecency(b) - getItemRecency(a);
          }
          case 'year-asc': {
            const ay = getMediaYear(a);
            const by = getMediaYear(b);
            if (ay !== by) return ay - by;
            return getItemRecency(a) - getItemRecency(b);
          }
          case 'duration-desc': {
            const r = normDuration(b) - normDuration(a);
            return r !== 0 ? r : getItemRecency(b) - getItemRecency(a);
          }
          case 'duration-asc': {
            const r = normDuration(a) - normDuration(b);
            return r !== 0 ? r : getItemRecency(b) - getItemRecency(a);
          }
          default:
            return 0;
        }
      });
    return dedupeSectionItems(filteredList);
  }, [movies, searchQuery, selectedGenres, selectedLanguages, selectedSection, top10List, top10IdSet, sortBy]);

  // Categorized Sections for default segmented view (Deduplicated across shelves)
  const categorizedSections = useMemo(() => {
    const list = [];
    const assignedIds = new Set();
    const currentYear = new Date().getFullYear();
    const yearOf = (m) => parseInt(m.metadata?.year || m.year) || 0;

    // 1. New Releases — premiered recently OR just arrived on the source.
    //    The strict 7-day-discovery rule hid every big title captured before
    //    the discovery stamp existed (Resident Evil 2026, Conjuring: Last
    //    Rites, Baahubali: The Epic…): new to a viewer, old to the timestamp.
    // Arrival order — "the new release should add the movie that was newly
    // added" — with the premiere date only breaking ties.
    const arrivalTs = (m) => {
      const disc = typeof m.discoveredAt === 'number' && m.discoveredAt > 0 ? m.discoveredAt : 0;
      if (disc) return disc;
      const rel = m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
      return !isNaN(rel) && rel > 0 ? rel : getItemRecency(m);
    };
    const premiereTs = (m) => {
      const rel = m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
      return !isNaN(rel) && rel > 0 ? rel : 0;
    };
    const allFresh = dedupeSectionItems(movies
      .filter(m => (m.poster || m.posterUrl) && !m.posterDead && isNewReleaseItem(m))
      .sort((a, b) => {
        // Newest cinematic releases first — release date is the clock.
        const r = premiereTs(b) - premiereTs(a);
        if (r !== 0) return r;
        return (parseFloat(b.metadata?.rating || b.rating || 0)) - (parseFloat(a.metadata?.rating || a.rating || 0));
      }));

    // 1a. Recently Added — what entered OUR app this week, arrival order.
    const allRecent = dedupeSectionItems(movies
      .filter(m => (m.poster || m.posterUrl) && !m.posterDead && isRecentlyAddedItem(m) && !isNewReleaseItem(m))
      .sort((a, b) => arrivalTs(b) - arrivalTs(a)));
    if (allRecent.length > 0) {
      list.push({
        id: 'recently-added',
        title: 'Recently Added',
        icon: '🆕',
        genreId: null,
        count: allRecent.length,
        items: allRecent.slice(0, 24)
      });
    }

    // 1b. Holiday collection — Christmas & festive titles (seasonal)
    const holidayItems = dedupeSectionItems(movies
      .filter(m => (m.poster || m.posterUrl) && !m.posterDead && isHolidayItem(m))
      .sort((a, b) => {
        const ya = getMediaYear(a), yb = getMediaYear(b);
        if (ya !== yb) return yb - ya;
        return getItemRecency(b) - getItemRecency(a);
      }));
    if (holidayItems.length > 0) {
      list.push({
        id: 'holiday',
        title: '🎅 Holiday Movies',
        icon: '🎅',
        genreId: null,
        count: holidayItems.length,
        items: holidayItems.slice(0, 24)
      });
    }

    if (allFresh.length > 0) {
      // The shelf previews the newest 24; "See all" opens the full grid via
      // the isNewReleaseItem filter. Only the previewed titles are claimed
      // exclusively — a 75-day window must not starve the genre shelves.
      const freshCandidates = allFresh.slice(0, 24);
      freshCandidates.forEach(m => assignedIds.add(m.id));
      list.push({
        id: 'new-releases',
        title: 'New Releases',
        icon: '✨',
        genreId: null,
        count: allFresh.length,
        items: freshCandidates
      });
    }

    // 1b. Indian Movies — a cross-cutting collection (no exclusive claim:
    // Indian films also belong to their genre shelves below).
    const indianItems = dedupeSectionItems(movies
      .filter(m => (m.poster || m.posterUrl) && !m.posterDead && isIndianTitle(m))
      .sort((a, b) => {
        const ya = getMediaYear(a), yb = getMediaYear(b);
        if (ya !== yb) return yb - ya;
        return getItemRecency(b) - getItemRecency(a);
      }));
    if (indianItems.length > 0) {
      list.push({
        id: 'indian-movies',
        title: '🇮🇳 Indian Movies',
        icon: '🇮🇳',
        genreId: null,
        count: indianItems.length,
        items: indianItems.slice(0, 24)
      });
    }

    // 2. Shelf per major genre rule — deduplicated!
    // Each movie belongs to its primary matching shelf so no title is repeated across multiple rows.
    for (const genre of genresList) {
      const match = movies.filter(m => {
        if (assignedIds.has(m.id)) return false;
        if (isFutureDatedItem(m)) return false;
        // New Releases must not starve the genre rows: a title can be new
        // and still belong in its category. Only the 24 previewed titles
        // are claimed exclusively above.
        // ONE home per genre row: the most defining genre wins, so a
        // horror-comedy lands in Horror and never in Comedy.
        return (m._primaryGenre || pickPrimaryGenre(m._genres || [])) === genre.id;
      });

      if (match.length >= 2) {
        const sortedMatch = dedupeSectionItems([...match].sort((a, b) => {
          const ya = getMediaYear(a), yb = getMediaYear(b);
          if (ya !== yb) return yb - ya;
          return getItemRecency(b) - getItemRecency(a);
        }));
        const rowItems = sortedMatch.slice(0, 16);
        rowItems.forEach(m => assignedIds.add(m.id));
        list.push({
          id: genre.id,
          title: `${genre.label} Movies`,
          icon: genre.icon,
          genreId: genre.id,
          count: match.length,
          items: rowItems
        });
      }
    }

    return list;
  }, [movies, genresList]);

  const visibleMovies = useMemo(
    () => filteredMovies.slice(0, displayCount),
    [filteredMovies, displayCount]
  );

  const hasMore = visibleMovies.length < filteredMovies.length;

  useEffect(() => {
    if (!hasMore) return undefined;
    const el = loadMoreRef.current;
    if (!el) return undefined;
    const io = new IntersectionObserver((entries) => {
      if (entries.some(en => en.isIntersecting)) {
        setDisplayCount(prev => (prev + PAGE_SIZE));
      }
    }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, filteredMovies, displayCount]);

  const activeGenreInfo = useMemo(() => {
    if (selectedGenres.length === 1) {
      return genresList.find(g => g.id === selectedGenres[0]) || { label: selectedGenres[0], icon: '🎬' };
    }
    return null;
  }, [selectedGenres, genresList]);

  const isShowingSections = viewLayout === 'sections' && !searchQuery.trim() && selectedGenres.length === 0 && selectedLanguages.length === 0 && !selectedSection;

  return (
    <div className="cat-catalog">
      {/* One All Movies entry — genre browsing lives in the section shelves below.
          In sections view the row also carries the page title: it used to hold
          only this button on the right, which left an empty band under the
          header and gave the tab no identity of its own. */}
      <div className='cat-all-row'>
        {isShowingSections && (
          <header className='cat-page-head'>
            <span className='cat-page-eyebrow'>Browse by category</span>
            <h1 className='cat-page-title'>Movies</h1>
          </header>
        )}
        <button
          type='button'
          className={`cat-rail-chip ${viewLayout === 'grid' && !selectedSection && selectedGenres.length === 0 && selectedLanguages.length === 0 && !searchQuery.trim() ? 'is-active' : ''}`}
          onClick={() => { setSelectedSection(null); setSelectedGenres([]); setSelectedLanguages([]); setSearchQuery(''); setViewLayout('grid'); }}
        >
          🎬 All Movies
        </button>

        {/* Sort — every grid (category, language, all) is sortable, most
            useful as Highest Rated inside a category. */}
        {!isShowingSections && (
          <div className='cat-sort-wrap' ref={sortRef}>
            <button
              type='button'
              className={`cat-rail-chip ${sortBy !== 'recent' ? 'is-active' : ''}`}
              onClick={() => setShowSortMenu(prev => !prev)}
              aria-expanded={showSortMenu}
            >
              ⇅ Sort: {SORT_OPTIONS.find(o => o.id === sortBy)?.label || 'Latest'}
            </button>
            {showSortMenu && (
              <div className='cat-menu cat-menu--end cat-sort-menu'>
                {SORT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type='button'
                    className={`cat-menu-item ${sortBy === opt.id ? 'is-selected' : ''}`}
                    onClick={() => { setSortBy(opt.id); setShowSortMenu(false); }}
                  >
                    {sortBy === opt.id ? '✓ ' : ''}{opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Active Section Banner (New Releases / Top 10) */}
      {!isShowingSections && selectedSection && (
        <div className="cat-genre-breadcrumb vf-enter">
          <button
            type="button"
            className="cat-back-btn"
            onClick={() => {
              setSelectedSection(null);
              setSelectedGenres([]);
              setSelectedLanguages([]);
              setViewLayout('sections');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            <ArrowLeft size={15} />
            <span>All Categories</span>
          </button>
          <div className="cat-genre-title-wrap">
            <h2 className="cat-genre-heading">
              {selectedSection === 'new-releases' ? '✨ New Releases' : selectedSection === 'recently-added' ? '🆕 Recently Added' : selectedSection === 'holiday' ? '🎅 Holiday Movies' : selectedSection === 'indian-movies' ? '🇮🇳 Indian Movies' : '🏆 Top 10 on MovieFlix'}
            </h2>
            <span className="cat-genre-sub">
              {filteredMovies.length} {selectedSection === 'new-releases' ? 'released in the last 30 days' : selectedSection === 'recently-added' ? 'added to MovieFlix this week' : selectedSection === 'holiday' ? 'Christmas & holiday titles' : selectedSection === 'indian-movies' ? 'titles from Indian cinema' : 'top-rated blockbusters'}
            </span>
          </div>
        </div>
      )}

      {/* Active Genre Banner when in dedicated View All mode */}
      {!isShowingSections && !selectedSection && activeGenreInfo && (
        <div className="cat-genre-breadcrumb vf-enter">
          <button
            type="button"
            className="cat-back-btn"
            onClick={() => {
              setSelectedGenres([]);
              setViewLayout('sections');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            <ArrowLeft size={15} />
            <span>All Categories</span>
          </button>
          <div className="cat-genre-title-wrap">
            <h2 className="cat-genre-heading">
              {activeGenreInfo.icon} {activeGenreInfo.label} Movies
            </h2>
            <span className="cat-genre-sub">{filteredMovies.length} titles in this genre</span>
          </div>
        </div>
      )}

      {/* Result counter when in full grid mode without single genre/section breadcrumb */}
      {!isShowingSections && !selectedSection && !activeGenreInfo && filteredMovies.length > 0 && (
        <p className="cat-results">
          <span>Showing</span>
          <strong>{visibleMovies.length}</strong>
          <span>of</span>
          <strong>{filteredMovies.length}</strong>
          <span>movies</span>
        </p>
      )}

      {/* Empty State */}
      {filteredMovies.length === 0 ? (
        <div className="cat-empty vf-enter">
          <span className="cat-empty-icon">
            <SearchX size={26} />
          </span>
          <h3 className="cat-empty-title">No movies match these filters</h3>
          <p className="cat-empty-text">
            Loosen a filter or clear them all to see the rest of the library.
          </p>
          <button className="vf-btn primary cat-empty-action" onClick={resetAllFilters}>
            Reset filters
          </button>
        </div>
      ) : isShowingSections ? (
        /* Categorized Shelves with "View All" on each section */
        <div className="cat-shelves-container vf-enter">
          {categorizedSections.map((sec) => (
            <ShelfRow
              key={sec.id}
              title={sec.title}
              icon={sec.icon}
              count={sec.count ? `${sec.count} movies` : undefined}
              onViewAll={() => {
                if (sec.genreId) {
                  setSelectedSection(null);
                  handleOpenGenreGrid(sec.genreId);
                } else if (sec.id === 'new-releases') {
                  setSelectedSection('new-releases');
                  setSelectedGenres([]);
                  setSelectedLanguages([]);
                  setViewLayout('grid');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                } else {
                  setSelectedSection(null);
                  setViewLayout('grid');
                }
              }}
            >
              {sec.items.map((movie) => (
                <CatalogMovieCard
                  key={movie.id}
                  movie={movie}
                  onOpen={onOpenDetails}
                  onPlay={onPlay}
                  className="cat-shelf-card"
                />
              ))}
            </ShelfRow>
          ))}
        </div>
      ) : viewMode === 'grid' ? (
        /* Poster Grid View */
        <div className="cat-grid vf-enter">
          {visibleMovies.map((movie, index) => (
            <CatalogMovieCard
              key={movie.id}
              movie={movie}
              rank={selectedSection === 'top-10' ? index + 1 : undefined}
              onOpen={onOpenDetails}
              onPlay={onPlay}
            />
          ))}
        </div>
      ) : (
        /* Detailed List / Table View */
        <div className="cat-list vf-enter">
          {visibleMovies.map((movie) => (
            <CatalogMovieRow
              key={movie.id}
              movie={movie}
              isSaved={watchlist.includes(movie.id)}
              onOpen={onOpenDetails}
              onPlay={onPlay}
              onToggleWatchlist={onToggleWatchlist}
            />
          ))}
        </div>
      )}

      {/* Auto-load sentinel — shimmer skeleton posters stream in with the
          next chunk (same visual language as the poster grid) */}
      {!isShowingSections && hasMore && (
        <div className="cat-tail" ref={loadMoreRef} aria-live="polite">
          <div className="vf-skeleton-grid" aria-hidden="true">
            <div className="vf-skeleton" />
            <div className="vf-skeleton" />
            <div className="vf-skeleton" />
          </div>
          <span className="vf-loader-text">Loading more movies…</span>
        </div>
      )}
    </div>
  );
}
