// Player visual gate (owner field reports 2026-12-11, 2.11.3 portrait player).
// ---------------------------------------------------------------------------
// The general ui-audit.mjs deliberately SKIPS `.pro-player-root` (text over
// live video cannot be contrast-measured), so the player had zero pixel /
// geometry validation and two portrait defects shipped: a full-bleed `cover`
// that cropped a 2.4:1 film to a ~19%-width sliver, and popovers anchored with
// `right:0` to the left-most top-bar icons, which pushed their left edge off
// screen ("UALITY / uto / 080p"). This suite is the player's gate.
//
// Runs a REAL stream (MovieBox "Drones", 1920x800 — a wide source) in the
// player and asserts, at portrait 360x800 and 390x844 and landscape 1280x900:
//   (a) the <video> rect is inside the viewport;
//   (b) wide sources open "cinematic": rendered width == viewport width and
//       the visible fraction of the source frame >= 90% (no cover crop);
//   (c) one tap on the size control switches to true cover crop;
//   (d) every player popover (audio, quality, speed, subtitles) is fully
//       inside the viewport with a >=12px margin on all four sides;
//   (e) a quality switch unmounts the quality menu (no stale panel over the
//       buffering state) and the ambient poster backdrop is present;
//   plus the portrait geometry repeat at 390x844 and a landscape regression
//   (one-row chrome, no portrait ambient, video inside the viewport).
//
// Plain Node, no npm deps: drives a local Edge/Chrome over CDP exactly like
// qa/flows.mjs. Server must be running (BASE_URL, default localhost:5000).
// Usage: node qa/player-visual.mjs
//   env: BASE_URL, EDGE_PATH
// Exit: 0 = PASS, 1 = FAIL (prints per-check lines and screenshot paths).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { browserCleanup } from './tools/browser-cleanup.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:5000';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9900 + Math.floor(Math.random() * 90);
const PROFILE = path.join(os.tmpdir(), 'mf-player-visual-' + Date.now());
const SHOTS = path.join(os.tmpdir(), 'mf-shots');
const TITLE_QUERY = 'Drones';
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
  pending.set(id, {
    resolve: res,
    reject: rej
  });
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

// ---- result bookkeeping (qa/flows.mjs style) ------------------------------
const results = [];
const screenshots = [];
function check(name, pass, detail) {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${pass || detail == null ? '' : '  → ' + JSON.stringify(detail)}`);
  return Boolean(pass);
}
const fatal = (msg) => {
  console.error(`\n  FAIL  ${msg}`);
  console.log('PLAYER VISUAL: FAIL');
  process.exitCode = 1;
};

// ---- viewport + player helpers -------------------------------------------
const setViewport = async (w, h, dsf, mobile) => {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dsf, mobile });
  await sleep(900); // orientation listeners + CSS media queries settle
};

const wakeChrome = async () => {
  await evaluate(`(() => { const r = document.querySelector('.pro-player-root'); if (r) r.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); })()`);
  await sleep(250);
};

// Geometry + presentation snapshot of the live player.
const SNAPSHOT = `(() => {
  const root = document.querySelector('.pro-player-root');
  if (!root) return { error: 'no player root' };
  const v = root.querySelector('video');
  if (!v) return { error: 'no video' };
  const r = v.getBoundingClientRect();
  const cs = getComputedStyle(v);
  const vw = innerWidth, vh = innerHeight;
  const iw = v.videoWidth, ih = v.videoHeight;
  // Fraction of the SOURCE FRAME that is actually visible in the element box.
  let visibleFraction = 0;
  if (iw > 0 && ih > 0 && r.width > 0 && r.height > 0) {
    const fit = cs.objectFit;
    const scale = fit === 'cover' ? Math.max(r.width / iw, r.height / ih)
      : fit === 'fill' ? 0.5 * (r.width / iw + r.height / ih)
      : Math.min(r.width / iw, r.height / ih);
    const frameW = iw * scale, frameH = ih * scale;
    visibleFraction = Math.min(1, r.width / frameW) * Math.min(1, r.height / frameH);
  }
  const ambient = root.querySelector('.ply-portrait-ambient');
  const ambientImg = ambient && ambient.querySelector('img');
  const ambientCs = ambient && getComputedStyle(ambient);
  const titleInfo = root.querySelector('.top-title-info');
  const quick = root.querySelector('.top-bar-quick-actions');
  const tr = titleInfo && titleInfo.getBoundingClientRect();
  const qr = quick && quick.getBoundingClientRect();
  return {
    viewport: { w: vw, h: vh },
    portrait: matchMedia('(orientation: portrait)').matches,
    rect: { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) },
    intrinsic: { w: iw, h: ih, aspect: iw > 0 && ih > 0 ? +(iw / ih).toFixed(4) : 0 },
    videoClass: v.className,
    objectFit: cs.objectFit,
    visibleFraction: +visibleFraction.toFixed(4),
    ambient: ambient ? { present: true, rect: (() => { const a = ambient.getBoundingClientRect(); return { x: +a.x.toFixed(1), y: +a.y.toFixed(1), w: +a.width.toFixed(1), h: +a.height.toFixed(1) }; })(), hasPoster: Boolean(ambientImg && ambientImg.getAttribute('src')), poster: ambientImg ? ambientImg.getAttribute('src') : null, imgFilter: ambientImg ? getComputedStyle(ambientImg).filter : null, background: ambientCs ? ambientCs.backgroundImage.slice(0, 100) : null } : { present: false },
    oneRowChrome: Boolean(tr && qr && tr.top < qr.bottom && qr.top < tr.bottom),
    openMenus: [...root.querySelectorAll('.floating-menu')].length
  };
})()`;

const MENU_SNAPSHOT = `(() => {
  const menu = document.querySelector('.pro-player-root .floating-menu');
  if (!menu) return { error: 'no menu' };
  const r = menu.getBoundingClientRect();
  const cs = getComputedStyle(menu);
  const bg = cs.backgroundColor || '';
  const m = bg.match(/rgba?\\(([^)]+)\\)/);
  const alpha = m ? (m[1].split(',').length === 4 ? Number(m[1].split(',')[3]) : 1) : 0;
  return {
    cls: menu.className,
    rect: { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) },
    count: document.querySelectorAll('.pro-player-root .floating-menu').length,
    bg,
    alpha,
    backdrop: cs.backdropFilter || cs.webkitBackdropFilter || ''
  };
})()`;

const openMenu = async (labelPrefix) => {
  await wakeChrome();
  const clicked = await evaluate(`(() => {
    const root = document.querySelector('.pro-player-root');
    if (!root) return false;
    const b = [...root.querySelectorAll('.top-bar-quick-actions button')]
      .find((x) => (x.getAttribute('aria-label') || '').startsWith(${JSON.stringify(labelPrefix)}));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!clicked) return { error: 'menu button not found: ' + labelPrefix };
  await waitFor(`Boolean(document.querySelector('.pro-player-root .floating-menu'))`, 3000, 100);
  await sleep(350); // entrance settled
  return evaluate(MENU_SNAPSHOT);
};

const closeMenu = async (labelPrefix) => {
  await evaluate(`(() => {
    const root = document.querySelector('.pro-player-root');
    const b = root && [...root.querySelectorAll('.top-bar-quick-actions button')]
      .find((x) => (x.getAttribute('aria-label') || '').startsWith(${JSON.stringify(labelPrefix)}));
    if (b) b.click();
  })()`);
  await waitFor(`!document.querySelector('.pro-player-root .floating-menu')`, 2000, 100);
  await sleep(200);
};

const insideViewport = (rect, vw, vh, margin = 12) => rect.x >= margin - 0.25 && rect.right <= vw - margin + 0.25
  && rect.y >= margin - 0.25 && rect.bottom <= vh - margin + 0.25;

const rectStr = (rect) => `[${rect.x},${rect.y} ${rect.w}x${rect.h} → r${rect.right},b${rect.bottom}]`;

const POPOVERS = [
  ['audio edition', 'Audio edition'],
  ['quality', 'Streaming quality'],
  ['speed', 'Playback speed'],
  ['subtitles', 'Subtitles']
];

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await setViewport(360, 800, 3, true);

  // ---- open a real stream -------------------------------------------------
  await send('Page.navigate', { url: BASE + '/' });
  const shelves = await waitFor(`document.querySelectorAll('.home-shelf__title').length >= 3`, 45000, 400);
  if (!shelves) throw new Error('app never rendered its shelves');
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
  const gotMeta = await waitFor(`(() => { const v = document.querySelector('.pro-player-root video'); return Boolean(v && v.videoWidth > 0); })()`, 90000, 500);
  if (!gotMeta) throw new Error('video never reported metadata (stream did not resolve)');
  await waitFor(`(() => { const v = document.querySelector('.pro-player-root video'); return Boolean(v && v.readyState >= 2 && v.currentTime > 0.2); })()`, 90000, 500);
  await wakeChrome();

  // =========================================================================
  // PORTRAIT 360x800 — cinematic default
  // =========================================================================
  console.log('\n===== PLAYER VISUAL 360x800 (portrait) =====');
  let snap = await evaluate(SNAPSHOT);
  if (snap.error) throw new Error('snapshot: ' + snap.error);
  check('(a) video rect inside the 360x800 viewport', insideViewport(snap.rect, 360, 800, 0) && snap.rect.x >= 0 && snap.rect.y >= 0 && snap.rect.right <= 360 + 1 && snap.rect.bottom <= 800 + 1, snap.rect);
  check('source is a real wide frame (aspect >= 1)', snap.intrinsic.aspect >= 1, snap.intrinsic);
  check('(b) wide source opens cinematic: rendered width == viewport width', Math.abs(snap.rect.w - 360) <= 1, { rect: snap.rect, viewport: snap.viewport });
  check('(b) default visible crop fraction >= 90% (full frame, no cover crop)', snap.visibleFraction >= 0.9, { visibleFraction: snap.visibleFraction, objectFit: snap.objectFit });
  check('(b) default presentation uses fit-to-width contain (not cover)', snap.objectFit === 'contain' && /mode-cinematic/.test(snap.videoClass), { objectFit: snap.objectFit, cls: snap.videoClass });
  const centerOffset = Math.abs((snap.rect.y + snap.rect.h / 2) - 800 / 2);
  check('cinematic frame is vertically centred', centerOffset <= 2, { centerOffset: +centerOffset.toFixed(1) });
  check('(b) ambient poster backdrop fills the screen behind the frame', snap.ambient.present && snap.ambient.hasPoster && Math.abs(snap.ambient.rect.h - 800) <= 1 && /blur/.test(String(snap.ambient.imgFilter)), { ambient: snap.ambient });
  screenshots.push(await shot('portrait-cinematic.png'));

  // ---- (c) size control: cinematic -> cover crop --------------------------
  const beforeTap = await evaluate(`document.querySelector('.pro-player-root [aria-label^="Screen Size"]')?.getAttribute('aria-label')`);
  await evaluate(`(() => { const b = document.querySelector('.pro-player-root [aria-label^="Screen Size"]'); if (b) b.click(); })()`);
  await sleep(500);
  snap = await evaluate(SNAPSHOT);
  check('(c) tapping the size control switches to cover crop', snap.objectFit === 'cover' && /mode-cover/.test(snap.videoClass), { objectFit: snap.objectFit, cls: snap.videoClass, from: beforeTap });
  check('(c) cover crop still fills the viewport', snap.rect.w >= 360 - 1 && snap.rect.h >= 800 - 1, snap.rect);
  check('(c) cover crop is explicit (visible fraction < 90% proves a real crop)', snap.visibleFraction < 0.9, { visibleFraction: snap.visibleFraction });
  screenshots.push(await shot('portrait-cover-toggled.png'));

  // Back to cinematic: cover -> contain -> cinematic (portrait cycle).
  await evaluate(`(() => { const b = document.querySelector('.pro-player-root [aria-label^="Screen Size"]'); if (b) b.click(); })()`);
  await sleep(300);
  await evaluate(`(() => { const b = document.querySelector('.pro-player-root [aria-label^="Screen Size"]'); if (b) b.click(); })()`);
  await sleep(500);
  snap = await evaluate(SNAPSHOT);
  check('size control cycles back to cinematic', /mode-cinematic/.test(snap.videoClass) && snap.objectFit === 'contain', { cls: snap.videoClass, objectFit: snap.objectFit });

  // ---- (d) every popover fully inside the viewport at 360x800 -------------
  for (const [name, prefix] of POPOVERS) {
    const menu = await openMenu(prefix);
    if (menu.error) { check(`(d) ${name} popover inside 360x800`, false, menu); continue; }
    const label = `(d) ${name} popover inside 360x800 ${rectStr(menu.rect)}`;
    check(label, insideViewport(menu.rect, 360, 800) && menu.count === 1, { rect: menu.rect, count: menu.count });
    // ERR-35 guard (owner field report 2026-12-15: video bled through the
    // glass QUALITY/SLEEP TIMER panel). Opaque + filter-free, always.
    check(`(d) ${name} popover is opaque at 360 (no video bleed)`, menu.alpha >= 0.95 && (!menu.backdrop || menu.backdrop === 'none'), { bg: menu.bg, alpha: menu.alpha, backdrop: menu.backdrop });
    if (name === 'quality') screenshots.push(await shot('portrait-quality-menu-open.png'));
    await closeMenu(prefix);
  }

  // ---- (e) quality switch: menu unmounts, no stale panel over buffering ---
  const qmenu = await openMenu('Streaming quality');
  const switched = await evaluate(`(() => {
    const items = [...document.querySelectorAll('.pro-player-root .quality-menu .menu-option')];
    const b = items.find((x) => /720p/i.test(x.textContent || ''));
    if (!b) return false; b.click(); return true;
  })()`);
  check('quality option 720p is clickable in the popover', switched, qmenu.rect);
  await sleep(400);
  const staleNow = await evaluate(`(() => {
    const root = document.querySelector('.pro-player-root');
    return { menus: root ? root.querySelectorAll('.floating-menu').length : 0, buffering: Boolean(root && root.querySelector('.player-buffering')) };
  })()`);
  check('(e) quality switch unmounts the menu (no stale panel)', staleNow.menus === 0, staleNow);
  const staleAfter = await evaluate(`(() => {
    const root = document.querySelector('.pro-player-root');
    return { menus: root ? root.querySelectorAll('.floating-menu').length : 0, buffering: Boolean(root && root.querySelector('.player-buffering')) };
  })()`);
  check('(e) no popover reappears while the stream reloads/buffers', staleAfter.menus === 0, staleAfter);
  // let the reloaded stream settle again for the second portrait width
  await waitFor(`(() => { const v = document.querySelector('.pro-player-root video'); return Boolean(v && v.videoWidth > 0 && v.readyState >= 2); })()`, 60000, 500);
  await sleep(600);

  // =========================================================================
  // PORTRAIT 390x844 — popover clamp at the second width
  // =========================================================================
  await setViewport(390, 844, 3, true);
  await wakeChrome();
  console.log('\n===== PLAYER VISUAL 390x844 (portrait) =====');
  snap = await evaluate(SNAPSHOT);
  check('(a) video rect inside the 390x844 viewport', snap.rect.x >= 0 && snap.rect.y >= 0 && snap.rect.right <= 390 + 1 && snap.rect.bottom <= 844 + 1, snap.rect);
  check('(b) wide source still cinematic at 390 (full width, no crop)', Math.abs(snap.rect.w - 390) <= 1 && snap.visibleFraction >= 0.9, { rect: snap.rect, visibleFraction: snap.visibleFraction, objectFit: snap.objectFit });
  for (const [name, prefix] of POPOVERS) {
    const menu = await openMenu(prefix);
    if (menu.error) { check(`(d) ${name} popover inside 390x844`, false, menu); continue; }
    check(`(d) ${name} popover inside 390x844 ${rectStr(menu.rect)}`, insideViewport(menu.rect, 390, 844) && menu.count === 1, { rect: menu.rect, count: menu.count });
    // ERR-35 guard: a translucent/glass menu lets the playing video bleed
    // through the panel on Android WebViews (owner field report 2026-12-15).
    const opaque = menu.alpha >= 0.95 && (!menu.backdrop || menu.backdrop === 'none');
    check(`(d) ${name} popover is opaque (no video bleed)`, opaque, { bg: menu.bg, alpha: menu.alpha, backdrop: menu.backdrop });
    await closeMenu(prefix);
  }

  // =========================================================================
  // LANDSCAPE 1280x900 — regression: base layout unchanged
  // =========================================================================
  await setViewport(1280, 900, 1, false);
  await wakeChrome();
  console.log('\n===== PLAYER VISUAL 1280x900 (landscape regression) =====');
  snap = await evaluate(SNAPSHOT);
  check('(a) landscape video rect inside the 1280x900 viewport', snap.rect.x >= 0 && snap.rect.y >= 0 && snap.rect.right <= 1280 + 1 && snap.rect.bottom <= 900 + 1, snap.rect);
  check('landscape keeps the ONE-row top bar', snap.oneRowChrome, { oneRowChrome: snap.oneRowChrome });
  check('landscape has no portrait ambient layer / cinematic class', !snap.ambient.present && !/mode-cinematic/.test(snap.videoClass), { ambient: snap.ambient.present, cls: snap.videoClass });
  screenshots.push(await shot('landscape.png'));

  // ---- console health -----------------------------------------------------
  check('no console errors during the player session', consoleErrors.length === 0, consoleErrors.slice(0, 4));
} catch (e) {
  check('suite completed without throwing', false, String(e.message || e));
}

// ---- summary --------------------------------------------------------------
const failed = results.filter((r) => !r.pass);
console.log('\n  screenshots:');
screenshots.forEach((p) => console.log('    ' + p));
console.log(`  checks: ${results.length - failed.length}/${results.length} passed${failed.length ? ` — ${failed.length} FAILED` : ''}`);
console.log(`PLAYER VISUAL: ${failed.length === 0 && results.length > 0 ? 'PASS' : 'FAIL'}`);

ws.close();
await closeBrowser();
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
process.exit(failed.length === 0 && results.length > 0 ? 0 : 1);
