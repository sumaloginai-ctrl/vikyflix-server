// Theme engine — Team DESIGN (Skills/teams.md).
//
// The current look IS the `default` theme: with no `data-season` attribute on
// <html> the app renders today's visuals byte-identically. Seasonal themes
// are additive CSS files whose rules are scoped under
// `[data-season="<name>"]` — this module never names or imports a specific
// theme; it only manages the attribute and the server check.
//
// Two independent axes, two attributes — never share one:
//   • data-theme  = light/dark mode, owned by App.jsx's "Sync theme" effect
//                   and the html[data-theme="light"] rules. NOT touched here.
//   • data-season = the server-chosen seasonal theme (this module). A season
//     ships both variants itself, e.g. html[data-season="christmas"] plus
//     html[data-season="christmas"][data-theme="light"].
//
// Who decides what is active:
//   1. `?theme=<name>` — owner preview: applies immediately and sticks for
//      the tab (sessionStorage), taking precedence over the server.
//   2. GET /api/app/theme — the server's ACTIVE_THEME constant (like the OTA
//      manifest). Asked at every boot, cached in localStorage so the next
//      boot paints it instantly with no flash of the default look.
//   3. Rollback = flip the server constant back to 'default' + restart;
//      clients remove the attribute on their next boot's answer.

import { getApiBase } from './config.js';

const THEME_PATTERN = /^[a-z0-9]{1,16}$/;   // a shipped theme id, nothing else
const STORAGE_KEY = 'vf_active_theme';      // localStorage: last-known server theme
const PREVIEW_KEY = 'vf_theme_preview';    // sessionStorage: this tab's preview
const FETCH_TIMEOUT_MS = 5000;

// 'default' for anything that is not a plausible shipped theme id. 'dark' and
// 'light' are rejected on purpose: those are the light/dark axis values owned
// by App.jsx, not season names.
function normalizeTheme(name) {
  const raw = typeof name === 'string' ? name.trim().toLowerCase() : '';
  if (!raw || raw === 'default' || raw === 'dark' || raw === 'light') return 'default';
  if (!THEME_PATTERN.test(raw)) return 'default';
  return raw;
}

// Apply a seasonal theme by setting the `data-season` attribute on <html>.
// 'default' (or anything unparsable) REMOVES the attribute, restoring the
// permanent baseline look exactly. Returns the theme actually applied.
export function applyTheme(name) {
  const theme = normalizeTheme(name);
  if (theme === 'default') document.documentElement.removeAttribute('data-season');
  else document.documentElement.dataset.season = theme;
  return theme;
}

function readStoredTheme(store, key) {
  try { return store.getItem(key); } catch { return null; }  // storage can be blocked (private mode)
}

// Boot: decide instantly from local state (never delays render), then
// fire-and-forget a check of the server. Never throws into the caller.
export function initTheme() {
  if (typeof document === 'undefined') return;

  // (a) Owner preview: `?theme=` applies immediately and is remembered for
  //     this tab; a remembered preview keeps precedence on later loads.
  let preview = null;
  try {
    const param = new URLSearchParams(window.location.search).get('theme');
    if (param !== null) {
      preview = normalizeTheme(param);
      try { sessionStorage.setItem(PREVIEW_KEY, preview); } catch { /* tab memory unavailable */ }
    } else {
      const remembered = readStoredTheme(sessionStorage, PREVIEW_KEY);
      if (remembered !== null) preview = normalizeTheme(remembered);
    }
  } catch { /* no URLSearchParams: fall through to the cached theme */ }

  // (b) Preview wins for this tab; otherwise the cached server theme paints
  //     instantly — no flash of the default look while the network answers.
  if (preview !== null) applyTheme(preview);
  else {
    const cached = readStoredTheme(localStorage, STORAGE_KEY);
    if (cached !== null) applyTheme(cached);
  }

  // (c) Ask the server. The tab preview keeps precedence; the answer still
  //     refreshes the cache for other tabs. AbortController + setTimeout,
  //     never AbortSignal.timeout (the player's WebView compat lesson).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  fetch(`${getApiBase()}/api/app/theme`, { cache: 'no-store', signal: controller.signal })
    .then((res) => {
      if (!res.ok) throw new Error(`theme check failed: HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => {
      const theme = normalizeTheme(data && data.active);
      try { localStorage.setItem(STORAGE_KEY, theme); } catch { /* cache is best-effort */ }
      if (preview === null) applyTheme(theme);
    })
    .catch(() => { /* offline/timeout/bad answer: keep whatever is applied */ })
    .finally(() => clearTimeout(timer));
}
