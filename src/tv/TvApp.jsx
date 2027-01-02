import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import {
  Search,
  Home,
  Film,
  Tv,
  Globe,
  Bookmark,
  History,
  RefreshCw,
  Download,
  WifiOff
} from 'lucide-react';
import TvLogo from './TvLogo';
import TvWelcomeIntro from './TvWelcomeIntro';
import AppUpdateModal from '../components/AppUpdateModal';
import TvHome from './TvHome';
import TvGridView from './TvGridView';
import TvLanguagesView from './TvLanguagesView';
import TvDetailsView from './TvDetailsView';
import TvSearchView from './TvSearchView';
import TvHistoryView from './TvHistoryView';
import { getTvAction, getItemGenres, getItemLanguages, focusEl } from './tvKeys';
import { dedupeSectionItems, sortLanguageItems } from '../onlineLibrary';
import './tv.css';

const TOP_TABS = ['search', 'home', 'movies', 'series', 'languages', 'watchlist', 'history'];

/**
 * TvApp — Dedicated 10-foot Android TV application shell.
 * Mounted ONLY when IS_TV is true (MovieFlixTV APK, Android TV UAs, or ?tv=1).
 * Mobile (uk.vikyflix.app) and desktop website keep their existing UI untouched.
 */
export default function TvApp({
  VideoPlayer,
  PlayerBoot,
  allCatalogMovies = [],
  allCatalogSeries = [],
  unifiedCatalog = [],
  heroSpotlightMovies = [],
  continueWatchingList = [],
  freshReleasesShelf = [],
  top10Movies = [],
  recentlyAddedShelf = [],
  indianMoviesShelf = [],
  holidayShelf = [],
  homeGenreShelves = [],
  watchlist = [],
  watchlistMovies = [],
  genresList = [],
  languagesList = [],
  onToggleWatchlist,
  onPlayAnyMedia,
  onPlayEpisode,
  onResumeWatch,
  activePlayingMovie,
  onClosePlayer,
  onRescan,
  isRescanning = false,
  isOnline = true,
  loadError = false,
  onRetryConnection,
  supportCode = '',
  availableUpdate = null,
  showUpdateModal = false,
  onOpenUpdate,
  onCloseUpdate,
  onHistoryChanged,
  catalogReady = false
}) {
  // Activate dedicated TV shell + keep tv-mode so VideoPlayer and zero-glass
  // rules stay active.
  useEffect(() => {
    const html = document.documentElement;
    html.classList.add('tv-app-shell');
    html.classList.add('tv-mode');
    return () => {
      html.classList.remove('tv-app-shell');
    };
  }, []);

  const [tab, setTab] = useState('home');
  const [showIntro, setShowIntro] = useState(true);
  const handleIntroDone = useCallback(() => setShowIntro(false), []);
  // Stack of pushed sub-views: { type: 'grid', title, subtitle, items, showFilters }
  // or { type: 'details', item }. Each entry stores callerFocus for exact Back restore.
  const [stack, setStack] = useState([]);
  const [railOpen, setRailOpen] = useState(false);
  const [railIdx, setRailIdx] = useState(1); // 1 = 'home'
  const [tabFocusMap, setTabFocusMap] = useState({});
  const railRefs = useRef([]);
  const viewKeyHandlerRef = useRef(null);

  const registerKeyHandler = useCallback((fn) => {
    viewKeyHandlerRef.current = fn;
    return () => {
      if (viewKeyHandlerRef.current === fn) viewKeyHandlerRef.current = null;
    };
  }, []);

  const appVersionLabel = useMemo(() => {
    try {
      const b = window.AndroidStreamBridge;
      if (b && typeof b.getAppVersionName === 'function') {
        const v = b.getAppVersionName();
        if (v) return 'v' + v;
      }
    } catch (e) {}
    return 'MovieFlix TV';
  }, []);

  const railItems = useMemo(() => {
    const list = [
      { id: 'search', label: 'Search', icon: Search },
      { id: 'home', label: 'Home', icon: Home },
      { id: 'movies', label: 'Movies', icon: Film },
      { id: 'series', label: 'Series', icon: Tv },
      { id: 'languages', label: 'Languages', icon: Globe },
      { id: 'watchlist', label: 'My List', icon: Bookmark, badge: watchlist.length || 0 },
      { id: 'history', label: 'History', icon: History }
    ];
    if (availableUpdate) {
      list.push({ id: '__update', label: 'Update', icon: Download, badge: 'NEW' });
    }
    list.push({ id: '__refresh', label: isRescanning ? 'Syncing…' : 'Sync', icon: RefreshCw });
    return list;
  }, [watchlist.length, availableUpdate, isRescanning]);

  useEffect(() => {
    if (!railOpen || activePlayingMovie || showUpdateModal) return;
    focusEl(railRefs.current[railIdx], { block: 'nearest', inline: 'nearest' });
  }, [railOpen, railIdx, activePlayingMovie, showUpdateModal]);

  const homeShelves = useMemo(() => {
    const out = [];
    const indianRe = /hindi|tamil|telugu|malayalam|kannada|punjabi|gujarati|marathi|bengali/i;
    // Owner-mandated TV Home order: Top 10 1st -> New Releases 2nd ->
    // Movies in Tamil 3rd -> remaining categories (Continue Watching,
    // Indian Cinema, Genre rows, Recently Added, Holiday Picks).
    if (top10Movies.length) {
      out.push({
        id: 'top10',
        title: 'Top 10 on MovieFlix',
        items: dedupeSectionItems(top10Movies),
        fullItems: dedupeSectionItems(top10Movies.concat(allCatalogMovies)).slice(0, 120),
        isTop10: true,
        onSeeAll: true
      });
    }
    if (freshReleasesShelf.length) {
      out.push({
        id: 'new',
        title: 'New Releases',
        items: dedupeSectionItems(freshReleasesShelf),
        fullItems: dedupeSectionItems(freshReleasesShelf.concat(unifiedCatalog)).slice(0, 180),
        onSeeAll: true
      });
    }
    const tamilMoviesAll = sortLanguageItems(dedupeSectionItems(allCatalogMovies.filter((m) =>
      getItemLanguages(m).some((x) => x.toLowerCase() === 'tamil') ||
      String(m.originalLanguage || '').toLowerCase() === 'tamil'
    )), 'Tamil');
    if (tamilMoviesAll.length) {
      out.push({
        id: 'tamil',
        title: 'Movies in Tamil',
        items: tamilMoviesAll.slice(0, 12),
        fullItems: tamilMoviesAll.slice(0, 240),
        onSeeAll: true
      });
    }
    if (continueWatchingList.length) {
      out.push({
        id: 'continue',
        title: 'Continue Watching',
        items: dedupeSectionItems(continueWatchingList).slice(0, 14),
        isContinue: true
      });
    }
    if (indianMoviesShelf.length) {
      const fullIndian = dedupeSectionItems(unifiedCatalog.filter((m) =>
        String(m.countryName || '').trim() === 'India' ||
        indianRe.test(String(m.originalLanguage || '')) ||
        getItemLanguages(m).some((l) => indianRe.test(l))
      ));
      out.push({
        id: 'indian',
        title: 'Indian Cinema',
        items: dedupeSectionItems(indianMoviesShelf),
        fullItems: fullIndian.slice(0, 240),
        onSeeAll: true
      });
    }
    for (let i = 0; i < homeGenreShelves.length; i++) {
      const g = homeGenreShelves[i];
      const fullGenre = dedupeSectionItems(unifiedCatalog.filter((m) =>
        getItemGenres(m).some((x) => x.toLowerCase() === String(g.id || '').toLowerCase())
      ));
      out.push({
        id: 'genre-' + g.id,
        title: g.title,
        items: dedupeSectionItems(g.items),
        fullItems: fullGenre.slice(0, 240),
        onSeeAll: true
      });
    }
    if (recentlyAddedShelf.length) {
      out.push({
        id: 'recent',
        title: 'Recently Added',
        items: dedupeSectionItems(recentlyAddedShelf),
        fullItems: dedupeSectionItems(unifiedCatalog).slice(0, 180),
        onSeeAll: true
      });
    }
    if (holidayShelf.length) {
      out.push({
        id: 'holiday',
        title: 'Holiday Picks',
        items: dedupeSectionItems(holidayShelf),
        fullItems: dedupeSectionItems(holidayShelf),
        onSeeAll: true
      });
    }
    return out;
  }, [continueWatchingList, freshReleasesShelf, top10Movies, recentlyAddedShelf, indianMoviesShelf, holidayShelf, homeGenreShelves, unifiedCatalog, allCatalogMovies]);

  // Build real horizontal poster shelves per language (replaces flat tiles).
  // Matches the owner's preference: browse actual movies & series directly
  // under Tamil, Telugu, English, Hindi, Malayalam, Kannada, and Korean.
  const languageShelves = useMemo(() => languagesList.map((l) => {
    const target = String(l.name || '').toLowerCase();
    const allItems = sortLanguageItems(dedupeSectionItems(unifiedCatalog.filter((m) =>
      getItemLanguages(m).some((x) => x.toLowerCase() === target) ||
      String(m.originalLanguage || '').toLowerCase() === target
    )), l.name);
    return {
      id: 'lang-' + target,
      title: l.label || l.name,
      shortTitle: l.name,
      code: l.code,
      items: allItems.slice(0, 12),
      fullItems: allItems.slice(0, 240),
      subtitle: allItems.length + (allItems.length === 1 ? ' title' : ' titles'),
      onSeeAll: allItems.length > 12
    };
  }).filter((s) => s.items.length > 0), [languagesList, unifiedCatalog]);

  const openDetails = useCallback((item, callerFocus) => {
    if (!item) return;
    if (callerFocus) {
      setTabFocusMap((prev) => Object.assign({}, prev, { [tab]: callerFocus }));
    }
    setRailOpen(false);
    setStack((prev) => prev.concat([{ type: 'details', item, callerFocus: callerFocus || null }]));
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [tab]);

  const openGrid = useCallback((opts, callerFocus) => {
    if (callerFocus) {
      setTabFocusMap((prev) => Object.assign({}, prev, { [tab]: callerFocus }));
    }
    setRailOpen(false);
    setStack((prev) => prev.concat([{
      type: 'grid',
      title: opts.title,
      subtitle: opts.subtitle || '',
      items: opts.items || [],
      showFilters: opts.showFilters !== false,
      callerFocus: callerFocus || null
    }]));
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [tab]);

  const popView = useCallback(() => {
    setStack((prev) => {
      if (!prev.length) return prev;
      return prev.slice(0, prev.length - 1);
    });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const activateRailItem = useCallback((item, idx) => {
    if (!item) return;
    if (item.id === '__refresh') {
      if (onRescan) onRescan();
      setRailOpen(false);
      return;
    }
    if (item.id === '__update') {
      setRailOpen(false);
      if (onOpenUpdate) onOpenUpdate();
      return;
    }
    setRailIdx(idx);
    setStack([]);
    setTab(item.id);
    setRailOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [onRescan, onOpenUpdate]);

  const openRail = useCallback(() => {
    const activeIdx = Math.max(0, railItems.findIndex((x) => x.id === tab));
    setRailIdx(activeIdx);
    setRailOpen(true);
  }, [railItems, tab]);

  const handleBack = useCallback(() => {
    if (activePlayingMovie) {
      if (typeof window.__vfPlayerBack === 'function' && window.__vfPlayerBack()) {
        return true;
      }
      onClosePlayer();
      return true;
    }
    if (showUpdateModal) {
      if (onCloseUpdate) onCloseUpdate();
      return true;
    }
    if (railOpen) {
      setRailOpen(false);
      return true;
    }
    if (stack.length > 0) {
      popView();
      return true;
    }
    if (tab !== 'home') {
      setTab('home');
      setRailIdx(1);
      window.scrollTo({ top: 0, behavior: 'auto' });
      return true;
    }
    return false;
  }, [activePlayingMovie, onClosePlayer, showUpdateModal, onCloseUpdate, railOpen, stack.length, popView, tab]);

  // Android TV hardware back button
  useEffect(() => {
    let p = null;
    try {
      p = CapApp.addListener('backButton', () => {
        if (!handleBack()) CapApp.exitApp();
      });
    } catch (e) {}
    return () => {
      if (p && typeof p.then === 'function') p.then((l) => l && l.remove && l.remove()).catch(() => {});
    };
  }, [handleBack]);

  // Central TV remote key dispatcher
  useEffect(() => {
    const onKeyDown = (e) => {
      // Welcome intro & VideoPlayer own all remote keys while visible.
      if (showIntro || activePlayingMovie || document.querySelector('.pro-player-root')) return;

      const action = getTvAction(e);
      if (!action) return;

      // Update modal focus handling
      if (showUpdateModal) {
        const modal = document.querySelector('.det-modal-overlay');
        if (modal) {
          if (action === 'BACK') {
            e.preventDefault();
            e.stopPropagation();
            if (onCloseUpdate) onCloseUpdate();
            return;
          }
          const btns = Array.prototype.slice.call(modal.querySelectorAll('button:not([disabled])'));
          if (btns.length) {
            const cur = btns.indexOf(document.activeElement);
            if (action === 'DOWN' || action === 'RIGHT') {
              e.preventDefault(); e.stopPropagation();
              focusEl(btns[(cur + 1 + btns.length) % btns.length]);
              return;
            }
            if (action === 'UP' || action === 'LEFT') {
              e.preventDefault(); e.stopPropagation();
              focusEl(btns[(cur - 1 + btns.length) % btns.length]);
              return;
            }
            if (action === 'OK' && cur >= 0) {
              e.preventDefault(); e.stopPropagation();
              btns[cur].click();
              return;
            }
          }
        }
        return;
      }

      // Expanded Left Navigation Rail owns D-pad when open.
      if (railOpen) {
        e.preventDefault();
        e.stopPropagation();
        if (action === 'UP') {
          setRailIdx((i) => Math.max(0, i - 1));
        } else if (action === 'DOWN') {
          setRailIdx((i) => Math.min(railItems.length - 1, i + 1));
        } else if (action === 'RIGHT' || action === 'BACK') {
          setRailOpen(false);
        } else if (action === 'OK') {
          activateRailItem(railItems[railIdx], railIdx);
        }
        return;
      }

      // Active view handles navigation deterministically.
      if (viewKeyHandlerRef.current) {
        const handled = viewKeyHandlerRef.current(action, e);
        if (handled) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      if (action === 'BACK') {
        if (handleBack()) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [showIntro, activePlayingMovie, showUpdateModal, onCloseUpdate, railOpen, railIdx, railItems, activateRailItem, handleBack]);

  const topView = stack.length ? stack[stack.length - 1] : null;
  const viewActive = !showIntro && !railOpen && !activePlayingMovie && !showUpdateModal;

  const renderContent = () => {
    if (!catalogReady && !unifiedCatalog.length && !loadError) {
      return (
        <div className="tvx-splash" role="status" aria-live="polite">
          <TvLogo size={88} variant="mark" />
          <div className="tvx-splash-word">MOVIEFLIX</div>
          <div className="tvx-splash-bar" aria-hidden="true" />
          <div className="tvx-splash-note">Preparing your cinema…</div>
        </div>
      );
    }

    if (loadError && !unifiedCatalog.length) {
      return (
        <div className="tvx-grid-page">
          <div className="tvx-empty" style={{ marginTop: 80 }}>
            <h3>Can&apos;t reach MovieFlix servers</h3>
            <p>Check your internet connection and try again. Support code: {supportCode}</p>
            <button
              type="button"
              autoFocus
              className="tvx-btn tvx-btn--primary tvx-focusable"
              onClick={onRetryConnection}
            >
              Retry Connection
            </button>
          </div>
        </div>
      );
    }

    if (topView && topView.type === 'details') {
      const it = topView.item;
      return (
        <TvDetailsView
          key={'det:' + (it.id || it.title)}
          item={it}
          isWatchlist={watchlist.indexOf(it.id) >= 0}
          allItems={unifiedCatalog}
          onPlayMovie={(m) => onPlayAnyMedia(m)}
          onPlayEpisode={(ep, show) => onPlayEpisode(ep, show)}
          onToggleWatchlist={onToggleWatchlist}
          onSelectItem={(next) => setStack((prev) => prev.slice(0, prev.length - 1).concat([{ type: 'details', item: next, callerFocus: topView.callerFocus }]))}
          onBack={popView}
          registerKeyHandler={viewActive ? registerKeyHandler : null}
        />
      );
    }

    if (topView && topView.type === 'grid') {
      return (
        <TvGridView
          key={'grid:' + topView.title + ':' + stack.length}
          title={topView.title}
          subtitle={topView.subtitle}
          items={topView.items}
          showBack
          showFilters={topView.showFilters}
          genres={genresList}
          isActive={viewActive}
          onOpenDetails={(item) => openDetails(item)}
          onBack={popView}
          onRequestRail={openRail}
          registerKeyHandler={viewActive ? registerKeyHandler : null}
        />
      );
    }

    if (tab === 'search') {
      return (
        <TvSearchView
          movies={allCatalogMovies}
          series={allCatalogSeries}
          isActive={viewActive}
          onOpenDetails={(item) => openDetails(item)}
          onRequestRail={openRail}
          registerKeyHandler={viewActive ? registerKeyHandler : null}
        />
      );
    }

    if (tab === 'movies') {
      return (
        <TvGridView
          key="tab-movies"
          title="Movies"
          subtitle={allCatalogMovies.length + ' movies'}
          items={allCatalogMovies}
          showBack={false}
          showFilters
          genres={genresList}
          isActive={viewActive}
          initialFocus={tabFocusMap.movies || null}
          onOpenDetails={(item, f) => openDetails(item, f)}
          onRequestRail={openRail}
          registerKeyHandler={viewActive ? registerKeyHandler : null}
        />
      );
    }

    if (tab === 'series') {
      return (
        <TvGridView
          key="tab-series"
          title="Series"
          subtitle={allCatalogSeries.length + ' web series'}
          items={allCatalogSeries}
          showBack={false}
          showFilters
          genres={genresList}
          isActive={viewActive}
          initialFocus={tabFocusMap.series || null}
          onOpenDetails={(item, f) => openDetails(item, f)}
          onRequestRail={openRail}
          registerKeyHandler={viewActive ? registerKeyHandler : null}
        />
      );
    }

    if (tab === 'languages') {
      return (
        <TvLanguagesView
          key="tab-languages"
          shelves={languageShelves}
          isActive={viewActive}
          initialFocus={tabFocusMap.languages || null}
          onOpenDetails={(item, f) => openDetails(item, f)}
          onSeeAll={(shelf, f) => openGrid({ title: shelf.title, subtitle: shelf.subtitle, items: shelf.fullItems, showFilters: true }, f)}
          onRequestRail={openRail}
          registerKeyHandler={viewActive ? registerKeyHandler : null}
        />
      );
    }

    if (tab === 'watchlist') {
      return (
        <TvGridView
          key="tab-watchlist"
          title="My List"
          subtitle={watchlistMovies.length + ' saved'}
          items={watchlistMovies}
          showBack={false}
          showFilters={false}
          isActive={viewActive}
          initialFocus={tabFocusMap.watchlist || null}
          onOpenDetails={(item, f) => openDetails(item, f)}
          onRequestRail={openRail}
          registerKeyHandler={viewActive ? registerKeyHandler : null}
        />
      );
    }

    if (tab === 'history') {
      return (
        <TvHistoryView
          items={continueWatchingList}
          isActive={viewActive}
          onResume={onResumeWatch}
          onChanged={onHistoryChanged}
          onRequestRail={openRail}
          registerKeyHandler={viewActive ? registerKeyHandler : null}
        />
      );
    }

    // Home
    return (
      <TvHome
        key="tab-home"
        shelves={homeShelves}
        heroFallback={(homeShelves[0] && homeShelves[0].items[0]) || heroSpotlightMovies[0] || allCatalogMovies[0] || null}
        isActive={viewActive}
        initialFocus={tabFocusMap.home || null}
        onOpenDetails={(item, f) => openDetails(item, f)}
        onPlayItem={(item, f) => {
          setTabFocusMap((prev) => Object.assign({}, prev, { home: f }));
          if (item && item.watchPct != null) onResumeWatch(item);
          else if (item && (item.isSeries || item.subjectType === 2)) openDetails(item, f);
          else onPlayAnyMedia(item);
        }}
        onSeeAll={(shelf, f) => openGrid({
          title: shelf.title,
          items: shelf.fullItems || shelf.items,
          showFilters: true
        }, f)}
        onRequestRail={openRail}
        registerKeyHandler={viewActive ? registerKeyHandler : null}
      />
    );
  };

  return (
    <div className="tvx-root">
      {/* Expandable Left TV Navigation Rail */}
      <nav
        className={'tvx-rail' + (railOpen ? ' is-open' : '')}
        aria-label="TV Navigation"
      >
        <div className="tvx-rail-brand">
          <TvLogo size={40} variant="mark" />
          <span className="tvx-rail-wordmark">MOVIEFLIX<em>TV</em></span>
        </div>

        <div className="tvx-rail-group">
          {railItems.slice(0, TOP_TABS.length).map((item, idx) => {
            const Icon = item.icon;
            const active = tab === item.id && stack.length === 0;
            const focused = railOpen && railIdx === idx;
            return (
              <button
                key={item.id}
                ref={(el) => { railRefs.current[idx] = el; }}
                type="button"
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                className={'tvx-rail-btn tvx-focusable' + (active ? ' is-active' : '') + (focused ? ' is-tv-focus' : '')}
                onFocus={() => { setRailOpen(true); setRailIdx(idx); }}
                onClick={() => activateRailItem(item, idx)}
              >
                <span className="tvx-rail-btn-icon"><Icon size={21} aria-hidden="true" /></span>
                <span className="tvx-rail-btn-label">{item.label}</span>
                {item.badge > 0 && <span className="tvx-rail-badge">{item.badge}</span>}
              </button>
            );
          })}
        </div>

        <div className="tvx-rail-spacer" />

        <div className="tvx-rail-group">
          {railItems.slice(TOP_TABS.length).map((item, offset) => {
            const idx = TOP_TABS.length + offset;
            const Icon = item.icon;
            const focused = railOpen && railIdx === idx;
            return (
              <button
                key={item.id}
                ref={(el) => { railRefs.current[idx] = el; }}
                type="button"
                aria-label={item.label}
                className={'tvx-rail-btn tvx-focusable' + (focused ? ' is-tv-focus' : '')}
                onFocus={() => { setRailOpen(true); setRailIdx(idx); }}
                onClick={() => activateRailItem(item, idx)}
              >
                <span className="tvx-rail-btn-icon"><Icon size={20} aria-hidden="true" /></span>
                <span className="tvx-rail-btn-label">{item.label}</span>
                {item.badge && <span className="tvx-rail-badge">{item.badge}</span>}
              </button>
            );
          })}
          <div className="tvx-rail-version">{appVersionLabel}</div>
        </div>
      </nav>

      {!isOnline && (
        <div className="tvx-banner" role="status">
          <WifiOff size={15} aria-hidden="true" />
          <span>Offline — showing loaded titles</span>
        </div>
      )}

      {/* Main TV Experience Viewport */}
      <main className="tvx-main">
        {renderContent()}
      </main>

      {/* Shared VideoPlayer (already tuned for raw Android TV DPAD + menu/error traps) */}
      {activePlayingMovie && (
        <React.Suspense fallback={<PlayerBoot />}>
          <VideoPlayer
            movie={activePlayingMovie}
            isMinimized={false}
            onClose={onClosePlayer}
          />
        </React.Suspense>
      )}

      {/* Shared OTA Update modal */}
      {availableUpdate && showUpdateModal && (
        <AppUpdateModal
          updateInfo={availableUpdate}
          onClose={onCloseUpdate}
        />
      )}

      {/* Theatrical Aurora Gate welcome ident (TV only; overlays while catalog loads) */}
      {showIntro && (
        <TvWelcomeIntro
          catalogReady={catalogReady || unifiedCatalog.length > 0 || loadError}
          onDone={handleIntroDone}
        />
      )}
    </div>
  );
}
