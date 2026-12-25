import { useEffect } from 'react';
import { IS_NATIVE_APP } from './config';

/**
 * Android TV support: D-pad spatial navigation + TV performance mode.
 *
 * TV remotes send Arrow keys + Enter + Back. The web content is mostly
 * clickable <div>s which a remote cannot operate, so we:
 *  1. Detect TV devices (dedicated TV APK appends "MovieFlixTV" to the
 *     WebView UA; TV device UAs and ?tv=1 also count).
 *  2. Add `tv-mode` to <html> — CSS shows a bold focus ring, scales the
 *     focused card, and disables GPU-heavy effects (backdrop-filter,
 *     infinite shimmer animations) that stall weak TV GPUs.
 *  3. Implement spatial navigation: arrows move focus to the nearest
 *     focusable element in that direction, the focused card is scrolled
 *     cleanly into view (clear of the sticky header and bottom dock),
 *     and Enter/Space clicks whatever is focused — even plain div cards.
 */

// TV-ish user agents: dedicated TV APK ("MovieFlixTV"), Android TV / Google TV,
// Samsung Tizen, LG webOS, Fire TV, Apple TV, HbbTV and generic Smart-TV UAs.
const TV_UA = /MovieFlixTV|SMART-TV|SmartTV|Tizen|Web0S|WebOS|Android ?TV|GoogleTV|Google ?TV|BRAVIA|AFT[A-Z]?|FireTV|Fire ?TV|CrKey|Chromecast|AppleTV|HbbTV|Viera|NetCast|Philips|MiTV|PatchWall|SHIELD|NVIDIA/i;

const hasTvQuery = () => {
  try { return new URLSearchParams(window.location.search).get('tv') === '1'; } catch (e) { return false; }
};

export const IS_TV = (() => {
  if (typeof window === 'undefined') return false;
  if (hasTvQuery()) return true;
  return TV_UA.test(navigator.userAgent || '');
})();

// Some TV browsers mask their UA (plain Android/Chrome). A big screen with no
// hover and no fine pointer is a TV-like environment: the first arrow key
// switches TV mode on, exactly like the old tvMode.js detector did — but this
// module stays the ONLY spatial navigator (two navigators fighting over one
// keypress moved focus twice; owner report 2026-12-15).
function tvEnvLikely() {
  if (typeof window === 'undefined') return false;
  if (hasTvQuery()) return true;
  if (TV_UA.test(navigator.userAgent || '')) return true;
  try {
    const big = Math.max(window.innerWidth, window.innerHeight) >= 1024;
    const noHover = window.matchMedia('(hover: none)').matches;
    const noFine = window.matchMedia('(pointer: fine)').matches === false;
    return big && noHover && noFine;
  } catch (e) {
    return false;
  }
}

const FOCUSABLE = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled]):not([type=hidden])',
  'select:not([disabled])',
  '[tabindex="0"]',
  // click-target cards (divs/articles with onClick) used across the app
  '.cine-card',
  '.cat-card',
  '.moviebox-card',
  '.series-card',
  '.movie-list-item',
  '.continue-card',
  '.top10-poster-card',
  '.det-rec-card',
  '.det-rich-ep-card',
  '.det-ep',
  '.ep-num-btn',
  '.universe-tile-card',
  '.lang-hub-card',
  '.hist-card',
  '.hist-row-media',
  '.vf-nav-link',
  '.cine-dock-item',
  '.hub-filter-btn',
  '.menu-option'
].join(', ');

// Hidden hover-overlay quick-play buttons nested inside clickable cards steal
// D-pad presses (ArrowDown bounced between card and its own hidden button,
// taking 3+ presses per shelf). On TV, pressing OK on a card opens details
// where the Play button is immediately auto-focused.
const TV_SKIP_SELECTOR = '.cine-card-play-btn, .cat-card-play, .continue-play-circle, .continue-remove-btn, .top10-quick-play, .det-rec-play-pill, .det-rich-ep-play-overlay, .det-rich-ep-action-btn, .home-hero__rail-item';

const ROW_CONTAINER_SELECTOR = '.home-shelf, .det-recommendations-rail, .home-hero__actions, .det-cta-actions-row, .det-audio-pills-row, .det-seasons-bar';
const HORIZONTAL_RAIL_SELECTOR = '.home-shelf__track, .det-recommendations-rail, .det-audio-pills-row, .det-seasons-bar';

const CARD_SELECTOR = '.cine-card, .cat-card, .series-card, .moviebox-card, .continue-card, .top10-poster-card, .movie-list-item, [tabindex="0"], button:not([disabled])';

const MODAL_ROOT_SELECTOR = '.det-modal-overlay, .cw-modal-overlay, [role="dialog"][aria-modal="true"]';

/** Normalize keyboard events across desktop browsers and Android TV remotes
 *  (MiTV / Fire TV / webOS / Tizen emit keyCode 19-23, 66, 4, or legacy names). */
function normalizeDirection(e) {
  const k = e.key;
  if (k === 'ArrowUp' || k === 'Up') return [0, -1];
  if (k === 'ArrowDown' || k === 'Down') return [0, 1];
  if (k === 'ArrowLeft' || k === 'Left') return [-1, 0];
  if (k === 'ArrowRight' || k === 'Right') return [1, 0];
  switch (e.keyCode) {
    case 19: case 38: return [0, -1]; // DPAD_UP
    case 20: case 40: return [0, 1];  // DPAD_DOWN
    case 21: case 37: return [-1, 0]; // DPAD_LEFT
    case 22: case 39: return [1, 0];  // DPAD_RIGHT
    default: return null;
  }
}

function getActiveModal() {
  const modals = [...document.querySelectorAll(MODAL_ROOT_SELECTOR)].filter((el) => {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  });
  return modals.length ? modals[modals.length - 1] : null;
}

function shouldSkipForTv(el) {
  if (!el || !el.isConnected) return true;
  if (el.matches && el.matches(TV_SKIP_SELECTOR)) return true;
  if (el.closest && el.closest('[aria-hidden="true"], .cine-card-hover-overlay, .cat-card-overlay, .continue-card-overlay, .top10-hover-overlay')) return true;
  return false;
}

function isRendered(el) {
  if (shouldSkipForTv(el)) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 2 || r.height <= 2) return false;
  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity || '1') <= 0.05) return false;
  return true;
}

function isVisible(el) {
  if (!isRendered(el)) return false;
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
}

function center(r) {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function collectCandidates(scope = document) {
  return [...scope.querySelectorAll(FOCUSABLE)].filter(isRendered).map((el) => {
    if (!el.hasAttribute('tabindex') && el.tabIndex < 0) el.setAttribute('tabindex', '-1');
    return el;
  });
}

/** Pick the best candidate strictly in the given direction from `cur`. */
function nearestInDirection(cur, candidates, dx, dy, preferVertical = false) {
  const from = center(cur);
  let best = null;
  let bestScore = Infinity;
  for (const el of candidates) {
    if (!el.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) continue;
    const c = center(r);
    const ddx = c.x - from.x;
    const ddy = c.y - from.y;
    const primary = dx !== 0 ? ddx * dx : ddy * dy;
    const cross = dx !== 0 ? Math.abs(ddy) : Math.abs(ddx);
    if (primary < 6) continue;
    // For vertical navigation, prefer the next row directly below/above over
    // a far-away element diagonally aligned.
    const score = preferVertical
      ? primary * 1.4 + cross * 0.85
      : Math.sqrt(primary) + cross * 2.2;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

/** Pick the card inside `items` whose horizontal center is closest to `targetX`. */
function closestByX(items, targetX) {
  let best = null;
  let bestDist = Infinity;
  for (const el of items) {
    if (!isRendered(el)) continue;
    const r = el.getBoundingClientRect();
    const d = Math.abs((r.left + r.width / 2) - targetX);
    if (d < bestDist) {
      bestDist = d;
      best = el;
    }
  }
  return best;
}

/** Ordered vertical zones across ANY shelf page (Home, Movies, Series, Genres,
 *  Languages) so 1 ArrowDown = exactly 1 shelf row everywhere. */
function getShelfZones() {
  const zones = [];
  const nav = document.querySelector('.vf-nav');
  if (nav) {
    const items = [...nav.querySelectorAll('a[href], button:not([disabled]), .vf-nav-link')].filter(isRendered);
    if (items.length) zones.push({ el: nav, items });
  }
  const heroActions = document.querySelector('.home-hero__actions');
  if (heroActions) {
    const items = [...heroActions.querySelectorAll('button:not([disabled])')].filter(isRendered);
    if (items.length) zones.push({ el: heroActions, items });
  }
  const shelves = [...document.querySelectorAll('.home-shelf')];
  for (const shelf of shelves) {
    const track = shelf.querySelector('.home-shelf__track') || shelf;
    const cards = [...track.querySelectorAll(CARD_SELECTOR)].filter(isRendered);
    if (cards.length) zones.push({ el: shelf, items: cards });
  }
  return zones;
}

/** Focus `el` and scroll it cleanly into view in ONE instant pass (no smooth
 *  scroll animations, no double layout thrash on weak TV WebViews). */
function focusAndReveal(el) {
  if (!el || !el.isConnected) return;
  if (!el.hasAttribute('tabindex') && el.tabIndex < 0) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
  const inRail = Boolean(el.closest && el.closest(HORIZONTAL_RAIL_SELECTOR));
  const r = el.getBoundingClientRect();
  const needsVert = r.top < 84 || r.bottom > window.innerHeight - 96;
  const needsHoriz = inRail && (r.left < 24 || r.right > window.innerWidth - 24);
  if (needsVert || needsHoriz) {
    el.scrollIntoView({
      block: needsVert ? 'center' : 'nearest',
      inline: inRail ? 'center' : 'nearest',
      behavior: 'auto'
    });
  }
}

/** Scroll the page (or the app's scrollable container, if it isn't the
 *  window) by one shelf row. Returns false when already at that edge. */
function scrollPageBy(dy) {
  let node = document.activeElement?.parentElement || null;
  let scroller = null;
  while (node && node !== document.body && node !== document.documentElement) {
    const cs = getComputedStyle(node);
    if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 4) {
      scroller = node;
      break;
    }
    node = node.parentElement;
  }
  const t = scroller || document.scrollingElement || document.documentElement;
  const atEdge = dy > 0
    ? (t.scrollHeight - t.scrollTop - t.clientHeight < 8)
    : (t.scrollTop < 8);
  if (atEdge) return false;
  t.scrollBy({ top: dy, behavior: 'auto' });
  return true;
}

export function useTvNavigation() {
  useEffect(() => {
    const html = document.documentElement;
    // ONE navigator for every TV surface (owner report 2026-12-15: the old
    // tvMode.js module added a second arrow-key navigator on top of this one,
    // so every remote press moved focus TWICE and the UI felt broken/messy).
    // tvMode.js is no longer imported; this hook owns detection + navigation.
    let tvActive = IS_TV;
    const activateTv = () => {
      if (tvActive) return;
      tvActive = true;
      html.classList.add('tv-mode');
      try { window.dispatchEvent(new CustomEvent('movieflix:tvmode')); } catch (e) {}
    };

    // Land focus on the primary Play button (or first visible card) shortly
    // after boot so the user immediately sees the remote cursor in the hero —
    // never on the corner brand logo (which reloads the app if clicked on Home).
    let bootFocus = null;
    let bootTries = 0;
    const scheduleBootFocus = () => {
      bootFocus = setTimeout(() => {
        if (html.classList.contains('tv-app-shell')) return;
        if (document.activeElement && document.activeElement !== document.body) return;
        const primary =
          document.querySelector('.det-page .det-play-primary-btn') ||
          document.querySelector('.home-hero__actions .vf-btn.primary');
        if (primary && isVisible(primary)) {
          focusAndReveal(primary);
          return;
        }
        // Wait briefly for the hero CTA to mount before settling on a shelf card.
        if (++bootTries < 16) {
          scheduleBootFocus();
          return;
        }
        const fallback =
          [...document.querySelectorAll('.home-shelf .cine-card, .home-shelf .cat-card, .home-shelf .top10-poster-card, .home-shelf .series-card')].find(isVisible) ||
          [...document.querySelectorAll(FOCUSABLE)].find((el) => !el.classList.contains('vf-brand') && isVisible(el));
        if (fallback) focusAndReveal(fallback);
      }, 250);
    };
    if (tvActive) {
      html.classList.add('tv-mode');
      scheduleBootFocus();
    }

    // Perf: scanning the whole DOM per key press is expensive on TV
    // chipsets, so the focusable-candidate list is cached briefly and
    // held-down keys (e.repeat) are rate-limited with instant scrolling.
    let candidateCache = null;
    let candidateCacheAt = 0;
    const CANDIDATE_TTL = 250;
    let lastMoveAt = 0;
    const REPEAT_MIN_MS = 90;

    let rafPending = false;
    const onKeyDown = (e) => {
      // Dedicated 10-foot TV shell (web/src/tv/TvApp.jsx) owns all navigation
      // and focus state when mounted — never fight it with DOM scraping.
      if (html.classList.contains('tv-app-shell')) return;
      const dir = normalizeDirection(e);
      const active = document.activeElement;
      // Not in TV mode yet: only a D-pad direction from a TV-like environment
      // (big screen, no hover/pointer, or a TV user agent) switches it on.
      // This same press then moves focus — never a dead first press.
      if (!tvActive) {
        if (!dir || !tvEnvLikely()) return;
        activateTv();
      }

      // Remote Back (LG webOS 461, Samsung Tizen 10009, GoBack/BrowserBack,
      // Android Back keyCode 4): outside the player it must behave like the
      // remote's Back — never leave the app. The player owns its own Back.
      const isRemoteBack = e.key === 'GoBack' || e.key === 'BrowserBack' || e.key === 'Back' ||
        e.keyCode === 461 || e.keyCode === 10009 || e.keyCode === 4;
      if (isRemoteBack) {
        if (document.querySelector('.pro-player-root')) return; // player handles Back
        e.preventDefault();
        if (document.querySelector('.sr-panel')) {
          try { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch (err) {}
          return;
        }
        const openModal = getActiveModal();
        if (openModal) {
          try { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch (err) {}
          return;
        }
        const depth = window.history.state && typeof window.history.state.mfNav === 'number'
          ? window.history.state.mfNav : 0;
        if (depth > 0) {
          try { window.history.back(); } catch (err) {}
        } else {
          // No nav depth: give stateful modals (menus, sheets) a chance to close.
          try { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch (err) {}
        }
        return;
      }

      // The video player owns the remote keys while it is open: Left/Right
      // seek, Up/Down volume, Enter/Space play-pause, Escape/remote-Back close.
      // Spatial navigation must not move focus and fight for the same press.
      if (document.querySelector('.pro-player-root')) return;

      // The search modal runs its own keyboard system (arrow-highlight +
      // Enter opens) — spatial navigation must not fight it.
      if (document.querySelector('.sr-panel')) return;

      // Let text inputs keep caret movement
      if (active && active.tagName === 'INPUT' && dir && dir[0] !== 0 && !e.altKey) {
        return;
      }

      // Enter/Space/DPAD_CENTER (keyCode 23 or 66 / Select / OK / Center) must
      // click div-based cards and native buttons reliably — Android TV WebViews
      // frequently emit keyCode 23 ("Unidentified") without synthesizing a click.
      const isConfirm = e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar' ||
        e.key === 'Select' || e.key === 'OK' || e.key === 'Center' ||
        e.keyCode === 23 || e.keyCode === 66;
      if (isConfirm) {
        const el = active;
        if (!el || el === document.body) return;
        const tag = el.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        const isNative = tag === 'BUTTON' || tag === 'A';
        // Standard desktop Enter/Space on a native button/link fires click natively;
        // Android DPAD_CENTER (23) and non-standard remote keys need explicit click().
        if (isNative && e.keyCode !== 23 && (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar')) return;
        e.preventDefault();
        e.stopPropagation();
        el.click();
        return;
      }

      if (dir) {
        if (rafPending) return;
        const now = Date.now();
        if (e.repeat && (now - lastMoveAt < REPEAT_MIN_MS)) return;
        lastMoveAt = now;
        rafPending = true;
        requestAnimationFrame(() => { rafPending = false; });
        e.preventDefault();

        // Modal focus trap: if an overlay modal (Update, CW Sync, etc.) is open,
        // keep D-pad focus strictly inside it so focus never leaks behind it.
        const activeModal = getActiveModal();
        if (activeModal) {
          const modalItems = collectCandidates(activeModal);
          if (!modalItems.length) return;
          if (!active || !activeModal.contains(active)) {
            focusAndReveal(modalItems[0]);
            return;
          }
          const mCurRect = active.getBoundingClientRect();
          const mNext = nearestInDirection(mCurRect, modalItems.filter((el) => el !== active), dir[0], dir[1], dir[1] !== 0);
          if (mNext) focusAndReveal(mNext);
          return;
        }

        const hasFocus = active && active !== document.body && active.isConnected && isRendered(active);
        const curRect = hasFocus
          ? active.getBoundingClientRect()
          : { left: window.innerWidth / 2 - 1, right: window.innerWidth / 2 + 1, top: 120, bottom: 122 };
        const curX = curRect.left + curRect.width / 2;

        // 1. Horizontal moves inside a row/shelf stay inside that row so Right
        //    never jumps diagonally into a different shelf (and reaches cards
        //    scrolled off the right edge of the rail).
        if (dir[0] !== 0 && hasFocus) {
          const rowEl = active.closest && active.closest(ROW_CONTAINER_SELECTOR);
          if (rowEl) {
            const rowItems = [...rowEl.querySelectorAll(FOCUSABLE)].filter((el) => el !== active && isRendered(el));
            const rowNext = nearestInDirection(curRect, rowItems, dir[0], 0, false);
            if (rowNext) {
              focusAndReveal(rowNext);
              return;
            }
          }
        }

        // 2. Vertical moves on shelf pages (Home, Movies, Series, Genres,
        //    Languages) jump cleanly ONE shelf zone per press when moving from
        //    the navbar, hero actions, or inside any shelf — never bouncing or
        //    making dead presses across off-screen shelves.
        const inShelfPage = Boolean(document.querySelector('.home-shelf')) &&
          !document.querySelector('.det-page, .hist-page, .dl-page');
        if (dir[1] !== 0 && inShelfPage) {
          const zones = getShelfZones();
          if (zones.length) {
            const curZoneIdx = hasFocus
              ? zones.findIndex((z) => z.el.contains(active))
              : -1;
            if (curZoneIdx >= 0) {
              const targetIdx = curZoneIdx + dir[1];
              // On Genres/Languages/Movies/Series, allow leaving the Navbar down
              // into the filter/tile grid above the first shelf instead of jumping
              // straight over those tiles to Shelf 1.
              const onHome = Boolean(document.querySelector('.cine-tab-home'));
              if (onHome || curZoneIdx > 0 || dir[1] < 0) {
                if (targetIdx >= 0 && targetIdx < zones.length) {
                  // On non-Home pages, pressing Up from Shelf 1 should fall
                  // through to the filter/grid tiles right above it if present.
                  if (!onHome && targetIdx === 0 && dir[1] < 0) {
                    // fall through to general spatial nav
                  } else {
                    const targetEl = closestByX(zones[targetIdx].items, curX) || zones[targetIdx].items[0];
                    if (targetEl) {
                      focusAndReveal(targetEl);
                      return;
                    }
                  }
                } else if (dir[1] > 0) {
                  // Bottom shelf reached: keep focus cleanly without jumping.
                  scrollPageBy(Math.round(window.innerHeight * 0.25));
                  return;
                } else if (dir[1] < 0) {
                  window.scrollTo({ top: 0, behavior: 'auto' });
                  return;
                }
              }
            }
          }
        }

        // 3. General spatial navigation (Details page, Grids, Watchlist, History).
        if (!candidateCache || (now - candidateCacheAt) > CANDIDATE_TTL) {
          candidateCache = collectCandidates();
          candidateCacheAt = now;
        }
        const pool = candidateCache.filter((el) => el !== active);
        const visiblePool = pool.filter(isVisible);
        let next = nearestInDirection(curRect, visiblePool, dir[0], dir[1], dir[1] !== 0);
        // For Up/Down, if nothing is visible further in that direction, reach
        // straight to the nearest off-screen element instead of making the user
        // press Down blindly 2-3 times.
        if (!next && dir[1] !== 0) {
          next = nearestInDirection(curRect, pool, 0, dir[1], true);
        }
        if (next) {
          focusAndReveal(next);
        } else if (dir[1] !== 0) {
          const moved = scrollPageBy(dir[1] * Math.round(window.innerHeight * 0.45));
          if (moved) candidateCacheAt = 0;
        }
        return;
      }
    };

    // Geometry changes on scroll/reflow — never navigate against a stale cache.
    const invalidateCandidates = () => { candidateCacheAt = 0; };
    window.addEventListener('scroll', invalidateCandidates, { passive: true, capture: true });
    window.addEventListener('resize', invalidateCandidates, { passive: true });
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      clearTimeout(bootFocus);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', invalidateCandidates, { capture: true });
      window.removeEventListener('resize', invalidateCandidates);
      html.classList.remove('tv-mode');
    };
  }, []);
}
