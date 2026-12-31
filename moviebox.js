const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CATALOG_HOST = 'https://moviebox.ac';
const PLAY_HOST = 'https://mzfi.me';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const PAGE_SIZE = 30;

const DEFAULT_MIRRORS = [
  'https://moviebox.ac',
  'https://moviebox.ph',
  'https://moviebox.ng',
  'https://moviebox.re',
  'https://hifimove.io'
];
const HOSTS_FILE = path.join(__dirname, 'moviebox_hosts.json');

const CACHE_FILE = path.join(__dirname, 'cache', 'moviebox_cache.json');
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

// Tagalog grammar markers — used by both the load-time purge and the
// new-item gates to drop Filipino/Vivamax-style titles whose metadata
// pretends to be a plain "Drama" with no country.
let inMemoryCache = null;
let lastFetchTime = 0;

// Catalog persistence safety. The Dec 2 incident wiped a 66k cache down to
// 530 rows because the file was read while a non-atomic write had truncated
// it, the parse error was swallowed, and the next sync overwrote the cache
// with the empty in-memory catalog. Writes are now atomic (temp + rename),
// the previous good file is kept as .bak, corrupt files are quarantined,
// and a save that would shrink the catalog by more than 40% is refused.
const CACHE_BACKUP_FILE = `${CACHE_FILE}.bak`;
const CACHE_TMP_FILE = `${CACHE_FILE}.tmp`;
let lastPersistedCount = 0;

function parseCatalogFile(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!parsed || !Array.isArray(parsed.movies)) throw new Error('missing movies array');
  return parsed;
}

// Prefer the main file, but fall back to .bak when the main file is missing,
// unreadable, empty, or suspiciously smaller than the backup.
function loadCatalogFromDisk() {
  let main = null;
  let backup = null;
  if (fs.existsSync(CACHE_FILE)) {
    try {
      main = parseCatalogFile(CACHE_FILE);
    } catch (e) {
      console.warn('[MovieBox] Main cache unreadable:', e.message);
      try {
        fs.renameSync(CACHE_FILE, `${CACHE_FILE}.corrupt-${Date.now()}`);
        console.warn('[MovieBox] Quarantined unreadable cache file.');
      } catch {}
    }
  }
  if (fs.existsSync(CACHE_BACKUP_FILE)) {
    try {
      backup = parseCatalogFile(CACHE_BACKUP_FILE);
    } catch (e) {
      console.warn('[MovieBox] Backup cache unreadable:', e.message);
    }
  }
  if (main && backup && main.movies.length < 1000 && backup.movies.length > main.movies.length * 2) {
    console.warn(`[MovieBox] Main cache has only ${main.movies.length} rows but backup has ${backup.movies.length}; using backup.`);
    return backup;
  }
  return main || backup;
}

function persistCatalog({ reason = 'save', force = false } = {}) {
  if (!inMemoryCache || !Array.isArray(inMemoryCache.movies)) return false;
  const nextCount = inMemoryCache.movies.length;
  if (!force && lastPersistedCount >= 500 && nextCount < lastPersistedCount * 0.6) {
    console.error(
      `[MovieBox] Refused cache save (${reason}): ${nextCount} rows would replace ${lastPersistedCount}. ` +
      'Existing catalog kept. Pass force after a deliberate reset.'
    );
    return false;
  }
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_TMP_FILE, JSON.stringify(inMemoryCache), 'utf8');
    if (fs.existsSync(CACHE_FILE)) {
      try { if (fs.existsSync(CACHE_BACKUP_FILE)) fs.unlinkSync(CACHE_BACKUP_FILE); } catch {}
      try { fs.renameSync(CACHE_FILE, CACHE_BACKUP_FILE); } catch {}
    }
    fs.renameSync(CACHE_TMP_FILE, CACHE_FILE);
    lastPersistedCount = nextCount;
    return true;
  } catch (e) {
    console.warn(`[MovieBox] Could not write cache (${reason}):`, e.message);
    try { if (fs.existsSync(CACHE_TMP_FILE)) fs.unlinkSync(CACHE_TMP_FILE); } catch {}
    return false;
  }
}

async function persistCatalogAsync(options = {}) {
  return persistCatalog(options);
}

const AUDIO_LANGS = {
  english: 'English', hindi: 'Hindi', tamil: 'Tamil', telugu: 'Telugu',
  malayalam: 'Malayalam', kannada: 'Kannada', bengali: 'Bengali',
  gujarati: 'Gujarati', gujurati: 'Gujarati', oriya: 'Oriya', odia: 'Oriya',
  assamese: 'Assamese', bhojpuri: 'Bhojpuri',
  punjabi: 'Punjabi', marathi: 'Marathi', spanish: 'Spanish',
  spanishlatam: 'Spanish', latam: 'Spanish', esla: 'Spanish',
  ptbr: 'Portuguese', malaysia: 'Malay', malay: 'Malay',
  french: 'French', german: 'German', japanese: 'Japanese',
  korean: 'Korean', mandarin: 'Mandarin', chinese: 'Chinese',
  cantonese: 'Cantonese', russian: 'Russian', arabic: 'Arabic',
  portuguese: 'Portuguese', italian: 'Italian', turkish: 'Turkish',
  ukrainian: 'Ukrainian', kurdish: 'Kurdish', persian: 'Persian', farsi: 'Persian',
  thai: 'Thai', indonesian: 'Indonesian', vietnamese: 'Vietnamese',
  filipino: 'Filipino', tagalog: 'Filipino', urdu: 'Urdu', dutch: 'Dutch',
  polish: 'Polish', original: 'Original', dual: 'Dual Audio',
  'dual audio': 'Dual Audio',
  // Per-region EDITION tags the source puts in the title. They are language
  // editions just like "[Hindi]" and must merge into the host card instead
  // of appearing as a second copy of the same film ("Version française").
  'version française': 'French', 'version francaise': 'French',
  'en français': 'French', 'en francais': 'French', vf: 'French', vostfr: 'French',
  'español': 'Spanish', espanol: 'Spanish', latino: 'Spanish',
  deutsch: 'German', italiano: 'Italian', 'português': 'Portuguese',
  portugues: 'Portuguese', 'русский': 'Russian', 'türkçe': 'Turkish', turkce: 'Turkish',
  'ترجمة عربية': 'Arabic', 'مدبلج للعربية': 'Arabic'
};

// Declared before the boot-time merge runs: normalizeDubKey() is called while
// the cache loads (top of this module), so late const declarations would throw
// a temporal-dead-zone error before the server can listen.
const QUALITY_RE = /^(cam|camrip|ts|hdtv|hd|4k|uhd|hdrip|webrip|web[ -]?dl|hdr|bluray|blu[ -]?ray|1080p|720p|480p|360p|hq|dubbed|dub|sub|subbed)$/i;
const EDITION_TAG_RE = /^(version\s+fran[çc]aise|version\s+originale|en\s+fran[çc]ais|vf|vostfr|vf\s*\/\s*vostfr|espa[nñ]ol|latino|spanishlatam|esla|ptbr|deutsch|italiano|portugu[êe]s|original\s+audio|original|multi\s*audio|(?:thai|english|hindi|tamil|telugu|spanish|french|international)\s+version|[\u0600-\u06FF\s]{2,})$/i;

// The detail API's dubs[] entries carry ISO codes ('en', 'ta', 'ptbr'…).
// lanName for the original edition is just "Original Audio", so the code is
// the only reliable way to name the film's ORIGINAL language.
const DUB_CODE_LANGS = {
  en: 'English', ta: 'Tamil', te: 'Telugu', hi: 'Hindi', ml: 'Malayalam',
  kn: 'Kannada', bn: 'Bengali', mr: 'Marathi', pa: 'Punjabi', gu: 'Gujarati',
  ko: 'Korean', ja: 'Japanese', zh: 'Chinese', cn: 'Chinese',
  fr: 'French', es: 'Spanish', esla: 'Spanish', pt: 'Portuguese',
  ptbr: 'Portuguese', ru: 'Russian', ar: 'Arabic', id: 'Indonesian',
  de: 'German', tr: 'Turkish', th: 'Thai', it: 'Italian',
  vi: 'Vietnamese', fil: 'Filipino', tl: 'Filipino', tlph: 'Filipino',
  ur: 'Urdu', fa: 'Persian', nl: 'Dutch', pl: 'Polish'
};

const TRAILING_LANG_RE = /\b(english|hindi|tamil|telugu|malayalam|kannada|bengali|gujarati|gujurati|oriya|odia|assamese|bhojpuri|punjabi|marathi|japanese|korean|mandarin|chinese|cantonese|spanish|spanishlatam|french|german|italian|turkish|russian|arabic|portuguese|ukrainian|kurdish|filipino|tagalog|indonesian|vietnamese|thai|malay|malaysia|persian|farsi|urdu|dutch|polish)\b\s*$/i;

// Filipino/Tagalog title scoring: STRONG markers are distinctively Tagalog
// (one hit decides); WEAK markers are common function words that need two or
// more distinct hits — "Si Malakas, Si Maganda at Si Mahinhin" scores si+at.
const TAGALOG_STRONG_RE = /\b(ang|ng|mga|alindog|dilag|lihim|pag-ibig|pagibig|puso|sinta|halik|tinik|baliw|tahanan|akong|ikaw|vivamax|teleserye|pinoy|kagandahan|kahindik)\b/i;
const TAGALOG_WEAK_RE = /\b(si|ni|sa|kay|ko|mo|ka|rin|din|daw|ba|yung|nung|ako|siya|kami|tayo|sila|ito|iyan|iyon|doon|dito|kung|dahil|namin|amin|iyo|kanila|pala|naman|at)\b/gi;
const TAGALOG_LANGTAG_RE = /\[\s*(hindi|tamil|telugu|malayalam|kannada|english|korean|japanese|chinese|spanish|french|bengali|punjabi|urdu|original|dubbed|cam|hd)\s*\]|(hindi|tamil|telugu|malayalam|kannada|english)\s*$/i;

function filipinoTitleScore(title) {
  // Strip language/quality tags first so "Hindi Medium" is never scored as
  // Tagalog just because "hindi" is also a Tagalog word meaning "no".
  const bare = normalizeDubKey(String(title || ''));
  if (TAGALOG_LANGTAG_RE.test(String(title || '')) && !TAGALOG_STRONG_RE.test(bare)) {
    // Title carries an explicit non-Filipino language tag — require strong
    // evidence even so (normalizeDubKey already removed the tag).
  }
  if (TAGALOG_STRONG_RE.test(bare)) return 2;
  const weak = new Set((bare.match(TAGALOG_WEAK_RE) || []).map(w => w.toLowerCase()));
  return weak.size >= 2 ? 1 : 0;
}
const NIGERIAN_STRONG_RE = /\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood|onye|odinaka|chineke|chukwu|ekene|ikenga|odogwu|olorisa|orisa|orisha|obatala|iyami|aladura|abeni|ayaba|sango|osun)\b/i;
const NIGERIAN_WEAK_RE = /\b(emeka|ngozi|uche|ife|nwa|obi|ezinne|amaka|somto)\b/gi;

function nigerianTitleScore(title) {
  const bare = normalizeDubKey(String(title || ''));
  if (NIGERIAN_STRONG_RE.test(bare)) return 2;
  const weak = new Set((bare.match(NIGERIAN_WEAK_RE) || []).map(w => w.toLowerCase()));
  return weak.size >= 2 ? 1 : 0;
}

try {
  const loadedCache = loadCatalogFromDisk();
  if (loadedCache) {
    inMemoryCache = loadedCache;
    lastFetchTime = Date.now();
    globalThis.__purgeLog = [];
    // Purge animation content from the persisted catalog (owner never uses it)
    if (Array.isArray(inMemoryCache.movies)) {
      const before = inMemoryCache.movies.length;
      inMemoryCache.movies = inMemoryCache.movies
        .filter(m => { const g = (m.genres || []).join(' ').toLowerCase(); return !(g.includes('animation') || g.includes('anime')); })
        .filter(m => !/doraemon|doremon|shin chan|crayon shin|detective conan|case closed|ben 10|tom and jerry|scooby-doo|scooby doo|oggy|motu patlu|chhota bheem|grizzy|baby shark|peppa pig|bananas in pyjamas|avatar: the last airbender|avatar the last airbender|the legend of korra|paramavatar|tenali raman|shinchan/i.test(String(m.title || '')))
        .filter(m => {
          if (isFilipino(m)) { if (globalThis.__purgeLog?.length < 25) globalThis.__purgeLog.push('FILIPINO: ' + (m.title || '')); return false; }
          if (isNigerian(m)) { if (globalThis.__purgeLog?.length < 25) globalThis.__purgeLog.push('NIGERIAN: ' + (m.title || '')); return false; }
          return true;
        })
        // Scraped entries with no artwork, no year and no release date are
        // unidentifiable junk — they only ever render placeholder posters.
        .filter(m => {
          const hasArt = typeof m.posterUrl === 'string' && m.posterUrl.startsWith('http');
          const identifiable = Boolean(m.year || m.releaseDate);
          return hasArt || identifiable;
        })
        .map(m => {
          let out = m;
          if (m.posterUrl != null && typeof m.posterUrl !== 'string') out = { ...out, posterUrl: null, poster: '/favicon.svg' };
          // Backfill human-readable runtime for items cached before the
          // formattedDuration field existed (fixes absurd "155h 0m" displays).
          if (!out.formattedDuration && out.duration > 0) {
            const d = out.duration;
            const h = Math.floor(d / 3600);
            const mm = Math.round((d % 3600) / 60);
            out = { ...out, formattedDuration: h > 0 ? `${h}h ${mm}m` : `${mm}m` };
          }
          return out;
        });
      for (const key of Object.keys(inMemoryCache.categories || {})) {
        inMemoryCache.categories[key] = inMemoryCache.categories[key].filter(m => { const g = (m.genres || []).join(' ').toLowerCase(); return !(g.includes('animation') || g.includes('anime')); });
      }
      inMemoryCache.banners = (inMemoryCache.banners || []).filter(b => { const g = (b.genres || []).join(' ').toLowerCase(); return !(g.includes('animation') || g.includes('anime')); });
      inMemoryCache.total = inMemoryCache.movies.length;
      lastPersistedCount = inMemoryCache.movies.length;
      if (before !== inMemoryCache.movies.length) {
        console.log(`[MovieBox] Purged ${before - inMemoryCache.movies.length} titles from persisted catalog.`);
        console.log(globalThis.__purgeLog.join(' | '));
      }
      // One-time migration: merge language-dub editions still stored
      // separately in caches written before the improved merge. Deferred out
      // of the boot path — this used to freeze the server for ~20s at every
      // restart while it merged, sorted and rewrote the multi-MB cache.
      setImmediate(() => {
        try {
          const beforeMerge = inMemoryCache.movies.length;
          const mergedAtLoad = mergeDubVersions(inMemoryCache.movies);
          if (mergedAtLoad.length !== beforeMerge) {
            inMemoryCache.movies = mergedAtLoad;
            inMemoryCache.total = mergedAtLoad.length;
            inMemoryCache.fetchedAt = new Date().toISOString();
            persistCatalog({ reason: 'load-merge' });
            console.log(`[MovieBox] Merged ${beforeMerge - mergedAtLoad.length} dub editions at load.`);
          }
        } catch (e) {
          console.warn('[MovieBox] Post-boot merge failed:', e.message);
        }
      });
    }
    console.log(`[MovieBox] Loaded ${inMemoryCache.movies?.length || 0} movies from disk cache.`);
  }
} catch (e) {
  console.warn('[MovieBox] Could not load disk cache:', e.message);
}

const streamCache = new Map();
// Remember recent resolve failures so re-tapping an unplayable title fails
// in milliseconds instead of burning every upstream timeout again.
const streamFailAt = new Map();
const STREAM_FAIL_TTL_MS = 90 * 1000;
// Short TTL (2.5 mins) so CDN expiration signatures are refreshed proactively
const STREAM_CACHE_TTL_MS = 2.5 * 60 * 1000;

function invalidateStreamCache(subjectId, se = null, ep = null, wantRes = null) {
  const isEpisode = se != null && ep != null;
  const resTag = ['360', '480', '720', '1080'].includes(String(wantRes)) ? String(wantRes) : null;
  const cacheKey = `${isEpisode ? `${subjectId}:${se}:${ep}` : subjectId}${resTag ? `@${resTag}` : ''}`;
  streamCache.delete(cacheKey);
  // Also delete base key
  streamCache.delete(String(subjectId));
}

/**
 * Cache-only peek for the player's HEAD probe (play-start latency fix,
 * 2026-12-10). Answers from the resolve caches with ZERO upstream work:
 *  'hit'     — a fresh resolved stream exists
 *  'dead'    — resolve failed recently (dead title)
 *  'unknown' — not cached either way; let the GET pay the resolve
 * Same key format as resolveMovieBoxStream so the answers line up.
 */
function peekMovieBoxStream(subjectId, se = null, ep = null, wantRes = null) {
  const isEpisode = se != null && ep != null && Number(se) > 0 && Number(ep) > 0;
  const resTag = ['360', '480', '720', '1080'].includes(String(wantRes)) ? String(wantRes) : null;
  const cacheKey = `${isEpisode ? `${subjectId}:${se}:${ep}` : subjectId}${resTag ? `@${resTag}` : ''}`;
  const cached = streamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return 'hit';
  const failedAt = streamFailAt.get(cacheKey);
  if (failedAt && Date.now() - failedAt < STREAM_FAIL_TTL_MS) return 'dead';
  return 'unknown';
}

function loadHostCandidates() {
  try {
    const parsed = JSON.parse(fs.readFileSync(HOSTS_FILE, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed._mirrors) ? parsed._mirrors : null);
    if (list && list.length) return list.map(String).filter(h => /^https?:\/\//.test(h));
  } catch (e) {}
  return null;
}

const ORIGIN_FILE = path.join(__dirname, 'cache', 'site_origin.json');
const ORIGIN_TTL_MS = 15 * 60 * 1000;
let catalogOrigin = null;
let catalogOriginAt = 0;

function readSavedOrigin() {
  try {
    const saved = JSON.parse(fs.readFileSync(ORIGIN_FILE, 'utf8'));
    return typeof saved.origin === 'string' && /^https?:\/\//.test(saved.origin) ? saved.origin : null;
  } catch {
    return null;
  }
}

function saveOrigin(origin) {
  try {
    fs.mkdirSync(path.dirname(ORIGIN_FILE), { recursive: true });
    fs.writeFileSync(ORIGIN_FILE, JSON.stringify({ origin, savedAt: new Date().toISOString() }), 'utf8');
  } catch {}
}

function invalidateOrigin() {
  catalogOrigin = null;
  catalogOriginAt = 0;
  sessionCache.clear();
}

async function probeOrigin(origin) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(`${origin}/wefeed-h5api-bff/country-code`, {
      headers: baseHeaders(origin),
      signal: ctrl.signal
    });
    return r.ok && r.status === 200;
  } catch (e) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function siteOrigin(force = false) {
  if (!force && catalogOrigin && Date.now() - catalogOriginAt < ORIGIN_TTL_MS) return catalogOrigin;
  const saved = readSavedOrigin();
  const candidates = [...new Set([
    ...(loadHostCandidates() || []),
    ...DEFAULT_MIRRORS,
    ...(saved ? [saved] : [])
  ])].filter(Boolean);
  // Re-probe the previously working host first so a transient failure does
  // not permanently downgrade the process to a different mirror.
  const ordered = catalogOrigin
    ? [catalogOrigin, ...candidates.filter(c => c !== catalogOrigin)]
    : candidates;
  for (const c of ordered) {
    if (await probeOrigin(c)) {
      catalogOrigin = c;
      catalogOriginAt = Date.now();
      saveOrigin(c);
      if (saved !== c) console.log(`[MovieBox] Catalog origin: ${c}`);
      return c;
    }
  }
  catalogOrigin = CATALOG_HOST;
  catalogOriginAt = Date.now();
  return CATALOG_HOST;
}

function clientToken() {
  // Mirrors the web client's R2(): `<unix seconds>,<md5(reversed seconds)>`.
  // The old `ts:md5(ts:wefeed-h5api-bff)` shape is rejected by current API.
  const ts = Math.floor(Date.now() / 1000);
  const reversed = String(ts).split('').reverse().join('');
  return `${ts},${crypto.createHash('md5').update(reversed).digest('hex')}`;
}

// detail and subject/play sit behind the site's VIP header gate. Its browser
// bundle adds `x-fetc-url`, `x-fetch-thief`, and `x-fetch-thief1` (added Dec
// 2026), each ending in a Latin-1 NBSP (0xA0); omitting x-fetc-url returns
// HTTP 403, and omitting the fetch-thief headers replaces every movie stream
// with a "This version will be discontinued soon" decoy MP4.
const BASE_PLAY_HEADERS = {
  'x-fetc-url': 'h5sec\u00a0',
  'x-fetch-thief': 'everyday\u00a0',
  'x-fetch-thief1': 'everyday1\u00a0'
};
let dynamicPlayHeaders = { ...BASE_PLAY_HEADERS };
let dynamicHeadersAt = 0;
let dynamicHeadersInflight = null;

function decodeJsHeaderValue(raw) {
  const unescaped = String(raw || '')
    .replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  if (!unescaped || unescaped.length > 64 || /[\r\n]/.test(unescaped)) return null;
  if (!/^[\x20-\x7e\u00a0]+$/.test(unescaped)) return null;
  return unescaped;
}

async function refreshDynamicPlayHeaders(detailPath = '', cleanSubId = '') {
  if (dynamicHeadersInflight) return dynamicHeadersInflight;
  if (Date.now() - dynamicHeadersAt < 60 * 1000) return false;
  dynamicHeadersAt = Date.now();
  dynamicHeadersInflight = (async () => {
    try {
      const slug = detailPath ? encodeURIComponent(detailPath) : 'love-bite';
      const id = cleanSubId ? encodeURIComponent(cleanSubId) : '7527599150482210880';
      const pageCandidates = [
        `${PLAY_HOST}/spa/videoPlayPage/movies/${slug}?id=${id}`,
        'https://h5-static.aoneroom.com/spa/videoPlayPage/'
      ];
      const scriptRe = /(?:src|href)=["']([^"']*assets\/index\.[^"']+\.js[^"']*)["']/gi;
      const scriptUrls = [];
      for (const pageUrl of pageCandidates) {
        try {
          const htmlRes = await fetch(pageUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36' },
            signal: AbortSignal.timeout(5000)
          });
          if (!htmlRes.ok) continue;
          const html = await htmlRes.text();
          let sm;
          scriptRe.lastIndex = 0;
          while ((sm = scriptRe.exec(html)) !== null) {
            try {
              const resolved = new URL(sm[1], pageUrl);
              if (resolved.protocol === 'https:' && (resolved.hostname === 'h5-static.aoneroom.com' || resolved.hostname === 'mzfi.me')) {
                if (!scriptUrls.includes(resolved.href)) scriptUrls.push(resolved.href);
              }
            } catch (e) {}
          }
          if (scriptUrls.length) break;
        } catch (e) {}
      }
      if (!scriptUrls.length) return false;
      let updated = false;
      for (const sUrl of scriptUrls.slice(0, 2)) {
        const jsRes = await fetch(sUrl, { signal: AbortSignal.timeout(6000) });
        if (!jsRes.ok) continue;
        const js = await jsRes.text();
        const hdrRe = /"(x-(?:fetc|fetch)[a-z0-9-]{0,24})"\s*:\s*"([^"\r\n]{1,64})"/gi;
        let hm;
        while ((hm = hdrRe.exec(js)) !== null) {
          const k = hm[1].toLowerCase();
          const v = decodeJsHeaderValue(hm[2]);
          if (v && dynamicPlayHeaders[k] !== v) {
            dynamicPlayHeaders = { ...dynamicPlayHeaders, [k]: v };
            updated = true;
          }
        }
      }
      if (updated) console.log('[MovieBox] Refreshed dynamic play headers:', Object.keys(dynamicPlayHeaders).join(', '));
      return updated;
    } catch (e) {
      console.warn('[MovieBox] Dynamic play header scan failed:', e.message);
      return false;
    }
  })().finally(() => { dynamicHeadersInflight = null; });
  return dynamicHeadersInflight;
}

function getPlayHeaders() {
  return { ...dynamicPlayHeaders };
}

function isDecoyNoticeStream(s) {
  const u = String(s && s.url || '');
  if (!u) return true;
  if (u.includes('80da52722ee7de7a4303290af6783424.mp4')) return true;
  if (/macdn\.aoneroom\.com\/other\//i.test(u) && !String(s.resolutions || '').trim()) return true;
  return false;
}
function needsFetcHeader(url) {
  try {
    const pathname = new URL(url, 'https://h5-api.aoneroom.com').pathname;
    return pathname === '/wefeed-h5api-bff/detail' ||
      pathname === '/wefeed-h5api-bff/subject/play' ||
      pathname === '/wefeed-h5api-bff/subject/play/v2';
  } catch (e) {
    return false;
  }
}

function baseHeaders(host, extra = {}) {
  return {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Content-Type': 'application/json',
    'Origin': host,
    'Referer': `${host}/`,
    'x-u-aid': '78ab9e8a-2997-4482-925b-c7b671fb8331',
    'x-client-info': JSON.stringify({ timezone: 'Asia/Calcutta' }),
    'x-no-high-risk-restrict': '0',
    'x-request-lang': 'en',
    'sec-ch-ua': '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-origin',
    ...extra
  };
}

function cleanJwt(value) {
  try {
    const decoded = decodeURIComponent(String(value || '')).replace(/^"|"$/g, '');
    if (decoded.startsWith('{')) {
      const parsed = JSON.parse(decoded);
      return String(parsed.token || '');
    }
    return decoded;
  } catch {
    return String(value || '');
  }
}

const sessionCache = new Map();
async function getSession(host, forceNew = false) {
  const cached = sessionCache.get(host);
  if (!forceNew && cached && cached.expiresAt > Date.now()) return cached;
  try {
    const res = await fetch(`${host}/wefeed-h5api-bff/country-code`, {
      headers: baseHeaders(host),
      signal: AbortSignal.timeout(8000)
    });
    const xUserRaw = res.headers.get('x-user') || '';
    const setCookie = res.headers.get('set-cookie') || '';
    const token = cleanJwt(xUserRaw) || cleanJwt((setCookie.match(/token=([^;]+)/) || [])[1] || '');
    const entry = {
      token,
      xUser: xUserRaw || token,
      cookie: token ? `token=${token}` : '',
      expiresAt: Date.now() + 2 * 60 * 60 * 1000
    };
    sessionCache.set(host, entry);
    return entry;
  } catch (e) {
    return { token: '', xUser: '', cookie: '', expiresAt: 0 };
  }
}

async function bffFetch(url, options = {}, host = new URL(url).origin) {
  const request = async (targetHost) => {
    const session = await getSession(targetHost);
    const targetUrl = url.startsWith(host) ? targetHost + url.slice(host.length) : url;
    const headers = baseHeaders(targetHost, {
      // Search rejects the guest token in X-User/cookie form but accepts it as
      // a Bearer token; browse endpoints accept either. Send both shapes so
      // one session works across filter, search, detail and play.
      ...(session.token ? { 'Authorization': `Bearer ${session.token}`, 'X-User': session.xUser || session.token } : {}),
      ...(needsFetcHeader(targetUrl) ? dynamicPlayHeaders : {}),
      ...(options.headers || {})
    });
    return fetch(targetUrl, {
      ...options,
      headers,
      // Hard ceiling on every upstream call: a sick mirror used to hang for
      // 30-90s, which blocked play start and catalog sync alike.
      signal: options.signal || AbortSignal.timeout(12000)
    });
  };

  let res;
  try {
    res = await request(host);
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    if (host === catalogOrigin) {
      invalidateOrigin();
      const next = await siteOrigin(true);
      if (next && next !== host) res = await request(next);
    }
    if (!res) throw e;
  }
  // A 5xx from a mirror is usually the mirror, not the request. Re-probe once
  // and replay on the new origin so a dead domain self-heals mid-session.
  if (res.status >= 500 && host === catalogOrigin) {
    invalidateOrigin();
    const next = await siteOrigin(true);
    if (next && next !== host) res = await request(next);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return await res.json();
}

function mapItem(it) {
  if (!it || !it.subjectId || !it.title) return null;
  const subjectId = String(it.subjectId);
  const id = `mb_${subjectId}`;
  const posterRaw = it.cover && typeof it.cover === 'object' ? (it.cover.url || it.cover.thumbnail) : null;
  const poster = typeof posterRaw === 'string' && posterRaw.startsWith('http') ? posterRaw : null;
  const backdrop = (it.stills && typeof it.stills === 'object' && it.stills.url)
    ? it.stills.url
    : (it.trailer && typeof it.trailer === 'object' && it.trailer.cover && it.trailer.cover.url
      ? it.trailer.cover.url
      : null);
  const genres = typeof it.genre === 'string' && it.genre.trim()
    ? it.genre.split(',').map(s => s.trim()).filter(Boolean)
    : ['Movie'];
  const year = it.releaseDate ? String(it.releaseDate).slice(0, 4) : '';
  const releaseTs = it.releaseDate ? new Date(it.releaseDate).getTime() : 0;
  const addedAt = !isNaN(releaseTs) && releaseTs > 0
    ? releaseTs
    : (year ? new Date(`${year}-06-15`).getTime() : Date.now());

  const rawRating = parseFloat(it.imdbRatingValue);
  const rating = !isNaN(rawRating) && rawRating > 0 ? rawRating.toFixed(1) : null;

  return {
    id,
    subjectId,
    title: String(it.title).trim(),
    year,
    releaseDate: it.releaseDate || '',
    addedAt,
    description: typeof it.description === 'string' && it.description.trim()
      ? it.description
      : `Watch ${it.title} online in high definition on VikyFlix MovieBox.`,
    genres: genres.length ? genres : ['Movie'],
    rating: rating || null,
    poster: poster ? `/api/moviebox/poster/${id}.jpg` : '/favicon.svg',
    posterUrl: poster || null,
    backdrop: backdrop ? `/api/moviebox/backdrop/${id}.jpg` : (poster ? `/api/moviebox/poster/${id}.jpg` : '/favicon.svg'),
    backdropUrl: backdrop || poster || null,
    subjectType: parseInt(it.subjectType, 10) || 1,
    videoUrl: null,
    detailPath: it.detailPath || '',
    hasResource: Boolean(it.hasResource),
    corner: typeof it.corner === 'string' ? it.corner.trim() : '',
    countryName: it.countryName || '',
    detailUrl: it.detailPath ? `${catalogOrigin || CATALOG_HOST}/moviedetail/${it.detailPath}` : '',
    duration: parseInt(it.duration, 10) || 0,
    formattedDuration: (() => {
      const d = parseInt(it.duration, 10) || 0;
      if (d <= 0) return '';
      const h = Math.floor(d / 3600);
      const m = Math.round((d % 3600) / 60);
      return h > 0 ? `${h}h ${m}m` : `${m}m`;
    })(),
    isSeries: it.subjectType === 2,
    source: 'MovieBox'
  };
}

async function fetchMovieBoxCatalog(force = false) {
  const now = Date.now();
  if (force) {
    await refreshLatestReleases(12);
    return inMemoryCache;
  }
  if (!inMemoryCache) {
    const loadedCache = loadCatalogFromDisk();
    if (loadedCache) {
      try {
        inMemoryCache = loadedCache;
        inMemoryCache.movies.forEach(m => {
          if (!m.addedAt) {
            const rts = m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
            const y = parseInt(m.year, 10) || 0;
            m.addedAt = !isNaN(rts) && rts > 0 ? rts : (y > 1900 ? new Date(`${y}-06-15`).getTime() : Date.now());
          }
        });
        const beforeMerge = inMemoryCache.movies.length;
        inMemoryCache.movies = mergeDubVersions(inMemoryCache.movies);
        lastPersistedCount = inMemoryCache.movies.length;
        if (inMemoryCache.movies.length !== beforeMerge) {
          inMemoryCache.total = inMemoryCache.movies.length;
          inMemoryCache.fetchedAt = new Date().toISOString();
          persistCatalog({ reason: 'lazy-load-merge' });
          console.log(`[MovieBox] Merged ${beforeMerge - inMemoryCache.movies.length} dub editions at load.`);
        }
        inMemoryCache.movies = sortCatalogByRecency(inMemoryCache.movies);
        lastFetchTime = now;
        console.log(`[MovieBox] Loaded and recency-sorted ${inMemoryCache.movies?.length || 0} movies from disk cache.`);
      } catch (e) {
        console.warn('[MovieBox] Could not prepare disk cache:', e.message);
      }
    }
  }
  if (inMemoryCache) {
    // Proactively refresh latest releases in background every 20 minutes
    if (now - lastFetchTime > 20 * 60 * 1000) {
      refreshLatestReleases(15).catch(() => {});
    }
    return inMemoryCache;
  }
  await refreshLatestReleases(15);
  return inMemoryCache;
}

let isRefreshing = false;
function refreshCatalogInBackground() {
  if (isRefreshing) return;
  refreshLatestReleases(15).catch(err => console.warn('[MovieBox] Background refresh error:', err.message));
}

function sortCatalogByRecency(items) {
  const MUSIC_RE = /playlist|\bdj\b|\bmix\b|songs|jukebox|\bfm\b|radio|lyric|love songs|soundtrack|score\b|\bcover\b|reacts|podcast/i;
  const movieScore = (m) =>
    (m.duration >= 2400 ? 4 : m.duration >= 900 ? 2 : 0) +
    (!MUSIC_RE.test(m.title) ? 3 : 0) +
    (m.hasResource ? 1 : 0);

  const getTs = (m) => {
    if (typeof m.addedAt === 'number' && m.addedAt > 0) return m.addedAt;
    if (m.releaseDate) {
      const ts = new Date(m.releaseDate).getTime();
      if (!isNaN(ts) && ts > 0) return ts;
    }
    const y = parseInt(m.year, 10);
    return !isNaN(y) && y > 1900 ? new Date(`${y}-06-15`).getTime() : 0;
  };

  return [...items].sort((a, b) => {
    const scoreA = movieScore(a);
    const scoreB = movieScore(b);
    if (scoreA < 3 && scoreB >= 3) return 1;
    if (scoreB < 3 && scoreA >= 3) return -1;

    const ya = parseInt(a.year, 10) || 0;
    const yb = parseInt(b.year, 10) || 0;
    if (ya !== yb) return yb - ya;

    const ra = parseFloat(a.rating) || 0;
    const rb = parseFloat(b.rating) || 0;
    const hasRa = ra > 0 ? 1 : 0;
    const hasRb = rb > 0 ? 1 : 0;
    if (hasRa !== hasRb) return hasRb - hasRa;

    const da = getTs(a);
    const db = getTs(b);
    if (da !== db) return db - da;

    return rb - ra;
  });
}

/**
 * Resolve a pointer in Nuxt 3 SSR __NUXT_DATA__ payloads.
 */
function resolveNuxtValue(val, data, depth = 0, seen = new Set()) {
  if (depth > 6) return val;
  if (typeof val === 'number' && val >= 0 && val < data.length) {
    if (seen.has(val)) return null;
    seen.add(val);
    const t = data[val];
    if (typeof t === 'object' && t !== null) {
      if (Array.isArray(t)) return t.map(x => resolveNuxtValue(x, data, depth + 1, new Set(seen)));
      const o = {};
      for (const k of Object.keys(t)) o[k] = resolveNuxtValue(t[k], data, depth + 1, new Set(seen));
      return o;
    }
    return t;
  }
  if (typeof val === 'object' && val !== null) {
    if (Array.isArray(val)) return val.map(x => resolveNuxtValue(x, data, depth + 1, seen));
    const o = {};
    for (const k of Object.keys(val)) o[k] = resolveNuxtValue(val[k], data, depth + 1, seen);
    return o;
  }
  return val;
}

/**
 * Scrape a MovieBox SSR listing page (e.g. /web/movie, /web/tv-series).
 * The site's own front-line lineup — genuinely NEW titles — lives here and
 * never appears in the popularity-ordered filter API, so the incremental
 * sync scrapes these pages on every refresh.
 */
async function scrapeListingPage(origin, listingPath) {
  try {
    const res = await fetch(`${origin}${listingPath}`, {
      headers: baseHeaders(origin),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) return [];
    const html = await res.text();
    const m = html.match(/id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) return [];
    const data = JSON.parse(m[1]);
    const out = [];
    for (let i = 0; i < data.length; i++) {
      const raw = data[i];
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'subjectId' in raw && 'title' in raw) {
        try {
          const resolved = resolveNuxtValue(raw, data);
          if (!resolved || typeof resolved.title !== 'string' || resolved.title.length < 2) continue;
          const item = mapItem(resolved);
          if (item) out.push(item);
        } catch (e) {}
      }
    }
    return out;
  } catch (e) {
    console.warn(`[MovieBox] Listing scrape ${listingPath} failed:`, e.message);
    return [];
  }
}

/**
 * Stable identity for "the same movie/show in any language edition":
 * normalized title + subject type + release year. Dub editions of an
 * existing title must not be re-added as new rows every sync cycle —
 * that churn was inflating the catalog by ~120 titles per refresh.
 */
function canonicalDubKey(m) {
  const t = normalizeDubKey(m.title);
  let y = parseInt(m.year, 10);
  if (isNaN(y) || y <= 1900) {
    const ry = m.releaseDate ? parseInt(String(m.releaseDate).slice(0, 4), 10) : NaN;
    y = !isNaN(ry) && ry > 1900 ? ry : 0;
  }
  return `${m.subjectType}|${t}|${y || 'unknown'}`;
}

/** Read a card's edition language from its title tag: "Akka [Tamil]" -> Tamil. */
function editionLanguageFromTitle(title) {
  const t = String(title || '');
  const m = t.match(/\[([^\]]+)\]/);
  if (!m) return 'Original';
  const raw = m[1].trim().toLowerCase().replace(/\s+(?:dub(?:bed)?|sub(?:bed)?|cam(?:rip)?|hd|ts|version|audio)$/i, '');
  return AUDIO_LANGS[raw] || AUDIO_LANGS[m[1].trim().toLowerCase()] || m[1].trim();
}

/** Title+type only — used to catch year-less scraped rows that duplicate
 *  an existing year-carrying catalog entry (front-page scrapes often
 *  arrive without release dates). */
function yearlessDubKey(m) {
  return `${m.subjectType}|${normalizeDubKey(m.title)}`;
}

/**
 * Source "recently added" feed: the filter API sorted by releaseDate with
 * sortType 0 returns titles in the order MovieBox ADDS them (yesterday's
 * arrivals first, regardless of each film's own release year). This is how
 * genuinely new titles like "Sigma" get captured on every cycle instead of
 * waiting for them to climb the popularity pages.
 */
async function refreshLatestFeed(pageCount = 5) {
  const origin = await siteOrigin().catch(() => CATALOG_HOST);
  const existing = Array.isArray(inMemoryCache?.movies) ? inMemoryCache.movies : [];
  const existingMap = new Map();
  for (const item of existing) existingMap.set(String(item.subjectId || item.id), item);

  const canonicalCardMap = new Map();
  for (const item of existing) canonicalCardMap.set(canonicalDubKey(item), item);

  let addedCount = 0;
  let updatedCount = 0;
  let republishedCount = 0;
  for (const section of [{ channelId: 1, subjectType: 1 }, { channelId: 2, subjectType: 2 }]) {
    for (let page = 1; page <= pageCount; page++) {
      let items = [];
      // Upstream blips must not truncate the publish window — retry once,
      // then skip the page and keep walking.
      for (let attempt = 0; attempt < 2 && !items.length; attempt++) {
        try {
          const body = await bffFetch(`${origin}/wefeed-h5api-bff/subject/filter`, {
            method: 'post',
            body: JSON.stringify({ page, perPage: PAGE_SIZE, channelId: section.channelId, sort: 'Latest' })
          });
          items = (body && body.data && body.data.items) || [];
        } catch (e) {
          if (attempt === 0) await new Promise(r => setTimeout(r, 700));
        }
      }
      if (!items.length) continue;
      // Be a polite client: a short pause between feed pages keeps the
      // upstream from throttling us, which used to stall play resolution.
      await new Promise(r => setTimeout(r, 250));
      for (let idx = 0; idx < items.length; idx++) {
        const it = items[idx];
        // Feed position → publish-recency. This feed IS the source's publish
        // log (newest publish first, no timestamps anywhere in the API), so
        // position 0 is "just published" and each row behind it is one slot
        // older. A minute per slot keeps the client's arrival sort honest.
        const feedPos = (page - 1) * PAGE_SIZE + idx;
        const publishTs = Date.now() - feedPos * 60000;
        const m = mapItem(it);
        if (!m || m.subjectType !== section.subjectType) continue;
        const hasArt = typeof m.posterUrl === 'string' && m.posterUrl.startsWith('http');
        if (!hasArt) continue;
        if (isAudiobook(m) || isAnime(m) || isAdult(m) || isBengali(m) || isUrdu(m) || isNigerian(m) || isFilipino(m)) continue;
        const key = String(m.subjectId || m.id);
        const previous = existingMap.get(key);
        if (previous) {
          m.addedAt = previous.addedAt || m.addedAt;
          // In the source's current publish window ⇒ (re)published now.
          // This is what makes re-uploaded/updated titles (Baththa…) resurface
          // in New Releases; rows outside the window keep their last stamp
          // and age out naturally.
          const bumped = Math.max(publishTs, previous.discoveredAt || 0);
          if (bumped > (previous.discoveredAt || 0)) republishedCount++;
          m.discoveredAt = bumped;
          if ((!m.audioVersions || !m.audioVersions.length) && previous.audioVersions?.length) {
            m.audioVersions = previous.audioVersions;
          }
          if (previous.dubsEnriched) m.dubsEnriched = true;
          if (!m.description || /^Watch .* online in high definition/.test(m.description)) {
            m.description = previous.description || m.description;
          }
          if (JSON.stringify(m) !== JSON.stringify(previous)) updatedCount++;
          existingMap.set(key, m);
          continue;
        }
        // Same title in another language edition: attach as audio, don't add.
        const host = canonicalCardMap.get(canonicalDubKey(m));
        if (host) {
          host.audioVersions = host.audioVersions || [];
          if (!host.audioVersions.some(a => String(a.subjectId) === String(m.subjectId))) {
            host.audioVersions.push({
              subjectId: m.subjectId,
              language: editionLanguageFromTitle(m.title),
              detailPath: m.detailPath
            });
            updatedCount++;
          }
          continue;
        }
        m.discoveredAt = Date.now();
        addedCount++;
        canonicalCardMap.set(canonicalDubKey(m), m);
        existingMap.set(key, m);
      }
    }
  }

  if (!addedCount && !updatedCount && !republishedCount) return { addedCount: 0, total: existing.length };

  const merged = mergeDubVersions(Array.from(existingMap.values()));
  for (const m of merged) {
    if (!m.addedAt) {
      const rts = m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
      const y = parseInt(m.year, 10) || 0;
      m.addedAt = !isNaN(rts) && rts > 0 ? rts : (y > 1900 ? new Date(`${y}-06-15`).getTime() : Date.now());
    }
  }
  const sorted = sortCatalogByRecency(merged);
  inMemoryCache = { ...(inMemoryCache || {}), fetchedAt: new Date().toISOString(), total: sorted.length, movies: sorted };
  if (inMemoryCache.categories) {
    const hasPoster = (m) => Boolean(m.posterUrl);
    const MUSIC_RE = /playlist|\bdj\b|\bmix\b|songs|jukebox|\bfm\b|radio|lyric|love songs|soundtrack|score\b|\bcover\b|reacts|podcast/i;
    inMemoryCache.categories = {
      ...inMemoryCache.categories,
      trending: sorted.filter(m => hasPoster(m) && !MUSIC_RE.test(m.title) && m.duration >= 1800).slice(0, 36)
    };
  }
  lastFetchTime = Date.now();
  if (persistCatalog({ reason: 'publish-window' })) {
    console.log(`[MovieBox] Publish window synced: ${addedCount} new, ${republishedCount} republished, ${updatedCount} updated (total: ${sorted.length}).`);
  } else {
    console.warn('[MovieBox] Publish window kept in memory; cache write was refused.');
  }
  return { addedCount, updatedCount, total: sorted.length };
}

// Merge freshly mapped titles into the live catalog and persist the result.
// Shared by the latest-release refresh and the country-partitioned backfill.
async function mergeCatalogItems(newItems, { origin, reason = 'catalog-merge', label = 'catalog', enrich = true } = {}) {
  const existing = Array.isArray(inMemoryCache?.movies) ? inMemoryCache.movies : [];
  const existingMap = new Map();
  for (const item of existing) {
    existingMap.set(String(item.subjectId || item.id), item);
  }

  const canonicalCardMap = new Map();
  const yearlessCardMap = new Map();
  for (const item of existing) {
    canonicalCardMap.set(canonicalDubKey(item), item);
    yearlessCardMap.set(yearlessDubKey(item), item);
  }

  let addedCount = 0;
  let updatedCount = 0;
  const fingerprint = (m) => JSON.stringify({
    title: m.title,
    year: m.year,
    releaseDate: m.releaseDate,
    rating: m.rating,
    posterUrl: m.posterUrl,
    backdropUrl: m.backdropUrl,
    description: m.description,
    genres: m.genres,
    duration: m.duration,
    subjectType: m.subjectType,
    detailPath: m.detailPath,
    corner: m.corner,
    countryName: m.countryName,
    audioVersions: m.audioVersions,
    hasResource: m.hasResource
  });
  for (const item of newItems) {
    const key = String(item.subjectId || item.id);
    const previousItem = existingMap.get(key);
    if (!previousItem) {
      // Same title+type already catalogued under another edition id
      // (dub variants share one row) — skip, don't re-add every cycle.
      // Year-less scraped rows match any existing year for the same title.
      const itemYear = (parseInt(item.year, 10) > 1900)
        || (item.releaseDate && parseInt(String(item.releaseDate).slice(0, 4), 10) > 1900);
      const isDup = canonicalCardMap.has(canonicalDubKey(item))
        || (!itemYear && yearlessCardMap.has(yearlessDubKey(item)));
      if (isDup) {
        // Attach the edition to the existing card instead of dropping it.
        const host = canonicalCardMap.get(canonicalDubKey(item))
          || (!itemYear ? yearlessCardMap.get(yearlessDubKey(item)) : null);
        if (host) {
          host.audioVersions = host.audioVersions || [];
          if (!host.audioVersions.some(a => String(a.subjectId) === String(item.subjectId))) {
            host.audioVersions.push({
              subjectId: item.subjectId,
              language: editionLanguageFromTitle(item.title),
              detailPath: item.detailPath
            });
            updatedCount++;
          }
        }
        continue;
      }
      item.discoveredAt = Date.now();
      addedCount++;
      canonicalCardMap.set(canonicalDubKey(item), item);
      yearlessCardMap.set(yearlessDubKey(item), item);
    } else {
      // Preserve the first-seen recency while allowing updated genre, poster,
      // rating and edition metadata to reach devices through the catalog.
      item.addedAt = previousItem.addedAt || item.addedAt;
      item.discoveredAt = previousItem.discoveredAt || Date.now();
      // A re-scraped row arrives bare — never let it wipe the enriched
      // audio editions or the enrichment marker from the live card.
      if ((!item.audioVersions || !item.audioVersions.length) && previousItem.audioVersions?.length) {
        item.audioVersions = previousItem.audioVersions;
      }
      if (previousItem.dubsEnriched) item.dubsEnriched = true;
      if (fingerprint(previousItem) !== fingerprint(item)) updatedCount++;
    }
    existingMap.set(key, item);
  }

  // No genuinely new titles? Then there is nothing to sync: keep the cache
  // byte-identical so devices get a 304 instead of re-downloading megabytes,
  // and "new releases" only appear when the catalog actually changed.
  if (addedCount === 0 && updatedCount === 0) {
    console.log(`[MovieBox] ${label}: no new titles.`);
    return { addedCount: 0, updatedCount: 0, total: existing.length, changed: false };
  }

  const merged = mergeDubVersions(Array.from(existingMap.values()));
  for (const m of merged) {
    if (!m.addedAt) {
      const rts = m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
      const y = parseInt(m.year, 10) || 0;
      m.addedAt = !isNaN(rts) && rts > 0 ? rts : (y > 1900 ? new Date(`${y}-06-15`).getTime() : Date.now());
    }
  }
  const sorted = sortCatalogByRecency(merged);

  const MUSIC_RE = /playlist|\bdj\b|\bmix\b|songs|jukebox|\bfm\b|radio|lyric|love songs|soundtrack|score\b|\bcover\b|reacts|podcast/i;
  const hasPoster = (m) => Boolean(m.posterUrl);
  const categories = {
    trending: sorted.filter(m => hasPoster(m) && !MUSIC_RE.test(m.title) && m.duration >= 1800).slice(0, 36),
    action: sorted.filter(m => m.genres.some(g => /action|adventure|crime/i.test(g))).slice(0, 24),
    drama: sorted.filter(m => m.genres.some(g => /drama|romance|thriller/i.test(g))).slice(0, 24),
    comedy: sorted.filter(m => m.genres.some(g => /comedy|animation/i.test(g))).slice(0, 24),
    series: sorted.filter(m => m.subjectType === 2).slice(0, 24),
    topRated: sorted.filter(hasPoster).sort((a, b) => parseFloat(b.rating) - parseFloat(a.rating)).slice(0, 24)
  };

  const banners = categories.trending.slice(0, 6).map(m => ({
    title: m.title,
    image: m.poster,
    movieId: m.id,
    subjectId: m.subjectId,
    description: m.description,
    rating: m.rating,
    year: m.year
  }));

  inMemoryCache = {
    source: origin || inMemoryCache?.source,
    fetchedAt: new Date().toISOString(),
    total: sorted.length,
    banners,
    categories,
    movies: sorted
  };
  lastFetchTime = Date.now();

  if (persistCatalog({ reason })) {
    console.log(`[MovieBox] ${label} saved: ${addedCount} new title(s), ${updatedCount} existing title(s) refreshed (total catalog: ${sorted.length}).`);
  } else {
    console.warn(`[MovieBox] ${label} kept in memory; cache write was refused.`);
  }

  if (enrich) enrichEditionSweep().catch(() => {});
  return { addedCount, updatedCount, total: sorted.length, changed: true };
}

// Country partitions exposed by the source filter API. The default feed is
// India-centric, so titles from the US/UK/Canada/Japan/Korea/etc. never enter
// the first pages of the unpartitioned list and are therefore invisible to
// the incremental refresh. Harvesting each country separately is what makes
// the catalog match the source library.
const FILTER_COUNTRIES = [
  'United States', 'United Kingdom', 'Korea', 'Japan', 'China', 'Egypt',
  'France', 'Germany', 'India', 'Iraq', 'Italy', 'Lebanon', 'Mexico',
  'Morocco', 'Russia', 'Saudi Arabia', 'Spain', 'Syria', 'Thailand',
  'Malaysia', 'Turkey', 'Canada', 'Australia', 'Ireland', 'Brazil',
  'Poland', 'Sweden', 'New Zealand', 'Netherlands', 'Singapore', 'Other'
];

// Top non-restricted countries where the default ForYou 100-page cap (5,000 items)
// cuts off valid Latest/Rating movies and series.
const PRIORITY_SORT_COUNTRIES = [
  null, 'India', 'United States', 'United Kingdom', 'Korea', 'Japan',
  'Canada', 'Australia', 'France', 'Germany', 'Spain', 'Italy',
  'Thailand', 'China', 'Turkey'
];

let deepHarvestRunning = false;
let deepHarvestLast = null;

function isAllowedCatalogItem(m) {
  if (!m) return false;
  const genres = Array.isArray(m.genres) ? m.genres : [];
  if (genres.includes('Animation')) return false;
  if (isAudiobook(m) || isAnime(m) || isAdult(m) || isBengali(m) || isUrdu(m) || isNigerian(m) || isFilipino(m)) return false;
  return true;
}

async function deepHarvestCountries({
  countries = FILTER_COUNTRIES,
  channelIds = [1, 2],
  sorts = [null],
  maxPages = 100,
  perPage = 50,
  countryDelayMs = 120
} = {}) {
  if (deepHarvestRunning) return { skipped: 'already-running' };
  deepHarvestRunning = true;
  const startedAt = Date.now();
  const origin = await siteOrigin().catch(() => CATALOG_HOST);
  const known = new Set((inMemoryCache?.movies || []).map(m => String(m.subjectId)));
  let requests = 0;
  let pageFailures = 0;
  let addedCount = 0;
  let updatedCount = 0;
  let collectedCount = 0;
  let total = inMemoryCache?.movies?.length || 0;

  console.log(`[MovieBox] Deep country harvest started (${countries.length} countries × ${channelIds.length} channels × ${sorts.length} sort(s), up to ${maxPages} pages each)...`);
  try {
    // A front-page sync may already be running when this timer fires. Wait
    // for it rather than skipping, which would postpone the backfill a week.
    for (let waited = 0; isRefreshing && waited < 5 * 60 * 1000; waited += 5000) {
      await new Promise(r => setTimeout(r, 5000));
    }
    for (const sort of sorts) {
      for (const channelId of channelIds) {
        const subjectType = channelId === 2 ? 2 : 1;
        for (let ci = 0; ci < countries.length; ci++) {
          const country = countries[ci];
          const countryLabel = `${country || 'Global'}${sort ? ':' + sort : ''}`;
          const countryIds = new Set();
          const countryItems = new Map();
          let deadPages = 0;
          let countryPages = 0;

          for (let page = 1; page <= maxPages; page++) {
            let items = null;
            const payload = { page, perPage, channelId };
            if (country) payload.country = country;
            if (sort) payload.sort = sort;
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                const body = await bffFetch(`${origin}/wefeed-h5api-bff/subject/filter`, {
                  method: 'post',
                  body: JSON.stringify(payload)
                });
                items = (body && body.data && body.data.items) || [];
                break;
              } catch (e) {
                if (attempt === 1) {
                  pageFailures++;
                  console.warn(`[MovieBox] Deep harvest ${countryLabel} ch${channelId} p${page}: ${e.message}`);
                } else {
                  await new Promise(r => setTimeout(r, 500));
                }
              }
            }
            requests++;
            if (!items || !items.length) break;
            countryPages++;

            let addedIds = 0;
            for (const it of items) {
              const id = String(it.subjectId || '');
              if (!id || countryIds.has(id)) continue;
              countryIds.add(id);
              addedIds++;
              if (countryItems.has(id)) continue;
              const m = mapItem(it);
              if (!m || m.subjectType !== subjectType) continue;
              const hasArt = typeof m.posterUrl === 'string' && m.posterUrl.startsWith('http');
              if (!hasArt || (!m.year && !m.releaseDate)) continue;
              if (!isAllowedCatalogItem(m)) continue;
              countryItems.set(id, m);
            }

            if (addedIds === 0) deadPages++; else deadPages = 0;
            if (deadPages >= 10) break;
            if (page % 20 === 0) {
              console.log(`[MovieBox] Deep harvest ch${channelId} ${countryLabel} p${page}: ${countryItems.size} new title(s) collected, ${known.size} already catalogued.`);
            }
            await new Promise(r => setTimeout(r, 90));
          }

          const newForCountry = [...countryIds].filter(id => !known.has(id)).length;
          console.log(`[MovieBox] Deep harvest ch${channelId} ${countryLabel}: ${countryPages} page(s), ${countryIds.size} unique, ${newForCountry} not yet catalogued.`);
          if (countryItems.size) {
            collectedCount += countryItems.size;
            // Merge each country immediately: a multi-hour pass must not lose
            // its work if the process restarts before the last partition.
            const result = await mergeCatalogItems(Array.from(countryItems.values()), {
              origin,
              reason: 'deep-country-harvest',
              label: `Deep harvest ch${channelId} ${countryLabel}`,
              enrich: false
            });
            addedCount += result.addedCount;
            updatedCount += result.updatedCount;
            total = result.total;
            for (const id of countryIds) known.add(id);
          }
          await new Promise(r => setTimeout(r, countryDelayMs));
        }
      }
    }

    if (collectedCount) enrichEditionSweep().catch(() => {});
    deepHarvestLast = {
      at: new Date().toISOString(),
      countries: countries.length,
      channelIds,
      sorts,
      requests,
      pageFailures,
      collected: collectedCount,
      addedCount,
      updatedCount,
      total,
      ms: Date.now() - startedAt
    };
    console.log(`[MovieBox] Deep country harvest finished: ${requests} request(s), ${collectedCount} title(s) processed, ${addedCount} added, ${total} total in ${Math.round((Date.now() - startedAt) / 1000)}s.`);
    return deepHarvestLast;
  } catch (e) {
    console.error('[MovieBox] Deep country harvest failed:', e.message);
    return { error: e.message };
  } finally {
    deepHarvestRunning = false;
  }
}

async function harvestLatestAndRatedSlices({ maxPages = 12 } = {}) {
  const first = await deepHarvestCountries({
    countries: PRIORITY_SORT_COUNTRIES,
    channelIds: [1, 2],
    sorts: ['Latest', 'Rating'],
    maxPages,
    perPage: 50,
    countryDelayMs: 100
  });
  return first;
}

// Year-partitioned sweep for the largest non-restricted regions whose per-year
// libraries exceed the source's 100-page (5,000-item) cap (e.g. India 18,959+,
// US 30,000+). Recovers older blockbusters like Interstellar (2014),
// Oppenheimer (2023), KGF (2022), Srimanthudu (2015) while keeping all 7
// content-policy filters strictly unchanged.
async function harvestYearSlices({
  countries = ['India', 'United States', 'United Kingdom', 'Korea'],
  years = ['2027', '2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018', '2017', '2016', '2015', '2014'],
  channelIds = [1, 2],
  maxPages = 15,
  perPage = 50
} = {}) {
  if (deepHarvestRunning) return { skipped: 'already-running' };
  deepHarvestRunning = true;
  const startedAt = Date.now();
  const origin = await siteOrigin().catch(() => CATALOG_HOST);
  let addedCount = 0;
  let updatedCount = 0;
  let total = inMemoryCache?.movies?.length || 0;
  try {
    console.log(`[MovieBox] Year-slice harvest started (${countries.length} countries × ${years.length} years × ${channelIds.length} channels, up to ${maxPages} pages)...`);
    for (const channelId of channelIds) {
      const subjectType = channelId === 2 ? 2 : 1;
      for (const country of countries) {
        const collected = new Map();
        for (const year of years) {
          for (let page = 1; page <= maxPages; page++) {
            let items = null;
            try {
              const body = await bffFetch(`${origin}/wefeed-h5api-bff/subject/filter`, {
                method: 'post',
                body: JSON.stringify({ page, perPage, channelId, country, year })
              });
              items = (body && body.data && body.data.items) || [];
            } catch (e) {
              break;
            }
            if (!items || !items.length) break;
            for (const it of items) {
              const id = String(it.subjectId || '');
              if (!id || collected.has(id)) continue;
              const m = mapItem(it);
              if (!m || m.subjectType !== subjectType) continue;
              const hasArt = typeof m.posterUrl === 'string' && m.posterUrl.startsWith('http');
              if (!hasArt || (!m.year && !m.releaseDate)) continue;
              if (!isAllowedCatalogItem(m)) continue;
              collected.set(id, m);
            }
            await new Promise(r => setTimeout(r, 70));
          }
        }
        if (collected.size) {
          const result = await mergeCatalogItems(Array.from(collected.values()), {
            origin,
            reason: 'year-slice-harvest',
            label: `Year slice ch${channelId} ${country}`,
            enrich: false
          });
          addedCount += result.addedCount;
          updatedCount += result.updatedCount;
          total = result.total;
        }
      }
    }
    console.log(`[MovieBox] Year-slice harvest finished: ${addedCount} added, ${updatedCount} refreshed, ${total} total in ${Math.round((Date.now() - startedAt) / 1000)}s.`);
    return { addedCount, updatedCount, total, ms: Date.now() - startedAt };
  } catch (e) {
    console.warn('[MovieBox] Year-slice harvest failed:', e.message);
    return { error: e.message };
  } finally {
    deepHarvestRunning = false;
  }
}

async function refreshLatestReleases(pageCount = 10) {
  if (isRefreshing) return false;
  isRefreshing = true;
  try {
    const origin = await siteOrigin().catch(() => CATALOG_HOST);
    console.log(`[MovieBox] Refreshing newest releases from ${origin} (pages 1..${pageCount})...`);
    const newItems = [];
    const seenNew = new Set();

    for (const section of [
      { channelId: 1, subjectType: 1, label: 'Movies' },
      { channelId: 2, subjectType: 2, label: 'TV Series' }
    ]) {
      for (let page = 1; page <= pageCount; page++) {
        try {
          const body = await bffFetch(`${origin}/wefeed-h5api-bff/subject/filter`, {
            method: 'post',
            body: JSON.stringify({ page, perPage: PAGE_SIZE, channelId: section.channelId })
          });
          const items = (body && body.data && body.data.items) || [];
          if (!items.length) break;
          for (const it of items) {
            const m = mapItem(it);
            // A "new release" needs real artwork — artless entries would
            // surface as placeholder posters in the New Releases shelf.
            const hasArt = m && typeof m.posterUrl === 'string' && m.posterUrl.startsWith('http');
            if (m && hasArt && m.subjectType === section.subjectType && !seenNew.has(m.subjectId) &&
                !isAudiobook(m) && !isAnime(m) && !isAdult(m) && !isBengali(m) && !isUrdu(m) && !isNigerian(m) && !isFilipino(m)) {
              seenNew.add(m.subjectId);
              newItems.push(m);
            }
          }
        } catch (e) {
          console.warn(`[MovieBox] Page ${page} (${section.label}) fetch failed:`, e.message);
        }
      }
    }

    // The filter API is popularity-ordered, so truly new titles never show up
    // in its pages. The SSR listing pages carry the site's actual new lineup —
    // scrape both and merge them into the incremental pool.
    const listingNew = [
      ...await scrapeListingPage(origin, '/web/movie'),
      ...await scrapeListingPage(origin, '/web/tv-series')
    ];
    let listingAdded = 0;
    for (const item of listingNew) {
      if (!item || seenNew.has(item.subjectId)) continue;
      const expectedType = item.subjectType === 2 ? 2 : 1;
      if (item.subjectType !== expectedType) continue;
      if (typeof item.posterUrl !== 'string' || !item.posterUrl.startsWith('http')) continue;
      if (isAudiobook(item) || isAnime(item) || isAdult(item) || isBengali(item) || isUrdu(item) || isNigerian(item) || isFilipino(item)) continue;
      seenNew.add(item.subjectId);
      newItems.push(item);
      listingAdded++;
    }
    if (listingAdded > 0) {
      console.log(`[MovieBox] Listing scrape: ${listingAdded} fresh titles captured from the site front pages.`);
    }

    if (!newItems.length) {
      console.log('[MovieBox] No items received during incremental refresh.');
      return false;
    }

    const result = await mergeCatalogItems(newItems, { origin, reason: 'incremental-refresh', label: 'Incremental update' });
    if (!result.changed) {
      console.log('[MovieBox] Sync check complete — no new titles since last refresh.');
      enrichEditionSweep().catch(() => {});
    }
    return result;
  } catch (err) {
    console.error('[MovieBox] refreshLatestReleases error:', err.message);
    return false;
  } finally {
    isRefreshing = false;
  }
}

function isAudiobook(m) {
  const genres = (m.genres || []).map(g => g.toLowerCase());
  return genres.some(g => /audiobook|erotic audio|dj mix|podcast/i.test(g));
}

function isAdult(m) {
  const genres = (m.genres || []).map(g => g.toLowerCase());
  return genres.some(g => /adult|erotic/i.test(g));
}

// Filipino/Tagalog content (Vivamax-style mature dramas). Their metadata is
// often blank — genre "Drama", no country — so the genre-based adult filter
// can't see them and English marker words never appear in native titles.
// Detect Tagalog grammar instead: ang / ng / mga and distinctive nouns.
function isFilipino(m) {
  if (!m) return false;
  const title = String(m.title || '');
  const country = String(m.countryName || '');
  if (/philippines|filipino|tagalog/i.test(country)) return true;
  // Title only. A US or Indian film whose synopsis happens to mention the
  // Philippines is not Filipino content ("The Academy" was being dropped
  // because its description names a South African sailor).
  if (/(philippines|filipino|tagalog|pinoy|vivaone|vivamax|teleserye)/i.test(title)) return true;
  if (filipinoTitleScore(title) > 0) return true;
  return false;
}

function isBengali(m) {
  if (!m) return false;
  const title = String(m.title || '');
  const country = String(m.countryName || '');
  const genres = (m.genres || []).map(g => (typeof g === 'string' ? g : g.name || '')).join(' ');
  // 1. Explicit Bengali / Bangla words in title or genres. Descriptions are
  // ignored — a Hindi film with a Bengali character must stay.
  if (/\b(bengali|bangla)\b/i.test(title) || /\b(bengali|bangla)\b/i.test(genres)) return true;
  // 2. Unicode Bengali script (U+0980 to U+09FF)
  if (/[\u0980-\u09FF]/.test(title)) return true;
  // 3. Country of origin Bangladesh
  if (/bangladesh/i.test(country)) return true;
  return false;
}

function isUrdu(m) {
  if (!m) return false;
  const title = String(m.title || '');
  const country = String(m.countryName || '');
  const genres = (m.genres || []).map(g => (typeof g === 'string' ? g : g.name || '')).join(' ');
  // 1. Explicit Urdu tags in title or genres (not descriptions)
  if (/\burdu\b/i.test(title) || /\burdu\b/i.test(genres)) return true;
  // 2. Country of origin Pakistan (unless Indian release like The Greatest Rivalry)
  if (/pakistan/i.test(country) && !/india/i.test(title)) return true;
  // 3. Audio versions tagged as Urdu
  return false;
}

function isNigerian(m) {
  if (!m) return false;
  const country = String(m.countryName || m.country || '').toLowerCase();
  if (country.includes('nigeria') || country === 'ng' || country === 'nga' || country.includes('ghana') ||
      country.includes('ivory coast') || country.includes("côte d'ivoire") || country.includes('congo') || country.includes('cameroon') ||
      country.includes('south africa') || country === 'za' || country === 'zaf' ||
      country.includes('kenya') || country.includes('tanzania') || country.includes('uganda') ||
      country.includes('zambia') || country.includes('zimbabwe') || country.includes('senegal') ||
      country.includes('ethiopia') || country.includes('mozambique') || country.includes('botswana') ||
      country.includes('namibia') || country.includes('rwanda') || country.includes('somalia')) return true;
  if (country.includes('indonesia') || country === 'id' || country === 'idn') return true;
  if (country.includes('philippines') || country.includes('filipino') || country.includes('tagalog') || country === 'ph' || country === 'phl') return true;

  const title = String(m.title || '').toLowerCase();
  const genres = (m.genres || []).map(g => (typeof g === 'string' ? g : g.name || '')).join(' ').toLowerCase();
  // Title and genre only. Descriptions mention Punjabi characters, South
  // African locations and Nigerian settings in ordinary US/Indian films —
  // matching those words dropped Fukrey, Singh Is King and Scrapper.
  const allText = `${title} ${genres}`;

  if (/\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood|african movie|bongo movie|south african|kenyan|tanzanian)\b/.test(allText)) return true;
  if (/\b(indonesia|indonesian|bahasa|sinetron)\b/.test(allText)) return true;
  if (nigerianTitleScore(title) > 0) return true;
  if (/\b(philippines|filipino|tagalog|pinoy|vivaone|vivamax|teleserye|calapan)\b/.test(allText)) return true;

  // Punjabi / Marathi titles. A Punjabi DUB on a Hindi blockbuster must never
  // remove the film itself, so the tag is read from the title/genres only.
  if (/\b(punjabi|pollywood|marathi)\b/.test(allText)) return true;
  if (/[\u0A00-\u0A7F]/.test(title)) return true;

  return false;
}
const isExcludedForeign = isNigerian;

/**
 * Anime-tagged rows and Japanese/Chinese anime franchises are filtered out —
 * the user requested removing anime while preserving western & family animation
 * (Disney, Pixar, Marvel, DC, Arcane, Rick and Morty, Indian animation like Hanuman, etc.).
 */
const ANIME_FRANCHISE_REGEX = new RegExp([
  '\\banime\\b', '\\bmanga\\b', '\\bisekai\\b', '\\bdonghua\\b',
  'akame ga kill', '\\bjojo\\b', 'naruto', 'boruto', 'one piece', 'dragon ball',
  'demon slayer', 'kimetsu', 'jujutsu', 'attack on titan', 'shingeki',
  '\\bbleach\\b', 'death note', 'hero academia', 'hunter x hunter', 'tokyo ghoul',
  'chainsaw man', 'tokyo revengers', 'fullmetal', 'haikyu', 'gintama',
  'evangelion', 'code geass', 'fate/zero', 'fate/stay', 'black clover',
  'fairy tail', 'steins;gate', 'vinland saga', 'spy x family', 'mob psycho',
  're:zero', 'bungo stray dogs', 'dr. stone', 'blue lock',
  'hell\'s paradise', 'kaiju no. 8', 'frieren', 'dandadan', 'lookism',
  'wind breaker', 'solo leveling', 'one punch man', 'sword art online',
  'berserk', 'inuyasha', 'yu yu hakusho', 'gundam',
  'sailor moon', 'digimon', 'pokemon', 'yu-gi-oh', 'beyblade',
  'martial peak', 'battle through the heavens', 'a mortal\'s journey',
  'dragon prince yuan', 'world of immortals', 'swallowed star',
  'perfect world', 'soul land', 'tales of demons', 'legend of xianwu',
  'slay the gods', 'god of ten thousand', 'qin\'s moon', 'tales of herding',
  'demon\'s ascension', 'my journey in an alternate world', 'honey lemon soda',
  'i parry everything', 'to be hero x', 'seduced by my best friend',
  'girls bravo', 'tokimeki tonight', 'yamada-kun', 'aki sora',
  'kill blue', 'caged character', 'false memory', 'fog hill of five elements',
  'smile down the runway', 'lord of the mysteries', 'lord of mysteries',
  'aotu', 'scissor seven', 'rpg densetsu'
].join('|'), 'i');

// Unambiguous animation franchises matched on TITLE ALONE — scraped entries
// often arrive with empty genre fields, so the genre gate can't catch them.
const ANIME_TITLE_ONLY_REGEX = new RegExp([
  'doraemon', 'doremon', 'shin chan', 'crayon shin', 'detective conan',
  'case closed', 'ben 10', 'tom and jerry', 'scooby-doo', 'scooby doo',
  'oggy', 'motu patlu', 'chhota bheem', 'grizzy', 'baby shark',
  'peppa pig', 'mr. bean animated', 'bananas in pyjamas', 'shinchan',
  'avatar: the last airbender', 'avatar the last airbender', 'the legend of korra',
  'paramavatar', 'tenali raman'
].join('|'), 'i');

function isAnime(m) {
  const genres = (m.genres || m.genre || []).map(g => (typeof g === 'string' ? g : g.name || '').toLowerCase());
  const isAnim = genres.includes('animation');
  const title = String(m.title || '');
  const country = String(m.countryName || '');

  // The owner never watches animation content (western or anime) — purge all
  if (isAnim) return true;

  // 0. Unambiguous animation franchises by title alone (genre data is often missing)
  if (ANIME_TITLE_ONLY_REGEX.test(title)) return true;

  // 1. Explicit genre anime
  if (genres.some(g => /\banime\b/i.test(g))) return true;

  // 2. Animated title matching anime/donghua keywords
  if (isAnim && ANIME_FRANCHISE_REGEX.test(title)) return true;

  // 3. Animation from Japan
  if (isAnim && (country === 'Japan' || /japan/i.test(country))) return true;

  // 4. Standalone franchise match even if genre list missed animation tag
  if (['naruto', 'one piece', 'dragon ball', 'demon slayer', 'jujutsu kaisen', 'attack on titan', 'solo leveling', 'akame ga kill'].some(k => new RegExp('\\b' + k + '\\b', 'i').test(title))) {
    return true;
  }

  return false;
}

function parseAudioLabel(title) {
  const m = String(title).match(/[[(]([^\])]+)[\])]/);
  if (m) {
    const raw = m[1].trim().toLowerCase();
    const base = raw.replace(/\s+(?:dub(?:bed)?|sub(?:bed)?|cam(?:rip)?|hd|ts|version|audio)$/i, '');
    return AUDIO_LANGS[raw] || AUDIO_LANGS[base] || null;
  }
  const tail = TRAILING_LANG_RE.exec(String(title));
  if (tail) return AUDIO_LANGS[tail[1].toLowerCase()] || null;
  return null;
}

function normalizeDubKey(title) {
  let t = String(title || '');
  // Drop only bracketed LANGUAGE, EDITION or QUALITY tags; keep subtitles,
  // years and other distinguishing text so different films/sequels don't
  // collapse. "[Version française]" is an edition of the same film, not a
  // different title; combined tags like "[Hindi CAM]" / "[Arabic sub]" /
  // "[Gujarati]" / "[SpanishLatam]" also collapse with the host row.
  t = t.replace(/[[(]([^\]\)]{1,36})[\])]/g, (full, inner) => {
    const w = String(inner).trim();
    const isLang = /^(english|hindi|tamil|telugu|malayalam|kannada|bengali|bangla|gujarati|gujurati|oriya|odia|assamese|bhojpuri|punjabi|marathi|japanese|korean|mandarin|chinese|cantonese|spanish|spanishlatam|latam|esla|ptbr|french|german|italian|turkish|russian|arabic|portuguese|ukrainian|kurdish|filipino|tagalog|indonesian|vietnamese|thai|malay|malaysia|persian|farsi|urdu|dutch|polish|original|dual|dual audio)(?:\s+(?:dub(?:bed)?|sub(?:bed)?|cam(?:rip)?|hd|ts|version|audio))?$/i.test(w);
    if (isLang || EDITION_TAG_RE.test(w) || QUALITY_RE.test(w) || /^(full movie|full episode|full episodes|full series|complete series|movie|web series|tv series)$/i.test(w)) return ' ';
    return full;
  });
  // Trailing language word (no brackets).
  t = t.replace(/\s*[-–]?\s*\b(english|hindi|tamil|telugu|malayalam|kannada|bengali|gujarati|gujurati|oriya|odia|assamese|bhojpuri|punjabi|marathi|japanese|korean|mandarin|chinese|cantonese|spanish|spanishlatam|french|german|italian|turkish|russian|arabic|portuguese|ukrainian|kurdish|filipino|tagalog|indonesian|vietnamese|thai|malay|malaysia|persian|farsi|urdu|dutch|polish)\s*(dubbed|dub|subbed|sub)?\s*$/i, '');
  t = t.replace(/\s*[-–]?\s*version\s+fran[çc]aise\s*$/i, '');
  return t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function mergeDubVersions(list) {
  const groups = new Map();
  for (const m of list) {
    const base = normalizeDubKey(m.title);
    if (!base) continue;
    const key = `${m.subjectType}|${base}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }

  const yearOf = (m) => {
    const y = parseInt(m.year, 10);
    if (!isNaN(y) && y > 1900) return y;
    const r = m.releaseDate ? parseInt(String(m.releaseDate).slice(0, 4), 10) : NaN;
    return !isNaN(r) && r > 1900 ? r : 0;
  };

  const dropped = new Set();
  for (const members of groups.values()) {
    if (members.length < 2) continue;

    // Cluster by release year so a same-titled film from another year (or
    // sequel/dub of another era) can't block or hijack the merge.
    const buckets = new Map();
    for (const m of members) {
      const y = yearOf(m);
      const k = y > 1900 ? y : 'unknown';
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(m);
    }
    const years = [...buckets.keys()].filter(k => k !== 'unknown').sort((a, b) => a - b);
    const used = new Set();
    const clusters = [];
    for (const y of years) {
      if (used.has(y)) continue;
      const cl = [...buckets.get(y)];
      used.add(y);
      for (const y2 of years) {
        if (used.has(y2) || Math.abs(y2 - y) > 1) continue;
        cl.push(...buckets.get(y2));
        used.add(y2);
      }
      clusters.push(cl);
    }
    // Unknown-year rows are unsafe to collapse by title alone: two unrelated
    // works can share a name. Only merge an unknown-year cluster when every
    // member explicitly identifies a distinct audio language in its title.
    if (buckets.has('unknown')) {
      const unknown = buckets.get('unknown');
      const labeled = unknown.length > 1 && unknown.every(m => parseAudioLabel(m.title));
      if (labeled) clusters.push(unknown);
    }

    for (const cluster of clusters) {
      if (cluster.length < 2) continue;

      const primary =
        cluster.find(m => !parseAudioLabel(m.title)) ||
        cluster.find(m => Array.isArray(m.audioVersions) && m.audioVersions.length) ||
        cluster[0];

      const primaryYear = yearOf(primary);
      const kin = cluster.filter(m => {
        const y = yearOf(m);
        return !primaryYear || !y || Math.abs(y - primaryYear) <= 1;
      });
      if (kin.length < 2) continue;

      const versions = [];
      const addEdition = (lang, subjectId, detailPath, title) => {
        if (versions.some(v => v.language === lang)) return;
        versions.push({ language: lang, subjectId, detailPath, title });
      };
      // Preserve any editions already merged into the primary.
      if (Array.isArray(primary.audioVersions)) {
        for (const v of primary.audioVersions) addEdition(v.language, v.subjectId, v.detailPath, v.title);
      }
      for (const m of kin) {
        const lang = m.corner && AUDIO_LANGS[m.corner.toLowerCase()]
          ? AUDIO_LANGS[m.corner.toLowerCase()]
          : (parseAudioLabel(m.title) || 'Original');
        addEdition(lang, m.subjectId, m.detailPath, m.title);
      }
      for (const m of cluster) {
        if (kin.includes(m)) continue;
        const l = m.corner && AUDIO_LANGS[m.corner.toLowerCase()] ? AUDIO_LANGS[m.corner.toLowerCase()] : null;
        if (l && !versions.some(v => v.language === l)) addEdition(l, m.subjectId, m.detailPath, m.title);
      }

      for (const m of cluster) if (m !== primary && kin.includes(m)) dropped.add(m.id);
      if (versions.length > 1) primary.audioVersions = versions;
    }
  }

  return list.filter(m => !dropped.has(m.id));
}

async function buildCatalog() {
  const now = Date.now();
  const movies = [];
  const seen = new Set();
  const previousCount = Array.isArray(inMemoryCache?.movies) ? inMemoryCache.movies.length : 0;

  const origin = await siteOrigin().catch(() => CATALOG_HOST);

  let pageFailures = 0;
  for (const section of [
    { channelId: 1, subjectType: 1, maxPages: 170, label: 'Movies' },
    { channelId: 2, subjectType: 2, maxPages: 170, label: 'TV Series' }
  ]) {
    for (let page = 1; page <= section.maxPages; page++) {
      let items = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const body = await bffFetch(`${origin}/wefeed-h5api-bff/subject/filter`, {
            method: 'post',
            body: JSON.stringify({ page, perPage: PAGE_SIZE, channelId: section.channelId })
          });
          items = (body && body.data && body.data.items) || [];
          break;
        } catch (e) {
          if (attempt === 2) console.warn(`[MovieBox] Page ${page} (${section.label}) attempt ${attempt + 1} failed:`, e.message);
          await new Promise(r => setTimeout(r, 600 * (attempt + 1)));
        }
      }

      if (!items) {
        pageFailures++;
        continue;
      }

      if (!items.length) {
        console.log(`[MovieBox] ${section.label} listing exhausted at page ${page}.`);
        break;
      }

      for (const it of items) {
        const m = mapItem(it);
        if (m && m.subjectType === section.subjectType && !seen.has(m.subjectId) && !isAudiobook(m) && !isAnime(m) && !isAdult(m) && !isBengali(m) && !isUrdu(m) && !isNigerian(m) && !isFilipino(m)) {
          seen.add(m.subjectId);
          movies.push(m);
        }
      }

      if (page % 10 === 0 || page === section.maxPages) {
        console.log(`[MovieBox] ${section.label} page ${page}/${section.maxPages}: accumulated ${movies.length} titles...`);
      }
    }
  }

  if (!movies.length) {
    return false;
  }

  if (pageFailures >= 35) {
    console.warn(`[MovieBox] Rejected catalog rebuild: ${pageFailures} page failure(s). Keeping existing catalog.`);
    return false;
  }

  const merged = mergeDubVersions(movies);
  const MUSIC_RE = /playlist|\bdj\b|\bmix\b|songs|jukebox|\bfm\b|radio|lyric|love songs|soundtrack|score\b|\bcover\b|reacts|podcast/i;
  const movieScore = (m) =>
    (m.duration >= 2400 ? 4 : m.duration >= 900 ? 2 : 0) +
    (!MUSIC_RE.test(m.title) ? 3 : 0) +
    (m.hasResource ? 1 : 0);

  const sorted = sortCatalogByRecency(merged);

  if (previousCount >= 500 && sorted.length < previousCount * 0.6) {
    console.warn(`[MovieBox] Rejected partial catalog rebuild (${sorted.length} vs ${previousCount} cached titles). Keeping existing catalog.`);
    return false;
  }

  const hasPoster = (m) => Boolean(m.posterUrl);
  const categories = {
    trending: sorted.filter(m => hasPoster(m) && !MUSIC_RE.test(m.title) && m.duration >= 1800).slice(0, 36),
    action: sorted.filter(m => m.genres.some(g => /action|adventure|crime/i.test(g))).slice(0, 24),
    drama: sorted.filter(m => m.genres.some(g => /drama|romance|thriller/i.test(g))).slice(0, 24),
    comedy: sorted.filter(m => m.genres.some(g => /comedy|animation/i.test(g))).slice(0, 24),
    series: sorted.filter(m => m.subjectType === 2).slice(0, 24),
    topRated: sorted.filter(hasPoster).sort((a, b) => parseFloat(b.rating) - parseFloat(a.rating)).slice(0, 24)
  };

  const banners = categories.trending.slice(0, 6).map(m => ({
    title: m.title,
    image: m.poster,
    movieId: m.id,
    subjectId: m.subjectId,
    description: m.description,
    rating: m.rating,
    year: m.year
  }));

  inMemoryCache = {
    source: origin,
    fetchedAt: new Date().toISOString(),
    total: sorted.length,
    banners,
    categories,
    movies: sorted
  };
  lastFetchTime = now;

  if (persistCatalog({ reason: 'full-rebuild' })) {
    console.log(`[MovieBox] Cached ${sorted.length} movies to ${CACHE_FILE}`);
  } else {
    console.warn('[MovieBox] Full rebuild kept in memory; cache write was refused.');
  }

  return true;
}

// ---- O(1) title lookup ------------------------------------------------------
// Every poster, backdrop, detail and stream request resolves its id through
// here, and a home page asks for sixty-odd of them. The linear scan this
// replaces ran up to five string comparisons (one with a regex) over each of
// 65k rows on the event loop for every lookup — seconds of blocking per page
// view, and far longer whenever the heap had been paged out.
// The index describes one movies array and is rebuilt when that array is
// replaced (every catalog sync installs a new one; rows are never added to or
// removed from an existing array in place).
let itemIndex = null;
let itemIndexFor = null;

function indexForMovies(movies) {
  if (itemIndex && itemIndexFor === movies) return itemIndex;
  // Positions, not rows: when an id form is ambiguous the row earliest in
  // catalog order wins, exactly as the scan's Array.find did.
  const any = new Map();     // id, subjectId, detailPath
  const ids = new Map();     // id, subjectId
  const put = (map, key, position) => {
    if (key === undefined || key === null || key === '') return;
    const text = String(key);
    if (!map.has(text)) map.set(text, position);
  };
  for (let i = 0; i < movies.length; i++) {
    const m = movies[i];
    if (!m) continue;
    put(ids, m.id, i);
    put(ids, m.subjectId, i);
    put(any, m.id, i);
    put(any, m.subjectId, i);
    put(any, m.detailPath, i);
  }
  itemIndex = { any, ids };
  itemIndexFor = movies;
  return itemIndex;
}

// Same row the old linear scan returned for the same id, or null.
function findItemById(catalog, id) {
  const movies = Array.isArray(catalog && catalog.movies) ? catalog.movies : null;
  if (!movies || !movies.length) return null;
  const rawId = String(id === undefined || id === null ? '' : id);
  if (!rawId) return null;
  const index = indexForMovies(movies);
  const cleanId = rawId.replace(/^mb_/, '');
  let best = -1;
  const take = (map, key) => {
    const position = map.get(key);
    if (position !== undefined && (best < 0 || position < best)) best = position;
  };
  take(index.any, rawId);
  take(index.ids, cleanId);
  take(index.ids, 'mb_' + cleanId);
  return best < 0 ? null : movies[best];
}

async function findMovieBoxItem(id) {
  const catalog = await fetchMovieBoxCatalog();
  return { movie: findItemById(catalog, id) };
}

let editionIndex = null;
let editionIndexFor = null;

function editionIndexForMovies(movies) {
  if (editionIndex && editionIndexFor === movies) return editionIndex;
  const map = new Map();
  for (let i = 0; i < movies.length; i++) {
    const m = movies[i];
    if (!m || !Array.isArray(m.audioVersions)) continue;
    for (let j = 0; j < m.audioVersions.length; j++) {
      const av = m.audioVersions[j];
      const sid = av && av.subjectId ? String(av.subjectId).replace(/^mb_/, '') : '';
      if (sid && !map.has(sid)) map.set(sid, i);
    }
  }
  editionIndex = map;
  editionIndexFor = movies;
  return map;
}

function findItemWithEditionFallback(catalog, id) {
  const direct = findItemById(catalog, id);
  if (direct) return { movie: direct, preferredAudioSubjectId: null };
  const movies = Array.isArray(catalog && catalog.movies) ? catalog.movies : null;
  const cleanId = String(id === undefined || id === null ? '' : id).replace(/^mb_/, '').trim();
  if (!movies || !movies.length || !cleanId) return { movie: null, preferredAudioSubjectId: null };
  const edMap = editionIndexForMovies(movies);
  const pos = edMap.get(cleanId);
  if (pos !== undefined && movies[pos]) {
    return { movie: movies[pos], preferredAudioSubjectId: cleanId };
  }
  return { movie: null, preferredAudioSubjectId: null };
}

function buildDubEditions(dubs, skipSubjectId) {
  if (!Array.isArray(dubs)) return [];
  const skip = skipSubjectId ? String(skipSubjectId) : '';
  const editions = [];
  const seen = new Set(skip ? [skip] : []);
  for (const dub of dubs) {
    const sid = String((dub && dub.subjectId) || '');
    if (!sid || seen.has(sid) || !dub.detailPath) continue;
    seen.add(sid);
    const code = String(dub.lanCode || '').toLowerCase();
    const langName = DUB_CODE_LANGS[code]
      || AUDIO_LANGS[code]
      || (dub.lanName ? String(dub.lanName).replace(/\s+(dub|audio)$/i, '').trim() : '')
      || 'Original';
    editions.push({ subjectId: sid, language: langName, detailPath: dub.detailPath });
  }
  return editions;
}

async function findMovieBoxItemWithEditions(id) {
  const catalog = await fetchMovieBoxCatalog();
  const hit = findItemWithEditionFallback(catalog, id);
  if (hit.movie) {
    if (!hit.movie.dubsEnriched || (!hit.movie.originalLanguage && !hit.movie.originalLanguageChecked)) {
      await enrichCardEditions(hit.movie);
    }
    return hit;
  }

  const cleanId = String(id === undefined || id === null ? '' : id).replace(/^mb_/, '').trim();
  if (!/^\d+$/.test(cleanId)) return { movie: null, preferredAudioSubjectId: null };

  try {
    const detail = await Promise.race([
      bffFetch(`https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(cleanId)}`).catch(() => null),
      new Promise(resolve => setTimeout(() => resolve(null), 3500))
    ]);
    const subj = detail && detail.data && detail.data.subject;
    if (!subj || !subj.title) return { movie: null, preferredAudioSubjectId: null };
    const dubs = Array.isArray(subj.dubs) ? subj.dubs : [];

    for (const d of dubs) {
      const sid = d && d.subjectId ? String(d.subjectId) : '';
      if (!sid) continue;
      const aliasHit = findItemWithEditionFallback(catalog, sid);
      if (aliasHit.movie) {
        if (!isAllowedCatalogItem(aliasHit.movie)) return { movie: null, preferredAudioSubjectId: null };
        const host = aliasHit.movie;
        const fresh = buildDubEditions(dubs, null);
        if (fresh.length) {
          const existing = host.audioVersions || [];
          const known = new Set(existing.map(a => String(a && a.subjectId)));
          const additions = fresh.filter(e => !known.has(e.subjectId));
          if (additions.length) host.audioVersions = [...existing, ...additions];
        }
        stampOriginalLanguage(host, dubs);
        host.originalLanguageChecked = true;
        host.dubsEnriched = true;
        return { movie: host, preferredAudioSubjectId: cleanId };
      }
    }

    const mapped = mapItem(subj);
    if (!mapped || !isAllowedCatalogItem(mapped)) return { movie: null, preferredAudioSubjectId: null };
    stampOriginalLanguage(mapped, dubs);
    mapped.originalLanguageChecked = true;
    const editions = buildDubEditions(dubs, null);
    if (editions.length > 1) mapped.audioVersions = editions;
    mapped.dubsEnriched = true;
    if (!isAllowedCatalogItem(mapped)) return { movie: null, preferredAudioSubjectId: null };
    return { movie: mapped, preferredAudioSubjectId: cleanId };
  } catch (e) {
    return { movie: null, preferredAudioSubjectId: null };
  }
}

function getMovieBoxCatalogSnapshot() {
  return Array.isArray(inMemoryCache?.movies) ? inMemoryCache.movies : null;
}

// Tiny payload the apps poll to detect genuinely new releases before pulling
// the (multi-megabyte) catalog again.
function getMovieBoxCatalogMeta() {
  return {
    total: Array.isArray(inMemoryCache?.movies) ? inMemoryCache.movies.length : 0,
    fetchedAt: inMemoryCache?.fetchedAt || null
  };
}

const seriesResourceCache = new Map();

async function fetchSeriesSeasons(detailPathOrSubjectId) {
  const raw = String(detailPathOrSubjectId || '').trim();
  if (!raw) return [];
  const cached = seriesResourceCache.get(raw);
  if (cached && (Date.now() - cached.fetchedAt) < 30 * 60 * 1000) return cached.seasons;

  const cleanSubjectId = raw.replace(/^mb_/, '');
  const isSubjectId = /^\d+$/.test(cleanSubjectId);
  const detailUrl = isSubjectId
    ? `https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(cleanSubjectId)}`
    : `https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(raw)}`;

  let body = null;
  try {
    body = await bffFetch(detailUrl);
  } catch (e) {
    // If detailPath failed, try subjectId fallback if possible
    if (!isSubjectId && cleanSubjectId && /^\d+$/.test(cleanSubjectId)) {
      try {
        body = await bffFetch(`https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(cleanSubjectId)}`);
      } catch (e2) {}
    }
  }

  const res = (body && body.data && body.data.resource) || {};
  const seasons = Array.isArray(res.seasons) ? res.seasons.filter(s => s && s.maxEp > 0) : [];
  seriesResourceCache.set(raw, { seasons, fetchedAt: Date.now() });
  return seasons;
}

async function resolveMovieBoxStream(subjectId, detailPath, se = null, ep = null, wantRes = null) {
  const __t0 = Date.now();
  const __log = (m) => console.log(`[StreamTiming] +${Date.now() - __t0}ms ${m}`);
  const cleanSubId = String(subjectId || '').replace(/^mb_/, '');
  __log(`start ${cleanSubId}`);
  let isEpisode = se != null && ep != null && Number(se) > 0 && Number(ep) > 0;
  const resTag = ['360', '480', '720', '1080'].includes(String(wantRes)) ? String(wantRes) : null;
  const makeCacheKey = () => `${isEpisode ? `${cleanSubId}:${se}:${ep}` : cleanSubId}${resTag ? `@${resTag}` : ''}`;

  // Check stream cache FIRST — before any network calls. Previously movies
  // always hit /detail?subjectId= because isEpisode is false, stalling every
  // seek, range retry and quality-switch lookup by 200-1500ms.
  const initialKey = makeCacheKey();
  const initialCached = streamCache.get(initialKey);
  if (initialCached && initialCached.expiresAt > Date.now()) {
    __log(`cache hit ${initialKey}`);
    return initialCached;
  }
  const initialFailedAt = streamFailAt.get(initialKey);
  if (initialFailedAt && Date.now() - initialFailedAt < STREAM_FAIL_TTL_MS) {
    throw new Error('This title has no playable stream (checked recently)');
  }

  // Only look up /detail when detailPath is missing (caller doesn't have the
  // slug yet). For known titles, go straight to subject/play; if a movie id
  // unexpectedly turns out to be a series with no resources at se=0/ep=0, we
  // check /detail as a fallback after play returns empty.
  if (!detailPath && cleanSubId) {
    try {
      const info = await bffFetch(`https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(cleanSubId)}`);
      if (info && info.data && info.data.subject) {
        if (!detailPath && info.data.subject.detailPath) {
          detailPath = info.data.subject.detailPath;
        }
        if (!isEpisode && info.data.subject.subjectType === 2) {
          se = 1;
          ep = 1;
          isEpisode = true;
        }
      }
      __log('detail(subjectId) done');
    } catch (e) { __log('detail(subjectId) FAILED: ' + e.message); }
  }

  const cacheKey = makeCacheKey();
  if (cacheKey !== initialKey) {
    const cached = streamCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      __log(`cache hit ${cacheKey}`);
      return cached;
    }
    const failedAt = streamFailAt.get(cacheKey);
    if (failedAt && Date.now() - failedAt < STREAM_FAIL_TTL_MS) {
      throw new Error('This title has no playable stream (checked recently)');
    }
  }
  if (!detailPath) {
    streamFailAt.set(cacheKey, Date.now());
    throw new Error('No detail path for this title');
  }

  const playHosts = [PLAY_HOST, 'https://moviebox.ac', 'https://moviebox.ph', 'https://hifimove.io'];

  const racePlayHosts = async (useSe, useEp, episodeMode) => {
    const controllers = playHosts.map(() => new AbortController());
    const timers = controllers.map((c) => setTimeout(() => { try { c.abort(); } catch {} }, 12000));
    const attempts = playHosts.map(async (host, idx) => {
      const playUrl = `${host}/wefeed-h5api-bff/subject/play` +
        `?subjectId=${encodeURIComponent(cleanSubId)}&se=${episodeMode ? useSe : 0}&ep=${episodeMode ? useEp : 0}` +
        `&seep=all&detailPath=${encodeURIComponent(detailPath)}` +
        `&streamSignType=1&supportCodecs%5Bh264%5D=1`;
      const referer = episodeMode
        ? `${host}/spa/videoPlayPage/series/${detailPath}?id=${cleanSubId}&se=${useSe}&ep=${useEp}`
        : `${host}/spa/videoPlayPage/movies/${detailPath}?id=${cleanSubId}`;
      try {
        const body = await bffFetch(playUrl, { headers: { Referer: referer }, signal: controllers[idx].signal }, host);
        const realStreams = Array.isArray(body?.data?.streams)
          ? body.data.streams.filter((s) => !isDecoyNoticeStream(s))
          : [];
        if (realStreams.length) {
          body.data.streams = realStreams;
          return { host, body, idx };
        }
        if (Array.isArray(body?.data?.streams) && body.data.streams.length) {
          throw new Error('Upstream returned legacy notice video instead of movie stream');
        }
        throw Object.assign(new Error(body?.data?.vipLocked ? 'Stream is VIP locked' : 'No stream resource for this title'), {
          _emptyBody: body,
          _noResource: true
        });
      } finally {
        clearTimeout(timers[idx]);
      }
    });

    try {
      // Return as soon as the FASTEST healthy mirror delivers playable streams
      // instead of waiting for the slowest mirror (which previously stalled play
      // start by 1-10s per movie). Abort the slower mirrors right away.
      const winner = await Promise.any(attempts);
      controllers.forEach((c, i) => {
        clearTimeout(timers[i]);
        if (i !== winner.idx) { try { c.abort(); } catch {} }
      });
      __log(`play winner=${winner.host} streams=${winner.body.data.streams.length}`);
      return { body: winner.body, error: null };
    } catch (aggErr) {
      timers.forEach(t => clearTimeout(t));
      const errors = Array.isArray(aggErr?.errors) ? aggErr.errors : [aggErr];
      const withBody = errors.find(e => e && e._emptyBody);
      const decoyErr = errors.find(e => e && /legacy notice video/i.test(String(e.message || '')));
      __log(`play hosts failed (${errors.length})`);
      if (withBody) return { body: withBody._emptyBody, error: null };
      return { body: null, error: decoyErr || errors[0] || new Error('Stream request failed') };
    }
  };

  let { body, error: playError } = await racePlayHosts(se, ep, isEpisode);

  // If MovieBox rotated an anti-scraper header and returned the legacy notice
  // decoy, pull the live SPA header map once and retry before failing.
  if (!body && playError && /legacy notice video/i.test(String(playError.message || ''))) {
    const refreshed = await refreshDynamicPlayHeaders(detailPath, cleanSubId);
    if (refreshed) {
      ({ body, error: playError } = await racePlayHosts(se, ep, isEpisode));
    }
  }

  // If a movie returned no resource when called without se/ep, verify once
  // against /detail whether it is actually a series and retry S1E1.
  if (!isEpisode && (!body?.data?.streams?.length)) {
    try {
      const info = await bffFetch(`https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(cleanSubId)}`);
      if (info?.data?.subject?.subjectType === 2) {
        const seasons = Array.isArray(info?.data?.resource?.seasons)
          ? info.data.resource.seasons.filter(s => s && s.maxEp > 0)
          : [];
        se = seasons.length ? seasons[0].se : 1;
        ep = 1;
        isEpisode = true;
        __log(`detected series fallback -> S${se}E${ep}`);
        const retry = await racePlayHosts(se, ep, true);
        body = retry.body;
        playError = retry.error;
      }
    } catch (e) { __log('series check FAILED: ' + e.message); }
  }

  if (!body) {
    streamFailAt.set(cacheKey, Date.now());
    throw playError || new Error('Stream request failed');
  }
  const data = body && body.data;
  const streams = (data && data.streams) || [];

  if (!data || !data.hasResource || !streams.length) {
    streamFailAt.set(cacheKey, Date.now());
    throw new Error(data && data.vipLocked ? 'Stream is VIP locked' : 'No stream resource for this title');
  }

  const byRes = (r) => streams.find(s => String(s.resolutions) === r && s.url);
  let picked = null;
  if (resTag) {
    const ladder = ['1080', '720', '480', '360'];
    const idx = ladder.indexOf(resTag);
    for (let i = idx; i < ladder.length; i++) {
      picked = byRes(ladder[i]);
      if (picked) break;
    }
    if (!picked) {
      for (let i = idx - 1; i >= 0; i--) {
        picked = byRes(ladder[i]);
        if (picked) break;
      }
    }
  }
  if (!picked) {
    picked = byRes('720') || byRes('1080') || byRes('480') || streams[0];
  }

  const entry = {
    url: picked.url,
    streamUrl: picked.url,
    resolution: picked.resolutions,
    format: picked.format,
    availableResolutions: streams.map(s => s.resolutions).filter(Boolean),
    expiresAt: Date.now() + STREAM_CACHE_TTL_MS
  };
  streamCache.set(cacheKey, entry);
  if (makeCacheKey() !== cacheKey) streamCache.set(makeCacheKey(), entry);
  return entry;
}

function commonPrefixLength(a, b) {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

function withinOneEditDistance(a, b) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a.charCodeAt(i) === b.charCodeAt(j)) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else { i++; j++; }
    }
  }
  if (i < la || j < lb) edits++;
  return edits <= 1;
}

function searchWordMatchesToken(word, tok) {
  if (!word || !tok) return false;
  if (word === tok) return true;
  if (tok.length >= 3 && word.indexOf(tok) === 0) return true;
  if (tok.length >= 4 && word.indexOf(tok) >= 0) return true;
  if (tok.length >= 4 && word.length >= 4 && withinOneEditDistance(tok, word)) return true;
  if (tok.length >= 5 && word.length >= 5 && Math.abs(tok.length - word.length) <= 3) {
    const pfx = commonPrefixLength(tok, word);
    const minReq = Math.max(5, Math.ceil(Math.min(tok.length, word.length) * 0.65));
    if (pfx >= minReq) return true;
  }
  return false;
}

function markSearchItemSeen(item, seen) {
  if (!item) return;
  if (item.id) seen.add(String(item.id));
  if (item.subjectId) {
    const sid = String(item.subjectId).replace(/^mb_/, '');
    if (sid) { seen.add(sid); seen.add(`mb_${sid}`); }
  }
  if (Array.isArray(item.audioVersions)) {
    for (let i = 0; i < item.audioVersions.length; i++) {
      const av = item.audioVersions[i];
      const sid = av && av.subjectId ? String(av.subjectId).replace(/^mb_/, '') : '';
      if (sid) { seen.add(sid); seen.add(`mb_${sid}`); }
    }
  }
}

function resolveToCanonicalCatalogCard(item, catalog) {
  if (!item || !catalog) return item;
  const direct = findItemWithEditionFallback(catalog, item.subjectId || item.id);
  if (direct.movie && isAllowedCatalogItem(direct.movie)) return direct.movie;
  if (Array.isArray(item.audioVersions)) {
    for (let i = 0; i < item.audioVersions.length; i++) {
      const av = item.audioVersions[i];
      if (!av || !av.subjectId) continue;
      const alt = findItemWithEditionFallback(catalog, av.subjectId);
      if (alt.movie && isAllowedCatalogItem(alt.movie)) return alt.movie;
    }
  }
  return item;
}

async function searchMovieBox(keyword) {
  if (!keyword || !keyword.trim()) return [];
  const q = keyword.toLowerCase().trim();
  const qTokens = q.split(/[^a-z0-9]+/).filter(Boolean);
  const seen = new Set();
  const merged = [];
  const catalog = await fetchMovieBoxCatalog();

  // 1. Live MovieBox source search — query mzfi.me (PLAY_HOST) FIRST because
  // moviebox.ac returns empty/stripped search results for major titles like
  // Interstellar, Oppenheimer, KGF, and Srimanthudu. Bound wait to 4s so
  // search never stalls behind background harvests. Strictly filtered through
  // ALL 7 content-policy predicates + Animation block (Golden Rule 1).
  const fetchLiveSearch = async () => {
    const hosts = [PLAY_HOST, CATALOG_HOST];
    for (const host of hosts) {
      try {
        const body = await bffFetch(`${host}/wefeed-h5api-bff/subject/search`, {
          method: 'post',
          body: JSON.stringify({ keyword: keyword.trim(), page: 1, perPage: 40 })
        });
        const items = (body && body.data && (body.data.items || body.data.result)) || [];
        if (items.length) return items;
      } catch (e) {
        console.warn(`[MovieBox] API search error (${host}):`, e.message);
      }
    }
    return [];
  };

  try {
    const items = await Promise.race([
      fetchLiveSearch(),
      new Promise((resolve) => setTimeout(() => resolve([]), 4000))
    ]);
    const results = items
      .map(mapItem)
      .filter(m => m && [1, 2].includes(m.subjectType) && isAllowedCatalogItem(m));
    const liveMerged = [];
    for (const r of mergeDubVersions(results)) {
      const upgraded = resolveToCanonicalCatalogCard(r, catalog);
      const id = String((upgraded && (upgraded.subjectId || upgraded.id)) || '');
      if (id && !seen.has(id) && !seen.has(`mb_${id.replace(/^mb_/, '')}`)) {
        markSearchItemSeen(upgraded, seen);
        liveMerged.push(upgraded);
      }
    }
    // Enrich top uncached live hits (bounded 1.5s) so newly harvested live
    // titles carry complete audioVersions (e.g. Tamil dub) immediately.
    const toEnrich = liveMerged.filter(c => c && !c.dubsEnriched).slice(0, 4);
    if (toEnrich.length) {
      await Promise.race([
        Promise.all(toEnrich.map(c => enrichCardEditions(c).catch(() => c))),
        new Promise(resolve => setTimeout(resolve, 1500))
      ]);
      for (const c of toEnrich) markSearchItemSeen(c, seen);
    }
    merged.push(...liveMerged);
  } catch (e) {
    console.warn('[MovieBox] API search error:', e.message);
  }

  // 2. Also include matching rows from our clean 80k+ local catalog cache so
  // TV/clients find every allowed library title even when upstream misses it
  // or a spelling variant like "Aakasala oka tara" is queried.
  const canFuzzy = qTokens.length >= 2 || q.length >= 5;
  const localHits = [];
  const movies = catalog.movies || [];
  for (let i = 0; i < movies.length; i++) {
    const m = movies[i];
    if (!m || !isAllowedCatalogItem(m)) continue;
    const rawSid = String(m.subjectId || '').replace(/^mb_/, '');
    if ((m.id && seen.has(String(m.id))) || (rawSid && seen.has(rawSid))) continue;

    const titleLower = String(m.title || '').toLowerCase();
    let score = 0;
    if (titleLower === q) score = 100;
    else if (titleLower.indexOf(q) === 0) score = 85;
    else if (titleLower.indexOf(q) >= 0) score = 70;
    else if (
      (Array.isArray(m.genres) && m.genres.some(g => String(g).toLowerCase().indexOf(q) >= 0)) ||
      (m.year && String(m.year).indexOf(q) >= 0) ||
      (m.originalLanguage && String(m.originalLanguage).toLowerCase() === q)
    ) {
      score = 20;
    } else if (canFuzzy) {
      const cleanWords = titleLower.replace(/[\[\(][^\]\)]{1,32}[\]\)]/g, ' ').split(/[^a-z0-9]+/).filter(Boolean);
      const rawWords = titleLower.split(/[^a-z0-9]+/).filter(Boolean);
      const extraLangs = [];
      if (m.originalLanguage) extraLangs.push(String(m.originalLanguage).toLowerCase());
      if (Array.isArray(m.audioVersions)) {
        for (let k = 0; k < m.audioVersions.length; k++) {
          const l = m.audioVersions[k] && m.audioVersions[k].language;
          if (l) extraLangs.push(String(l).toLowerCase());
        }
      }
      if (qTokens.length === 1) {
        if (cleanWords.some(w => searchWordMatchesToken(w, qTokens[0]))) {
          score = 48;
        }
      } else {
        let matched = 0;
        let titleHits = 0;
        for (let t = 0; t < qTokens.length; t++) {
          const tok = qTokens[t];
          if (cleanWords.some(w => searchWordMatchesToken(w, tok)) || rawWords.some(w => w === tok)) {
            matched++;
            titleHits++;
          } else if (extraLangs.some(l => l === tok || (tok.length >= 4 && l.indexOf(tok) === 0))) {
            matched++;
          }
        }
        if (matched === qTokens.length && titleHits >= 1) {
          score = 55 + Math.round((titleHits / qTokens.length) * 20);
        }
      }
    }

    if (score > 0) {
      localHits.push({
        item: m,
        score,
        avLen: Array.isArray(m.audioVersions) ? m.audioVersions.length : 0,
        rating: parseFloat(m.rating) || 0
      });
    }
  }

  localHits.sort((a, b) => (b.score - a.score) || (b.avLen - a.avLen) || (b.rating - a.rating));
  let localAdded = 0;
  for (let i = 0; i < localHits.length && localAdded < 60; i++) {
    const m = localHits[i].item;
    const rawSid = String(m.subjectId || '').replace(/^mb_/, '');
    if ((m.id && seen.has(String(m.id))) || (rawSid && seen.has(rawSid))) continue;
    markSearchItemSeen(m, seen);
    merged.push(m);
    localAdded++;
  }
  return merged;
}

const cardEnrichAt = new Map();
const CARD_ENRICH_TTL_MS = 30 * 60 * 1000;
let editionSweepCursor = 0;

/** Background sweeper: pull the authoritative dubs list for cards that
 *  still have few known editions. Rotating cursor covers the whole catalog
 *  over successive syncs. */
async function enrichEditionSweep(maxCards = 400, budgetMs = 240000) {
  const all = inMemoryCache?.movies || [];
  if (!all.length) return 0;
  const t0 = Date.now();
  let idx = editionSweepCursor % all.length;
  let done = 0;
  let seriesDone = 0;
  while (done < maxCards && Date.now() - t0 < budgetMs) {
    const card = all[idx];
    // Also revisit cards enriched by an older sweep that never recorded the
    // ORIGINAL language. Without this, cards such as "Pushpaka Vimanam
    // [Malayalam]" (original Telugu) stay unstamped forever and drop out of
    // every language collection.
    if (card && (!card.dubsEnriched || (!card.originalLanguage && !card.originalLanguageChecked))) {
      await enrichCardEditions(card);
      done++;
      if (card.subjectType === 2) seriesDone++;
    }
    idx = (idx + 1) % all.length;
    if (idx === editionSweepCursor) break;
  }
  editionSweepCursor = idx;
  if (done) {
    console.log(`[MovieBox] Edition sweep: enriched ${done} card(s) (${seriesDone} series) from dubs lists`);
    // Persist immediately — the next sync's save would otherwise write a
    // pre-sweep snapshot and freshly discovered editions would be lost on
    // restart.
    try {
      if (inMemoryCache) {
        inMemoryCache.fetchedAt = new Date().toISOString();
        persistCatalog({ reason: 'edition-sweep' });
      }
    } catch (e) {}
  }
  return done;
}

/**
 * Record the film's ORIGINAL language on the card from the authoritative
 * dubs array. Dub editions of foreign films arrive as standalone catalog rows
 * ("Drones [Tamil][CAM]") — without this stamp they were classified by their
 * DUB language and polluted the language categories (an English film sitting
 * under "Tamil"). `dubs[].original === true` names the true original.
 */
function stampOriginalLanguage(card, dubs) {
  if (!card || !Array.isArray(dubs) || !dubs.length) return;
  const originalDub = dubs.find(d => d && d.original) || (dubs.length === 1 ? dubs[0] : null);
  if (!originalDub) return;
  const code = String(originalDub.lanCode || '').toLowerCase();
  let name = DUB_CODE_LANGS[code];
  if (!name) {
    const nm = String(originalDub.lanName || '').replace(/\s*(dub|audio)\s*$/i, '').trim();
    if (nm && !/^(original|dual(\s+audio)?|esla|ptbr)$/i.test(nm)) {
      name = nm.charAt(0).toUpperCase() + nm.slice(1);
    }
  }
  if (name && name !== 'Original' && name !== 'Dual Audio') {
    card.originalLanguage = name;
  }
}

/**
 * Discover a card's audio editions from the detail API's authoritative
 * `dubs` array (subjectId + language code + detailPath per edition).
 * This replaced the old search-based discovery after MovieBox started
 * rejecting the search endpoint with "invalid token" — the dubs array is
 * faster, complete and needs no search at all.
 */
async function enrichCardEditions(card) {
  // A card can carry 2 editions from sibling merges and still be missing
  // ten more — track enrichment with an explicit marker, never a count.
  // Cards stamped by an older sweep may be dubsEnriched but still have no
  // originalLanguage; revisit those once so genuine South titles recover
  // their language collection. originalLanguageChecked stops empty-source
  // cards from being retried forever.
  if (!card || !card.title) return card;
  const needsOriginStamp = !card.originalLanguage && !card.originalLanguageChecked;
  if (card.dubsEnriched && !needsOriginStamp) return card;
  const cleanSubId = String(card.subjectId || card.id || '').replace(/^mb_/, '');
  if (!cleanSubId) return card;

  const last = cardEnrichAt.get(card.id);
  if (last && (Date.now() - last) < CARD_ENRICH_TTL_MS) return card;
  cardEnrichAt.set(card.id, Date.now());

  try {
    // One detail fetch serves both paths: the race keeps playback under a
    // 4.5s ceiling, and the background attach adds the editions even when
    // the race is lost (a slow upstream must not lose the Tamil dub).
    const detailPromise = bffFetch(
      `https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(cleanSubId)}`
    ).catch(() => null);

    const attach = (detail) => {
      const dubs = detail?.data?.subject?.dubs;
      if (!Array.isArray(dubs)) return;            // network/parse failure — retry later
      stampOriginalLanguage(card, dubs);
      card.originalLanguageChecked = true;
      if (dubs.length <= 1) {                       // upstream has no other editions
        card.dubsEnriched = true;
        return;
      }
      const editions = [];
      const seen = new Set([cleanSubId]);
      for (const dub of dubs) {
        const sid = String(dub.subjectId || '');
        if (!sid || seen.has(sid) || !dub.detailPath) continue;
        seen.add(sid);
        const langName = AUDIO_LANGS[String(dub.lanCode || '').toLowerCase()]
          || (dub.lanName ? String(dub.lanName).replace(/\s+(dub|audio)$/i, '').trim() : '')
          || 'Original';
        editions.push({ subjectId: sid, language: langName, detailPath: dub.detailPath });
      }
      if (!editions.length) return;
      const existing = card.audioVersions || [];
      const known = new Set(existing.map(a => String(a.subjectId)).concat([cleanSubId]));
      const fresh = editions.filter(e => !known.has(e.subjectId));
      if (fresh.length) card.audioVersions = [...existing, ...fresh];
      card.dubsEnriched = true;
    };

    const backfill = (detail) => {
      const subj = detail?.data?.subject;
      if (!subj) return;
      // Real synopsis beats the generic fallback — improves search, the
      // details page and region checks (Yoruba/Nollywood tags live here).
      const realDesc = typeof subj.description === 'string' ? subj.description.trim() : '';
      const generic = !card.description || /^Watch .* online in high definition/.test(card.description);
      if (realDesc && generic) card.description = realDesc;
      const detailGenre = typeof subj.genre === 'string' ? subj.genre.trim() : '';
      const thinGenres = !card.genres || card.genres.length === 0 ||
        (card.genres.length <= 1 && /^(drama|movie)$/i.test(String(card.genres[0] || '')));
      if (detailGenre && thinGenres) {
        const list = detailGenre.split(',').map(g => g.trim()).filter(Boolean);
        if (list.length) card.genres = list;
      }
      if (!card.countryName && typeof subj.countryName === 'string' && subj.countryName.trim()) {
        card.countryName = subj.countryName.trim();
      }
    };

    const raced = await Promise.race([
      detailPromise,
      new Promise(resolve => setTimeout(() => resolve(undefined), 4500))
    ]);
    if (raced !== undefined) {
      attach(raced);
      backfill(raced);
    } else {
      detailPromise.then((detail) => { attach(detail); backfill(detail); });
    }
  } catch (e) {}
  return card;
}

async function matchMovieBoxMetadata(title, year) {
  if (!title) return null;
  try {
    const results = await searchMovieBox(title);
    const cleanTitle = title.toLowerCase().replace(/[^a-z0-9]/g, ' ').trim();

    const match = results.find(m => {
      const mbClean = m.title.toLowerCase().replace(/[^a-z0-9]/g, ' ').trim();
      const titleMatches = cleanTitle.includes(mbClean) || mbClean.includes(cleanTitle);
      if (year && m.year) {
        return titleMatches && Math.abs(parseInt(m.year) - parseInt(year)) <= 1;
      }
      return titleMatches;
    });

    if (match) {
      return {
        title: match.title,
        year: match.year,
        poster: match.posterUrl || match.poster,
        summary: match.description,
        rating: match.rating,
        genres: match.genres,
        source: 'MovieBox'
      };
    }
  } catch (e) {
    console.warn('[MovieBox] Match error:', e.message);
  }
  return null;
}

module.exports = {
  fetchMovieBoxCatalog,
  refreshLatestReleases,
  deepHarvestCountries,
  harvestLatestAndRatedSlices,
  harvestYearSlices,
  refreshLatestFeed,
  sortCatalogByRecency,
  findMovieBoxItem,
  findMovieBoxItemWithEditions,
  searchMovieBox,
  matchMovieBoxMetadata,
  resolveMovieBoxStream,
  getPlayHeaders,
  refreshDynamicPlayHeaders,
  invalidateStreamCache,
  peekMovieBoxStream,
  fetchSeriesSeasons,
  enrichCardEditions,
  stampOriginalLanguage,
  enrichEditionSweep,
  getMovieBoxCatalogSnapshot,
  getMovieBoxCatalogMeta,
  bffFetch,
  isBengali,
  isUrdu,
  isNigerian
};

module.exports.__debug = { isNigerian, isFilipino, nigerianTitleScore, filipinoTitleScore, findItemById };
