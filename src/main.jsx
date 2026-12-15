import React, { Component, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
// Aurora design system loads so its tokens/primitives win the cascade
// over the legacy App.css rules.
import './styles/aurora.css'
// Premium cinematic skin — loads LAST so it wins over everything above.
import './styles/premium.css'
// Seasonal themes — inert unless the theme engine stamps data-season
// (owner-controlled activation; every rule scoped under it, so the
// default look is byte-identical when the attribute is absent).
import './styles/theme-christmas.css'
// Native (Capacitor) performance profile: the Android WebView is much slower
// than Chrome at backdrop-filter / animated smooth-scroll, which is what the
// owner feels as "UI stutter in the app". Must load after the skin layers.
import './styles/native-perf.css'
import { initTelemetry, reportAppError } from './telemetry.js'
import { initActivity } from './activity.js'
import { initTheme } from './theme.js'
import { registerServiceWorker } from './sw-register.js'
// NOTE: tvMode.js is intentionally NOT imported any more (ERR-36). It ran a
// second arrow-key navigator alongside tv.js's useTvNavigation(), so every
// remote press moved focus twice and TV navigation felt broken. tv.js now owns
// TV detection (UA, ?tv=1, first-arrow on TV-like environments) and navigation.
// Native shell detection FIRST: the performance profile CSS keys off this
// class, and it must exist before the first paint inside the APK/TV shell.
try {
  if (window.Capacitor?.isNativePlatform?.()) {
    document.documentElement.classList.add('mf-native')
  }
} catch (e) {}

initTheme()
// PWA offline shell (website only; PROD only; no-op inside the Capacitor
// APK/TV shells). Logs only - it never reloads the page.
registerServiceWorker()

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('MovieFlix Render Error:', error, errorInfo);
    reportAppError('render_crash', error && error.message, 'react_boundary');
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#080a0f',
          color: '#ffffff',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          padding: '2rem',
          textAlign: 'center'
        }}>
          <h2 style={{ fontSize: '1.8rem', color: '#f43f5e', marginBottom: '1rem' }}>Something went wrong</h2>
          <p style={{ color: '#94a3b8', maxWidth: '500px', lineHeight: 1.5, marginBottom: '1.5rem' }}>
            {this.state.error?.message || 'An unexpected error occurred while loading MovieFlix.'}
          </p>
          <button 
            onClick={() => window.location.reload()}
            style={{
              padding: '0.8rem 1.8rem',
              background: '#6366f1',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              fontWeight: '700',
              cursor: 'pointer',
              fontSize: '1rem'
            }}
          >
            Reload Page
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Recover from stale chunk hashes after a web re-deploy: an already-open tab
// still points at old /assets/*.js names, lazy imports 404 and the tab gets
// stuck. Reload once per session so the tab picks up the new build.
function reloadOnceForStaleChunks() {
  try {
    if (sessionStorage.getItem('vf_chunk_reload') === '1') return;
    sessionStorage.setItem('vf_chunk_reload', '1');
  } catch {
    /* storage blocked: reload anyway */
  }
  window.location.reload();
}

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  reloadOnceForStaleChunks();
});

window.addEventListener('unhandledrejection', (event) => {
  const msg = String((event && event.reason && event.reason.message) || '');
  if (/Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i.test(msg)) {
    reloadOnceForStaleChunks();
  }
});

initTelemetry();
initActivity();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
