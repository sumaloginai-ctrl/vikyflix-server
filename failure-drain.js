#!/usr/bin/env node
/**
 * failure-drain.js — deterministic failure detector for the MovieFlix server.
 *
 * Reads new lines from server/logs/telemetry-*.jsonl (cursor kept in
 * logs/drain-state.json), groups them by signature, and writes one inbox file
 * per failure that crosses a threshold:
 *
 *   logs/inbox/FAIL-<sig>.json      incident record (status: new)
 *   logs/monitor-status.json        heartbeat for the failure-monitor agent
 *
 * Thresholds (docs/telemetry.md §8): any P0-class event, or >= 3 events for
 * the same signature within 15 minutes. Run it from anywhere:
 *
 *   node server/failure-drain.js            # normal run
 *   node server/failure-drain.js --status   # print state, no scan
 *   node server/failure-drain.js --rebuild  # ignore cursor, rescan all files
 *
 * No dependencies, no network, must never throw.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

const LOG_DIR = process.env.TELEMETRY_DIR || path.join(__dirname, 'logs');
const INBOX_DIR = path.join(LOG_DIR, 'inbox');
const STATE_FILE = path.join(LOG_DIR, 'drain-state.json');
const STATUS_FILE = path.join(LOG_DIR, 'monitor-status.json');
const SERVER_PORT = Number(process.env.PORT || 5000);
const WEB_DIST = path.join(__dirname, '../web/dist');

// Health of the SERVED WEB APP, not just the API (ERR-33, 2026-12-15): the
// site was down for ~2.5 days (homepage 404) while /api/health kept saying
// 200, so every watch cycle reported "clean". An interrupted `vite build`
// empties dist/ before writing, and if it is killed mid-build the SPA entry
// disappears. The drain now records site health in monitor-status.json and
// opens a P0 incident when the homepage or the built entry is missing.
function probeSite() {
  return new Promise((resolve) => {
    let entryExists = false;
    try { entryExists = fs.statSync(path.join(WEB_DIST, 'index.html')).size > 1000; } catch (e) {}
    const req = http.get({ host: '127.0.0.1', port: SERVER_PORT, path: '/', timeout: 8000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { if (body.length < 4000) body += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode,
        bytes: body.length,
        hasAppRoot: /id=["']root["']/.test(body),
        distEntryExists: entryExists,
        distBuiltAt: entryExists ? (() => { try { return fs.statSync(path.join(WEB_DIST, 'index.html')).mtime.toISOString(); } catch (e) { return null; } })() : null
      }));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (err) => resolve({ status: 0, error: String(err && err.message || err), distEntryExists: entryExists, hasAppRoot: false }));
  });
}

function recordSiteIncident(site) {
  const healthy = site.status === 200 && site.hasAppRoot && site.distEntryExists;
  if (healthy) return false;
  const sig = 'fx_site_' + crypto.createHash('sha1').update('site_down|' + (site.status || 'nohtml')).digest('hex').slice(0, 12);
  const file = path.join(INBOX_DIR, `FAIL-${sig}.json`);
  const now = new Date().toISOString();
  let existing = readJson(file, null);
  const rootCause = !site.distEntryExists
    ? 'web/dist/index.html is missing — an interrupted build emptied dist and never wrote it back'
    : site.status !== 200
      ? `homepage answered HTTP ${site.status}`
      : 'homepage 200 but the app root is absent from the HTML';
  const incident = {
    sig,
    cls: 'site_down',
    kind: 'homepage',
    sev: 'P0',
    count: (existing && existing.count ? existing.count : 0) + 1,
    windowCount: 1,
    installs: 0,
    status: 'new',
    firstSeen: existing && existing.firstSeen ? existing.firstSeen : now,
    lastSeen: now,
    versions: {},
    platforms: { web: 1 },
    rootCause,
    fix: 'Rebuild the site: cd web; npm run build (then verify dist/index.html exists and the homepage is 200).',
    prevention: 'Never leave a build interrupted; the release routine asserts dist/index.html after EVERY build (web/scripts/assert-dist.mjs).',
    samples: [{ ts: now, status: site.status, hasAppRoot: site.hasAppRoot, distEntryExists: site.distEntryExists, distBuiltAt: site.distBuiltAt }]
  };
  writeJson(file, incident);
  console.error(`SITE_DOWN: ${rootCause}`);
  return true;
}


const WINDOW_MS = 15 * 60 * 1000;
const THRESHOLD = 3;
const P0_PREFIX = [
  'update_install_failed|signature_mismatch',
  'update_install_failed|parse_error',
  'app_error|render_crash'
];
const MAX_SAMPLES = 3;

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
    return true;
  } catch (e) {
    return false;
  }
}

function telemetryFiles() {
  try {
    return fs.readdirSync(LOG_DIR)
      .filter(n => /^telemetry-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))
      .sort();
  } catch (e) {
    return [];
  }
}

function loadState() {
  const state = readJson(STATE_FILE, null);
  if (!state || typeof state !== 'object') return { cursor: null, sigs: {} };
  if (!state.sigs) state.sigs = {};
  return state;
}

function windowAnchor(sigState) {
  const times = sigState.times || [];
  return times.length ? Math.max.apply(null, times) : Date.now();
}

// Informational classes: they are stored in telemetry but must NEVER open an
// incident. install_started/install_outcome describe normal update lifecycles
// (2026-12-15: a queue bug re-sent them and the drain opened 2 false inbox
// entries). Failure classes around updates (update_install_failed, …) stay
// tracked exactly as before.
const INFORMATIONAL_CLASSES = new Set(['install_started', 'install_outcome']);

function verdictFor(sigState) {
  const anchor = windowAnchor(sigState);
  const recent = (sigState.times || []).filter(t => anchor - t <= WINDOW_MS);
  if (INFORMATIONAL_CLASSES.has(String(sigState.cls || ''))) {
    return { open: false, sev: 'P3', reason: 'informational-class' };
  }
  const isP0 = P0_PREFIX.includes(`${sigState.cls}|${sigState.kind}`);
  if (isP0) return { open: true, sev: 'P0', reason: 'p0-class' };
  if (recent.length >= THRESHOLD) return { open: true, sev: 'P2', reason: `${recent.length}-in-15min` };
  return { open: false, sev: 'P3', reason: 'below-threshold' };
}

function ingestLine(line, state, counters) {
  let event;
  try {
    event = JSON.parse(line);
  } catch (e) {
    return;
  }
  if (!event || !event.sig || !event.cls) return;
  counters.eventsRead++;

  const sig = String(event.sig);
  let sigState = state.sigs[sig];
  if (!sigState) {
    sigState = state.sigs[sig] = {
      sig,
      cls: event.cls,
      kind: event.kind || '',
      code: event.code || '',
      route: event.route || '',
      firstSeen: event.ts || new Date().toISOString(),
      lastSeen: event.ts || new Date().toISOString(),
      count: 0,
      times: [],
      platforms: {},
      versions: {},
      installs: {},
      samples: []
    };
  }

  sigState.count++;
  sigState.lastSeen = event.ts || new Date().toISOString();
  sigState.times.push(Date.parse(event.ts) || Date.now());
  if (sigState.times.length > 200) sigState.times = sigState.times.slice(-200);

  const platform = event.platform || 'unknown';
  sigState.platforms[platform] = (sigState.platforms[platform] || 0) + 1;
  const version = String(event.appVersion || event.versionCode || 'unknown');
  sigState.versions[version] = (sigState.versions[version] || 0) + 1;
  if (event.installId) sigState.installs[event.installId] = (sigState.installs[event.installId] || 0) + 1;

  if (sigState.samples.length < MAX_SAMPLES) {
    sigState.samples.push({
      ts: event.ts,
      cls: event.cls,
      kind: event.kind || '',
      code: event.code || '',
      route: event.route || '',
      msg: event.msg || '',
      detail: event.detail || '',
      platform,
      appVersion: event.appVersion,
      mediaId: event.mediaId,
      installId: event.installId,
      src: event.src
    });
  }

  const verdict = verdictFor(sigState);
  if (!verdict.open) return;

  const inboxFile = path.join(INBOX_DIR, `FAIL-${sig}.json`);
  const existing = readJson(inboxFile, null);
  const record = {
    sig,
    cls: sigState.cls,
    kind: sigState.kind,
    code: sigState.code,
    route: sigState.route,
    sev: verdict.sev,
    reason: verdict.reason,
    count: sigState.count,
    windowCount: (sigState.times || []).filter(t => windowAnchor(sigState) - t <= WINDOW_MS).length,
    firstSeen: sigState.firstSeen,
    lastSeen: sigState.lastSeen,
    platforms: sigState.platforms,
    versions: sigState.versions,
    installs: Object.keys(sigState.installs || {}).length,
    installIds: Object.keys(sigState.installs || {}).slice(0, 5),
    samples: sigState.samples,
    status: existing && existing.status ? existing.status : 'new',
    createdAt: existing && existing.createdAt ? existing.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  if (writeJson(inboxFile, record)) {
    if (existing) counters.inboxMerged++;
    else {
      counters.inboxNew++;
      if (verdict.sev === 'P0') counters.p0++;
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const state = loadState();

  if (args.includes('--status')) {
    const inbox = readInbox();
    console.log(JSON.stringify({
      logDir: LOG_DIR,
      fileCount: telemetryFiles().length,
      signatureCount: Object.keys(state.sigs || {}).length,
      cursor: state.cursor,
      inbox: inbox.map(r => ({ sig: r.sig, cls: r.cls, sev: r.sev, status: r.status, count: r.count }))
    }, null, 2));
    return 0;
  }

  if (args.includes('--rebuild')) {
    state.cursor = null;
    state.sigs = {};
  }

  const counters = { filesScanned: 0, linesRead: 0, eventsRead: 0, inboxNew: 0, inboxMerged: 0, p0: 0 };
  const files = telemetryFiles();
  const cursor = state.cursor || { file: '', offset: 0 };

  for (const name of files) {
    const full = path.join(LOG_DIR, name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch (e) {
      continue;
    }
    const isCursorFile = name === cursor.file;
    if (!isCursorFile && cursor.file && name < cursor.file) continue; // already consumed
    let size = stat.size;
    let start = 0;
    if (isCursorFile) {
      start = cursor.offset > size ? 0 : cursor.offset; // rotation/truncation guard
    }
    if (size <= start) {
      continue;
    }
    let text;
    try {
      const fd = fs.openSync(full, 'r');
      const length = size - start;
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, start);
      fs.closeSync(fd);
      text = buffer.toString('utf8');
    } catch (e) {
      continue;
    }
    const lines = text.split('\n');
    const complete = lines.slice(0, -1); // last may be partial
    const consumed = complete.length;
    counters.filesScanned++;
    for (const line of complete) {
      if (!line.trim()) continue;
      counters.linesRead++;
      ingestLine(line, state, counters);
    }
    const consumedBytes = complete.reduce((n, l) => n + Buffer.byteLength(l, 'utf8') + 1, 0);
    state.cursor = { file: name, offset: start + consumedBytes };
    if (consumed === 0 && lines.length > 1) {
      state.cursor = { file: name, offset: start };
    }
  }

  const status = {
    lastRunAt: new Date().toISOString(),
    logDir: LOG_DIR,
    site: await probeSite(),
    filesScanned: counters.filesScanned,
    linesRead: counters.linesRead,
    eventsRead: counters.eventsRead,
    inboxNew: counters.inboxNew,
    inboxMerged: counters.inboxMerged,
    p0: counters.p0,
    signatureCount: Object.keys(state.sigs || {}).length,
    cursor: state.cursor
  };
  status.siteOk = status.site.status === 200 && status.site.hasAppRoot && status.site.distEntryExists;
  if (!status.siteOk) {
    recordSiteIncident(status.site);
    status.p0++;
  }
  writeJson(STATE_FILE, state);
  writeJson(STATUS_FILE, status);

  console.log(`DRAIN_EVENTS=${counters.eventsRead} NEW_FAIL=${counters.inboxNew} MERGED=${counters.inboxMerged} P0=${counters.p0} SITE=${status.siteOk ? 'ok' : 'DOWN(' + status.site.status + (status.site.distEntryExists ? '' : ',no-index') + ')'}`);
  return 0;
}

function readInbox() {
  try {
    return fs.readdirSync(INBOX_DIR)
      .filter(n => /^FAIL-.+\.json$/.test(n))
      .map(n => readJson(path.join(INBOX_DIR, n), null))
      .filter(Boolean);
  } catch (e) {
    return [];
  }
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    console.error('DRAIN_FAILED:', e && e.message);
    process.exitCode = 1;
  });
