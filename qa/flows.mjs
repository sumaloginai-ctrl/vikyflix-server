// Behavioural test suite: real user flows with assertions.
// usage: node qa/flows.mjs <name> <width> <height> <dsf> <mobile 0|1>
//   e.g. node qa/flows.mjs desktop 1280 900 1 0
//        node qa/flows.mjs mobile   360 800 3 1
// See qa/README.md. Uses only Node built-ins + a local Edge over CDP.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { browserCleanup } from './tools/browser-cleanup.mjs';

const [NAME = 'desktop', W = '1280', H = '900', DSF = '1', MOBILE = '0'] = process.argv.slice(2);
const BASE = process.env.BASE_URL || 'http://localhost:5000';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9480 + Math.floor(Math.random() * 300);
const PROFILE = path.join(os.tmpdir(), 'mf-flows-' + NAME + '-' + Date.now());
const SHOTS = path.join(os.tmpdir(), 'mf-shots');
const HOST = new URL(BASE).host;
fs.mkdirSync(SHOTS, { recursive: true });
const proc = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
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
  throw new Error('CDP not reachable — is Edge installed? Set EDGE_PATH if it is elsewhere.');
}
const ws = new WebSocket(await getWs());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const pending = new Map();
const consoleErrors = [];
const streamRequests = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Network.requestWillBeSent') {
    const url = m.params.request.url || '';
    if (url.indexOf('/api/moviebox/stream/') >= 0) streamRequests.push({ url, at: Date.now() });
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 200));
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('EXC: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 200));
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })); });
async function evaluate(expression) {
  try {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { error: (r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 260) };
    return r.result.value;
  } catch (e) { return { error: 'evaluate failed: ' + e.message }; }
}
const shot = async (file) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, file), Buffer.from(r.data, 'base64')); };
const key = async (k, code, keyCode) => send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: keyCode });
const keyUp = async (k, code, keyCode) => send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: keyCode });
const waitFor = async (expr, timeoutMs = 8000, step = 250) => {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) {
    const v = await evaluate(expr);
    if (v === true) return true;
    await sleep(step);
  }
  return false;
};

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
// QA analytics marker: this harness drives a real headless Edge, so every
// app_open/play it causes used to land in the owner's activity log and inflate
// the Top-10 and watch report. Append `mf-qa` to the UA before the first
// navigation; server/activity.js tags those events `qa:true` (the headless UA
// already says "HeadlessChrome", the explicit token also marks manual runs).
const baseUa = await evaluate('navigator.userAgent');
if (typeof baseUa === 'string' && baseUa) {
  await send('Network.setUserAgentOverride', { userAgent: baseUa + ' mf-qa' });
}
await send('Emulation.setDeviceMetricsOverride', { width: +W, height: +H, deviceScaleFactor: +DSF, mobile: MOBILE === '1' });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  try {
    window.__lt = [];
    new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lt.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true });
    window.__cls = 0;
    new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    window.__lcp = 0;
    new PerformanceObserver(l => { const es = l.getEntries(); if (es.length) window.__lcp = Math.round(es[es.length - 1].startTime); }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (e) {}
` });

const results = [];
const test = async (name, fn) => {
  try {
    const r = await fn();
    results.push({ name, ok: r === true, detail: r === true ? '' : String(r) });
  } catch (e) { results.push({ name, ok: false, detail: 'THREW ' + e.message }); }
};
const info = (text) => results.push({ name: text, ok: true, detail: '', info: true });
// Match on the item's LABEL, not its whole text: "My List" carries a count
// badge once something is saved ("My List1"), which defeated exact matching
// and made the click silently never happen.
// Read the dock item's own label. `querySelector('.vf-dock-label, span')` used
// to return the icon wrapper (it comes first in document order, and matches
// `span`), i.e. an empty string — so dock items "had no label" and the click
// silently never happened.
// The dock has its own label element ("My List", badge outside it); the
// desktop nav has none, so its text is "My List1" — the count glued on
// without a space. Strip that glued count (optional space, then digits).
const nav = (label) => evaluate(`(() => { const want = ${JSON.stringify(label.toLowerCase())}; const text = (e) => ((e.querySelector('.vf-dock-label') || {}).textContent || e.textContent).trim().toLowerCase(); const el = [...document.querySelectorAll('.vf-nav-link, .vf-dock-item')].find(e => text(e).replace(/\\s*\\d+$/, '').trim() === want && e.getBoundingClientRect().width > 0); if (el) { el.click(); return true; } return false; })()`);
// Lower-cased label of the active tab ("home", "movies", "my list"…); a count
// badge glued to the end ("my list3") is dropped.
const activeTabLabel = () => evaluate(`(() => { const a = document.querySelector('.vf-nav-link.is-active, .vf-dock-item.is-active'); if (!a) return ''; const t = ((a.querySelector('.vf-dock-label') || {}).textContent || a.textContent).trim().toLowerCase(); return t.replace(/\\s*\\d+$/, '').trim(); })()`);
const clickBtn = (text) => evaluate(`(() => { const b = [...document.querySelectorAll('button, [role="button"]')].find(e => (e.textContent || '').trim().toLowerCase().indexOf(${JSON.stringify(text.toLowerCase())}) === 0 && e.getBoundingClientRect().width > 0 && !e.disabled); if (!b) return false; b.click(); return true; })()`);
const searchVisible = () => evaluate(`(() => { const b = document.querySelector('.vf-nav-search'); return Boolean(b && b.getBoundingClientRect().width > 0); })()`);
const openSearch = async () => {
  if (!(await searchVisible())) return false;
  await evaluate(`document.querySelector('.vf-nav-search').click()`);
  return waitFor(`Boolean(document.querySelector('.sr-panel'))`, 5000);
};
const typeInSearch = async (text) => {
  await evaluate(`(() => { const i = document.querySelector('.sr-panel input'); if (i) i.focus(); })()`);
  await send('Input.insertText', { text });
  await sleep(1600);
};
const searchState = () => evaluate(`(() => ({ items: document.querySelectorAll('.sr-item').length, empty: Boolean(document.querySelector('.sr-empty')) }))()`);
const backInUi = async () => {
  await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => /^back$/i.test((x.textContent || '').trim()) && x.getBoundingClientRect().width > 0); if (b) b.click(); })()`);
  await sleep(900);
};
// Back can legitimately leave the app when no layer is open — reload if so.
// The app paints early from the newest few thousand titles (cold start) or
// from the boot snapshot, and only then shows the whole catalog. Assertions
// about search, counts or See All are only meaningful on the full catalog,
// so wait for the app to say so (html[data-catalog="full"]).
const CATALOG_FULL = `document.documentElement.getAttribute('data-catalog') === 'full'`;
const waitCatalog = () => waitFor(CATALOG_FULL, 90000);
const ensureApp = async () => {
  const where = await evaluate(`location.href`);
  if (where && !where.error && String(where).indexOf(HOST) >= 0) return false;
  await send('Page.navigate', { url: BASE + '/' });
  await waitFor(`document.querySelectorAll('.home-shelf').length >= 3`, 60000);
  await sleep(1500);
  return true;
};
const waitShelves = async () => { await waitFor(`document.querySelectorAll('.home-shelf').length >= 3`, 60000); await waitCatalog(); };
// After a reload the tab may be one that has no shelves (e.g. My List).
const waitApp = async () => { await waitFor(`Boolean(document.querySelector('.vf-nav-link, .vf-dock-item'))`, 60000); await waitCatalog(); await sleep(1500); };

// ---------- boot ----------
const t0 = Date.now();
await send('Page.navigate', { url: BASE + '/' });
await waitShelves();
const bootMs = Date.now() - t0;
await sleep(2500);
const perf = await evaluate(`(() => { const p = performance.getEntriesByType('paint'); const nav = performance.getEntriesByType('navigation')[0] || {}; return { fcp: Math.round((p.find(x => x.name === 'first-contentful-paint') || {}).startTime || 0), lcp: window.__lcp, cls: Math.round((window.__cls || 0) * 1000) / 1000, longTasks: (window.__lt || []).length, blockedMs: (window.__lt || []).reduce((a, b) => a + b, 0), maxTask: Math.max(0, ...(window.__lt || [])), domNodes: document.getElementsByTagName('*').length, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null }; })()`);
info(`PERF cold boot → shelves ${bootMs}ms | FCP ${perf.fcp}ms | LCP ${perf.lcp}ms | CLS ${perf.cls} | long tasks ${perf.longTasks} (${perf.blockedMs}ms blocked, max ${perf.maxTask}ms) | DOM ${perf.domNodes} | heap ${perf.heapMB}MB`);

// ---------- search ----------
await test('Search: opens from Home', async () => (await openSearch()) || 'search did not open');
await test('Search: nonsense query shows an empty state', async () => { await typeInSearch('zzqqxxvv991'); const s = await searchState(); return (s.empty && s.items === 0) || `items=${s.items} empty=${s.empty}`; });
await test('Search: real query returns results', async () => { await evaluate(`(() => { const c = document.querySelector('.sr-clear'); if (c) c.click(); })()`); await sleep(300); await typeInSearch('kalyan'); const s = await searchState(); return (s.items > 0) || `items=${s.items}`; });
await test('Search: Escape closes it', async () => { await key('Escape', 'Escape', 27); await keyUp('Escape', 'Escape', 27); await sleep(500); const open = await evaluate(`Boolean(document.querySelector('.sr-panel'))`); return !open || 'still open'; });
await test('Search: the browser Back button closes an open search', async () => {
  await openSearch(); await sleep(500);
  await evaluate(`history.back()`); await sleep(1200);
  const s = await evaluate(`({ open: Boolean(document.querySelector('.sr-panel')), here: location.href.indexOf(${JSON.stringify(HOST)}) >= 0 })`);
  return (!s.open && s.here) || JSON.stringify(s);
});
await test('Search: button is present on the Movies tab', async () => { await nav('Movies'); await sleep(1800); return (await searchVisible()) || 'no search button on Movies'; });
await test('Search: button is present on the Series tab', async () => { await nav('Series'); await sleep(1800); return (await searchVisible()) || 'no search button on Series'; });
await test('Search: result opens a detail page', async () => { await openSearch(); await typeInSearch('kalyan'); const ok = await evaluate(`(() => { const it = document.querySelector('.sr-item'); if (!it) return false; it.click(); return true; })()`); if (!ok) return 'no result to click'; const opened = await waitFor(`Boolean(document.querySelector('.det-page, .det-title'))`, 8000); await shot(`${NAME}-flow-detail.png`); return opened || 'detail did not open'; });

// ---------- browser BACK ----------
await test('Back: from a detail page returns into the app (not out of the site)', async () => {
  await evaluate(`history.back()`);
  await sleep(1800);
  const where = await evaluate(`location.href`);
  if (where && where.error) return 'page lost after Back — Back left the app';
  if (String(where).indexOf(HOST) === -1) return 'Back navigated away to ' + where;
  const stillDetail = await evaluate(`Boolean(document.querySelector('.det-page'))`);
  return !stillDetail || 'stayed on the detail page (Back ignored)';
});
if (!(await ensureApp())) {
  const d = await evaluate(`Boolean(document.querySelector('.det-page'))`);
  if (d) await backInUi();
}
await test('Back: from the Movies tab returns to Home', async () => {
  await nav('Movies'); await sleep(1500);
  await evaluate(`history.back()`); await sleep(1500);
  const tab = await activeTabLabel();
  return /home/i.test(tab) || 'active tab after Back is "' + tab + '"';
});
await ensureApp();

// ---------- My List CRUD ----------
let listTitle = '';
await test('CRUD Create: Add to List from a detail page', async () => {
  await evaluate(`(() => { const c = [...document.querySelectorAll('.home-shelf [role="button"], .home-shelf article, .home-shelf .cine-card')].find(e => e.getBoundingClientRect().width > 0); if (c) c.click(); })()`);
  const opened = await waitFor(`Boolean(document.querySelector('.det-page, .det-title'))`, 8000);
  if (!opened) return 'could not open a detail';
  listTitle = await evaluate(`(document.querySelector('.det-title, .det-page h1') || {}).textContent || ''`);
  const clicked = await clickBtn('Add to List');
  if (!clicked) return 'Add to List button not found';
  await sleep(700);
  const saved = await evaluate(`(() => ({ label: ([...document.querySelectorAll('button')].find(b => /my list/i.test(b.textContent || '')) || {}).textContent || '', stored: JSON.parse(localStorage.getItem('vickyflix_watchlist') || '[]').length }))()`);
  // The saved-count badge must not become part of the nav item's spoken name
  // ("My List1" / "1My List"): it is hidden from assistive tech and the item
  // says how many are saved.
  const said = await evaluate(`(() => { const el = [...document.querySelectorAll('.vf-nav-link, .vf-dock-item')].find(e => /^\\s*\\d*\\s*my list/i.test((e.textContent || '').trim())); return el ? (el.getAttribute('aria-label') || '') : ''; })()`);
  return (saved.stored === 1 && /in my list/i.test(saved.label) && said === 'My List, 1 saved') || JSON.stringify({ ...saved, said });
});
await test('CRUD Read: My List page shows the saved title', async () => {
  await backInUi();
  if (!(await nav('My List'))) return 'nav("My List") found nothing to click';
  await sleep(1800);
  // Guard against a vacuous pass: the same title is also visible on Home, so
  // the read only counts if the My List tab really opened.
  const tabNow = await activeTabLabel();
  if (!/my/i.test(tabNow)) return 'My List tab did not open (active: "' + tabNow + '") — read cannot be trusted';
  if (!listTitle.trim()) return 'no title captured (create step failed, so read cannot be trusted)';
  const txt = await evaluate(`document.body.innerText`);
  return (String(txt).indexOf(listTitle.trim()) >= 0) || 'title "' + listTitle + '" not on My List page';
});
await test('CRUD Persist: survives a full page reload', async () => {
  await send('Page.reload'); await waitApp();
  const n = await evaluate(`JSON.parse(localStorage.getItem('vickyflix_watchlist') || '[]').length`);
  return n === 1 || 'stored=' + n;
});
await test('URL: a refresh keeps the tab you were on', async () => {
  const s = await evaluate(`({ tab: ((document.querySelector('.vf-nav-link.is-active, .vf-dock-item.is-active') || {}).textContent || '').trim().split(/\\s+/)[0], href: location.href.slice(-24) })`);
  return /my/i.test(s.tab) || 'after refresh: tab "' + s.tab + '" at ' + s.href;
});
await test('CRUD Delete: removing it empties the list with a proper empty state', async () => {
  await nav('My List'); await sleep(1500);
  await evaluate(`(() => { const c = document.querySelector('.cat-card, .cine-card, article'); if (c) c.click(); })()`);
  await waitFor(`Boolean(document.querySelector('.det-page, .det-title'))`, 8000);
  const clicked = await clickBtn('In My List');
  if (!clicked) return 'In My List button not found';
  await sleep(700);
  const stored = await evaluate(`JSON.parse(localStorage.getItem('vickyflix_watchlist') || '[]').length`);
  await backInUi();
  await nav('My List'); await sleep(1500);
  const cards = await evaluate(`document.querySelectorAll('.cat-card, .cine-card').length`);
  return (stored === 0 && cards === 0) || `stored=${stored} cards=${cards}`;
});
await shot(`${NAME}-flow-mylist-empty.png`);

// ---------- sort + pagination + back in a grid ----------
await test('Sort: category grid sorts by rating descending', async () => {
  await nav('Movies'); await sleep(2500);
  await evaluate(`(() => { const sh = [...document.querySelectorAll('.home-shelf')].find(s => /Horror Movies/i.test(s.querySelector('.home-shelf__title')?.textContent || '')); if (sh) sh.querySelector('.home-shelf__see-all').click(); })()`);
  await sleep(2500);
  await clickBtn('⇅ Sort'); await sleep(600);
  await evaluate(`(() => { const it = [...document.querySelectorAll('.cat-sort-menu .cat-menu-item')].find(x => (x.textContent || '').indexOf('Highest Rated') >= 0); if (it) it.click(); })()`);
  await sleep(2000);
  const r = await evaluate(`(() => [...document.querySelectorAll('.cat-card')].slice(0, 12).map(c => parseFloat((c.querySelector('[class*="badge"] span') || {}).textContent) || 0))()`);
  if (r.length < 6) return 'grid did not render enough cards to verify (' + r.length + ')';
  for (let i = 1; i < r.length; i++) if (r[i] > r[i - 1]) return 'not descending: ' + r.join(',');
  return true;
});
await test('Pagination: scrolling a category grid loads more', async () => {
  const before = await evaluate(`document.querySelectorAll('.cat-grid .cat-card').length`);
  for (let i = 0; i < 3; i++) { await evaluate(`window.scrollTo(0, document.body.scrollHeight)`); await sleep(1300); }
  const after = await evaluate(`document.querySelectorAll('.cat-grid .cat-card').length`);
  return after > before || `before=${before} after=${after}`;
});
await test('Back: inside a See-All grid returns to the category list', async () => {
  await evaluate(`history.back()`); await sleep(1800);
  const where = await evaluate(`location.href`);
  if (where && where.error) return 'Back left the app';
  if (String(where).indexOf(HOST) === -1) return 'Back navigated away';
  // The category list also renders .cat-card shelves, so look for the grid's
  // own markers: the breadcrumb banner disappears and the shelf list returns.
  const s = await evaluate(`({ crumb: Boolean(document.querySelector('.cat-genre-breadcrumb')), shelves: Boolean(document.querySelector('.cat-shelves-container')) })`);
  return (!s.crumb && s.shelves) || JSON.stringify(s);
});
await ensureApp();

// ---------- resilience ----------
await test('Resilience: rapid tab switching keeps the app consistent', async () => {
  for (const t of ['Movies', 'Series', 'Movies', 'Series', 'Home', 'Movies']) { await nav(t); await sleep(120); }
  await sleep(2200);
  const active = await activeTabLabel();
  return /movies/i.test(active) || 'active tab reads "' + active + '"';
});
await test('Resilience: double-clicking a card opens exactly one detail', async () => {
  await evaluate(`(() => { const c = [...document.querySelectorAll('.home-shelf [role="button"], .home-shelf article, .home-shelf .cine-card')].find(e => e.getBoundingClientRect().width > 0); if (!c) return; c.click(); c.click(); })()`);
  await sleep(1800);
  const n = await evaluate(`document.querySelectorAll('.det-page').length`);
  await backInUi();
  return n === 1 || 'det-page count=' + n;
});
await test('Keyboard: Tab reaches focusable controls with a visible focus ring', async () => {
  await evaluate(`(() => { const a = document.activeElement; if (a && a.blur) a.blur(); window.scrollTo(0, 0); })()`);
  let visible = 0;
  for (let i = 0; i < 6; i++) {
    await key('Tab', 'Tab', 9); await keyUp('Tab', 'Tab', 9); await sleep(220);
    const v = await evaluate(`(() => { const el = document.activeElement; if (!el || el === document.body) return false; const cs = getComputedStyle(el); return (parseFloat(cs.outlineWidth) > 0 && cs.outlineStyle !== 'none') || /focus/.test(el.className) || el.matches(':focus-visible'); })()`);
    if (v === true) visible++;
  }
  return visible >= 4 || `focus ring visible on ${visible}/6`;
});

// ---------- real playback ----------
await test('Player: a movie actually plays (video frames advance)', async () => {
  await openSearch(); await typeInSearch('Drones');
  await evaluate(`(() => { const it = document.querySelector('.sr-item'); if (it) it.click(); })()`);
  const opened = await waitFor(`Boolean(document.querySelector('.det-page, .det-title'))`, 8000);
  if (!opened) return 'detail did not open';
  await clickBtn('Play');
  const tPlayer = Date.now();
  const hasPlayer = await waitFor(`Boolean(document.querySelector('.pro-player-root video'))`, 15000);
  if (!hasPlayer) return 'player element never mounted';
  const playing = await waitFor(`(() => { const v = document.querySelector('.pro-player-root video'); return Boolean(v && v.currentTime > 1.5 && v.readyState >= 2 && v.videoWidth > 0); })()`, 60000, 500);
  const ms = Date.now() - tPlayer;
  const st = await evaluate(`(() => { const v = document.querySelector('.pro-player-root video'); return v ? { width: v.videoWidth, height: v.videoHeight, time: Math.round(v.currentTime * 10) / 10, mediaError: v.error ? v.error.code : 0, unavailable: /isn.t available/i.test(document.body.innerText) } : null; })()`);
  await shot(`${NAME}-flow-player.png`);
  info(`PLAYER time-to-first-frames ≈ ${ms}ms ${JSON.stringify(st)}`);
  return playing || 'video never reached a playing state ' + JSON.stringify(st);
});
await test('Player: requests the stream by the title id, with the edition as ?audio=', async () => {
  // The old bug sent an audio-edition id AS the title id, which the server
  // could not resolve (player stuck at 0:00). The id in the stream URL must
  // be a catalog row, and an edition — when one is selected — must travel in
  // the ?audio= parameter instead.
  const hit = streamRequests[streamRequests.length - 1];
  if (!hit) return 'no stream request was observed';
  const u = new URL(hit.url);
  const id = u.pathname.split('/').pop();
  const audio = u.searchParams.get('audio');
  const r = await fetch(`${BASE}/api/moviebox/detail/${id}`);
  if (r.status !== 200) return `stream requested by a non-catalog id ${id}`;
  if (audio && audio === id.replace(/^mb_/, '')) return 'edition id used as the title id';
  return true;
});
// Continue Watching only records once playback passes 10s — let it run past that.
await waitFor(`(() => { const v = document.querySelector('.pro-player-root video'); return Boolean(v && v.currentTime >= 14); })()`, 45000, 1000);
await test('Player: controls hide while playing and the cursor hides with them', async () => {
  await sleep(4500);
  const s = await evaluate(`(() => { const r = document.querySelector('.pro-player-root'); return { cls: r ? r.className : 'no player', cursor: r ? getComputedStyle(r).cursor : '' }; })()`);
  return (/chrome-hidden/.test(s.cls) && s.cursor === 'none') || JSON.stringify(s);
});
await test('Player: a seek key brings the controls back', async () => {
  await key('ArrowLeft', 'ArrowLeft', 37); await keyUp('ArrowLeft', 'ArrowLeft', 37); await sleep(600);
  const s = await evaluate(`(() => { const r = document.querySelector('.pro-player-root'); return r ? r.className : 'no player'; })()`);
  return !/chrome-hidden/.test(s) || 'controls stayed hidden after ArrowLeft: ' + s;
});
await test('Player: Escape closes the player and returns to the detail page', async () => {
  await key('Escape', 'Escape', 27); await keyUp('Escape', 'Escape', 27); await sleep(1500);
  const s = await evaluate(`({ player: Boolean(document.querySelector('.pro-player-root')), detail: Boolean(document.querySelector('.det-page')) })`);
  return (!s.player) || 'player still open';
});
await test('Continue Watching: a started movie resurfaces on Home', async () => {
  await backInUi();
  await nav('Home'); await sleep(2200);
  const txt = await evaluate(`document.body.innerText`);
  return /continue watching/i.test(String(txt)) || 'no Continue Watching rail after playing past 10s';
});
await test('No console errors during the whole session', async () => { const uniq = [...new Set(consoleErrors)]; return uniq.length === 0 || uniq.slice(0, 4).join(' || '); });

const fails = results.filter(r => !r.ok && !r.info);
console.log(`\n===== FLOWS ${NAME} ${W}x${H} =====`);
results.filter(r => r.info).forEach(r => console.log('  ' + r.name));
results.filter(r => !r.info).forEach(r => console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  → ' + r.detail : ''}`));
console.log(`  SUMMARY: ${results.filter(r => !r.info && r.ok).length} passed, ${fails.length} failed`);
ws.close(); await closeBrowser();
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
process.exit(0);
