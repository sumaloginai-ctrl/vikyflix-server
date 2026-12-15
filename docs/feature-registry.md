# Feature registry - the project's feature memory (RAG for what the product does)

> The project's third RAG store, alongside `docs/error-register.md` (what BROKE)
> and `docs/change-register.md` (what was DELIBERATELY CHANGED). One row per
> user-facing feature, with the files, routes, storage keys and UI markers that
> prove it exists in the code today.

## Binding rule

**Features are never removed or degraded without the owner's explicit
instruction, recorded in the change-register. Search this file before touching
an area.** If a planned change would delete, rename or empty any F-row below
(including rows marked `legacy` or `known-broken`), that is a feature decision:
say so in the brief, get the owner's call, and write the `CH-<n>` row.

## How to use

1. Before editing an area, find its rows here (Key files column) and read the
   impact map at the bottom: "if you change X, affected F-rows".
2. After any intentional feature change, update the row (or add one) in the
   same session and write the `CH-<n>` row in `docs/change-register.md`.
3. Run `scripts/feature-drift.ps1` before claiming done: it greps the live
   code for every anchor in this file and reports any registered item whose
   anchor no longer exists (drift = feature possibly dropped or renamed).

## Evidence rule

Every row names real files, routes, keys and strings that were seen in the
code when this registry was written (2026-12-11). No guesses. Line numbers are
snapshots - they drift as files grow; the anchors (not the line numbers) are
the contract. Each anchor in the API/storage column is machine-checkable by
`scripts/feature-drift.ps1`:

- `r:<path>` - a route literal that must still appear in `server/index.js`.
- `s:<symbol>` - a code symbol that must still appear in `server/*.js`.
- `k:<key>` - a localStorage / sessionStorage / IndexedDB key that must still
  appear in `web/src`.
- `u:<marker>` - a UI string, CSS class or component symbol that must still
  appear in `web/src`.
- Key files column - every listed path must still exist on disk.

Platforms: `web` = vikyflix.uk site (incl. TV browsers), `android` = phone APK
`uk.vikyflix.app`, `tv` = Android TV APK `uk.vikyflix.tv` (and TV-browser D-pad
paths), `webos` = LG webOS IPK track, `pc` = owner tooling on the build PC,
`all` = web + android + tv.

## Feature table (60 rows)

| F-<n> | Feature | Platforms | UI entry | Key files | API/storage used | Status |
|----|---------|-----------|----------|-----------|------------------|--------|
| F-01 | MovieBox catalog delivery (full or TV-limited, compact encoding, brotli/gzip, body cache) | web, android, tv | every shelf and grid | server/index.js:531-652, server/moviebox.js, server/catalog-compact.js, web/src/App.jsx:906-1074, web/src/catalogCompact.js | `r:/api/moviebox/catalog`, `u:expandCompactCatalog` | live |
| F-02 | Catalog freshness probe (clients skip re-download when nothing changed) | web, android, tv | silent; boot + 10-min sync | server/index.js:471-477, web/src/App.jsx:912-928 | `r:/api/moviebox/catalog/meta`, `k:vikyflix_cached_catalog_synced_at` | live |
| F-03 | Instant-boot catalog cache (localStorage snapshot v4 + IndexedDB text cache; legacy key cleanup at boot) | web, android, tv | cold start paints shelves at once | web/src/App.jsx:323-415, 884-894 | `k:vikyflix_cached_catalog_v4`, `k:movieflix-catalog-db` | live |
| F-04 | Cold-start first page + partial-catalog signal (newest 3000 first; data-catalog partial/empty/full) | web, android, tv | splash, then shelves fill | web/src/App.jsx:421-445, 877-904, 989-1004 | `u:data-catalog`, `u:Preparing your cinema` | live |
| F-05 | Client catalog sync loop (on focus, every 10 min, manual Sync catalog button + toasts) | web, android, tv | navbar Sync catalog button | web/src/App.jsx:1076-1124, web/src/components/Navbar.jsx:145-151 | `u:Sync catalog` | live |
| F-06 | Server background ingestion (latest releases + latest feed every 20 min, deep pages 6 h, country backfill weekly, audio-edition sweep 5 min) + admin refresh/harvest routes | all (runs on pc) | background; owner x-admin-key triggers | server/index.js:380-417, 668-693, server/moviebox.js | `s:refreshLatestReleases`, `s:refreshLatestFeed`, `s:deepHarvestCountries`, `s:enrichEditionSweep`, `r:/api/moviebox/refresh`, `r:/api/moviebox/harvest`, `s:requireAdmin` | live |
| F-07 | Top 10 on MovieFlix (activity-log chart, 7-day watch time) + Top 10 home shelf | web, android, tv | home Top 10 rail, ranked cards | server/index.js:479-529, web/src/App.jsx:1373-1473, 1854-1907 | `r:/api/moviebox/top-chart`, `u:Top 10 on MovieFlix` | live |
| F-08 | Server-side content filters (hard constraint: adult, anime, kids, Bengali, Urdu, Nigerian, Filipino, audiobooks excluded) | all | catalog never shows these | server/moviebox.js:769, 1070, 1152, 1176, 1527, 1204-1334 | `s:isNigerian`, `s:isFilipino`, `s:isBengali`, `s:isUrdu`, `s:isAnime`, `s:isAdult`, `s:isAudiobook` | live |
| F-09 | Client display filter parity (second filter + Tagalog/Igbo grammar markers; must stay in sync with F-08) | all | hides anything the server filter missed | web/src/App.jsx:1127-1189, web/src/onlineLibrary.js | `u:_isExcludedItemImpl`, `u:__foreignTitle`, `u:scanPolicyKeywords` | live |
| F-10 | Server search relay (KNOWN GAP: applies only audiobook/anime/adult filters, not the regional/content-policy set) | web, android, tv | NOT used by the shipped UI (see F-11); direct API consumers get unfiltered results | server/moviebox.js:1816-1827, server/index.js:654-666 | `r:/api/moviebox/search`, `s:searchMovieBox` | known-broken |
| F-11 | Global search palette (Ctrl+K, client-side over loaded catalog, arrow-key navigation) | web, android, tv | navbar search button, Ctrl+K | web/src/components/SearchModal.jsx, web/src/App.jsx:841-851, 2253-2262 | `u:Search titles, genres`, `u:sr-panel`, `u:SearchModal` | live |
| F-12 | Title detail + season/episode map endpoints (audio edition selection) | all | detail pages, player episode nav | server/index.js:695-748, web/src/components/SeriesDetailsView.jsx:57-91 | `r:/api/moviebox/detail/:id`, `r:/api/moviebox/episodes/` | live |
| F-13 | MovieBox poster pipeline (proxy cache, generated placeholder art, dead-URL healing, ?w= width variants, 20-min warmer) + shared Poster component | all | every card; broken art degrades to designed placeholder | server/index.js:750-1030, web/src/components/Poster.jsx, web/DESIGN_SPEC.md | `r:/api/moviebox/poster/`, `s:warmMovieBoxPosters`, `s:sendPosterPlaceholder`, `u:Poster` | live |
| F-14 | Backdrop proxy (hero + details backdrops, poster fallback) | all | hero billboard, detail pages | server/index.js:1032-1085, web/src/components/HeroBillboard.jsx | `r:/api/moviebox/backdrop/` | live |
| F-15 | Hero Spotlight billboard (newest premieres, watch-chart-led, auto-advance except TV mode) | web, android, tv | home top banner | web/src/components/HeroBillboard.jsx, web/src/App.jsx:1387-1435 | `u:Watch Now`, `u:Featured spotlight` | live |
| F-16 | Continue Watching (home rail with progress bars + player resume; completed titles auto-drop) | web, android, tv | home Continue Watching rail | web/src/App.jsx:1310-1335, 1768-1826, web/src/VideoPlayer.jsx:233-245, web/src/watchHistory.js | `u:Continue Watching`, `k:vickyflix_watch_progress` | live |
| F-17 | New Releases shelf (30-day premieres, newest first) | web, android, tv | home rail | web/src/App.jsx:1479-1493, 1828-1852 | `u:New Releases` | live |
| F-18 | Recently Added shelf (arrival order, this week) | web, android, tv | home rail | web/src/App.jsx:1495-1501, 1911-1934 | `u:Recently Added` | live |
| F-19 | Holiday Movies shelf (seasonal collection) | web, android, tv | home rail (seasonal) | web/src/App.jsx:1593-1604, 1936-1959 | `u:Holiday Movies` | live |
| F-20 | South Cinema Gems shelf (Tamil/Telugu/Malayalam/Kannada originals only) | web, android, tv | home rail | web/src/App.jsx:1509-1525, 1961-1984 | `u:South Cinema Gems` | live |
| F-21 | Indian Movies shelf (country India or Indian-language original) | web, android, tv | home rail | web/src/App.jsx:1574-1591, 1986-2009 | `u:Indian Movies` | live |
| F-22 | Per-genre home shelves (one row per GENRE_RULES genre) | web, android, tv | home rails below the themed rows | web/src/App.jsx:1606-1623, 2011-2035 | `u:GENRE_RULES` | live |
| F-23 | All Movies catalog view (sections: top-10 / new-releases / recently-added / holiday / indian-movies, genre+language filters, sort, infinite scroll, back-stack) | web, android, tv | Movies tab | web/src/components/AllMoviesView.jsx, web/src/App.jsx:2043-2056 | `u:AllMoviesView` | live |
| F-24 | Web Series view (same sections/filters/sort for series) | web, android, tv | Series tab | web/src/components/WebSeriesView.jsx, web/src/App.jsx:2061-2070 | `u:WebSeriesView` | live |
| F-25 | Genres directory tab (10 genre hub tiles + preview shelves) | web, android, tv | Genres tab | web/src/App.jsx:2075-2129 | `u:Browse by Genre` | live |
| F-26 | Languages directory tab (7 language hub cards + preview shelves; Languages also in phone dock) | web, android, tv | Languages tab | web/src/App.jsx:2134-2191, web/src/components/BottomNav.jsx:21 | `u:Browse by Language` | live |
| F-27 | My List (watchlist; count badges, aria labels) | web, android, tv | My List tab + card/detail buttons | web/src/App.jsx:701-709, 2196-2235, web/src/components/BottomNav.jsx:22 | `u:My List`, `k:vickyflix_watchlist` | live |
| F-28 | Movie details page (audio edition pills, resume percent, related picks) | web, android, tv | any movie card click | web/src/components/MovieDetailsView.jsx, web/src/App.jsx:1723-1745 | `u:MovieDetailsView`, `u:preferredAudioSubjectId` | live |
| F-29 | Series details page (season tabs, episode cards/grid views, audio editions) | web, android, tv | any series card click | web/src/components/SeriesDetailsView.jsx, web/src/App.jsx:1703-1722 | `u:SeriesDetailsView`, `r:/api/moviebox/episodes/` | live |
| F-30 | Dark/light theme toggle (persisted) | web, android, tv | navbar moon/sun button | web/src/App.jsx:658-699, web/src/components/Navbar.jsx:156-159 | `u:Toggle theme`, `k:vickyflix_theme` | live |
| F-31 | Offline / reconnected banners (designed states, not blank failure) | web, android, tv | top banner when network changes | web/src/App.jsx:670-686, 1659-1671 | `u:vf-net-banner`, `u:Back online` | live |
| F-32 | Failure surfaces and recovery (branded splash, can't-reach-servers screen with support code + Retry, React error boundary, stale-chunk reload after deploys) | web, android, tv | error paths only | web/src/App.jsx:1678-1702, web/src/main.jsx:15-94, web/src/telemetry.js:70-78 | `u:reach MovieFlix servers`, `u:Retry Connection`, `u:getSupportCode`, `u:ErrorBoundary`, `k:vf_chunk_reload` | live |
| F-33 | Launch intro "The Premiere" (app-only ignition, waits for movieflix-ready, 8 s hard cap; replay via logo tap) | android, tv | app cold start; logo tap on Home | web/index.html:15-199, web/public/intro.js, web/src/App.jsx:720, web/src/components/Navbar.jsx:70-71 | `u:movieflix-ready`, `u:replay cinematic intro` | live |
| F-34 | Unified back navigation (Android hardware back, browser Back, TV remote; history mirror keeps refresh on the same tab) | web, android, tv | Back button / remote Back | web/src/backNav.js, web/src/App.jsx:514-654 | `u:consumeBack` | live |
| F-35 | TV experience (D-pad spatial navigation in app and TV browsers, tv-mode perf class, /tv no-store entry, TV user-agent log) | web, tv | remote arrows; vikyflix.uk/tv on a TV | web/src/tv.js, web/src/tvMode.js, server/index.js:419-444 | `u:useTvNavigation`, `u:tv-mode`, `u:IS_TV`, `r:/tv` | live |
| F-36 | Android cinema mode (status bar hidden app-wide, player immersive landscape, cutout edge-to-edge) | android, tv | app chrome around playback | web/src/App.jsx:507-512, web/src/VideoPlayer.jsx:372-430, web/android/app/src/main/java/uk/vikyflix/app/MainActivity.java:346-393 | `u:StatusBar.hide`, `u:AndroidFullscreen` | live |
| F-37 | Miniplayer corner window (swipe-down flick + button; keeps playing while browsing; tap to maximize) | web, android | player bottom bar; downward flick | web/src/VideoPlayer.jsx:52-58, 470-506, 1507-1548, 2941-2953, web/src/App.jsx:485-489, 2265-2277 | `u:Minimize to miniplayer`, `u:MINIMIZE_SWIPE_PX`, `u:onMinimizeRequest` | live |
| F-38 | MovieBox stream proxy playback (resolve + Range piping, HEAD dead-title probe fast path, token-expiry re-resolve, SSRF guard) | web, android, tv | Play on any title | server/index.js:1087-1328, web/src/VideoPlayer.jsx:840-901 | `r:/api/moviebox/stream/`, `s:peekMovieBoxStream` | live |
| F-39 | Android in-app local stream server ("Stremio method", 127.0.0.1:8844-8848, resolves and proxies on the device's own connection) | android | silent; zero PC bandwidth for playback | web/android/app/src/main/java/uk/vikyflix/app/LocalStreamServer.java:29-80, web/src/VideoPlayer.jsx:861-883, 1800-1827 | `u:AndroidStreamBridge`, `u:127.0.0.1:` | live |
| F-40 | Player settings menus (quality 360-1080 via res, speed 0.5-2x, view fit/fill/16:9 persisted) | web, android, tv | player menu buttons | web/src/VideoPlayer.jsx:49-64, 123-129, 718, 857-876 | `u:ONLINE_QUALITY_OPTIONS`, `u:SPEED_OPTIONS`, `u:VIEW_MODES`, `k:vikyflix_view_mode` | live |
| F-41 | Audio edition switching (dubs resolved via ?audio= subject id; pills on detail page, menu in player) | web, android, tv | audio pills + player audio menu | web/src/VideoPlayer.jsx:146-156, 840-852, web/src/components/MovieDetailsView.jsx:254-270 | `u:preferredAudioSubjectId`, `u:audioVersions` | live |
| F-42 | In-player episode navigation (prev/next transport from the server episode map) | web, android, tv | prev/next buttons while playing a series | web/src/VideoPlayer.jsx:1790-1899 | `u:switchEpisode` | live |
| F-43 | Player input surfaces (touch: brightness/volume drags, double-tap seek, center double-tap fill, long-press 2x; keys: space/k/j/l/arrows, webOS 461, Tizen 10009, GoBack) | web, android, tv | player surface + keyboards/remotes | web/src/VideoPlayer.jsx:176-222, 1500-1690 | `u:MINIMIZE_SWIPE_PX`, `u:GoBack` | live |
| F-44 | Subtitles (online search, one-click download+convert, custom SRT/VTT upload, persistent per-title store, serve route) | web, android, tv | subtitle icon in player | server/index.js:1332-1459, web/src/VideoPlayer.jsx:1916-2063, 2973-3047, web/src/subtitleStore.js | `r:/api/movies/:id/subtitles/online`, `r:/api/movies/:id/subtitles/download`, `r:/api/movies/:id/subtitles/upload`, `r:/api/movies/:id/subtitles/custom/`, `u:Search Online Subtitles`, `k:movieflix_subs_` | live |
| F-45 | Dead-title resolve gate + friendly "no longer available" overlay (ERR-5: one probe, one retry, never loops; prunes Continue Watching) | web, android, tv | notice instead of a stalled player | web/src/VideoPlayer.jsx:85-93, 257-271, server/index.js:1114-1136, web/src/watchHistory.js | `u:titleUnavailable` | live |
| F-46 | Native Android PiP (staged for 2.11.0: bridge registered phone-only, auto-enter on Home, vf-pip-change event; NOT yet called from the web player) | android | planned: video keeps playing over other apps | web/android/app/src/main/java/uk/vikyflix/app/MainActivity.java:395-497 | (no web/src anchor - the web side is not wired yet) | planned |
| F-47 | In-app update check + update modal (multi-tier manifest fetch: API_BASE, vikyflix.uk, Render; version compare; release notes; update badge) | web, android, tv | navbar Update App badge + MovieFlix Update modal | web/src/App.jsx:724-839, web/src/components/AppUpdateModal.jsx, web/src/components/Navbar.jsx:101-106 | `r:/api/app/version`, `u:MovieFlix Update`, `u:Update Now`, `k:vf_installed_version_code` | live |
| F-48 | Native APK update flow (in-app download with resume, SHA-256 verify, installer handoff, unknown-apps permission state, browser fallback, install-outcome telemetry) + auto-relaunch after update + update-nag suppression (ERR-8) | android, tv | Update Now button, installer sheet | web/android/app/src/main/java/uk/vikyflix/app/MainActivity.java:31-173, web/android/app/src/main/java/uk/vikyflix/app/AutoRelaunchReceiver.java, web/src/components/AppUpdateModal.jsx:25-119 | `u:AndroidStreamBridge`, `u:startApkUpdate` | live |
| F-49 | APK download endpoints (phone /download, TV /download/tv, permission-free Share build /download/share) | web | download links shared with people | server/index.js:261-332, web/android/RELEASE_SIGNING.md | `r:/download/app`, `r:/download/tv`, `r:/download/share` | live |
| F-50 | LG webOS IPK download (serves server/VikyFlix.ipk; the lg-webos source tree this doc's AGENTS.md references is NOT in this checkout; tv_app/ is empty; package-id reuse unverified) | webos | sideload link for LG TVs | server/index.js:334-341, VikyFlix.ipk, uk.vikyflix.tv_1.0.0_all.ipk | `r:/download/lg`, `r:/vikyflix.ipk` | legacy |
| F-51 | Failure telemetry pipeline (client capture + localStorage queue, POST intake always-204, signatures/P0 inbox under server/logs, server-side emit on every route failure) | all | silent; support code VF-XXXXXX surfaces it | web/src/telemetry.js, web/src/device.js, server/index.js:186-189, server/telemetry.js, docs/telemetry.md | `r:/api/telemetry/events`, `k:vf_telq_v1`, `k:vf_tsess_v1`, `k:vf_install_id`, `u:reportFailure`, `u:describeDevice` | live |
| F-52 | Watch activity pipeline ("what was watched": play / play_progress / play_end, app-open heartbeat, anonymous install id, opt-out key; powers F-07 and the watch report) | all | silent; opt-out via localStorage | web/src/activity.js, server/index.js:191-193, server/activity.js, docs/activity.md | `r:/api/activity/events`, `k:vf_actq_v1`, `k:vf_activity_opt_out`, `k:vf_ao_sent`, `u:reportPlay`, `u:reportAppOpen` | live |
| F-53 | Owner report scripts (watch report HTML; failure report HTML; console failure table) | pc | CLI on the build PC | scripts/build-watch-report.ps1, scripts/build-failure-report.ps1, scripts/show-failures.ps1 | `r:/api/telemetry/status`, `r:/api/activity/status` | live |
| F-54 | Health endpoint + single-instance watchdog + hidden start scripts | pc | CLI / scheduled task | server/index.js:446-453, server/watchdog.bat, server/start-vickyflix.bat, server/run_service.bat, start-server.bat, start-server-hidden.vbs | `r:/api/health` | live |
| F-55 | Server tiering (custom server URL override, Capacitor -> vikyflix.uk default, Vite :5000 dev, always-on Render cloud fallback in catalog + update checks) | web, android, tv | silent | web/src/config.js:4-47, web/src/App.jsx:729-733, 953-958 | `k:vickyflix_server_url`, `u:vikyflix-server.onrender.com`, `u:getApiBase` | live |
| F-56 | Promo media kit (public /promo page with its own CSP; scripts not downloadable) | web | vikyflix.uk/promo | server/index.js:352-362, promo/index.html | `r:/promo` | live |
| F-57 | Public-surface hardening (CORS allowlist, security headers + per-surface CSP, rate limits, admin-key gate with throttle, SSRF guards, subtitle host/file allowlists, 1 MB body cap, dot-segment 404) | web, android, tv | silent | server/index.js:71-184, 1332-1358, 1461-1485, server/subtitles.js | `s:requireAdmin`, `s:isAllowedOrigin`, `s:safeRemoteUrl` | live |
| F-58 | Legacy HLS transcode player URLs (non-MovieBox media still builds /api/stream/:id/index.m3u8 + sends a /stop beacon on close; the server defines no such routes - they 404 by design, only the CORS middleware remains) | web, android, tv | unreachable with today's cloud-only catalog | web/src/VideoPlayer.jsx:892-899, 1305-1316, server/index.js:343-350 | `r:/api/stream`, `u:index.m3u8` | legacy |
| F-59 | Local library, discontinued (empty-shell /api/movies + /api/series routes answer cleanly; /api/poster/:hash still serves old cached posters; scanner/metadata/sessions/rebuild-catalog modules stay unwired - do not delete without owner approval; the player still calls /api/series for local episode lists) | all (older clients) | none today | server/index.js:228-237, 459-468, server/scanner.js, server/metadata.js, server/sessions.js, server/rebuild-catalog.js, web/src/VideoPlayer.jsx:1849-1873 | `r:/api/movies`, `r:/api/series`, `r:/api/poster/` | legacy |
| F-60 | Dead UI code (CinematicIntro.jsx superseded by index.html intro; CuratorBento.jsx + CatalogFilterHub.jsx + externalLink.js have zero importers; curatorBentoData still computed in App.jsx but never rendered) | none | none | web/src/components/CinematicIntro.jsx, web/src/components/CuratorBento.jsx, web/src/components/CatalogFilterHub.jsx, web/src/externalLink.js, web/src/App.jsx:1565-1572 | `u:curatorBentoData` | legacy |
| F-61 | Offline downloads (Range engine, OPFS/IDB storage, library UI, offline playback) | web, android, tv | My List header 44px Downloads button | web/src/offline/*, web/src/components/DownloadsView.jsx, web/src/styles/downloads.css, web/src/App.jsx | IndexedDB metadata, OPFS payloads, /api/moviebox/stream Range | live (player wiring = next increment) |
| F-62 | Push notifications (Web Push VAPID; FCM scaffold inert) | web, android | My List "New release alerts" card; /?open= deep link | server/push.js, web/src/push.js, web/src/components/NotificationsPanel.jsx, web/public/sw.js | /api/push/*, server/cache/push-subs.json | live (web) / scaffolded (APK, needs Firebase) |
| F-63 | Installable PWA + offline shell | web | browser Add to Home Screen | web/public/manifest.webmanifest, web/public/sw.js, web/public/offline.html, web/src/sw-register.js, web/public/icons/* | Cache Storage, manifest | live (no-op inside APK) |
| F-64 | Cast via RemotePlayback (CSP-safe, no Cast SDK) | web | player bottom-right cast control (shown only when supported) | web/src/cast.js, web/src/components/CastButton.jsx, web/src/styles/cast.css, web/src/VideoPlayer.jsx | HTMLMediaElement.remote | live (device verification pending) |
| F-65 | Player QoL: sleep timer, Up-next auto-advance, subtitle language memory | web, android, tv | player settings menu / subtitle menu / last 30s card | web/src/VideoPlayer.jsx, web/src/styles/player.css | localStorage vikyflix_subtitle_lang/_mode, server episode map | live |
| F-66 | Android install-outcome telemetry | android | update modal (automatic) | web/android/.../InstallOutcomeStore.java, MainActivity.java, AutoRelaunchReceiver.java, web/src/telemetry.js, server/telemetry.js | PackageInstaller session broadcast, telemetry intake | live (device row pending) |
| F-67 | Single-instance launcher guard (no ghost servers) | pc | automatic on every start/restart | server/index.js, server/watchdog.bat, run_service.bat, start-vickyflix.bat, start-server.bat/.vbs | port probe, PID tracking | live (ERR-2 fixed) |
| F-68 | OTA version bump automation | pc | release procedure | scripts/bump-version.ps1 | both version files | live (validated 110->111) |
| F-69 | TV on-screen search keyboard (39-key D-pad keypad + results pane) | tv | TV search palette (html.tv-mode) | web/src/components/SearchModal.jsx, web/src/styles/search.css | keypad state, tv-mode detection / movieflix:tvmode event | live |
| F-70 | TV remote navigation of player controls (Down reveals + focuses, arrows move, Enter activates, Back steps out) | tv | player while html.tv-mode | web/src/VideoPlayer.jsx (TV_CTRL_SEL helpers + handleKeyDown TV branch) | TV_CTRL_SEL/DOM focus | live |
| F-71 | Watch History screen (Resume / Remove / Clear with confirm) | web, android, tv | My List header History icon | web/src/components/HistoryView.jsx, web/src/styles/history.css, web/src/App.jsx | watchHistory store + continueWatchingList | live |

## Platform couplings (change one side, must change the other)

1. **OTA version triangle.** `server/index.js:292-293` (`versionCode: 106`,
   `versionName: '2.11.0'`) must match `web/android/app/build.gradle:10-11`
   (same values), and the manifest's `apkUrl` hardcodes
   `https://vikyflix.uk/download...` (`server/index.js:295`) which the client
   validates against exactly that host + path
   (`web/src/components/AppUpdateModal.jsx:30-34`). Miss any one and updates
   stall (ERR-8 family). Affects F-47, F-48, F-49.
2. **Content filter pair (hard constraint).** `server/moviebox.js`
   `isNigerian` / `isFilipino` / `isBengali` / `isUrdu` / `isAnime` /
   `isAdult` / `isAudiobook` (lines 1204-1334, applied at 769, 1070, 1152,
   1176, 1527) and the second display filter
   `web/src/App.jsx:1143-1181` (`_isExcludedItemImpl`, `__foreignTitle`,
   `scanPolicyKeywords`) must stay in sync. Guarded by
   `qa/content-filter-parity.mjs`. Affects F-08, F-09 and every shelf row
   F-15 to F-27. Never widen the catalog as a side improvement.
3. **Upstream host lists, duplicated.** `web/android/app/src/main/java/uk/vikyflix/app/LocalStreamServer.java:39-43`
   (`moviebox.ac`, `moviebox.ph`, `mzfi.me`) mirrors
   `server/moviebox.js:5-12` and the play-host list at
   `server/moviebox.js:1750` (plus `hifimove.io`); the BFF host
   `h5-api.aoneroom.com` appears in both `server/moviebox.js:1686` and the
   poster-heal fetch in `server/index.js:931`. An upstream host change must
   touch all of them. Affects F-38, F-39, F-12, F-13.
4. **Compact catalog codec pair + cache versioning.** `server/catalog-compact.js`
   must encode exactly what `web/src/catalogCompact.js` expands (ERR-18
   parity lesson; guarded by `qa/catalog-parity.mjs`), and the client cache
   keys `vikyflix_cached_catalog_v4` / `vikyflix_cached_catalog_synced_at`
   (`web/src/App.jsx:330-331`) must be bumped whenever row shape changes, or
   clients keep painting stale rows. Affects F-01, F-02, F-03.
5. **TV identity chain.** The TV APK is recognized only because its flavor
   config appends the user agent
   (`web/android/app/src/tv/assets/capacitor.config.json:12`,
   `"appendUserAgent": " MovieFlixTV"`), which `web/src/tv.js:26` tests; the
   same TV-regex is duplicated in `web/src/App.jsx:942` (catalog limit 6000),
   `web/src/tvMode.js:13` and `server/index.js:428` (TV UA log). Rename the
   marker or one regex and TV clients silently degrade. Affects F-35, F-01,
   F-15 (hero auto-advance off in tv-mode).
6. **Subtitle host allowlist.** `SUBTITLE_HOSTS`
   (`server/index.js:1344-1345`: `yts-subs.com`, `subs5.strem.io`, extend via
   env) must cover every host `server/subtitles.js` returns from its search
   providers, or downloads 400. Affects F-44.
7. **Activity event shape.** `server/activity.js` writes
   `server/logs/activity-*.jsonl`; the Top-10 chart reads exactly those files
   (`server/index.js:492-515`) and `scripts/build-watch-report.ps1` parses
   them again. Change an event field and both consumers break. Affects F-07,
   F-52, F-53.
8. **Two installable apps from one codebase.** `web/android/app/build.gradle:23-37`
   (flavors mobile `uk.vikyflix.app` / tv `uk.vikyflix.tv`) with the keystore
   pinned inside the repo (values secret - golden rule 2); the OTA manifest
   serves separate tracks via `?platform=tv` (`server/index.js:278-303`) and
   the two apps must never cross-update. Affects F-47, F-48, F-49.

## Known-dead and caveats (details behind the legacy rows)

- **F-58 legacy stream URLs.** `web/src/VideoPlayer.jsx` still builds
  `/api/stream/:id/index.m3u8` (with `audioIndex` / `quality` / `start`
  params) and fire-and-forgets `/api/stream/:id/stop` via `sendBeacon` for
  non-MovieBox media. `server/index.js` defines no such routes (only the
  global CORS middleware on `/api/stream`, line 344), so they 404 by design.
  With the local library discontinued these paths are unreachable from the
  UI; they are debt, not a bug - removing them is an owner call (this row).
- **F-59 local library.** `/api/movies` and `/api/series` answer
  `{ movies: [], series: [], discontinued: true }` so older clients poll
  cleanly; `scanner.js`, `metadata.js`, `sessions.js`, `rebuild-catalog.js`
  are kept unwired on purpose (AGENTS.md: don't delete without approval).
  The player's local-episode lookup (`web/src/VideoPlayer.jsx:1849`) always
  receives an empty list today.
- **F-50 webOS.** The download route is live and serves `VikyFlix.ipk`
  (root copies: `VikyFlix.ipk`, `uk.vikyflix.tv_1.0.0_all.ipk`), but the
  `lg-webos/` source tree named in AGENTS.md is absent from this checkout
  and `tv_app/` is empty, so the IPK cannot be rebuilt or its package id
  verified from here. Flagged to the owner (below).
- **F-10 search relay gap.** `searchMovieBox` (`server/moviebox.js:1827`)
  filters only `isAudiobook` / `isAnime` / `isAdult` - the regional filters
  (F-08) are not applied on that route. The shipped UI never calls it
  (client-side search over the already-filtered catalog, F-11), so no user
  sees excluded content, but any direct API consumer does. AGENTS.md
  documents this; fix or formally accept it - owner call.
- **F-46 PiP staged, unwired.** `MainActivity.java` registers
  `VFPipNative` (phone flavor only) with auto-PiP on Home and the
  `vf-pip-change` WebView event, but `web/src` never calls
  `setPlaybackActive` / `enterPip` (grep: zero call sites). The release notes
  for 2.11.0 already advertise PiP - either wire the web side or amend the
  notes. Android install-outcome telemetry also still stops at
  `installing` (docs/telemetry.md stage 3 gap).
- **F-60 dead code.** `CinematicIntro.jsx` (superseded by the index.html
  intro), `CuratorBento.jsx` + `CatalogFilterHub.jsx` (zero importers),
  `externalLink.js` (the Chrome-Custom-Tab "open full movie" feature was
  dropped - zero importers), and `curatorBentoData` computed at
  `web/src/App.jsx:1565-1572` but never rendered. Deleting any of them is an
  owner call; until then they must not be "fixed" into existence.
- **Open server bug on F-06:** ERR-6 (a `const` reassignment in the catalog
  refresh path emits server-side `catalog_fetch_failed` TypeErrors after a
  refresh) is still open in `docs/error-register.md` - see that row before
  touching refresh/sync.
- **Stale line references elsewhere:** AGENTS.md quotes
  `server/index.js` at 874 lines (now 1499) and the display filter at
  `App.jsx:~794` (now 1143-1181); this registry cites current lines.

## Impact map: if you change X, affected F-rows

| Change this | Affected rows | Why / what to check |
|---|---|---|
| `server/index.js` (OTA constants 292-293, apkUrl 295) | F-47, F-48, F-49 | Bump with `web/android/app/build.gradle:10-11` or updates stall; client validates host + path |
| `server/moviebox.js` content filters | F-08, F-09, F-01, F-07, F-15 to F-27 | Golden rule 1; run `qa/content-filter-parity.mjs` |
| `server/moviebox.js` `searchMovieBox` | F-10 | Regional filter gap; decide fix vs accept |
| `server/moviebox.js` + `server/catalog-compact.js` row shape | F-01, F-02, F-03 | Parity (`qa/catalog-parity.mjs`) + bump client cache keys |
| `web/src/App.jsx` `_isExcludedItemImpl` / `__foreignTitle` | F-09, F-15 to F-27, F-27 watchlist contents | Client half of the content policy |
| `web/src/App.jsx` tab list / hash routes | F-23 to F-27, F-34 | Back chain + phone dock must list every tab |
| `web/src/VideoPlayer.jsx` (any) | F-37 to F-46, F-16, F-58 | Run `docs/verification.md` player rows (ERR-5, ERR-13 regressions) |
| `web/src/components/AppUpdateModal.jsx` | F-47, F-48, F-55 | Host/path validation must track the manifest |
| `MainActivity.java` / `LocalStreamServer.java` | F-36, F-39, F-46, F-48 | Bridges are the app's playback + OTA path; keep host list in sync with F-38 |
| `web/android/app/build.gradle` (flavors, version, signing) | F-47, F-48, F-49 | Version bump pair; signing material is secret (golden rule 2) |
| `web/android/app/src/tv/assets/capacitor.config.json` | F-35, F-01 | The `MovieFlixTV` UA append is what IS_TV detects |
| `web/src/config.js` / hardcoded mirrors in `App.jsx` | F-55, F-01, F-47 | Golden rule 4: resolve hosts via `getApiBase()`, never hardcode |
| `server/activity.js` event shape | F-07, F-52, F-53 | Top-chart and both report scripts parse the same fields |
| `server/subtitles.js` + `SUBTITLE_HOSTS` | F-44 | Search results must resolve to allowlisted hosts |
| `web/src/tv.js` / `web/src/tvMode.js` / TV UA regexes | F-35, F-15, F-01 (limit=6000) | Same regex lives in 4 places (coupling 5) |
| `web/src/styles/*` (three CSS layers) | F-13, F-15, F-30, all shelf rows | Say which layer a change edits (AGENTS.md); run pixel audits |
| `promo/` contents | F-56 | Static-served with its own CSP; keep generator scripts out of the public set |
| `docs/telemetry.md` contract | F-51, F-48 | Install-outcome stage still planned |

## Maintenance

- New feature: add the row, keep numbering monotonic (never reuse an F-id).
- Feature removed on the owner's instruction: keep the row, set status
  `legacy`, link the `CH-<n>` row that recorded the decision. Never delete a
  row silently - the registry remembers dropped features on purpose.
- Every row must keep at least one anchor that the drift script can find;
  a row with no anchor is a claim without evidence.
