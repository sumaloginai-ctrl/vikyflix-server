# Team WEB — `vikyflix.uk` browser experience

> Living artifact per `Skills/teams.md` §"Team artifacts". Maintained by the
> WEB lead. Current features live in `docs/feature-registry.md` (in-flight —
> being built now; link rows here once it lands). Read this before any web
> dispatch; update it after every gate.

## Mission

Team WEB owns the **`vikyflix.uk` browser experience — desktop and mobile
browsers — and the `server/` site-serving routes** (`server/index.js` Express
routes that serve the site, catalog, streams and `web/dist`). Shared files
(`web/src/App.jsx`, `web/src/VideoPlayer.jsx`, the CSS layers) are co-owned
with APP/TV per the charter's shared-territory rule.

## Platform QA rows (exact commands, `docs/verification.md` §18)

`qa/run-matrix.ps1 -Suite quick` is the baseline; WEB adds its configs:

| Row | Command | Expected |
|---|---|---|
| Flows desktop | `node qa/flows.mjs desktop 1280 900 1 0` | 28/28 PASS |
| Flows mobile | `node qa/flows.mjs mobile 360 800 3 1` | 28/28 PASS |
| UI audit desktop dark | `node qa/ui-audit.mjs desktop 1280 900 1 0 dark` | TOTALS: 0 spills / 0 truncated / 0 small targets / 0 broken images / 0 unnamed buttons / 0 below WCAG AA / 0 console errors |
| UI audit desktop light | `node qa/ui-audit.mjs desktop 1280 900 1 0 light` | same TOTALS as above |
| UI audit mobile dark | `node qa/ui-audit.mjs mobile 360 800 3 1 dark` | same TOTALS as above |
| UI audit mobile light | `node qa/ui-audit.mjs mobile 360 800 3 1 light` | same TOTALS as above |
| Play trace | `node qa/play-trace.mjs "<a current title>"` | search → detail → stream `200` → video `playing`, first frame < 5 s |
| Perf | `node qa/perf.mjs desktop dark`, then `node qa/perf.mjs desktop dark warm` | byte/timing budget printed; compare `docs/audit-2026-12-02.md`; idle PC only (ERR-21/ERR-22) |
| Security probe | `node qa/security-probe.cjs [base]` | every case `ok` (traversal blocked, SSRF refused, headers, 1 MB cap, admin throttle, CORS allowlist) |
| Catalog parity | `node qa/catalog-parity.mjs offline` and `node qa/catalog-parity.mjs live` | `CATALOG PARITY: IDENTICAL`, live rows > 60,000 |

Hygiene after every run: §18 rows 10–11 (no `mf-*` profile folders or leaked
`msedge.exe` — ERR-21).

## Current state

**Release 106 / 2.11.0 is live** — shipped tonight (auto-ship 2026-12-11
00:20 IST per CH-6): miniplayer + portrait playback + the probe speed fix
(CH-5). Manifest + `apkSha256` (`a76c08da…`) live on local **and** public;
all 3 download routes 200; single instance verified.

**Tonight's gate (CH-6, independent, 2026-12-11):** flows desktop 28/28 and
mobile 28/28 (mobile re-run 28/28 after the compat fix) with real playback,
Back and Continue Watching cases; ui-audit mobile dark + light PASS
(0 spills / 0 contrast / 0 console); play-trace PASS (stream 200/206,
firstByte 28 ms); security 42/42; catalog + filter + lookup parity IDENTICAL
(×3); compat scan PASS after the Chrome-floor fix (the dead-title probe's
`AbortSignal.timeout` needed Chrome 103+ → rewritten with
`AbortController`+`setTimeout`); fs-sync scan PASS; hygiene cleaned
(`mf-shots` scratch) and script patched.

## WEB-specific open risks

1. **Old-client / stale-tab noise (ERR-3, ERR-4).** Every deploy rotates
   chunk hashes; long-lived tabs then emit "Failed to fetch dynamically
   imported module" storms (ERR-3: 1,292 events from one tab) and pre-2.10.31
   clients still carry the `setShowIntro`/`fetchAdminStats` ReferenceErrors
   (ERR-4, zero events since 2026-11-13). Both are **noise patterns, not new
   bugs**: correlate a burst's first-seen with `web/dist` mtime before
   triaging; the reload-once handler (ERR-3 fix) is in the live bundle.
2. **Three stacked CSS layers.** Legacy `web/src/App.css` + Aurora tokens in
   `web/src/styles/aurora.css` + `premium.css` re-tinting with `!important`
   (AGENTS.md known gap). ERR-16/24/26 were all born in this stack. Every
   style change must name which layer it edits, and any colour change runs
   the pixel audit for the device + theme it touches.
3. **Evening visitors vs midnight auto-ship.** Activity logs
   (`server/logs/activity-*.jsonl`, contract `docs/activity.md`) show web
   visits clustering in an evening window (~19:00–22:00 IST, recurring
   Chrome installs — e.g. 2026-12-09 19:46 IST) plus a late-night cluster,
   while auto-ship fires around midnight IST (tonight 00:20 IST). Deploying
   during use is the ERR-3 trigger; `docs/audit-2026-11-07.md` §5 #1/#3
   recommends low-traffic deploys or an **atomic dist swap** (also closes
   the transient `dist/index.html` ENOENT window). Also: the QA harness
   itself lands as "Windows / Edge" web installs (54 opens on 2026-12-02
   alone; 241 total vs ~89 real Chrome opens) — exclude it before reading
   visitor analytics.
4. **Search-filter parity gap (content policy).** `/api/moviebox/search`'s
   upstream path filters only subjectType/audiobook/anime/adult — **not**
   the regional/content-policy filters (`isNigerian`, `isFilipino`,
   `isBengali`, `isUrdu`, region/curation); the web UI masks this by
   searching the already-filtered catalog client-side. Known gap in
   `AGENTS.md` citing `server/moviebox.js:1398` (pre-growth line number —
   the file is now 2059 lines; the live code is `searchMovieBox()` at
   `server/moviebox.js:1816`, filter line ~1827). Golden rule 1 makes the
   catalog policy a hard constraint: never widen it as a "fix"; aligning the
   server search filters is a content-filter change → explicit owner ask
   first (golden rule 5).
5. **Render fallback runs old, insecure code.** ERR-10/11/12 are fixed on
   the PC (probe 42/42) but the cloud fallback still fails 24 probe cases
   (path traversal reads, SSRF reach, CORS `*`). When the PC/tunnel drops,
   browsers fall back to that code (golden rule 4). Deploys to Render are
   owner-gated — this stays an open WEB exposure until the owner ships it.
6. **Adjacent, watched by WEB:** ERR-2 (duplicate node / port-masking
   process, **regressed** — single-instance guard still missing; a repeat
   takes the site down) and ERR-5/CH-4 (dead-title retry storms — web fix
   live, old clients still emit; play-trace + `docs/verification.md` §17
   rows cover it).

## WEB manual checklist (browsers — desktop + phone)

No emulator/simulator substitutions for the phone cases; a real phone browser.

| # | Case | Steps | Pass |
|---|---|---|---|
| 1 | Update modal | On desktop + phone browsers reload the live site after an OTA release: the app-update prompt must **not** appear (native-only gate, `web/src/App.jsx:791`); no modal sticks across reloads | no modal on any browser |
| 2 | Miniplayer swipe | Phone browser: start a title → browse away → corner miniplayer keeps playing; **swipe** it away; tap it to maximize back; desktop: same with mouse (drag/click) | playback continuous, dismiss + maximize both work |
| 3 | Portrait playback | Phone browser: play a portrait title — full-screen portrait, no broken letterbox; rotate landscape ↔ portrait, playback survives both | no rebuffer-to-0:00, correct orientation |
| 4 | Continue Watching | Resume a title on desktop; open the phone browser → same title in Continue Watching at the right position; finish/prune a dead title → gone from CW | history syncs, dead ids pruned (ERR-5/CH-4) |
| 5 | Offline banner | Make the API unreachable (devtools offline or server stop): banner shows; Retry reconnects and re-fetches (must NOT throw — ERR-4/CH-2) | banner + working Retry, console clean |
| 6 | Back-stack | Browser Back from search, a detail page, the player and a tab unwinds **one layer per press** and never leaves the site while layers are open; refresh keeps the current tab; with the miniplayer open, Back closes the player first | one layer per press, tab survives refresh (ERR-14) |

## How Team WEB works (standing)

1. **Same RAG, no exceptions** (`Skills/teams.md`): before touching any file,
   search `docs/error-register.md` (area + symptom words), `docs/change-register.md`
   (area + file names) and `docs/feature-registry.md` (in-flight) for the
   area, and grep for the `web` platform tag. Read every hit and **run the
   named regression cases before editing**, not after.
2. **Implement inside the dispatched write scope** (task tag `web:`); disjoint
   scopes from other teams; never two agents on one file. Shared territory
   (`App.jsx`, `VideoPlayer.jsx`, CSS layers) → tag every affected team.
3. **Independent gate:** the implementer never signs their own gate. The WEB
   rows above run against the real build (local server or the §18 sandbox
   bed in `qa/README.md`) by the lead or a spawned tester. Timing rows only
   on an idle PC (ERR-21/ERR-22). Cross-team changes: each affected team
   signs its own row.
4. **Record after changing, same session:** one `CH-<n>` row in
   `docs/change-register.md` (files, why, blast radius, gate results with
   paste-worthy numbers, status `in-progress → pending-deploy → live`); an
   `ERR-<n>` row in `docs/error-register.md` if a bug was fixed; new
   prevention rules land in `docs/verification.md` (commands) or
   `Skills/tester.md` (device/manual cases) via the file's owner.
5. **Ship per golden rule 5:** gate green → auto-ship (version bump in both
   `server/index.js:131-132` and `web/android/app/build.gradle:10-11` →
   build → single-instance restart → registers → digest). Still
   owner-gated: content-policy changes, key rotation, deleting media/cache,
   Render pushes.
6. **After every deploy:** expect the ERR-3 stale-tab noise window — check
   telemetry first-seen vs `web/dist` mtime before filing anything, and
   prefer shipping outside the evening-visitor window until the atomic-swap
   recommendation lands.
