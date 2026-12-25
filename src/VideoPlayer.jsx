import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import Hls from 'hls.js';
import { StatusBar } from '@capacitor/status-bar';
import { ScreenOrientation } from '@capacitor/screen-orientation';
import {
  subtitleKeyFor,
  reviveStoredSubtitles,
  storeSubtitle,
  removeStoredSubtitle
} from './subtitleStore';
import {
  Play,
  Pause,
  PictureInPicture,
  RotateCcw,
  Volume2,
  VolumeX,
  Volume1,
  Maximize2,
  Minimize2,
  ArrowLeft,
  X,
  Subtitles,
  Gauge,
  Check,
  Trash2,
  Upload,
  Search,
  Download,
  Loader2,
  Settings,
  Headphones,
  Sun,
  Rewind,
  FastForward,
  SkipBack,
  SkipForward,
  TriangleAlert,
  Clapperboard,
  Timer
} from 'lucide-react';

import { API_BASE } from './config';
import { reportPlayerError } from './telemetry.js';
import { removeFromWatchHistory } from './watchHistory.js';
import { reportPlay, reportPlayEnd, reportPlayProgress } from './activity.js';
import { cleanCatalogTitle as cleanPlayTitle } from './onlineLibrary';
import { getMediaPoster } from './utils/mediaUtils';
import './styles/player.css';
import { attach } from './cast';
import CastButton from './components/CastButton';

const SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
const SEEK_STEP = 10;

// Miniplayer swipe-down: a fast downward FLICK on the player surface
// minimizes. The distance gate is the brief's ~80px; the velocity gate tells
// a flick apart from the deliberate brightness/volume drags that share the
// same vertical axis (those adjust from 25px at drag speed and must never
// trigger a minimize).
const MINIMIZE_SWIPE_PX = 80;
const MINIMIZE_SWIPE_VELOCITY = 0.45; // px per ms, positive = downward

const VIEW_MODES = [
  { id: 'contain', label: 'Fit to Screen', desc: 'Original aspect ratio', short: 'FIT' },
  { id: 'cover', label: 'Zoom to Fill', desc: 'Fills entire screen', short: 'FILL' },
  { id: '16-9', label: '16:9 Cinema', desc: 'Standard widescreen', short: '16:9' }
];

// Portrait-only presentation modes (owner field report 2026-12-11 on 2.11.3:
// "the reels fill is absurd for movies" — a 2.4:1 film cropped to 9:16 shows
// <20% of the frame). The stored `vikyflix_view_mode` key keeps its landscape
// meaning; portrait choices are session-scoped.
//  - cinematic: full frame fitted to the screen WIDTH, centred, with the
//    title's own poster blurred/darkened behind the top+bottom space (default
//    for wide sources — no crop, no black bars)
//  - cover: the 2.11.3 full-bleed crop (true "reels"), kept as an explicit
//    choice and used as the default for vertical sources (aspect < 1)
//  - contain: plain letterbox
const PORTRAIT_VIEW_MODES = [
  { id: 'cinematic', label: 'Cinematic Fill', short: 'CINEMA' },
  { id: 'cover', label: 'Zoom to Fill (Crop)', short: 'CROP' },
  { id: 'contain', label: 'Fit to Screen (Letterbox)', short: 'FIT' }
];

const QUALITY_OPTIONS = [
  { id: 'auto', label: 'Auto', tag: 'AUTO' },
  { id: '4k', label: '4K (2160p)', tag: '4K' },
  { id: '1080p', label: '1080p (FHD)', tag: '1080p' },
  { id: '720p', label: '720p (HD)', tag: '720p' },
  { id: '480p', label: '480p (SD)', tag: '480p' }
];

// Online (MovieBox) streams are direct MP4s our proxy serves in discrete CDN
// resolutions — no transcode ladder, so the menu offers exactly what the
// source has (the server picks the nearest available when one is missing).
const ONLINE_QUALITY_OPTIONS = [
  { id: 'auto', label: 'Auto', tag: 'AUTO' },
  { id: '1080', label: '1080p (FHD)', tag: '1080p' },
  { id: '720', label: '720p (HD)', tag: '720p' },
  { id: '480', label: '480p (SD)', tag: '480p' },
  { id: '360', label: '360p', tag: '360p' }
];

// ---------------------------------------------------------------------------
// Player quality-of-life features (2.11.5)
//  1. subtitle language memory — remember the last language the user picked
//     and auto-select it on the next title
//  2. sleep timer — per-session, never persisted
//  3. up next — last-30s prompt + auto-advance for series episodes
// The only thing that persists is the subtitle preference; it stays
// device-local like the other `vikyflix_*` keys and is never sent anywhere.
// ---------------------------------------------------------------------------
const SUB_LANG_STORAGE_KEY = 'vikyflix_subtitle_lang';
const SUB_MODE_STORAGE_KEY = 'vikyflix_subtitle_mode';

// Canonical language keys for a subtitle track label. The first alias that
// appears as a WHOLE word wins: "English (Online)" -> "english",
// "English [CC]" -> "english", "Hin" -> "hindi". The key is what crosses
// titles — display labels differ per source, the language does not. Unknown
// labels fall back to a normalised version of their own text, so an exact
// repeated label still matches.
const SUBTITLE_LANGUAGE_ALIASES = [
  ['english', ['english', 'eng', 'en']],
  ['hindi', ['hindi', 'hin', 'hi']],
  ['tamil', ['tamil', 'tam', 'ta']],
  ['telugu', ['telugu', 'tel', 'te']],
  ['malayalam', ['malayalam', 'mal', 'ml']],
  ['kannada', ['kannada', 'kan', 'kn']],
  ['bengali', ['bengali', 'ben', 'bn']],
  ['marathi', ['marathi', 'mar', 'mr']],
  ['punjabi', ['punjabi', 'pan', 'pa']],
  ['urdu', ['urdu', 'urd', 'ur']],
  ['spanish', ['spanish', 'spa', 'es']],
  ['french', ['french', 'fre', 'fra', 'fr']],
  ['german', ['german', 'ger', 'deu', 'de']],
  ['italian', ['italian', 'ita', 'it']],
  ['russian', ['russian', 'rus', 'ru']],
  ['arabic', ['arabic', 'ara', 'ar']],
  ['turkish', ['turkish', 'tur', 'tr']],
  ['portuguese', ['portuguese', 'por', 'pt']],
  ['korean', ['korean', 'kor', 'ko']],
  ['japanese', ['japanese', 'jpn', 'ja']],
  ['chinese', ['chinese', 'zho', 'chi', 'zh']],
  ['indonesian', ['indonesian', 'ind', 'id']],
  ['vietnamese', ['vietnamese', 'vie', 'vi']],
  ['thai', ['thai', 'tha', 'th']],
  ['dutch', ['dutch', 'dut', 'nld', 'nl']],
  ['polish', ['polish', 'pol', 'pl']],
  ['swedish', ['swedish', 'swe', 'sv']],
  ['norwegian', ['norwegian', 'nor', 'no']],
  ['danish', ['danish', 'dan', 'da']]
];

const isAsciiLetter = (ch) => ch >= 'a' && ch <= 'z';

function subtitleLanguageKey(label) {
  const raw = String(label || '').toLowerCase().trim();
  if (!raw) return '';
  for (let i = 0; i < SUBTITLE_LANGUAGE_ALIASES.length; i++) {
    const key = SUBTITLE_LANGUAGE_ALIASES[i][0];
    const aliases = SUBTITLE_LANGUAGE_ALIASES[i][1];
    for (let j = 0; j < aliases.length; j++) {
      const alias = aliases[j];
      let from = raw.indexOf(alias);
      while (from !== -1) {
        const before = from === 0 ? '' : raw.charAt(from - 1);
        const after = raw.charAt(from + alias.length);
        if (!isAsciiLetter(before) && !isAsciiLetter(after)) return key;
        from = raw.indexOf(alias, from + 1);
      }
    }
  }
  return raw
    .replace(/\((online|sdh|cc|forced|dub|dubbed|subtitles?)\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function subtitleLanguageLabel(key) {
  if (!key) return '';
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function readSubtitlePreference() {
  try {
    const lang = localStorage.getItem(SUB_LANG_STORAGE_KEY) || '';
    const rawMode = localStorage.getItem(SUB_MODE_STORAGE_KEY);
    return { lang, mode: rawMode === 'off' ? 'off' : rawMode === 'on' ? 'on' : '' };
  } catch (e) {
    return { lang: '', mode: '' };
  }
}

function persistSubtitlePreference(langKey, mode) {
  try {
    if (langKey) localStorage.setItem(SUB_LANG_STORAGE_KEY, langKey);
    if (mode === 'on' || mode === 'off') localStorage.setItem(SUB_MODE_STORAGE_KEY, mode);
  } catch (e) {}
}

// Sleep timer options — session only (the brief forbids persisting this).
const SLEEP_TIMER_MINUTES = [15, 30, 45, 60];

// Up next: show the prompt inside the last 30s, then give the viewer a 10s
// window with Play next / Cancel before auto-advancing.
const UP_NEXT_WINDOW_SECONDS = 30;
const UP_NEXT_COUNTDOWN_SECONDS = 10;

// ---------------------------------------------------------------------------
// ERR-5 dead-id guard (docs/error-register.md): clients kept probing stale
// MovieBox ids forever. Page-session scoped ledgers (module level, reset on
// full page reload):
//  - retriedOnceIds:  ids that already consumed their single resolve retry
//  - unresolvableIds: ids that failed resolve twice — never probed again
// ---------------------------------------------------------------------------
const retriedOnceIds = new Set();
const unresolvableIds = new Set();

/* ---- TV remote focus helpers (ERR-36 follow-up) ---------------------------
   TV remotes cannot hover or click: the player's own chrome (top bar, bottom
   bar and popup menus) must be reachable with the D-pad. tv.js deliberately
   leaves ALL keys to the player while .pro-player-root is mounted, so the
   player runs its own focus ring: ArrowDown/Up with nothing focused reveals
   the controls and lands focus on the first control; from there the D-pad
   moves spatially between visible controls, Enter activates the focused
   button natively, and Back/Escape steps out one level. */
const TV_CTRL_SEL = 'button:not([disabled]), [role="button"], .menu-option';
function tvFindOpenMenu(root) {
  if (!root) return null;
  return [...root.querySelectorAll('.floating-menu')].find((m) => {
    const r = m.getBoundingClientRect();
    return r.width > 4 && r.height > 4 && getComputedStyle(m).visibility !== 'hidden' && getComputedStyle(m).display !== 'none';
  }) || null;
}
function tvVisibleControls(root) {
  const out = [];
  if (!root) return out;
  // Error / unavailable overlays sit above the chrome: keep D-pad focus
  // strictly on Retry / Back instead of leaking behind onto Mute/Settings.
  const errOverlay = root.querySelector('.player-error-overlay');
  // When a popup menu is open (Quality / Audio / Speed / Subtitles / Settings),
  // keep D-pad focus trapped inside that menu so arrows never jump behind it.
  const openMenu = !errOverlay && tvFindOpenMenu(root);
  const scope = errOverlay || openMenu || root;
  for (const el of scope.querySelectorAll(TV_CTRL_SEL)) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity || '1') < 0.05) continue;
    out.push({ el, x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }
  return out;
}
function tvNextControl(root, fromEl, dx, dy) {
  const from = fromEl.getBoundingClientRect();
  const fx = from.left + from.width / 2;
  const fy = from.top + from.height / 2;
  let best = null;
  let bestScore = Infinity;
  for (const c of tvVisibleControls(root)) {
    if (c.el === fromEl) continue;
    const ddx = c.x - fx;
    const ddy = c.y - fy;
    const primary = dx !== 0 ? ddx * dx : ddy * dy;
    const cross = dx !== 0 ? Math.abs(ddy) : Math.abs(ddx);
    if (primary < 6) continue;
    const score = Math.sqrt(primary) + cross * 2.2;
    if (score < bestScore) { bestScore = score; best = c.el; }
  }
  return best;
}
function tvFirstControl(root) {
  // Prefer the center Play/Pause button (or error Back/Retry) over the corner Back button.
  if (root) {
    const primary = root.querySelector('.main-play-pause-btn, .player-error-btn.retry, .player-error-btn.close');
    if (primary) {
      const r = primary.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) return primary;
    }
  }
  const ctrls = tvVisibleControls(root);
  return ctrls.length ? ctrls[0].el : null;
}
function tvTopQuickControl(root) {
  if (!root) return null;
  const btns = [...root.querySelectorAll('.top-bar-quick-actions .ply-action-btn, .top-bar-quick-actions .quick-top-btn')];
  for (const el of btns) {
    const r = el.getBoundingClientRect();
    if (r.width > 4 && r.height > 4) {
      const cs = getComputedStyle(el);
      if (cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity || '1') >= 0.05) {
        return el;
      }
    }
  }
  return tvFirstControl(root);
}

export default function VideoPlayer({ movie, onClose, isMinimized = false, onMinimizeRequest = null }) {
  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const controlsTimeoutRef = useRef(null);
  const hudTimeoutRef = useRef(null);
  const hlsRef = useRef(null);
  const fileInputRef = useRef(null);
  const tapTimerRef = useRef(null);
  const menusOpenRef = useRef(false);
  const showControlsRef = useRef(true);
  const lastMenuTriggerRef = useRef(null);
  const seekHintTimeoutRef = useRef(null);
  const rafCleanupRef = useRef(0);
  const handlePlayerBackRef = useRef(null);

  // Touch tracking refs
  const touchStartRef = useRef({ x: 0, y: 0, time: 0, isBrightness: false, isVolume: false, startVal: 0, isGestureActive: false, hasMoved: false });
  const lastTapRef = useRef({ time: 0, x: 0, zone: null });
  const lastTouchTimeRef = useRef(0);
  const ignoreClickUntilRef = useRef(0);

  // Player state
  const [isPlaying, setIsPlaying] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [streamError, setStreamError] = useState(null);
  // Absolute movie-time (seconds) at which the current transcoded stream begins.
  // Seeking far ahead restarts the transcode from this offset via ?start=.
  const [streamStart, setStreamStart] = useState(0);
  const [duration, setDuration] = useState(movie.duration || 0);
  const [volume, setVolume] = useState(1);
  const [brightness, setBrightness] = useState(1.0);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);
  const [viewMode, setViewMode] = useState(() => {
    try {
      return localStorage.getItem('vikyflix_view_mode') || 'cover';
    } catch (e) {
      return 'cover';
    }
  });
  // Portrait playback (owner field reports 2026-12-11): a phone held
  // vertically must NOT letterbox a 16:9 strip (2.11.2) and must NOT blindly
  // crop a wide film to a sliver (2.11.3). The presentation is chosen from the
  // SOURCE's own aspect ratio, read from the <video> metadata:
  //  - vertical/taller-than-wide source (aspect < 1): full-bleed cover
  //  - wide source: "cinematic" — full frame fitted to the screen width,
  //    centred, with an ambient poster backdrop filling the top/bottom space.
  // The stored view-mode preference belongs to landscape and must not leak
  // into portrait; the override is session-scoped and set only when the user
  // taps the size control while portrait.
  const [isPortrait, setIsPortrait] = useState(() => {
    if (typeof window.matchMedia !== 'function') {
      return window.innerHeight >= window.innerWidth;
    }
    return window.matchMedia('(orientation: portrait)').matches;
  });
  const [portraitViewOverride, setPortraitViewOverride] = useState(null);
  // videoWidth / videoHeight of the active source; 0 until metadata arrives.
  const [videoAspect, setVideoAspect] = useState(0);
  const portraitDefaultMode = videoAspect > 0 && videoAspect < 1 ? 'cover' : 'cinematic';
  const effectiveViewMode = isPortrait ? (portraitViewOverride || portraitDefaultMode) : viewMode;
  const [selectedQuality, setSelectedQuality] = useState('auto');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [loading, setLoading] = useState(true);
  const [showRemainingTime, setShowRemainingTime] = useState(false);
  // Seek bar: the position the head is dragged to (null = not scrubbing) and
  // how much of the timeline the decoder has already buffered.
  const [scrubTime, setScrubTime] = useState(null);
  const [bufferedTime, setBufferedTime] = useState(0);
  const [seekHint, setSeekHint] = useState(null);

  // On-screen HUD feedback
  const [gestureHUD, setGestureHUD] = useState(null);
  const [viewToast, setViewToast] = useState(null);

  // Track state
  const [movieDetails, setMovieDetails] = useState(movie);
  const [selectedAudioIndex, setSelectedAudioIndex] = useState(() => {
    // The detail page can hand over a chosen audio edition by subject id.
    // Resolve it to an index here so the stream request carries
    // ?audio=<edition> against the title's own catalog id — the edition is
    // never used as the title id itself.
    const pref = movie ? movie.preferredAudioSubjectId : null;
    if (!pref || !movie || !Array.isArray(movie.audioVersions)) return null;
    const idx = movie.audioVersions.findIndex(v => v && String(v.subjectId) === String(pref));
    return idx >= 0 ? idx : null;
  });
  const [activeSubtitle, setActiveSubtitle] = useState({ type: 'none', label: 'Off' });
  const [customSubtitles, setCustomSubtitles] = useState([]);

  // ---- Feature 1: subtitle language memory ------------------------------
  // The last language the user actively picked, plus whether they explicitly
  // set subtitles Off. Read once from device storage; the ref mirror keeps the
  // auto-select effect and the menu handlers in sync without re-binding.
  const [subtitlePref, setSubtitlePref] = useState(readSubtitlePreference);
  const subtitlePrefRef = useRef(subtitlePref);
  // True once the user explicitly picked a track / Off in THIS title or
  // episode — an explicit pick always outranks the remembered default.
  const subtitleUserPickedRef = useRef(false);
  // The title/episode key the remembered language was already applied to.
  const subtitleAutoAppliedRef = useRef('');

  // ---- Feature 2: sleep timer (session only) ----------------------------
  // null = off; { mode: 'minutes', minutes, endsAt } or { mode: 'episode' }.
  const [sleepTimer, setSleepTimer] = useState(null);
  const [sleepRemainingSec, setSleepRemainingSec] = useState(0);
  // True right after the timer stopped playback. Suppresses the Up Next prompt
  // until the viewer deliberately resumes playing (Feature 3 must never pop a
  // frozen auto-advance card onto a sleep-stopped video).
  const [sleepExpired, setSleepExpired] = useState(false);
  const sleepTimerRef = useRef(null);
  const sleepFinishedRef = useRef(false);
  const sleepToastTimeoutRef = useRef(null);

  // ---- Feature 3: up next ----------------------------------------------
  const [upNextRemainingSec, setUpNextRemainingSec] = useState(UP_NEXT_COUNTDOWN_SECONDS);
  const [upNextCancelledFor, setUpNextCancelledFor] = useState('');
  const upNextAdvanceGuardRef = useRef(false);

  // Modals & Menus
  const [showOnlineSubModal, setShowOnlineSubModal] = useState(false);

  // Dropdown menus
  const [showAudioMenu, setShowAudioMenu] = useState(false);
  const [showSubtitleMenu, setShowSubtitleMenu] = useState(false);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [showViewMenu, setShowViewMenu] = useState(false);

  // Online Subtitles Search State
  const [onlineSubs, setOnlineSubs] = useState([]);
  const [searchingSubs, setSearchingSubs] = useState(false);
  const [subSearchQuery, setSubSearchQuery] = useState(movie.title);
  const [downloadingSubId, setDownloadingSubId] = useState(null);

  // 2X Speed Long Press State & Refs
  const [is2xSpeedActive, setIs2xSpeedActive] = useState(false);
  const longPressTimerRef = useRef(null);
  const previousSpeedRef = useRef(1.0);
  const isHolding2xRef = useRef(false);

  // Episode navigation state — a series episode can step to its neighbours
  // without leaving the player (online: ?se=&ep=, local: swap the stream).
  const [mediaOverride, setMediaOverride] = useState(null);
  const [onlineEpisode, setOnlineEpisode] = useState(null);
  const [episodeList, setEpisodeList] = useState([]);
  const [episodeIndex, setEpisodeIndex] = useState(-1);

  const startLongPress2x = useCallback(() => {
    if (!videoRef.current || showOnlineSubModal) return;
    previousSpeedRef.current = videoRef.current.playbackRate || playbackSpeed || 1.0;

    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);

    longPressTimerRef.current = setTimeout(() => {
      isHolding2xRef.current = true;
      if (videoRef.current) {
        videoRef.current.playbackRate = 2.0;
      }
      setIs2xSpeedActive(true);
      try {
        if (navigator.vibrate) navigator.vibrate(35);
      } catch (e) {}
    }, 380);
  }, [showOnlineSubModal, playbackSpeed]);

  const endLongPress2x = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }

    if (isHolding2xRef.current) {
      isHolding2xRef.current = false;
      if (videoRef.current) {
        videoRef.current.playbackRate = previousSpeedRef.current || 1.0;
      }
      setIs2xSpeedActive(false);
      return true;
    }
    return false;
  }, []);

  const isPlayingRef = useRef(isPlaying);
  const showModalRef = useRef(showOnlineSubModal);
  const streamStartRef = useRef(0);
  // Playback position to restore after swapping to an alternate audio edition
  const audioResumeRef = useRef(null);
  const recoverAndPlayRef = useRef(null);
  const pauseTimestampRef = useRef(0);

  // Initial playback position to restore on start (Continue Watching / Resume)
  const initialResumeRef = useRef((() => {
    try {
      if (movie.watchProgress && movie.watchProgress > 10) {
        return Math.floor(movie.watchProgress);
      }
      const stored = JSON.parse(localStorage.getItem('vickyflix_watch_progress') || '{}');
      const item = stored[movie.id];
      if (item && item.currentTime > 10 && (!item.duration || item.currentTime / item.duration < 0.95)) {
        return Math.floor(item.currentTime);
      }
    } catch (e) {}
    return 0;
  })());
  const lastAutoRecoverRef = useRef(0);

  // MovieBox titles stream through the proxy with CDN-pinned resolutions
  const isOnlineTitle = movie.source === 'MovieBox' || String(movie.id || '').startsWith('mb_');
  const isOnlineMovieRef = useRef(isOnlineTitle);

  // The media that is actually playing. It only differs from the `movie` prop
  // while the user steps through a local series' episodes.
  const media = mediaOverride || movie;
  const mediaId = media && media.id;

  // ERR-5: friendly full-screen fallback when a title's stream cannot be
  // resolved at all (404 / "no playable stream" / "checked recently").
  const [titleUnavailable, setTitleUnavailable] = useState(false);
  const titleUnavailableRef = useRef(false);
  const [resolveGateTick, setResolveGateTick] = useState(0);
  const resolveGateOpenRef = useRef(!isOnlineTitle); // gate: may <video> load yet?
  // Did the current streamUrl ever deliver data? A MEDIA_ERR_SRC_NOT_SUPPORTED
  // (code 4) that fires BEFORE any data means the resolve-backed source was
  // rejected right after load — the signature of a dead id.
  const everHadDataRef = useRef(false);
  const probeVerdictRef = useRef(null);
  // Bounded auto-recovery: the old onError path re-pointed the source every
  // 4s forever (the retry storm). Keep transient recovery, cap the loops.
  const autoRecoverCountRef = useRef(0);

  // Mirror the fallback flag into a ref so event handlers (onError, timers)
  // always read the current value without re-binding.
  useEffect(() => {
    titleUnavailableRef.current = titleUnavailable;
  }, [titleUnavailable]);

  // On TV, when an error or unavailable overlay replaces the video, move focus
  // straight onto Retry / Back (and close stray menus) so the user isn't stuck.
  useEffect(() => {
    if (!titleUnavailable && !streamError) return undefined;
    if (!document.documentElement.classList.contains('tv-mode')) return undefined;
    const t = setTimeout(() => {
      const btn = document.querySelector('.pro-player-root .player-error-btn.retry, .pro-player-root .player-error-btn.close');
      if (btn && typeof btn.focus === 'function') btn.focus({ preventScroll: true });
    }, 50);
    return () => clearTimeout(t);
  }, [titleUnavailable, streamError]);

  // Which episode of a series is on screen (online shows override it with
  // the ?se=&ep= pair, local series carry it on the episode itself).
  // For any series title, default to Season 1, Episode 1 if not explicitly specified.
  const isSeriesShow = Boolean(media.isSeries || media.subjectType === 2 || media.seriesTitle);
  const activeSeasonNumber = isSeriesShow ? (onlineEpisode?.season ?? media.seasonNumber ?? 1) : null;
  const activeEpisodeNumber = isSeriesShow ? (onlineEpisode?.episode ?? media.episodeNumber ?? 1) : null;
  const hasEpisodeContext = isSeriesShow && activeSeasonNumber != null && activeEpisodeNumber != null;

  // ---- watch-time tracking: what was watched + for how long ----
  const watchSessionRef = useRef(null);
  const watchTickRef = useRef(null);
  const lastProgressSentRef = useRef(0);

  const endWatchSession = () => {
    const session = watchSessionRef.current;
    if (watchTickRef.current) { clearInterval(watchTickRef.current); watchTickRef.current = null; }
    watchSessionRef.current = null;
    if (!session) return;
    const watchedSeconds = Math.round(session.watchedMs / 1000);
    if (watchedSeconds < 2) return; // tap-and-close noise
    reportPlayEnd({
      playId: session.playId,
      mediaId: session.mediaId,
      title: session.title,
      se: session.se,
      ep: session.ep,
      watchedSeconds,
      percent: Math.round(session.percent || 0),
      completed: (session.percent || 0) >= 90
    });
  };

  const beginWatchSession = () => {
    if (watchSessionRef.current) return;
    const session = {
      playId: `ply_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      mediaId: media && (media.id || media.subjectId),
      title: media && media.title,
      se: hasEpisodeContext ? activeSeasonNumber : undefined,
      ep: hasEpisodeContext ? activeEpisodeNumber : undefined,
      watchedMs: 0,
      percent: 0
    };
    watchSessionRef.current = session;
    reportPlay({ mediaId: session.mediaId, title: session.title, se: session.se, ep: session.ep, playId: session.playId });
    lastProgressSentRef.current = Date.now();
    // Count real playing time only (paused/seeking/buffering are excluded).
    watchTickRef.current = setInterval(() => {
      const current = watchSessionRef.current;
      const video = videoRef.current;
      if (!current || !video) return;
      if (!video.paused && !video.seeking && video.readyState >= 2) current.watchedMs += 1000;
      if (video.duration && isFinite(video.duration) && video.duration > 0) {
        current.percent = Math.min(100, (video.currentTime / video.duration) * 100);
      }
      if (Date.now() - lastProgressSentRef.current >= 60000) {
        lastProgressSentRef.current = Date.now();
        reportPlayProgress({
          playId: current.playId,
          mediaId: current.mediaId,
          title: current.title,
          se: current.se,
          ep: current.ep,
          watchedSeconds: Math.round(current.watchedMs / 1000),
          percent: Math.round(current.percent || 0)
        });
      }
    }, 1000);
  };

  // End the session when the player unmounts or switches to another title.
  useEffect(() => () => { endWatchSession(); }, [media.id]);

  // ---- play_end on app kill (task-19) ------------------------------------
  // endWatchSession used to fire only on onEnded and player unmount — a TV
  // app killed with the remote's Home never unmounts, so those sessions
  // ended with no play_end at all (tv-lead: 2 play starts, 0 play_end in the
  // logs). Ending here on pagehide / visibilitychange→hidden covers the
  // kill: endWatchSession is idempotent (it nulls the session BEFORE
  // reporting), so the later unmount — or both hooks firing on the same
  // kill — can never queue a second play_end. The existing pagehide flush
  // in activity.js still delivers the queue; nothing is duplicated here.
  // If the app was only backgrounded and the video is still rolling when it
  // becomes visible again, begin a fresh session so watch-time keeps
  // counting (reportPlay dedupes the repeat play event for 5 minutes).
  // Latest-closure refs: the listeners bind once, but beginWatchSession
  // captures the current media / season / episode context.
  const endWatchSessionRef = useRef(endWatchSession);
  const beginWatchSessionRef = useRef(beginWatchSession);
  useEffect(() => {
    endWatchSessionRef.current = endWatchSession;
    beginWatchSessionRef.current = beginWatchSession;
  });
  useEffect(() => {
    const endSessionForHide = () => {
      try { if (endWatchSessionRef.current) endWatchSessionRef.current(); } catch (e) {}
    };
    const handleVisibilityForHide = () => {
      if (document.visibilityState === 'hidden') {
        endSessionForHide();
      } else if (document.visibilityState === 'visible') {
        // Playback that ran on in the background keeps counting as a new
        // session; a video the OS paused stays paused until the user resumes
        // it (onPlaying then begins the session the normal way).
        const video = videoRef.current;
        if (video && !video.paused && !video.seeking && video.readyState >= 2) {
          try { if (beginWatchSessionRef.current) beginWatchSessionRef.current(); } catch (e) {}
        }
      }
    };
    window.addEventListener('pagehide', endSessionForHide);
    document.addEventListener('visibilitychange', handleVisibilityForHide);
    return () => {
      window.removeEventListener('pagehide', endSessionForHide);
      document.removeEventListener('visibilitychange', handleVisibilityForHide);
    };
  }, []);

  // ---- Cast (RemotePlayback) — CSP-safe, no Cast SDK ----------------------
  // <CastButton> owns prompt/state; this effect is the wiring contract: when a
  // remote device takes over, pause the local element (no double audio).
  // pause() fires the existing onPause handler, which syncs isPlaying/PiP.
  useEffect(() => {
    const cast = attach(videoRef.current);
    const off = cast.onchange((state) => {
      if (state === 'connected') videoRef.current?.pause();
    });
    return () => { off(); cast.destroy(); };
  }, []);

  // Persistent subtitles: downloaded/imported tracks survive leaving the
  // player (and app restarts). Stored per title — and per episode for
  // series, so switching episodes swaps in that episode's saved set.
  const subtitleStoreKey = useMemo(
    () => subtitleKeyFor(media, activeSeasonNumber, activeEpisodeNumber),
    [media.id, media.subjectId, activeSeasonNumber, activeEpisodeNumber]
  );
  const subtitleStoreKeyRef = useRef(subtitleStoreKey);
  useEffect(() => {
    subtitleStoreKeyRef.current = subtitleStoreKey;
    setCustomSubtitles(reviveStoredSubtitles(subtitleStoreKey));
    setActiveSubtitle(prev =>
      prev.type === 'custom'
        ? { type: 'none', label: 'Off' }
        : prev
    );
  }, [subtitleStoreKey]);

  // ---- Feature 1: subtitle language memory ------------------------------
  // Keep the ref mirror current (the auto-select effect below runs on title /
  // episode / track-list changes and must read the latest remembered value).
  useEffect(() => {
    subtitlePrefRef.current = subtitlePref;
  }, [subtitlePref]);

  // Persist an explicit subtitle pick. `mode: 'off'` records the off flag but
  // keeps the language: the next title must not switch subtitles on by itself,
  // while a later manual pick can still reuse the remembered language.
  const rememberSubtitleChoice = useCallback((label, mode) => {
    const langKey = label ? subtitleLanguageKey(label) : '';
    const next = {
      lang: langKey || subtitlePrefRef.current.lang || '',
      mode: mode === 'off' ? 'off' : 'on'
    };
    subtitlePrefRef.current = next;
    setSubtitlePref(next);
    persistSubtitlePreference(next.lang, next.mode);
  }, []);

  // A new title / episode resets the "user already picked here" latch so the
  // remembered default may apply again.
  useEffect(() => {
    subtitleUserPickedRef.current = false;
  }, [subtitleStoreKey]);

  // Auto-select the remembered language when this title/episode has a track in
  // it. Never overrides an explicit pick in this title, and never runs when the
  // user explicitly set subtitles off (vikyflix_subtitle_mode = 'off').
  // Embedded tracks win over saved custom tracks (the stream's own track is
  // the canonical edition); custom tracks cover imported / downloaded files
  // revived from the per-title subtitle store.
  useEffect(() => {
    const pref = subtitlePrefRef.current;
    if (pref.mode !== 'on' || !pref.lang) return;
    if (subtitleUserPickedRef.current) return;
    if (subtitleAutoAppliedRef.current === subtitleStoreKey) return;
    const embedded = movieDetails?.tracks?.subtitleTracks || [];
    for (let i = 0; i < embedded.length; i++) {
      if (subtitleLanguageKey(embedded[i].label) === pref.lang) {
        subtitleAutoAppliedRef.current = subtitleStoreKey;
        setActiveSubtitle({ type: 'embedded', index: embedded[i].index, label: embedded[i].label });
        return;
      }
    }
    for (let i = 0; i < customSubtitles.length; i++) {
      if (subtitleLanguageKey(customSubtitles[i].label) === pref.lang) {
        subtitleAutoAppliedRef.current = subtitleStoreKey;
        setActiveSubtitle(customSubtitles[i]);
        return;
      }
    }
  }, [subtitleStoreKey, movieDetails, customSubtitles, subtitlePref]);

  // Immersive playback: hide the Android status bar (wifi / data icons) and
  // enter fullscreen the moment the player opens. Everything is restored when
  // the player closes.
  // Portrait playback (owner: "vertical not at all working in app"):
  // orientation now FOLLOWS the device — no forced landscape lock while
  // playing. The 2.11.0 portrait layout (player.css, @media orientation:
  // portrait) handles a phone held vertically, landscape is unchanged, and
  // TV hardware is always-landscape either way. The web fullscreen call is
  // NOT used: it swallows the Android system navigation bar. All restored on
  // close.
  useEffect(() => {
    const native = window.Capacitor?.isNativePlatform?.();
    if (native) {
      try { StatusBar.hide().catch(() => {}); } catch (e) {}
    }

    // Modern Android Immersive Sticky Fullscreen: completely hides bottom navigation gestures & status bar
    try {
      if (window.AndroidFullscreen?.enterImmersive) {
        window.AndroidFullscreen.enterImmersive();
      }
    } catch (e) {}

    // HTML5 Element Fullscreen — DESKTOP WEB ONLY (ERR-31): on native
    // Android the immersive bridge already owns the system bars, and WebView
    // element-fullscreen can itself force landscape on some builds — which
    // defeated portrait playback even after the web locks were removed.
    if (!window.Capacitor?.isNativePlatform?.()) {
      try {
        const el = containerRef.current || document.documentElement;
        if (el && el.requestFullscreen) {
          el.requestFullscreen().catch(() => {});
        } else if (el && el.webkitRequestFullscreen) {
          el.webkitRequestFullscreen();
        }
      } catch (e) {}
    }

    // Orientation follows the device (portrait playback): no lock here. If
    // some platform still holds one (the fullscreen toggle below can lock),
    // the close path unlocks it.
    setIsFullscreen(true);

    return () => {
      try {
        if (window.AndroidFullscreen?.exitImmersive) {
          window.AndroidFullscreen.exitImmersive();
        }
      } catch (e) {}

      try {
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
          else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        }
      } catch (e) {}

      // Unlock on close — release whatever orientation lock the platform may
      // still hold so the app follows the device orientation again, but
      // never force a rotation of our own.
      (async () => {
        try {
          await ScreenOrientation.unlock().catch(() => {});
        } catch (e) {}
      })();
      try {
        if (window.screen?.orientation?.unlock) {
          window.screen.orientation.unlock();
        }
      } catch (e) {}
      if (native) {
        try { StatusBar.hide().catch(() => {}); } catch (e) {}
      }
    };
  }, []);

  // Keep the stream-offset ref in sync for use inside stable callbacks.
  useEffect(() => {
    streamStartRef.current = streamStart;
  }, [streamStart]);

  // Synchronize modal state refs
  useEffect(() => {
    isPlayingRef.current = isPlaying;
    showModalRef.current = showOnlineSubModal;
  }, [isPlaying, showOnlineSubModal]);

  // Keep the "a menu is open" flag in a ref so the auto-hide timer can keep
  // the chrome up while the user reads a menu.
  useEffect(() => {
    menusOpenRef.current =
      showAudioMenu || showSubtitleMenu || showSpeedMenu || showQualityMenu || showViewMenu;
  }, [showAudioMenu, showSubtitleMenu, showSpeedMenu, showQualityMenu, showViewMenu]);

  useEffect(() => {
    showControlsRef.current = showControls;
  }, [showControls]);

  useEffect(() => () => {
    if (seekHintTimeoutRef.current) clearTimeout(seekHintTimeoutRef.current);
  }, []);

  const closeAllMenus = useCallback(() => {
    setShowAudioMenu(false);
    setShowSubtitleMenu(false);
    setShowSpeedMenu(false);
    setShowQualityMenu(false);
    setShowViewMenu(false);
  }, []);

  // Restore TV remote focus back to the icon button that opened a popup menu
  // (or modal) instead of dropping focus to <body>.
  const restoreMenuTriggerFocus = useCallback(() => {
    if (!document.documentElement.classList.contains('tv-mode')) {
      lastMenuTriggerRef.current = null;
      return;
    }
    const target = lastMenuTriggerRef.current;
    lastMenuTriggerRef.current = null;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const pr = containerRef.current || document.querySelector('.pro-player-root');
        if (!pr) return;
        if (target && pr.contains(target) && typeof target.focus === 'function') {
          target.focus({ preventScroll: true });
          return;
        }
        const fallback = tvTopQuickControl(pr);
        if (fallback) fallback.focus({ preventScroll: true });
      });
    });
  }, []);

  const closeMenusAndRestoreFocus = useCallback(() => {
    closeAllMenus();
    restoreMenuTriggerFocus();
  }, [closeAllMenus, restoreMenuTriggerFocus]);

  // On TV, move focus directly onto the active/first option whenever a player
  // popup menu opens (MovieBoxTV Settings UX — no guessing where focus went).
  useEffect(() => {
    const anyOpen = showAudioMenu || showSubtitleMenu || showSpeedMenu || showQualityMenu || showViewMenu;
    if (!anyOpen || !document.documentElement.classList.contains('tv-mode')) return undefined;
    const raf1 = requestAnimationFrame(() => {
      const raf2 = requestAnimationFrame(() => {
        const pr = containerRef.current || document.querySelector('.pro-player-root');
        const openMenu = tvFindOpenMenu(pr);
        if (!openMenu) return;
        if (!lastMenuTriggerRef.current) {
          const expandedBtn = pr.querySelector('.menu-anchor button[aria-expanded="true"]');
          if (expandedBtn) lastMenuTriggerRef.current = expandedBtn;
        }
        const preferred =
          openMenu.querySelector('.menu-option.selected') ||
          openMenu.querySelector('.ply-sleep-option.is-selected') ||
          openMenu.querySelector(TV_CTRL_SEL);
        if (preferred && typeof preferred.focus === 'function') {
          preferred.focus({ preventScroll: true });
          preferred.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
        }
      });
      rafCleanupRef.current = raf2;
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (rafCleanupRef.current) {
        cancelAnimationFrame(rafCleanupRef.current);
        rafCleanupRef.current = 0;
      }
    };
  }, [showAudioMenu, showSubtitleMenu, showSpeedMenu, showQualityMenu, showViewMenu]);

  // ---- Miniplayer (shell-owned flag, player-owned skin) --------------------
  // isMinimized / onMinimizeRequest are the App shell's contract (new props).
  // While a title sits in the ERR-5 unavailable fallback the flag is IGNORED —
  // that overlay needs the whole screen (CRITICAL #1 of the feature brief:
  // when titleUnavailable is true the layout stays the normal full overlay).
  const miniActive = Boolean(isMinimized) && !titleUnavailable;
  const miniActiveRef = useRef(miniActive);
  const prevMiniRef = useRef(false);

  // Entering mini: close stray menus/modal, release the immersive shell
  // (element fullscreen + landscape lock) so the app shows behind the mini
  // window — element-fullscreen would otherwise paint the backdrop black.
  // Maximize rebuilds the shell from the tap's user activation. The <video>
  // element itself is never touched: playback runs uninterrupted through the
  // transition, so watch-time tracking keeps firing (CRITICAL #2).
  useEffect(() => {
    miniActiveRef.current = miniActive;
    if (miniActive === prevMiniRef.current) return;
    prevMiniRef.current = miniActive;

    if (miniActive) {
      closeAllMenus();
      setShowOnlineSubModal(false);
      setGestureHUD(null);
      try {
        if (window.AndroidFullscreen?.exitImmersive) {
          window.AndroidFullscreen.exitImmersive();
        }
      } catch (e) {}
      try {
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
          else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        }
      } catch (e) {}
      (async () => {
        try {
          await ScreenOrientation.unlock().catch(() => {});
        } catch (e) {}
        try {
          if (window.screen?.orientation?.unlock) {
            window.screen.orientation.unlock();
          }
        } catch (e) {}
      })();
      try {
        if (window.Capacitor?.isNativePlatform?.()) StatusBar.show().catch(() => {});
      } catch (e) {}
      return;
    }

    // Re-maximized: restore the immersive shell the way the mount effect
    // built it (defensive — every call optional, every failure ignored).
    try {
      if (window.AndroidFullscreen?.enterImmersive) {
        window.AndroidFullscreen.enterImmersive();
      }
    } catch (e) {}
    // Re-maximize restores the shell the way mount builds it (ERR-31):
    // native skips element-fullscreen (immersive bridge owns system bars,
    // and WebView fullscreen can force landscape); NO orientation lock —
    // a portrait-held phone stays portrait after mini -> full.
    if (!window.Capacitor?.isNativePlatform?.()) {
      try {
        const el = containerRef.current;
        if (el && el.requestFullscreen) el.requestFullscreen().catch(() => {});
        else if (el && el.webkitRequestFullscreen) el.webkitRequestFullscreen();
      } catch (e) {}
    }
    try {
      if (window.Capacitor?.isNativePlatform?.()) StatusBar.hide().catch(() => {});
    } catch (e) {}
  }, [miniActive, closeAllMenus]);

  // Controls hide/show timer — 3.5s of inactivity, then the chrome slides
  // away. While a menu is open the chrome stays put (the next interaction
  // re-arms the timer).
  const armControlsTimeout = useCallback(() => {
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    const tick = () => {
      const ae = document.activeElement;
      const pr = containerRef.current;
      // TV remote focus: while the D-pad focus sits on a player control, the
      // chrome must never auto-hide underneath it (invisible focus ring).
      const focusOnControl = !!(ae && pr && pr.contains(ae) && ae.closest && ae.closest('button:not([disabled]), [role="button"], .menu-option'));
      if (focusOnControl || showModalRef.current || menusOpenRef.current) {
        controlsTimeoutRef.current = setTimeout(tick, 1000);
        return;
      }
      if (isPlayingRef.current) {
        setShowControls(false);
        closeAllMenus();
      }
    };
    const hideMs = document.documentElement.classList.contains('tv-mode') ? 4500 : 3500;
    controlsTimeoutRef.current = setTimeout(tick, hideMs);
  }, [closeAllMenus]);

  const triggerShowControls = useCallback(() => {
    setShowControls(true);
    armControlsTimeout();
  }, [armControlsTimeout]);

  const flashSeekHint = useCallback((zone, delta) => {
    if (seekHintTimeoutRef.current) clearTimeout(seekHintTimeoutRef.current);
    setSeekHint({ zone, delta });
    seekHintTimeoutRef.current = setTimeout(() => {
      seekHintTimeoutRef.current = null;
      setSeekHint(null);
    }, 700);
  }, []);

  // Unified one-level Back handler shared by keyboard Escape/keyCode 4 AND
  // Capacitor hardware backButton (TvApp.jsx / App.jsx call window.__vfPlayerBack).
  // Returns true when Back was consumed inside the player; false means exit.
  const handlePlayerBack = useCallback(() => {
    if (showModalRef.current) {
      setShowOnlineSubModal(false);
      restoreMenuTriggerFocus();
      triggerShowControls();
      return true;
    }
    if (menusOpenRef.current) {
      closeMenusAndRestoreFocus();
      triggerShowControls();
      return true;
    }
    if (document.documentElement.classList.contains('tv-mode')) {
      const pr = containerRef.current || document.querySelector('.pro-player-root');
      if (pr) {
        if (pr.querySelector('.player-error-overlay')) return false;
        const ae = document.activeElement;
        const onControl = !!(ae && ae !== document.body && pr.contains(ae) && ae.closest(TV_CTRL_SEL));
        if (onControl) {
          // SETTINGS -> INITIAL: release control focus without exiting playback.
          ae.blur();
          triggerShowControls();
          return true;
        }
      }
    }
    return false;
  }, [closeMenusAndRestoreFocus, restoreMenuTriggerFocus, triggerShowControls]);

  useEffect(() => {
    handlePlayerBackRef.current = handlePlayerBack;
  }, [handlePlayerBack]);

  useEffect(() => {
    window.__vfPlayerBack = () => Boolean(handlePlayerBackRef.current && handlePlayerBackRef.current());
    return () => {
      delete window.__vfPlayerBack;
    };
  }, []);

  // ---- Feature 2: sleep timer -------------------------------------------
  // Session-only deadline; the 1s interval only reads the clock, so a
  // throttled/backgrounded tab still expires on its first tick after waking.
  // Nothing is persisted and every timer below is cleared on unmount.
  const flashSleepToast = useCallback((message) => {
    if (sleepToastTimeoutRef.current) clearTimeout(sleepToastTimeoutRef.current);
    setViewToast(message);
    sleepToastTimeoutRef.current = setTimeout(() => {
      sleepToastTimeoutRef.current = null;
      setViewToast(null);
    }, 2400);
  }, []);

  // Pause playback and end the watch session through the SAME idempotent path
  // the unmount / pagehide hooks use (endWatchSession nulls the session before
  // reporting, so the later unmount can never queue a second play_end).
  const stopForSleepTimer = useCallback(() => {
    const video = videoRef.current;
    if (video && !video.paused) {
      try { video.pause(); } catch (e) {}
    }
    setIsPlaying(false);
    pauseTimestampRef.current = Date.now();
    try { if (endWatchSessionRef.current) endWatchSessionRef.current(); } catch (e) {}
    setSleepTimer(null);
    sleepTimerRef.current = null;
    setSleepRemainingSec(0);
    setSleepExpired(true);
    triggerShowControls();
  }, [triggerShowControls]);

  const clearSleepTimer = useCallback(() => {
    setSleepTimer(null);
    sleepTimerRef.current = null;
    setSleepRemainingSec(0);
    sleepFinishedRef.current = false;
  }, []);

  const chooseSleepTimer = useCallback((value) => {
    // A fresh choice re-arms the player: the previous expiry (if any) must not
    // keep suppressing the Up Next prompt.
    setSleepExpired(false);
    if (value === 'off') {
      clearSleepTimer();
      flashSleepToast('Sleep timer off');
    } else if (value === 'episode') {
      sleepFinishedRef.current = false;
      const next = { mode: 'episode' };
      sleepTimerRef.current = next;
      setSleepTimer(next);
      setSleepRemainingSec(0);
      flashSleepToast('Sleep timer: end of episode');
    } else {
      const minutes = Number(value);
      if (!minutes || minutes < 1) return;
      sleepFinishedRef.current = false;
      const next = { mode: 'minutes', minutes, endsAt: Date.now() + minutes * 60000 };
      sleepTimerRef.current = next;
      setSleepTimer(next);
      setSleepRemainingSec(minutes * 60);
      flashSleepToast(`Sleep timer: ${minutes} min`);
    }
    setShowQualityMenu(false);
    restoreMenuTriggerFocus();
    triggerShowControls();
  }, [clearSleepTimer, flashSleepToast, restoreMenuTriggerFocus, triggerShowControls]);

  // Expiry tick. Only armed for a minutes-based timer; the guard makes expiry
  // run exactly once even if a stale tick races the state clear.
  useEffect(() => {
    if (!sleepTimer || sleepTimer.mode !== 'minutes') return undefined;
    const endsAt = sleepTimer.endsAt;
    const tick = () => {
      const left = endsAt - Date.now();
      if (left <= 0) {
        setSleepRemainingSec(0);
        if (!sleepFinishedRef.current) {
          sleepFinishedRef.current = true;
          stopForSleepTimer();
          flashSleepToast('Sleep timer ended');
        }
        return;
      }
      setSleepRemainingSec(Math.ceil(left / 1000));
    };
    tick();
    const intervalId = setInterval(tick, 1000);
    return () => clearInterval(intervalId);
  }, [sleepTimer, stopForSleepTimer, flashSleepToast]);

  // ---- native Android PiP (task-20, web/android/PIP_NOTES.md) -----------
  // The mobile APK injects window.VFPipNative; browsers, the TV flavor and
  // API < 26 devices never do, so every access below is optional-chained and
  // a no-op there. No new syntax/API floor: the build target lowers the
  // optional chaining, and addEventListener / visibilitychange / pagehide /
  // CustomEvent.detail are all far below the Chrome 66 player floor.
  const [pipActive, setPipActive] = useState(false);

  // Arm/disarm the native "playback is live" flag — the only thing that
  // lets the Home button auto-shrink the app into the floating PiP window.
  const setPipPlaybackActive = useCallback((active) => {
    try { window.VFPipNative?.setPlaybackActive(Boolean(active)); } catch (e) {}
  }, []);

  // The flag must never outlive the player: closing it without a
  // pause/end/error first would leave the native side armed, and the next
  // Home press would wrongly shrink a non-playing app.
  useEffect(() => () => { setPipPlaybackActive(false); }, [setPipPlaybackActive]);

  // The system PiP transition arrives as a native CustomEvent on the
  // WebView. Entering: strip the non-video chrome (bars, transport, menus,
  // modal, transients) so the 16:9 floating window is pure video. Leaving:
  // bring the chrome back — triggerShowControls re-arms the auto-hide.
  useEffect(() => {
    const handlePipChange = (e) => {
      const inPip = Boolean(e && e.detail);
      setPipActive(inPip);
      if (inPip) {
        setShowControls(false);
        closeAllMenus();
        setShowOnlineSubModal(false);
        setGestureHUD(null);
        setViewToast(null);
        setSeekHint(null);
      } else {
        triggerShowControls();
      }
    };
    window.addEventListener('vf-pip-change', handlePipChange);
    return () => window.removeEventListener('vf-pip-change', handlePipChange);
  }, [closeAllMenus, triggerShowControls]);

  // Playback control actions
  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      const isStalePause = pauseTimestampRef.current > 0 && (Date.now() - pauseTimestampRef.current > 20000);
      pauseTimestampRef.current = 0;

      // If the stream dropped, disconnected or errored while paused, recover cleanly
      if (isStalePause || video.error || video.readyState === 0 || video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) {
        if (recoverAndPlayRef.current) {
          recoverAndPlayRef.current(video.currentTime || currentTime);
          return;
        }
      }
      video.play().then(() => {
        setIsPlaying(true);
        setStreamError(null);
      }).catch((err) => {
        console.warn('[Player] play() failed after pause, initiating recovery:', err);
        if (recoverAndPlayRef.current) {
          recoverAndPlayRef.current(video.currentTime || currentTime);
        }
      });
    } else {
      video.pause();
      pauseTimestampRef.current = Date.now();
      setIsPlaying(false);
    }
  }, [currentTime]);

  // Seek to an absolute movie-time. If the target is within the region the
  // current stream already covers, seek in place; otherwise restart the
  // transcode from that point (via streamStart -> ?start=) so playback lands
  // exactly where the user picked instead of clamping to the buffered end.
  const seekToAbsolute = useCallback((target) => {
    const video = videoRef.current;
    const maxDur = (movieDetails?.duration && movieDetails.duration > 60)
      ? movieDetails.duration
      : (media.duration && media.duration > 60)
      ? media.duration
      : duration || 100;
    const clamped = Math.max(0, Math.min(target, maxDur));

    if (!video) {
      setStreamStart(clamped);
      setCurrentTime(clamped);
      return;
    }

    const rel = clamped - streamStartRef.current;
    let seekableEnd = 0;
    try {
      if (video.seekable && video.seekable.length > 0) {
        seekableEnd = video.seekable.end(video.seekable.length - 1);
      }
    } catch (e) {}

    if (rel >= 0 && rel <= seekableEnd + 0.5) {
      video.currentTime = rel;
      setCurrentTime(clamped);
    } else {
      setLoading(true);
      setStreamStart(clamped);
      setCurrentTime(clamped);
    }
  }, [duration, media.duration, movieDetails]);

  const seekBy = useCallback((seconds) => {
    const video = videoRef.current;
    const base = streamStartRef.current + (video?.currentTime || 0);
    seekToAbsolute(base + seconds);
  }, [seekToAbsolute]);

  // Scrubbing: the head follows the finger, the stream is only re-pointed
  // once the gesture ends (one seek, not a seek per pixel).
  const handleScrubInput = useCallback((e) => {
    setScrubTime(parseFloat(e.target.value));
  }, []);

  const commitScrub = useCallback(() => {
    if (scrubTime == null) return;
    seekToAbsolute(scrubTime);
    setScrubTime(null);
    triggerShowControls();
  }, [scrubTime, seekToAbsolute, triggerShowControls]);

  const updateBuffered = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    let end = 0;
    try {
      if (!v.buffered || v.buffered.length === 0) return;
      const t = v.currentTime || 0;
      for (let i = 0; i < v.buffered.length; i++) {
        const s = v.buffered.start(i);
        const e = v.buffered.end(i);
        if (t >= s - 0.5 && t <= e) { end = e; break; }
        if (e > end) end = e;
      }
    } catch (e) {
      return;
    }
    setBufferedTime(streamStartRef.current + end);
  }, []);

  const adjustVolume = useCallback((delta) => {
    const video = videoRef.current;
    if (!video) return;
    const newVol = Math.max(0, Math.min(1, volume + delta));
    video.volume = newVol;
    setVolume(newVol);
    setIsMuted(newVol === 0);
    setGestureHUD({ type: 'volume', value: Math.round(newVol * 100) });
    setTimeout(() => setGestureHUD(null), 1000);
  }, [volume]);

  const toggleMute = useCallback((e) => {
    if (e) e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;

    const currentMuted = video.muted || isMuted || (volume === 0);
    const nextMuted = !currentMuted;

    video.muted = nextMuted;
    setIsMuted(nextMuted);

    if (!nextMuted) {
      const targetVol = volume > 0 ? volume : 1.0;
      video.volume = targetVol;
      setVolume(targetVol);
      setGestureHUD({ type: 'volume', value: Math.round(targetVol * 100) });
      setViewToast(`Sound On (${Math.round(targetVol * 100)}%)`);
    } else {
      setGestureHUD({ type: 'volume', value: 0 });
      setViewToast('Sound Muted');
    }

    setTimeout(() => {
      setGestureHUD(null);
      setViewToast(null);
    }, 1200);
  }, [isMuted, volume]);

  const handleSpeedChange = useCallback((speed) => {
    const video = videoRef.current;
    if (video) {
      video.playbackRate = speed;
      setPlaybackSpeed(speed);
      setShowSpeedMenu(false);
      flashSleepToast(speed === 1.0 ? 'Speed: Normal (1.0x)' : `Speed: ${speed}x`);
    }
    restoreMenuTriggerFocus();
    triggerShowControls();
  }, [flashSleepToast, restoreMenuTriggerFocus, triggerShowControls]);

  // Portrait size control: the stored `viewMode` belongs to landscape (writing
  // it from portrait would change what landscape opens with next time), so a
  // tap while portrait records a session-scoped override instead. Portrait
  // cycles cinematic (fit width + ambient) -> crop-to-fill -> letterbox.
  const choosePortraitViewMode = useCallback((mode) => {
    setPortraitViewOverride(mode);
    const found = PORTRAIT_VIEW_MODES.find(m => m.id === mode);
    setViewToast(found ? found.label : mode);
    setTimeout(() => setViewToast(null), 1400);
    triggerShowControls();
  }, [triggerShowControls]);

  const handleViewModeChange = useCallback((mode) => {
    setViewMode(mode);
    try {
      localStorage.setItem('vikyflix_view_mode', mode);
    } catch (e) {}
    setShowViewMenu(false);
    const found = VIEW_MODES.find(m => m.id === mode);
    setViewToast(found ? found.label : mode);
    setTimeout(() => setViewToast(null), 1400);
    triggerShowControls();
  }, [triggerShowControls]);

  const toggleViewModeFitFill = useCallback(() => {
    if (isPortrait) {
      // The classic double-tap shortcut toggles the two main portrait views:
      // full-frame cinematic <-> the explicit full-bleed crop.
      choosePortraitViewMode(effectiveViewMode === 'cover' ? 'cinematic' : 'cover');
      return;
    }
    const nextMode = viewMode === 'cover' ? 'contain' : 'cover';
    handleViewModeChange(nextMode);
  }, [isPortrait, effectiveViewMode, choosePortraitViewMode, viewMode, handleViewModeChange]);

  const cycleViewMode = useCallback(() => {
    if (isPortrait) {
      const ids = PORTRAIT_VIEW_MODES.map(m => m.id);
      const currIdx = ids.indexOf(effectiveViewMode);
      const nextIdx = (currIdx + 1) % ids.length;
      choosePortraitViewMode(ids[nextIdx < 0 ? 0 : nextIdx]);
      return;
    }
    const ids = VIEW_MODES.map(m => m.id);
    const currIdx = ids.indexOf(viewMode);
    const nextIdx = (currIdx + 1) % ids.length;
    handleViewModeChange(ids[nextIdx]);
  }, [isPortrait, effectiveViewMode, choosePortraitViewMode, viewMode, handleViewModeChange]);

  const handleQualityChange = useCallback((q) => {
    if (q === selectedQuality) {
      setShowQualityMenu(false);
      restoreMenuTriggerFocus();
      return;
    }
    // Preserve the playback position across the reload (same mechanism the
    // audio-edition swap uses) — both local and online streams — and pause
    // immediately so the old stream stops competing for tunnel bandwidth.
    const v = videoRef.current;
    if (v && v.currentTime > 0) {
      audioResumeRef.current = v.currentTime;
    }
    if (v) {
      try { v.pause(); } catch (e) {}
    }
    setSelectedQuality(q);
    setShowQualityMenu(false);
    restoreMenuTriggerFocus();
    const pool = isOnlineMovieRef.current ? ONLINE_QUALITY_OPTIONS : QUALITY_OPTIONS;
    const found = pool.find(item => item.id === q);
    flashSleepToast(found ? `Quality: ${found.label}` : q);
  }, [selectedQuality, flashSleepToast, restoreMenuTriggerFocus]);

  // Fullscreen Handler - Guaranteed 1-Click Toggle
  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const isCurrentlyFullscreen = !!(
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement
    );

    if (!isCurrentlyFullscreen) {
      try {
        if (window.AndroidFullscreen?.enterImmersive) {
          window.AndroidFullscreen.enterImmersive();
        }
      } catch (e) {}
      try {
        if (container.requestFullscreen) container.requestFullscreen().catch(() => {});
        else if (container.webkitRequestFullscreen) container.webkitRequestFullscreen();
      } catch (e) {}
      (async () => {
        try {
          await ScreenOrientation.lock({ type: 'landscape' });
        } catch (e) {
          try {
            if (window.screen?.orientation?.lock) {
              window.screen.orientation.lock('landscape').catch(() => {});
            }
          } catch (e2) {}
        }
      })();
      setIsFullscreen(true);
    } else {
      try {
        if (window.AndroidFullscreen?.exitImmersive) {
          window.AndroidFullscreen.exitImmersive();
        }
      } catch (e) {}
      try {
        if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } catch (e) {}
      // Leaving the fullscreen-immersive shell: release the orientation
      // lock (the enter path above may have set one) and follow the device
      // again — no forced rotation.
      (async () => {
        try {
          await ScreenOrientation.unlock().catch(() => {});
        } catch (e) {}
      })();
      try {
        if (window.screen?.orientation?.unlock) {
          window.screen.orientation.unlock();
        }
      } catch (e) {}
      setIsFullscreen(false);
    }
  }, []);

  // Fetch full details if tracks not present (local library items only —
  // MovieBox online items have no /api/movies/:id record)
  useEffect(() => {
    const isOnlineMovie = media.source === 'MovieBox' || String(media.id || '').startsWith('mb_');
    if (!isOnlineMovie && (!media.tracks || !media.duration)) {
      fetch(`${API_BASE}/api/movies/${media.id}`)
        .then(r => r.json())
        .then(data => {
          if (data.movie) {
            setMovieDetails(data.movie);
            if (data.movie.duration) {
              setDuration(prev => prev || data.movie.duration);
            }
          }
        })
        .catch(() => {});
    }
  }, [media.id, media.tracks, media.duration]);

  // Clean stream URL
  const getStreamUrl = useCallback(() => {
    // MovieBox online items:
    const isOnline = media.source === 'MovieBox' || String(media.id || '').startsWith('mb_');
    if (isOnline) {
      const qs = new URLSearchParams();
      const versions = media.audioVersions || [];
      let targetSubjectId = media.subjectId || String(media.id || '').replace(/^mb_/, '');
      let targetDetailPath = media.detailPath || '';

      if (selectedAudioIndex !== null && versions[selectedAudioIndex]) {
        targetSubjectId = versions[selectedAudioIndex].subjectId;
        if (versions[selectedAudioIndex].detailPath) {
          targetDetailPath = versions[selectedAudioIndex].detailPath;
        }
        qs.set('audio', versions[selectedAudioIndex].subjectId);
      }
      if (isSeriesShow && activeSeasonNumber != null && activeEpisodeNumber != null) {
        qs.set('se', String(activeSeasonNumber));
        qs.set('ep', String(activeEpisodeNumber));
      }
      if (['360', '480', '720', '1080'].includes(selectedQuality)) {
        qs.set('res', selectedQuality);
      }

      // 1. Android APK: Stremio Method (Direct in-app streaming server on 127.0.0.1)
      // Resolves upstream and pipes chunks directly on the phone's residential connection
      // Zero home PC bandwidth, zero disk writes, 24/7 global playback
      if (window.AndroidStreamBridge?.getPort) {
        try {
          const localPort = window.AndroidStreamBridge.getPort();
          if (localPort > 0) {
            const localQs = new URLSearchParams();
            localQs.set('subjectId', targetSubjectId);
            if (targetDetailPath) localQs.set('detailPath', targetDetailPath);
            if (isSeriesShow && activeSeasonNumber != null && activeEpisodeNumber != null) {
              localQs.set('se', String(activeSeasonNumber));
              localQs.set('ep', String(activeEpisodeNumber));
            }
            if (['360', '480', '720', '1080'].includes(selectedQuality)) {
              localQs.set('res', selectedQuality);
            }
            return `http://127.0.0.1:${localPort}/play?${localQs.toString()}`;
          }
        } catch (e) {
          console.warn('[Stremio] Native stream fallback:', e);
        }
      }

      // 2. Fallback for Desktop Web / Browser (routes through PC proxy)
      const q = qs.toString();
      return `${API_BASE}/api/moviebox/stream/${media.id}${q ? `?${q}` : ''}`;
    }

    if (media.videoUrl) return media.videoUrl;

    const params = new URLSearchParams();
    if (selectedAudioIndex !== null) params.append('audioIndex', selectedAudioIndex);
    if (selectedQuality !== 'auto') params.append('quality', selectedQuality);
    if (streamStart > 0) params.append('start', Math.floor(streamStart));

    const qs = params.toString();
    return `${API_BASE}/api/stream/${media.id}/index.m3u8${qs ? `?${qs}` : ''}`;
  }, [media.id, media.videoUrl, media.source, media.subjectId, media.detailPath, media.audioVersions, activeSeasonNumber, activeEpisodeNumber, selectedAudioIndex, selectedQuality, streamStart]);

  const streamUrl = getStreamUrl();

  const recoverAndPlay = useCallback((resumeTime) => {
    const video = videoRef.current;
    if (!video) return;
    setLoading(true);
    setStreamError(null);
    const targetTime = resumeTime !== undefined ? resumeTime : (video.currentTime || currentTime || 0);

    const isDirectMp4 = streamUrl.endsWith('.mp4') || streamUrl.includes('.mp4?') || !streamUrl.includes('.m3u8');
    if (isDirectMp4) {
      const freshUrl = streamUrl + (streamUrl.includes('?') ? '&' : '?') + 'r=' + Date.now();
      try {
        video.pause();
      } catch (e) {}

      let recovered = false;
      let startTimer = null;
      const onReady = () => {
        if (recovered) return;
        recovered = true;

        let started = false;
        const startPlayback = () => {
          if (started) return;
          started = true;
          if (startTimer) { clearTimeout(startTimer); startTimer = null; }
          video.play().then(() => {
            setIsPlaying(true);
            setLoading(false);
            setStreamError(null);
          }).catch((err) => {
            console.warn('[Player] Play after recovery failed, retrying muted:', err);
            video.muted = true;
            setIsMuted(true);
            video.play().then(() => {
              setIsPlaying(true);
              setLoading(false);
              setStreamError(null);
            }).catch(() => setLoading(false));
          });
        };

        if (targetTime > 0) {
          try {
            video.currentTime = targetTime;
          } catch (e) {}
          video.addEventListener('seeked', startPlayback, { once: true });
          startTimer = setTimeout(startPlayback, 1000);
        } else {
          startPlayback();
        }
      };

      video.addEventListener('loadedmetadata', onReady, { once: true });
      video.src = freshUrl;
      video.load();
    } else if (hlsRef.current) {
      const hls = hlsRef.current;
      hls.stopLoad();
      hls.loadSource(streamUrl);
      hls.startLoad(targetTime > 0 ? targetTime : -1);

      const onManifest = () => {
        const startPlayback = () => {
          video.play().then(() => {
            setIsPlaying(true);
            setLoading(false);
            setStreamError(null);
          }).catch(() => {
            video.muted = true;
            setIsMuted(true);
            video.play().then(() => {
              setIsPlaying(true);
              setLoading(false);
              setStreamError(null);
            }).catch(() => setLoading(false));
          });
        };

        if (targetTime > 0) {
          try {
            video.currentTime = targetTime;
          } catch (e) {}
          video.addEventListener('seeked', startPlayback, { once: true });
          setTimeout(startPlayback, 1000);
        } else {
          startPlayback();
        }
      };
      hls.once(Hls.Events.MANIFEST_PARSED, onManifest);
    }
  }, [streamUrl, currentTime]);

  useEffect(() => {
    recoverAndPlayRef.current = recoverAndPlay;
  }, [recoverAndPlay]);

  // Surface failures instead of spinning forever: if no data has arrived
  // after 40s, show the error overlay (Retry / Close).
  useEffect(() => {
    setStreamError(null);
    const t = setTimeout(() => {
      if (titleUnavailableRef.current) return; // ERR-5 fallback owns the screen
      const v = videoRef.current;
      if (!v || v.readyState === 0) {
        setStreamError('Connection is taking too long. The stream may be busy right now.');
      }
    }, 40000);
    return () => clearTimeout(t);
  }, [streamUrl]);

  // ERR-5: put the player into the friendly unavailable state — once per id.
  // Prunes Continue Watching (best-effort) so the dead id stops resurfacing.
  const markTitleUnavailable = useCallback((id) => {
    if (titleUnavailableRef.current) return;
    titleUnavailableRef.current = true;
    if (id) unresolvableIds.add(id);
    removeFromWatchHistory(id);
    probeVerdictRef.current = 'unresolvable';
    setTitleUnavailable(true);
    setLoading(false);
    setStreamError(null);
  }, []);

  // ERR-5: one HEAD probe against the resolve endpoint BEFORE handing the URL
  // to <video>. The proxy answers 404 {"error":"Title not found"} for dead
  // ids and 404 "Stream not available / no playable stream (checked
  // recently)" for unresolvable ones; busy hosts answer 502/504 (retryable —
  // keep the normal error flow). A probe that cannot be read at all
  // (native bridge, CORS-hidden status) is inconclusive: the <video>
  // code-4-after-load guard below takes over instead. Never throws.
  // Bounded probe helper: AbortController + setTimeout (Chrome 66+, already
  // in the player's compat floor) instead of AbortSignal.timeout (Chrome 103+
  // — it pushed the player chunk above the old-TV WebView target and failed
  // qa/tools/compat-scan.mjs). clearTimeout always runs; abort after resolve
  // is a no-op.
  const probeFetch = useCallback(async (url) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => { try { ctl.abort(); } catch (e) {} }, 3000);
    try {
      return await fetch(url, { method: 'HEAD', cache: 'no-store', signal: ctl.signal });
    } finally {
      clearTimeout(timer);
    }
  }, []);

  const probeStreamResolve = useCallback(async (url) => {
    try {
      // A stalled network must never hold the play gate open — timeout
      // = inconclusive = playback proceeds (the <video> code-4 guard
      // still catches dead titles).
      const res = await probeFetch(url);
      if (res.ok || res.status === 206 || res.status === 416) return 'ok';
      if (res.status === 404) {
        // Max 1 retry per id: the cache-buster makes the proxy drop its
        // "checked recently" negative cache and re-resolve once.
        if (mediaId && !retriedOnceIds.has(mediaId)) {
          retriedOnceIds.add(mediaId);
          const bustUrl = url + (url.includes('?') ? '&' : '?') + 'r=' + Date.now();
          const res2 = await probeFetch(bustUrl);
          if (res2.ok || res2.status === 206 || res2.status === 416) return 'ok';
        }
        return 'unresolvable';
      }
      return 'retryable';
    } catch (e) {
      return 'inconclusive';
    }
  }, [mediaId, probeFetch]);

  // ERR-5 resolve gate (MUST stay declared before the player-init effect so
  // the gate closes synchronously before init runs in the same commit).
  // Online (MovieBox) titles get one HEAD probe against the resolve endpoint
  // per stream URL: 404 ("Title not found" / "no playable stream" / "checked
  // recently") → friendly unavailable state; busy (5xx) or unreadable
  // (native bridge / CORS) → gate opens and playback proceeds as before.
  // Playable titles gain only one fast HEAD round-trip before load.
  useEffect(() => {
    if (!isOnlineTitle) {
      resolveGateOpenRef.current = true;
      return;
    }

    let dead = false;
    resolveGateOpenRef.current = false;
    probeVerdictRef.current = null;
    everHadDataRef.current = false;
    autoRecoverCountRef.current = 0;

    if (mediaId && unresolvableIds.has(mediaId)) {
      // Already gave up on this id this page session: no network, no retries.
      markTitleUnavailable(mediaId);
      return;
    }

    (async () => {
      const verdict = await probeStreamResolve(streamUrl);
      if (dead) return;
      probeVerdictRef.current = verdict;
      if (verdict === 'unresolvable') {
        reportPlayerError({ kind: 'title_unavailable', code: 'resolve_404', mediaId });
        markTitleUnavailable(mediaId);
        return;
      }
      if (verdict === 'ok' && mediaId) retriedOnceIds.delete(mediaId);
      resolveGateOpenRef.current = true;
      setResolveGateTick(t => t + 1); // re-run the init effect, gate now open
    })();

    return () => { dead = true; };
  }, [streamUrl, isOnlineTitle, mediaId, probeStreamResolve, markTitleUnavailable]);

  // Initialize HLS Player or Native MP4 Stream.
  // ERR-5: online titles wait for the resolve gate above before touching the
  // <video> element; everything below is the original init path, unchanged.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (titleUnavailableRef.current) return;
    if (isOnlineTitle && !resolveGateOpenRef.current) return;

    setLoading(true);

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const isDirectMp4 = streamUrl.endsWith('.mp4') || streamUrl.includes('.mp4?') || !streamUrl.includes('.m3u8');

    if (isDirectMp4) {
      let active = true;
      let startTimer = null;
      const onReadyClear = () => { if (active) setLoading(false); };
      video.src = streamUrl;
      const onNativeReady = () => {
        if (!active) return;
        setLoading(false);
        const resumePos = audioResumeRef.current != null
          ? audioResumeRef.current
          : (initialResumeRef.current > 0 ? initialResumeRef.current : 0);
        audioResumeRef.current = null;
        initialResumeRef.current = 0;

        let started = false;
        const startPlayback = () => {
          if (!active || started) return;
          started = true;
          if (startTimer) { clearTimeout(startTimer); startTimer = null; }
          video.play().then(() => {
            if (!active) return;
            setIsPlaying(true);
            setLoading(false);
            setStreamError(null);
          }).catch(() => {
            if (!active) return;
            video.muted = true;
            setIsMuted(true);
            video.play().then(() => {
              if (!active) return;
              setIsPlaying(true);
              setLoading(false);
            }).catch(() => {});
          });
        };

        if (resumePos > 0) {
          try {
            video.currentTime = resumePos;
            setCurrentTime(resumePos);
          } catch (e) {}
          video.addEventListener('seeked', startPlayback, { once: true });
          startTimer = setTimeout(startPlayback, 1000);
        } else {
          startPlayback();
        }
      };
      video.addEventListener('loadedmetadata', onNativeReady, { once: true });
      video.addEventListener('canplay', onReadyClear);
      video.addEventListener('loadeddata', onReadyClear);
      return () => {
        active = false;
        if (startTimer) { clearTimeout(startTimer); startTimer = null; }
        video.removeEventListener('loadedmetadata', onNativeReady);
        video.removeEventListener('canplay', onReadyClear);
        video.removeEventListener('loadeddata', onReadyClear);
      };
    } else if (Hls.isSupported()) {
      const resumePos = initialResumeRef.current > 0 ? initialResumeRef.current : -1;
      const hls = new Hls({
        enableWorker: true,
        startPosition: resumePos,
        lowLatencyMode: false,
        backBufferLength: 60,
        maxBufferLength: 60,
        maxMaxBufferLength: 180,
        maxBufferSize: 80 * 1000 * 1000,
        maxBufferHole: 0.5,
        highBufferWatchdogPeriod: 2,
        nudgeMaxRetry: 10,
        nudgeOffset: 0.1,
        manifestLoadingTimeOut: 25000,
        manifestLoadingMaxRetry: 10,
        manifestLoadingRetryDelay: 500,
        levelLoadingTimeOut: 25000,
        levelLoadingMaxRetry: 10,
        fragLoadingTimeOut: 30000,
        fragLoadingMaxRetry: 10,
        fragLoadingRetryDelay: 500
      });
      hlsRef.current = hls;

      hls.loadSource(streamUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setLoading(false);
        const targetResume = initialResumeRef.current;
        initialResumeRef.current = 0;

        const startPlayback = () => {
          video.play().then(() => {
            setIsPlaying(true);
            setLoading(false);
            setStreamError(null);
          }).catch(() => {
            video.muted = true;
            setIsMuted(true);
            video.play().catch(() => {});
          });
        };

        if (targetResume > 0) {
          try {
            video.currentTime = targetResume;
            setCurrentTime(targetResume);
          } catch (e) {}
          video.addEventListener('seeked', startPlayback, { once: true });
          setTimeout(startPlayback, 1000);
        } else {
          startPlayback();
        }
      });

      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        setLoading(false);
      });

      hls.on(Hls.Events.ERROR, (event, data) => {
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              console.warn('[HLS] Network error, auto-recovering...', data.details);
              hls.startLoad();
              break;
            case Hls.ErrorTypes.MEDIA_ERROR:
              console.warn('[HLS] Media error, auto-recovering...', data.details);
              hls.recoverMediaError();
              break;
            default:
              console.warn('[HLS] Fatal error, restarting stream...', data.details);
              reportPlayerError({ kind: 'hls_fatal', code: data.details, detail: data.type, mediaId: media && media.id });
              hls.destroy();
              break;
          }
        } else if (data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR) {
          // If video buffer momentarily stalls, gently nudge playback to continue
          if (video && !video.paused && video.readyState >= 2) {
            video.play().catch(() => {});
          }
        }
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = streamUrl;
      const onNativeReady = () => {
        setLoading(false);
        const resumePos = audioResumeRef.current != null
          ? audioResumeRef.current
          : (initialResumeRef.current > 0 ? initialResumeRef.current : 0);
        audioResumeRef.current = null;
        initialResumeRef.current = 0;

        const startPlayback = () => {
          video.play().then(() => {
            setIsPlaying(true);
            setLoading(false);
            setStreamError(null);
          }).catch(() => {
            video.muted = true;
            setIsMuted(true);
            video.play().catch(() => {});
          });
        };

        if (resumePos > 0) {
          try {
            video.currentTime = resumePos;
            setCurrentTime(resumePos);
          } catch (e) {}
          video.addEventListener('seeked', startPlayback, { once: true });
          setTimeout(startPlayback, 1000);
        } else {
          startPlayback();
        }
      };
      video.addEventListener('loadedmetadata', onNativeReady, { once: true });
      video.addEventListener('canplay', () => setLoading(false));
      video.addEventListener('loadeddata', () => setLoading(false));
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
    // resolveGateTick: re-run once the ERR-5 resolve gate opens (probe passed)
  }, [streamUrl, resolveGateTick]);

  // Generate stable session id for this player instance
  const sessionIdRef = useRef(`session_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`);

  // On unmount / close player: Immediately tell server to terminate background FFmpeg transcode
  useEffect(() => {
    return () => {
      if (media?.id) {
        if (navigator.sendBeacon) {
          navigator.sendBeacon(`${API_BASE}/api/stream/${media.id}/stop?sessionId=${sessionIdRef.current}`);
        } else {
          fetch(`${API_BASE}/api/stream/${media.id}/stop?sessionId=${sessionIdRef.current}`).catch(() => {});
        }
      }
    };
  }, [media?.id]);

  // Save watch progress to localStorage for Continue Watching shelf
  useEffect(() => {
    if (!media?.id || !currentTime || currentTime < 10) return;
    try {
      const stored = JSON.parse(localStorage.getItem('vickyflix_watch_progress') || '{}');
      const totalDur = movieDetails?.duration || media?.duration || duration || 1;
      if (currentTime / totalDur > 0.95) {
        delete stored[media.id];
      } else {
        stored[media.id] = {
          movieId: media.id,
          subjectId: media.subjectId,
          detailPath: media.detailPath || movieDetails?.detailPath || null,
          movieTitle: movieDetails?.title || media.title,
          poster: media.poster || movieDetails?.poster,
          isSeries: Boolean(isSeriesShow),
          seasonNumber: isSeriesShow ? activeSeasonNumber : null,
          episodeNumber: isSeriesShow ? activeEpisodeNumber : null,
          currentTime: Math.floor(currentTime),
          duration: Math.floor(totalDur),
          lastWatched: Date.now()
        };
      }
      localStorage.setItem('vickyflix_watch_progress', JSON.stringify(stored));
    } catch (e) {}
  }, [media?.id, Math.floor(currentTime / 5), duration, movieDetails?.duration, media?.duration, activeSeasonNumber, activeEpisodeNumber, isSeriesShow]);

  // Synchronize auto-hide timer on play
  useEffect(() => {
    if (isPlaying && !showOnlineSubModal) {
      triggerShowControls();
    }
  }, [isPlaying, showOnlineSubModal, triggerShowControls]);

  // Timers are cleared when the player goes away.
  useEffect(() => {
    return () => {
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      if (hudTimeoutRef.current) clearTimeout(hudTimeoutRef.current);
      // Feature 2 — the sleep-timer toast owns its own timeout; clear it too so
      // closing the player can never leave a timer behind.
      if (sleepToastTimeoutRef.current) clearTimeout(sleepToastTimeoutRef.current);
    };
  }, []);

  // Single tap toggles the chrome. Shared by mouse clicks and the delayed
  // touch path (a second tap inside the window becomes a seek instead).
  const applyToggleControls = useCallback(() => {
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    setShowControls((prev) => {
      const nextState = !prev;
      if (!nextState) {
        closeAllMenus();
      }
      return nextState;
    });
    setTimeout(() => {
      setShowControls((current) => {
        if (current) {
          if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
          controlsTimeoutRef.current = setTimeout(() => {
            if (isPlayingRef.current && !showModalRef.current && !menusOpenRef.current) {
              setShowControls(false);
              closeAllMenus();
            }
          }, 4000);
        }
        return current;
      });
    }, 40);
  }, [closeAllMenus]);

  // Toggle controls on single tap/click
  const handleToggleControls = (e) => {
    if (Date.now() < ignoreClickUntilRef.current) {
      return;
    }

    if (isHolding2xRef.current) return;

    // Mini window: any tap re-maximizes. The close / expand buttons stop
    // propagation, so they never route through here.
    if (miniActiveRef.current) {
      if (onMinimizeRequest) onMinimizeRequest(false);
      return;
    }

    if (
      e.target.closest('.player-top-bar') ||
      e.target.closest('.player-bottom-bar') ||
      e.target.closest('button') ||
      e.target.closest('input') ||
      e.target.closest('.floating-menu') ||
      e.target.closest('.online-sub-modal-card') ||
      e.target.closest('.gesture-hud-card') ||
      e.target.closest('.unmute-banner-pill') ||
      e.target.closest('.center-transport-overlay') ||
      e.target.closest('.ply-upnext-card')
    ) {
      return;
    }

    applyToggleControls();
  };

  // Mouse handlers for desktop click-and-hold 2x speed
  const handleMouseDown = (e) => {
    if (miniActiveRef.current) return;

    if (
      e.target.closest('.player-top-bar') ||
      e.target.closest('.player-bottom-bar') ||
      e.target.closest('button') ||
      e.target.closest('input') ||
      e.target.closest('.floating-menu') ||
      e.target.closest('.online-sub-modal-card') ||
      e.target.closest('.unmute-banner-pill') ||
      e.target.closest('.center-transport-overlay') ||
      e.target.closest('.ply-upnext-card')
    ) {
      return;
    }
    startLongPress2x();
  };

  const handleMouseUp = () => {
    if (miniActiveRef.current) return;
    endLongPress2x();
  };

  // Touch Gestures: Long Press 2X Speed, Left Thumb Brightness, Right Thumb Volume
  const handleTouchStart = (e) => {
    lastTouchTimeRef.current = Date.now();
    // Mini window: taps are click-driven (handleToggleControls maximizes);
    // the surface gesture vocabulary is suspended while minimized.
    if (miniActiveRef.current) return;
    const touch = e.touches[0];
    if (!touch || !containerRef.current || showOnlineSubModal) return;

    if (
      e.target.closest('.player-top-bar') ||
      e.target.closest('.player-bottom-bar') ||
      e.target.closest('button') ||
      e.target.closest('input') ||
      e.target.closest('.floating-menu') ||
      e.target.closest('.online-sub-modal-card') ||
      e.target.closest('.unmute-banner-pill') ||
      e.target.closest('.center-transport-overlay') ||
      e.target.closest('.ply-upnext-card')
    ) {
      touchStartRef.current.isGestureActive = false;
      return;
    }

    startLongPress2x();

    const rect = containerRef.current.getBoundingClientRect();
    const x = touch.clientX - rect.left;
    const y = touch.clientY - rect.top;
    const isLeftHalf = x < rect.width / 2;

    touchStartRef.current = {
      x,
      y,
      time: Date.now(),
      isGestureActive: true,
      hasMoved: false,
      isBrightness: isLeftHalf,
      isVolume: !isLeftHalf,
      startVal: isLeftHalf ? brightness : (videoRef.current?.volume ?? volume)
    };
  };

  const handleTouchMove = (e) => {
    lastTouchTimeRef.current = Date.now();
    const touch = e.touches[0];
    if (miniActiveRef.current) return;
    if (!touch || !containerRef.current || showOnlineSubModal || !touchStartRef.current?.isGestureActive) return;

    const rect = containerRef.current.getBoundingClientRect();
    const currentY = touch.clientY - rect.top;
    const deltaX = touch.clientX - rect.left - touchStartRef.current.x;
    const deltaY = touchStartRef.current.y - currentY;
    const sensitivity = rect.height * 0.75;

    // If movement is detected, cancel 2X long-press timer
    if (Math.abs(deltaY) > 15 || Math.abs(deltaX) > 15) {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    }

    // ---- Swipe-down → miniplayer ---------------------------------------
    // A fast, predominantly vertical downward flick minimizes. Disambiguated
    // from everything else on this surface:
    //  - the timeline scrub never reaches here (it starts on
    //    .player-bottom-bar and touch-start already refused the gesture);
    //  - the 2x long-press is cancelled by any 15px movement and blocked
    //    outright while isHolding2x is engaged;
    //  - the brightness/volume drags are SLOW — the velocity claim below
    //    fires before their 25px threshold engages, so a deliberate drag
    //    keeps adjusting and only a genuine flick minimizes.
    if (onMinimizeRequest && !isHolding2xRef.current) {
      const nowMs = Date.now();
      const lastMove = touchStartRef.current.lastMove ||
        { t: touchStartRef.current.time, y: touchStartRef.current.y };
      const downTravel = currentY - touchStartRef.current.y;
      const instantV = (currentY - lastMove.y) / Math.max(1, nowMs - lastMove.t);
      touchStartRef.current.lastMove = { t: nowMs, y: currentY };

      if (
        !touchStartRef.current.isMinimizeSwipe &&
        downTravel > 28 &&
        downTravel > Math.abs(deltaX) * 1.4 &&
        instantV > MINIMIZE_SWIPE_VELOCITY
      ) {
        touchStartRef.current.isMinimizeSwipe = true;
      }

      if (
        touchStartRef.current.isMinimizeSwipe &&
        downTravel > MINIMIZE_SWIPE_PX &&
        downTravel > Math.abs(deltaX) * 1.4
      ) {
        // Swallow the rest of this touch: no HUD, no tap handling on
        // touchend, and no trailing synthetic click toggling the chrome.
        touchStartRef.current.isGestureActive = false;
        touchStartRef.current.hasMoved = true;
        ignoreClickUntilRef.current = Date.now() + 600;
        endLongPress2x();
        onMinimizeRequest(true);
        return;
      }
    }

    // Require deliberate vertical drag for HUD (never while the touch is
    // claimed by the minimize flick above).
    if (
      !touchStartRef.current.isMinimizeSwipe &&
      Math.abs(deltaY) > 25 && Math.abs(deltaY) > Math.abs(deltaX) * 1.3 && !isHolding2xRef.current
    ) {
      touchStartRef.current.hasMoved = true;
      if (touchStartRef.current.isBrightness) {
        const newBright = Math.min(1.5, Math.max(0.2, touchStartRef.current.startVal + (deltaY / sensitivity)));
        setBrightness(newBright);
        setGestureHUD({ type: 'brightness', value: Math.round((newBright / 1.5) * 100) });
      } else if (touchStartRef.current.isVolume) {
        const newVol = Math.min(1, Math.max(0, touchStartRef.current.startVal + (deltaY / sensitivity)));
        if (videoRef.current) {
          videoRef.current.volume = newVol;
          videoRef.current.muted = newVol === 0;
        }
        setVolume(newVol);
        setIsMuted(newVol === 0);
        setGestureHUD({ type: 'volume', value: Math.round(newVol * 100) });
      }
    }
  };

  const handleTouchEnd = (e) => {
    const now = Date.now();
    lastTouchTimeRef.current = now;

    // Mini window: tap-to-maximize is click-driven; zone/seek logic is off.
    if (miniActiveRef.current) return;

    if (gestureHUD) {
      if (hudTimeoutRef.current) clearTimeout(hudTimeoutRef.current);
      hudTimeoutRef.current = setTimeout(() => setGestureHUD(null), 900);
    }

    const wasHolding2x = endLongPress2x();
    if (wasHolding2x) {
      return;
    }

    const touch = e.changedTouches[0];
    if (!touch || !containerRef.current || showOnlineSubModal) return;

    if (
      e.target.closest('.player-top-bar') ||
      e.target.closest('.player-bottom-bar') ||
      e.target.closest('button') ||
      e.target.closest('input') ||
      e.target.closest('.floating-menu') ||
      e.target.closest('.online-sub-modal-card') ||
      e.target.closest('.unmute-banner-pill') ||
      e.target.closest('.center-transport-overlay') ||
      e.target.closest('.ply-upnext-card')
    ) {
      return;
    }

    if (touchStartRef.current?.hasMoved) {
      touchStartRef.current.isGestureActive = false;
      return;
    }

    const rect = containerRef.current.getBoundingClientRect();
    const x = touch.clientX - rect.left;

    const touchDuration = now - (touchStartRef.current?.time || now);
    const touchDistance = Math.abs(touch.clientY - rect.top - (touchStartRef.current?.y || (touch.clientY - rect.top)));

    if (touchDistance > 20) return;

    // Tap zones: the outer thirds seek on a double tap, the middle third is
    // the plain "toggle the chrome" surface.
    const zone = x < rect.width / 3 ? 'left' : (x > (rect.width * 2) / 3 ? 'right' : 'center');
    const last = lastTapRef.current;

    if (zone !== 'center' && last.zone === zone && now - last.time < 320 && touchDuration < 300) {
      // Double tap on the left/right third → jump 10 seconds
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      lastTapRef.current = { time: 0, x: 0, zone: null };
      const delta = zone === 'left' ? -SEEK_STEP : SEEK_STEP;
      seekBy(delta);
      setSeekHint({ zone, delta });
      setTimeout(() => setSeekHint(null), 700);
      triggerShowControls();
      return;
    }

    if (zone === 'center' && last.zone === 'center' && now - last.time < 320 && touchDuration < 300) {
      // Double tap in the center zone → instant toggle between Zoom to Fill (Full Screen) and Fit to Screen
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      lastTapRef.current = { time: 0, x: 0, zone: null };
      toggleViewModeFitFill();
      return;
    }

    ignoreClickUntilRef.current = Date.now() + 600;
    lastTapRef.current = { time: now, x, zone };

    if (tapTimerRef.current) {
      clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
    }

    applyToggleControls();
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Remote/browser Back + Android TV DPAD keyCode normalization:
      // MiTV / Fire TV / webOS (461) / Tizen (10009) often report keyCode 19-23,
      // 66, or 4 with no useful e.key ("Unidentified").
      const kc = e.keyCode;
      const isBackKey = e.key === 'Escape' || e.key === 'Back' || e.key === 'BrowserBack' ||
        e.key === 'GoBack' || kc === 4 || kc === 461 || kc === 10009;

      // Always handle Back for modals/menus before input/modal short-circuit
      if (isBackKey) {
        e.preventDefault();
        e.stopPropagation();
        if (handlePlayerBack()) return;
        onClose();
        return;
      }

      if (e.target.tagName === 'INPUT' || showOnlineSubModal) return;

      let key = (e.key || '').toLowerCase();
      if (key === 'up' || kc === 19) key = 'arrowup';
      else if (key === 'down' || kc === 20) key = 'arrowdown';
      else if (key === 'left' || kc === 21) key = 'arrowleft';
      else if (key === 'right' || kc === 22) key = 'arrowright';
      else if (key === 'ok' || key === 'center' || key === 'select' || kc === 23 || kc === 66) key = 'enter';

      // ---- TV remote 3-state machine (HIDDEN / INITIAL / SETTINGS) --------
      // Hardware TV remotes already have dedicated Volume +/- buttons, so
      // D-pad Up/Down/Left/Right NEVER adjust volume in tv-mode.
      //  - HIDDEN: Up wakes to INITIAL; Down opens controls + focuses Play/Pause;
      //            Left/Right seek ±10s with seek hint; OK toggles Play/Pause.
      //  - INITIAL: Up focuses top quick-actions (Audio/Quality/Speed/Subtitles);
      //             Down focuses Play/Pause; Left/Right seek ±10s; OK toggles Play/Pause.
      //  - SETTINGS (control focused / menu open / error overlay):
      //             Arrows move strictly between visible controls (trapped inside
      //             open menus & error overlays); Back steps back one level.
      if (document.documentElement.classList.contains('tv-mode')) {
        const pr = containerRef.current || document.querySelector('.pro-player-root');
        if (pr) {
          const ae = document.activeElement;
          const errOverlay = pr.querySelector('.player-error-overlay');
          const openMenu = !errOverlay ? tvFindOpenMenu(pr) : null;
          const onControl = !!(ae && ae !== document.body && pr.contains(ae) && ae.closest(TV_CTRL_SEL));
          const tvDir = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key];
          const isOk = key === 'enter' || key === ' ' || key === 'select';

          if (errOverlay) {
            if (tvDir) {
              e.preventDefault();
              if (!errOverlay.contains(ae)) {
                const firstErr = tvFirstControl(pr);
                if (firstErr) firstErr.focus({ preventScroll: true });
              } else {
                const next = tvNextControl(pr, ae, tvDir[0], tvDir[1]);
                if (next) next.focus({ preventScroll: true });
              }
            } else if (isOk) {
              const target = errOverlay.contains(ae) && ae.closest(TV_CTRL_SEL) ? ae : tvFirstControl(pr);
              if (target) {
                const tag = (target.tagName || '').toUpperCase();
                if (target === ae && (tag === 'BUTTON' || tag === 'A') && kc !== 23 && (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar')) return;
                e.preventDefault();
                target.click();
              }
            }
            return;
          }

          if (openMenu) {
            if (tvDir) {
              e.preventDefault();
              triggerShowControls();
              if (!openMenu.contains(ae)) {
                const firstOpt =
                  openMenu.querySelector('.menu-option.selected') ||
                  openMenu.querySelector('.ply-sleep-option.is-selected') ||
                  tvVisibleControls(pr)[0]?.el;
                if (firstOpt) {
                  firstOpt.focus({ preventScroll: true });
                  firstOpt.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
                }
              } else {
                const next = tvNextControl(pr, ae, tvDir[0], tvDir[1]);
                if (next) {
                  next.focus({ preventScroll: true });
                  next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
                }
              }
              return;
            }
            if (isOk) {
              const tag = (ae?.tagName || '').toUpperCase();
              if (openMenu.contains(ae) && (tag === 'BUTTON' || tag === 'A') && kc !== 23 && (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar')) return;
              e.preventDefault();
              const target = openMenu.contains(ae) && ae.closest(TV_CTRL_SEL)
                ? ae
                : (openMenu.querySelector('.menu-option.selected') || tvVisibleControls(pr)[0]?.el);
              if (target) target.click();
              return;
            }
            return;
          }

          if (onControl) {
            if (tvDir) {
              e.preventDefault();
              triggerShowControls();
              const next = tvNextControl(pr, ae, tvDir[0], tvDir[1]);
              if (next) {
                next.focus({ preventScroll: true });
                next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
              }
              return;
            }
            if (isOk) {
              const tag = (ae.tagName || '').toUpperCase();
              if ((tag === 'BUTTON' || tag === 'A') && kc !== 23 && (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar')) return; // native click
              e.preventDefault();
              ae.click();
              return;
            }
            if (key === 'mediaplaypause' || key === 'mediaplay' || key === 'mediapause') {
              e.preventDefault();
              triggerShowControls();
              togglePlay();
              return;
            }
            if (key === 'mediarewind' || key === 'mediafastforward') {
              e.preventDefault();
              const delta = key === 'mediarewind' ? -SEEK_STEP : SEEK_STEP;
              triggerShowControls();
              seekBy(delta);
              flashSeekHint(delta < 0 ? 'left' : 'right', delta);
              return;
            }
            return;
          }

          // HIDDEN or INITIAL (no control focused, no menu open)
          if (key === 'arrowup') {
            e.preventDefault();
            const wasVisible = showControlsRef.current;
            triggerShowControls();
            if (wasVisible) {
              // INITIAL -> SETTINGS: focus top quick-actions bar (Audio/Quality/Speed/Subtitles)
              requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                  const topBtn = tvTopQuickControl(pr);
                  if (topBtn) topBtn.focus({ preventScroll: true });
                });
              });
            }
            return;
          }
          if (key === 'arrowdown') {
            e.preventDefault();
            triggerShowControls();
            // React renders the controls asynchronously — focus after the
            // chrome is actually visible, otherwise tvFirstControl() sees only
            // hidden nodes and focus stays on <body>.
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                const first = tvFirstControl(pr);
                if (first) first.focus({ preventScroll: true });
              });
            });
            return;
          }
          if (key === 'arrowleft' || key === 'mediarewind') {
            e.preventDefault();
            triggerShowControls();
            seekBy(-SEEK_STEP);
            flashSeekHint('left', -SEEK_STEP);
            return;
          }
          if (key === 'arrowright' || key === 'mediafastforward') {
            e.preventDefault();
            triggerShowControls();
            seekBy(SEEK_STEP);
            flashSeekHint('right', SEEK_STEP);
            return;
          }
          if (isOk || key === 'mediaplaypause' || key === 'mediaplay' || key === 'mediapause') {
            e.preventDefault();
            triggerShowControls();
            togglePlay();
            return;
          }
          // Never allow other keys to fall through to volume adjustment on TV.
          return;
        }
      }

      switch (key) {
        case ' ':
        case 'k':
        case 'enter':
        case 'select':
        case 'mediaplaypause':
        case 'mediaplay':
        case 'mediapause':
          e.preventDefault();
          triggerShowControls();
          togglePlay();
          break;
        case 'arrowleft':
        case 'j':
        case 'mediarewind':
          e.preventDefault();
          // Seeking with hidden controls gave no feedback at all — any
          // transport key brings the progress bar back, like every major player.
          triggerShowControls();
          seekBy(-SEEK_STEP);
          break;
        case 'arrowright':
        case 'l':
        case 'mediafastforward':
          e.preventDefault();
          triggerShowControls();
          seekBy(SEEK_STEP);
          break;
        case 'arrowup':
          e.preventDefault();
          triggerShowControls();
          if (!document.documentElement.classList.contains('tv-mode')) adjustVolume(0.1);
          break;
        case 'arrowdown':
          e.preventDefault();
          triggerShowControls();
          if (!document.documentElement.classList.contains('tv-mode')) adjustVolume(-0.1);
          break;
        case 'f':
          e.preventDefault();
          triggerShowControls();
          toggleFullscreen();
          break;
        case 'm':
          e.preventDefault();
          triggerShowControls();
          toggleMute();
          break;
        case 'v':
          e.preventDefault();
          triggerShowControls();
          cycleViewMode();
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePlay, seekBy, adjustVolume, toggleFullscreen, toggleMute, cycleViewMode, onClose, showOnlineSubModal, handlePlayerBack, triggerShowControls, flashSeekHint]);

  // Fullscreen & Orientation Listeners
  useEffect(() => {
    const handleFullscreenChange = () => {
      const isFs = !!(
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.mozFullScreenElement ||
        document.msFullscreenElement ||
        videoRef.current?.webkitDisplayingFullscreen
      );
      setIsFullscreen(isFs);
      triggerShowControls();
    };

    const handleOrientationChange = () => {
      triggerShowControls();
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('mozfullscreenchange', handleFullscreenChange);
    document.addEventListener('MSFullscreenChange', handleFullscreenChange);
    window.addEventListener('resize', handleOrientationChange);
    window.addEventListener('orientationchange', handleOrientationChange);

    if (window.screen?.orientation) {
      window.screen.orientation.addEventListener('change', handleOrientationChange);
    }

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('mozfullscreenchange', handleFullscreenChange);
      document.removeEventListener('MSFullscreenChange', handleFullscreenChange);
      window.removeEventListener('resize', handleOrientationChange);
      window.removeEventListener('orientationchange', handleOrientationChange);

      if (window.screen?.orientation) {
        window.screen.orientation.removeEventListener('change', handleOrientationChange);
      }
    };
  }, [triggerShowControls]);

  // Portrait/landscape tracker for the Reels-style portrait player. matchMedia
  // is exactly the expression player.css uses in its `@media (orientation:
  // portrait)` block, so the JS view-mode decision and the CSS layout can never
  // disagree. Rotating back to landscape clears the portrait-only override —
  // the stored landscape view mode takes over again (unchanged semantics).
  useEffect(() => {
    const mq = typeof window.matchMedia === 'function'
      ? window.matchMedia('(orientation: portrait)')
      : null;
    const sync = () => {
      const portrait = mq ? mq.matches : (window.innerHeight >= window.innerWidth);
      setIsPortrait(prev => (prev === portrait ? prev : portrait));
      if (!portrait) setPortraitViewOverride(null);
    };
    sync();
    window.addEventListener('orientationchange', sync);
    window.addEventListener('resize', sync);
    if (mq) {
      if (mq.addEventListener) mq.addEventListener('change', sync);
      else if (mq.addListener) mq.addListener(sync);
    }
    return () => {
      window.removeEventListener('orientationchange', sync);
      window.removeEventListener('resize', sync);
      if (mq) {
        if (mq.removeEventListener) mq.removeEventListener('change', sync);
        else if (mq.removeListener) mq.removeListener(sync);
      }
    };
  }, []);

  // Portrait popover clamping (owner screenshot 2026-12-11: the quality panel
  // rendered as "UALITY / uto / 080p" — its left ~50px were off-screen).
  // Root cause: the top-bar menus are absolutely anchored to their icon with
  // `right:0`, which is fine for the right-most icons but pushes a 160-200px
  // panel off the LEFT edge when the anchor sits at x=16-140. Once the menu is
  // in the DOM, measure it and clamp its box into the viewport with a 12px
  // safe margin (all four sides), before paint. Runs again on orientation /
  // viewport changes while a menu is open; inline offsets are cleared in
  // landscape so the untouched landscape rules take over again.
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root) return undefined;
    const clear = () => {
      root.querySelectorAll('.floating-menu').forEach((menu) => {
        menu.style.left = '';
        menu.style.right = '';
        menu.style.maxHeight = '';
      });
    };
    if (!isPortrait) {
      clear();
      return undefined;
    }
    const clamp = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 12;
      root.querySelectorAll('.floating-menu').forEach((menu) => {
        const anchor = menu.closest('.menu-anchor');
        if (!anchor) return;
        const a = anchor.getBoundingClientRect();
        const width = menu.offsetWidth;
        const maxLeft = Math.max(margin, vw - margin - width);
        const left = Math.min(Math.max(margin, a.left), maxLeft);
        // left/right are relative to the (position:relative) anchor. Keep the
        // sub-pixel value: rounding here can leave the panel 0.5px outside the
        // 12px margin (measured: right=348.4 on a 360px screen).
        menu.style.right = 'auto';
        menu.style.left = `${left - a.left}px`;
        const top = a.bottom + 12; // matches `top: calc(100% + 12px)`
        const maxHeight = Math.max(120, vh - margin - top);
        if (menu.offsetHeight > maxHeight) menu.style.maxHeight = `${maxHeight}px`;
      });
    };
    clamp();
    // Re-run once after layout/fonts settle (menu entrance animation is
    // transform-only, so offsetWidth/offsetHeight are already final).
    const raf = requestAnimationFrame(clamp);
    window.addEventListener('resize', clamp);
    window.addEventListener('orientationchange', clamp);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', clamp);
      window.removeEventListener('orientationchange', clamp);
    };
  }, [isPortrait, showAudioMenu, showQualityMenu, showSpeedMenu, showSubtitleMenu]);

  // ------------------------------------------------------------------
  // Episode navigation
  // ------------------------------------------------------------------
  // A series episode arrives with season/episode numbers. For online
  // (MovieBox) shows the server's episode map tells us what else exists, so
  // the transport row can step through ?se=&ep=. For local series the same
  // information comes from the library's series tree.
  useEffect(() => {
    if (!movie.episodeNumber || !movie.seasonNumber) return undefined;
    let dead = false;

    if (isOnlineTitle) {
      if (!movie.subjectId) return undefined;

      // Stremio method: native Android fetches seasons directly via local residential proxy
      if (window.AndroidStreamBridge?.getPort) {
        try {
          const localPort = window.AndroidStreamBridge.getPort();
          if (localPort > 0 && movie.detailPath) {
            fetch(`http://127.0.0.1:${localPort}/episodes?detailPath=${encodeURIComponent(movie.detailPath)}`)
              .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
              .then(d => {
                if (dead) return;
                const seasons = (d.seasons || [])
                  .map(s => ({ se: Number(s.se), maxEp: Number(s.maxEp) || 0 }))
                  .filter(s => s.se && s.maxEp > 0)
                  .sort((a, b) => a.se - b.se);
                const list = [];
                seasons.forEach(s => {
                  for (let e = 1; e <= s.maxEp; e++) list.push({ season: s.se, episode: e });
                });
                const idx = list.findIndex(e => e.season === movie.seasonNumber && e.episode === movie.episodeNumber);
                setEpisodeList(list);
                setEpisodeIndex(idx);
              })
              .catch(() => {});
            return () => { dead = true; };
          }
        } catch (e) {
          console.warn('[Stremio] Native episodes fallback:', e);
        }
      }

      fetch(`${API_BASE}/api/moviebox/episodes/${movie.subjectId}`)
        .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then(d => {
          if (dead) return;
          const seasons = (d.seasons || [])
            .map(s => ({ se: Number(s.se), maxEp: Number(s.maxEp) || 0 }))
            .filter(s => s.se && s.maxEp > 0)
            .sort((a, b) => a.se - b.se);
          const list = [];
          seasons.forEach(s => {
            for (let e = 1; e <= s.maxEp; e++) list.push({ season: s.se, episode: e });
          });
          const idx = list.findIndex(e => e.season === movie.seasonNumber && e.episode === movie.episodeNumber);
          setEpisodeList(list);
          setEpisodeIndex(idx);
        })
        .catch(() => {});
      return () => { dead = true; };
    }

    fetch(`${API_BASE}/api/series`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(d => {
        if (dead) return;
        const shows = d.series || [];
        const show = shows.find(s =>
          (s.seasons || []).some(se => (se.episodes || []).some(ep => ep.id === movie.id))
        );
        if (!show) return;
        const list = [];
        (show.seasons || []).forEach(se => {
          (se.episodes || []).forEach(ep => {
            list.push({
              ...ep,
              seasonNumber: se.seasonNumber,
              episodeNumber: ep.episodeNumber,
              seriesTitle: show.title
            });
          });
        });
        const idx = list.findIndex(ep => ep.id === movie.id);
        setEpisodeList(list);
        setEpisodeIndex(idx);
      })
      .catch(() => {});
    return () => { dead = true; };
  }, [movie.id, movie.episodeNumber, movie.seasonNumber, movie.subjectId, isOnlineTitle]);

  const prevEpisode = episodeIndex > 0 ? episodeList[episodeIndex - 1] : null;
  const nextEpisode = (episodeIndex >= 0 && episodeIndex < episodeList.length - 1) ? episodeList[episodeIndex + 1] : null;

  const switchEpisode = useCallback((entry) => {
    if (!entry) return;
    audioResumeRef.current = null;
    setStreamStart(0);
    setCurrentTime(0);
    setBufferedTime(0);
    setScrubTime(null);
    setSelectedAudioIndex(null);
    setActiveSubtitle({ type: 'none', label: 'Off' });
    setDuration(entry.duration || 0);
    setLoading(true);
    if (isOnlineTitle) {
      setOnlineEpisode({ season: entry.season, episode: entry.episode });
      setEpisodeIndex(episodeList.findIndex(e => e.season === entry.season && e.episode === entry.episode));
      setViewToast(`Episode ${entry.episode}`);
    } else {
      setMediaOverride({ ...entry });
      setMovieDetails({ ...entry });
      setEpisodeIndex(episodeList.findIndex(e => e.id === entry.id));
      setViewToast(`Episode ${entry.episodeNumber}`);
    }
    setTimeout(() => setViewToast(null), 1400);
    triggerShowControls();
  }, [episodeList, isOnlineTitle, triggerShowControls]);

const ISO_LANG_MAP = {
  eng: 'English', hin: 'Hindi', tam: 'Tamil', tel: 'Telugu',
  mal: 'Malayalam', kan: 'Kannada', ben: 'Bengali', pan: 'Punjabi',
  spa: 'Spanish', fre: 'French', ger: 'German', ita: 'Italian',
  rus: 'Russian', ara: 'Arabic', tur: 'Turkish', por: 'Portuguese',
  kor: 'Korean', jpn: 'Japanese', zho: 'Chinese', chi: 'Chinese',
  ind: 'Indonesian', vie: 'Vietnamese', tha: 'Thai', dut: 'Dutch',
  pol: 'Polish', swe: 'Swedish', nor: 'Norwegian', dan: 'Danish'
};

  // Subtitle File Import
  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      const text = event.target?.result;
      if (typeof text === 'string') {
        try {
          const isVtt = text.trim().startsWith('WEBVTT');
          const vttContent = isVtt ? text : ('WEBVTT\n\n' + text.replace(/\r\n|\r/g, '\n').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2'));
          const blob = new Blob([vttContent], { type: 'text/vtt;charset=utf-8' });
          const blobUrl = URL.createObjectURL(blob);
          const label = file.name.replace(/\.(srt|vtt|sub)$/i, '');
          // Persist so the subtitle survives leaving the player
          const stored = storeSubtitle(subtitleStoreKeyRef.current, { label, vtt: vttContent });
          const newTrack = { type: 'custom', url: blobUrl, label, _storedId: stored?.id };
          setCustomSubtitles(prev => [...prev, newTrack]);
          setActiveSubtitle(newTrack);
          subtitleUserPickedRef.current = true;
          rememberSubtitleChoice(label, 'on');
          closeAllMenus();
          setViewToast(`Imported: ${label}`);
          setTimeout(() => setViewToast(null), 1500);
        } catch (err) {
          alert('Error importing subtitle file');
        }
      }
    };
    reader.readAsText(file);
  };

  // Search Online Subtitles
  const searchSubtitles = async () => {
    setSearchingSubs(true);
    setOnlineSubs([]);
    const cleanTitle = cleanPlayTitle(subSearchQuery || media.title || '');

    // 1. First, search OpenSubtitles globally via IMDb suggestion API (0 server dependence)
    try {
      const q = cleanTitle.toLowerCase().replace(/[^a-z0-9]/gi, '_').replace(/_+/g, '_').trim();
      if (q) {
        const imdbRes = await fetch(`https://v3.sg.media-imdb.com/suggestion/x/${q}.json`);
        if (imdbRes.ok) {
          const imdbData = await imdbRes.json();
          const items = imdbData.d || [];
          const best = items.find(d => d.id?.startsWith('tt')) || items[0];
          if (best?.id) {
            const imdbId = best.id;
            const subApiUrl = (activeSeasonNumber != null && activeEpisodeNumber != null)
              ? `https://opensubtitles-v3.strem.io/subtitles/series/${imdbId}:${activeSeasonNumber}:${activeEpisodeNumber}.json`
              : `https://opensubtitles-v3.strem.io/subtitles/movie/${imdbId}.json`;

            const subRes = await fetch(subApiUrl);
            if (subRes.ok) {
              const subData = await subRes.json();
              const list = subData.subtitles || [];
              if (list.length > 0) {
                const mapped = list.map((s, idx) => ({
                  id: s.id || `sub_${idx}`,
                  lang: ISO_LANG_MAP[s.lang] || s.lang?.toUpperCase() || 'Subtitle',
                  name: s.subtitleFileName || `${ISO_LANG_MAP[s.lang] || s.lang} Subtitle`,
                  sourceUrl: s.url,
                  url: s.url
                }));
                setOnlineSubs(mapped);
                setSearchingSubs(false);
                return;
              }
            }
          }
        }
      }
    } catch (e) {
      console.warn('[Subtitles] OpenSubtitles direct search failed, trying server:', e);
    }

    // 2. Fallback to server search
    try {
      const res = await fetch(`${API_BASE}/api/movies/${media.id}/subtitles/online?query=${encodeURIComponent(cleanTitle)}&year=${media.year || ''}`);
      if (res.ok) {
        const data = await res.json();
        setOnlineSubs(data.subtitles || []);
      }
    } catch (err) {
      console.error('[Subtitles] Server search error:', err);
    } finally {
      setSearchingSubs(false);
    }
  };

  const handleOpenOnlineSearch = () => {
    closeAllMenus();
    setShowOnlineSubModal(true);
    searchSubtitles();
  };

  const handleDownloadOnlineSub = async (sub, subKey) => {
    setDownloadingSubId(subKey);
    try {
      // 1. Direct fetch if URL is a direct subtitle link (CORS: *)
      const subUrl = sub.url || sub.sourceUrl;
      if (subUrl && (subUrl.startsWith('https://subs5.strem.io') || subUrl.startsWith('http'))) {
        try {
          const r = await fetch(subUrl);
          if (r.ok) {
            const srtText = await r.text();
            const isVtt = srtText.trim().startsWith('WEBVTT');
            const vttContent = isVtt ? srtText : ('WEBVTT\n\n' + srtText.replace(/\r\n|\r/g, '\n').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2'));
            const blob = new Blob([vttContent], { type: 'text/vtt;charset=utf-8' });
            const blobUrl = URL.createObjectURL(blob);
            const label = `${sub.lang} (Online)`;
            // Persist so the download survives leaving the player
            const stored = storeSubtitle(subtitleStoreKeyRef.current, { label, vtt: vttContent });
            const newTrack = { type: 'custom', url: blobUrl, label, _storedId: stored?.id };
            setCustomSubtitles(prev => [...prev, newTrack]);
            setActiveSubtitle(newTrack);
            subtitleUserPickedRef.current = true;
            rememberSubtitleChoice(label, 'on');
            setShowOnlineSubModal(false);
            setViewToast(`Subtitle Activated: ${sub.lang}`);
            setTimeout(() => setViewToast(null), 1500);
            return;
          }
        } catch (directErr) {
          console.warn('[Subtitles] Direct download failed, trying server proxy:', directErr);
        }
      }

      // 2. Server proxy fallback
      const res = await fetch(`${API_BASE}/api/movies/${media.id}/subtitles/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceUrl: sub.sourceUrl || sub.url,
          lang: sub.lang,
          name: sub.name
        })
      });
      const data = await res.json();
      if (data.success) {
        const label = `${sub.lang} (Online)`;
        let vttUrl = data.vttUrl;
        let storedId = null;
        // Persist the subtitle text so it survives leaving the player.
        // (The server URL also persists, but a local copy works offline
        // and keeps every stored track uniform.)
        try {
          const vttRes = await fetch(data.vttUrl);
          if (vttRes.ok) {
            const vttText = await vttRes.text();
            const stored = storeSubtitle(subtitleStoreKeyRef.current, { label, vtt: vttText });
            if (stored) {
              storedId = stored.id;
              const blob = new Blob([vttText], { type: 'text/vtt;charset=utf-8' });
              vttUrl = URL.createObjectURL(blob);
            }
          }
        } catch (persistErr) {
          console.warn('[Subtitles] Could not persist, using server URL:', persistErr);
        }
        const newTrack = { type: 'custom', url: vttUrl, label, _storedId: storedId };
        setCustomSubtitles(prev => [...prev, newTrack]);
        setActiveSubtitle(newTrack);
        subtitleUserPickedRef.current = true;
        rememberSubtitleChoice(label, 'on');
        setShowOnlineSubModal(false);
        setViewToast(`Subtitle Activated: ${sub.lang}`);
        setTimeout(() => setViewToast(null), 1500);
      }
    } catch {
      alert('Failed to download subtitle. Please try another option.');
    } finally {
      setDownloadingSubId(null);
    }
  };

  const formatTime = (secs) => {
    if (isNaN(secs) || secs <= 0) return '00:00';
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = Math.floor(secs % 60);
    if (h > 0) {
      return `${h}:${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
    }
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const getVideoClasses = () => {
    switch (effectiveViewMode) {
      case 'cinematic':
        return 'pro-video mode-cinematic';
      case 'cover':
        return 'pro-video mode-cover';
      case 'fill':
        return 'pro-video mode-fill';
      case '16-9':
        return 'pro-video mode-widescreen';
      case 'contain':
      default:
        return 'pro-video mode-contain';
    }
  };

  const fullMovieDuration = (movieDetails?.duration && movieDetails.duration > 60)
    ? movieDetails.duration
    : (media.duration && media.duration > 60)
    ? media.duration
    : duration;

  // ---- Feature 3: up next + auto-advance --------------------------------
  // The prompt appears only in the last ~30s of a series episode whose episode
  // map (server-maintained, already used by the prev/next transport) has a
  // real next entry. It is independent of the auto-hiding chrome — the viewer
  // must see it while the bars are hidden — and player.css keeps it above the
  // bottom bar, inside the safe areas, clear of the scrubber and the transport
  // buttons. No prompt for movies, no prompt without a next episode.
  const upNextEpisodeKey = `${String(media.id || '')}:${activeSeasonNumber || 0}:${activeEpisodeNumber || 0}`;
  const secondsLeftInEpisode = fullMovieDuration > 0 ? fullMovieDuration - currentTime : Infinity;
  const sleepEndOfEpisodeActive = Boolean(sleepTimer && sleepTimer.mode === 'episode');
  const upNextShouldShow = Boolean(
    isSeriesShow &&
      nextEpisode &&
      !miniActive &&
      !pipActive &&
      !titleUnavailable &&
      !streamError &&
      !sleepEndOfEpisodeActive &&
      !sleepExpired &&
      currentTime > 0 &&
      fullMovieDuration > 0 &&
      secondsLeftInEpisode > 0.25 &&
      secondsLeftInEpisode <= UP_NEXT_WINDOW_SECONDS &&
      upNextCancelledFor !== upNextEpisodeKey
  );

  // Latest values for the countdown closure: the window effect must not restart
  // just because the episode list object was re-created.
  const nextEpisodeRef = useRef(null);
  const switchEpisodeRef = useRef(null);
  useEffect(() => {
    nextEpisodeRef.current = nextEpisode;
    switchEpisodeRef.current = switchEpisode;
  });

  // One 1s countdown per visible window. Pausing freezes it (the tick skips
  // while the video is not genuinely playing); reaching zero auto-advances
  // through the EXISTING episode switch the transport's Next button uses.
  useEffect(() => {
    if (!upNextShouldShow) return undefined;
    upNextAdvanceGuardRef.current = false;
    let remaining = UP_NEXT_COUNTDOWN_SECONDS;
    setUpNextRemainingSec(remaining);
    const intervalId = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.paused || video.seeking || video.readyState < 2) return;
      remaining -= 1;
      setUpNextRemainingSec(remaining > 0 ? remaining : 0);
      if (remaining <= 0) {
        clearInterval(intervalId);
        const entry = nextEpisodeRef.current;
        if (!upNextAdvanceGuardRef.current && entry && switchEpisodeRef.current) {
          upNextAdvanceGuardRef.current = true;
          switchEpisodeRef.current(entry);
        }
      }
    }, 1000);
    return () => clearInterval(intervalId);
  }, [upNextShouldShow, upNextEpisodeKey]);

  const playNextEpisode = useCallback(() => {
    if (!nextEpisode) return;
    upNextAdvanceGuardRef.current = true;
    switchEpisode(nextEpisode);
  }, [nextEpisode, switchEpisode]);

  // Cancel applies to THIS episode only; the next episode gets its own prompt.
  const cancelUpNext = useCallback(() => {
    upNextAdvanceGuardRef.current = true;
    setUpNextCancelledFor(upNextEpisodeKey);
    setUpNextRemainingSec(UP_NEXT_COUNTDOWN_SECONDS);
    triggerShowControls();
  }, [upNextEpisodeKey, triggerShowControls]);

  // Local series episodes carry a real title; online episodes only have their
  // season/episode numbers from the server episode map.
  const upNextEpisodeTitle = nextEpisode
    ? (nextEpisode.title && nextEpisode.title !== 'Episode'
        ? cleanPlayTitle(nextEpisode.title)
        : `Episode ${nextEpisode.episode ?? nextEpisode.episodeNumber ?? ''}`)
    : '';
  const upNextEpisodeChip = nextEpisode
    ? `S${nextEpisode.season ?? nextEpisode.seasonNumber ?? 1} · E${nextEpisode.episode ?? nextEpisode.episodeNumber ?? ''}`
    : '';

  const audioTracks = movieDetails?.tracks?.audioTracks || [];
  // MovieBox dub editions ("[Hindi]" / "(English)") surface through the same
  // Audio menu as local tracks — each entry is an alternate upstream subject
  // whose stream the proxy resolves on demand.
  const onlineAudioVersions = isOnlineTitle ? (media.audioVersions || []) : [];
  const subtitleTracks = movieDetails?.tracks?.subtitleTracks || [];
  const activeSubtitleSrc = activeSubtitle.type === 'embedded'
    ? `${API_BASE}/api/movies/${media.id}/subtitles/${activeSubtitle.index}.vtt`
    : activeSubtitle.type === 'custom'
    ? (activeSubtitle.url.startsWith('blob:') || activeSubtitle.url.startsWith('http')
        ? activeSubtitle.url
        : `${API_BASE}${activeSubtitle.url}`)
    : null;

  // ---- Subtitle cue layer -------------------------------------------------
  // Native <track> captions are painted by the browser in its own bottom-edge
  // box: the seek bar and transport row sit on top of them, the second line
  // can fall past the viewport edge, and the text only surfaced when the
  // chrome happened to slide away. Keep the track in "hidden" mode (its cues
  // still fire cuechange) and paint the active text ourselves, clear of the
  // controls. The track is switched back to "showing" inside OS picture-in-
  // picture, where only the browser's own caption paint exists.
  const [subtitleCues, setSubtitleCues] = useState([]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeSubtitleSrc) {
      setSubtitleCues([]);
      return undefined;
    }
    const tracks = video.textTracks;
    const track = tracks.length ? tracks[tracks.length - 1] : null;
    if (!track) {
      setSubtitleCues([]);
      return undefined;
    }

    const readCues = () => {
      const active = track.activeCues ? [...track.activeCues] : [];
      const next = active
        .map((cue) => {
          // Cues can carry simple markup (<i>, <b>) and entities; this layer
          // renders plain text, so decode and strip rather than showing tags.
          const doc = new DOMParser().parseFromString(`<body>${cue.text || ''}</body>`, 'text/html');
          return (doc.body.textContent || '').trim();
        })
        .filter(Boolean);
      setSubtitleCues((prev) =>
        prev.length === next.length && prev.every((line, i) => line === next[i]) ? prev : next
      );
    };

    track.mode = 'hidden';
    track.addEventListener('cuechange', readCues);
    track.addEventListener('load', readCues);
    video.addEventListener('seeked', readCues);
    video.addEventListener('loadeddata', readCues);
    const onEnterPip = () => { track.mode = 'showing'; };
    const onLeavePip = () => { track.mode = 'hidden'; readCues(); };
    video.addEventListener('enterpictureinpicture', onEnterPip);
    video.addEventListener('leavepictureinpicture', onLeavePip);
    readCues();

    return () => {
      track.removeEventListener('cuechange', readCues);
      track.removeEventListener('load', readCues);
      video.removeEventListener('seeked', readCues);
      video.removeEventListener('loadeddata', readCues);
      video.removeEventListener('enterpictureinpicture', onEnterPip);
      video.removeEventListener('leavepictureinpicture', onLeavePip);
    };
  }, [activeSubtitleSrc]);

  // The one and only quality/size indicator lives in the top bar.
  const qualityPool = isOnlineTitle ? ONLINE_QUALITY_OPTIONS : QUALITY_OPTIONS;
  const qualityTag = qualityPool.find(q => q.id === selectedQuality)?.tag || String(selectedQuality).toUpperCase();

  // Portrait cinematic ambient backdrop: the title's own poster, requested at
  // a modest proxy width (it is blurred into a wash, so a hero-sized decode
  // would be waste). Empty string -> the CSS gradient fallback in player.css.
  const ambientPosterUrl = (() => {
    try {
      const raw = getMediaPoster(media);
      if (!raw) return '';
      if (raw.includes('/api/moviebox/poster/') && !/[?&]w=/.test(raw)) {
        return `${raw}${raw.includes('?') ? '&' : '?'}w=342`;
      }
      return raw;
    } catch (e) {
      return '';
    }
  })();

  // Seek bar geometry
  const seekValue = scrubTime != null ? scrubTime : currentTime;
  const playedPct = fullMovieDuration > 0 ? Math.min(100, (seekValue / fullMovieDuration) * 100) : 0;
  const bufferedPct = fullMovieDuration > 0 ? Math.min(100, (bufferedTime / fullMovieDuration) * 100) : 0;
  const hasAudioEditions = onlineAudioVersions.length > 1 || audioTracks.length > 0;
  const hasSubtitles = subtitleTracks.length > 0 || customSubtitles.length > 0;
  // Size-control label: portrait reads from the portrait-only mode list
  // (cinematic / cover / contain); landscape keeps the stored 3-mode list.
  const viewModeLabel = (
    (isPortrait ? PORTRAIT_VIEW_MODES : VIEW_MODES).find(m => m.id === effectiveViewMode)?.label
    || 'Fit to Screen'
  );

  const audioButtonLabel = (() => {
    if (!hasAudioEditions) return 'Audio edition unavailable';
    if (selectedAudioIndex === null) return 'Audio edition: default';
    const ver = onlineAudioVersions[selectedAudioIndex];
    return ver?.language ? `Audio edition: ${ver.language}` : 'Audio edition';
  })();

  return (
    <div
      ref={containerRef}
      className={`pro-player-root ${isFullscreen ? 'fullscreen' : ''} ${is2xSpeedActive ? 'speed-2x-active' : ''} ${showControls ? 'chrome-visible' : 'chrome-hidden'} ${miniActive ? 'ply-mini' : ''}`}
      onClick={handleToggleControls}
      onMouseMove={() => { if (!miniActiveRef.current) triggerShowControls(); }}
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={endLongPress2x}
      onContextMenu={(e) => e.preventDefault()}
      // 60fps gate (Team UI/UX): a filter on the video's ancestor forces the
      // whole subtree through an intermediate render surface every presented
      // frame, so the video never sits on its own compositor layer. Measured
      // by qa/fps-probe.mjs (headless A/B, 2026-12-11): root filter present ->
      // 30% of compositor intervals missed; filter omitted -> ~0-7%. The
      // brightness gesture (0.2-1.5) still applies exactly as designed; the
      // untouched default (1) is a visual no-op, so omitting it changes
      // nothing on screen and un-blocks direct video compositing.
      style={{ filter: brightness !== 1 ? `brightness(${brightness})` : undefined }}
    >
      {/* 2X Speed Long-Press Floating Badge */}
      {is2xSpeedActive && (
        <div className="speed-2x-badge-pill">
          <span className="speed-2x-icon">⏩</span>
          <span className="speed-2x-text">2X Speed</span>
        </div>
      )}

      {/* Hidden File Input for Subtitle Import */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileUpload}
        accept=".srt,.vtt,.sub,.txt"
        style={{ display: 'none' }}
      />

      {/* Brightness / Volume HUD Slider */}
      {gestureHUD && (
        <div
          className={`gesture-hud-card ${gestureHUD.type === 'brightness' ? 'left-hud ply-hud-brightness' : 'right-hud'} ${gestureHUD.type !== 'brightness' && gestureHUD.value === 0 ? 'ply-hud-muted' : ''}`}
        >
          <div className="gesture-hud-icon">
            {gestureHUD.type === 'brightness' ? (
              <Sun size={24} />
            ) : gestureHUD.value === 0 ? (
              <VolumeX size={24} />
            ) : gestureHUD.value < 50 ? (
              <Volume1 size={24} />
            ) : (
              <Volume2 size={24} />
            )}
          </div>
          <div className="gesture-hud-bar-track">
            <div
              className="gesture-hud-bar-fill"
              style={{ height: `${gestureHUD.value}%` }}
            ></div>
          </div>
          <span className="gesture-hud-value">{gestureHUD.value}%</span>
        </div>
      )}

      {/* Toast Notification */}
      {viewToast && (
        <div className="view-mode-toast">
          <span>{viewToast}</span>
        </div>
      )}

      {/* Double-tap seek feedback */}
      {seekHint && (
        <div className={`ply-seek-hint ${seekHint.zone === 'left' ? 'is-left' : 'is-right'}`}>
          {seekHint.delta > 0 ? `+${seekHint.delta}s` : `${seekHint.delta}s`}
        </div>
      )}

      {/* Center transport — primary touch controls shown whenever chrome is visible.
          Hidden in native PiP mode: the floating window shows pure video. */}
      {showControls && !pipActive && !loading && !streamError && !titleUnavailable && (
        <div className="center-transport-overlay">
          {prevEpisode && (
            <button
              className="transport-circle-btn seek-side-btn episode-nav-btn"
              onClick={(e) => {
                e.stopPropagation();
                switchEpisode(prevEpisode);
                triggerShowControls();
              }}
              title="Previous episode"
              aria-label="Previous episode"
            >
              <SkipBack size={22} />
            </button>
          )}

          {/* Rewind 10s */}
          <button
            className="transport-circle-btn seek-side-btn"
            onClick={(e) => {
              e.stopPropagation();
              seekBy(-SEEK_STEP);
              triggerShowControls();
            }}
            title="Rewind 10s"
            aria-label="Rewind 10 seconds"
          >
            <Rewind size={26} />
          </button>

          {/* Center Main Play / Pause / Resume Button */}
          <button
            className="transport-circle-btn main-play-pause-btn"
            onClick={(e) => {
              e.stopPropagation();
              togglePlay();
              triggerShowControls();
            }}
            title={isPlaying ? 'Pause' : 'Resume Playback'}
            aria-label={isPlaying ? 'Pause' : 'Resume'}
          >
            {isPlaying ? (
              <Pause size={32} fill="currentColor" />
            ) : (
              <Play size={32} fill="currentColor" style={{ marginLeft: '4px' }} />
            )}
          </button>

          {/* Forward 10s */}
          <button
            className="transport-circle-btn seek-side-btn"
            onClick={(e) => {
              e.stopPropagation();
              seekBy(SEEK_STEP);
              triggerShowControls();
            }}
            title="Forward 10s"
            aria-label="Forward 10 seconds"
          >
            <FastForward size={26} />
          </button>

        </div>
      )}

      {/* Feature 3 — Up Next. Shown in the last ~30s of a series episode; a
          10s countdown then auto-advances unless cancelled. It is layered
          above the auto-hiding chrome so it stays readable with the bars
          hidden, and player.css positions it above the bottom bar, inside the
          safe areas, clear of the scrubber and the transport buttons. */}
      {upNextShouldShow && (
        <div className="ply-upnext-card" role="region" aria-label="Up next">
          <div className="ply-upnext-head">
            <span className="ply-upnext-eyebrow">Up next</span>
            <span className="ply-upnext-ep">{upNextEpisodeChip}</span>
          </div>
          <p className="ply-upnext-title">{upNextEpisodeTitle}</p>
          <div className="ply-upnext-bar" aria-hidden="true">
            <span
              className="ply-upnext-bar-fill"
              style={{ transform: `scaleX(${Math.max(0, Math.min(UP_NEXT_COUNTDOWN_SECONDS, upNextRemainingSec)) / UP_NEXT_COUNTDOWN_SECONDS})` }}
            />
          </div>
          <div className="ply-upnext-actions">
            <button
              type="button"
              className="ply-upnext-play"
              aria-label="Play next episode"
              onClick={(e) => {
                e.stopPropagation();
                playNextEpisode();
              }}
            >
              <Play size={16} fill="currentColor" />
              <span>Play next</span>
            </button>
            <button
              type="button"
              className="ply-upnext-cancel"
              onClick={(e) => {
                e.stopPropagation();
                cancelUpNext();
              }}
            >
              <span>Cancel</span>
            </button>
            <span className="ply-upnext-count">{upNextRemainingSec}s</span>
          </div>
        </div>
      )}

      {/* Unmute Pill when Autoplaying Muted — hidden in native PiP mode */}
      {isMuted && isPlaying && !loading && !pipActive && (
        <button
          className="unmute-banner-pill"
          onClick={(e) => {
            e.stopPropagation();
            toggleMute(e);
          }}
          aria-label="Tap to Unmute"
        >
          <VolumeX size={16} />
          <span>Tap to Unmute</span>
        </button>
      )}

      {/* Ambient Backlight Glow Canvas */}
      <div className="player-ambient-backlight" aria-hidden="true" />

      {/* Portrait cinematic backdrop (2.11.4). The cinematic presentation fits
          the FULL frame to the screen width and centres it, so the top/bottom
          space is filled with the title's own poster — blurred, scaled and
          darkened in CSS — instead of black bars. Static image + static filter
          (no second <video>, no per-frame decode; the 60fps root-filter rule
          only covers filters on the video's ancestors, and this layer is a
          sibling behind it). Falls back to the theme gradient when a title has
          no artwork. */}
      {isPortrait && effectiveViewMode === 'cinematic' && (
        <div className="ply-portrait-ambient" aria-hidden="true">
          {ambientPosterUrl && (
            <img
              className="ply-portrait-ambient-img"
              src={ambientPosterUrl}
              alt=""
              aria-hidden="true"
              draggable="false"
              decoding="async"
            />
          )}
          <span className="ply-portrait-ambient-veil" />
        </div>
      )}

      {/* Video Element */}
      <video
        ref={videoRef}
        className={getVideoClasses()}
        playsInline
        webkit-playsinline="true"
        autoPlay
        crossOrigin="anonymous"
        onContextMenu={(e) => e.preventDefault()}
        onLoadedMetadata={() => {
          // Portrait presentation is chosen from the SOURCE's aspect ratio:
          // a vertical/taller-than-wide source fills the screen (cover), a wide
          // film opens "cinematic" (full frame, no crop). This must be the
          // real video metadata, never a hardcoded title.
          const v = videoRef.current;
          if (v && v.videoWidth > 0 && v.videoHeight > 0) {
            setVideoAspect(v.videoWidth / v.videoHeight);
          }
        }}
        onTimeUpdate={() => {
          if (loading) setLoading(false);
          setCurrentTime(streamStartRef.current + (videoRef.current?.currentTime || 0));
        }}
        onDurationChange={() => {
          const vd = videoRef.current?.duration;
          if (vd && isFinite(vd) && vd > 60 && (!media.duration || vd > media.duration)) {
            setDuration(vd);
          }
        }}
        onCanPlay={() => {
          // Data arrived: the source resolved fine. Restore the single
          // ERR-5 retry budget so a genuinely later failure can retry once.
          everHadDataRef.current = true;
          if (media && media.id) retriedOnceIds.delete(media.id);
          setLoading(false);
        }}
        onLoadedData={() => {
          everHadDataRef.current = true;
          setLoading(false);
        }}
        onProgress={updateBuffered}
        onWaiting={() => setLoading(true)}
        onPlaying={() => {
          everHadDataRef.current = true;
          setLoading(false);
          setStreamError(null);
          setIsPlaying(true);
          // Deliberate resume after a sleep-timer stop re-arms Up Next.
          setSleepExpired(false);
          beginWatchSession();
          // Native PiP: playback is live — arm the Home-button auto-PiP.
          setPipPlaybackActive(true);
        }}
        onPause={() => {
          setIsPlaying(false);
          pauseTimestampRef.current = Date.now();
          // Native PiP: playback is not live — Home must background normally.
          setPipPlaybackActive(false);
        }}
        onEnded={() => {
          setIsPlaying(false);
          endWatchSession();
          setPipPlaybackActive(false);
          // Feature 2 — an "End of episode" sleep timer fires here: stop at the
          // end of this episode instead of showing/advancing Up Next.
          if (sleepTimerRef.current && sleepTimerRef.current.mode === 'episode' && !sleepFinishedRef.current) {
            sleepFinishedRef.current = true;
            stopForSleepTimer();
            flashSleepToast('Sleep timer ended');
          }
        }}
        onError={() => {
          // Native PiP: first statement on purpose — every early return below
          // (ERR-5 dead-id fallback included) must still disarm the flag.
          setPipPlaybackActive(false);
          const code = videoRef.current?.error?.code;
          const currentMediaId = media && media.id;

          // ERR-5: a resolve-backed online source rejected right after load
          // (MEDIA_ERR_SRC_NOT_SUPPORTED, no bytes ever arrived) is the
          // signature of a dead id. No retry loop: after the single budgeted
          // cache-busted retry, fall back to the friendly unavailable state.
          if (
            isOnlineTitle &&
            Number(code) === 4 &&
            !everHadDataRef.current &&
            probeVerdictRef.current !== 'retryable' &&
            !titleUnavailableRef.current
          ) {
            reportPlayerError({ kind: 'video_element', code, mediaId: currentMediaId });
            if (currentMediaId && !retriedOnceIds.has(currentMediaId)) {
              retriedOnceIds.add(currentMediaId);
              console.warn('[Player] Source rejected after load, one cache-busted retry:', currentMediaId);
              if (recoverAndPlayRef.current) {
                recoverAndPlayRef.current(0);
                return;
              }
            }
            markTitleUnavailable(currentMediaId);
            return;
          }

          console.warn('[Player] Video error code:', code);
          reportPlayerError({ kind: 'video_element', code, mediaId: currentMediaId });
          if (titleUnavailableRef.current) {
            setLoading(false);
            return; // fallback engaged: no recovery attempts at all
          }
          // Bounded auto-recovery (ERR-5: was an endless once-per-4s loop).
          const now = Date.now();
          if (autoRecoverCountRef.current < 3 && now - lastAutoRecoverRef.current > 4000) {
            autoRecoverCountRef.current += 1;
            lastAutoRecoverRef.current = now;
            console.log('[Player] Initiating auto-recovery from stream error...');
            if (recoverAndPlayRef.current) {
              recoverAndPlayRef.current(videoRef.current?.currentTime || currentTime || 0);
              return;
            }
          }
          setLoading(false);
          setStreamError('This stream could not be loaded right now. Please try again in a moment.');
        }}
      >
        {activeSubtitleSrc && (
          <track
            key={activeSubtitleSrc}
            kind="subtitles"
            src={activeSubtitleSrc}
            srcLang="en"
            label={activeSubtitle.label}
            default
          />
        )}
      </video>

      {/* Custom subtitle paint — see the cue-layer effect above. Suppressed
          while OS picture-in-picture is up, where the native track shows. */}
      {!pipActive && subtitleCues.length > 0 && (
        <div className="ply-subtitle-layer" aria-live="off">
          {subtitleCues.map((line, index) => (
            <span className="ply-subtitle-line" key={`${index}-${line.slice(0, 32)}`}>{line}</span>
          ))}
        </div>
      )}

      {/* Buffering Indicator — branded Beam loader */}
      {loading && !streamError && !titleUnavailable && (
        <div className="player-buffering">
          <div className="vf-loader-stack">
            <div className="vf-loader">
              <div className="vf-loader-gem">
                <Clapperboard size={22} />
              </div>
            </div>
            <span className="vf-loader-text">Streaming video ({selectedQuality.toUpperCase()})</span>
          </div>
        </div>
      )}

      {/* Miniplayer chrome — the ONLY visible skin while minimized: a title
          chip, an expand affordance and a close. The window itself (the
          shrunk root) is the tap-to-maximize surface; the <video> element
          stays exactly where it is in the DOM — never unmounted, never
          re-parented, playback uninterrupted. */}
      {miniActive && (
        <div className="ply-mini-chrome">
          <span className="ply-mini-title" title={media.title}>
            <span className="ply-mini-name">{cleanPlayTitle(media.title)}</span>
            {hasEpisodeContext && (
              <span className="ply-mini-ep">S{activeSeasonNumber} · E{activeEpisodeNumber}</span>
            )}
          </span>
          <button
            className="ply-mini-chrome-btn ply-mini-expand"
            onClick={(e) => {
              e.stopPropagation();
              if (onMinimizeRequest) onMinimizeRequest(false);
            }}
            title="Expand player"
            aria-label="Expand player"
          >
            <Maximize2 size={17} />
          </button>
          <button
            className="ply-mini-chrome-btn ply-mini-close"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title="Close player"
            aria-label="Close player"
          >
            <X size={17} />
          </button>
        </div>
      )}

      {/* Playback Error Overlay */}
      {streamError && !titleUnavailable && (
        <div className="player-error-overlay" onClick={(e) => e.stopPropagation()}>
          <div className="player-error-card">
            <div className="player-error-icon"><TriangleAlert size={30} /></div>
            <h3>Playback Problem</h3>
            <p>{streamError}</p>
            <div className="player-error-actions">
              <button
                className="player-error-btn retry"
                onClick={() => {
                  setStreamError(null);
                  if (recoverAndPlayRef.current) {
                    recoverAndPlayRef.current(currentTime);
                  }
                }}
              >
                <RotateCcw size={16} />
                <span>Retry</span>
              </button>
              <button className="player-error-btn close" onClick={onClose}>
                <X size={16} />
                <span>Close Player</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ERR-5: friendly full-screen fallback for dead/unresolvable titles.
          One clear action (Back), no raw media error text, no retry loop. */}
      {titleUnavailable && (
        <div className="player-error-overlay ply-title-unavailable" onClick={(e) => e.stopPropagation()}>
          <div className="player-error-card">
            <div className="player-error-icon"><Clapperboard size={30} /></div>
            <h3>This title isn&apos;t available right now</h3>
            <p>It may no longer be available in the source catalog. Everything else in your library still works.</p>
            <div className="player-error-actions">
              <button className="player-error-btn close" onClick={onClose} autoFocus>
                <ArrowLeft size={16} />
                <span>Back</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top Header Overlay — hidden in native PiP mode (pure video window) */}
      <div className={`player-top-bar ${(showControls && !pipActive) ? 'visible' : 'hidden'}`}>
        <div className="top-title-info">
          <button
            className="player-back-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title="Exit Player"
            aria-label="Exit player"
          >
            <ArrowLeft size={20} />
          </button>
          <div className="top-title-wrap">
            <h3 title={media.title}>{cleanPlayTitle(media.title)}</h3>
            <div className="top-meta-row">
              {hasEpisodeContext && (
                <span className="ply-episode-chip">S{activeSeasonNumber} · E{activeEpisodeNumber}</span>
              )}
              <span className="top-quality-chip">{qualityTag}</span>
              {/* Feature 2 — subtle sleep-timer countdown ("45m", "0:30" in the
                  last minute). Chip only; the timer is set from the settings
                  menu, so there is no extra top-bar control on a phone. */}
              {sleepTimer && (
                <span className="ply-sleep-chip" title="Sleep timer active">
                  <Timer size={11} />
                  <span>
                    {sleepTimer.mode === 'episode'
                      ? 'End of ep.'
                      : sleepRemainingSec >= 60
                      ? `${Math.ceil(sleepRemainingSec / 60)}m`
                      : formatTime(Math.max(1, sleepRemainingSec))}
                  </span>
                </span>
              )}
              {media.year && <span>• {media.year}</span>}
              {media.category && <span>• {media.category}</span>}
            </div>
          </div>
        </div>

        <div className="top-bar-quick-actions">
          {/* Audio edition */}
          <div className="menu-anchor">
            <button
              className={`ply-action-btn ${selectedAudioIndex !== null ? 'is-active' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                if (!showAudioMenu) lastMenuTriggerRef.current = e.currentTarget;
                setShowAudioMenu(!showAudioMenu);
                setShowQualityMenu(false);
                setShowSubtitleMenu(false);
                setShowSpeedMenu(false);
                setShowViewMenu(false);
                triggerShowControls();
              }}
              title={audioButtonLabel}
              aria-label={audioButtonLabel}
              aria-haspopup="menu"
              aria-expanded={showAudioMenu}
            >
              <Headphones size={19} />
            </button>

            {showAudioMenu && (
              <div className="floating-menu audio-menu" role="menu">
                <div className="menu-title">Audio Edition</div>
                {!hasAudioEditions ? (
                  <div className="ply-menu-empty">
                    <Headphones size={18} />
                    <p>No alternate audio editions</p>
                    <span>This title is streamed with a single, fixed audio track.</span>
                  </div>
                ) : onlineAudioVersions.length > 1 ? (
                  onlineAudioVersions.map((ver, vi) => (
                    <button
                      key={ver.subjectId || vi}
                      className={`menu-option ${(selectedAudioIndex === null ? 0 : selectedAudioIndex) === vi ? 'selected' : ''}`}
                      onClick={() => {
                        // Remember the position so the new edition resumes there
                        const v = videoRef.current;
                        if (v && v.currentTime > 1) audioResumeRef.current = v.currentTime;
                        setSelectedAudioIndex(vi === 0 ? null : vi);
                        setShowAudioMenu(false);
                        flashSleepToast(`Audio: ${ver.language}`);
                        restoreMenuTriggerFocus();
                        triggerShowControls();
                      }}
                    >
                      <span>{ver.language}{vi === 0 ? ' (Default)' : ''}</span>
                      {(selectedAudioIndex === null ? 0 : selectedAudioIndex) === vi && <Check size={14} className="check-icon" />}
                    </button>
                  ))
                ) : (
                  <>
                    <button
                      className={`menu-option ${selectedAudioIndex === null ? 'selected' : ''}`}
                      onClick={() => {
                        setSelectedAudioIndex(null);
                        setShowAudioMenu(false);
                        flashSleepToast('Audio: Default');
                        restoreMenuTriggerFocus();
                        triggerShowControls();
                      }}
                    >
                      <span>Default Audio</span>
                      {selectedAudioIndex === null && <Check size={14} className="check-icon" />}
                    </button>
                    {audioTracks.map((trk) => (
                      <button
                        key={trk.index}
                        className={`menu-option ${selectedAudioIndex === trk.index ? 'selected' : ''}`}
                        onClick={() => {
                          setSelectedAudioIndex(trk.index);
                          setShowAudioMenu(false);
                          flashSleepToast(`Audio: ${trk.label}`);
                          restoreMenuTriggerFocus();
                          triggerShowControls();
                        }}
                      >
                        <span>{trk.label}</span>
                        {selectedAudioIndex === trk.index && <Check size={14} className="check-icon" />}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Quality */}
          <div className="menu-anchor">
            <button
              className={`ply-action-btn ${showQualityMenu ? 'is-active' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                if (!showQualityMenu) lastMenuTriggerRef.current = e.currentTarget;
                setShowQualityMenu(!showQualityMenu);
                setShowAudioMenu(false);
                setShowSubtitleMenu(false);
                setShowSpeedMenu(false);
                setShowViewMenu(false);
                triggerShowControls();
              }}
              title="Streaming quality"
              aria-label="Streaming quality"
              aria-haspopup="menu"
              aria-expanded={showQualityMenu}
            >
              <Settings size={19} />
            </button>

            {showQualityMenu && (
              <div className="floating-menu quality-menu" role="menu">
                <div className="menu-title">Quality</div>
                {qualityPool.map((q) => {
                  const isSelected = selectedQuality === q.id;
                  return (
                    <button
                      key={q.id}
                      className={`menu-option ${isSelected ? 'selected' : ''}`}
                      onClick={() => {
                        handleQualityChange(q.id);
                        triggerShowControls();
                      }}
                    >
                      <span>{q.label}</span>
                      {isSelected && <Check size={14} className="check-icon" />}
                    </button>
                  );
                })}

                {/* Feature 2 — the sleep timer lives in this settings menu so
                    the phone top bar gains no extra icon (no added clutter).
                    Options are compact 44px pills in a 2-column grid. */}
                <div className="ply-sleep-section">
                  <div className="menu-title">Sleep Timer</div>
                  <div className="ply-sleep-grid" role="group" aria-label="Sleep timer">
                    <button
                      type="button"
                      className={`ply-sleep-option ${!sleepTimer ? 'is-selected' : ''}`}
                      onClick={() => chooseSleepTimer('off')}
                    >
                      Off
                    </button>
                    {SLEEP_TIMER_MINUTES.map((minutes) => (
                      <button
                        key={minutes}
                        type="button"
                        className={`ply-sleep-option ${sleepTimer?.mode === 'minutes' && sleepTimer.minutes === minutes ? 'is-selected' : ''}`}
                        onClick={() => chooseSleepTimer(minutes)}
                      >
                        {minutes} min
                      </button>
                    ))}
                    {isSeriesShow && (
                      <button
                        type="button"
                        className={`ply-sleep-option ply-sleep-option-wide ${sleepTimer?.mode === 'episode' ? 'is-selected' : ''}`}
                        onClick={() => chooseSleepTimer('episode')}
                      >
                        End of episode
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Playback speed */}
          <div className="menu-anchor">
            <button
              className="ply-action-btn"
              onClick={(e) => {
                e.stopPropagation();
                if (!showSpeedMenu) lastMenuTriggerRef.current = e.currentTarget;
                setShowSpeedMenu(!showSpeedMenu);
                setShowQualityMenu(false);
                setShowAudioMenu(false);
                setShowSubtitleMenu(false);
                setShowViewMenu(false);
                triggerShowControls();
              }}
              title={`Playback speed ${playbackSpeed}x`}
              aria-label={`Playback speed ${playbackSpeed}x`}
              aria-haspopup="menu"
              aria-expanded={showSpeedMenu}
            >
              <Gauge size={19} />
              {playbackSpeed !== 1.0 && <span className="btn-tag speed-tag">{playbackSpeed}x</span>}
            </button>

            {showSpeedMenu && (
              <div className="floating-menu speed-menu" role="menu">
                <div className="menu-title">Playback Speed</div>
                {SPEED_OPTIONS.map((speed) => (
                  <button
                    key={speed}
                    className={`menu-option ${playbackSpeed === speed ? 'selected' : ''}`}
                    onClick={() => handleSpeedChange(speed)}
                  >
                    <span>{speed === 1.0 ? 'Normal (1.0x)' : `${speed}x`}</span>
                    {playbackSpeed === speed && <Check size={14} className="check-icon" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Subtitles */}
          <div className="menu-anchor">
            <button
              className={`ply-action-btn ${activeSubtitle.type !== 'none' ? 'is-active' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                if (!showSubtitleMenu) lastMenuTriggerRef.current = e.currentTarget;
                setShowSubtitleMenu(!showSubtitleMenu);
                setShowQualityMenu(false);
                setShowAudioMenu(false);
                setShowSpeedMenu(false);
                setShowViewMenu(false);
                triggerShowControls();
              }}
              title="Subtitles"
              aria-label="Subtitles"
              aria-haspopup="menu"
              aria-expanded={showSubtitleMenu}
            >
              <Subtitles size={19} />
            </button>

            {showSubtitleMenu && (
              <div className="floating-menu subtitle-menu" role="menu">
                <div className="menu-title">Subtitles</div>

                {/* Feature 1 — the remembered default, shown as a quiet state
                    line so the auto-selection on other titles is explainable. */}
                {subtitlePref.lang && (
                  <div className="ply-sub-remember">
                    <Subtitles size={12} />
                    <span>
                      Subtitles: {subtitleLanguageLabel(subtitlePref.lang)}
                      {subtitlePref.mode === 'off' ? ' (off)' : ''}
                    </span>
                  </div>
                )}

                <div className="sub-menu-actions">
                  <button
                    className="sub-action-pill"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={14} />
                    <span>Import .SRT / .VTT</span>
                  </button>
                  <button
                    className="sub-action-pill online"
                    onClick={handleOpenOnlineSearch}
                  >
                    <Search size={14} />
                    <span>Search Online</span>
                  </button>
                </div>

                {!hasSubtitles ? (
                  <div className="ply-menu-empty">
                    <Subtitles size={18} />
                    <p>No subtitles for this title</p>
                    <span>Import a subtitle file or search online to add one.</span>
                  </div>
                ) : (
                  <>
                    <button
                      className={`menu-option ${activeSubtitle.type === 'none' ? 'selected' : ''}`}
                      onClick={() => {
                        subtitleUserPickedRef.current = true;
                        rememberSubtitleChoice(null, 'off');
                        setActiveSubtitle({ type: 'none', label: 'Off' });
                        setShowSubtitleMenu(false);
                        flashSleepToast('Subtitles: Off');
                        restoreMenuTriggerFocus();
                        triggerShowControls();
                      }}
                    >
                      <span>Off</span>
                      {activeSubtitle.type === 'none' && <Check size={14} className="check-icon" />}
                    </button>

                    {subtitleTracks.length > 0 && (
                      <div className="sub-section-header">Embedded in Video</div>
                    )}
                    {subtitleTracks.map((sub) => (
                      <button
                        key={sub.index}
                        className={`menu-option ${activeSubtitle.type === 'embedded' && activeSubtitle.index === sub.index ? 'selected' : ''}`}
                        onClick={() => {
                          subtitleUserPickedRef.current = true;
                          rememberSubtitleChoice(sub.label, 'on');
                          setActiveSubtitle({ type: 'embedded', index: sub.index, label: sub.label });
                          setShowSubtitleMenu(false);
                          flashSleepToast(`Subtitles: ${sub.label}`);
                          restoreMenuTriggerFocus();
                          triggerShowControls();
                        }}
                      >
                        <span>{sub.label}</span>
                        {activeSubtitle.type === 'embedded' && activeSubtitle.index === sub.index && <Check size={14} className="check-icon" />}
                      </button>
                    ))}

                    {customSubtitles.length > 0 && (
                      <div className="sub-section-header">Imported & Downloaded</div>
                    )}
                    {customSubtitles.map((cs, idx) => (
                      <button
                        key={cs._storedId || idx}
                        className={`menu-option with-delete ${activeSubtitle.type === 'custom' && activeSubtitle.url === cs.url ? 'selected' : ''}`}
                        onClick={() => {
                          subtitleUserPickedRef.current = true;
                          rememberSubtitleChoice(cs.label, 'on');
                          setActiveSubtitle(cs);
                          setShowSubtitleMenu(false);
                          flashSleepToast(`Subtitles: ${cs.label}`);
                          restoreMenuTriggerFocus();
                          triggerShowControls();
                        }}
                      >
                        <span>{cs.label}</span>
                        <span className="menu-option-actions">
                          {activeSubtitle.type === 'custom' && activeSubtitle.url === cs.url && <Check size={14} className="check-icon" />}
                          <span
                            className="sub-delete-btn"
                            role="button"
                            aria-label={`Delete ${cs.label}`}
                            title="Delete this saved subtitle"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeStoredSubtitle(subtitleStoreKeyRef.current, cs._storedId);
                              setCustomSubtitles(prev => prev.filter(p => p !== cs));
                              setActiveSubtitle(prev =>
                                prev.type === 'custom' && prev.url === cs.url
                                  ? { type: 'none', label: 'Off' }
                                  : prev
                              );
                              setViewToast(`Removed: ${cs.label}`);
                              setTimeout(() => setViewToast(null), 1400);
                            }}
                          >
                            <Trash2 size={13} />
                          </span>
                        </span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          <button
            className="quick-top-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title="Close Player"
            aria-label="Close player"
          >
            <X size={16} />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* Bottom Controls Bar — hidden in native PiP mode (pure video window) */}
      <div className={`player-bottom-bar ${(showControls && !pipActive) ? 'visible' : 'hidden'}`}>
        {/* 1 — Seek bar (buffered range + draggable head) */}
        <div className="progress-timeline-wrapper">
          <div className="ply-seek-track" aria-hidden="true">
            <div className="ply-seek-buffer" style={{ width: `${bufferedPct}%` }} />
            <div className="timeline-fill" style={{ width: `${playedPct}%` }} />
          </div>
          <input
            type="range"
            min="0"
            max={fullMovieDuration || 100}
            step="0.5"
            value={Math.max(0, Math.min(seekValue, fullMovieDuration || 100))}
            onChange={handleScrubInput}
            onPointerUp={commitScrub}
            onPointerCancel={commitScrub}
            onKeyUp={commitScrub}
            onBlur={commitScrub}
            className="timeline-slider"
            aria-label="Seek timeline"
            aria-valuetext={`${formatTime(seekValue)} of ${formatTime(fullMovieDuration)}`}
          />
        </div>

        {/* 2 — Metadata and quick actions row */}
        <div className="controls-row">
          <div className="ctrl-group-left">
            <button
              className="time-display"
              onClick={(e) => {
                e.stopPropagation();
                setShowRemainingTime(prev => !prev);
              }}
              title={showRemainingTime ? 'Showing remaining time (click for total duration)' : 'Showing total duration (click for remaining time)'}
              aria-label="Toggle remaining time"
            >
              <span>{formatTime(seekValue)}</span>
              <span className="time-sep">/</span>
              <span>{showRemainingTime ? `-${formatTime(Math.max(0, fullMovieDuration - seekValue))}` : formatTime(fullMovieDuration)}</span>
            </button>
          </div>

          <div className="ctrl-group-right">
            {nextEpisode && (
              <button
                className="ctrl-icon-btn episode-next-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  switchEpisode(nextEpisode);
                  triggerShowControls();
                }}
                title={`Next episode: ${nextEpisode.title || ''}`}
                aria-label="Next episode"
              >
                <SkipForward size={17} />
                <span className="btn-tag">Next</span>
              </button>
            )}
            <div className="volume-slider-group desktop-only">
              <button
                className="ctrl-icon-btn vol-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMute(e);
                }}
                title={isMuted || volume === 0 ? 'Unmute' : 'Mute'}
                aria-label={isMuted || volume === 0 ? 'Unmute' : 'Mute'}
              >
                {isMuted || volume === 0 ? <VolumeX size={19} /> : <Volume2 size={19} />}
              </button>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  e.stopPropagation();
                  const val = parseFloat(e.target.value);
                  setVolume(val);
                  setIsMuted(val === 0);
                  if (videoRef.current) {
                    videoRef.current.volume = val;
                    videoRef.current.muted = (val === 0);
                  }
                }}
                className="volume-slider"
                aria-label="Volume slider"
              />
            </div>

            {/* Cast (RemotePlayback) — renders only when the browser supports
                remote playback and a target looks available; hidden in mini
                mode (the corner window is a local preview). */}
            {!miniActive && <CastButton videoRef={videoRef} />}

            {/* Miniplayer — the ONE visible picture control on the phone.
                In-app minimize (also swipe-down on the player surface).
                The separate native system-PiP button was removed (owner
                2026-12-11: two buttons doing the same job): system PiP still
                auto-triggers when the user presses Home while a video plays
                (MainActivity.onUserLeaveHint + the setPlaybackActive flag),
                so a manual enterPip() button was redundant with this one.
                The vf-pip-change listener and the setPlaybackActive calls are
                untouched. */}
            {onMinimizeRequest && !titleUnavailable && (
              <button
                className="ctrl-icon-btn ply-mini-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onMinimizeRequest(true);
                }}
                title="Minimize to miniplayer"
                aria-label="Minimize to miniplayer"
              >
                <PictureInPicture size={19} />
              </button>
            )}

            {/* Single Screen Size & Fit Control (Bottom Right). In portrait it
                cycles cover (Reels fill) <-> contain (explicit fit) for this
                session; in landscape it keeps the stored fit/fill/16:9 cycle. */}
            <button
              className="ctrl-icon-btn ply-fullscreen-btn"
              onClick={(e) => {
                e.stopPropagation();
                cycleViewMode();
                triggerShowControls();
              }}
              title={`Screen Size: ${viewModeLabel} (Tap to change)`}
              aria-label={`Screen Size: ${viewModeLabel}`}
            >
              {effectiveViewMode === 'cover' ? <Minimize2 size={19} /> : <Maximize2 size={19} />}
            </button>
          </div>
        </div>
      </div>

        {/* Online Subtitle Search Modal */}
      {showOnlineSubModal && (
        <div className="online-sub-modal-backdrop" onClick={() => { setShowOnlineSubModal(false); restoreMenuTriggerFocus(); }}>
          <div className="online-sub-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="online-sub-header">
              <div>
                <h3>Search Online Subtitles</h3>
                <span className="sub-modal-desc">Search &amp; download multilingual subtitles directly for {media.title}</span>
              </div>
              <button className="modal-close-icon" onClick={() => { setShowOnlineSubModal(false); restoreMenuTriggerFocus(); }} aria-label="Close subtitle search">
                <X size={18} />
              </button>
            </div>

            {/* Search Input */}
            <div className="online-sub-search-row">
              <input
                type="text"
                value={subSearchQuery}
                onChange={(e) => setSubSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && searchSubtitles()}
                placeholder="Search movie title..."
                aria-label="Subtitle search query"
              />
              <button className="online-search-submit-btn" onClick={searchSubtitles} disabled={searchingSubs}>
                {searchingSubs ? <Loader2 size={16} className="spinning-icon" /> : <Search size={16} />}
                <span>Search</span>
              </button>
            </div>

            {/* Subtitle Results List */}
            <div className="online-sub-list-body">
              {searchingSubs ? (
                <div className="sub-loading-box">
                  <div className="vf-loader" style={{ '--vf-size': '46px' }}>
                    <div className="vf-loader-gem">
                      <Clapperboard size={16} />
                    </div>
                  </div>
                  <p>Searching worldwide subtitle databases...</p>
                </div>
              ) : onlineSubs.length === 0 ? (
                <div className="sub-empty-box">
                  <p>No subtitles found for "{subSearchQuery}". Try adjusting the title.</p>
                </div>
              ) : (
                onlineSubs.map((sub, index) => {
                  const subKey = sub.id || `${sub.lang}_${index}`;
                  const isThisDownloading = downloadingSubId === subKey;
                  return (
                    <div key={subKey} className="online-sub-item-card">
                      <div className="online-sub-info">
                        <span className="online-sub-lang">{sub.lang}</span>
                        <span className="online-sub-title" title={sub.name}>{sub.name}</span>
                      </div>
                      <button
                        className="online-sub-dl-btn"
                        onClick={() => handleDownloadOnlineSub(sub, subKey)}
                        disabled={downloadingSubId !== null}
                      >
                        {isThisDownloading ? (
                          <Loader2 size={14} className="spinning-icon" />
                        ) : (
                          <Download size={14} />
                        )}
                        <span>{isThisDownloading ? 'Downloading...' : 'Apply'}</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
