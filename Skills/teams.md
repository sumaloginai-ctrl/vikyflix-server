# Platform teams — three products, one methodology

MovieFlix ships one shared React codebase to three products. This charter splits
**ownership and accountability** per product surface, while every team follows
the SAME memory system and the SAME gates. It extends `AGENTS.md`; it never
overrides it.

## The three teams

| Team | Owns | Code territory (accountable for) | Platform QA rows |
|---|---|---|---|
| **WEB** | `vikyflix.uk` browser experience (desktop + mobile browsers) | `web/src` browser behavior, `server/` site-serving routes | ui-audit `desktop` + `mobile` (both themes), flows desktop+mobile, play-trace, perf, security-probe, catalog parity |
| **APP** | `uk.vikyflix.app` phone APK | `web/android` mobile flavor, `MainActivity`, phone-specific UX (gestures, PiP, OTA install) | flows mobile, ui-audit mobile ×themes, compat-scan (WebView floor), OTA manifest + `/download` checks, phone device checklist |
| **TV** | `uk.vikyflix.tv` Android TV app | `web/android` tv flavor, `web/src/tvMode.js`, TV focus navigation | ui-audit `tv 1920 1080` ×themes, tvMode focus matrix, `?platform=tv` manifest, TV device checklist |

**Shared territory rule:** `web/src/App.jsx`, `VideoPlayer.jsx` and the CSS
layers are shared. No team owns them exclusively — a change there is tagged
with EVERY affected team, and each affected team runs its own platform QA rows
before the change ships (the cross-team gate below).

## The same RAG (mandatory in all three teams, no exceptions)

1. **Search before touching:** `docs/error-register.md` (what broke before) +
   `docs/change-register.md` (CH- rows: what changed, blast radius) +
   `docs/feature-registry.md` (F- rows: which features live where).
2. **Record after changing:** one `CH-<n>` row per change (files, why, blast
   radius, gate results, status `in-progress → pending-deploy → live`); an
   error-register row if a bug was fixed.
3. **The memory loop is per-platform too:** each register row names the
   platforms it touches (`web/android/tv`); each team greps for ITS platform
   tag before working.

## The gates (identical for every team, G0–G4 per `Skills/orchestrator.md`)

1. Dev implements inside the assigned write scope (task board tags: `web:`,
   `app:`, `tv:`).
2. **Independent QA gate — per affected team:** the tester runs that team's
   platform QA rows (`qa/run-matrix.ps1 -Suite quick` is the baseline; the
   team adds its platform configs). The implementer never signs their own gate.
3. Cross-team changes: each affected team's tester signs its own row of the
   gate ("Team TV: tv ui-audit PASS — focus matrix clean").
4. Shipping follows the standing auto-ship authorization (AGENTS.md golden
   rule 5): gate green → version bump (both files) → build → restart → verify
   → registers → digest.

## Dispatch pattern (how the lead routes work)

- A request names a product → the lead spawns that team's developer with the
  team charter slice + the registers' relevant rows.
- A change touching shared files spawns **multiple** devs only with disjoint
  file scopes (never two agents on one file); otherwise one dev implements
  and every affected team verifies.
- Each team keeps a standing tester role: the lead or a spawned tester —
  never the implementer.

## Team artifacts (living, per platform)

- `docs/teams/web.md` / `app.md` / `tv.md` — each lead maintains: current
  features (from the feature registry), open risks for the platform, the
  platform's manual device checklist, and the last gate evidence.
- The daily failure watch reports platform-tagged incidents to the owning
  team in its digest.

## Team DESIGN (the fifth team — seasonal theme program)

Owns the **look**: monthly, complete visual themes that make the app feel new
(Christmas → New Year → festival calendar), while the current design stays the
permanent, untouchable baseline.

| Rule | Detail |
|---|---|
| **Additive, never destructive** | The current look is the `default` theme — no theme ever edits default rules. A season = ONE new CSS file + assets, every rule scoped under `[data-theme="<name>"]`, loaded by the theme engine only when active. |
| **Engine** | `GET /api/app/theme` (server constant, like the OTA manifest) tells clients the active theme; boot applies the attribute; `?theme=<name>` URL param previews any shipped theme without activating it. **Rollback = flip the constant to `default` — instant, no rebuild, no code revert.** |
| **Monthly cadence — SHOW FIRST, APPROVE THEN LAUNCH (owner rule, 2026-12-11)** | A theme NEVER activates on its own, no matter how long it waits. The ship sequence: gate → auto-ship **inert** → the ship digest MUST contain (a) screenshots of the theme active (mobile + desktop + TV class) and (b) the live preview link `vikyflix.uk?theme=<id>` for the owner's own devices. Then STOP and wait — the owner reviews in their own time (hours or days). Activation happens ONLY on the owner's explicit message ("approve" / "launch it"); a missing answer is never consent. Rollback stays one flip to `default`. |
| **Quality bar (non-negotiable)** | Every theme passes the full UI gate: ui-audit ×6 configs (WCAG-AA contrast on the NEW palette — festive colors fail audits easily), flows ×2, perf (decorations are compositor-only: transform/opacity; pause purely decorative effects during playback per the UI/UX 60fps mandate), reduced-motion respected, TV focus-visible stays legible in the new palette (tv-lead signs), APP gestures unaffected (app-lead signs). |
| **RAG** | Same loop; each theme is a `CH-` row tagged `design` + all platforms, with the rollback instruction written INTO the row. |
| **Assets** | v1 themes are hand-crafted SVG/CSS art (zero external cost, fully controlled). AI-generated hero art (the owner's Flow/Gemini session, proven Nov 5) is an optional premium upgrade per theme, owner-initiated. |
| **Membership** | `design-lead` (program keeper + roadmap) + per-theme designer/dev agents. |

Roadmap (design-lead maintains): December = **Christmas** (in flight), January
= New Year, then the festival calendar (owner's region: Pongal, Valentine,
summer, Diwali…).

## Team UI/UX (cross-platform, the fourth team)

A **cross-cutting** team — it does not own a platform; it owns the *experience
quality* on all three and the detection pipeline that finds regressions.

| Mandate | Detail |
|---|---|
| **Auto-detect** | The daily UI watch (scheduled, 09:45 IST) runs the full audit matrix: `qa/ui-audit.mjs` × 6 configs (desktop/mobile/tv × dark/light), `qa/perf.mjs`, `qa/fps-probe.mjs` — overflow, truncated headings, <44px targets, broken images, contrast below WCAG AA, console errors, long tasks/TBT, frame drops. Clean → `UI WATCH: clean`; findings → auto-dispatch per the failure-watch pattern (evidence brief → UI dev → independent gate → ship per the auto-ship authorization). |
| **Design authority** | Every UI change in ANY team gets the UI/UX gate signature: DESIGN_SPEC tokens only, `<Poster>` for artwork, both themes, reduced-motion, 44px targets, focus-visible. No signature → not done. |
| **Smoothness (60fps mandate)** | Playback and navigation must hold 60fps on capable devices. Proof over opinion: measure with `qa/fps-probe.mjs` (requestVideoFrameCallback deltas during real playback) before and after any optimization; only proven jank gets fixed — during active playback: compositor-only animations (transform/opacity), no backdrop-filter/shadow work in the playback surface, video on its own layer, hls buffer/ABR tuned for steady decode. |
| **RAG** | Same stores, same loop: search error/change/feature registers for UI areas; `CH-` rows tagged `ui` + affected platforms; the scorecard (baseline metrics) lives in `docs/teams/ui-ux.md`. |
| **Membership** | `ui-lead` (charter keeper + gate signature) + spawned UI devs per finding. The three platform teams remain accountable for their surfaces; UI/UX audits and fixes flow THROUGH the affected platform team's QA rows before ship. |
