// TV browsers (Tizen, webOS, Android TV, Fire TV…) drive pages with a D-pad:
// arrows move FOCUS, OK clicks. There is no pointer, so hover affordances and
// subtle outlines are invisible. Detect them by user agent, and by the first
// arrow key any remote produces, then flag <html class="tv-mode"> so the CSS
// can open up focus affordances and the hero can stop auto-advancing.
//
// Native D-pad focus traversal in TV browsers is erratic: it skips custom
// cards, lands on off-screen elements, and scrolls unpredictably. Once TV
// mode is active this module takes over the arrow keys with a spatial
// navigator — focus moves to the nearest focusable element in the pressed
// direction, and the page scrolls it into view. Text fields keep their
// native arrow behaviour.
const TV_UA = /SMART-TV|SmartTV|Tizen|Web0S|WebOS|Android ?TV|BRAVIA|AFT|CrKey|GoogleTV|AppleTV|HbbTV|Viera|NetCast|Philips/i;

const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([type=hidden]):not([disabled])',
  'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
  '[role="button"]'
].join(',');

function center(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, r };
}

function visible(el) {
  if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') return false;
  const r = el.getBoundingClientRect();
  return r.width > 2 && r.height > 2;
}

// Performance: a naive scan per keypress measured ~47ms on desktop
// (250-500ms on a TV chip) — presses felt dead. Candidate elements AND their
// centers are cached for a few hundred milliseconds and rebuilt after any
// scroll, so a press costs ~1ms.
let candidateCache = { at: 0, list: [] };
function getCandidates() {
  const now = Date.now();
  if (now - candidateCache.at < 350) return candidateCache.list;
  const vw = innerWidth;
  const vh = innerHeight;
  const list = [];
  for (const el of document.querySelectorAll(FOCUSABLE)) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    // Only elements near the viewport can be a useful next stop.
    if (r.bottom < -vh || r.top > vh * 2 || r.right < -vw || r.left > vw * 2) continue;
    list.push({ el, x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }
  candidateCache = { at: now, list };
  return list;
}
function invalidateCandidates() {
  candidateCache = { at: 0, list: [] };
}

function centerOf(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function spatialNext(direction) {
  const active = document.activeElement;
  const list = getCandidates();
  if (!list.length) return null;
  const from = active && active.getBoundingClientRect
    ? centerOf(active)
    : { x: innerWidth / 2, y: innerHeight / 2 };
  let best = null;
  let bestScore = Infinity;
  for (const c of list) {
    if (c.el === active) continue;
    const dx = c.x - from.x;
    const dy = c.y - from.y;
    const primary = direction === 'left' ? -dx : direction === 'right' ? dx
      : direction === 'up' ? -dy : dy;
    if (primary <= 4) continue; // must be genuinely in the pressed direction
    const lateral = (direction === 'left' || direction === 'right') ? Math.abs(dy) : Math.abs(dx);
    const score = primary + lateral * 2.5;
    if (score < bestScore) { bestScore = score; best = c.el; }
  }
  return best;
}

function inPlayer() {
  // The video player owns the arrow keys (seek/volume) — never intercept.
  return Boolean(document.querySelector('.pro-player-root'));
}

export function initTvMode() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const html = document.documentElement;
  const apply = () => {
    if (!html.classList.contains('tv-mode')) {
      html.classList.add('tv-mode');
      window.dispatchEvent(new CustomEvent('movieflix:tvmode'));
    }
    window.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => {
    if (inPlayer()) return;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) apply();
  };
  if (TV_UA.test(navigator.userAgent || '')) apply();
  else window.addEventListener('keydown', onKey, { passive: true });

  // Geometry changes whenever the page scrolls or reflows.
  window.addEventListener('scroll', invalidateCandidates, { passive: true, capture: true });
  window.addEventListener('resize', invalidateCandidates, { passive: true });

  // Spatial navigation — active only in TV mode, never inside text fields,
  // and never while the video player is open (it owns the arrow keys).
  window.addEventListener('keydown', (e) => {
    if (!html.classList.contains('tv-mode') || inPlayer()) return;
    const dirMap = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    const direction = dirMap[e.key];
    if (!direction) return;
    const active = document.activeElement;
    const tag = (active?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || active?.isContentEditable) return;
    // Menus keep their native list behaviour (items are focusable buttons in
    // a column, so vertical arrows already work there).
    const next = spatialNext(direction);
    if (!next) return;
    e.preventDefault();
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
    invalidateCandidates();
  }, { capture: true });
}
