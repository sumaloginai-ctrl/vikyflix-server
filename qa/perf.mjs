// Performance probe — cold boot on an empty cache, then Play.
// usage: node qa/perf.mjs [desktop|mobile|tv] [dark|light] [warm]
//   e.g. node qa/perf.mjs desktop            cold: fresh profile, empty cache
//        node qa/perf.mjs desktop dark warm  warm: the profile of the previous
//                                             run, as a phone / TV app that
//                                             is reopened (catalog in IndexedDB)
//
// Boot   what is downloaded (bytes by type), when the first paint, the hero,
//        the first shelf and the complete catalog happen (stamped in the page
//        from navigation), every long task on the main thread, Total Blocking
//        Time, LCP, CLS, heap — split into "before the first shelf" (what
//        the visitor waits for) and "after" (background work).
// Play   opens a title page and presses Play: time until the player surface,
//        the player code and the first video frame; proves the on-demand
//        player bundle loads. Headless software rendering inflates absolute
//        times — compare runs on the same machine, not against a phone.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { browserCleanup } from './tools/browser-cleanup.mjs';
import path from 'node:path';

const [NAME = 'desktop', THEME = 'dark', MODE = 'cold'] = process.argv.slice(2);
const WARM = MODE === 'warm';
const VIEW = { desktop: [1280, 900, 1, false], mobile: [360, 800, 3, true], tv: [1920, 1080, 1, false] }[NAME] || [1280, 900, 1, false];
const BASE = process.env.BASE_URL || 'http://localhost:5000';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9840 + Math.floor(Math.random() * 100);
// A fixed profile folder per view: a cold run starts from an empty one and
// leaves it behind for the warm run that follows.
const PROFILE = path.join(os.tmpdir(), `mf-perf-${NAME}`);
if (!WARM) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) {} }
fs.mkdirSync(PROFILE, { recursive: true });
const proc = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', `--window-size=${VIEW[0]},${VIEW[1]}`, 'about:blank'], { stdio: 'ignore' });
// Ends the browser by its profile directory: ChildProcess.kill() here only
// reaches a launcher that has already exited (see tools/browser-cleanup.mjs).
const closeBrowser = browserCleanup(proc, PROFILE, EDGE);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const kb = (n) => (n / 1024).toFixed(1) + ' KB';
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
let seq = 0; const pending = new Map(); const reqs = new Map(); const t0 = Date.now();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Network.responseReceived') {
    const r = m.params.response;
    reqs.set(m.params.requestId, { url: r.url, type: m.params.type, status: r.status, bytes: 0, at: Date.now() - t0 });
  }
  if (m.method === 'Network.loadingFinished' && reqs.has(m.params.requestId)) reqs.get(m.params.requestId).bytes = m.params.encodedDataLength;
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { error: (r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 300) };
  return r.result.value;
};
const waitFor = async (expr, limitMs, stepMs = 100) => {
  const t = Date.now();
  while (Date.now() - t < limitMs) { if (await evaluate(expr).catch(() => false)) return Date.now() - t; await sleep(stepMs); }
  return null;
};

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('Performance.enable');
await send('Emulation.setDeviceMetricsOverride', { width: VIEW[0], height: VIEW[1], deviceScaleFactor: VIEW[2], mobile: VIEW[3] });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('vickyflix_theme', ${JSON.stringify(THEME)}); } catch (e) {}
(() => {
  window.__mfPerf = { longtasks: [], lcp: [], cls: 0, paints: {}, marks: {} };
  const keep = (type, fn) => { try { new PerformanceObserver(l => fn(l.getEntries())).observe({ type, buffered: true }); } catch (e) {} };
  keep('longtask', es => { for (const e of es) window.__mfPerf.longtasks.push({ start: Math.round(e.startTime), dur: Math.round(e.duration) }); });
  keep('largest-contentful-paint', es => { window.__mfPerf.lcp.push(...es.map(e => ({ t: Math.round(e.startTime), size: e.size, el: e.element ? String(e.element.className || e.element.tagName).slice(0, 40) : '' }))); });
  keep('layout-shift', es => { for (const e of es) if (!e.hadRecentInput) window.__mfPerf.cls += e.value; });
  keep('paint', es => { for (const e of es) window.__mfPerf.paints[e.name] = Math.round(e.startTime); });
  // Milestones, stamped from navigation the moment they first become true.
  const marks = window.__mfPerf.marks;
  const stamp = (name) => { if (marks[name] === undefined) marks[name] = Math.round(performance.now()); };
  const check = () => {
    const title = document.querySelector('.home-hero__title');
    if (title && title.textContent.trim().length > 1) stamp('heroTitle');
    if (document.querySelector('.home-shelf__title')) stamp('firstShelf');
    const n = document.querySelectorAll('.home-shelf__title').length;
    if (n >= 3) stamp('threeShelves');
    // "Complete" = the device has stamped a full sync (only the whole catalog
    // writes the stamp; the cold-start first page never does).
    try { if (localStorage.getItem('vikyflix_cached_catalog_synced_at')) stamp('fullCatalog'); } catch (e) {}
    if (marks.heroTitle !== undefined && marks.fullCatalog !== undefined) observer.disconnect();
  };
  const observer = new MutationObserver(check);
  observer.observe(document, { childList: true, subtree: true, characterData: true });
})();` });

// ---- Boot ----
// PERF_PROFILE=1 records a CPU profile of the boot and prints where the main
// thread's own time goes (self time per function), so a slow boot can be
// attributed instead of guessed at.
const profiling = process.env.PERF_PROFILE === '1';
if (profiling) await send('Profiler.enable'), await send('Profiler.setSamplingInterval', { interval: 500 }), await send('Profiler.start');
await send('Page.navigate', { url: BASE + '/' });
await waitFor(`(() => { const m = window.__mfPerf && window.__mfPerf.marks; return Boolean(m && m.heroTitle !== undefined && (m.fullCatalog !== undefined || ${WARM ? 'm.threeShelves !== undefined' : 'false'})); })()`, 90000, 100);
await sleep(9000);                                   // let images, layout and background work settle
const perf = await evaluate(`(() => { const p = window.__mfPerf; const n = performance.getEntriesByType('navigation')[0]; return JSON.stringify({ ...p, nav: n ? { ttfb: Math.round(n.responseStart), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), transfer: n.transferSize } : null, res: performance.getEntriesByType('resource').length }); })()`);
const heap = await send('Runtime.getHeapUsage').catch(() => null);
const p = JSON.parse(perf || '{}');
const byType = {};
for (const r of reqs.values()) { if (!r.bytes) continue; const t = r.type === 'Script' ? 'script' : r.type === 'Stylesheet' ? 'stylesheet' : r.type === 'Image' ? 'image' : r.type === 'Font' ? 'font' : (r.type === 'Fetch' || r.type === 'XHR') ? 'api' : 'other'; byType[t] = byType[t] || { bytes: 0, n: 0 }; byType[t].bytes += r.bytes; byType[t].n++; }
const total = Object.values(byType).reduce((s, t) => s + t.bytes, 0);
const lt = (arr) => arr.map(x => `${x.dur}ms@${x.start}`).join(' ');
const tbt = (arr) => arr.reduce((s, x) => s + Math.max(0, x.dur - 50), 0);
const lcp = (p.lcp || []).slice(-1)[0];

const out = [];
const scripts = [...reqs.values()].filter(r => r.type === 'Script' && r.bytes).sort((a, b) => b.bytes - a.bytes);
const mk = p.marks || {};
const at = (name) => (mk[name] === undefined ? 'not reached' : `${mk[name]}ms`);
out.push(`## PERF ${NAME} ${VIEW[0]}x${VIEW[1]} theme=${THEME} (${MODE} start, headless, software rendering)`);
out.push(`  first contentful paint ${p.paints['first-contentful-paint'] ?? '?'}ms · hero title ${at('heroTitle')} · first shelf ${at('firstShelf')} · three shelves ${at('threeShelves')} · full catalog shown ${at('fullCatalog')} · DOMContentLoaded ${p.nav?.dcl}ms · document ${kb(p.nav?.transfer || 0)}`);
out.push(`  downloaded: ${kb(total)} in ${Object.values(byType).reduce((s, t) => s + t.n, 0)} requests — ${Object.entries(byType).sort((a, b) => b[1].bytes - a[1].bytes).map(([t, v]) => `${t} ${kb(v.bytes)}/${v.n}`).join(' · ')}`);
out.push(`  scripts: ${scripts.map(r => `${r.url.split('/').pop().slice(0, 34)} ${kb(r.bytes)}${/VideoPlayer/.test(r.url) ? ` (on-demand player, first requested at ${r.at}ms)` : ''}`).join(' · ')}`);
const api = [...reqs.values()].filter(r => (r.type === 'Fetch' || r.type === 'XHR') && r.bytes).sort((a, b) => b.bytes - a.bytes).slice(0, 4);
out.push(`  api: ${api.map(r => `${r.url.replace(BASE, '').slice(0, 60)} ${kb(r.bytes)}@${r.at}ms`).join(' · ') || 'nothing'}`);
const firstShelf = mk.firstShelf;
const boot = (p.longtasks || []).filter(x => firstShelf === undefined || x.start <= firstShelf);
const after = (p.longtasks || []).filter(x => firstShelf !== undefined && x.start > firstShelf);
out.push(`  main thread until the first shelf: ${boot.length} long tasks, ${boot.reduce((s, x) => s + x.dur, 0)}ms blocked, TBT ${tbt(boot)}ms${boot.length ? ' — ' + lt(boot) : ''}`);
out.push(`  main thread after the first shelf:  ${after.length} long tasks, ${after.reduce((s, x) => s + x.dur, 0)}ms blocked, TBT ${tbt(after)}ms${after.length ? ' — ' + lt(after) : ''}`);
out.push(`  LCP ${lcp ? `${lcp.t}ms (${lcp.el || 'n/a'})` : 'n/a'} · CLS ${(p.cls || 0).toFixed(3)} · heap ${heap ? kb(heap.usedSize) : 'n/a'} · resources ${p.res ?? '?'}`);

// ---- Play ----
await evaluate(`(() => { const c = document.querySelector('.home-shelf [role="button"], .home-shelf article, .cine-card'); if (c) c.click(); })()`);
const detailMs = await waitFor(`Boolean(document.querySelector('.det-page'))`, 15000);
let play = 'title page did not open';
if (detailMs !== null) {
  await sleep(1200);
  const tPlay = Date.now();
  await evaluate(`(() => { const b = document.querySelector('.det-play-primary-btn'); if (b) b.click(); })()`);
  const bootMs = await waitFor(`Boolean(document.querySelector('.player-boot'))`, 1500, 20);
  const rootMs = await waitFor(`Boolean(document.querySelector('.pro-player-root'))`, 40000, 50);
  const videoMs = rootMs === null ? null : await waitFor(`(() => { const v = document.querySelector('.pro-player-root video'); return Boolean(v && v.currentTime > 0.5 && !v.paused); })()`, 45000, 250);
  const err = await evaluate(`(() => { const e = document.querySelector('.pro-player-root [class*="error"], .pro-player-root [role="alert"]'); return e ? (e.textContent || '').trim().slice(0, 80) : ''; })()`);
  const playerBytes = [...reqs.values()].filter(r => /VideoPlayer/.test(r.url)).reduce((s, r) => s + r.bytes, 0);
  play = `title page ${detailMs}ms · Play → boot state ${bootMs === null ? 'never shown (bundle already warm)' : bootMs + 'ms'} · player code ${rootMs === null ? '>40s' : rootMs + 'ms'} · first video frame ${videoMs === null ? 'not within 45s' : videoMs + 'ms'}${err ? ' · player said: "' + err + '"' : ''} · player bundle on the wire ${kb(playerBytes)}`;
}
out.push(`  play: ${play}`);
if (profiling) {
  const { profile } = await send('Profiler.stop');
  // Self time per function: samples on a node are charged to that node's call
  // frame; group by function name + file.
  const byId = new Map(profile.nodes.map(n => [n.id, n]));
  const self = new Map();
  const hit = new Map();                       // samples whose stack contains the function (total time)
  for (const s of profile.samples) {
    const n = byId.get(s); if (!n) continue;
    const f = n.callFrame;
    const name = `${f.functionName || '(anonymous)'} ${String(f.url || '').split('/').pop().split('?')[0].slice(0, 28)}:${f.lineNumber + 1}`;
    self.set(name, (self.get(name) || 0) + 1);
    const seen = new Set();
    for (let p = n; p; p = byId.get(p.parent)) { const pf = p.callFrame; const key = `${pf.functionName || '(anonymous)'} ${String(pf.url || '').split('/').pop().split('?')[0].slice(0, 28)}:${pf.lineNumber + 1}`; if (!seen.has(key)) { seen.add(key); hit.set(key, (hit.get(key) || 0) + 1); } }
  }
  const total = profile.samples.length;
  const ms = (n) => `${(n / total * 100).toFixed(1)}%`.padStart(6);
  out.push(`  --- main thread, ${total} samples (${Math.round(total * 0.5)}ms sampled at 0.5ms) — top self time:`);
  [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 26).forEach(([k, v]) => out.push(`     self ${ms(v)}  in-stack ${ms(hit.get(k) || 0)}  ${k}`));
}
console.log(out.join('\n'));
ws.close(); await closeBrowser();
// A cold run leaves its profile for the warm run; a warm run cleans up.
if (WARM) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) {} }
process.exit(0);
