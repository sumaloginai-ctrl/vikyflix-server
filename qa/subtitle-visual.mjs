// Subtitle visual gate (owner field report 2026-12-13).
// ---------------------------------------------------------------------------
// Native <track> captions are painted by the browser in its own box flush with
// the bottom edge of the media element. In this edge-to-edge player that box
// sits under the seek bar and transport row, so dialogue was covered when the
// chrome was visible and the lower line could be clipped by the viewport. The
// fix keeps the track in "hidden" mode and paints active cues in
// `.ply-subtitle-layer`, lifted above the chrome.
//
// This suite proves, on a real stream, that:
//   (a) an imported VTT track renders in the custom layer (not natively);
//   (b) the layer stays visible while the chrome is visible AND after it
//       auto-hides;
//   (c) while visible, the cue sits ABOVE the transport row (no overlap);
//   (d) turning subtitles Off clears the layer, and re-selecting restores it;
//   (e) no player-related console errors.
//
// Plain Node, no npm deps: drives a local Edge/Chrome over CDP like the other
// qa suites. Server must be running (BASE_URL, default http://localhost:5000).
// Usage: node qa/subtitle-visual.mjs
//   env: BASE_URL, EDGE_PATH
// Exit: 0 = PASS, 1 = FAIL (per-check lines + screenshot paths).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { browserCleanup } from './tools/browser-cleanup.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:5000';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9900 + Math.floor(Math.random() * 90);
const PROFILE = path.join(os.tmpdir(), 'mf-subtitle-visual-' + Date.now());
const SHOTS = path.join(os.tmpdir(), 'mf-shots');
const TITLE_QUERY = 'Drones';
const CUE_TEXT = 'QA subtitle test line: subtitles must stay visible above the controls.';
fs.mkdirSync(SHOTS, { recursive: true });

const proc = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  '--autoplay-policy=no-user-gesture-required', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
const closeBrowser = browserCleanup(proc, PROFILE, EDGE);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(300);
  }
  throw new Error('CDP not reachable — is Edge installed? Set EDGE_PATH if it is elsewhere.');
}

const ws = new WebSocket(await getWs());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
const consoleErrors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    return;
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    consoleErrors.push((m.params.args || []).map((a) => a.value || a.description || '').join(' ').slice(0, 200));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    consoleErrors.push('EXC: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 240));
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { resolve: res, reject: rej });
  ws.send(JSON.stringify({ id, method, params }));
});
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'evaluate failed').toString().slice(0, 500));
  }
  return r.result.value;
}
const waitFor = async (expr, timeoutMs = 15000, step = 250) => {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) {
    const v = await evaluate(expr).catch(() => false);
    if (v === true) return true;
    await sleep(step);
  }
  return false;
};
const shot = async (file) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = path.join(SHOTS, file);
  fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
  return p;
};

const results = [];
const screenshots = [];
function check(name, pass, detail) {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${pass || detail == null ? '' : '  > ' + JSON.stringify(detail)}`);
  return Boolean(pass);
}

const wakeChrome = async () => {
  await evaluate(`(() => { const r = document.querySelector('.pro-player-root'); if (r) r.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); })()`);
  await sleep(350);
};

const openSubtitleMenu = async () => {
  await wakeChrome();
  const clicked = await evaluate(`(() => {
    const b = [...document.querySelectorAll('.pro-player-root button')]
      .find((x) => (x.getAttribute('aria-label') || '').trim() === 'Subtitles' && x.getBoundingClientRect().width > 0);
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!clicked) return false;
  return waitFor(`Boolean(document.querySelector('.subtitle-menu'))`, 4000, 100);
};

const pickCustomTrack = async () => {
  const picked = await evaluate(`(() => {
    const b = [...document.querySelectorAll('.subtitle-menu .menu-option')]
      .find((x) => /QA subtitle test/i.test(x.textContent || ''));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  return picked && waitFor(`(() => { const el = document.querySelector('.ply-subtitle-layer'); return Boolean(el && el.textContent.includes('QA subtitle test')); })()`, 8000, 150);
};

const playerSnapshot = () => evaluate(`(() => {
  const root = document.querySelector('.pro-player-root');
  const v = root && root.querySelector('video');
  const layer = document.querySelector('.ply-subtitle-layer');
  const lr = layer ? layer.getBoundingClientRect() : null;
  const row = document.querySelector('.player-bottom-bar .controls-row');
  const rr = row ? row.getBoundingClientRect() : null;
  return {
    chrome: root ? root.className : null,
    text: layer ? layer.textContent : null,
    layer: lr ? { x: +lr.x.toFixed(1), y: +lr.y.toFixed(1), w: +lr.width.toFixed(1), h: +lr.height.toFixed(1), right: +lr.right.toFixed(1), bottom: +lr.bottom.toFixed(1) } : null,
    row: rr ? { y: +rr.y.toFixed(1), h: +rr.height.toFixed(1), top: +rr.top.toFixed(1) } : null,
    viewport: { w: innerWidth, h: innerHeight },
    trackMode: v && v.textTracks[0] ? v.textTracks[0].mode : null,
    cueCount: v && v.textTracks[0] && v.textTracks[0].cues ? v.textTracks[0].cues.length : 0,
  };
})()`);

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

  // ---- open a real stream -------------------------------------------------
  await send('Page.navigate', { url: BASE + '/' });
  if (!(await waitFor(`document.querySelectorAll('.home-shelf__title').length >= 3`, 45000, 400))) throw new Error('app never rendered its shelves');
  const openedSearch = await evaluate(`(() => { const b = document.querySelector('.vf-nav-search'); if (!b) return false; b.click(); return true; })()`);
  if (!openedSearch || !(await waitFor(`Boolean(document.querySelector('.sr-panel'))`, 6000))) throw new Error('search did not open');
  await evaluate(`(() => { const i = document.querySelector('.sr-panel input'); if (i) { i.focus(); const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; s.call(i, ${JSON.stringify(TITLE_QUERY)}); i.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
  if (!(await waitFor(`document.querySelectorAll('.sr-item').length > 0`, 12000))) throw new Error('no search results for ' + TITLE_QUERY);
  await evaluate(`document.querySelector('.sr-item').click()`);
  if (!(await waitFor(`Boolean(document.querySelector('.det-page, .det-title'))`, 12000))) throw new Error('detail page did not open');
  const played = await evaluate(`(() => {
    const b = [...document.querySelectorAll('button, [role="button"]')]
      .find((e) => /^play/i.test((e.textContent || '').trim()) && e.getBoundingClientRect().width > 0 && !e.disabled);
    if (!b) return false; b.click(); return true;
  })()`);
  if (!played) throw new Error('no Play button on the detail page');
  if (!(await waitFor(`Boolean(document.querySelector('.pro-player-root video'))`, 20000))) throw new Error('player never mounted');
  if (!(await waitFor(`(() => { const v = document.querySelector('.pro-player-root video'); return Boolean(v && v.videoWidth > 0 && v.readyState >= 2 && v.currentTime > 0.2); })()`, 90000, 500))) {
    throw new Error('video never started playing');
  }
  console.log('\n===== SUBTITLE CUE LAYER =====');

  // ---- import a VTT and select it ----------------------------------------
  if (!(await openSubtitleMenu())) throw new Error('subtitle menu did not open');
  check('(a) subtitle menu opens on a real stream', true);
  // Feed the hidden file input from the page itself: a File in a DataTransfer
  // fires the same change event as the OS picker (CDP's setFileInputFiles is
  // unreliable in headless Edge with React's synthetic change handler).
  const imported = await evaluate(`(() => {
    const input = document.querySelector('.pro-player-root input[type=file]');
    if (!input) return false;
    const vtt = 'WEBVTT\\n\\n00:00:00.000 --> 01:00:00.000\\n' + ${JSON.stringify(CUE_TEXT)} + '\\n';
    const dt = new DataTransfer();
    dt.items.add(new File([vtt], 'QA subtitle test.vtt', { type: 'text/vtt' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return input.files.length === 1;
  })()`);
  check('(a) hidden file input accepts the VTT file', imported);
  // Import activates the track immediately (it also closes the menu), so the
  // cue layer must appear before we reopen the menu to check the listing.
  const activeAfterImport = await waitFor(`(() => { const el = document.querySelector('.ply-subtitle-layer'); return Boolean(el && el.textContent.includes('QA subtitle test')); })()`, 8000, 150);
  check('(a) imported VTT becomes active and renders in the custom cue layer', activeAfterImport);
  if (!(await openSubtitleMenu())) throw new Error('subtitle menu did not reopen after import');
  const listed = await waitFor(`[...document.querySelectorAll('.subtitle-menu .menu-option')].some((x) => /QA subtitle test/i.test(x.textContent || ''))`, 5000, 150);
  check('(a) imported VTT is listed in the subtitle menu', listed);
  if (!listed) throw new Error('imported track never appeared in the menu');
  check('(a) selecting the track keeps the custom cue layer', await pickCustomTrack());

  let snap = await playerSnapshot();
  check('(a) browser text track stays hidden (no native duplicate)', snap.trackMode === 'hidden', { mode: snap.trackMode, cues: snap.cueCount });
  check('(a) cue text is the imported line', String(snap.text || '').includes(CUE_TEXT), { text: snap.text });

  // ---- chrome visible: cue above the transport row -----------------------
  await wakeChrome();
  await sleep(450);
  snap = await playerSnapshot();
  const chromeVisible = /chrome-visible/.test(String(snap.chrome || ''));
  check('(b) chrome is visible for the collision check', chromeVisible, { chrome: snap.chrome });
  check('(b) cue layer stays visible with chrome showing', Boolean(snap.layer && String(snap.text || '').includes(CUE_TEXT)), { layer: snap.layer });
  check('(b) cue sits above the transport row (no overlap)', Boolean(snap.layer && snap.row && snap.layer.bottom <= snap.row.top + 1), { layer: snap.layer, row: snap.row });
  check('(b) cue is inside the viewport', Boolean(snap.layer && snap.layer.y >= 0 && snap.layer.bottom <= snap.viewport.h + 1 && snap.layer.x >= 0 && snap.layer.right <= snap.viewport.w + 1), { layer: snap.layer, viewport: snap.viewport });
  screenshots.push(await shot('subtitle-chrome-visible.png'));

  // ---- chrome auto-hides: the cue must remain ----------------------------
  await sleep(4300);
  const hidden = await playerSnapshot();
  check('(b) chrome auto-hides while the cue remains visible', /chrome-hidden/.test(String(hidden.chrome || '')) && Boolean(hidden.layer && String(hidden.text || '').includes(CUE_TEXT)), { chrome: hidden.chrome, layer: hidden.layer });
  screenshots.push(await shot('subtitle-chrome-hidden.png'));

  // ---- Off clears, re-select restores -----------------------------------
  if (!(await openSubtitleMenu())) throw new Error('subtitle menu did not reopen for Off');
  const off = await evaluate(`(() => {
    const b = [...document.querySelectorAll('.subtitle-menu .menu-option')].find((x) => (x.textContent || '').trim().startsWith('Off'));
    if (!b) return false; b.click(); return true;
  })()`);
  const cleared = off && await waitFor(`!document.querySelector('.ply-subtitle-layer')`, 5000, 150);
  check('(d) Off clears the cue layer', cleared);
  if (!(await openSubtitleMenu())) throw new Error('subtitle menu did not reopen for re-select');
  check('(d) re-selecting the track restores the cue layer', await pickCustomTrack());
  check('(d) no native track is left visible', (await playerSnapshot()).trackMode === 'hidden');

  // ---- console health ----------------------------------------------------
  const playerErrors = consoleErrors.filter((e) => /player|subtitle|track|webvtt|vtt/i.test(e));
  check('(e) no player-related console errors', playerErrors.length === 0, playerErrors.slice(0, 4));
} catch (e) {
  check('suite completed without throwing', false, String(e.message || e));
}

const failed = results.filter((r) => !r.pass);
console.log('\n  screenshots:');
screenshots.forEach((p) => console.log('    ' + p));
console.log(`  checks: ${results.length - failed.length}/${results.length} passed${failed.length ? ` — ${failed.length} FAILED` : ''}`);
console.log(`SUBTITLE VISUAL: ${failed.length === 0 && results.length > 0 ? 'PASS' : 'FAIL'}`);

ws.close();
await closeBrowser();
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
process.exit(failed.length === 0 && results.length > 0 ? 0 : 1);
