#!/usr/bin/env node
/**
 * playback-canary.mjs — synthetic playback check that runs every 15 minutes
 * (scheduled task MovieFlixPlaybackCanary, installed by
 * scripts/install-playback-canary.ps1).
 *
 * Why (ERR-47): on 2026-12-25 MovieBox added a second anti-scraper header
 * (`x-fetch-thief`), and without it every title resolved to a decoy
 * "This version will be discontinued soon" MP4. The user found it first.
 * This canary resolves a couple of sample titles through the same
 * server/moviebox.js resolver the API uses, and fails when the result looks
 * like the decoy (or resolution errors out). On failure it opens a P0
 * incident record in server/logs/inbox/ — the standard channel the
 * failure-monitor role reads — including a lightweight upstream header scan
 * so the fix analysis starts with evidence, not a blank page.
 *
 * Writes:
 *   server/logs/playback-canary.jsonl             one JSON line per run
 *   server/logs/inbox/FAIL-fx_canaryplayback.json  only on failure (merged on repeat)
 *
 * Exit 0 = pass, 1 = failure. No dependencies.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LOG_DIR = path.join(ROOT, 'server', 'logs');
const INBOX_DIR = path.join(LOG_DIR, 'inbox');
const RUN_LOG = path.join(LOG_DIR, 'playback-canary.jsonl');
const INCIDENT = path.join(INBOX_DIR, 'FAIL-fx_canaryplayback.json');
const SIG = 'fx_canaryplayback';
const RESOLVE_TIMEOUT_MS = 30000;
const PREFERRED = [/love\s*bite/i, /interstellar/i, /bad\s*day/i];

const require = createRequire(import.meta.url);
const mb = require(path.join(ROOT, 'server', 'moviebox.js'));

// Same decoy signature as isDecoyNoticeStream() in server/moviebox.js (ERR-47).
function isDecoy(url) {
  const u = String(url || '');
  if (!u) return false;
  if (u.includes('80da52722ee7de7a4303290af6783424')) return true;
  if (/macdn\.aoneroom\.com\/other\//i.test(u)) return true;
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };

function pickTitles() {
  const snap = mb.getMovieBoxCatalogSnapshot();
  const list = Array.isArray(snap) ? snap : (snap.movies || snap.list || []);
  const picks = [];
  const seen = new Set();
  for (const rx of PREFERRED) {
    const m = list.find((x) => x && x.subjectId && rx.test(x.title || '') && !seen.has(String(x.subjectId)));
    if (m) { seen.add(String(m.subjectId)); picks.push(m); }
  }
  if (picks.length < 2) {
    for (const x of list) {
      if (picks.length >= 2) break;
      if (x && x.subjectId && !seen.has(String(x.subjectId))) { seen.add(String(x.subjectId)); picks.push(x); }
    }
  }
  return picks.slice(0, 2);
}

async function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`resolve timeout after ${ms}ms`)), ms); });
  try { return await Promise.race([promise, timeout]); } finally { clearTimeout(timer); }
}

// Failure analysis hint: fetch MovieBox's live videoPlayPage bundle and list
// the `x-*` header names it mentions. On 2026-12-25 this is how
// `x-fetch-thief` was found (`x-fetc-url` is the older sibling). Wrapped in
// try/catch — the incident must still be written when upstream is unreachable.
async function analyseUpstreamHeaders() {
  const page = 'https://h5-static.aoneroom.com/spa/videoPlayPage/';
  const html = await (await fetch(page, { signal: AbortSignal.timeout(15000) })).text();
  const scripts = [...new Set(html.match(/assets\/index\.[a-f0-9]+\.js/g) || [])].slice(0, 3);
  const xHeaders = new Set();
  for (const s of scripts) {
    const js = await (await fetch(new URL(s, page).href, { signal: AbortSignal.timeout(20000) })).text();
    for (const m of js.matchAll(/["'](x-[a-z0-9-]{2,30})["']/gi)) xHeaders.add(m[1].toLowerCase());
  }
  return { fetchedAt: new Date().toISOString(), scripts, xHeaders: [...xHeaders].sort() };
}

async function main() {
  const picks = pickTitles();
  const ts = new Date().toISOString();
  const results = [];
  for (const m of picks) {
    const t0 = Date.now();
    try {
      const r = await withTimeout(mb.resolveMovieBoxStream(m.subjectId, m.detailPath, null, null, null), RESOLVE_TIMEOUT_MS);
      const u = String((r && (r.streamUrl || r.url)) || '');
      const ok = Boolean(u) && !isDecoy(u);
      results.push({
        title: m.title, id: m.id, ok, ms: Date.now() - t0,
        host: hostOf(u), url: u.slice(0, 160),
        error: ok ? '' : (isDecoy(u) ? 'DECOY_STREAM' : 'EMPTY_STREAM'),
      });
    } catch (e) {
      results.push({ title: m.title, id: m.id, ok: false, ms: Date.now() - t0, error: String((e && e.message) || e).slice(0, 200) });
    }
  }
  const failed = results.filter((r) => !r.ok);
  const ok = results.length > 0 && failed.length === 0;

  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(RUN_LOG, JSON.stringify({ ts, ok, results }) + '\n');

  if (ok) {
    console.log(`PLAYBACK CANARY: PASS — ${results.map((r) => `${r.title} (${r.host || '?'}, ${r.ms}ms)`).join(' · ')}`);
    process.exit(0);
  }

  console.log(`PLAYBACK CANARY: FAIL — ${failed.map((r) => `${r.title}: ${r.error}`).join(' · ')}`);

  let analysis = null;
  try { analysis = await analyseUpstreamHeaders(); } catch { /* hint only */ }

  const now = new Date().toISOString();
  const first = failed[0];
  const sample = {
    ts, cls: 'playback_canary', kind: first.error === 'DECOY_STREAM' ? 'decoy_stream' : 'resolve_failed',
    route: '/api/moviebox/stream', platform: 'server',
    title: first.title, error: first.error, url: first.url || '', ms: first.ms,
  };
  let inc = null;
  try { inc = JSON.parse(fs.readFileSync(INCIDENT, 'utf8')); } catch { /* first failure */ }
  if (!inc || inc.sig !== SIG) {
    inc = {
      sig: SIG, cls: 'playback_canary', kind: sample.kind, code: '', route: sample.route,
      sev: 'P0', reason: 'canary', count: 1, windowCount: 1,
      firstSeen: ts, lastSeen: ts, platforms: { server: 1 }, versions: {},
      installs: 0, installIds: [], samples: [sample],
      status: 'new', createdAt: now, updatedAt: now, analysis,
    };
  } else {
    inc.count = (inc.count || 0) + 1;
    inc.windowCount = (inc.windowCount || 0) + 1;
    inc.lastSeen = ts; inc.updatedAt = now;
    inc.kind = sample.kind;
    inc.samples = (inc.samples || []).concat(sample).slice(-10);
    inc.status = 'new'; // an active P0 reopens a dismissed incident
    if (analysis) inc.analysis = analysis;
  }
  fs.mkdirSync(INBOX_DIR, { recursive: true });
  fs.writeFileSync(INCIDENT, JSON.stringify(inc, null, 2));
  console.log(`PLAYBACK CANARY: incident written → ${path.relative(ROOT, INCIDENT)} (${inc.count} failure(s))`);
  console.log('Hint (ERR-47): inspect server/moviebox.js clientToken/headers vs the live MovieBox SPA xS map; see docs/error-register.md ERR-47.');
  process.exit(1);
}

main().catch((e) => {
  // A crashing canary is itself a failure: leave the trace, never a silent exit.
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(RUN_LOG, JSON.stringify({ ts: new Date().toISOString(), ok: false, error: String((e && e.stack) || e).slice(0, 500) }) + '\n');
  } catch { /* last resort */ }
  console.error('PLAYBACK CANARY: CRASH —', e);
  process.exit(1);
});
