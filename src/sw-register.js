/**
 * MovieFlix service worker registration (PWA offline shell).
 *
 * Only runs in a PROD web build, only where the browser exposes
 * navigator.serviceWorker, and NEVER inside the Capacitor Android/TV shells:
 * an installed APK bundles its own assets in the WebView, so a service
 * worker there would keep serving an older bundle after an app update - the
 * ERR-28 stale-bundle class of failure.
 *
 * Update handling is deliberately conservative: updatefound and
 * controllerchange are logged only. Reloading the page from here would race
 * the ERR-3 stale-chunk recovery in main.jsx and could loop.
 */
const SW_URL = '/sw.js';

function isNativeAppShell() {
  try {
    const capacitor = window.Capacitor;
    if (capacitor && typeof capacitor.isNativePlatform === 'function' && capacitor.isNativePlatform()) {
      return true;
    }
    const protocol = window.location.protocol;
    return protocol === 'capacitor:' || protocol === 'ionic:';
  } catch {
    return false;
  }
}

export function registerServiceWorker() {
  if (!import.meta.env.PROD) return;
  if (typeof window === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;

  if (isNativeAppShell()) {
    console.info('[MovieFlix] service worker skipped: native app shell');
    return;
  }

  const register = () => {
    navigator.serviceWorker
      // The Express static layer marks .js as immutable for a year, so ask
      // the browser to bypass the HTTP cache when checking for a new worker.
      .register(SW_URL, { updateViaCache: 'none' })
      .then((registration) => {
        console.info('[MovieFlix] service worker registered, scope:', registration.scope);

        if (registration.installing || registration.waiting) {
          console.info('[MovieFlix] service worker update pending');
        }

        registration.addEventListener('updatefound', () => {
          console.info('[MovieFlix] service worker update found');
        });
      })
      .catch((error) => {
        // Insecure context, disabled storage, unsupported browser: the app
        // must keep working without the offline shell.
        console.warn('[MovieFlix] service worker registration failed:', error && error.message ? error.message : error);
      });
  };

  // Log only - never reload on a controller change (see file header).
  window.addEventListener('controllerchange', () => {
    console.info('[MovieFlix] service worker controller changed; reload skipped by design');
  });

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
}

export default registerServiceWorker;
