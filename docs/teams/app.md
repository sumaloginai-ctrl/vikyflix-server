# Team APP — living artifact (`uk.vikyflix.app`, the phone APK)

> Charter: `Skills/teams.md` (extends `AGENTS.md`; never overrides it). Maintained
> by the Team APP lead. Sibling artifacts: `docs/teams/web.md` (Team WEB),
> `docs/teams/tv.md` (Team TV). `docs/feature-registry.md` (F- rows) is
> **in-flight**, being built by another agent — the feature inventory below
> cites it only once it lands.
>
> Living document: update the Current state, Risks, Checklist and Last gate
> sections on every APP release or dispatched change.

## Mission

Own `uk.vikyflix.app` end to end — the `web/android` **mobile flavor**,
`MainActivity`, and phone-specific UX (gestures, PiP, OTA install): one shared
React codebase wrapped in Capacitor, shipped as a signed APK over OTA, with the
same RAG memory and the same independent gates as Teams WEB and TV.

## Platform QA rows (what Team APP signs before any APP-relevant ship)

Baseline is `qa/run-matrix.ps1 -Suite quick`; Team APP adds its platform
configs. Commands and expected results: `docs/verification.md` §18 (rows cited
below). Device cases stay manual — no emulator result is claimed without a
device.

| # | Row | Command (expected) | Notes / regression anchors |
|---|-----|--------------------|----------------------------|
| 1 | flows mobile | `node qa/flows.mjs mobile 360 800 3 1` → **28/28 PASS** (§18 row 2) | Real playback, Back stack (ERR-14), dock navigation (ERR-15/ERR-19), spoken names (ERR-20), Search on every tab. |
| 2 | ui-audit mobile × themes | `node qa/ui-audit.mjs mobile 360 800 3 1 dark` **and** `… light` → every TOTALS line: 0 spills, 0 truncated headings, **0 small targets** (44 px), 0 broken images, 0 unnamed buttons, **0 below WCAG AA**, **0 console errors** (§18 row 3) | Dock one row (ERR-19), audio-edition pills ≥ 44 px (ERR-27), contrast over artwork (ERR-26), console free of `setShowIntro`/`fetchAdminStats` ReferenceErrors (ERR-4). |
| 3 | compat-scan (WebView floor) | `node qa/tools/compat-scan.mjs web/dist/assets` + `node qa/tools/compat-scan.selftest.mjs` → both **PASS** — boot JS floor ≤ **Chrome 71**, player ≤ **Chrome 66** (§18 row 9) | **Tonight's lesson (CH-6):** the first 2.11.0 candidate used `AbortSignal.timeout` (needs Chrome 103+) — the gate caught the FAIL before ship; rewritten with `AbortController` + `setTimeout` → PASS at player 66+ / boot 71+. Never raise the build floor without a device test (ERR-17); run this scan after any dependency or bundler change. |
| 4 | OTA manifest + `/download` checks | §5 smoke: `GET /api/app/version` → 200 `packageName:"uk.vikyflix.app"` (never cross packages with TV), `versionCode` / `versionName` / `apkUrl` / `apkSha256` / `fileSize`, `Cache-Control: no-cache, no-store`; `GET /download` (+ `/download/app`, `/movieflix.apk`, `/vikyflix.apk`) → 200 attachment `MovieFlix.apk`, `no-store`; §18 row 19: second `/api/app/version?platform=mobile` call → same `apkSha256`/`fileSize`, answers in ms (memoised) | Current live pair: **106 / 2.11.0**, sha `a76c08da…` (CH-6). The §5 printed example values are a stale snapshot; assert the *shape* and the current pair. |
| 5 | release-build evidence trail | §7: `npm run build` → `npx cap sync android` → owner-present `:app:assembleMobileRelease` + `sign-release.ps1`; gate evidence is `app/build/outputs/apk/mobile/release/app-mobile-release.apk` — **debug / unsigned builds are not release evidence**; after an OTA change, `versionCode`/`versionName` in `server/index.js` must match `build.gradle` | Release/signing tasks are owner-only (never run them from an agent session). The §7 example pair `66 / 2.9.9` is stale text; tonight's live pair is `106 / 2.11.0`. |
| 6 | phone device checklist | Manual matrix — see the LM-G850 section below | The only evidence for OTA install, gestures, PiP and offline on real hardware. |

## Current state (2026-12-11)

- **2.11.0 (versionCode 106) is live**, shipped tonight: mobile + TV + share
  APKs built and live, manifest sha `a76c08da`, all 3 download routes 200 on
  local **and** public; debug + release builds verified (CH-6 auto-ship,
  2026-12-11 00:20 IST).
- **Last gate evidence (CH-6, 2026-12-11, independent — lead):** flows mobile
  28/28 (real playback, Back, Continue Watching), ui-audit mobile dark+light
  PASS (0 spills / contrast / console), play-trace PASS (stream 200/206,
  firstByte 28 ms), security 42/42, catalog + filter + lookup parity
  IDENTICAL, fs-sync PASS, **compat PASS after the Chrome-floor fix** (row 3
  above), sanity rerun flows-mobile 28/28.
- **Native PiP is staged but inert.** The 2.11.0 APK contains the PiP half
  (`MainActivity.java`: `VFPipNative` bridge, `sPlaybackActive`,
  `attemptEnterPip()`; manifest `supportsPictureInPicture`), but the web-side
  trigger — `window.VFPipNative.setPlaybackActive(...)` from
  `web/src/VideoPlayer.jsx` — is **not wired**; `sPlaybackActive` starts
  `false`, so pressing Home behaves exactly as before (`web/android/PIP_NOTES.md`).
  **This is Team APP's next known work item.**
- **The miniplayer gesture arrives with this release on phone** (CH-6
  "vertical viewing": playback keeps running while browsing, tap to maximize).
- **Field:** owner LM-G850 on 2.10.38 (will get the 106 OTA prompt); Samsung
  A063 on 2.10.37; OnePlus CPH2487 on 2.10.32 — the most behind.

## APP-specific open risks

1. **Android install-outcome telemetry gap (Stage 3).** Telemetry stages 1/2/4
   are implemented (`server/telemetry.js`, `web/src/telemetry.js`); Stage 3 is
   not: the native install state machine **stops at `'installing'`** — cancel,
   signature-failure and parse-error outcomes never reach
   `server/logs/telemetry-*.jsonl` (AGENTS.md known gaps; contract in
   `docs/telemetry.md`). With three phones pulling the 106 OTA, a failed field
   install is currently invisible. Fix direction: native outcome events →
   telemetry → register row.
2. **OTA version constants are duplicated** — `versionCode`/`versionName` live
   in BOTH `server/index.js:131-132` and `web/android/app/build.gradle:10-11`;
   bump both on every release or OTAs stall (AGENTS.md known gaps; §7 rule).
3. **Keystore secret inline in `build.gradle`.** Signing credentials are
   embedded in `web/android/app/build.gradle` and the keystore is pinned inside
   the repo while `web/android/RELEASE_SIGNING.md` documents the key as living
   outside the project. Treat both copies as secret; reconcile the docs with
   the owner (AGENTS.md golden rule 2). This is why `android/` stays untracked
   in the `web` repo (`web/android/PIP_NOTES.md`).
4. **Field installs behind OTA — nudge list.** Samsung A063 (2.10.37) and
   OnePlus CPH2487 (2.10.32) have not taken 106 yet; with risk 1 outstanding,
   a failed install is indistinguishable from an ignored prompt. Nudge the
   owner on both devices; confirm versions on next contact.
5. **Zombie-launcher relapses on every restart (ERR-2, P0 — pc-side, but it is
   this app's server).** Register status `regressed`: duplicate `node index.js`
   processes stay alive but not listening after restarts; per the 2026-12-11
   dispatch brief, **7 occurrences, single-instance guard still missing**. Until
   the launcher health-checks **and** verifies no live instance before
   starting, every restart can re-create a 502 that the phone app's users see
   (`docs/error-register.md` ERR-2).

## Manual device checklist — owner's LM-G850 (phone)

Run after the 106 install, and again when the PiP web-wire ships. Device cases
stay manual (charter); each row names its regression anchor.

| # | Case | Expected | Anchor |
|---|------|----------|--------|
| 1 | Update prompt 105 → 106 | Open the app on 2.10.38 → update modal offers 2.11.0 (106) → install → reopen → **no prompt** | ERR-8 device case: install over the previous build, reopen, no repeat prompt (bridge-lag false prompt) |
| 2 | Swipe-down miniplayer | Start a title → browse away → playback keeps running in the mini window → tap → maximize restores the full player | CH-6 (new in 2.11.0) |
| 3 | Portrait layout | Home / detail / player render with no horizontal spill; dock on one row with all five items; every touch control ≥ 44 px (incl. audio-edition pills) | ERR-19, ERR-27; §18 rows 2–3 are the automated mirror |
| 4 | PiP (once the web wire ships) | Play → press Home → video keeps playing in a 16:9 floating window → tap → full-screen return, playback intact; **pause → Home → NO PiP**; rapid Home/PiP toggles → no crash; Android 7.x (API < 26) device: normal backgrounding, no crash | `web/android/PIP_NOTES.md` device checklist (6 cases) |
| 5 | Continue Watching | Watch part of a title → leave → return: the row resumes with kept progress; dead titles pruned | CH-4 / ERR-5 (CW pruning); flows mobile asserts the same |
| 6 | Offline behavior | Cut network → offline state renders → Retry reconnects and calls `fetchMovies()`; console free of `setShowIntro` / `fetchAdminStats` ReferenceErrors | ERR-4 (fixed, regression case in §18 row 3) |

## How Team APP works (per charter, `Skills/teams.md`)

- **Same RAG — mandatory, no exceptions.** Before touching an area: search
  `docs/error-register.md` + `docs/change-register.md` (and
  `docs/feature-registry.md` F- rows once it lands — in-flight) for the area,
  the `android` platform tag, and the files named; read every hit and run its
  regression case *before* changing code. After changing: one `CH-<n>` row in
  the change register (files, why, blast radius, gate results, status
  `in-progress → pending-deploy → live`), and an error-register row if a bug
  was fixed. Register rows name their platforms; this team greps for
  `android` before working.
- **Independent gate — the implementer never signs their own gate.** A tester
  (the lead or a spawned tester, never the implementer) runs Team APP's
  platform QA rows above on the real build; `qa/run-matrix.ps1 -Suite quick`
  is the baseline plus the mobile configs. Gate after every phase (G0–G4 per
  `Skills/orchestrator.md`). The implementer's lint/build alone is never
  sufficient.
- **Shared territory:** `web/src/App.jsx`, `web/src/VideoPlayer.jsx` and the
  CSS layers are shared with WEB and TV. A change there is tagged with EVERY
  affected team, and each affected team's tester signs its own row of the gate
  before ship. The PiP web-wire (`VideoPlayer.jsx`) is exactly such a change:
  Team APP implements; WEB and TV verify their own rows too.
- **Dispatch pattern:** task tags `app:`; one developer per disjoint write
  scope, never two agents on one file; a shared change spawns multiple devs
  only with disjoint file scopes, otherwise one dev implements and every
  affected team verifies.
- **Shipping:** once the independent gate is green, the 2026-12-10 standing
  auto-ship authorization applies (AGENTS.md golden rule 5): version bump
  **both files** (risk 2) → build → APK build/copy → single-instance server
  restart → registers → digest. Content-policy changes, key rotation, deleting
  media/cache and Render pushes still need an explicit owner ask.
- **Artifacts & digest:** this file is the living APP artifact (current
  features, open risks, device checklist, last gate evidence); the daily
  failure watch reports platform-tagged incidents to this team's digest.

## Sources read for this artifact (2026-12-11)

- `AGENTS.md` — golden rules; known gaps: OTA version duplication, inline
  `build.gradle` keystore secret, Android install-outcome gap, ERR-4 markers.
- `Skills/teams.md` — charter: team scope, platform QA rows, shared-territory
  rule, same-RAG mandate, independent gate, living-artifact definition.
- `docs/error-register.md` — ERR-2 (regressed), ERR-4, ERR-5, ERR-8, ERR-14,
  ERR-15, ERR-17, ERR-19, ERR-20, ERR-26, ERR-27.
- `docs/change-register.md` — CH-6 (2.11.0/106 ship + compat-floor fix +
  miniplayer), CH-4, CH-5, CH-1, CH-2.
- `docs/verification.md` — §5 (OTA manifest + `/download`), §7 (release
  evidence trail), §18 rows 2, 3, 9, 19.
- `web/android/PIP_NOTES.md` — PiP native staging, `VFPipNative` interface,
  guards, device checklist, build result.
- In-flight, intentionally not cited as authority: `docs/feature-registry.md`
  (being built by another agent).
