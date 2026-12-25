# Team UI/UX — cross-platform experience quality (living artifact)

> **Owner:** `ui-lead`. This is the team's living artifact. The daily UI watch
> (scheduled, **09:45 IST**) runs the audit matrix below and compares its
> findings against the **baseline scorecard** in §3; regressions auto-dispatch
> to this team. Extends `AGENTS.md` and `Skills/teams.md` §"Team UI/UX" — it
> never overrides them.
>
> Last updated: **2026-12-19 10:35 IST** (UI watch 12-18 + 12-19 runs appended to §3; D7 added); baseline first captured 2026-12-11 on the shipped
> **2.11.0 / versionCode 106** build (miniplayer + portrait playback, dist
> built 2026-12-11 00:13 IST, apk sha `a76c08da…`, live and verified per CH-6).

## 1. Mission

Team UI/UX is the **fourth, cross-cutting team**. It owns no platform; it owns
the *experience quality* on all three (website, phone APK, Android TV) and the
**detection pipeline** that finds regressions: layout spills, truncated
headings, sub-44px touch targets, broken artwork, contrast below WCAG AA,
console errors, long tasks, frame drops.

Two duties follow from that:

1. **Auto-detect** — run the audit matrix (§2) on the daily watch; clean →
   `UI WATCH: clean`; findings → auto-dispatch per the failure-watch pattern
   (evidence brief → UI dev → independent gate → ship per the auto-ship
   authorization).
2. **Design authority — the gate signature (binding on EVERY UI change, in
   ANY team).** No UI change is done anywhere in this repo without the
   UI/UX signature:

   | Signature item | Proof required |
   |---|---|
   | `DESIGN_SPEC` tokens only | styles come from `web/src/styles/aurora.css` token set (`web/DESIGN_SPEC.md` §2); no invented colors/sizes |
   | `<Poster>` for artwork | never a raw `<img>` for content artwork (`web/src/components/Poster.jsx`) |
   | Both themes | dark **and** light verified — pixel-audited, not eyeballed |
   | Reduced-motion | `prefers-reduced-motion` respected for every new animation/transition |
   | 44px targets | nothing interactive under 44px on touch surfaces |
   | `focus-visible` | a visible ring on every focusable control (incl. tv-mode) |

   **No signature → not done.** The signature is recorded in the change's
   `CH-<n>` row (gate column) — "signature: tokens/Poster/themes/motion/
   targets/focus all PASS" — and the independent gate checks it, not the
   implementer.

## 2. The audit matrix this team owns

Exact commands (server on `:5000`, Edge via CDP, ~4 min per ui-audit config,
run on an idle PC only — ERR-21/ERR-22 lessons; every harness ends its
browser through `qa/tools/browser-cleanup.mjs`):

| # | Command | Measures | verification.md |
|---|---|---|---|
| 1 | `node qa/ui-audit.mjs desktop 1280 900 1 0 dark` | spills, truncated headings, <44px targets, broken images, missing alt/labels, WCAG AA contrast (pixel method, `qa/README.md`), console errors, failed requests | §18 row 3 |
| 2 | `node qa/ui-audit.mjs desktop 1280 900 1 0 light` | same | §18 row 3 |
| 3 | `node qa/ui-audit.mjs mobile 360 800 3 1 dark` | same, phone viewport (dsf 3) | §18 row 3 |
| 4 | `node qa/ui-audit.mjs mobile 360 800 3 1 light` | same | §18 row 3 |
| 5 | `node qa/ui-audit.mjs tv 1920 1080 1 0 dark` | same, TV viewport | §18 row 4 |
| 6 | `node qa/ui-audit.mjs tv 1920 1080 1 0 light` | same | §18 row 4 |
| 7 | `node qa/perf.mjs desktop dark` then `node qa/perf.mjs desktop dark warm` | bytes by type, hero/first-shelf/full-catalog timing, long tasks + TBT, LCP, CLS, heap, Play path | §18 row 5 |
| 8 | `node qa/fps-probe.mjs desktop dark 15` | frame pacing during real playback (requestVideoFrameCallback deltas); **FPS PROBE: PASS**, missed rAF >8% = WARN | §18 row 23 |
| 9 | `node qa/player-visual.mjs` *(added 2026-12-11 after the owner's portrait-player field report)* | the PLAYER surface itself, which ui-audit cannot see: portrait sizing (no absurd cover-crop of wide films), ambient-fill presentation, every popover (quality/speed/audio/subtitles) fully inside the viewport at 360x800 + 390x844, cover-toggle behavior, landscape regression, screenshots per state | §18 row 24 |

Pass bar per `docs/verification.md` §18: **every TOTALS field 0** —
0 spills, 0 truncated headings, 0 small targets, 0 broken images,
0 images without alt, 0 unnamed buttons, 0 text elements below AA contrast,
0 console errors, 0 failed requests.

**Player-surface validation hole (2026-12-11, owner field report — binding
lesson).** `qa/ui-audit.mjs` deliberately SKIPS `.pro-player-root`
(`SKIP = '.pro-player-root, [data-mf-c]'`), so for months the player had
**zero pixel/geometry validation**: 2.11.3 shipped a portrait player where a
2.4:1 film was cover-cropped to <20% of the frame and the Quality popover
rendered half off-screen. Every automated number was green. Rules from now on:
1. Any change under `.pro-player-root` requires `qa/player-visual.mjs` (row 9)
   and **screenshots reviewed by a human/owner** — a clean ui-audit says
   nothing about the player.
2. Visual acceptance for the player is *judged*, not just measured: does the
   film's framing survive? is every popover fully on screen? do controls
   overlap content? The owner's screenshots are the calibration set.
3. The daily UI watch runs rows 1-9; a player-visual FAIL auto-dispatches a
   Team UI/UX dev with the screenshots attached.

Useful options: `AUDIT_PAGES=home,movies` narrows a run to the pages being
worked on; `AUDIT_DEBUG=1` saves the measured frames + review strips to judge
any failure by eye (the contrast method — hidden-vs-forced frames, stroke
ownership, flat-surface formula, gradient-glyph handling — is documented in
`qa/README.md` and is the only trusted contrast verdict).

## 3. Baseline scorecard

Measured **now** (2026-12-11, ~00:25–00:33 IST) on the live shipped build
106 / 2.11.0, server health `ok` (67,964 titles online), Node v24.20.0.
These two runs are the baseline the first daily watch (tomorrow 09:45 IST)
compares against. **A TOTALS field that was 0 at baseline and is >0 in a
watch run is a regression, auto-dispatched.**

### mobile dark — `node qa/ui-audit.mjs mobile 360 800 3 1 dark` ✅ baseline

```text
## UI AUDIT mobile 360x800 theme=dark  cold→shelves: 803ms
  TOTALS: 0 spills; 0 truncated headings; 0 small targets; 0 broken images; 0 images without alt; 0 unnamed buttons; 0/380 text elements below AA contrast; 0 console errors; 0 failed requests
```

Per-page detail: home/movies/series/languages/mylist/title page all
`overflowX=0 broken=0`; 380 visible text elements checked, **0 below WCAG
AA**. Caveat recorded: `[movies]` and `[series]` "was still animating after
10.0 s — transitional states may be measured" (staggered entrances can outrun
the audit's settle budget — `qa/README.md` known limits; the settled colours
can be verified from the DOM by the WCAG formula if a failure ever appears).

### desktop dark — `node qa/ui-audit.mjs desktop 1280 900 1 0 dark` ✅ baseline

```text
## UI AUDIT desktop 1280x900 theme=dark  cold→shelves: 5317ms
  TOTALS: 0 spills; 0 truncated headings; 0 small targets; 0 broken images; 0 images without alt; 0 unnamed buttons; 0/788 text elements below AA contrast; 0 console errors; 0 failed requests
```

Per-page detail: all seven pages `overflowX=0 broken=0`; 788 visible text
elements checked, **0 below WCAG AA**. Same settle caveat on
`[movies]/[series]/[genres]/[languages]`. The `cold→shelves: 5317ms` figure is
informational only — taken while the fps-probe agent was running on the same
PC (ERR-22 rule: record machine load before believing a timing).

### Remaining rows — baseline pending first daily watch run

| Row | Status |
|---|---|
| `mobile 360 800 3 1 light` | baseline pending first daily watch run (2026-12-12 09:45 IST) |
| `desktop 1280 900 1 0 light` | baseline pending first daily watch run |
| `tv 1920 1080 1 0 dark` | baseline pending first daily watch run |
| `tv 1920 1080 1 0 light` | baseline pending first daily watch run |
| `perf.mjs desktop dark` + `warm` | baseline pending first daily watch run |
| `fps-probe.mjs` | baseline pending — tool in flight (built + first runs by another agent, 2026-12-11 night); record its totals here when they land |

Historical reference for the pending rows: the last full six-audit run
(ERR-26 close-out, 2026-12-02) was 0 below AA on every screen class
(desktop 0/760+0/750, phone 0/381+0/387, TV 0/1093+0/1079) — that is the
pre-2.11.0 clean state these configs are expected to reproduce.

### UI WATCH run 2026-12-12 09:45 IST (build 2.12.0 / 111) - baseline update

All six audit configs: 0 spills, 0 truncated headings, 0 small targets, 0 broken images, 0 images without alt, 0 unnamed buttons, 0 console errors, 0 failed requests.
- desktop dark 0/791 below AA - desktop light 0/781 - mobile dark 0/386 - **mobile light 1/386 (FINDING: NotificationsPanel description 4.4:1 light theme, dispatched)** - tv dark 0/1102 - tv light 0/1098
- fps probe: **PASS** - rAF median 59.9fps, p95 16.7ms, missed 0/901, video dropped 0%
- perf mobile dark (new baseline): FCP 224ms, hero 626ms, first shelf 626ms, full catalog 8715ms, LCP 8768ms (hero poster late-ready), CLS 0.013, TBT 2401ms after first shelf (one 2041ms long task during catalog decode), heap ~190MB
- perf desktop dark (new baseline): FCP 208ms, hero 414ms, first shelf 414ms, full catalog 4342ms, LCP 10672ms, CLS 0.492, TBT 2765ms after first shelf, heap ~190MB
- open question for next cycle: LCP is dominated by the hero poster reaching is-ready late, and the ~2s long task during compact-catalog decode; track day-over-day before calling it a regression (no perf baseline existed before today).

### UI WATCH run 2026-12-15 01:00 IST (build 2.12.2 / 113)

- mobile light 0/380 below AA (CH-28 fixed the 1 failure from 2026-12-12), mobile dark 0/381, desktop light 0/772; 0 spills/0 targets/0 broken/0 console/0 failed on all three
- flows mobile 28/28 - player-visual 28/28 - compat PASS
- NOTE: the 2026-12-14 cycles found the site itself 404 (ERR-33) and a P0 render crash from an interrupted edit (ERR-34); both fixed, and the watch now probes the served homepage (drain SITE= line).

### UI WATCH run 2026-12-18 20:10 IST (build 2.13.3 / 121)

- desktop dark **1/800**, desktop light **1/793**, tv dark **1/1099**, tv light **1/1095** below AA; mobile dark 0/383, mobile light 0/381 — all four = **3.4:1 12px "Spotlight"** (`home-hero__eyebrow-tag`, gold text straight on a bright hero backdrop).
- **CH-37** fixed it: dark pill behind the label (`#f6c453` on `rgba(6,7,12,.78)`, rounded/padded). After: desktop dark 0/797, desktop light 0/790, tv dark 0/1096, tv light 0/1092, mobile dark 0/383 — 0 spills/tiny/broken/console errors; flows mobile 28/28.
- fps probe PASS; perf mobile: first shelf 3357ms, full catalog 13975ms, CLS 0.703, TBT 2509ms — measured while the audit matrix was running (ERR-22); re-checked next cycle.

### UI WATCH run 2026-12-19 09:45 IST (build 2.13.4 / 122)

- desktop dark 0/803 · desktop light 0/811 · mobile dark 0/386 · tv dark 0/1117 · tv light 0/1113 — all clean.
- **mobile light 1/386 (FINDING)**: 3.5:1 10px **"TOP #2"** in `top10-pill-rank` (amber `#fbbf24` on `rgba(0,0,0,.85)`; anti-aliased 10px strokes sample at 3.5:1 although the formula ratio is ~6:1) — Top 10 rank pill, data-dependent surface (appears when the shelf is in the audited screens).
- **CH-38** fixed it: `.top10-pill-rank` (existing App.css rule) → white text, `rgba(0,0,0,.92)` pill, 0.7rem, slightly more padding. After: mobile light **0/386**, mobile dark 0/386.
- fps probe: **PASS** — rAF median 59.9fps, p95 16.7ms, missed 0%, video dropped 0%.
- perf mobile dark: FCP 484ms · hero/first shelf 918ms · full catalog 8994ms · LCP 9052ms · **CLS 0.004** · TBT 2497ms — back inside the 2026-12-12 baseline range (the CLS 0.70 reading occurs on slow-boot runs only; a 26 s probe attributes the remaining shift, ~0.025, to the hero carousel swapping to a title with a taller body at ~24.5 s — open debt below).
- Note: the queued 2026-12-16/17 watches were not run; 12-18 and 12-19 are recorded here.

### UI WATCH run 2026-12-20 09:45 IST (build 2.13.5 / 123) - clean

- all six clean: desktop dark 0/785 · desktop light 0/775 · mobile dark 0/380 · mobile light 0/380 · tv dark 0/1099 · tv light 0/1095 below AA; 0 spills / 0 tiny / 0 broken / 0 console / 0 failed requests.
- fps probe: **PASS** — rAF median 59.9fps, p95 16.8ms, missed 0.2%, video dropped 0%.
- perf mobile dark: FCP 156ms · hero/first shelf 694ms · full catalog 4296ms · LCP 8832ms · CLS 0.011 · TBT 2795ms — within the 2026-12-12 baseline.
- CH-38 verified: mobile light stays 0/380 (TOP 10 rank pill fix holds). No findings, no ship.
### UI WATCH run 2026-12-21 09:45 IST (build 2.13.5 / 123)

- desktop dark 0/785 · desktop light 0/775 · tv dark 0/1094 · tv light 0/1090 — clean.
- **mobile dark 1 truncated heading · mobile light 1 truncated heading (FINDING)**: `Y:The Hunger Games: Sunrise on the R` — the rotating hero title clamped to 2 lines at 30.4px on 360px phones (scrollHeight 96 vs clientHeight 65, "Reaping" cut). Data-dependent (spotlight rotation); desktop fits it in 2 lines, TV hero does not auto-rotate.
- **CH-39** fixed it: mobile (`<=768px`) `.home-hero__title` gets `-webkit-line-clamp: 3`. After a 3-line title needs 96px, the hero body shifts up 31px, hero height stays 480 and the action buttons stay at y393 (measured). Mobile light/dark **0 truncated, 0/380 below AA**.
- perf mobile dark: FCP 236ms · hero/first shelf 632ms · full catalog 8718ms · LCP 8772ms · CLS 0.017 · TBT 2540ms — within baseline. fps probe **PASS** (rAF 59.9fps, missed 0.3%, video dropped 0%).
### UI WATCH run 2026-12-22 09:45 IST (build 2.13.6 / 124) - clean

- all six clean: desktop dark 0/785 · desktop light 0/775 · mobile dark 0/380 · mobile light 0/380 · tv dark 0/1094 · tv light 0/1090 below AA; 0 spills / 0 truncated / 0 tiny / 0 broken / 0 console / 0 failed.
- fps probe: **PASS** — rAF median 59.9fps, p95 16.7ms, missed 0%, video dropped 0%.
- perf mobile dark: FCP 212ms · hero/first shelf 579ms · full catalog 8662ms · LCP 8720ms · CLS 0.038 · TBT 2534ms — within baseline.
- CH-39 verified: mobile dark/light 0 truncated (long hero title now fits 3 lines). No findings, no ship.
### UI WATCH run 2026-12-23 09:45 IST (build 2.13.6 / 124) - clean

- all six clean: desktop dark 0/797 · desktop light 0/787 · mobile dark 0/388 · mobile light 0/387 · tv dark 0/1111 · tv light 0/1107 below AA; 0 spills / 0 truncated / 0 tiny / 0 broken / 0 console / 0 failed.
- fps probe: **PASS** — rAF median 59.9fps, p95 16.7ms, missed 0.2%, video dropped 0.1%.
- perf mobile dark: FCP 224ms · hero/first shelf 711ms · full catalog 9187ms · CLS 0.003 · TBT 2705ms · **LCP 14788ms (rerun 12180ms)**. LCP is elevated vs the 8.7s baseline for both runs today: traced to the hero carousel — each slide's w=1400 poster loads when the slide becomes active (0.5s / 8.7s / 16.4s, server answers in 4-7ms, 156-740 KB) and the LCP candidate updates with a later slide. This is the known "hero poster late-ready" open question noted at the 2026-12-12 baseline; no UI finding, watch day-over-day (tracked, not dispatched).
- CH-39 holds: mobile 0 truncated. No findings, no ship.
### UI WATCH run 2026-12-24 09:45 IST (build 2.13.6 / 124) - clean

- all six clean: desktop dark 0/802 · desktop light 0/792 · mobile dark 0/386 · mobile light 0/385 · tv dark 0/1116 · tv light 0/1112 below AA; 0 spills / 0 truncated / 0 tiny / 0 broken / 0 console / 0 failed.
- fps probe: **PASS** — rAF median 59.9fps, p95 16.7ms, missed 0%, video dropped 0%.
- perf mobile dark: FCP 172ms · hero/first shelf 581ms · full catalog 8940ms · LCP 9016ms · CLS 0.003 · TBT 2722ms — back within baseline (yesterday's LCP 12-15s did not reproduce; hero-carousel note stands).
- No findings, no ship.
### UI WATCH run 2026-12-25 09:45 IST (build 2.13.8 / 126, overnight TV/playback overhaul) - clean

- all six clean: desktop dark 0/803 · desktop light 0/793 · mobile dark 0/386 · mobile light 0/386 · tv dark 0/1117 · tv light 0/1113 below AA; 0 spills / 0 truncated / 0 tiny / 0 broken / 0 console / 0 failed (TV audits re-confirmed after CH-40..42's TV focus/keyCode changes).
- fps probe: **PASS** — rAF median 59.9fps, missed 0%, video dropped 0%.
- perf mobile dark (two runs): run 1 FCP 184ms · first shelf 1530ms · full catalog 17645ms · CLS 0.718 (slow-boot run) · LCP 9680ms; run 2 FCP 216ms · first shelf 432ms · full catalog 8512ms · **CLS 0.003** · LCP 15360ms. The CLS spike appears only when the catalog boot arrives late (same 12-18 artifact); the LCP variance is the known hero-carousel w=1400 poster open question (2026-12-23 note). No repeatable UI regression.
- No findings, no ship.
## 4. Open UI debt (evidence-based)

Ranked by user impact inside each item's priority. Every item names its file
evidence. None of these is a regression found by tonight's baselines (both
clean) — they are risks and coverage gaps around tonight's ship.

### D7. Hero carousel rotation shifts the hero body (P3, CLS)

A 26 s mobile probe (360x800) attributes a 0.0213 layout shift at ~24.5 s to `home-hero__body` moving y302->y271 and growing h177->h208 when the carousel advances to a title with a taller title/synopsis block. Total CLS over 26 s = 0.025 (the boot itself is 0.002-0.004). Mitigation: reserve the hero body height (min-height for the tallest title state) or crossfade without height change. Not a watch regression — recorded 2026-12-19 (CH-37-era build).

### D1. Three stacked CSS layers — every edit must name its layer (P3, process; blocks the next visual fix)

The UI stacks three layers: legacy `web/src/App.css` (~7,300 lines, huge and
shared), Aurora tokens in `web/src/styles/aurora.css`, and
`web/src/styles/premium.css` re-tinting with `!important` (AGENTS.md known
gap: "say which layer a style change edits, or the next fix fights the last
one"). Tonight's ship already had to fight one of these — the miniplayer CSS
comments in `player.css:1764-1767` show `premium.css`'s
`.pro-player-root { background: #000 !important }` being deliberately kept
working *for* the feature instead of fighting it.

**Which layer future edits target (the standing rule):**
- New UI CSS goes in the **per-area file** that owns the surface
  (`player.css`, `home.css`, `catalog.css`, `details.css`, `shell.css`,
  `search.css`) — `DESIGN_SPEC` §6; that is where CH-6's miniplayer and
  portrait work went (`web/src/styles/player.css`).
- `aurora.css` = **lead-owned tokens only**; no component rules appended.
- `premium.css` = **theme re-tint + phone touch-ergonomics blocks only** —
  the ERR-27 pattern (a control that fails 44px on phones joins the
  `@media (max-width: 768px)` ergonomics block there).
- `App.css` = **legacy; never append new rules**; touch an existing rule
  only when the fix genuinely lives there, and say so in the CH- row.

### D2. AppUpdateModal renders ABOVE the open player / mini window (P2; flagged by the shell teammate tonight)

`AppUpdateModal.jsx:127-146` paints a full-viewport fixed overlay at
`zIndex: 99999999` with an 88% black + 12px-blur backdrop; the player root
sits at `z-index: 1000` (`player.css:34`). The render gate at
`App.jsx:2280` (`availableUpdate && showUpdateModal`) has **no playback-state
condition**, so an OTA prompt mid-session covers the immersive player — and
with 2.11.0 it covers the whole screen *above the mini corner window*,
killing the browse-while-watching flow it just shipped. CH-6's blast radius
explicitly listed "overlay stacking (AppUpdateModal vs corner window)";
ERR-8 history shows this modal's state logic is version-sensitive.
**Fix direction (needs one decision, then a small change):** suppress/queue
the prompt while `activePlayingMovie` is set (surface it on player close)
and/or drop the modal's z-index below the player surface; then re-gate with
the update path + both baselines' configs.

### D3. focus-visible in tv-mode is styled but unproven — and the TV gate for tonight's ship has not run (P2)

The styling exists: global ring `aurora.css:133`, tv-mode amber override
`premium.css:1390-1399`. But no automated row proves it: the `tv 1920 1080`
audits measure layout/contrast only, and the **tvMode focus matrix is a
manual row**. Worse for tonight: CH-6's recorded gate ran **no TV rows** (its
gate: flows desktop+mobile, ui-audit mobile ×2 themes, play-trace, security,
parity, fs-sync — no `tv` audit, no focus matrix), despite
`VideoPlayer.jsx`/`App.jsx` being shared territory (Skills/teams.md:
every affected team runs its own platform rows). Concrete D-pad risks from
the new code: `tvMode.js:85-88,101,114` disables the spatial navigator
whenever `.pro-player-root` exists — including the **mini window** — while
`VideoPlayer.jsx` simultaneously suspends its own key handling when
minimized (`1399, 1423, 1441, 1449-1450, 1490, 1579`); on a remote, arrows
may do nothing while the corner window is up, and the minimize entry button
(`ply-mini-btn`, `VideoPlayer.jsx:2944`) is only reachable while the bottom
bar is visible. **Action:** first daily watch runs the `tv` audits; the TV
team's manual focus matrix (D-pad: open player → reach controls → minimize →
expand → close) must be run once on build 106 and its result recorded here.

### D4. Reduced-motion coverage is convention-only — no gate asserts it (P3, latent)

Coverage today is a scatter of per-file blocks — `aurora.css:538` (global),
`App.css:7260,7310`, `details.css:984`, `home.css:449`, `premium.css:708,
836, 966, 1102, 1536`, `player.css:1449` (player-wide) + `player.css:1912`
(the mini root morph), plus the JS listener in `HeroBillboard.jsx:18-23`.
The convention held for tonight's ship (the miniplayer's morph and chrome
animation are both collapsed under reduce). But nothing *checks* it: the
audit never emulates `prefers-reduced-motion`, so the next animation that
forgets its rule ships silently. **Action:** add a watch assertion — a
`probe.mjs` pass with reduced motion emulated asserting no animation/
transition >1ms on key surfaces — until then, the signature checklist in §1
is the only guard.

### D5. The mini window at very small viewports (P3)

`--ply-mini-w: min(46vw, 240px)` (`player.css:1784`) has **no lower clamp**.
The two 44px corner buttons — close at `top:0 right:0`, expand at
`bottom:0 right:0` (`player.css:1875-1901`) — **collide once the window is
under 88px tall**, i.e. below ~340px viewport width (46vw·9/16 < 88px). At
360px (the audited phone width) they just clear each other (165.6×93px
window); below that — foldable cover displays, split-screen, shrunk desktop
windows — the hit areas overlap and the title chip
(`max-width: calc(100% - 56px)`) becomes unreadably small. **Fix direction:**
a floor on the window width (e.g. `clamp(160px, 46vw, 240px)`) plus a
one-off `probe.mjs` check at 280–340px, then add that width to the watch's
spot list.

### D6. Touch-target audit results — clean at baseline, with the ERR-27 lesson attached (P3, monitoring)

Tonight's baselines: **0 small targets** on both mobile dark (0/380 checked)
and desktop dark (0/788). The standing lesson from ERR-27 (audio-edition
pills at 24–27px, caught only because the audited title happened to carry
audio editions): *a clean run on one title does not clear a class* — per-title
data variance hides controls. The watch keeps the full-catalog audit as the
detection net; the signature checklist (§1) is the prevention net: every new
interactive control joins the phone touch-ergonomics block in `premium.css`
at birth, not after a run catches it.

## 5. The smoothness mandate (60fps)

Playback and navigation must hold **60fps on capable devices**. Rules:

- **Proof over opinion.** Measure with `qa/fps-probe.mjs`
  (requestVideoFrameCallback deltas during real playback) **before and after
  any optimization**; only proven jank gets fixed, and only fixes that
  measure faster get kept.
- **Standing rule — during active playback, only compositor-friendly
  properties animate:** `transform` and `opacity` only; no
  `backdrop-filter`/box-shadow animation work in the playback surface; the
  video element stays on its own layer; hls buffer/ABR tuned for steady
  decode.
- Tonight's miniplayer already follows the rule: the root morph animates
  `top/left/width/height/border-radius` only on minimize/restore
  (`player.css:1773-1780`) — one candidate for a probe-driven revisit is
  promoting that morph to `transform` if the fps-probe ever shows dropped
  frames at the minimize boundary. Do **not** "optimize" it before the
  probe proves a problem.
- The `cold→shelves` boot figure belongs to `perf.mjs`, not the fps probe;
  treat every timing as idle-PC-only (ERR-22).

## 6. How Team UI/UX works

Same RAG, same gates as the three platform teams (`Skills/teams.md`):

1. **Search before touching:** `docs/error-register.md` (what broke —
   search the UI areas: `web-ui`, `tv`, `android`) + `docs/change-register.md`
   (CH- rows) + `docs/feature-registry.md`; read every hit before a fix.
2. **Record after changing:** every dispatched finding becomes **one
   `CH-<n>` row** in `docs/change-register.md`, tagged `ui` + **the platforms
   it touches** (`web/android/tv`) — the same platform-tag loop the other
   teams grep. A bug fix also writes an error-register row. The §1 signature
   goes in the gate column.
3. **Independent gate:** the implementer never signs their own gate. The
   gate runs the affected matrix rows from §2 (at minimum the changed
   platform's configs, both themes) plus `docs/verification.md` §18 rows for
   the touched files.
4. **Affected platform teams sign their own rows** for shared-file changes
   (`App.jsx`, `VideoPlayer.jsx`, the CSS layers): Team WEB/APP/TV each run
   and sign their platform QA rows before ship — UI/UX audits and fixes flow
   THROUGH the affected platform team's rows.
5. **Ship** follows the standing auto-ship authorization (AGENTS.md golden
   rule 5): gate green → version bump (both files) → build → restart →
   verify → registers → digest.
6. **This artifact is updated with every finding:** the scorecard (§3) after
   each daily watch, the debt list (§4) as items are fixed (with their
   `CH-`/`ERR-` references), the matrix (§2) when tools or configs change.

Membership: `ui-lead` (charter keeper + gate signature) + spawned UI devs per
finding. The three platform teams remain accountable for their surfaces.
