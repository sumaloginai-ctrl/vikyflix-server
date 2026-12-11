# Team TV — Android TV app (`uk.vikyflix.tv`)

Living artifact per `Skills/teams.md` ("Team artifacts"). Owner: Team TV lead.
Created 2026-12-11 from the platform-team charter + the registers; updated on
every TV gate, ship or risk change. `docs/feature-registry.md` is still in
flight (another agent) — the "current features" join happens when it lands.

## 1. Mission + platform QA rows

**Mission:** Team TV owns the `uk.vikyflix.tv` Android TV app — the
`web/android` tv flavor, `web/src/tvMode.js` focus navigation and the TV OTA
track — one React codebase shipped three ways (`AGENTS.md`, `Skills/teams.md`).

| Row | Check | Expected | Defined in |
|---|---|---|---|
| ui-audit tv | `node qa/ui-audit.mjs tv 1920 1080 1 0 dark` **and** `… light` | every TOTALS line: 0 spills, 0 truncated headings, 0 small targets, 0 broken images, 0 unnamed buttons, **0 text below WCAG AA**, 0 console errors | `docs/verification.md` §18 row 4 |
| tvMode focus matrix | manual D-pad pass on the device (matrix below) | arrows move focus to the nearest focusable; OK activates; text fields keep native arrows; player owns arrows | `web/src/tvMode.js` (this section) |
| `?platform=tv` manifest | `GET /api/app/version?platform=tv`, fields + hash | `packageName uk.vikyflix.tv`, versionCode/versionName match `build.gradle` (both copies — see §5), `apkUrl /download/tv`, `apkSha256` == `Get-FileHash MovieFlixTV.apk`; **never the phone package** | `docs/verification.md` §5 row 1 + §10 ("OTA wrong app / package conflict") |
| TV device checklist | manual, on the MiTV/TV box | §4 below — stays manual per repo rules ("Device (Android/TV) cases stay manual — no emulator result is claimed without a device", `AGENTS.md` known gaps) | this file |

**Focus-matrix definition — what the spatial navigator must do**
(from `web/src/tvMode.js`, read in full):

- tv-mode activates via TV user agent (`tvMode.js:13`) or the first arrow key
  any remote produces (`tvMode.js:100-105`); it flags `<html class="tv-mode">`
  and fires `movieflix:tvmode` (`tvMode.js:94-97`).
- **Arrows move focus to the nearest focusable in the pressed direction**:
  `spatialNext` scores primary distance + 2.5× lateral offset
  (`tvMode.js:62-83`), focuses the winner and scrolls it into view
  (`tvMode.js:125-127`) — replacing the native erratic D-pad traversal.
- **OK clicks**: OK/Enter activates the focused control natively — the
  navigator only moves focus, it never swallows OK.
- **Text fields keep native arrows**: `input`/`textarea`/`select`/
  contentEditable are skipped (`tvMode.js:119-120`) so the caret moves and
  focus does not jump out mid-typing.
- **While the player is open the arrows belong to the player** (seek/volume):
  `inPlayer()` guard (`tvMode.js:85-88`, `:101`, `:114`).
- Menus keep their native list behaviour — vertical arrows already walk the
  focused column (`tvMode.js:121-122`).

## 2. Current state

- **TV 106 / 2.11.0 is live** (auto-shipped tonight with CH-6, all flavors).
  Verified live 2026-12-11: `GET /api/app/version?platform=tv` →
  `uk.vikyflix.tv`, `versionCode 106`, `versionName 2.11.0`,
  `apkUrl https://vikyflix.uk/download/tv`, `apkSha256
  2c86dc146497cfc63d968f12f2f2c06c714361baccd48984e63b97bbb75015eb`,
  `fileSize 4,086,227`; the root `MovieFlixTV.apk` hashes to exactly that
  value. Matches the CH-6 gate line ("106/2.11.0 … live local AND public, all
  3 download routes 200") — `docs/change-register.md` CH-6.
- **Tonight's release kept the TV protections.** The CH-6 miniplayer/PiP
  feature never engages on TV: every PiP entry point is gated by
  `isMobileFlavor()`, the TV flavor never gets the `VFPipNative` bridge,
  `onUserLeaveHint()` cannot trigger PiP and the manifest attribute is inert
  on TV (`web/android/PIP_NOTES.md`, "TV guard" + device case 4). The ERR-17
  old-TV-WebView protections (Vite `build.target: ['chrome63']` + poster
  `aspect-ratio` fallback) are untouched — any bundler/dependency change
  re-runs `node qa/tools/compat-scan.mjs web/dist/assets`
  (`docs/error-register.md` ERR-17).

## 3. TV-specific open risks

### R1 — TV watch sessions never register `play_end` (FIRST INVESTIGATION)

Data gap from the watch logs: TV recorded 2 `play` starts and **zero**
`play_end` events ever (Ramayana, Nov 11–22 window). Evidence gathered
2026-12-11 from `server/logs/activity-*.jsonl`:

- The TV pipeline itself works: the Nov 11 TV session
  (`ply_mwc0ah1r_9jnhfo`, 2.10.24/vc91) sent `play` (10:58:53Z, a duplicated
  pair) and ~50 `play_progress` pings, one per minute, up to 11:51:24Z
  (`watchedSeconds 2978`, `percent 45`) — then the events simply stop.
  Mid-watch cutoff, no end event, and later TV app opens (Nov 22, vc99)
  never flushed one either.
- Across every activity log there are 63 `play_end` events, all platform
  `web` or `android` — **zero** platform `tv`. The same TV hardware ends
  sessions fine through the web/unmount path (2026-12-05: device
  "Android / MiTV-AYFR0", platform `web`, 30 s and 14 s sessions, both with
  `play_end`).
- `play_end` has exactly two emitters in `web/src/VideoPlayer.jsx`: the
  video's `onEnded` (`:2352-2355`) and the player-unmount/media-switch
  cleanup (`:348-349` → `endWatchSession` `:291-308`). A session abandoned
  by leaving the app never unmounts the player, so neither fires.
- `web/src/activity.js` flushes the queue on `pagehide`/`visibilitychange`
  (`:221-225`) but nothing ever **ends a live watch session** there — those
  events only drain what is already queued.

**Working hypothesis:** TV users exit mid-play via the remote (Home / app
switch / activity destroyed) with the player still mounted — React never
unmounts it, `endWatchSession` never runs, `play_end` is never even queued.
On web/phone the in-app Back path (`web/src/App.jsx:519-524`) unmounts the
player, which is why those platforms always close their sessions.

**Plan (in order):** (1) device repro on the MiTV — play ≥ 2 min, exit via
in-app Back (expect `play_end`) vs remote Home mid-play (expect none today);
(2) confirm in `web/src/VideoPlayer.jsx:291-349` that the unmount cleanup is
the only robust ender, and in `web/src/activity.js:216-226` that lifecycle
events never end a live session; (3) candidate fix (shared files → tag
WEB+APP+TV per the shared-territory rule): end the live session on
`pagehide`/`visibilitychange → hidden` by calling `endWatchSession`
(idempotent — it nulls `watchSessionRef`, so a later unmount is a no-op), so
a TV app killed with the player open still queues `play_end` and the existing
pagehide flush delivers it; (4) once root-caused on device: error-register
row + regression case in `docs/verification.md` §16 + a device matrix row.
Note the watch report already keeps the last `play_progress` for killed
sessions (`docs/activity.md`), but `completed` and the final percent are lost
for TV today.

### R2 — tvMode.js candidate-cache invalidation on scroll

`web/src/tvMode.js` caches focus candidates **and their centers** for 350 ms
(`:36-39`) and rebuilds only on window scroll/resize (`:108-109`) or after a
successful move (`:128`). React re-renders that add, remove or move
focusables **without** a window scroll event — shelves loading in, an
overlay/sheet opening, detail views swapping, poster rail pagination — leave
stale geometry for up to 350 ms: `spatialNext` can pick a detached or moved
element (`focus()` on a detached node is a silent no-op → the press feels
dead) or miss newly rendered candidates; the ±2-viewport filter (`:46-48`)
only refreshes on cache expiry. TV-only, low severity, top suspect for any
"D-pad press felt dead" report. When touched: invalidate on DOM/layout
changes (app-level "layout changed" event or a mutation hook), keep the
scroll/resize invalidation, and re-run the focus matrix on device.

### R3 — LG webOS `appinfo.json` reuses the TV package id (verify before ANY repackage)

Verified 2026-12-11 in the shipped artifact, not just the docs: the
`data.tar` inside `server/VikyFlix.ipk` installs to
`usr/palm/applications/uk.vikyflix.tv/appinfo.json` and declares
`"id": "uk.vikyflix.tv"` — the webOS package literally reuses the Android TV
package id (corroborates the `AGENTS.md` known gap and
`Skills/project-domain.md` "LG webOS" row). Two different app worlds share
one identity; get explicit owner confirmation of intent before any
repackage. Also reconcile with the owner: `AGENTS.md` points at `lg-webos/`
as the source, but that directory does not exist at the repo root today
(`tv_app/` is empty; only the packaged `server/VikyFlix.ipk` remains) —
the source-location pointer is stale.

### R4 — TV ui-audit configs not run in tonight's quick matrix — SCHEDULED (TV-QA-1)

The 2.11.0 gate (CH-6) ran the quick matrix: flows desktop+mobile, ui-audit
mobile dark+light — the **tv** ui-audit configs were not in it (they live in
`-Suite full`). **TV-QA-1, before the next OTA ship:** run
`node qa/ui-audit.mjs tv 1920 1080 1 0 dark` AND `… light` against the live
2.11.0 build; expected per `docs/verification.md` §18 row 4 (0 spills /
0 truncated / 0 small targets / 0 broken images / 0 unnamed buttons /
0 below WCAG AA / 0 console errors). Paste both TOTALS lines + date here
when run. (The last green TV audits were the 2026-12-02 ERR-26/ERR-24
contrast fixes — this re-proves them on 2.11.0.)

## 4. TV manual device checklist (MiTV / TV box)

Stays manual per repo rules — an emulator result is never claimed as a
device pass (`AGENTS.md` known gaps; emulator limits in
`docs/verification.md` §7.1). Run on the real TV/box before every TV ship:

- [ ] **D-pad navigation on every tab** — Home, Movies, Series, Languages,
      search: arrows move focus to the nearest focusable, no dead ends, no
      skipped cards; focus clamps or wraps cleanly at rail ends.
- [ ] **Focus outlines visible in tv-mode** — with `<html class="tv-mode">`
      active, the focused control is always visibly outlined/highlighted on
      shelves, detail pages, grids and modals.
- [ ] **OK-plays** — OK on a focused poster opens its details; OK on Play
      starts playback; OK activates every focused control (audio, subtitle
      and quality menus included).
- [ ] **Back-stack** — Back unwinds one layer at a time: player → detail →
      search → drilled-in view → tab → exit (`web/src/App.jsx` `runBack`
      chain, `:519-533`); no skipped layers; refresh keeps the tab (ERR-14
      regression, `docs/error-register.md`).
- [ ] **Subtitle menu via D-pad** — open the player's subtitle and audio
      menus using only arrows + OK, switch a track, confirm it applies
      while playing.
- [ ] **`?platform=tv` manifest distinct from mobile** — on-device update
      check shows `uk.vikyflix.tv` 106/2.11.0, sha `2c86dc146497…`, never
      the phone package; `/download/tv` serves `MovieFlixTV.apk`
      (`docs/verification.md` §5 row 1 + §10).
- [ ] **Mini/PiP never engages on TV** — no corner miniplayer, no PiP on
      Home-press, no `VFPipNative` in the TV WebView (`web/android/PIP_NOTES.md`
      device case 4).
- [ ] (R1, until closed) play ≥ 2 min, exit via in-app Back vs remote Home;
      record whether `play_end` lands for each path in
      `server/logs/activity-<date>.jsonl`.

## 5. How Team TV works

- **Same RAG (mandatory, no exceptions):** search `docs/error-register.md`
  and `docs/change-register.md` (and `docs/feature-registry.md` once it
  lands) for the area **and** the `tv` platform tag before touching
  anything; record one `CH-<n>` row the same session as every intentional
  change, and an error-register row for every bug fixed (`Skills/teams.md`
  "The same RAG").
- **Independent gate:** the implementer never signs their own gate. TV's
  rows are §1: tv ui-audit dark + light, the tvMode focus matrix, the
  `?platform=tv` manifest check, the manual device checklist — run by the
  standing tester (or the lead) on the real build; `qa/run-matrix.ps1
  -Suite quick` is the baseline, the team adds the TV platform configs
  (`Skills/teams.md` "The gates").
- **Shared territory:** `web/src/App.jsx`, `web/src/VideoPlayer.jsx` and the
  CSS layers are shared — a change there is tagged with EVERY affected team
  and each team runs its own platform rows before ship (`Skills/teams.md`
  "Shared territory rule"). The R1 fix above will be such a change.
- **Ship:** gate green → auto-ship per `AGENTS.md` golden rule 5 — and bump
  the OTA version constants in BOTH places (`server/index.js:131-132` and
  `web/android/app/build.gradle:10-11`, per the `AGENTS.md` known gap) or TV
  updates stall — then registers, then digest.
