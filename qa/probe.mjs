// Exploratory probe: load the app headless, run a snippet of page JavaScript,
// print the result as JSON. For questions the fixed audits do not answer
// ("what is the computed background of this chip?", "which rule wins here?").
// Read-only against the app: it never clicks Play, never writes storage.
//
// usage: node qa/probe.mjs <snippet.mjs|expression> [width height dsf mobile theme tab]
//   The snippet is the body of an async page function; `return` a value.
//   e.g. node qa/probe.mjs "getComputedStyle(document.querySelector('.vf-nav-search-text')).color"
//        node qa/probe.mjs qa/snippets/rating-chip.mjs 1280 900 1 0 light
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { browserCleanup } from './tools/browser-cleanup.mjs';
import path from 'node:path';

const [SNIPPET, W = '1280', H = '900', DSF = '1', MOBILE = '0', THEME = 'dark', TAB = ''] = process.argv.slice(2);
if (!SNIPPET) { console.error('usage: node qa/probe.mjs <snippet|expression> [width height dsf mobile theme tab]'); process.exit(2); }
const BASE = process.env.BASE_URL || 'http://localhost:5000';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9740 + Math.floor(Math.random() * 200);
const PROFILE = path.join(os.tmpdir(), 'mf-probe-' + Date.now());
const proc = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
// Ends the browser by its profile directory: ChildProcess.kill() here only
// reaches a launcher that has already exited (see tools/browser-cleanup.mjs).
const closeBrowser = browserCleanup(proc, PROFILE, EDGE);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const code = fs.existsSync(SNIPPET) ? fs.readFileSync(SNIPPET, 'utf8') : SNIPPET;

async function getWs() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find(t => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(300);
  }
  throw new Error('CDP not reachable — is Edge installed? Set EDGE_PATH if it is elsewhere.');
}
let exitCode = 0;
try {
  const ws = new WebSocket(await getWs());
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.exception?.value || r.exceptionDetails.text || 'evaluate failed').toString().slice(0, 600));
    return r.result.value;
  };
  // Phone viewports need the override; PROBE_METRICS=1 applies it on desktop
  // too, so a probe reproduces exactly what qa/ui-audit.mjs sees.
  if (MOBILE === '1' || process.env.PROBE_METRICS) await send('Emulation.setDeviceMetricsOverride', { width: +W, height: +H, deviceScaleFactor: +DSF, mobile: MOBILE === '1' });
  await send('Page.enable'); await send('Runtime.enable');
  // PROBE_TRACE=1: from navigation, note what the page shows every 200 ms in
  // window.__mfTrace (shelves, hero, cards, overlays) — "what did the user
  // see, and when?".
  if (process.env.PROBE_TRACE) await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__mfTrace = []; (() => { const q = (s) => document.querySelectorAll(s).length; const iv = setInterval(() => { const root = document.querySelector('.cine-platform-root'); window.__mfTrace.push({ t: Math.round(performance.now()), shelves: q('.home-shelf__title'), hero: q('.home-hero'), cards: q('.cine-card, .cat-card'), splash: q('.vf-splash'), overlays: [...document.querySelectorAll('body > *, #root > * > *')].filter(e => e.getBoundingClientRect().height > 300).map(e => (e.id ? '#' + e.id : '') + String(e.className || '').split(' ')[0]).join(' ').slice(0, 90), root: root ? [...root.children].map(e => String(e.className || e.tagName).split(' ')[0]).join(',').slice(0, 110) : '' }); }, 200); setTimeout(() => clearInterval(iv), 12000); })();` });
  // The app reads its theme from localStorage at boot — seed it before first load.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('vickyflix_theme', ${JSON.stringify(THEME)}); } catch (e) {}` });
  await send('Page.navigate', { url: BASE + '/' + TAB });
  // The app paints its launch intro first; wait for real content (the hidden
  // phone dock exists in the DOM on desktop too, so it is not a ready signal),
  // then let the first shelves settle.
  const READY = TAB ? "Boolean(document.querySelector('.cat-card, .universe-tile-card, .lang-hub-card, .home-shelf__title, .sr-panel, .det-title'))" : "Boolean(document.querySelector('.home-shelf__title'))";
  for (let i = 0; i < 160; i++) {
    const ready = await evaluate(READY).catch(() => false);
    if (ready) break;
    await sleep(250);
  }
  await sleep(1500);
  const out = await evaluate(`(async () => { ${code}\n })()`);
  console.log(JSON.stringify(out, null, 2));
  // Optional capture: PROBE_SHOT=<file.png> saves the viewport; add
  // PROBE_CLIP="x,y,w,h,scale" to zoom one region instead.
  if (process.env.PROBE_SHOT) {
    const clip = process.env.PROBE_CLIP ? process.env.PROBE_CLIP.split(',').map(Number) : null;
    const png = await send('Page.captureScreenshot', clip ? { format: 'png', clip: { x: clip[0], y: clip[1], width: clip[2], height: clip[3], scale: clip[4] || 1 } } : { format: 'png' });
    fs.writeFileSync(process.env.PROBE_SHOT, Buffer.from(png.data, 'base64'));
    console.error('saved ' + process.env.PROBE_SHOT);
  }
  ws.close();
} catch (e) {
  console.error('PROBE FAILED:', e.message);
  exitCode = 1;
} finally {
  await closeBrowser();
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  process.exit(exitCode);
}
