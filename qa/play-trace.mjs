// Play one title and trace it end to end: search result → detail → stream
// requests (status, time to first byte) → video state, plus the matching
// server-side resolver log when run against this machine.
// usage: node qa/play-trace.mjs <title>      (default: Drones)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { browserCleanup } from './tools/browser-cleanup.mjs';

const QUERY = process.argv[2] || 'Drones';
const BASE = process.env.BASE_URL || 'http://localhost:5000';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9531 + Math.floor(Math.random() * 300);
const PROFILE = path.join(os.tmpdir(), 'mf-play-' + Date.now());
const SHOTS = path.join(os.tmpdir(), 'mf-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const proc = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
// Ends the browser by its profile directory: ChildProcess.kill() here only
// reaches a launcher that has already exited (see tools/browser-cleanup.mjs).
const closeBrowser = browserCleanup(proc, PROFILE, EDGE);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function getWs() {
  for (let i = 0; i < 40; i++) {
    try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); const page = list.find(t => t.type === 'page'); if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl; } catch {}
    await sleep(300);
  }
  throw new Error('CDP not reachable — is Edge installed? Set EDGE_PATH if it is elsewhere.');
}
const ws = new WebSocket(await getWs());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const pending = new Map();
const reqs = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Network.requestWillBeSent') {
    const url = m.params.request.url || '';
    if (url.indexOf('/api/moviebox/stream') >= 0) {
      reqs.push({ id: m.params.requestId, url, range: m.params.request.headers.Range || m.params.request.headers.range || '', at: Date.now(), status: null, firstByteMs: null, doneMs: null, failed: null });
    }
  }
  if (m.method === 'Network.responseReceived') {
    const r = reqs.find(x => x.id === m.params.requestId);
    if (r) { r.status = m.params.response.status; r.firstByteMs = Date.now() - r.at; }
  }
  if (m.method === 'Network.loadingFinished') {
    const r = reqs.find(x => x.id === m.params.requestId);
    if (r) r.doneMs = Date.now() - r.at;
  }
  if (m.method === 'Network.loadingFailed') {
    const r = reqs.find(x => x.id === m.params.requestId);
    if (r) r.failed = m.params.errorText;
  }
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })); });
async function evaluate(expression) {
  try { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) return { error: (r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 300) }; return r.result.value; }
  catch (e) { return { error: e.message }; }
}
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE + '/' });
for (let i = 0; i < 120; i++) { await sleep(500); if ((await evaluate(`document.querySelectorAll('.home-shelf').length`)) >= 3) break; }
await sleep(1500);
await evaluate(`(() => { const b = document.querySelector('.vf-nav-search'); if (b) b.click(); })()`);
await sleep(700);
await evaluate(`(() => { const i = document.querySelector('.sr-panel input'); if (i) i.focus(); })()`);
await send('Input.insertText', { text: QUERY });
await sleep(1800);
console.log('search results:', JSON.stringify(await evaluate(`[...document.querySelectorAll('.sr-item')].slice(0, 5).map(e => (e.querySelector('.sr-item-title') || e).textContent.trim())`)));
await evaluate(`(() => { const it = document.querySelector('.sr-item'); if (it) it.click(); })()`);
await sleep(3500);
console.log('detail:', JSON.stringify(await evaluate(`({ title: (document.querySelector('.det-title, .det-page h1') || {}).textContent, buttons: [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width > 0).map(b => b.textContent.trim().slice(0, 18)).filter(Boolean).slice(0, 14) })`)));
const tPlay = Date.now();
await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => /^play$/i.test((x.textContent || '').trim()) && x.getBoundingClientRect().width > 0); if (b) b.click(); })()`);
let played = false;
for (let i = 0; i < 40; i++) {
  await sleep(2000);
  const s = await evaluate(`(() => { const v = document.querySelector('.pro-player-root video'); const txt = document.body.innerText; return { video: v ? { t: Math.round(v.currentTime * 10) / 10, readyState: v.readyState, paused: v.paused, width: v.videoWidth, mediaError: v.error ? v.error.code : 0 } : null, unavailable: /isn.t available/i.test(txt), playbackProblem: /Playback Problem/i.test(txt) }; })()`);
  console.log(`+${Math.round((Date.now() - tPlay) / 1000)}s`, JSON.stringify(s));
  if (s.video && s.video.t > 2) { played = true; break; }
  if (s.unavailable) break;
}
console.log('stream requests:');
reqs.forEach(r => console.log('  ', r.status, r.range, 'firstByte=' + (r.firstByteMs ?? '-') + 'ms', r.failed ? 'FAILED ' + r.failed : (r.doneMs ? 'total=' + r.doneMs + 'ms' : 'streaming'), r.url.slice(-58)));
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(SHOTS, 'play-trace.png'), Buffer.from(shot.data, 'base64'));
console.log(played ? `RESULT: PLAYING — first frames ≈ ${Date.now() - tPlay}ms after pressing Play` : 'RESULT: NOT PLAYING — see the states above and server.log ([StreamTiming])');
ws.close(); await closeBrowser();
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
process.exit(played ? 0 : 1);
