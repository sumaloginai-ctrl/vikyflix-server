/* Launch intro controller.
   Lives in its own file (it used to be an inline <script>) so the site can
   ship a Content-Security-Policy that forbids inline scripts entirely.
   On the plain website this removes the intro layer before first paint;
   in the app it holds the intro until the catalog is ready, then fades it. */
(function () {
  // Launch intro is APP-ONLY: the plain website must open straight
  // onto the app with no animation.
  var isNative = !!(
    (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) ||
    window.location.protocol === 'capacitor:' ||
    (window.location.hostname === 'localhost' && (!window.location.port || window.location.port === '80')) ||
    new URLSearchParams(window.location.search).get('app') === '1'
  );
  var isTv = false;
  try {
    isTv = new URLSearchParams(window.location.search).get('tv') === '1' ||
      /MovieFlixTV|SMART-TV|SmartTV|Tizen|Web0S|WebOS|Android ?TV|GoogleTV|Google ?TV|BRAVIA|AFT[A-Z]?|FireTV|Fire ?TV|CrKey|Chromecast|AppleTV|HbbTV|Viera|NetCast|Philips|MiTV|PatchWall|SHIELD|NVIDIA/i.test(navigator.userAgent || '');
  } catch (e) {
    isTv = false;
  }
  var intro = document.getElementById('mf-intro');
  // TV uses its own dedicated Aurora Gate ident (TvWelcomeIntro.jsx); remove
  // the legacy Clap-M overlay immediately and paint midnight sapphire so
  // there is zero black/red flash before React mounts.
  if (isTv) {
    if (intro && intro.parentNode) intro.parentNode.removeChild(intro);
    try {
      document.documentElement.style.background = '#07090d';
    } catch (e) {}
    return;
  }
  if (!isNative) {
    if (intro && intro.parentNode) intro.parentNode.removeChild(intro);
    return;
  }
  var shownAt = Date.now();
  var MIN_DISPLAY = 2950;   // the clap sequence needs room to play
  // Hold the intro until the app's data is actually ready (movieflix-ready)
  // so the user sees ONE animation, not intro-then-loader. On very slow
  // networks the in-app loader takes over after this cap.
  var HARD_CAP = 8000;      // absolute safety net
  var hidden = false;
  function hide() {
    if (hidden || !intro) return;
    hidden = true;
    var wait = Math.max(0, MIN_DISPLAY - (Date.now() - shownAt));
    setTimeout(function () {
      intro.classList.add('mf-intro-exit');           // flash-cut frame
      setTimeout(function () {
        intro.classList.add('mf-intro-hide');         // then fade the layer
        setTimeout(function () { if (intro.parentNode) intro.parentNode.removeChild(intro); }, 600);
      }, 300);
    }, wait);
  }
  window.addEventListener('movieflix-ready', hide, { once: true });
  window.addEventListener('load', function () { setTimeout(hide, HARD_CAP - (Date.now() - shownAt)); });
  setTimeout(hide, HARD_CAP); // absolute safety net
})();
