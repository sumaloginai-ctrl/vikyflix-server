/* Theme pre-paint — Team DESIGN engine (counterpart of web/src/theme.js).
   Stamps this tab's preview (sessionStorage) or the last-known server-active
   theme (localStorage) onto <html> before the first paint, so a themed visit
   never flashes the default look. Season axis only: data-season, never
   data-theme (that is the light/dark switch owned by App.jsx).
   Lives in its own file (like intro.js) so the production CSP can keep
   forbidding inline scripts. Plain ES5, zero deps: runs before the bundle. */
(function () {
  try {
    var t = sessionStorage.getItem('vf_theme_preview') || localStorage.getItem('vf_active_theme') || '';
    if (t && t !== 'default' && t !== 'dark' && t !== 'light' && /^[a-z0-9]{1,16}$/.test(t)) {
      document.documentElement.dataset.season = t;
    }
  } catch { /* storage blocked (private mode): stay on the default look */ }
})();
