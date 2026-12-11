# MovieFlix QA suite

Repeatable, dependency-free test harnesses for the MovieFlix web app. They
drive a real browser (Edge, over the Chrome DevTools Protocol) and report
measured results — nothing here is a mock.

This closes the "no automated test suite" gap in `AGENTS.md`. Run the
relevant suite after any change and before a release.

## Requirements

- Node 20+ (no npm packages needed — the scripts use only built-ins)
- Microsoft Edge at the default install path, or set `EDGE_PATH`
- The server running (`http://localhost:5000`), or set `BASE_URL`

## Suites

| Command | What it proves |
|---|---|
| `node qa/ui-audit.mjs <name> <w> <h> <dsf> <mobile 0\|1> <dark\|light>` | Layout health of every tab: horizontal overflow, truncated headings, touch targets under 44px, broken images, missing alt/labels, text contrast below WCAG AA (measured on real pixels, see below), console errors, failed requests |
| `node qa/flows.mjs <name> <w> <h> <dsf> <mobile 0\|1>` | Behaviour with assertions: search, detail pages, browser Back, My List CRUD (create/read/persist/delete), sort order, pagination, rapid tab switching, double-click, keyboard focus, **real video playback**, player controls, Continue Watching |
| `node qa/security-probe.cjs [base]` | Server hardening: response headers, admin auth, path traversal on subtitle routes (uses a harmless file), sensitive paths, body limits, rate limits, CORS |
| `node qa/play-trace.mjs <title>` | Play one title and trace it end to end: search result → detail → stream requests (status, time-to-first-byte) → video state |
| `node qa/perf.mjs [desktop\|mobile\|tv] [dark\|light] [cold\|warm]` | Start-up cost, measured: bytes by type, when the hero / first shelf / full catalog appear, every long task and Total Blocking Time (until the first shelf and after), LCP, CLS, heap, and the Play path (boot state → player code → first frame). `warm` reopens the profile the cold run left, like a phone/TV app being reopened |
| `node qa/catalog-parity.mjs [offline\|live]` | The compact catalog format is lossless: every field of every row is decoded with the web client's own decoder and compared with the full format |
| `node qa/content-filter-parity.mjs` | The content-policy scanners decide exactly as their original rule-by-rule implementation, on every title of the live catalog and on synthetic edge cases |
| `node qa/lookup-parity.mjs` | The catalog id index (O(1) Map) answers exactly like the old linear scan — every snapshot row plus 755 real id forms, including `mb_`-prefixed, missing-subject and duplicate ids |
| `node qa/security-probe.cjs [base]` | Server hardening: response headers, admin auth, path traversal on the subtitle routes (harmless file), SSRF refusals, sensitive paths, body limits, rate limits, CORS |
| `node qa/tools/compat-scan.mjs web/dist/assets` (+ `.selftest.mjs`) | The built bundle parses on old TV/box WebViews: newest JS requirement vs the Chrome-63 build target; self-test proves the scanner itself |
| `node qa/tools/fs-sync-scan.mjs server` | No synchronous filesystem call in a loop, a timer or a bulk-in-handler call — the shape of the 12-minute freeze (ERR-23). A `fs-sync-scan: ok — <reason>` comment next to the call is the only allowance |

### Recommended matrix

Full command list with expected results: `docs/verification.md` §18.

```
node qa/ui-audit.mjs desktop 1280 900 1 0 dark
node qa/ui-audit.mjs desktop 1280 900 1 0 light
node qa/ui-audit.mjs mobile   360 800 3 1 dark
node qa/ui-audit.mjs mobile   360 800 3 1 light
node qa/ui-audit.mjs tv      1920 1080 1 0 dark
node qa/ui-audit.mjs tv      1920 1080 1 0 light
node qa/flows.mjs   desktop 1280 900 1 0
node qa/flows.mjs   mobile   360 800 3 1
node qa/security-probe.cjs
node qa/catalog-parity.mjs live      # after a server restart
node qa/lookup-parity.mjs            # after touching id resolution
node qa/content-filter-parity.mjs    # after touching the content filters
node qa/perf.mjs desktop && node qa/perf.mjs desktop dark warm
node qa/tools/compat-scan.mjs web/dist/assets   # after a web build
node qa/tools/fs-sync-scan.mjs server           # after a server change
```

### Exploring

| Tool | Use |
|---|---|
| `node qa/probe.mjs "<js expression or file>" [w h dsf mobile theme tab-hash]` | Ask the running app anything: computed styles, geometry, what is painted where. Read-only. `PROBE_SHOT=<png>` saves the viewport; add `PROBE_CLIP=x,y,w,h,scale` to zoom a region; `PROBE_TRACE=1` records what the page shows every 200 ms in `window.__mfTrace`; `PROBE_METRICS=1` reproduces the audit's viewport |
| `node qa/tools/png-pixels.mjs <png> <scale> x,y …` | Read pixels out of a screenshot; `--magenta x0,y0,x1,y1` finds text painted in an audit debug frame; `--find r,g,b,tol x0,y0,x1,y1` finds any colour |

### Options

- `AUDIT_PAGES=home,movies,detail` narrows `ui-audit.mjs` to the pages being
  worked on. `AUDIT_DEBUG=1` saves the exact frames it measured
  (`%TEMP%\mf-shots\audit-frame-*.png`) and prints sample coordinates and
  stroke-ownership verdicts.
- `PERF_PROFILE=1` adds a CPU profile to `perf.mjs` and prints where the main
  thread's own time goes.

## How the contrast check works (and why to trust it)

`ui-audit.mjs` does not infer contrast from CSS alone, but it does not trust
pixels blindly either. Per screen it takes frames with the text hidden and
forced to magenta, plus one natural frame, and decides per element:

- A pixel that differs between the hidden and forced frames is a glyph stroke
  that really reaches the screen. Text scrolled under the fixed header, faded
  by a rail mask or covered by a sheet is therefore **not measured** (it is
  reported as "hidden under overlays"). Strokes are also attributed to their
  topmost element, so a hidden chip's box cannot be credited with the
  header's pixels.
- **Flat surface** (one colour holds ≥ 60 % of the pixels next to the
  strokes in the text-hidden frame): the computed text colour — with every
  ancestor's opacity folded in — against that one surface colour, by the WCAG
  formula, the way axe and Lighthouse do it. Sampling means around thin dark
  letters on a light page used to read the anti-aliasing fringe as background
  and under-report (4.2:1 measured for a 6.0:1 label).
- **Over artwork or a gradient** (no single colour): the 10th percentile of
  the contrast sampled around each owned stroke — a word that is unreadable
  over part of its background is still caught.
- **Gradient-filled glyphs** (`background-clip: text`): neither frame shows
  the glyph's colour, so each strongly painted stroke pixel of the natural
  frame is compared with the pixel under it in the hidden frame. This is what
  caught the light-theme Top-10 numeral painting as a dark box with an
  invisible digit (ERR-24).

`AUDIT_DEBUG=1` saves, per flagged element, a zoomed strip — as designed |
text hidden | text forced — so every failure can be judged by eye, plus the
raw frames per pass. Early versions sampled one pixel at each element's
centre and reported hidden text as failures; those results were noise.
Emoji and punctuation alone are skipped (not text to be read).

## Reading the results

`flows.mjs` prints one `PASS` / `FAIL` line per test with the measured value
that failed. Two lines are information only: cold-boot performance
(time to shelves, FCP, LCP, CLS, long tasks) and time-to-first-frames.

A `FAIL` is only trustworthy once the test itself has been checked — a
failure early in the run can cascade (for example, a Back test that leaves
the page). The suite reloads the app after any Back test for that reason.

## Safety

- Every suite uses a throwaway browser profile and never logs in to anything.
- **Every harness ends its browser through `qa/tools/browser-cleanup.mjs`,
  never `proc.kill()`.** On Windows the `msedge.exe` handle that `spawn()`
  returns is a launcher that starts the real browser and exits at once, so
  `kill()` reaches nothing: eight runs once leaked 75 processes (2.4 GB) and
  twelve profile folders (3 GB), which paged the live server out (ERR-21).
  `browserCleanup(proc, PROFILE, EDGE)` ends the run's own processes by
  profile path, also from a `process` `exit` hook; verification §18 rows
  10–11 check that nothing is left.
- `security-probe.cjs` is read-only against a server you own. Its traversal
  check requests `server/package.json` — a non-sensitive file — and never
  requests secrets. It never triggers a catalog refresh or a scan. Point it
  at a server you control only, and disclose to the owner before running it
  against a hosted fallback.
- `flows.mjs` writes only to its own browser profile's localStorage
  (the My List test) and streams under a minute of video.

## Sandbox bed (test server changes without touching the live server)

`%TEMP%\mf-server-test\` holds `sandbox-preload.cjs` plus a copy of the
catalog snapshot. The preload runs the real, unmodified `server/index.js`
but: binds `127.0.0.1:5057` only, points `CACHE_DIR`/logs at the temp
folder, serves the snapshot copy instead of the live one, **blocks every
write into the project directory**, and blocks outbound connections except
the poster CDN hosts in `MF_SANDBOX_ALLOW_HOSTS`.

```
cd "$env:TEMP\mf-server-test"
$env:MF_SANDBOX_ALLOW_HOSTS = 'pbcdnw.aoneroom.com,pbcdn.aoneroom.com'
node --require ./sandbox-preload.cjs "E:/projects/My Streaming Services/server/index.js"
```

Then run any suite with `$env:BASE_URL = 'http://127.0.0.1:5057'`. This is how
the ERR-23 fixes, the catalog route and the security probe were proven before
recommending a live restart. It cannot reach the MovieBox API, so stream
resolution and `play-trace.mjs` still need the real server.

## Known limits

- Chromium/Edge only. Other engines (older Samsung/LG TV browsers) are not
  covered — see the compatibility notes in the audit report.
- Screenshots are written to the OS temp folder (`mf-shots`), not the repo.
- The audit measures the page at rest, but very long staggered entrance
  animations (hundreds of cards on a big tab) can outrun even the 10-second
  settle budget; a run that still prints "was still animating" may include
  mid-fade measurements — re-measure that tab before believing a failure
  (the settled colours can be verified from the DOM by the WCAG formula).
