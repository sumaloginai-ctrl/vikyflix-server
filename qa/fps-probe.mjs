// Playback smoothness probe -- the Team UI/UX 60fps baseline tool.
// usage: node qa/fps-probe.mjs [desktop|mobile|tv] [dark|light] [seconds]
//   e.g. node qa/fps-probe.mjs                 desktop dark, 15s sample
//        node qa/fps-probe.mjs desktop dark 20 a longer sample window
//
// What it does: drives the SAME real playback path the flows player test
// uses (search a known-good title -> detail -> Play), waits until the video
// is actually playing and the player chrome has auto-hidden (the default
// viewing state), then samples frame timing for the window:
//
//   video   requestVideoFrameCallback (preferred -- counts frames the
//           compositor really PRESENTED, with mediaTime + presentedFrames,
//           so drops are measured against the source's own frame rate)
//           with a requestAnimationFrame fallback when rVFC never fires.
//   ui      an rAF loop measures the display/compositor cadence of the
//           page around the video (the 60fps mandate covers the whole
//           surface, not just the video track).
//   main    every long task (>50ms) inside the sample window, via
//           PerformanceObserver('longtask') registered at sample start.
//
// Output: median/p95 frame intervals, effective fps, dropped-frame %,
// long-task count and the PASS/WARN verdict line the daily UI watch greps.
//
// HONESTY: headless Edge renders in software (--disable-gpu, like
// qa/perf.mjs and qa/ui-audit.mjs, so numbers stay comparable across runs
// and machines with different GPUs). Software rendering can UNDERSTATE
// real-device performance -- a phone/TV with a real GPU composites the same
// surface more easily. The numbers are for A/B comparison on the same
// machine (before/after a change, or day over day in the UI watch), not
// absolute device truth. Set FPS_GPU=1 to try hardware GL in headless
// (less deterministic; prefer it only for one-off sanity checks).
// PURE ASCII in this file: Windows PowerShell 5.1 mangles non-ASCII, and
// this project has hit encoding bugs before.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { browserCleanup } from './tools/browser-cleanup.mjs';

const [NAME = 'desktop', THEME = 'dark', SECS = '15'] = process.argv.slice(2);
const SAMPLE_MS = Math.max(5000, Math.min(60000, parseInt(SECS, 10) * 1000 || 15000));
const VIEW = { desktop: [1280, 900, 1, false], mobile: [360, 800, 3, true], tv: [1920, 1080, 1, false] }[NAME] || [1280, 900, 1, false];
const BASE = process.env.BASE_URL || 'http://localhost:5000';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
// Known-good title, same one qa/flows.mjs plays. Override per catalog:
const TITLE = process.env.FPS_TITLE || 'Drones';
const PORT = 9540 + Math.floor(Math.random() * 300);
const PROFILE = path.join(os.tmpdir(), 'mf-fps-' + NAME + '-' + Date.now());

// ---- PASS thresholds (tuned for A/B comparison, not device truth) --------
// Video delivery: present rate >= 91.7% of the SOURCE frame rate -- the
// "~55fps equivalent for the frame source" rule (55/60 of what the content
// itself can deliver). A 24fps title that presents ~24fps is a PASS here.
const MIN_VIDEO_DELIVERY = 0.917;
// UI cadence: median rAF fps >= 55 (headless composites at 60Hz).
const MIN_UI_FPS = 55;
// Main thread inside the sample window: a long task every ~3s of video is
// already a visible-jank risk on a weaker device. Scaled with the window.
const MAX_LONGTASKS = Math.ceil(SAMPLE_MS / 3000);
const MAX_BLOCKED_MS = Math.ceil(SAMPLE_MS / 60); // 250ms per 15s

const args = ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  '--autoplay-policy=no-user-gesture-required', `--window-size=${VIEW[0]},${VIEW[1]}`, 'about:blank'];
if (process.env.FPS_GPU !== '1') args.push('--disable-gpu');
const proc = spawn(EDGE, args, { stdio: 'ignore' });
// Ends the browser by its profile directory: ChildProcess.kill() here only
// reaches a launcher that has already exited (see tools/browser-cleanup.mjs).
const closeBrowser = browserCleanup(proc, PROFILE, EDGE);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function getWs() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find(t => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(300);
  }
  throw new Error('CDP not reachable -- is Edge installed? Set EDGE_PATH if it is elsewhere.');
}
const ws = new WebSocket(await getWs());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const pending = new Map();
const consoleErrors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    consoleErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 180));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    consoleErrors.push('EXC: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 180));
  }
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })); });
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { error: (r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 300) };
  return r.result.value;
}
const waitFor = async (expr, timeoutMs, step = 250) => {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) {
    const v = await evaluate(expr);
    if (v === true) return Date.now() - t;
    await sleep(step);
  }
  return null;
};

await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: VIEW[0], height: VIEW[1], deviceScaleFactor: VIEW[2], mobile: VIEW[3] });
// The theme is read from localStorage at boot -- seed it before first load.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('vickyflix_theme', ${JSON.stringify(THEME)}); } catch (e) {}` });

const out = [];
const fail = (msg) => { out.push(msg); console.log(out.join('\n')); ws.close(); closeBrowser().then(() => { try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) {} process.exit(0); }); };

// ---- real playback path (same navigation as the flows player test) ------
const t0 = Date.now();
await send('Page.navigate', { url: BASE + '/' });
// Search runs client-side over the loaded catalog, so the whole catalog must
// be in memory first (html[data-catalog="full"], as qa/flows.mjs waits).
const shelvesMs = await waitFor(`document.querySelectorAll('.home-shelf').length >= 3`, 60000);
const catalogMs = shelvesMs === null ? null : await waitFor(`document.documentElement.getAttribute('data-catalog') === 'full'`, 90000);
if (catalogMs === null) fail(`## FPS PROBE ${NAME} ${VIEW[0]}x${VIEW[1]} theme=${THEME} (${SAMPLE_MS / 1000}s sample, headless${process.env.FPS_GPU === '1' ? ' +gpu flag attempt' : ' software rendering'})\n  ABORTED: the catalog never reached 'full' -- search cannot be trusted. Is the server busy?`);
await sleep(1500);

await evaluate(`document.querySelector('.vf-nav-search').click()`);
const panelMs = await waitFor(`Boolean(document.querySelector('.sr-panel'))`, 5000);
if (panelMs === null) fail(`## FPS PROBE ${NAME} ${VIEW[0]}x${VIEW[1]} theme=${THEME}\n  ABORTED: search panel did not open.`);
await evaluate(`(() => { const i = document.querySelector('.sr-panel input'); if (i) i.focus(); })()`);
await send('Input.insertText', { text: TITLE });
await sleep(1600);
const results = await evaluate(`document.querySelectorAll('.sr-item').length`);
if (!results) fail(`## FPS PROBE ${NAME} ${VIEW[0]}x${VIEW[1]} theme=${THEME}\n  ABORTED: no search results for "${TITLE}" -- set FPS_TITLE to a known-good title.`);
await evaluate(`(() => { const it = document.querySelector('.sr-item'); if (it) it.click(); })()`);
const detailMs = await waitFor(`Boolean(document.querySelector('.det-page, .det-title'))`, 15000);
if (detailMs === null) fail(`## FPS PROBE ${NAME} ${VIEW[0]}x${VIEW[1]} theme=${THEME}\n  ABORTED: detail page did not open for "${TITLE}".`);
await sleep(1200);
// Play -- the primary detail action (perf.mjs selector, flows text fallback).
await evaluate(`(() => { const b = document.querySelector('.det-play-primary-btn') || [...document.querySelectorAll('button, [role="button"]')].find(e => /^play/.test((e.textContent || '').trim().toLowerCase()) && e.getBoundingClientRect().width > 0); if (b) b.click(); })()`);
const playerMs = await waitFor(`Boolean(document.querySelector('.pro-player-root video'))`, 45000, 100);
if (playerMs === null) fail(`## FPS PROBE ${NAME} ${VIEW[0]}x${VIEW[1]} theme=${THEME}\n  ABORTED: player never mounted within 45s.`);
const playingMs = await waitFor(`(() => { const v = document.querySelector('.pro-player-root video'); return Boolean(v && v.currentTime > 1.5 && v.readyState >= 2 && v.videoWidth > 0); })()`, 60000, 500);
const videoState = await evaluate(`(() => { const v = document.querySelector('.pro-player-root video'); const e = document.querySelector('.pro-player-root [class*="error"], .pro-player-root [role="alert"]'); return v ? { w: v.videoWidth, h: v.videoHeight, err: e ? (e.textContent || '').trim().slice(0, 70) : '' } : null; })()`);
if (playingMs === null) fail(`## FPS PROBE ${NAME} ${VIEW[0]}x${VIEW[1]} theme=${THEME}\n  ABORTED: video never reached a playing state within 60s. Player said: "${videoState && videoState.err}"`);
// Steady state = chrome auto-hidden (the controls timer closes it 3.5s
// after Play; that is the default viewing state we are measuring).
const chromeHiddenMs = await waitFor(`/chrome-hidden/.test(document.querySelector('.pro-player-root').className)`, 12000, 250);
if (chromeHiddenMs === null) out.push('  note: controls never auto-hidden; sampling anyway (chrome transitions included).');
await sleep(600); // let the hide transition (280ms) finish before sampling

// ---- ablation experiment (opt-in, OFF by default) ------------------------
// FPS_ABLATION=no-filter|no-backdrop|both neutralizes one candidate cost at
// runtime, BEFORE sampling, so the playback surface can be attributed without
// touching source or building. This is an EXPERIMENT knob for a developer
// proving a fix -- the daily UI watch never sets it, so its runs stay pure
// baselines. The output line says which mode ran; never compare an ablation
// run against a baseline without saying so.
const ABL = process.env.FPS_ABLATION || '';
if (ABL) {
  if (ABL === 'no-filter' || ABL === 'both') {
    await evaluate(`(() => { const r = document.querySelector('.pro-player-root'); if (r) r.style.filter = 'none'; return true; })()`);
  }
  if (ABL === 'no-backdrop' || ABL === 'both') {
    await evaluate(`(() => { const a = document.querySelector('.player-ambient-backlight'); if (a) a.style.display = 'none'; return true; })()`);
  }
  out.push(`  ablation: ${ABL} applied BEFORE sampling (EXPERIMENT run -- not a baseline; do not mix into the watch numbers)`);
}

// ---- sample frame timing inside the page --------------------------------
const raw = await evaluate(`new Promise((resolve) => {
  const v = document.querySelector('.pro-player-root video');
  if (!v) { resolve(JSON.stringify({ error: 'no video element' })); return; }
  const root = document.querySelector('.pro-player-root');
  const amb = document.querySelector('.player-ambient-backlight');
  const pill = document.querySelector('.unmute-banner-pill');
  const S = { sampleMs: ${SAMPLE_MS}, started: performance.now(), raf: [], rvfc: [], longtasks: [], diag: {} };
  const cs = (el, prop) => { try { return el ? getComputedStyle(el)[prop] : null; } catch (e) { return null; } };
  S.diag = {
    rootFilter: root ? (root.style && root.style.filter ? root.style.filter : cs(root, 'filter')) : null,
    ambient: amb ? { filter: cs(amb, 'filter'), opacity: cs(amb, 'opacity'), display: cs(amb, 'display') } : 'absent',
    unmutePill: Boolean(pill),
    chromeHidden: root ? /chrome-hidden/.test(root.className) : null,
    videoW: v.videoWidth, videoH: v.videoHeight, rate: v.playbackRate,
    rvfcSupported: typeof v.requestVideoFrameCallback === 'function'
  };
  try {
    // Registered at sample start, WITHOUT 'buffered': only long tasks inside
    // the window count -- boot/catalog work must not pollute the numbers.
    new PerformanceObserver((l) => { for (const e of l.getEntries()) S.longtasks.push(Math.round(e.duration)); }).observe({ type: 'longtask' });
  } catch (e) {}
  let done = false;
  const finish = () => {
    if (done) return; done = true;
    if (S.rvfcHandle) { try { v.cancelVideoFrameCallback(S.rvfcHandle); } catch (e) {} }
    S.endedAfter = Math.round(performance.now() - S.started);
    resolve(JSON.stringify(S));
  };
  if (S.diag.rvfcSupported) {
    const onFrame = (now, meta) => {
      if (done) return;
      S.rvfc.push({ t: Math.round(now * 10) / 10, mt: Math.round(meta.mediaTime * 1000) / 1000, pf: meta.presentedFrames });
      if (now - S.started >= S.sampleMs) { finish(); return; }
      S.rvfcHandle = v.requestVideoFrameCallback(onFrame);
    };
    S.rvfcHandle = v.requestVideoFrameCallback(onFrame);
  }
  const tick = (now) => {
    if (done) return;
    S.raf.push(Math.round(now * 10) / 10);
    if (!S.diag.rvfcSupported && now - S.started >= S.sampleMs) { finish(); return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  setTimeout(finish, S.sampleMs + 2500); // hard stop even if rVFC stalls silently
})`);

// ---- reduce and report --------------------------------------------------
const kb = (n) => (n / 1024).toFixed(1) + ' KB';
const pct = (n) => (Math.round(n * 10) / 10) + '%';
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const p95 = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]; };
const deltas = (a) => { const d = []; for (let i = 1; i < a.length; i++) d.push(Math.round((a[i] - a[i - 1]) * 10) / 10); return d; };

out.push(`## FPS PROBE ${NAME} ${VIEW[0]}x${VIEW[1]} theme=${THEME} (${SAMPLE_MS / 1000}s sample, headless ${process.env.FPS_GPU === '1' ? 'gpu-flag attempt' : 'software rendering'})`);
out.push(`  path: catalog full ${catalogMs}ms -> "${TITLE}" detail ${detailMs}ms -> Play -> player ${playerMs}ms -> playing ${playingMs}ms -> chrome hidden ${chromeHiddenMs === null ? 'never' : chromeHiddenMs + 'ms'} | video ${videoState ? videoState.w + 'x' + videoState.h : '?'} | console errors ${consoleErrors.length}`);

if (typeof raw === 'string' && raw.startsWith('{') && !raw.startsWith('{"error"')) {
  let S = null;
  try { S = JSON.parse(raw); } catch (e) {}
  if (!S) { out.push('  ABORTED: sample result was not parseable JSON.'); }
  else {
    const diag = S.diag || {};
    const reasons = [];
    let srcLine = '';

    // -- video track (rVFC) --
    let videoOk = null;
    if (S.rvfc.length >= 8) {
      const first = S.rvfc[0], last = S.rvfc[S.rvfc.length - 1];
      const pf = last.pf - first.pf;
      const wall = last.t - first.t;                       // ms of presentation
      const media = last.mt - first.mt;                    // SECONDS of media time
      const iv = deltas(S.rvfc.map(f => f.t));             // presentation intervals
      const contentFps = media > 0 ? pf / media : null;
      const presentFps = wall > 0 ? pf / (wall / 1000) : null;
      const ideal = contentFps ? 1000 / contentFps : null;
      const dropped = contentFps && presentFps ? Math.max(0, (1 - presentFps / contentFps) * 100) : null;
      const gaps = ideal ? iv.filter(d => d > ideal * 2.5).length : 0;
      srcLine = `source: requestVideoFrameCallback -- ${pf} presented frames over ${(wall / 1000).toFixed(1)}s, content ~${contentFps ? contentFps.toFixed(1) : '?'}fps, presented ${presentFps ? presentFps.toFixed(1) : '?'}fps, dropped ${dropped === null ? '?' : pct(dropped)} (${gaps} gap(s) > 2.5x frame)`;
      out.push(`  video frames: median interval ${median(iv)}ms, p95 ${p95(iv)}ms, max ${Math.max(...iv)}ms`);
      if (dropped !== null && contentFps) {
        videoOk = presentFps >= contentFps * MIN_VIDEO_DELIVERY;
        if (!videoOk) reasons.push(`video delivered only ${(presentFps / contentFps * 100).toFixed(0)}% of source frames`);
        if (gaps > Math.max(2, S.rvfc.length * 0.02)) reasons.push(`${gaps} presentation gaps > 2.5x frame interval`);
      } else { videoOk = null; reasons.push('mediaTime did not advance -- video not actually playing'); }
    } else if (diag.rvfcSupported) {
      srcLine = 'source: rAF FALLBACK -- rVFC is supported but never fired in this environment';
    } else {
      srcLine = 'source: rAF FALLBACK -- requestVideoFrameCallback unavailable';
    }

    // -- ui / compositor cadence (rAF) --
    let uiOk = null;
    if (S.raf.length >= 30) {
      const iv = deltas(S.raf);
      const med = median(iv);
      const missed = iv.filter(d => d > med * 1.5).length;
      const missedPct = missed / iv.length * 100;
      const fps = med ? 1000 / med : 0;
      out.push(`  ui cadence (rAF): median ${fps.toFixed(1)}fps (${med}ms), p95 ${p95(iv)}ms, max ${Math.max(...iv)}ms, missed >1.5x median ${pct(missedPct)} of ${iv.length} intervals`);
      uiOk = fps >= MIN_UI_FPS;
      if (!uiOk) reasons.push(`ui cadence median ${fps.toFixed(1)}fps < ${MIN_UI_FPS}`);
      if (missedPct > 8) reasons.push(`${pct(missedPct)} of ui intervals missed`);
    } else { uiOk = null; reasons.push('rAF never ticked -- no cadence to measure'); }

    // -- main thread --
    const lt = S.longtasks || [];
    const blocked = lt.reduce((s, d) => s + d, 0);
    out.push(`  long tasks in window: ${lt.length} (>50ms), ${blocked}ms total, max ${lt.length ? Math.max(...lt) : 0}ms${lt.length ? ' -- ' + lt.join(' ') + 'ms' : ''}`);
    if (lt.length > MAX_LONGTASKS || blocked > MAX_BLOCKED_MS) reasons.push(`main thread blocked ${blocked}ms in ${lt.length} long task(s)`);

    // -- surface evidence (ties the numbers to what was on screen) --
    const amb = diag.ambient || {};
    out.push(`  surface: chrome=${diag.chromeHidden ? 'hidden' : 'visible'}, unmute pill=${diag.unmutePill ? 'visible (backdrop blur active)' : 'no'}, root filter=${JSON.stringify(diag.rootFilter)}, ambient backlight=${typeof amb === 'string' ? amb : `${JSON.stringify(amb.filter)} opacity ${amb.opacity}`}, playbackRate ${diag.rate}`);

    const checks = [videoOk, uiOk].filter(v => v !== null);
    const verdict = checks.length && checks.every(Boolean) && reasons.length === 0 ? 'PASS' : 'WARN';
    out.push(`  ${srcLine}`);
    out.push(`  honesty: headless software rendering can understate real-device performance -- these numbers are for A/B comparison on one machine (baseline vs change, day over day), not absolute device truth.`);
    out.push(`  FPS PROBE: ${verdict}${reasons.length ? ' -- ' + reasons.join('; ') : ' -- playback held a steady cadence in this window'}`);
  }
} else {
  out.push(`  ABORTED: sampler failed -- ${typeof raw === 'object' && raw.error ? raw.error : String(raw).slice(0, 200)}`);
}
console.log(out.join('\n'));
ws.close(); await closeBrowser();
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
process.exit(0);
