# App.jsx wiring for offline Downloads (handoff patch)

**Status: ALREADY APPLIED in the working tree** (verified 2026-12-11 20:30 IST;
`npm run build` green at 20:28 with these hunks plus dev-push's
NotificationsPanel/`?open=` work in the same file). This file exists so the
lead can verify nothing was clobbered by concurrent edits. If a hunk is
missing, apply it at the quoted anchor.

Line numbers are from `web/src/App.jsx` at 20:30 IST; anchors are the source of
truth. There is exactly ONE instance of each.

| # | Anchor (search for this) | Added lines / change |
|---|---|---|
| 1 | `const VideoPlayer = React.lazy(() => import('./VideoPlayer'));` | after it:<br>`// Offline library (download engine + Downloads screen) is its own on-demand`<br>`// bundle: nothing on boot pays for storage code, and the engine stays out of`<br>`// the player chunk. Entry point: the My List header (44px Downloads button).`<br>`const DownloadsView = React.lazy(() => import('./components/DownloadsView'));` |
| 2 | lucide import list ending `MonitorSmartphone` | added item `Download,` (line 44) |
| 3 | `const [cwSyncTick, setCwSyncTick] = useState(0);` | after it:<br>`// Offline Downloads screen (on-demand bundle; state/queue live in src/offline).`<br>`const [isDownloadsOpen, setIsDownloadsOpen] = useState(false);` (line 497) |
| 4 | `if (isSearchOpen) { setIsSearchOpen(false); return true; }` inside `runBack` | comment + `if (consumeBack()) return true;` stays, then:<br>`if (isDownloadsOpen) { setIsDownloadsOpen(false); return true; }` (line 559). The dependency array gains `isDownloadsOpen` (line 562). |
| 5 | `const navDepth =` block | `(isCwSyncOpen ? 1 : 0) + (isDownloadsOpen ? 1 : 0) +` (line 602) |
| 6 | `{!selectedSeriesForDetails && !selectedMovieForDetails && !activePlayingMovie && (` | add `&& !isDownloadsOpen` (line 1695); inside `Navbar onTabChange` add `setIsDownloadsOpen(false);` (line 1700) |
| 7 | `<main className={`cine-main-viewport ${...}`}>` | add `|| isDownloadsOpen` to the `is-bleed` condition (line 1734) |
| 8 | `{selectedSeriesForDetails ? (` (main viewport ternary) | becomes `{isDownloadsOpen ? (<React.Suspense fallback={<div className="all-movies-empty" role="status"><Download size={50} /><h3>Opening downloads</h3><p>Getting your offline library ready…</p></div>}><DownloadsView items={watchlistMovies} catalogItems={allCatalogMovies} onBack={...} onBrowse={...} /></React.Suspense>) : selectedSeriesForDetails ? (` — full block at lines 1763–1790 |
| 9 | `<BottomNav ... onTabChange={(tab) => {` | inside handler add `setIsDownloadsOpen(false);` (line 2360) |
| 10 | My List `SectionHead ... action={( <button ... MonitorSmartphone ... /> )}` | the single CW-sync button becomes a fragment containing that button plus:<br>`<button type="button" className="vf-btn ghost" onClick={() => setIsDownloadsOpen(true)} aria-label="Open downloads" title="Downloads" style={{ marginLeft: '8px', width: '44px', padding: 0, flexShrink: 0 }}><Download size={17} /></button>` (lines 2295–2310) |

Notes for the lead:

- The Downloads screen is a **lazy** chunk (`DownloadsView-*.js`, ~43 kB) so the
  boot bundle only gained the 4-line lazy import + tiny state/conditional.
- `onBrowse` closes Downloads and sets `activeTab('home')`.
- While `isDownloadsOpen` is true the Navbar is hidden and the main viewport is
  full-bleed; the BottomNav stays (consistent with detail pages) and its tab
  handler closes the screen.
- Back chain order is deliberate: sheets inside Downloads register a
  `useBackHandler` in `src/offline` UI, so `consumeBack()` runs before the
  `isDownloadsOpen` check — Back closes the picker/player first, then the
  library, then the tab.
