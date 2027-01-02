const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');
const http = require('http');
const https = require('https');
const dns = require('dns').promises;
const { Readable } = require('stream');
const { execFile } = require('child_process');
require('dotenv').config();

const { pruneCache } = require('./transcoder');
const { searchOnlineSubtitles, downloadAndConvertSubtitle, srtToVtt, isPrivateHost, writeSubtitleFile } = require('./subtitles');
const { fetchMovieBoxCatalog, refreshLatestReleases, refreshLatestFeed, deepHarvestCountries, harvestLatestAndRatedSlices, harvestYearSlices, findMovieBoxItem, findMovieBoxItemWithEditions, searchMovieBox, resolveMovieBoxStream, getPlayHeaders, refreshDynamicPlayHeaders, invalidateStreamCache, peekMovieBoxStream, fetchSeriesSeasons, enrichCardEditions, enrichEditionSweep, getMovieBoxCatalogSnapshot, getMovieBoxCatalogMeta, bffFetch } = require('./moviebox');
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
// --- Poster variant queue (bounded concurrency) ---
// Jobs are deduped per output file and tracked as promises: first-time poster
// requests wait briefly for the resize (up to POSTER_VARIANT_WAIT_MS) so the
// response is the small thumbnail, not the 400 KB original. Warmer callers
// fire and forget.
const posterVariantQueue = [];
let posterVariantRunning = 0;
const POSTER_VARIANT_MAX = 6;
const POSTER_VARIANT_WAIT_MS = 2200;
const posterVariantJobs = new Map(); // outFile -> Promise<boolean>

async function posterVariantReady(outFile) {
  try {
    const st = await fs.promises.stat(outFile);
    return st.size >= 1024;
  } catch (e) {
    return false;
  }
}

function ensurePosterVariant(srcFile, outFile, width, waitMs = 0) {
  let job = posterVariantJobs.get(outFile);
  if (!job) {
    job = (async () => {
      if (await posterVariantReady(outFile)) return true;
      // A 0-byte or truncated variant is a dead download: drop it and rebuild.
      await fs.promises.unlink(outFile).catch(() => {});
      return new Promise((resolve) => {
        posterVariantQueue.push({ srcFile, outFile, width, resolve });
        drainPosterVariants();
      });
    })().catch(() => false).finally(() => posterVariantJobs.delete(outFile));
    posterVariantJobs.set(outFile, job);
  }
  if (!waitMs) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(async () => finish(await posterVariantReady(outFile)), waitMs);
    job.then((ok) => finish(Boolean(ok)), () => finish(false));
  });
}

function queuePosterVariant(srcFile, outFile, width) {
  ensurePosterVariant(srcFile, outFile, width, 0).catch(() => {});
}

function drainPosterVariants() {
  while (posterVariantRunning < POSTER_VARIANT_MAX && posterVariantQueue.length) {
    const job = posterVariantQueue.shift();
    posterVariantRunning++;
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      posterVariantRunning--;
      job.resolve(Boolean(ok));
      drainPosterVariants();
    };
    // Keep a .jpg extension on the temp name: ffmpeg picks its output muxer
    // from the extension and refuses to write a bare ".part" file.
    const tmpFile = `${job.outFile}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp.jpg`;
    try {
      const { spawn } = require('child_process');
      const bin = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
      const child = spawn(bin, ['-y', '-loglevel', 'error', '-i', job.srcFile,
        '-vf', `scale=${job.width}:-2:flags=lanczos`, '-q:v', '4', tmpFile],
        { stdio: 'ignore' });
      child.on('error', () => {
        fs.promises.unlink(tmpFile).catch(() => {}).finally(() => done(false));
      });
      child.on('close', (code) => {
        if (code !== 0) {
          fs.promises.unlink(tmpFile).catch(() => {}).finally(() => done(false));
          return;
        }
        // Atomic publish: nobody can ever serve (or edge-cache) a partially
        // written JPEG under the final variant name.
        fs.promises.rename(tmpFile, job.outFile)
          .then(async () => done(await posterVariantReady(job.outFile)))
          .catch(async () => {
            await fs.promises.unlink(tmpFile).catch(() => {});
            done(false);
          });
      });
    } catch (e) {
      done(false);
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

// Size, modification time, SHA-256 and Git blob SHA-1 of an APK, read off
// the event loop. Computed once per (size, mtime) and served from memory.
// When the local file's Git blob matches `origin/main` and jsDelivr confirms
// exact Content-Length + APK MIME type, public tunnel/cloud downloads 302 to
// the immutable commit-pinned CDN (~3-5 MB/s vs ~170 KB/s over the tunnel).
const APK_CDN_REPO = 'sumaloginai-ctrl/vikyflix-server';
const apkFacts = new Map();                 // file → { size, mtimeMs, mtime, sha256, gitBlobSha }
const apkCdnCache = new Map();              // `${repoFile}|${size}|${mtimeMs}` → { url, expiresAt }
const apkCdnInflight = new Map();

function runGitCommand(args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: __dirname, timeout: 1500, windowsHide: true }, (err, stdout) => {
      resolve(err ? '' : String(stdout || '').trim());
    });
  });
}

async function fileReadable(filePath) {
  try {
    await fs.promises.access(filePath, fs.constants.R_OK);
    return true;
  } catch (e) {
    return false;
  }
}

async function findApkFile(names) {
  for (const name of names) {
    const root = path.join(__dirname, '..', name);
    const local = path.join(__dirname, name);
    if (await fileReadable(root)) return { apkPath: root, repoFile: name };
    if (await fileReadable(local)) return { apkPath: local, repoFile: name };
  }
  return null;
}

async function describeApk(file) {
  let st;
  try { st = await fs.promises.stat(file); } catch (e) { return null; }
  const known = apkFacts.get(file);
  if (known && known.size === st.size && known.mtimeMs === st.mtimeMs) return known;
  try {
    const buf = await fs.promises.readFile(file);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const gitBlobSha = crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
    const facts = { size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime, sha256, gitBlobSha };
    apkFacts.set(file, facts);
    return facts;
  } catch (e) {
    return null;
  }
}

async function resolveApkCdnUrl(repoFile, apkPath) {
  const facts = await describeApk(apkPath);
  if (!facts) return null;
  const key = `${repoFile}|${facts.size}|${facts.mtimeMs}`;
  const cached = apkCdnCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.url;
  if (apkCdnInflight.has(key)) return apkCdnInflight.get(key);

  const task = (async () => {
    try {
      let targetCommit = '';
      const originCommit = await runGitCommand(['rev-parse', '--verify', 'origin/main']);
      if (/^[0-9a-f]{40}$/i.test(originCommit)) {
        const treeLine = await runGitCommand(['ls-tree', 'origin/main', '--', repoFile]);
        const m = treeLine.match(/^\d+\s+blob\s+([0-9a-f]{40})\s+/i);
        if (!m || m[1].toLowerCase() !== facts.gitBlobSha.toLowerCase()) {
          apkCdnCache.set(key, { url: null, expiresAt: Date.now() + 30000 });
          return null;
        }
        targetCommit = originCommit;
      } else if (/^[0-9a-f]{40}$/i.test(String(process.env.RENDER_GIT_COMMIT || ''))) {
        targetCommit = String(process.env.RENDER_GIT_COMMIT).trim();
      }
      if (!targetCommit) {
        apkCdnCache.set(key, { url: null, expiresAt: Date.now() + 60000 });
        return null;
      }
      const candidate = `https://cdn.jsdelivr.net/gh/${APK_CDN_REPO}@${targetCommit}/${encodeURIComponent(repoFile)}`;
      const headRes = await fetch(candidate, { method: 'HEAD', signal: AbortSignal.timeout(6000) });
      const cl = Number(headRes.headers.get('content-length') || 0);
      const ct = String(headRes.headers.get('content-type') || '');
      if (headRes.ok && cl === facts.size && /android\.package-archive/i.test(ct)) {
        apkCdnCache.set(key, { url: candidate, expiresAt: Date.now() + 10 * 60 * 1000 });
        return candidate;
      }
    } catch (e) { /* fall back to direct origin download */ }
    apkCdnCache.set(key, { url: null, expiresAt: Date.now() + 15000 });
    return null;
  })().finally(() => apkCdnInflight.delete(key));

  apkCdnInflight.set(key, task);
  return task;
}

async function serveApkDownload(req, res, names, downloadName, notFoundMsg, allowCdnRedirect = true) {
  const found = await findApkFile(names);
  if (!found) return res.status(404).send(notFoundMsg);

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');

  const host = String(req.headers.host || '');
  const isPublic = Boolean(
    req.headers['cf-connecting-ip'] ||
    req.headers['x-forwarded-host'] ||
    /vikyflix\.uk|onrender\.com/i.test(host)
  );
  if (allowCdnRedirect && req.method === 'GET' && isPublic && req.query.direct !== '1') {
    const cdnUrl = await resolveApkCdnUrl(found.repoFile, found.apkPath);
    if (cdnUrl) {
      res.setHeader('X-Download-Via', 'jsdelivr-cdn');
      return res.redirect(302, cdnUrl);
    }
  }
  return res.download(found.apkPath, downloadName);
}

// Warm APK CDN mirror checks right after boot so the first user update tap
// redirects immediately without waiting for the HEAD probe.
setTimeout(() => {
  Promise.all([
    findApkFile(['MovieFlix.apk']).then((f) => f && resolveApkCdnUrl(f.repoFile, f.apkPath)),
    findApkFile(['MovieFlix-Share.apk']).then((f) => f && resolveApkCdnUrl(f.repoFile, f.apkPath)),
    findApkFile(['MovieFlixTV.apk', 'MovieFlixTv.apk']).then((f) => f && resolveApkCdnUrl(f.repoFile, f.apkPath))
  ]).catch(() => {});
}, 2500);

// Direct 1-click download endpoint for MovieFlix Android APK
app.get(['/download/app', '/movieflix.apk', '/vikyflix.apk', '/download'], (req, res) => (
  serveApkDownload(req, res, ['MovieFlix.apk'], 'MovieFlix.apk', 'APK not found on server')
));

// App version & update manifest endpoint.
// ?platform=tv serves the dedicated Android TV app's track; the default
// (mobile) track serves the phone app. The two are separate installs
// (uk.vikyflix.app / uk.vikyflix.tv) and must never cross-update.
app.get('/api/app/version', async (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const isTv = req.query.platform === 'tv';
  const apkNames = isTv ? ['MovieFlixTV.apk', 'MovieFlixTv.apk'] : ['MovieFlix.apk'];
  const found = await findApkFile(apkNames);
  const apk = found ? await describeApk(found.apkPath) : null;
  res.json({
    versionCode: 145,
    versionName: '2.14.18',
    packageName: isTv ? 'uk.vikyflix.tv' : 'uk.vikyflix.app',
    apkUrl: isTv ? 'https://vikyflix.uk/download/tv' : 'https://vikyflix.uk/download',
    apkSha256: apk ? apk.sha256 : null,
    fileSize: apk ? apk.size : 5501048,
    releaseDate: apk && apk.mtime ? apk.mtime.toISOString() : new Date().toISOString(),
    releaseNotes: isTv
      ? 'MovieFlix TV 2.14.18 — Eliminated cold-boot TV ANR with batched shelf rendering, preloaded Movies in Tamil posters, cleared stale TV search results, and adapted TV Search for 960x540 displays.'
      : 'MovieFlix 2.14.18 — Eliminated cold-boot TV ANR with batched shelf rendering, preloaded Movies in Tamil posters, cleared stale TV search results, and adapted TV Search for 960x540 displays.'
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
app.get(['/download/share', '/movieflix-share.apk'], (req, res) => (
  serveApkDownload(req, res, ['MovieFlix-Share.apk'], 'MovieFlix-Share.apk', 'Share build not found')
));

// Android TV APK download (MovieFlix TV, uk.vikyflix.tv).
// Direct 200 attachment by default (cdn=1 opts in): TV browsers with cached SW
// or strict download managers turn cross-origin 302 redirects into the web shell.
app.get(['/download/tv', '/movieflixtv.apk'], (req, res) => (
  serveApkDownload(req, res, ['MovieFlixTV.apk', 'MovieFlixTv.apk'], 'MovieFlixTV.apk', 'MovieFlix TV APK not found on server', req.query.cdn === '1')
));

// Service-worker-exempt API download aliases (older cached sw.js skips /api/*)
app.get('/api/app/download', (req, res) => (
  serveApkDownload(req, res, ['MovieFlix.apk'], 'MovieFlix.apk', 'Mobile build not found')
));
app.get('/api/app/download/share', (req, res) => (
  serveApkDownload(req, res, ['MovieFlix-Share.apk'], 'MovieFlix-Share.apk', 'Share build not found')
));
app.get('/api/app/download/tv', (req, res) => (
  serveApkDownload(req, res, ['MovieFlixTV.apk', 'MovieFlixTv.apk'], 'MovieFlixTV.apk', 'MovieFlix TV APK not found on server', req.query.cdn === '1')
));

// Active MovieBox upstream play headers for installed Android/TV LocalStreamServer self-healing
app.get('/api/moviebox/play-headers', rateLimit({ windowMs: 60000, max: 30, globalMax: 300 }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.query.refresh === '1') {
    await refreshDynamicPlayHeaders().catch(() => {});
  }
  res.json({ headers: getPlayHeaders() });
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

// Walk far down the popularity + Latest/Rating slices every 6 hours so the
// catalog absorbs titles past the source's 5,000-item per-query ceiling.
setTimeout(() => {
  harvestLatestAndRatedSlices({ maxPages: 12 })
    .then(() => harvestYearSlices({ maxPages: 12 }))
    .then(() => push.afterCatalogRefresh())
    .catch(err => console.warn('[MovieBox] Latest/Rating/Year slice harvest error:', err.message));
}, 45 * 1000);
setInterval(() => {
  refreshLatestReleases(40)
    .then(() => harvestLatestAndRatedSlices({ maxPages: 12 }))
    .then(() => harvestYearSlices({ maxPages: 12 }))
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
  const meta = getMovieBoxCatalogMeta();
  res.json(meta);
  // Track version changes in the delta journal while clients poll meta; this
  // only hashes when fetchedAt actually moved (a few ms otherwise).
  if (meta.fetchedAt && meta.fetchedAt !== catalogDeltaState.version && !catalogDeltaSyncPromise) {
    syncCatalogDeltaState().catch(() => {});
  }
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
function normalizeCatalogArtworkPath(value) {
  return typeof value === 'string' && /^\/api\/moviebox\/(?:poster|backdrop)\/mb_[^./?#]+$/.test(value)
    ? `${value}.jpg`
    : value;
}

function slimCatalogMovies(movies) {
  if (!Array.isArray(movies)) return movies;
  return movies.map((m) => {
    const out = { ...m };
    // Rows saved before the .jpg suffix existed carry the extensionless proxy
    // path (not edge-cacheable). Normalise on the way out so full and compact
    // catalogs describe the same URL.
    if ('poster' in out) out.poster = normalizeCatalogArtworkPath(out.poster);
    if ('backdrop' in out) out.backdrop = normalizeCatalogArtworkPath(out.backdrop);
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

// ---------------------------------------------------------------------------
// Incremental catalog sync (delta journal)
// ---------------------------------------------------------------------------
// A phone used to re-download the whole ~20 MB gzipped catalog whenever
// fetchedAt moved — and it moves on every publish-window sync and edition
// sweep, i.e. every few minutes — straight through the home tunnel. The delta
// view of the same data is usually a few dozen KB.
//
// Changes are detected by fingerprinting every row whenever the catalog
// version changes. That catches every mutation path (publish window, edition
// sweep, dub merges, purges) without instrumenting each one. Each observed
// version appends a journal entry covering the previous observed version to
// this one. A client sends the version it holds and gets the compact rows that
// differ plus the ids that vanished. Clients older than the journal window
// (or from before a server restart) are told `full: true` and do a clean full
// sync.
const CATALOG_DELTA_MAX_AGE_MS = 72 * 60 * 60 * 1000;
const CATALOG_DELTA_MAX_ENTRIES = 600;
const CATALOG_DELTA_MAX_SHARE = 0.4;   // above this a full download is cheaper
const catalogDeltaState = { version: null, hashes: new Map(), journal: [] };
let catalogDeltaSyncPromise = null;

function fingerprintCatalogMovie(m) {
  const s = JSON.stringify(m);
  let h1 = 0x811c9dc5;
  let h2 = 0x9747b28c;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(36) + '.' + (h2 >>> 0).toString(36);
}

async function syncCatalogDeltaStateOnce() {
  for (let pass = 0; pass < 3; pass++) {
    const meta = getMovieBoxCatalogMeta();
    const version = meta.fetchedAt || null;
    if (!version || catalogDeltaState.version === version) return;
    const movies = getMovieBoxCatalogSnapshot() || [];
    const next = new Map();
    let moved = false;
    for (let i = 0; i < movies.length; i += 3000) {
      const end = Math.min(movies.length, i + 3000);
      for (let j = i; j < end; j++) {
        const m = movies[j];
        if (m && m.id) next.set(String(m.id), fingerprintCatalogMovie(m));
      }
      // Yield so a ~300 ms hash pass never stalls a poster or stream response.
      await new Promise((r) => setImmediate(r));
      if ((getMovieBoxCatalogMeta().fetchedAt || null) !== version) { moved = true; break; }
    }
    // Catalog moved (or an item was mutated) mid-pass: hash again from the
    // new version rather than recording a half-old state under a version tag.
    if (moved) continue;
    const prev = catalogDeltaState.hashes;
    if (prev.size) {
      const changed = [];
      for (const [id, h] of next) if (prev.get(id) !== h) changed.push(id);
      const removed = [];
      for (const id of prev.keys()) if (!next.has(id)) removed.push(id);
      // Always append one entry per observed version, even when the diff is
      // empty: the next entry's `prevAt` must chain to this version, or a
      // client sitting on it would be sent back for a full download.
      const at = Date.parse(version) || Date.now();
      const prevAt = Date.parse(catalogDeltaState.version) || at;
      catalogDeltaState.journal.push({ at, prevAt, changed, removed });
    }
    const cutoff = Date.now() - CATALOG_DELTA_MAX_AGE_MS;
    while (catalogDeltaState.journal.length > CATALOG_DELTA_MAX_ENTRIES
      || (catalogDeltaState.journal.length && catalogDeltaState.journal[0].at < cutoff)) {
      catalogDeltaState.journal.shift();
    }
    catalogDeltaState.hashes = next;
    catalogDeltaState.version = version;
    return;
  }
}

// Serialised so two requests never hash the same version side by side.
function syncCatalogDeltaState() {
  if (!catalogDeltaSyncPromise) {
    catalogDeltaSyncPromise = syncCatalogDeltaStateOnce().finally(() => { catalogDeltaSyncPromise = null; });
  }
  return catalogDeltaSyncPromise;
}

async function ensureCatalogDeltaState() {
  for (let attempt = 0; attempt < 4; attempt++) {
    await syncCatalogDeltaState();
    if (catalogDeltaState.version === (getMovieBoxCatalogMeta().fetchedAt || null)) return;
  }
}

function parseSinceMs(value) {
  if (value === undefined || value === null || value === '') return 0;
  const raw = String(value).trim();
  const asNumber = Number(raw);
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

async function buildCatalogDelta(sinceParam) {
  // The journal must describe exactly the version the rows are read from: if
  // the catalog moves between hashing and reading, retry so a delta is never
  // tagged with a version whose changes are missing from the journal.
  let catalog = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await fetchMovieBoxCatalog();
    await ensureCatalogDeltaState();
    const candidate = await fetchMovieBoxCatalog();
    const candidateVersion = candidate?.fetchedAt || null;
    if (candidateVersion && catalogDeltaState.version === candidateVersion) {
      catalog = candidate;
      break;
    }
  }
  if (!catalog) {
    const meta = getMovieBoxCatalogMeta();
    return { full: true, fetchedAt: meta.fetchedAt || null, total: meta.total || 0 };
  }
  const version = catalog?.fetchedAt || null;
  const versionMs = Date.parse(version || '') || 0;
  const movies = Array.isArray(catalog?.movies) ? catalog.movies : [];
  const total = catalog?.total === undefined ? movies.length : catalog.total;
  const sinceMs = parseSinceMs(sinceParam);
  if (!versionMs || !sinceMs) return { full: true, fetchedAt: version, total };
  if (sinceMs >= versionMs) return { delta: 1, unchanged: true, fetchedAt: version, total };
  const journal = catalogDeltaState.journal;
  if (!journal.length) return { full: true, fetchedAt: version, total };
  // Coverage of the journal starts where the oldest entry's previous version
  // ended; anything older must take the full download.
  if (sinceMs < journal[0].prevAt) return { full: true, fetchedAt: version, total };
  const changedIds = new Set();
  const removedIds = new Set();
  for (const entry of journal) {
    if (entry.at > sinceMs) {
      for (const id of entry.changed) changedIds.add(id);
      for (const id of entry.removed) removedIds.add(id);
    }
  }
  // Rows that exist now are sent as changed (even if a journal entry listed
  // them removed earlier and they were re-added since); the rest are removals.
  const byId = new Map();
  const position = new Map();
  for (let i = 0; i < movies.length; i++) {
    const m = movies[i];
    const id = String(m?.id || '');
    if (!id) continue;
    byId.set(id, m);
    position.set(id, i);
  }
  const changedMovies = [];
  for (const id of changedIds) {
    const m = byId.get(id);
    if (m) changedMovies.push(m);
  }
  changedMovies.sort((a, b) => (position.get(String(a.id)) || 0) - (position.get(String(b.id)) || 0));
  if (changedMovies.length > movies.length * CATALOG_DELTA_MAX_SHARE) {
    return { full: true, fetchedAt: version, total };
  }
  const removed = [];
  for (const id of removedIds) if (!byId.has(id)) removed.push(id);
  if (!changedMovies.length && !removed.length) {
    return { delta: 1, unchanged: true, fetchedAt: version, total };
  }
  const encoded = encodeCompactCatalog({
    source: catalog.source,
    fetchedAt: version,
    total,
    movies: changedMovies,
  });
  return { ...encoded, delta: 1, full: false, removed };
}

app.get('/api/moviebox/catalog/delta', async (req, res) => {
  try {
    const payload = await buildCatalogDelta(req.query.since);
    res.setHeader('Cache-Control', 'no-store');
    if (payload.full || payload.unchanged) return res.json(payload);
    // Same compact wire format as /catalog?compact=1 plus the `removed` list.
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(body);
  } catch (err) {
    console.error('[MovieBox] Catalog delta error:', err.message);
    return res.status(500).json({ error: 'Failed to build catalog delta' });
  }
});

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
    if (catalog?.fetchedAt && catalog.fetchedAt !== catalogDeltaState.version && !catalogDeltaSyncPromise) {
      syncCatalogDeltaState().catch(() => {});
    }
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
    const { movie, preferredAudioSubjectId } = await findMovieBoxItemWithEditions(req.params.id);
    if (!movie) return res.status(404).json({ error: 'MovieBox movie not found' });
    res.json(preferredAudioSubjectId ? { movie, preferredAudioSubjectId } : { movie });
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
    // Artwork URLs end in .jpg so Cloudflare's default cache (which decides
    // by file extension) stores the thumbnail at the edge; the extensionless
    // URL stays valid for installed builds that predate the suffix.
    const idParam = String(req.params.id || '');
    const posterId = idParam.replace(/\.(?:jpe?g|webp|png)$/i, '');
    const hasImageExt = posterId !== idParam;
    const { movie } = await findMovieBoxItem(posterId);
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
        const j = await bffFetch(`https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(sid)}`);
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
        const suffix = hasImageExt ? `.${idParam.slice(posterId.length + 1)}` : '';
        return res.redirect(302, `/api/moviebox/poster/${encodeURIComponent(posterId)}${suffix}${wantW ? '?w=' + wantW : ''}`);
      }
      // Genuinely dead artwork (the source CDN 404s and the detail API holds
      // the same URL). Flag the row so the client keeps it out of featured
      // rails instead of leading them with a placeholder card.
      if (movie) movie.posterDead = Date.now();
    }
    if (!(await isValidPoster(localFile))) return sendPosterPlaceholder(res, movie?.title);
    // Serve the right-sized variant (?w=). The first request waits briefly
    // for the resize (ffmpeg ~100 ms, bounded by POSTER_VARIANT_WAIT_MS) so
    // the response — and the Cloudflare edge copy of a .jpg URL — is the
    // small thumbnail. A still-pending resize gets the original tagged
    // no-store, never letting a browser or the edge pin the heavy original to
    // the thumbnail URL.
    if (variantFile) {
      if (!(await isValidPoster(variantFile))) {
        await ensurePosterVariant(localFile, variantFile, wantW, POSTER_VARIANT_WAIT_MS);
      }
      if (await isValidPoster(variantFile)) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.sendFile(variantFile);
      }
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'private, no-store');
      return res.sendFile(localFile);
    }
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
    const idParam = String(req.params.id || '');
    const backdropId = idParam.replace(/\.(?:jpe?g|webp|png)$/i, '');
    const { movie } = await findMovieBoxItem(backdropId);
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

// ---- Resilient upstream CDN stream opener ----
// bcdnxw.hakunaymatata.com resolves to ~7 round-robin IPv4 edge servers, and
// 2 of 7 regularly blackhole TCP connect for 10-15s (measured 2026-12-25:
// 49.213.20.140 and 49.213.20.132 ECONNRESET after 10-13s while the healthy
// 5 answer in 222-642ms). Plain fetch() randomly hits dead IPs on cold plays,
// seeks and 1080p switches. This opener keeps warm keep-alive sockets to the
// last healthy IP, bounds only the connect/headers phase to 3.5s, skips dead
// IPs for 3 minutes, guards every resolved IP with isPrivateHost (SSRF), and
// keeps full TLS SNI + cert verification.
const streamHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 15000 });
const streamHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 15000 });
const cdnDnsCache = new Map();      // hostname -> { ips, expiresAt }
const badCdnIps = new Map();        // ip -> expiresAt
const lastGoodCdnIp = new Map();    // hostname -> ip
const CDN_DNS_TTL_MS = 60 * 1000;
const CDN_BAD_IP_TTL_MS = 3 * 60 * 1000;

async function resolvePublicCdnIps(hostname) {
  if (net.isIP(hostname)) {
    return isPrivateHost(hostname) ? [] : [hostname];
  }
  const now = Date.now();
  const cached = cdnDnsCache.get(hostname);
  if (cached && cached.expiresAt > now && cached.ips.length) return cached.ips;
  const rows = await dns.lookup(hostname, { all: true, family: 4 });
  const ips = [...new Set(rows.map(r => r.address).filter(ip => ip && !isPrivateHost(ip)))];
  if (ips.length) cdnDnsCache.set(hostname, { ips, expiresAt: now + CDN_DNS_TTL_MS });
  return ips;
}

function requestSingleCdnIp(u, targetIp, headers, connectTimeoutMs, isCancelled, onActiveReq) {
  return new Promise((resolve, reject) => {
    if (isCancelled()) return reject(Object.assign(new Error('client disconnected'), { name: 'AbortError' }));
    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : http;
    const reqHeaders = { ...headers, Host: u.host };
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };
    const upstreamReq = lib.request({
      host: targetIp,
      port: u.port ? parseInt(u.port, 10) : (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: 'GET',
      agent: isHttps ? streamHttpsAgent : streamHttpAgent,
      ...(isHttps ? { servername: u.hostname } : {}),
      headers: reqHeaders
    }, (upstreamRes) => {
      // Clear connect/headers timeout immediately once headers arrive: the
      // body IS the movie and must stream unbounded.
      clearTimeout(timer);
      done(resolve, upstreamRes);
    });
    const timer = setTimeout(() => {
      const err = Object.assign(new Error(`upstream connect timeout (${targetIp})`), { code: 'ETIMEDOUT' });
      upstreamReq.destroy(err);
      done(reject, err);
    }, connectTimeoutMs);
    onActiveReq(upstreamReq);
    upstreamReq.on('error', (err) => {
      clearTimeout(timer);
      done(reject, err);
    });
    upstreamReq.end();
  });
}

async function openCdnStream(rawUrl, headers, isCancelled, onActiveReq, connectTimeoutMs = 3500, redirectsLeft = 3) {
  const safeUrl = safeRemoteUrl(rawUrl);
  if (!safeUrl) throw new Error('Stream host refused');
  const u = new URL(safeUrl);
  const allIps = await resolvePublicCdnIps(u.hostname);
  if (!allIps.length) throw new Error('Stream host resolved to no public address');

  const now = Date.now();
  let healthy = allIps.filter(ip => (badCdnIps.get(ip) || 0) <= now);
  if (!healthy.length) {
    // Every IP expired/failed recently: clear marks so we can recover.
    for (const ip of allIps) badCdnIps.delete(ip);
    healthy = allIps.slice();
  }
  const preferred = lastGoodCdnIp.get(u.hostname);
  const ordered = preferred && healthy.includes(preferred)
    ? [preferred, ...healthy.filter(ip => ip !== preferred)]
    : healthy.slice();
  // Try up to 4 distinct IPs (typically succeeds on #1 in ~200ms via keep-alive).
  const candidates = ordered.slice(0, Math.min(4, ordered.length));
  let lastErr = null;
  for (const ip of candidates) {
    if (isCancelled()) throw Object.assign(new Error('client disconnected'), { name: 'AbortError' });
    try {
      const upstreamRes = await requestSingleCdnIp(u, ip, headers, connectTimeoutMs, isCancelled, onActiveReq);
      lastGoodCdnIp.set(u.hostname, ip);
      badCdnIps.delete(ip);
      const status = upstreamRes.statusCode || 502;
      if ([301, 302, 303, 307, 308].includes(status) && upstreamRes.headers.location && redirectsLeft > 0) {
        const nextUrl = new URL(upstreamRes.headers.location, u.href).href;
        upstreamRes.resume();
        return openCdnStream(nextUrl, headers, isCancelled, onActiveReq, connectTimeoutMs, redirectsLeft - 1);
      }
      return upstreamRes;
    } catch (err) {
      if (isCancelled() || err?.name === 'AbortError') throw err;
      lastErr = err;
      if (lastGoodCdnIp.get(u.hostname) === ip) lastGoodCdnIp.delete(u.hostname);
      badCdnIps.set(ip, Date.now() + CDN_BAD_IP_TTL_MS);
      console.warn(`[MovieBox] CDN IP ${ip} failed (${err?.code || err?.message}), failing over...`);
    }
  }
  throw lastErr || new Error('All CDN edge IPs failed');
}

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
    // pulled in via search. Do NOT block Play start for 1.5-4.5s when we
    // already have a detailPath and the caller did not request a specific
    // alternate audio edition; enrich in the background for next time.
    const audioId = req.query.audio ? String(req.query.audio) : null;
    const needsEditionWait = !movie.detailPath ||
      (audioId && (!Array.isArray(movie.audioVersions) || !movie.audioVersions.some(v => String(v.subjectId) === audioId)));
    if (needsEditionWait) {
      movie = await enrichCardEditions(movie);
    } else {
      enrichCardEditions(movie).catch(() => {});
    }

    // An alternate audio edition can be requested via ?audio=<subjectId>.
    // Dub editions are separate upstream subjects sharing one catalog card,
    // so switching the audio track simply resolves the chosen edition's stream.
    let target = { subjectId: movie.subjectId, detailPath: movie.detailPath };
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

    // Track active upstream request/response so seeks, quality switches
    // (e.g. 1080p) and closed tabs cancel the upstream CDN socket immediately
    // instead of competing for home-tunnel bandwidth.
    let clientClosed = false;
    let activeReq = null;
    let activeRes = null;
    const onClientClose = () => {
      if (res.writableEnded) return;
      clientClosed = true;
      if (activeReq && !activeReq.destroyed) activeReq.destroy();
      if (activeRes && !activeRes.destroyed) activeRes.destroy();
    };
    res.on('close', onClientClose);

    // Open upstream via DNS-aware IP failover (3.5s connect/headers timeout,
    // skips dead edge IPs for 3m, warm keep-alive socket to last healthy IP).
    // The body itself streams unbounded once headers arrive.
    let upstreamRes;
    try {
      upstreamRes = await openCdnStream(targetStreamUrl, upstreamHeaders, () => clientClosed, (r) => { activeReq = r; }, 3500);
    } catch (e) {
      if (clientClosed) return;
      console.warn(`[MovieBox] Upstream connect failed for ${movie.title} — re-resolving once:`, e.message);
      telemetry.emit('stream_connect_timeout', { mediaId: req.params.id, kind: 'connect_timeout', detail: e.message });
      invalidateStreamCache(target.subjectId, seParam, epParam, req.query.res);
      try {
        const retryResolve = resolveMovieBoxStream(target.subjectId, target.detailPath, seParam, epParam, req.query.res);
        const retryResolveTimeout = new Promise((_, reject) => {
          setTimeout(() => reject(new Error('re-resolve timeout')), 20000);
        });
        retryResolveTimeout.catch(() => {});
        const fresh = await Promise.race([retryResolve, retryResolveTimeout]);
        if (clientClosed) return;
        const freshUrl = fresh && (fresh.url || fresh.streamUrl);
        if (!freshUrl) throw new Error('no fresh url');
        if (!safeRemoteUrl(freshUrl)) throw new Error('fresh url is not a public web address');
        upstreamRes = await openCdnStream(safeRemoteUrl(freshUrl), upstreamHeaders, () => clientClosed, (r) => { activeReq = r; }, 5000);
        const retryStatus = upstreamRes.statusCode || 502;
        if ((retryStatus < 200 || retryStatus >= 300) && retryStatus !== 206) {
          upstreamRes.resume();
          throw new Error('fresh url also ' + retryStatus);
        }
      } catch (e2) {
        if (clientClosed) return;
        console.warn(`[MovieBox] Re-resolve also failed for ${movie.title}:`, e2.message);
        return res.status(504).json({ error: 'Stream host is busy', message: 'The stream host did not respond in time. Try again.' });
      }
    }
    if (clientClosed) {
      upstreamRes.destroy();
      return;
    }
    activeRes = upstreamRes;
    let status = upstreamRes.statusCode || 502;
    if (status === 416) {
      // Range past EOF: the URL is healthy, the player just seeked beyond the
      // end. Answer 416 (the correct semantic) instead of masking it as 502,
      // which players treat as a dead stream.
      upstreamRes.resume();
      return res.status(416).json({ error: 'Requested range not satisfiable' });
    }
    if ((status < 200 || status >= 300) && status !== 206) {
      upstreamRes.resume();
      // Only CDN-token expiry (401/403/410) warrants a re-resolve; other
      // statuses are passed through so players see the real reason.
      if (status === 401 || status === 403 || status === 410) {
        console.warn(`[MovieBox] Upstream returned ${status} for ${movie.title}, invalidating cache and retrying...`);
        invalidateStreamCache(target.subjectId, seParam, epParam, req.query.res);
        try {
          const fresh = await resolveMovieBoxStream(target.subjectId, target.detailPath, seParam, epParam, req.query.res);
          const retryUrl = fresh && (fresh.url || fresh.streamUrl);
          if (!clientClosed && retryUrl && safeRemoteUrl(retryUrl)) {
            upstreamRes = await openCdnStream(safeRemoteUrl(retryUrl), upstreamHeaders, () => clientClosed, (r) => { activeReq = r; }, 5000);
            activeRes = upstreamRes;
            status = upstreamRes.statusCode || 502;
          }
        } catch (retryErr) {
          if (clientClosed) return;
          console.warn(`[MovieBox] Stream retry failed:`, retryErr.message);
        }
        if (clientClosed) {
          if (activeRes && !activeRes.destroyed) activeRes.destroy();
          return;
        }
        if ((status < 200 || status >= 300) && status !== 206) {
          if (activeRes) activeRes.resume();
          return res.status(502).json({ error: `Upstream responded ${status}` });
        }
      } else {
        telemetry.emit('proxy_upstream_error', { mediaId: req.params.id, kind: 'upstream_status', code: String(status), route: '/api/moviebox/stream', detail: `upstream ${status}` });
        return res.status(status >= 500 ? 502 : status).json({ error: `Upstream responded ${status}` });
      }
    }

    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS, HEAD',
      'Access-Control-Allow-Headers': '*',
      'Accept-Ranges': upstreamRes.headers['accept-ranges'] || 'bytes',
      'Content-Type': upstreamRes.headers['content-type'] || 'video/mp4',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Stream-Resolution': resolved.resolution || ''
    };
    const contentRange = upstreamRes.headers['content-range'];
    if (contentRange) headers['Content-Range'] = contentRange;
    const contentLength = upstreamRes.headers['content-length'];
    if (contentLength) headers['Content-Length'] = contentLength;

    res.writeHead(status, headers);
    if (req.method === 'HEAD') {
      upstreamRes.resume();
      return res.end();
    }

    // Handle upstream mid-stream resets instead of crashing into
    // uncaughtException (the old Readable.fromWeb pipe threw "terminated").
    upstreamRes.on('error', (streamErr) => {
      if (!clientClosed && streamErr?.name !== 'AbortError') {
        console.warn(`[MovieBox] Upstream stream ended early for ${movie.title}:`, streamErr?.message || streamErr);
      }
      if (!res.writableEnded) res.destroy();
    });
    res.on('error', () => {
      if (activeReq && !activeReq.destroyed) activeReq.destroy();
      if (upstreamRes && !upstreamRes.destroyed) upstreamRes.destroy();
    });
    upstreamRes.pipe(res);
  } catch (err) {
    if (err?.name === 'AbortError' || res.writableEnded) return;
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
