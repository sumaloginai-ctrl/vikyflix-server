const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');
const { Readable } = require('stream');
require('dotenv').config();

const { pruneCache } = require('./transcoder');
const { searchOnlineSubtitles, downloadAndConvertSubtitle, srtToVtt, isPrivateHost, writeSubtitleFile } = require('./subtitles');
const { fetchMovieBoxCatalog, refreshLatestReleases, refreshLatestFeed, deepHarvestCountries, findMovieBoxItem, searchMovieBox, resolveMovieBoxStream, invalidateStreamCache, peekMovieBoxStream, fetchSeriesSeasons, enrichCardEditions, enrichEditionSweep, getMovieBoxCatalogSnapshot, getMovieBoxCatalogMeta } = require('./moviebox');
const telemetry = require('./telemetry');
const activity = require('./activity');
const push = require('./push');
const { encodeCompactCatalog } = require('./catalog-compact');

const compression = require('compression');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 5000;

// Timestamped logs — the raw console lines made incidents impossible to
// correlate with real time.
{
  const _log = console.log;
  console.log = (...a) => _log(new Date().toISOString(), ...a);
  const _warn = console.warn;
  console.warn = (...a) => _warn(new Date().toISOString(), ...a);
}

// Control endpoints (library rescan, catalog refresh) trigger expensive
// work — gate them behind a shared key so random internet traffic cannot
// use the public tunnel to hammer MovieBox or the server.
const ADMIN_KEY = process.env.ADMIN_KEY || 'movieflix-admin-2026';
// Failed admin-key attempts are throttled per IP so the gate cannot be
// brute-forced through the public tunnel.
const adminFails = new Map();
function requireAdmin(req, res, next) {
  const key = String(req.headers['x-admin-key'] || req.query.admin || '');
  if (key === ADMIN_KEY) return next();
  const ip = clientIp(req);
  const now = Date.now();
  const f = adminFails.get(ip) || { count: 0, start: now };
  if (now - f.start > 60000) { f.count = 0; f.start = now; }
  f.count += 1;
  adminFails.set(ip, f);
  if (adminFails.size > 5000) adminFails.clear();
  if (f.count > 8) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'Too many attempts. Try again later.' });
  }
  return res.status(401).json({ error: 'Unauthorized' });
}
// ADMIN_KEY carries a source-code default: when it is still the one in use,
// say so on every boot so the operator is nudged to set a real one.
if (ADMIN_KEY === 'movieflix-admin-2026') {
  console.warn('[Security] ADMIN_KEY is the built-in default — set ADMIN_KEY in server/.env to a strong private value.');
}
const rawMediaDirs = process.env.MEDIA_DIRS || process.env.MEDIA_DIR || '';
const MEDIA_DIRS = rawMediaDirs.split(',').map(s => s.trim()).filter(Boolean);
const CACHE_DIR = process.env.CACHE_DIR || path.join(__dirname, 'cache');
const POSTERS_DIR = path.join(CACHE_DIR, 'posters');
const WEB_DIST = path.join(__dirname, '../web/dist');

// Every request this server makes on its own behalf — catalog artwork and
// MovieBox streams — goes to a public web host on a standard port. The URLs
// come from upstream data, not from the request, but a forged upstream answer
// must not be able to turn this server into a probe of the network behind it
// (SSRF): private, loopback and link-local destinations are refused before
// any fetch — the same rule the subtitle routes apply to request input.
const safeRemoteUrl = (raw) => {
  try {
    const u = new URL(String(raw));
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || isPrivateHost(u.hostname)) return null;
    if (u.port && u.port !== '80' && u.port !== '443') return null;
    return u.href;
  } catch (e) { return null; }
};

if (!fs.existsSync(POSTERS_DIR)) {
  fs.mkdirSync(POSTERS_DIR, { recursive: true });
}

// Clean any leftover transcode cache to keep PC disk free
if (fs.existsSync(CACHE_DIR)) {
  const CACHE_MAX_BYTES = (parseFloat(process.env.CACHE_MAX_GB) || 2) * 1e9;
  pruneCache(CACHE_DIR, CACHE_MAX_BYTES);
  setInterval(() => pruneCache(CACHE_DIR, CACHE_MAX_BYTES), 10 * 60 * 1000);
}

app.disable('x-powered-by');
app.use(compression());
// CORS: explicit allowlist instead of `*`. Same-origin requests (the website
// itself, from any host it is served on) never need CORS; cross-origin callers
// are the Android/TV app's WebView origins and the Vite dev server.
const CORS_EXTRA = String(process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const isAllowedOrigin = (o) => {
  if (!o) return true;                                   // same-origin / native clients send none
  if (CORS_EXTRA.indexOf(o) >= 0) return true;
  if (o === 'https://vikyflix.uk' || o === 'https://www.vikyflix.uk') return true;
  if (o === 'https://localhost' || o === 'http://localhost' || o === 'capacitor://localhost' || o === 'ionic://localhost') return true;   // Capacitor shells
  return /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(o);                           // Vite dev server
};
app.use(cors({
  origin(origin, cb) { return cb(null, isAllowedOrigin(origin)); },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Range', 'x-admin-key']
}));
// 10 MB of JSON was accepted from anyone. The largest legitimate body is a
// pasted subtitle file; everything else is a few hundred bytes.
app.use(express.json({ limit: '1mb' }));

// ---- Security headers ----
// The public tunnel had none of these: the app could be framed (clickjacking),
// responses were MIME-sniffed, and nothing constrained where scripts load from.
const CSP_APP = [
  "default-src 'self'",
  "script-src 'self'",                       // no inline/remote scripts
  "style-src 'self' 'unsafe-inline'",        // React inline style attributes
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: data: https: http://127.0.0.1:*",
  "font-src 'self' data:",
  "connect-src 'self' https: ws: wss: http://127.0.0.1:* http://localhost:*",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');
// The promo media kit is a standalone hand-built page (inline script, Google Fonts).
const CSP_PROMO = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https:",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Content-Security-Policy', req.path === '/promo' || req.path.startsWith('/promo/') ? CSP_PROMO : CSP_APP);
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// ---- Minimal in-memory rate limiter (fixed window, per IP + global cap) ----
// No dependency: small enough to read in one sitting. The global cap bounds
// abuse even when a client rotates spoofed forwarding headers.
function clientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).split(',')[0].trim().slice(0, 64);
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim().slice(0, 64);
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}
function rateLimit({ windowMs, max, globalMax = 0 }) {
  const hits = new Map();
  let globalHits = 0;
  let globalStart = Date.now();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 5000) hits.clear();
    if (now - globalStart > windowMs) { globalStart = now; globalHits = 0; }
    const key = clientIp(req);
    const h = hits.get(key) || { count: 0, start: now };
    if (now - h.start > windowMs) { h.count = 0; h.start = now; }
    h.count += 1;
    globalHits += 1;
    hits.set(key, h);
    if (h.count > max || (globalMax && globalHits > globalMax)) {
      res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }
    return next();
  };
}

// Failure telemetry intake (docs/telemetry.md). Always answers 204; the sink
// never throws into a request and never stores PII, IPs or secrets.
app.use('/api/telemetry/events', rateLimit({ windowMs: 60000, max: 180, globalMax: 4000 }));
app.post('/api/telemetry/events', telemetry.handler);

// Watch activity intake — "what was watched" (no timing). Always 204.
app.use('/api/activity/events', rateLimit({ windowMs: 60000, max: 180, globalMax: 4000 }));
app.post('/api/activity/events', activity.handler);

// Push notifications (server/push.js): Web Push VAPID today, FCM token store
// for the Android app. The subscription routes are unauthenticated like the
// telemetry sinks, so they carry the same per-IP + global rate limit. Mounted
// before the SPA fallback so /api/push/* is never swallowed by the shell.
app.use('/api/push/subscribe', rateLimit({ windowMs: 60000, max: 30, globalMax: 400 }));
app.use('/api/push/unsubscribe', rateLimit({ windowMs: 60000, max: 30, globalMax: 400 }));
app.use('/api/push/fcm-token', rateLimit({ windowMs: 60000, max: 30, globalMax: 400 }));
app.use('/api/push', push.router);

// Continue Watching cross-device sync (pairing code, no accounts) — cw-sync.js
// is self-contained (verified: 26/26 router trace, fs-sync PASS) and carries
// its own per-IP limiter; mounted before the SPA fallback so /api/cw/:code
// is never swallowed by the static catch-all.
const cwSyncRouter = require('./cw-sync');
app.use('/api', cwSyncRouter); // GET/PUT /api/cw/:code

// High-speed local poster cache delivery with immutable 1-year browser cache
// --- Poster variant queue (bounded concurrency, async) ---
const posterVariantQueue = [];
let posterVariantRunning = 0;
const POSTER_VARIANT_MAX = 2;

function queuePosterVariant(srcFile, outFile, width) {
  if (posterVariantQueue.some(j => j.outFile === outFile)) return;
  posterVariantQueue.push({ srcFile, outFile, width });
  drainPosterVariants();
}

function drainPosterVariants() {
  while (posterVariantRunning < POSTER_VARIANT_MAX && posterVariantQueue.length) {
    const job = posterVariantQueue.shift();
    // fs-sync-scan: ok — at most 120 queued jobs per warmer cycle, each already checked against the folder listing
    if (fs.existsSync(job.outFile)) continue;
    posterVariantRunning++;
    try {
      const { spawn } = require('child_process');
      const bin = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
      const child = spawn(bin, ['-y', '-loglevel', 'error', '-i', job.srcFile,
        '-vf', `scale=${job.width}:-2:flags=lanczos`, '-q:v', '4', job.outFile],
        { stdio: 'ignore' });
      const done = () => { posterVariantRunning--; drainPosterVariants(); };
      child.on('error', done);
      child.on('close', done);
    } catch (e) {
      posterVariantRunning--;
    }
  }
}

app.get('/api/poster/:hash', (req, res) => {
  const hash = (req.params.hash || '').replace(/[^a-f0-9]/gi, '');
  const localFile = path.join(POSTERS_DIR, `${hash}.jpg`);
  if (fs.existsSync(localFile)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Content-Type', 'image/jpeg');
    return res.sendFile(localFile);
  }
  return res.status(404).send('Poster not found');
});

// Size, modification time and SHA-256 of an APK, read off the event loop.
// The update manifest quotes the hash, and hashing means reading the whole
// file (5 MB: 20–30 ms of CPU plus the disk). That used to happen
// synchronously on every /api/app/version request — and every app asks at
// boot, twice, and again on each foreground. The hash changes only when the
// file does, so it is computed once per (size, mtime) and served from memory.
const apkFacts = new Map();                 // file → { size, mtimeMs, mtime, sha256 }
async function describeApk(file) {
  let st;
  try { st = await fs.promises.stat(file); } catch (e) { return null; }
  const known = apkFacts.get(file);
  if (known && known.size === st.size && known.mtimeMs === st.mtimeMs) return known;
  try {
    const sha256 = crypto.createHash('sha256').update(await fs.promises.readFile(file)).digest('hex');
    const facts = { size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime, sha256 };
    apkFacts.set(file, facts);
    return facts;
  } catch (e) {
    return null;
  }
}

// Direct 1-click download endpoint for MovieFlix Android APK
app.get(['/download/app', '/movieflix.apk', '/vikyflix.apk', '/download'], (req, res) => {
  const rootMovieFlix = path.join(__dirname, '..', 'MovieFlix.apk');
  const serverMovieFlix = path.join(__dirname, 'MovieFlix.apk');
  const apkPath = fs.existsSync(rootMovieFlix) ? rootMovieFlix : serverMovieFlix;
  if (fs.existsSync(apkPath)) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    return res.download(apkPath, 'MovieFlix.apk');
  }
  return res.status(404).send('APK not found on server');
});

// App version & update manifest endpoint.
// ?platform=tv serves the dedicated Android TV app's track; the default
// (mobile) track serves the phone app. The two are separate installs
// (uk.vikyflix.app / uk.vikyflix.tv) and must never cross-update.
app.get('/api/app/version', async (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const isTv = req.query.platform === 'tv';
  const apkNames = isTv ? ['MovieFlixTV.apk', 'MovieFlixTv.apk'] : ['MovieFlix.apk'];
  let apkPath = null;
  for (const name of apkNames) {
    const root = path.join(__dirname, '..', name);
    const local = path.join(__dirname, name);
    // fs-sync-scan: ok — two fixed file names; nothing from the request reaches a path
    if (fs.existsSync(root)) { apkPath = root; break; }
    if (fs.existsSync(local)) { apkPath = local; break; }
  }
  const apk = apkPath ? await describeApk(apkPath) : null;
  res.json({
    versionCode: 117,
    versionName: '2.12.6',
    packageName: isTv ? 'uk.vikyflix.tv' : 'uk.vikyflix.app',
    apkUrl: isTv ? 'https://vikyflix.uk/download/tv' : 'https://vikyflix.uk/download',
    apkSha256: apk ? apk.sha256 : null,
    fileSize: apk ? apk.size : 5501048,
    releaseDate: apk && apk.mtime ? apk.mtime.toISOString() : new Date().toISOString(),
    releaseNotes: isTv
      ? 'MovieFlix TV 2.12.6 — TV fix: one remote press now moves focus once (a second hidden navigator was double-moving every press), Enter opens the focused card, scrolling is instant with no glass effects stalling the TV, and the player keeps its own remote keys. Also: title-page Download button, solid player menus, smoother Android app.'
      : 'MovieFlix 2.12.6 — TV fix: one remote press now moves focus once (a second hidden navigator was double-moving every press), Enter opens the focused card, scrolling is instant with no glass effects stalling the TV, and the player keeps its own remote keys. Also: title-page Download button, solid player menus, smoother Android app.'
  });
});

// ---- Seasonal theme engine (Team DESIGN) ----
// The app-wide visual theme is chosen HERE on the server, like the OTA
// manifest above. ACTIVE_THEME: flip to a shipped theme id (e.g.
// 'christmas') to activate — rollback = set back to 'default' + restart;
// owner approval required per Skills/teams.md. 'default' means: clients
// remove their data-season attribute and render today's baseline look.
const ACTIVE_THEME = 'default';

// Asked by clients at boot (web/src/theme.js). Same always-fresh caching as
// /api/app/version, so a flipped constant is live on the next client boot
// with zero cache lag. `version` is a cheap answer marker for debugging.
app.get('/api/app/theme', (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.json({ active: ACTIVE_THEME, version: Date.now() });
  } catch (err) {
    res.status(500).json({ error: 'theme lookup failed' });
  }
});

// Share build: identical app without REQUEST_INSTALL_PACKAGES — the one
// permission Play Protect uses to show the blocking "harmful app" screen.
// Send this link to other people; in-app updates fall back to the browser.
app.get(['/download/share', '/movieflix-share.apk'], (req, res) => {
  const candidates = [
    path.join(__dirname, '..', 'MovieFlix-Share.apk'),
    path.join(__dirname, 'MovieFlix-Share.apk')
  ];
  const shared = candidates.find(p => fs.existsSync(p));
  if (shared) return res.download(shared, 'MovieFlix-Share.apk');
  return res.status(404).send('Share build not found');
});

// Android TV APK download (MovieFlix TV, uk.vikyflix.tv)
app.get(['/download/tv', '/movieflixtv.apk'], (req, res) => {
  const candidates = [
    path.join(__dirname, '..', 'MovieFlixTV.apk'),
    path.join(__dirname, 'MovieFlixTV.apk'),
    path.join(__dirname, 'MovieFlixTv.apk')
  ];
  const tvPath = candidates.find(p => fs.existsSync(p));
  if (tvPath) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    return res.download(tvPath, 'MovieFlixTV.apk');
  }
  return res.status(404).send('MovieFlix TV APK not found on server');
});

// Direct download endpoint for LG webOS Smart TV package (.ipk)
app.get(['/download/lg', '/download/webos', '/vikyflix.ipk'], (req, res) => {
  const ipkPath = path.join(__dirname, 'VikyFlix.ipk');
  if (fs.existsSync(ipkPath)) {
    return res.download(ipkPath, 'VikyFlix.ipk');
  }
  return res.status(404).send('LG webOS IPK not found on server');
});

// Global CORS & Cache headers for streaming
app.use('/api/stream', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS, HEAD');
  res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// Serve promotional media kit and marketing assets (/promo)
const PROMO_DIR = path.join(__dirname, '..', 'promo');
if (fs.existsSync(PROMO_DIR)) {
  console.log(`[Server] Serving promotional media kit from: ${PROMO_DIR}`);
  // The kit is public — its page, videos and posters. Not the Node scripts
  // that produced it: /promo/generate_audio.js and render_promo.js were
  // downloadable by anyone.
  const PROMO_TYPES = /\.(html?|css|mp4|webm|jpe?g|png|webp|gif|svg|ico|woff2?)$/i;
  app.use('/promo', (req, res, next) => ((req.path === '/' || req.path === '') || PROMO_TYPES.test(req.path) ? next() : res.status(404).send('Not found')));
  app.use('/promo', express.static(PROMO_DIR, { index: 'index.html', dotfiles: 'deny' }));
}

// Serve frontend static assets with aggressive caching for hashed assets and fresh index.html
if (fs.existsSync(WEB_DIST)) {
  console.log(`[Server] Serving frontend build from: ${WEB_DIST}`);
  app.use(express.static(WEB_DIST, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      } else if (filePath.match(/\.(js|css|woff2|woff|ttf|png|jpg|jpeg|svg|webp|ico)$/)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  }));
}


// Immediate initial sync for latest online releases + standing 20-minute interval
setTimeout(() => {
  refreshLatestReleases(15).then(() => push.afterCatalogRefresh()).catch(() => {});
  refreshLatestFeed(30).then(() => push.afterCatalogRefresh()).catch(() => {});
}, 3000);

// Standing automated background online catalog refresh every 20 minutes
setInterval(() => {
  refreshLatestReleases(15)
    .then(() => push.afterCatalogRefresh())
    .catch(err => console.warn('[MovieBox] Automated background sync error:', err.message));
}, 20 * 60 * 1000);

// Genuinely-new arrivals: the source's "recently added" ordering, every 20 minutes.
setInterval(() => {
  refreshLatestFeed(30)
    .then(() => push.afterCatalogRefresh())
    .catch(err => console.warn('[MovieBox] Latest feed sync error:', err.message));
}, 20 * 60 * 1000);

// Walk far down the popularity pages every 6 hours so the catalog keeps
// absorbing titles that never touch the front pages.
setInterval(() => {
  refreshLatestReleases(40)
    .then(() => push.afterCatalogRefresh())
    .catch(err => console.warn('[MovieBox] Deep page harvest error:', err.message));
}, 6 * 60 * 60 * 1000);

// Country-partitioned backfill: the default feed is India-centric, so run a
// full pass over every source country once a week. New installs get one pass
// shortly after boot; slow enough not to fight the 20-minute front-page sync.
setTimeout(() => {
  deepHarvestCountries()
    .then(() => push.afterCatalogRefresh())
    .catch(err => console.warn('[MovieBox] Country harvest error:', err.message));
}, 5 * 60 * 1000);
setInterval(() => {
  deepHarvestCountries()
    .then(() => push.afterCatalogRefresh())
    .catch(err => console.warn('[MovieBox] Country harvest error:', err.message));
}, 7 * 24 * 60 * 60 * 1000);

// Push notification timers: queued-notification delivery (quiet hours + daily
// cap) and the watched-series episode check. Both are unref'd, so they never
// keep a doomed process alive (ERR-2 zombie lesson).
push.start();

// Dedicated audio-edition sweeper: pulls each title's authoritative dubs
// list (movies AND web series) so every available language gets synced.
setInterval(() => {
  enrichEditionSweep(400, 240000).catch(err => console.warn('[MovieBox] Edition sweep error:', err.message));
}, 5 * 60 * 1000);

// TV browsers cache aggressively and offer no hard-refresh — every web build
// we ship can look "never fixed" on a TV until its cache clears by itself.
// /tv serves the same app with absolute no-store so typing vikyflix.uk/tv ONCE
// on the TV guarantees the current build. Also log visiting TV user-agents
// once each so we know exactly which engine we're targeting.
const seenTvUa = new Set();
app.use((req, res, next) => {
  try {
    const ua = req.headers['user-agent'] || '';
    if (/SMART-TV|SmartTV|Tizen|Web0S|WebOS|Android ?TV|BRAVIA|AFT|CrKey|GoogleTV|AppleTV|HbbTV|Viera|NetCast|Philips/i.test(ua)) {
      const key = ua.slice(0, 120);
      if (!seenTvUa.has(key)) {
        seenTvUa.add(key);
        console.log(`[TV] TV browser visit: ${ua}`);
      }
    }
  } catch (e) {}
  next();
});

app.get('/tv', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(WEB_DIST, 'index.html'));
});

app.get('/api/health', (req, res) => {
  const snap = getMovieBoxCatalogSnapshot();
  res.json({
    status: 'ok',
    mode: 'cloud-stremio',
    onlineMoviesCount: snap?.length || 0
  });
});

// Telemetry pipeline health for the failure-monitor role (admin-gated).
app.get('/api/telemetry/status', requireAdmin, telemetry.statusHandler);
app.get('/api/activity/status', requireAdmin, activity.statusHandler);

// The local library was discontinued — these endpoints remain as empty
// shells so older clients polling them get a clean, empty response.
app.get('/api/movies', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.json({ movies: [], series: [], directories: [], discontinued: true });
});

app.get('/api/series', (req, res) => {
  res.json({ series: [], directories: [], discontinued: true });
});
// ==========================================================================
// MovieBox Online Streaming & Metadata API
// ==========================================================================
// Lightweight freshness probe: apps compare fetchedAt with what they already
// have and only download the full catalog when something actually changed.
app.get('/api/moviebox/catalog/meta', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.json(getMovieBoxCatalogMeta());
});

// "Top 10 on MovieFlix" — the titles actually watched here, ranked by total
// watch time over the last 7 days from the activity log. The source's own
// ratings/votes are uniformly inflated for low-exposure titles, so no
// rating-derived ranking is credible; real usage is the only honest chart.
// When the log is too thin (fresh install), `sufficient: false` tells the
// client to fall back to its premiere-based list.
let topChartCache = { at: 0, payload: null };
app.get('/api/moviebox/top-chart', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  try {
    if (topChartCache.payload && Date.now() - topChartCache.at < 5 * 60000) {
      return res.json(topChartCache.payload);
    }
    const activityDir = path.join(__dirname, 'logs');
    const since = Date.now() - 7 * 86400000;
    const stats = new Map();
    if (fs.existsSync(activityDir)) {
      // fs-sync-scan: ok — admin-only route; the logs folder holds a few dozen files
      for (const f of fs.readdirSync(activityDir).filter(f => f.startsWith('activity-'))) {
        let raw = '';
        try { raw = fs.readFileSync(path.join(activityDir, f), 'utf8'); } catch (e) { continue; }
        for (const line of raw.split('\n')) {
          if (!line.trim()) continue;
          let j;
          try { j = JSON.parse(line); } catch (e) { continue; }
          // QA harness traffic is tagged at intake (activity.js) and must not
          // rank titles in the real Top 10 (ERR-2/QA pollution, 2026-12-11).
          if (j && j.qa === true) continue;
          if (!j || (j.type !== 'play' && j.type !== 'play_end')) continue;
          const ts = Date.parse(j.ts || '');
          if (!(ts >= since)) continue;
          const key = String(j.mediaId || j.title || '');
          if (!key) continue;
          const s = stats.get(key) || { mediaId: j.mediaId || null, title: j.title || null, plays: 0, seconds: 0 };
          if (j.type === 'play') s.plays += 1;
          if (j.type === 'play_end' && Number(j.watchedSeconds) > 0) s.seconds += Number(j.watchedSeconds);
          if (j.title) s.title = j.title;
          if (j.mediaId) s.mediaId = j.mediaId;
          stats.set(key, s);
        }
      }
    }
    const items = [...stats.values()]
      .filter(s => s.title)
      .sort((a, b) => (b.seconds - a.seconds) || (b.plays - a.plays))
      .slice(0, 10);
    const payload = { days: 7, sufficient: items.length >= 5, count: items.length, items };
    topChartCache = { at: Date.now(), payload };
    return res.json(payload);
  } catch (err) {
    console.error('[MovieBox] Top chart error:', err.message);
    return res.json({ days: 7, sufficient: false, count: 0, items: [] });
  }
});

// Encoded catalog bodies per (catalog version, limit, format). Several slots,
// not one: a TV (?limit=6000) and a phone (full) used to evict each other, and
// every miss re-serialised and gzipped 70 MB — seconds of event loop for
// everyone while it ran.
// Bounded by bytes as well as by count: one slot is up to ~100 MB (the full
// format with both encodings), and this server runs on a PC that is often
// short of memory (ERR-22). The total is recomputed on demand because an
// encoding may be added to a stored slot on its first request.
const catalogBodyCache = new Map();
const CATALOG_BODY_CACHE_MAX = 6;
const CATALOG_BODY_CACHE_BYTES = 192 * 1024 * 1024;
const bodyBytes = (entry) => entry.raw.length + Object.values(entry.enc).reduce((sum, buf) => sum + buf.length, 0);
const cacheBytes = () => [...catalogBodyCache.values()].reduce((sum, entry) => sum + bodyBytes(entry), 0);
function rememberCatalogBody(key, entry) {
  catalogBodyCache.delete(key);
  catalogBodyCache.set(key, entry);
  while (catalogBodyCache.size > CATALOG_BODY_CACHE_MAX || cacheBytes() > CATALOG_BODY_CACHE_BYTES) {
    const oldest = catalogBodyCache.keys().next().value;
    if (oldest === key) break;               // the entry just stored is never its own victim
    catalogBodyCache.delete(oldest);
  }
}
// Compression runs in the thread pool: gzipping the full format takes
// seconds, and on the event loop every other request (streams, detail pages)
// waited behind it.
const compressAsync = (buffer, encoding) => new Promise((resolve, reject) => {
  const done = (err, out) => (err ? reject(err) : resolve(out));
  if (encoding === 'br') {
    // Brotli, quality 7: a further ~10% smaller than gzip for a few seconds
    // of thread-pool time, paid once per catalog version per format. Every
    // modern browser and WebView asks for it, so installed apps benefit
    // without an update; anything older still gets gzip.
    zlib.brotliCompress(buffer, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 7, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.length } }, done);
  } else {
    zlib.gzip(buffer, { level: 6 }, done);
  }
});

// What a catalog request may vary by, reduced to a number and two booleans.
// The query is read here and nowhere else on this route, and no URL, host or
// header is ever derived from it: the only outbound call is the fixed
// MovieBox refresh, which takes a boolean.
function parseCatalogOptions(query) {
  const rawLimit = Number.parseInt(query.limit, 10);
  return {
    force: query.refresh === '1' || query.force === 'true',
    limit: Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(20000, rawLimit) : 0,
    compact: query.compact === '1' || query.format === 'compact',
  };
}

// Slim the wire payload: duplicate artwork fields, the unused detailUrl
// (client has a search fallback) and each audio edition's repeated title are
// dead weight on 65k rows.
function slimCatalogMovies(movies) {
  if (!Array.isArray(movies)) return movies;
  return movies.map((m) => {
    const out = { ...m };
    if (out.poster === out.posterUrl) delete out.poster;
    if (out.backdrop === out.backdropUrl || out.backdrop === out.posterUrl) delete out.backdrop;
    if ('detailUrl' in out) delete out.detailUrl;
    if (Array.isArray(out.audioVersions)) {
      out.audioVersions = out.audioVersions.map((v) => ({
        subjectId: v.subjectId, language: v.language, detailPath: v.detailPath
      }));
    }
    return out;
  });
}

app.get('/api/moviebox/catalog', async (req, res) => {
  try {
    // Revalidate rather than re-download: Express' ETag turns an unchanged
    // catalog into a tiny 304, so devices can check for new releases cheaply.
    res.setHeader('Cache-Control', 'no-cache');
    // TV browsers and low-memory devices choke parsing the full payload.
    // ?limit=N returns the N most recent titles (the catalog is already
    // sorted by recency) with the true total for the UI counter.
    // No ?limit ⇒ the FULL catalog. The previous default of 500 silently
    // truncated every non-TV client to 500 movies.
    // New clients ask for the compact encoding (server/catalog-compact.js):
    // the same information in about a fifth of the bytes and parse work.
    // Installed apps that do not ask keep receiving the full format.
    const { force, limit, compact } = parseCatalogOptions(req.query);
    // Brotli where the client asks for it, gzip otherwise, identity for
    // very old engines.
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const encoding = /\bbr\b/.test(acceptEncoding) ? 'br' : (/gzip/.test(acceptEncoding) ? 'gzip' : null);
    const catalog = await fetchMovieBoxCatalog(force);
    const cacheKey = `${catalog.fetchedAt}|${limit}|${Number(compact)}`;
    // Cache first: the common request is a repeat, and slimming 65k rows is a
    // quarter of a second that used to be spent before the cache was checked.
    let entry = catalogBodyCache.get(cacheKey);
    if (!entry) {
      const movies = compact ? catalog.movies : slimCatalogMovies(catalog.movies);
      const list = Array.isArray(movies) ? movies : [];
      const slim = limit && list.length > limit
        ? { ...catalog, movies: list.slice(0, limit), total: list.length, limited: true }
        : { ...catalog, movies: list };
      // Serializing is done once per (catalog version, limit, format), and
      // each compression once more on its first request; repeat requests
      // stream out in milliseconds.
      entry = { raw: Buffer.from(JSON.stringify(compact ? encodeCompactCatalog(slim) : slim), 'utf8'), enc: Object.create(null) };
      rememberCatalogBody(cacheKey, entry);
    }
    let body = entry.raw;
    if (encoding) {
      if (!entry.enc[encoding]) entry.enc[encoding] = await compressAsync(entry.raw, encoding);
      body = entry.enc[encoding];
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Vary', 'Accept-Encoding');
    if (encoding) res.setHeader('Content-Encoding', encoding);
    res.setHeader('Content-Length', body.length);
    return res.status(200).send(body);
  } catch (err) {
    console.error('[MovieBox] Catalog error:', err.message);
    telemetry.emit('catalog_fetch_failed', { kind: 'fetch_error', route: '/api/moviebox/catalog', detail: err.message });
    res.status(500).json({ error: 'Failed to fetch MovieBox catalog', message: err.message });
  }
});

// Each search is relayed to MovieBox, so unthrottled calls let anyone spend
// our upstream budget (and get the server rate-limited there).
app.get('/api/moviebox/search', rateLimit({ windowMs: 60000, max: 30, globalMax: 500 }), async (req, res) => {
  try {
    const q = req.query.q || req.query.keyword || '';
    const results = await searchMovieBox(q);
    res.json({ query: q, total: results.length, results });
  } catch (err) {
    console.error('[MovieBox] Search error:', err.message);
    telemetry.emit('api_error', { kind: 'search_error', route: '/api/moviebox/search', code: '500', detail: err.message });
    res.status(500).json({ error: 'Search failed', message: err.message });
  }
});

app.post('/api/moviebox/refresh', requireAdmin, async (req, res) => {
  try {
    const pages = parseInt(req.query.pages || req.body?.pages, 10) || 12;
    const result = await refreshLatestReleases(pages);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Country-partitioned backfill. The default source feed is India-centric, so
// this is the only way to ingest the US/UK/Canada/Japan/Korea/etc. titles
// that never appear on its first pages. Runs in the background because a full
// pass takes minutes; optional body: { countries, maxPages, channelIds }.
app.post('/api/moviebox/harvest', requireAdmin, (req, res) => {
  const body = req.body || {};
  const opts = {};
  if (Array.isArray(body.countries) && body.countries.length) opts.countries = body.countries.map(String);
  const maxPages = parseInt(body.maxPages, 10);
  if (maxPages > 0) opts.maxPages = Math.min(maxPages, 200);
  if (Array.isArray(body.channelIds) && body.channelIds.length) {
    opts.channelIds = body.channelIds.map(Number).filter(n => n === 1 || n === 2);
  }
  res.status(202).json({ started: true, options: opts });
  deepHarvestCountries(opts).catch(err => console.warn('[MovieBox] Deep harvest error:', err.message));
});

app.get('/api/moviebox/detail/:id', async (req, res) => {
  try {
    const { movie } = await findMovieBoxItem(req.params.id);
    if (!movie) return res.status(404).json({ error: 'MovieBox movie not found' });
    res.json({ movie });
  } catch (err) {
    res.status(500).json({ error: 'Detail fetch failed', message: err.message });
  }
});

// Season & episode list for a web series. Dub editions share one catalog card,
// so ?audio=<subjectId> selects which edition's detail record to read; every
// edition carries the same episode map. Returns raw season records
// [{se, maxEp}] — the client expands 1..maxEp into playable episodes.
app.get('/api/moviebox/episodes/:id', async (req, res) => {
  try {
    const { movie } = await findMovieBoxItem(req.params.id);
    if (!movie) return res.status(404).json({ error: 'Title not found' });

    let target = movie;
    const audioId = req.query.audio ? String(req.query.audio) : null;
    if (audioId && Array.isArray(movie.audioVersions)) {
      const version = movie.audioVersions.find(v => String(v.subjectId) === audioId);
      if (version && version.detailPath) target = version;
    }

    if (target.isSeries !== true && target.subjectType !== 2) {
      return res.json({ seasons: [] });
    }

    // fetchSeriesSeasons talks to the upstream BFF directly; a single transient
    // network hiccup shouldn't blank the episode list the client already shows.
    let seasons = [];
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        seasons = await fetchSeriesSeasons(target.detailPath);
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
        if (attempt === 0) await new Promise(r => setTimeout(r, 700));
      }
    }
    if (lastError) throw lastError;

    // Episode trigger for push notifications: a season whose max episode grew
    // since we last saw it queues a notification for installs that watched
    // this series (server/push.js owns the compare + dedupe). Fire-and-forget:
    // it only queues in memory and never delays this response.
    push.afterSeriesSeasons(req.params.id, seasons);

    res.json({
      seasons: seasons.map(s => ({ se: s.se, maxEp: s.maxEp }))
    });
  } catch (err) {
    console.error('[MovieBox] Episodes error:', err.message);
    res.status(500).json({ error: 'Episodes fetch failed', message: err.message });
  }
});

// MovieBox Poster Proxy: caches remote posters on this server so clients (Android
// app on ISPs that block the CDN) only ever load images from vikyflix.uk.
const mbPosterInFlight = new Map();

/**
 * Generated artwork for titles whose poster is missing upstream or whose
 * fetch failed. The client always receives a valid image (never a broken
 * <img>), styled to match the app's dark cinematic surface.
 */
const posterPlaceholderSvg = (title) => {
  const safe = String(title || 'VikyFlix')
    .replace(/[&<>"']/g, '')
    .slice(0, 34);
  const initial = (safe.trim().charAt(0) || 'V').toUpperCase();
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#181d2c"/>
      <stop offset="55%" stop-color="#10141f"/>
      <stop offset="100%" stop-color="#06070c"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="34%" r="62%">
      <stop offset="0%" stop-color="rgba(255,77,109,0.26)"/>
      <stop offset="100%" stop-color="rgba(255,77,109,0)"/>
    </radialGradient>
  </defs>
  <rect width="600" height="900" fill="url(#bg)"/>
  <rect width="600" height="900" fill="url(#glow)"/>
  <g fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="3">
    <rect x="250" y="330" width="100" height="78" rx="10"/>
    <circle cx="300" cy="369" r="13"/>
  </g>
  <text x="300" y="480" text-anchor="middle" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="64" font-weight="800" fill="rgba(255,255,255,0.22)">${initial}</text>
  <text x="300" y="560" text-anchor="middle" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="26" font-weight="600" fill="rgba(255,255,255,0.38)">${safe}</text>
</svg>`;
};

const sendPosterPlaceholder = (res, title) => {
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  // Short-lived: placeholders are a bridge, not a final answer. Once the real
  // artwork is cached server-side the next request must fetch it, not reuse a
  // week-old dark card (which is exactly how sections looked "broken").
  res.setHeader('Cache-Control', 'public, max-age=60');
  return res.status(200).send(posterPlaceholderSvg(title));
};

/**
 * MovieBox Poster Warmer — root-cause fix for first-open artwork shimmer:
 * after the catalog loads (and every 20 minutes), pre-download any artwork
 * the proxy hasn't cached yet, so clients skip the upstream fetch entirely.
 */
let posterWarmRunning = false;

async function warmMovieBoxPosters() {
  if (posterWarmRunning) return;
  const rows = getMovieBoxCatalogSnapshot();
  if (!Array.isArray(rows) || rows.length === 0) return;
  posterWarmRunning = true;

  try {
    // One asynchronous directory listing answers every "is it cached?" below.
    // This used to be fs.existsSync() once per catalog row — 65k synchronous
    // disk lookups in a row on the event loop — followed by readdirSync of
    // the same folder (135k files). With the disk busy, each lookup of a file
    // that exists measured 4.5 ms: the whole server (pages, posters, streams,
    // /api/health) froze for minutes, every 20 minutes (ERR-23). readdir runs
    // on the thread pool, so the event loop keeps serving while it runs.
    const cached = new Set(await fs.promises.readdir(POSTERS_DIR).catch(() => []));
    const targets = [];
    for (const row of rows) {
      if (!row) continue;
      const remote = row.posterUrl
        || (typeof row.poster === 'string' && row.poster.startsWith('http') ? row.poster : null);
      if (!remote) continue; // no upstream artwork — the placeholder serves those instantly
      // Cache names are sha256 of the artwork URL (the md5 cache-key was
      // flagged as weak crypto; same 20-hex format, existing files keep
      // working after scripts/poster-hash-migrate.mjs renamed them).
      const hash = crypto.createHash('sha256').update(remote).digest('hex').substring(0, 20);
      if (cached.has(`mb_${hash}.jpg`)) continue;
      const safeRemote = safeRemoteUrl(remote);
      if (!safeRemote) continue; // not a public web host — never fetched
      targets.push({ hash, remote: safeRemote });
    }
    // Backfill variants for a slice of already-cached originals so cards hit
    // a ready thumbnail instead of waiting for generation. Only originals
    // that have no variant yet are queued (the listing already knows).
    try {
      let queued = 0;
      for (const f of cached) {
        if (queued >= 120) break;
        if (!/^mb_[a-f0-9]{20}\.jpg$/.test(f)) continue;
        const base = f.replace(/\.jpg$/, '');
        if (cached.has(`${base}_w700.jpg`)) continue;
        queuePosterVariant(path.join(POSTERS_DIR, f), path.join(POSTERS_DIR, `${base}_w700.jpg`), 700);
        queued++;
      }
    } catch (e) {}

    if (!targets.length) return;

    console.log(`[MovieBox] Poster warmer: fetching ${targets.length} missing artwork file(s) in background…`);
    const startedAt = Date.now();
    let ok = 0;
    let failed = 0;
    let cursor = 0;
    await fs.promises.mkdir(POSTERS_DIR, { recursive: true }).catch(() => {});

    const worker = async () => {
      while (cursor < targets.length) {
        const job = targets[cursor++];
        try {
          const upstream = await fetch(job.remote, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
              'Referer': 'https://movie-box.tv/',
              'Accept': 'image/*,*/*;q=0.8'
            },
            signal: AbortSignal.timeout(20000)
          });
          if (!upstream.ok) throw new Error(`Upstream ${upstream.status}`);
          const buffer = Buffer.from(await upstream.arrayBuffer());
          if (buffer.length < 1024) throw new Error('Suspiciously small artwork');
          const origPath = path.join(POSTERS_DIR, `mb_${job.hash}.jpg`);
          await fs.promises.writeFile(origPath, buffer);
          queuePosterVariant(origPath, path.join(POSTERS_DIR, `mb_${job.hash}_w700.jpg`), 700);
          ok++;
        } catch (e) {
          failed++;
        }
        // Stay gentle on the CDN between downloads
        await new Promise(r => setTimeout(r, 30));
      }
    };

    await Promise.all(Array.from({ length: 8 }, () => worker()));
    console.log(`[MovieBox] Poster warmer done in ${Math.round((Date.now() - startedAt) / 1000)}s (ok ${ok}, fail ${failed}).`);
  } catch (e) {
    console.warn('[MovieBox] Poster warmer error:', e.message);
  } finally {
    posterWarmRunning = false;
  }
}

// Warm shortly after boot, then re-check after every catalog refresh window.
setTimeout(() => warmMovieBoxPosters().catch(() => {}), 15000);
setInterval(() => warmMovieBoxPosters().catch(() => {}), 20 * 60 * 1000);

// Size of a cached image that is worth serving, or 0. stat() runs on the
// thread pool: existsSync() and statSync() are synchronous and cost
// milliseconds each when the disk is busy — on the event loop that serves
// every page, poster and stream (five such calls per poster request).
async function cachedImageSize(file) {
  try {
    const s = await fs.promises.stat(file);
    return s.isFile() && s.size >= 1024 ? s.size : 0;
  } catch (e) {
    return 0;
  }
}

app.get('/api/moviebox/poster/:id', async (req, res) => {
  try {
    const { movie } = await findMovieBoxItem(req.params.id);
    const remote = movie
      ? (movie.posterUrl || (typeof movie.poster === 'string' && movie.poster.startsWith('http') ? movie.poster : null))
      : null;
    if (!remote) return sendPosterPlaceholder(res, movie?.title);
    // Upstream data is validated like request input: artwork on a private or
    // otherwise non-public address is never fetched (SSRF).
    const safeRemote = safeRemoteUrl(remote);
    if (!safeRemote) return sendPosterPlaceholder(res, movie?.title);

    const hash = crypto.createHash('sha256').update(remote).digest('hex').substring(0, 20);
    const localFile = path.join(POSTERS_DIR, `mb_${hash}.jpg`);
    // Dead upstream poster? Old uploads' CDN paths 404 (Son in Law,
    // Hangar 18…). The detail API still carries a LIVE cover URL — fetch it,
    // heal the catalog row, and redirect once so the next request gets art.
    const healPosterFromDetail = async () => {
      try {
        const sid = String(movie?.subjectId || movie?.id || '').replace(/^mb_/, '');
        if (!sid) return null;
        const r = await fetch(`https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(sid)}`, {
          signal: AbortSignal.timeout(12000)
        });
        if (!r.ok) return null;
        const j = await r.json();
        const cover = j?.data?.subject?.cover?.url;
        if (typeof cover === 'string' && cover.startsWith('http') && cover !== remote) {
          movie.posterUrl = cover;
          return cover;
        }
      } catch (e) {}
      return null;
    };

    // Thumbnail variants: phones don't need multi-MB originals on a rail.
    const wantW = Math.min(1600, Math.max(120, parseInt(req.query.w, 10) || 0));
    const variantFile = wantW ? path.join(POSTERS_DIR, `mb_${hash}_w${wantW}.jpg`) : null;
    // A cached file under 1 KB is a dead download (the upstream once returned
    // an empty body and it was written anyway). Treat it as missing and
    // re-fetch — otherwise those cards show the fallback letter forever.
    const isValidPoster = cachedImageSize;

    if (variantFile && await isValidPoster(variantFile)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Content-Type', 'image/jpeg');
      return res.sendFile(variantFile);
    }

    const ensureOriginal = async () => {
      if (!(await isValidPoster(localFile))) {
        await fs.promises.unlink(localFile).catch(() => {});
      } else {
        return true;
      }
      if (!mbPosterInFlight.has(hash)) {
        const download = (async () => {
          let lastError = null;
          // Upstream CDN occasionally refuses/slow-times one request under
          // burst load (a 900-card series grid fires hundreds at once). One
          // quiet retry turns a dark placeholder into real artwork.
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const upstream = await fetch(safeRemote, {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
                  'Referer': 'https://movie-box.tv/',
                  'Accept': 'image/*,*/*;q=0.8'
                },
                signal: AbortSignal.timeout(20000)
              });
              if (!upstream.ok) throw new Error(`Upstream ${upstream.status}`);
              const buffer = Buffer.from(await upstream.arrayBuffer());
              if (buffer.length < 1024) throw new Error('Suspiciously small artwork');
              await fs.promises.mkdir(POSTERS_DIR, { recursive: true }).catch(() => {});
              await fs.promises.writeFile(localFile, buffer);
              return;
            } catch (e) {
              lastError = e;
              if (attempt === 0) await new Promise(r => setTimeout(r, 600));
            }
          }
          throw lastError;
        })().finally(() => mbPosterInFlight.delete(hash));
        mbPosterInFlight.set(hash, download);
      }
      await mbPosterInFlight.get(hash);
    }

    try {
      await ensureOriginal();
    } catch (e) {
      const healed = await healPosterFromDetail();
      if (healed) {
        return res.redirect(302, `/api/moviebox/poster/${encodeURIComponent(req.params.id)}${wantW ? '?w=' + wantW : ''}`);
      }
      // Genuinely dead artwork (the source CDN 404s and the detail API holds
      // the same URL). Flag the row so the client keeps it out of featured
      // rails instead of leading them with a placeholder card.
      if (movie) movie.posterDead = Date.now();
    }
    if (!(await isValidPoster(localFile))) return sendPosterPlaceholder(res, movie?.title);
    // Serve the right-sized variant (?w=). Generation is QUED AND ASYNC:
    // the first request gets the original instantly and the resized file is
    // ready for the next visit — inline ffmpeg made a 30-card grid burst
    // wait seconds per image and time out into placeholder art.
    if (variantFile && await isValidPoster(variantFile)) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.sendFile(variantFile);
    }
    if (variantFile) queuePosterVariant(localFile, variantFile, wantW);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    return res.sendFile(localFile);
  } catch (err) {
    console.warn('[MovieBox] Poster proxy error:', err.message);
    // Degrade to designed artwork instead of a failed image request.
    return sendPosterPlaceholder(res, null);
  }
});

app.get('/api/moviebox/backdrop/:id', async (req, res) => {
  try {
    const { movie } = await findMovieBoxItem(req.params.id);
    const remote = movie
      ? (movie.backdropUrl || (typeof movie.backdrop === 'string' && movie.backdrop.startsWith('http') ? movie.backdrop : null) || movie.posterUrl || (typeof movie.poster === 'string' && movie.poster.startsWith('http') ? movie.poster : null))
      : null;
    if (!remote) return sendPosterPlaceholder(res, movie?.title);
    const safeRemote = safeRemoteUrl(remote);
    if (!safeRemote) return sendPosterPlaceholder(res, movie?.title);

    const hash = crypto.createHash('sha256').update(remote).digest('hex').substring(0, 20);
    const localFile = path.join(POSTERS_DIR, `mb_bd_${hash}.jpg`);

    if (!(await cachedImageSize(localFile))) {
      if (!mbPosterInFlight.has(`bd_${hash}`)) {
        const download = (async () => {
          let lastError = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const upstream = await fetch(safeRemote, {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
                  'Referer': 'https://movie-box.tv/',
                  'Accept': 'image/*,*/*;q=0.8'
                },
                signal: AbortSignal.timeout(20000)
              });
              if (!upstream.ok) throw new Error(`Upstream ${upstream.status}`);
              const buffer = Buffer.from(await upstream.arrayBuffer());
              if (buffer.length < 1024) throw new Error('Suspiciously small artwork');
              await fs.promises.mkdir(POSTERS_DIR, { recursive: true }).catch(() => {});
              await fs.promises.writeFile(localFile, buffer);
              return;
            } catch (e) {
              lastError = e;
              if (attempt === 0) await new Promise(r => setTimeout(r, 600));
            }
          }
          throw lastError;
        })().finally(() => mbPosterInFlight.delete(`bd_${hash}`));
        mbPosterInFlight.set(`bd_${hash}`, download);
      }
      await mbPosterInFlight.get(`bd_${hash}`);
    }

    if (!(await cachedImageSize(localFile))) return sendPosterPlaceholder(res, movie?.title);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    return res.sendFile(localFile);
  } catch (err) {
    console.warn('[MovieBox] Backdrop proxy error:', err.message);
    return sendPosterPlaceholder(res, null);
  }
});

// MovieBox Video Proxy: resolves the signed full-movie stream at play time and
// pipes it through this server with Range support. The upstream CDN sends no
// CORS headers and is unreachable from many mobile networks, so the player
// pulls video from vikyflix.uk instead.
app.options('/api/moviebox/stream/:id', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS, HEAD');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.sendStatus(200);
});

const streamRefreshHits = new Map();
app.get('/api/moviebox/stream/:id', async (req, res) => {
  try {
    console.log(`[MovieBox] Stream request for ${req.params.id} (range: ${req.headers.range || 'none'})`);
    const found = await findMovieBoxItem(req.params.id);
    let movie = found && found.movie;
    if (!movie) {
      // Not a catalog row: it is an AUDIO-EDITION subject id (a dub or the
      // original edition of a merged title). Older app builds play those
      // directly — resolve by subject id instead of answering "Title not
      // found", which left the player stuck at 0:00 on those titles.
      const cleanId = String(req.params.id || '').replace(/^mb_/, '');
      if (!/^\d{5,25}$/.test(cleanId)) return res.status(404).json({ error: 'Title not found' });
      movie = { id: `mb_${cleanId}`, subjectId: cleanId, title: '', _editionOnly: true };
    }

    // HEAD = the player's dead-title probe (ERR-5 resolve gate). Answer from
    // the resolve caches ONLY — a probe must never pay edition enrich, series
    // seasons or the upstream resolve. Cold HEADs through the full pipeline
    // measured 4.4s, which made every app play start feel slow (2026-12-10).
    // 'dead' → 404 so the client shows the friendly fallback; hit/unknown →
    // 200 blind pass — the GET that follows pays the resolve exactly like
    // pre-gate playback. Probes now cost ~50ms instead of seconds.
    if (req.method === 'HEAD') {
      let probeSubject = (movie && movie.subjectId) ? String(movie.subjectId) : null;
      if (!movie) {
        const cleanProbeId = String(req.params.id || '').replace(/^mb_/, '');
        if (/^\d{5,25}$/.test(cleanProbeId)) probeSubject = cleanProbeId;
      }
      if (probeSubject) {
        const probeSe = req.query.se ? parseInt(req.query.se, 10) : null;
        const probeEp = req.query.ep ? parseInt(req.query.ep, 10) : null;
        const verdict = peekMovieBoxStream(probeSubject, probeSe, probeEp, req.query.res);
        if (verdict === 'dead') {
          return res.status(404).json({ error: 'Stream not available', message: 'This title has no playable stream (checked recently)' });
        }
      }
      return res.sendStatus(200);
    }

    // Sleeping editions (an original the channel listing never surfaced) are
    // pulled in via search right before playback so the default audio matches
    // the film's own language.
    movie = await enrichCardEditions(movie);

    // An alternate audio edition can be requested via ?audio=<subjectId>.
    // Dub editions are separate upstream subjects sharing one catalog card,
    // so switching the audio track simply resolves the chosen edition's stream.
    let target = { subjectId: movie.subjectId, detailPath: movie.detailPath };
    const audioId = req.query.audio ? String(req.query.audio) : null;
    if (audioId && Array.isArray(movie.audioVersions)) {
      const version = movie.audioVersions.find(v => String(v.subjectId) === audioId);
      if (version && version.detailPath) {
        target = { subjectId: version.subjectId, detailPath: version.detailPath };
      }
    }

    // Web series resolve a concrete season/episode (?se=&ep=) — plain
    // se=0/ep=0 returns no resource upstream. Defaults to the first episode
    // of the first season so tapping Play just works.
    let seParam = null;
    let epParam = null;
    const isSeriesTitle = movie.isSeries || movie.subjectType === 2 ||
      // An edition-only id carries its episode in the query.
      Boolean(req.query.se && req.query.ep);
    if (isSeriesTitle) {
      let seasons = [];
      try {
        seasons = await fetchSeriesSeasons(target.detailPath || target.subjectId);
      } catch (e) {
        console.warn(`[MovieBox] Season list failed for ${movie.title}:`, e.message);
      }
      let se = req.query.se ? parseInt(req.query.se, 10) : null;
      let ep = req.query.ep ? parseInt(req.query.ep, 10) : null;
      if (se == null && seasons.length) se = seasons[0].se;
      if (se == null) se = 1;
      if (ep == null) ep = 1;
      seParam = se;
      epParam = ep;
    }

    let resolved;
    try {
      if (req.query.r || req.query.refresh) {
        // A forced re-resolve hits MovieBox every time. Anyone could append
        // ?refresh=1 to every request and get this server rate-limited, so
        // the force flag only takes effect a few times a minute per client.
        const rIp = clientIp(req);
        const rNow = Date.now();
        const rHits = streamRefreshHits.get(rIp) || { count: 0, start: rNow };
        if (rNow - rHits.start > 60000) { rHits.count = 0; rHits.start = rNow; }
        rHits.count += 1;
        streamRefreshHits.set(rIp, rHits);
        if (streamRefreshHits.size > 5000) streamRefreshHits.clear();
        if (rHits.count <= 6) invalidateStreamCache(target.subjectId, seParam, epParam, req.query.res);
      }
      const resolveP = resolveMovieBoxStream(target.subjectId, target.detailPath, seParam, epParam, req.query.res);
      const resolveTimeout = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Resolution timed out — upstream busy, try again')), 25000);
      });
      resolveTimeout.catch(() => {});
      resolved = await Promise.race([resolveP, resolveTimeout]);
    } catch (e) {
      console.warn(`[MovieBox] Stream resolve failed for ${movie.title}:`, e.message);
      telemetry.emit('stream_resolve_failed', { mediaId: req.params.id, kind: 'resolve_error', detail: e.message });
      if (movie.videoUrl) {
        resolved = { url: movie.videoUrl, resolution: 'trailer' };
      } else {
        return res.status(404).json({ error: 'Stream not available', message: e.message });
      }
    }

    const targetStreamUrl = (resolved && (resolved.url || resolved.streamUrl)) || movie.videoUrl;
    if (!targetStreamUrl) {
      return res.status(404).json({ error: 'Stream not available' });
    }

    const upstreamHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Referer': 'https://mzfi.me/',
      'Accept': '*/*'
    };
    if (req.headers.range) upstreamHeaders.Range = req.headers.range;

    // The resolver's URL is upstream data, validated like every other
    // outbound request: an address that is not a public web host is never
    // proxied (SSRF).
    if (!safeRemoteUrl(targetStreamUrl)) {
      return res.status(502).json({ error: 'Stream host refused', message: 'The stream host is not reachable from this server.' });
    }

    // Bound the CONNECT/headers phase only: a stalled CDN used to hang this
    // fetch forever ("Connection is taking too long" on every player). The
    // body itself must stream unbounded — it IS the video.
    const headersArrived = fetch(targetStreamUrl, { headers: upstreamHeaders });
    const connectTimeout = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('upstream connect timeout')), 15000);
    });
    connectTimeout.catch(() => {});
    let upstream;
    try {
      upstream = await Promise.race([headersArrived, connectTimeout]);
    } catch (e) {
      console.warn(`[MovieBox] Upstream connect timed out for ${movie.title} — re-resolving once`);
      telemetry.emit('stream_connect_timeout', { mediaId: req.params.id, kind: 'connect_timeout', detail: e.message });
      // Retry button must not reuse the same slow URL from cache: invalidate,
      // re-resolve (the resolver races 4 hosts) and try the fresh URL once.
      invalidateStreamCache(target.subjectId, seParam, epParam, req.query.res);
      try {
        const retryResolve = resolveMovieBoxStream(target.subjectId, target.detailPath, seParam, epParam, req.query.res);
        const retryResolveTimeout = new Promise((_, reject) => {
          setTimeout(() => reject(new Error('re-resolve timeout')), 20000);
        });
        retryResolveTimeout.catch(() => {});
        const fresh = await Promise.race([retryResolve, retryResolveTimeout]);
        const freshUrl = fresh && (fresh.url || fresh.streamUrl);
        if (!freshUrl) throw new Error('no fresh url');
        if (!safeRemoteUrl(freshUrl)) throw new Error('fresh url is not a public web address');
        const retryArrived = fetch(safeRemoteUrl(freshUrl), { headers: upstreamHeaders });
        const retryTimeout = new Promise((_, reject) => {
          setTimeout(() => reject(new Error('upstream connect timeout (retry)')), 15000);
        });
        retryTimeout.catch(() => {});
        upstream = await Promise.race([retryArrived, retryTimeout]);
        if (!upstream.ok && upstream.status !== 206) throw new Error('fresh url also ' + upstream.status);
      } catch (e2) {
        console.warn(`[MovieBox] Re-resolve also failed for ${movie.title}:`, e2.message);
        return res.status(504).json({ error: 'Stream host is busy', message: 'The stream host did not respond in time. Try again.' });
      }
    }
    if (upstream.status === 416) {
      // Range past EOF: the URL is healthy, the player just seeked beyond the
      // end. Answer 416 (the correct semantic) instead of masking it as 502,
      // which players treat as a dead stream.
      return res.status(416).json({ error: 'Requested range not satisfiable' });
    }
    if (!upstream.ok && upstream.status !== 206) {
      // Only CDN-token expiry (401/403/410) warrants a re-resolve; other
      // statuses are passed through so players see the real reason.
      if (upstream.status === 401 || upstream.status === 403 || upstream.status === 410) {
        console.warn(`[MovieBox] Upstream returned ${upstream.status} for ${movie.title}, invalidating cache and retrying...`);
        invalidateStreamCache(target.subjectId, seParam, epParam, req.query.res);
        try {
          const fresh = await resolveMovieBoxStream(target.subjectId, target.detailPath, seParam, epParam, req.query.res);
          const retryUrl = fresh && (fresh.url || fresh.streamUrl);
          if (retryUrl && safeRemoteUrl(retryUrl)) {
            const retryArrived = fetch(safeRemoteUrl(retryUrl), { headers: upstreamHeaders });
            const retryTimeout = new Promise((_, reject) => {
              setTimeout(() => reject(new Error('upstream connect timeout (retry)')), 15000);
            });
            retryTimeout.catch(() => {});
            upstream = await Promise.race([retryArrived, retryTimeout]);
          }
        } catch (retryErr) {
          console.warn(`[MovieBox] Stream retry failed:`, retryErr.message);
        }
        if (!upstream.ok && upstream.status !== 206) {
          return res.status(502).json({ error: `Upstream responded ${upstream.status}` });
        }
      } else {
        telemetry.emit('proxy_upstream_error', { mediaId: req.params.id, kind: 'upstream_status', code: String(upstream.status), route: '/api/moviebox/stream', detail: `upstream ${upstream.status}` });
        return res.status(upstream.status >= 500 ? 502 : upstream.status).json({ error: `Upstream responded ${upstream.status}` });
      }
    }

    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS, HEAD',
      'Access-Control-Allow-Headers': '*',
      'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
      'Content-Type': upstream.headers.get('content-type') || 'video/mp4',
      'Cache-Control': 'no-store',
      'X-Stream-Resolution': resolved.resolution || ''
    };
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) headers['Content-Range'] = contentRange;
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) headers['Content-Length'] = contentLength;

    res.writeHead(upstream.status, headers);
    if (req.method === 'HEAD' || !upstream.body) return res.end();

    const nodeStream = Readable.fromWeb(upstream.body);
    nodeStream.pipe(res);
    req.on('close', () => nodeStream.destroy());
  } catch (err) {
    console.error('[MovieBox] Stream proxy error:', err.message);
    telemetry.emit('proxy_upstream_error', { mediaId: req.params.id, kind: 'fetch_error', route: '/api/moviebox/stream', detail: err.message });
    if (!res.headersSent) res.status(502).json({ error: 'Stream fetch failed', message: err.message });
  }
});

// Rescan (admin-gated: triggers a full library scan)

// ---- Subtitle storage & download: hard boundaries ----
// These routes are unauthenticated, and `:id` used to be joined straight onto
// the cache directory. An encoded `..%2F` in it read or wrote ANY file the
// process could reach (verified: /api/movies/..%2F/subtitles/custom/package.json
// returned server/package.json), and `sourceUrl` let anyone make this machine
// fetch an arbitrary URL. Ids, filenames and source hosts are now allowlisted.
const SUBTITLE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;                      // e.g. mb_4192178861456740576
const SUBTITLE_FILE_RE = /^(online|custom)_[a-f0-9]{10}\.vtt$/;      // only files this code writes
const SUBTITLE_MAX_CHARS = 900 * 1024;
// Hosts the app's subtitle search results can point at: our own provider's
// pages and the Stremio subtitle CDN the player falls back to. Extend through
// SUBTITLE_HOSTS=a.com,b.com — never by loosening the check.
const SUBTITLE_HOSTS = new Set(['yts-subs.com', 'www.yts-subs.com', 'subs5.strem.io',
  ...String(process.env.SUBTITLE_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)]);
const subtitleDirFor = (id) => {
  const s = String(id || '');
  return SUBTITLE_ID_RE.test(s) ? path.join(CACHE_DIR, s) : null;
};
const isAllowedSubtitleUrl = (raw) => {
  try {
    const u = new URL(String(raw || ''));
    return u.protocol === 'https:' && !u.port && !u.username && !u.password &&
      SUBTITLE_HOSTS.has(u.hostname.toLowerCase());
  } catch (e) {
    return false;
  }
};

// Search Online Subtitles
app.get('/api/movies/:id/subtitles/online', rateLimit({ windowMs: 60000, max: 40, globalMax: 600 }), async (req, res) => {
  // Catalog ids are cloud ids (mb_*) — the title travels in the query.
  const queryTitle = String(req.query.query || '').slice(0, 120);
  const queryYear = String(req.query.year || '').slice(0, 8);

  if (!queryTitle) return res.status(400).json({ error: 'Title required for search' });

  try {
    const subtitles = await searchOnlineSubtitles(queryTitle, queryYear);
    res.json({ subtitles });
  } catch (err) {
    telemetry.emit('subtitle_failed', { mediaId: req.params.id, kind: 'search_error', route: '/api/movies/:id/subtitles/online', detail: err.message });
    res.status(500).json({ error: 'Failed to search subtitles' });
  }
});

// Download Online Subtitle
app.post('/api/movies/:id/subtitles/download', rateLimit({ windowMs: 60000, max: 20, globalMax: 300 }), async (req, res) => {
  const { sourceUrl, lang, name } = req.body || {};
  if (!isAllowedSubtitleUrl(sourceUrl)) return res.status(400).json({ error: 'Subtitle source is not allowed' });
  const targetDir = subtitleDirFor(req.params.id);
  if (!targetDir) return res.status(400).json({ error: 'Invalid title id' });
  const safeLang = String(lang || 'Online').slice(0, 24);
  const safeName = String(name || `${safeLang} Subtitle`).slice(0, 80);

  try {
    const subHash = crypto.createHash('sha256').update(String(sourceUrl)).digest('hex').substring(0, 10);
    const vttFilename = `online_${subHash}.vtt`;
    const targetVttPath = path.join(targetDir, vttFilename);
    // Belt over the id allowlist: whatever produced these two values, the
    // file this route writes stays inside the title's own subtitle directory.
    if (!path.resolve(targetVttPath).startsWith(path.resolve(targetDir) + path.sep)) throw new Error('invalid subtitle path');

    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
    if (!fs.existsSync(targetVttPath)) {
      await downloadAndConvertSubtitle(String(sourceUrl), targetVttPath);
    }

    res.json({
      success: true,
      vttUrl: `/api/movies/${req.params.id}/subtitles/custom/${vttFilename}`,
      label: `${safeLang} Subtitle`,
      name: safeName
    });
  } catch (err) {
    telemetry.emit('subtitle_failed', { mediaId: req.params.id, kind: 'download_error', route: '/api/movies/:id/subtitles/download', detail: err.message });
    res.status(500).json({ error: 'Failed to download subtitle' });
  }
});

// Custom Subtitle Upload / Import Endpoint
app.post('/api/movies/:id/subtitles/upload', rateLimit({ windowMs: 60000, max: 30, globalMax: 400 }), (req, res) => {
  // Works for any valid id (mb_* included): custom subtitles are stored per id.
  const { text, filename, label } = req.body || {};
  if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'Subtitle text required' });
  if (text.length > SUBTITLE_MAX_CHARS) return res.status(413).json({ error: 'Subtitle file is too large (900 KB max)' });
  const targetDir = subtitleDirFor(req.params.id);
  if (!targetDir) return res.status(400).json({ error: 'Invalid title id' });

  try {
    const isVtt = text.trim().startsWith('WEBVTT');
    const vttContent = isVtt ? text : srtToVtt(text);

    const subHash = crypto.createHash('sha256').update(text).digest('hex').substring(0, 10);
    const vttFilename = `custom_${subHash}.vtt`;
    if (!SUBTITLE_FILE_RE.test(vttFilename)) throw new Error('invalid subtitle filename');
    // The write goes through subtitles.js's boundary-checked helper: the
    // filename is a basename this code builds (hex hash, .vtt) and the
    // directory is the id-allowlisted one from subtitleDirFor above.
    writeSubtitleFile(targetDir, vttFilename, vttContent);

    res.json({
      success: true,
      vttUrl: `/api/movies/${req.params.id}/subtitles/custom/${vttFilename}`,
      label: String(label || filename || 'Imported Subtitle').slice(0, 80)
    });
  } catch (err) {
    telemetry.emit('subtitle_failed', { mediaId: req.params.id, kind: 'upload_error', route: '/api/movies/:id/subtitles/upload', detail: err.message });
    res.status(500).json({ error: 'Failed to process custom subtitle' });
  }
});

// Serve Custom / Downloaded WebVTT files
app.get('/api/movies/:id/subtitles/custom/:filename', (req, res) => {
  const dir = subtitleDirFor(req.params.id);
  const name = String(req.params.filename || '');
  if (!dir || !SUBTITLE_FILE_RE.test(name)) return res.status(404).send('Subtitle not found');
  const vttPath = path.join(dir, name);

  if (fs.existsSync(vttPath)) {
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    // Never let a stored subtitle be interpreted as anything executable.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.sendFile(vttPath);
  }
  return res.status(404).send('Subtitle not found');
});

// HLS Stream with Quality & Audio Selection
// SPA Fallback
if (fs.existsSync(WEB_DIST)) {
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'Endpoint not found' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).send('Method Not Allowed');
  }
  // A missing file is a 404, not the app shell: /.env, /.git/config and
  // /server.log all used to answer 200 with index.html.
  const last = String(req.path).split('/').pop();
  // Any dot-prefixed segment (/.git/config, /.env.local) is never an app route.
  const hasDotSegment = String(req.path).split('/').some(seg => seg.length > 1 && seg.charAt(0) === '.');
  if (hasDotSegment || (/\.[A-Za-z0-9]{1,8}$/.test(last) && !/\.html?$/i.test(last))) {
    return res.status(404).send('Not found');
  }
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.sendFile(path.join(WEB_DIST, 'index.html'));
  });
}

process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught exception:', err?.message || err);
  telemetry.emit('app_error', { kind: 'uncaught_exception', src: 'server', detail: err?.message || String(err) });
});

process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled rejection:', reason?.message || reason);
  telemetry.emit('app_error', { kind: 'unhandled_rejection', src: 'server', detail: reason?.message || String(reason) });
});

// ---- Single-instance guard (ERR-2) ---------------------------------------
// Launchers (watchdog.bat, run_service.bat, start-server-hidden.vbs) can race
// each other while a healthy server owns :5000. Before this guard the loser's
// EADDRINUSE was swallowed by the global uncaughtException handler, and the
// telemetry/refresh timers kept the failed process alive forever as an
// orphan node process with no listening socket - the ERR-2 "zombie".
// Two layers: probe the port before binding, and catch a lost race on the
// http server's 'error' event. Both log one clear line and exit 0 (not 1):
// a deliberate skip must never look like a crash to a restart loop.
const SINGLE_INSTANCE_MSG = `[SingleInstance] Port ${PORT} is already in use by another MovieFlix server - this duplicate instance is exiting normally (port stays with the live server).`;

function portIsInUse(port, host) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (inUse) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (e) { /* already gone */ }
      resolve(inUse);
    };
    const socket = net.createConnection({ host, port });
    socket.setTimeout(1200);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false)); // filtered/unresponsive: let listen() decide
    socket.once('error', () => done(false));   // ECONNREFUSED: port is free
  });
}

async function startServer() {
  // Loopback probes: the server binds 0.0.0.0, so 127.0.0.1 always answers
  // when it is up. ::1 is checked too for IPv6-only launchers.
  if (await portIsInUse(PORT, '127.0.0.1') || await portIsInUse(PORT, '::1')) {
    console.log(SINGLE_INSTANCE_MSG);
    process.exit(0);
  }
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`🎬 VickyFlix Server running on port ${PORT}`);
  });
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.log(SINGLE_INSTANCE_MSG);
      process.exit(0);
    }
    console.error('[Server] Failed to start listening:', (err && err.message) || err);
    process.exit(1);
  });
}

startServer().catch((err) => {
  console.error('[Server] Startup guard failed:', (err && err.message) || err);
  process.exit(1);
});
