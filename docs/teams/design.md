# Owner rule (2026-12-11, binding): SHOW FIRST, APPROVE THEN LAUNCH

No theme activates on its own — ever, no matter how long it waits. Every theme
ship digest MUST contain screenshots (mobile + desktop + TV class) AND the
live preview link (`https://vikyflix.uk?theme=<id>`) so the owner can try it on
their own devices. Then the theme WAITS, inert, for the owner's explicit
"approve" / "launch it" — hours or days, no timeout, no pressure, and silence
is never consent. Activation = flip the server constant + restart. Rollback =
flip back to `default`, instant.

# OWNER VERDICT on christmas v1 (2026-12-11, ~01:25 IST): REJECTED — PARKED

The owner previewed `?theme=christmas` and judged it: *"just background and
color only... it just as color change, nothing more"* — **not the
"completely new, not some polish" experience wanted.** Christmas stays inert
indefinitely; revisit is owner-initiated only.

**Lesson for every future theme attempt (binding):**
1. A token redefinition over the same structure reads as a re-tint — rejected.
   The owner wants a STRUCTURAL experience change: new hero/campaign layout,
   new sections, illustrated artwork (the Zepto-class reference from the
   Diwali era), player-surface treatment — a different *place*, not the same
   app wearing different clothes.
2. Real artwork matters: plan the owner's Flow/Gemini asset pipeline (proven
   Nov 5) for hero/campaign art BEFORE CSS work starts; hand-crafted SVG
   decorations alone are not enough for the "entire new" bar.
3. The engine, preview/rollback machinery and the SHOW-FIRST rule are all
   validated and stay — v1's failure was creative scope, not mechanism.

---

# Team DESIGN — the seasonal theme program (living artifact)

> Per `Skills/teams.md` §"Team DESIGN" (the charter) and §"Team artifacts".
> Maintained by `design-lead` (program keeper + roadmap). The current design is
> the permanent `default` theme and is **never edited destructively**. Read
> this before any theme dispatch; update it after every theme gate, every
> activation and every owner rollback.

## Mission

Team DESIGN owns the LOOK of all three products — `vikyflix.uk` (web),
`uk.vikyflix.app` (phone APK), `uk.vikyflix.tv` (TV APK). Each month the whole
app gets a complete visual season — Christmas now, New Year next, then the
owner's festival calendar — while the Aurora design language stays the binding
baseline (`web/DESIGN_SPEC.md`; `AGENTS.md` golden rule 3: the design spec is
binding, never invent a second visual language). A season changes the coat,
never the cut: **token values, art and one signature motion change; layout,
spacing, component shapes and behavior stay the spec.** One change ships three
times — every theme is designed and gated through the web, phone and TV
lenses in the same pass (`Skills/designer.md` §1) — and the owner can end any
season with one word.

## Non-negotiables (from the charter)

| # | Rule | Detail |
|---|---|---|
| 1 | **Additive, never destructive** | The current look IS the permanent `default` theme — no theme ever edits default rules or `web/src/styles/aurora.css` (DESIGN_SPEC §6: aurora.css is lead-owned). A season = **ONE new CSS file + assets**, every rule scoped under `[data-theme="<name>"]`, loaded by the theme engine only when active. |
| 2 | **Instant rollback** | The active theme is a server constant served by `GET /api/app/theme` (engine contract, like the OTA manifest pattern). **Rollback = flip the constant to `default` + single-instance restart — instant, no rebuild, no code revert.** The shipped theme CSS stays in the bundle, inert. |
| 3 | **Activation only by owner approval** | The owner previews any shipped theme via the `?theme=<name>` URL on the live site — preview never activates. A theme goes live ONLY via the owner's standing approval in the ship digest; `design-lead` never flips the constant unilaterally. |
| 4 | **Full UI gate per theme** | ui-audit ×6 configs (desktop/mobile/tv × dark/light — WCAG-AA on the NEW palette), flows ×2 (desktop + mobile, 28/28), perf on an idle PC only (ERR-21/ERR-22), decorations compositor-only (`transform`/`opacity`) and paused during playback (the UI/UX 60fps mandate), reduced-motion respected, TV focus-visible legible in the new palette, 44px targets, APP gestures unaffected. |
| 5 | **RAG, same loop as every team** | One `CH-` row per theme in `docs/change-register.md`, tagged `design` + all three platforms, with the **rollback instruction written INTO the row**. |

Engine status (2026-12-11): the theme engine and the first theme
(`christmas`) are **in flight** — two agents building in parallel; nothing
seasonal has landed yet (today `data-theme` carries only the light/dark mode,
per `Skills/designer.md` §1). Until they land, this file records the target
contract and the live in-flight scopes.

## The monthly cadence runbook

One breath: **design → build → gate → ship (inert) → owner preview → owner
approves → flip constant + restart → digest.**

| Step | Who | What | Done means |
|---|---|---|---|
| 1 · Design | `design-lead` + per-theme designer | Token proposal (which Aurora token VALUES change, per mode) + art direction (hand-crafted SVG/CSS pieces), written into the roadmap section below **before any CSS is written** | The proposal names every token it re-declares; a palette pre-check runs before build — palettes are cheap to measure (`qa/probe.mjs`), expensive to retrofit |
| 2 · Build | per-theme dev | ONE new scoped CSS file (e.g. `web/src/styles/theme-<id>.css`) imported by the engine, plus assets. Every rule under `[data-theme="<id>"]`; `aurora.css`, `App.css`, `premium.css` untouched | `cd web; npm run lint; npm run build` green |
| 3 · Gate | independent tester — never the implementer | Audits on a **scratch instance with the theme ACTIVE; production stays `default`**: the §18 sandbox bed (`qa/README.md` — real `server/index.js` at `127.0.0.1:5057`, writes to the project blocked), theme forced on via the engine's lever (sandbox constant or `?theme=` — whichever the landed engine ships). Run ui-audit ×6 on the NEW palette, flows ×2, perf, hygiene rows 10–11 (ERR-21) | All rows pass with the theme active and the audit output proves the NEW `data-theme` was measured (`qa/ui-audit.mjs` reports `documentElement.getAttribute('data-theme')`). `play-trace` runs on the real server via `?theme=<id>` (the sandbox cannot resolve streams) — production users still see `default`. TV focus matrix + phone gesture checks signed |
| 4 · Ship (inert) | auto-ship, golden rule 5 | Version bump (both files) → build → APK copy → restart → registers → digest. The theme ships in the bundle but the constant still says `default`: zero user-visible change | `CH-` row written (same session) |
| 5 · Owner preview | owner | Open the live site with `?theme=<name>` — any shipped theme previews without activating; no second deploy | Owner has seen it |
| 6 · Owner approves | owner | The standing approval names the theme in the digest | Recorded in the digest |
| 7 · Flip + restart | `design-lead`, per that approval | Change the server constant to `<name>`; single-instance restart (covered by the auto-ship restart authorization) | `GET /api/app/theme` answers `<name>`; all three clients boot the season on the PC primary + tunnel (the Render fallback serves older code — `docs/teams/web.md` risk 5 — and catches up on its next owner-gated deploy) |
| 8 · Digest | `design-lead` | Activation + gate numbers + the rollback instruction reported after the fact | Digest sent; `CH-` row status updated |

Timing rule: **next month's theme is designed, built, gated and shipped
INERT during the current month**, so the activation on day one is only a
constant flip + restart. A mid-month festival is the same one-line flip —
the engine makes "monthly" really mean "per festival" at zero extra risk.

### Rollback protocol (the owner says no)

1. Flip the constant back to `default` + single-instance restart — instant,
   no rebuild, no code revert. Users never see the theme again.
2. The shipped CSS stays in the bundle, inert (dead weight until the next
   build removes it, or the owner re-approves it next year).
3. Re-open the SAME `CH-` row with a dated note (register rule: same ID,
   never a new row) — "owner rollback <date>: constant → `default`".
4. `design-lead` records what was rejected (palette? motion? art?) in the
   roadmap row below so the next season avoids it. A theme id is never
   reused with a different look without a fresh gate.

## Roadmap — the owner's festival calendar

| Window | Theme id | Status | Direction |
|---|---|---|---|
| December | `christmas` | **in flight NOW** | fir-green night, candlelight gold + berry ember — details below |
| January 1 | `newyear` | next | midnight navy + champagne gold, sparkle accents |
| mid-January | `pongal` (Sankranti) | planned | harvest gold, sun motifs, marigold warmth |
| February 14 | `valentines` | planned | deep rose/burgundy, one romantic gradient, no pink wash |
| summer | `summer` | planned | daylight variant — the riskiest palette for AA |
| Diwali (lunar, Oct/Nov) | `diwali` | planned — **the richest theme** | lamp/diya, gold-amber-ember, maroon night — a proven sketch exists |

### December — `christmas` (in flight)

Two agents, parallel, disjoint scopes. **Future themes follow this shape:**

| Agent | Scope | Contract |
|---|---|---|
| Theme-engine dev | the engine, built ONCE, then never per-theme work again | Server constant + `GET /api/app/theme` (like the OTA manifest); boot applies the attribute; `?theme=<name>` previews any shipped theme without activating it; loads a theme's CSS only when active; rollback = constant flip to `default`. Shared territory (`server/` + the `web/src` boot path) — tagged for every team |
| Christmas theme dev | the first season | ONE new CSS file + hand-crafted SVG/CSS assets, every rule scoped under `[data-theme="christmas"]`; re-declares Aurora token VALUES only; no engine work |

Christmas art direction (as dispatched): a **deep fir-green night canvas**
(cold near-black with a green undertone replacing Aurora's indigo);
**candlelight gold + berry-red** accents, the berry taking over the
`--primary-gradient` role with full ember discipline (primary actions and
active states only); frost-glass surfaces with cool hairlines and warm edge
lights; hand-drawn SVG — a festive hairline of string lights, minimal
holly/wreath accents, compositor-only snowfall (`transform`/`opacity`) that
pauses during playback and becomes static art under reduced-motion.
Warm-white ink throughout — gold decorates, it is never text ink.

### January — `newyear`

Sparkle / midnight-gold: a deeper midnight-navy canvas, champagne gold as the
primary gradient, a hero greeting line, sparkle accents as one-shot entrances
— nothing looping (loops are reserved for the brand mark,
`Skills/designer.md` §7); confetti, if any, lives on the logo sheen only.
Flip on Jan 1.

### mid-January — `pongal` (Sankranti)

The first mid-month hand-off: harvest gold + sun motifs over the indigo
base, marigold warmth, sugarcane-green accents, a pongal-pot SVG as the
signature piece. Ships inert in the January build; the Jan-14 flip is a
constant change.

### February — `valentines`

Deep rose/burgundy, never a pink wash — one romantic gradient used with full
ember discipline; hearts appear only as brand-mark tilt and hairline
accents, not on every card.

### Summer — `summer`

Daylight variant — the riskiest palette for WCAG AA (bright canvas + bright
accents). Direction: keep the near-black cinema canvas, warm daylight-tinted
surfaces, cyan-water accents; budget double audit time and ship per-mode value
blocks from the start.

### Diwali — `diwali` (the owner's biggest festival → the RICHEST theme)

A proven sketch already exists: `preview/diwali-mobile.html` +
`preview/diwali-mobile.png` — a full mobile preview with
`data-theme="diwali"` demonstrating the token-redefinition shape: same
layout/system, only tokens, logo, greeting and one signature "lamp" motion
change. Palette from the mock: deep indigo-violet night (`--bg-base #0c0718`),
gold `#f6c453` accents and an amber-ember primary gradient
(`#ffd166 → #ff9f1c → #ff6b3d`), maroon `#8b1e3f`, warm off-white ink
`#f8f3e6`, a diya lamp with a
compositor-friendly flicker (`transform`/`opacity`), gold festive hairline.
Plan the richest treatment here: hero lamp art, greeting + countdown chip,
per-shelf marigold accents — and the natural first candidate for
owner-initiated AI hero art. Diwali is lunar (Oct/Nov) — confirm the exact
date with the owner each year and gate the theme before it.

## Theme standards

### Token-redefinition approach (how a theme may change the app)

- A theme re-declares the **VALUES of the existing Aurora token names**
  (`--bg-*`, `--border-*`, `--edge-light`, `--primary*`, `--accent-*`,
  `--text-*`, `--shadow-*` — full list in `web/DESIGN_SPEC.md` §2 and
  `Skills/designer.md` §4) under its own `[data-theme="<id>"]` scope, in its
  own new file. It NEVER edits `aurora.css`, `App.css` or `premium.css`
  (DESIGN_SPEC §6 — aurora.css is lead-owned; the three stacked CSS layers
  already fight each other, `docs/teams/web.md` risk 2).
- The design language stays the DESIGN_SPEC baseline: layout, spacing, type
  scale, radii, component shapes, motion curves and durations are NOT theme
  material. A season changes the coat, never the cut.
- Light/dark interplay: today `data-theme` carries the light/dark mode
  (`Skills/designer.md` §1 — set in `App.jsx`, stored as `vickyflix_theme`).
  The ×6 audit runs dark AND light configs, so a seasonal palette must be
  legible in BOTH modes: where one set of values cannot pass AA in both, the
  theme file carries per-mode value blocks under its attribute. The engine
  owns how the seasonal attribute composes with the mode attribute; the theme
  file only re-declares values.
- Ink rules that survive any palette: chips on the primary gradient keep dark
  ink (`Skills/designer.md` §9); `--text-dim` stays above WCAG AA 4.5:1 on the
  canvas (the `aurora.css` comment says why); hero scrims, the detail hero
  and player chrome stay dark by design, and the player's `--ply-*` locals
  stay achromatic — a theme touches the playback surface at most through the
  primary action accent.

### Asset policy

- **v1 themes are hand-crafted SVG/CSS art** — zero external cost, fully
  controlled, shipped in the bundle and loaded only when active.
- **Optional AI hero art** is generated only in the owner's own Flow/Gemini
  session (proven Nov 5, per the charter) and only when the owner initiates
  it. `design-lead` may propose it; the team never generates or requests
  external art on its own.
- No new dependencies, no external font/asset URLs — the Diwali mock shows a
  full season needs nothing beyond tokens + SVG + one keyframe family.

### Contrast discipline (the #1 gate-killer)

Festive palettes fail WCAG easily. Mandatory reading before proposing any
palette (`docs/error-register.md`):

- **ERR-16** — a cinematic re-tint broke AA in both themes (93 of 767
  measured elements in dark) because it restyled without measuring against
  stacked backdrops.
- **ERR-24** — light-theme gradient-filled glyphs (`background-clip: text`)
  painted as invisible boxes; the audit's gradient-glyph method caught it.
- **ERR-26** — text floating over artwork passed computed-style checks and
  still failed real pixels (4–4.5:1 over poster patches); the pixel review
  strips at the 10th percentile caught it.

Rules, from that history:

1. **Every theme ships its own audited palette** — values are chosen against
   their real surfaces, never borrowed from another theme's rule.
2. **Ink that floats over art gets its own solid surface or an over-art ink**
   (ERR-26's prevention rule).
3. **The gate is the pixel audit, not computed styles**: `qa/ui-audit.mjs`
   measures real pixels — flat surfaces by the WCAG formula, over-artwork at
   the 10th percentile around owned strokes, gradient glyphs stroke-by-stroke
   (`qa/README.md` §"How the contrast check works"). Judge every flagged
   element with `AUDIT_DEBUG=1` strips before "fixing" it.
4. A contrast failure is only trusted once the review strip agrees (ERR-16's
   prevention rule).

### Motion under themes

- Decorations are **compositor-only**: `transform` / `opacity`. No
  backdrop-filter, no shadow animation, no layout-thrashing effects (the
  UI/UX 60fps mandate; jank claims are proven with `qa/fps-probe.mjs`).
- Purely decorative effects (snowfall, sparkles, flames) pause during
  playback; the playback surface keeps its 60fps budget.
- Nothing loops except the brand mark (logo sparkle/sheen/tilt —
  `Skills/designer.md` §7). TV additionally forbids infinite shimmer and any
  blur/glass reliance (`Skills/designer.md` §11).
- Every decorative animation is gated by
  `@media (prefers-reduced-motion: no-preference)`; the reduced-motion state
  is designed static art, never a broken frame.

### Naming

Theme ids are lowercase ASCII: `christmas`, `newyear`, `pongal`,
`valentines`, `summer`, `diwali`. The engine attribute `[data-theme="<id>"]`,
the `?theme=<id>` preview param and the `CH-` row all use the same id
(`preview/diwali-mobile.html` already follows it). One word, never
capitalized, never hyphenated (`newyear`, not `new-year`).

## How Team DESIGN works

### The same RAG loop (no exceptions)

1. **Search before touching**: `docs/error-register.md` (the contrast rows
   ERR-16/24/26 are mandatory; ERR-21/22 before any timing claim) +
   `docs/change-register.md` (previous theme rows) + the in-flight
   `docs/feature-registry.md` once it lands; grep the `design` tag.
2. **Record after changing, same session**: ONE `CH-<n>` row per theme —
   Area tagged `design` + platforms `web/android/tv` (a theme ships to all
   three products); blast radius stated honestly ("the entire UI shell on
   all platforms WHEN active; inert while the constant says `default`");
   QA-gate column with paste-worthy numbers (the CH-6 row is the shape);
   and the **rollback instruction written INTO the row**: "flip the theme
   constant to `default` + restart; shipped CSS stays inert." Status
   `in-progress → pending-deploy → live`; an owner rollback reopens the same
   row with a dated note, never a new row.
3. One writer at a time in each register (register rule).

### The design-gate signature interplay (Team UI/UX owns the signature)

Per `Skills/teams.md` §"Team UI/UX" — every UI change in ANY team gets the
UI/UX gate signature; **no signature → not done**. A seasonal theme's gate
splits the signature across the platform leads:

| Signer | Signs | Proof they demand |
|---|---|---|
| **ui-lead** | palette + contrast + a11y | ui-audit ×6 on the NEW palette, 0 below AA, `AUDIT_DEBUG` strips for anything flagged; 44px targets intact; focus-visible legible; reduced-motion respected |
| **tv-lead** | TV legibility | `ui-audit tv 1920 1080` dark + light on the new palette; focus ring + card lift unmistakable at 10 feet; no blur/glass/infinite-shimmer reliance |
| **app-lead** | gesture non-interference | miniplayer swipe, PiP, portrait playback, dock and 44px targets unaffected by decorations; `ui-audit mobile` ×2 clean |

The implementer never signs their own gate (charter gate rule 2).
`design-lead` assembles the three signatures into the `CH-` row before the
inert ship.

### Membership

- `design-lead` — program keeper: this file, the roadmap, palette proposals,
  the cadence, the owner-preview relationship; dispatches per-theme
  designer/dev agents with disjoint write scopes (one agent per theme file;
  the engine has its own scope).
- Per-theme designer/dev agents — one season each, per this runbook.
- The engine, once landed, is shared infrastructure (constant + boot path =
  shared territory, tagged for WEB/APP/TV per `Skills/teams.md`).
