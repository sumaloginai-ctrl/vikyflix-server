# TV parity vs MovieBoxTV 1.2.3 (competitor comparison)

Source analysed: `C:\Users\Vicky\Downloads\MovieBoxTV_v1.2.3.1113.03_(50040022)_Mod.apk`
(`com.community.mbox.tv`, versionName 1.2.3.1113.03, versionCode 50040022, native Kotlin, 6 dex,
leanback launcher). Analysis only: `aapt2 dump badging / xmltree / resources / strings`, asset
inspection (`assets/appTab.json`, `assets/watch_info.js`). **No code, assets or content were copied**
— only feature/UX ideas were compared, then built independently in our React codebase.

## What MovieBoxTV has (evidence from the APK)

| Area | Evidence |
|---|---|
| Bottom TV tabs | `assets/appTab.json`: **Home** (sub-tabs: Live, Music, Trending, Nollywood, Movie, Western, Asian, Anime, ShortTV, Kids, Education, Game, TV/Series), **Music**, **Downloads**, **Me** |
| TV UI resources | `tv_language_switch`, `tv_history_confirm`, `tv_feedback`, `tv_detail_preview_countdown`, `tv_player_quick_setting`, `tv_home_sport_live`, `tv_qr_login_panel`, `tv_force_update`, `tv_member_badge` / `tv_main_premium` (VIP), `tv_detail_remove_ads` (ads) |
| On-screen keyboard + voice | `attr/autoShowKeyboard`, `attr/keyboardIcon`, `attr/voiceIcon`; strings **"Voice search"**, **"Search"**, **"Clear query"**, **"Clear text"** |
| Player | strings **"Choose Subtitle"**, **"Select Audio"**, **"Speed"**, **"Show/Hide player controls"**, **"Show/Hide additional settings"**, **"Enable/Disable subtitles"**, **"Playback progress"**, **"Download Subtitle"** |
| History & Downloads | strings **"History"**, **"Downloads"**, **"Download"**, **"Download in background"**, **"Downloads paused"**, **"Downloads waiting for network / WiFi"**, **"Download completed / failed"**, **"delete"** |
| Account / game | **"Sign in"**, **"Sign in with Google"**, QR login; `watch_info.js`: weekly watch rank (**Top 10% / 20% / 50% / 100%**) |
| Notifications / store | `"%d new notification(s)"`, "Recommendations", "Update", "Download by PalmStore" |
| Player engine | Alibaba `libalivcffmpeg.so` / `libsaasCorePlayer.so` (native), our player is HTML5 video + hls.js in a WebView |

## Our TV app after this pass (2026-12-16, 2.13.0 / 118)

| Capability | MovieBoxTV | MovieFlix TV | Notes |
|---|---|---|---|
| Home shelves / Top 10 / New / Continue Watching | yes | **yes** | ours is catalog-driven (New Releases, Top 10, Recently Added, Holiday, South, Indian, genres, languages) |
| Search | keyboard + voice | **yes — TV on-screen keyboard added** (39 keys, D-pad: arrows move, OK types, ↑ from top row → results, OK opens) | voice search still open (needs native RecognizerIntent + mic) |
| D-pad navigation | native views | **yes — single navigator (ERR-36), 1 focus move per press, Enter opens cards** | `qa/tv-nav.mjs` gate |
| Player remote keys | seek/volume/OK + quick-settings overlay | **yes — seek/volume/OK/Back + D-pad reachable controls & all menus** (Down reveals controls, arrows move, OK opens quality/speed/audio/subtitles/sleep/view, Back steps out) | added this pass |
| Quality / Speed / Audio editions / Subtitles | yes | **yes** (same menus, now reachable by remote) | |
| Downloads | yes (background service, pause/resume, WiFi waits) | **yes offline library** (movie-level, pause/resume; browser/WebView pauses when app closes — no foreground service yet) | series downloads = next increment |
| Watch History | yes (confirm clear) | **yes — added this pass** (newest first, progress %, Resume, Remove, Clear with confirm, reachable from My List header + D-pad) | |
| My List | yes | **yes** | |
| Continue Watching | yes | **yes** (+ cross-device sync via pairing code — they don't have that without login) | |
| Recommendations / More Like This | yes | **yes** (More Like This + genre shelves) | |
| TV perf profile | native views | **yes — 0 backdrop-filter glass under tv-mode, instant scroll** | ERR-37 |
| UI language switch | yes (multi-language strings) | **no — English only** | open gap (translations needed) |
| Live / Sports / Music / ShortTV / Kids / Anime tabs | yes | **no — out of scope by design** | content policy (golden rule 1) and product scope; also Nollywood/Western/Asian region tabs conflict with our curation |
| Login / QR / Google sign-in | yes | **no — intentionally no accounts** (owner decision); Continue Watching sync uses a 6-char pairing code instead | |
| VIP / ads / remove-ads / PalmStore | yes | **no — free, no ads, direct APK update** | |
| Watch-rank gamification (weekly Top % watcher) | yes | **no** | optional nice-to-have |
| Force update / feedback form | yes | update prompt (not forced) / no in-app feedback form | minor |
| Voice search | yes | **no** | future: Android `RecognizerIntent` bridge + mic permission |

## What was added in 2.13.0 (this pass), driven by the comparison

1. **TV on-screen keyboard** in the search palette — a TV remote previously could not type at all;
   now a 39-key D-pad keypad (letters, digits, Space/Del/Clear) with a results pane
   (`SearchModal.jsx`, `search.css`, tested by `qa/tv-nav.mjs`).
2. **TV player controls reachability** — the player now implements its own D-pad focus ring while
   it owns the remote keys: ArrowDown/Up reveals the chrome and focuses the first control; arrows
   move between visible controls (top bar, transport, popup menus); Enter activates the focused
   button; Back closes a menu → releases focus → closes the player (`VideoPlayer.jsx`).
3. **Watch History screen** — full view over the existing watch history: newest first, progress %,
   Resume / Remove / Clear-all with confirm, empty state; wired into the app back-stack and My List
   header beside Sync and Downloads (`HistoryView.jsx`, `history.css`, `App.jsx`).
4. Verified the earlier TV fixes in the same pass: single navigator (ERR-36), TV perf profile
   (ERR-37), TV detection unified for catalog limit/update track.

## Remaining gaps worth doing later (owner call)

- Voice search on Android TV (native RecognizerIntent bridge — needs mic permission).
- UI language switch (needs translated strings + a `lang` setting).
- Series/episode offline downloads + background download service (foreground service on Android).
- Watch-rank / gamification (optional).
- "Press BACK to return to top" (MovieBoxTV behaviour; small TV nicety).
