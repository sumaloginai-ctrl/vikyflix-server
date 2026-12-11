// UI/UX audit sweep: loads the app at a given viewport + theme, walks every
// tab (and a title page) and reports measured layout and legibility defects.
// usage: node qa/ui-audit.mjs <name> <width> <height> <dsf> <mobile 0|1> <dark|light>
//   e.g. node qa/ui-audit.mjs desktop 1280 900 1 0 dark
//        node qa/ui-audit.mjs mobile   360 800 3 1 light
//
// Checks
//   layout   horizontal overflow, elements spilling past the viewport,
//            truncated headings, touch targets under 44px (mobile)
//   content  broken images, images without an accessible name, unnamed buttons
//   contrast EVERY visible text element, measured against the pixels that are
//            actually rendered around its strokes (the text is hidden for one
//            frame and forced to magenta for another; the two frames are
//            compared) — so gradients, glass, scrims and imagery are accounted
//            for, not guessed from CSS. Text that is covered by a fixed
//            header, a rail mask or a sheet is not visible and is not counted.
//   runtime  console errors, failed / 4xx-5xx requests
// Text over live video (the player) is the one exclusion. See qa/README.md.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { browserCleanup } from './tools/browser-cleanup.mjs';
import zlib from 'node:zlib';

const [NAME = 'desktop', W = '1280', H = '900', DSF = '1', MOBILE = '0', THEME = 'dark'] = process.argv.slice(2);
const BASE = process.env.BASE_URL || 'http://localhost:5000';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9440 + Math.floor(Math.random() * 300);
const PROFILE = path.join(os.tmpdir(), 'mf-audit-' + NAME + '-' + THEME + '-' + Date.now());
const SHOTS = path.join(os.tmpdir(), 'mf-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const IS_MOBILE = MOBILE === '1';
const SCALE = +DSF;
const proc = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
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
const consoleErrors = []; const failedReq = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    consoleErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 220));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    consoleErrors.push('EXC: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 220));
  }
  if (m.method === 'Network.loadingFailed' && !m.params.canceled) failedReq.push(m.params.errorText);
  if (m.method === 'Network.responseReceived') {
    const s = m.params.response.status;
    if (s >= 400) failedReq.push(s + ' ' + m.params.response.url.slice(0, 110));
  }
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })); });
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { error: (r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 300) };
  return r.result.value;
}
// captureBeyondViewport is off on purpose. Chrome's default temporarily
// resizes the viewport to the full page for the shot; composited text that was
// just repainted (the forced-colour frame) then shows up at the wrong offset —
// rating digits appeared on top of the fixed header in early runs.
const screenshot = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })).data, 'base64');
const shot = async (file) => fs.writeFileSync(path.join(SHOTS, file), await screenshot());

// ---- Minimal PNG decoder (8-bit RGB/RGBA, non-interlaced) for pixel sampling ----
function decodePng(buf) {
  let p = 8, w = 0, h = 0, bpp = 4; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bpp = data[9] === 2 ? 3 : 4; if (data[8] !== 8) throw new Error('unsupported bit depth'); }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
      cur[x] = v & 255;
    }
    prev = cur;
  }
  return { w, h, bpp, data: out, px(x, y) { const i = (y * w + x) * bpp; return [out[i], out[i + 1], out[i + 2]]; } };
}
const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const contrast = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

// ---- Contrast pass -------------------------------------------------------
// Three reads per screen: the element boxes, a frame with the text hidden and
// a frame with the text forced to magenta. A pixel that differs between the
// two frames is a glyph stroke that really reaches the screen — so text that
// is scrolled under the fixed header, faded by a rail mask or covered by a
// sheet is excluded instead of being measured against whatever hides it. The
// background is then sampled from the pixels immediately around each stroke:
// what the eye resolves the letter against, scrim and photography included.
// (The player is the one exclusion: subtitles sit on live video.)
const HIDE_ID = 'mf-audit-hide-text';
const LOUD = '#ff00ff';
// paint: a colour, "transparent" (text hidden), or "" (the page as designed).
const setTextPaint = (paint) => evaluate(`(() => { let s = document.getElementById(${JSON.stringify(HIDE_ID)}); if (!s) { s = document.createElement('style'); s.id = ${JSON.stringify(HIDE_ID)}; document.head.appendChild(s); } s.textContent = ${paint ? `'[data-mf-c]{color:${paint} !important;-webkit-text-fill-color:${paint} !important;text-shadow:none !important;pointer-events:auto !important}'` : "''"}; })()`);
const COLLECT = `(() => {
  const SKIP = '.pro-player-root, [data-mf-c]';
  const out = [];
  let n = 0;
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest(SKIP)) continue;
    let hasText = false;
    for (const c of el.childNodes) if (c.nodeType === 3 && c.nodeValue.trim()) { hasText = true; break; }
    if (!hasText) continue;
    // Emoji and punctuation alone ("🆕", "•", "›") are glyphs, not text to be
    // read: WCAG 1.4.3 does not put a contrast floor on them.
    if (!/[\\p{L}\\p{N}]/u.test(el.textContent || '')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 2 || r.top > innerHeight - 2 || r.right < 2 || r.left > innerWidth - 2) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;
    const m = cs.color.match(/rgba?\\(([^)]+)\\)/);
    if (!m) continue;
    const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number);
    if (p.length > 3 && p[3] === 0) continue;
    // What reaches the screen is the colour under every ancestor's opacity
    // ("opacity: 0.75" on a quiet label is part of its contrast).
    let op = 1;
    for (let a = el; a && a.nodeType === 1 && op > 0; a = a.parentElement) { const o = parseFloat(getComputedStyle(a).opacity); if (!Number.isNaN(o)) op *= o; }
    // Nearest box that paints its own background — what the sample SHOULD read
    // on a flat surface. Text on artwork has none and is labelled as such.
    let box = el, painted = 'artwork';
    while (box && box !== document.documentElement) {
      const bg = getComputedStyle(box).backgroundColor;
      if (bg && !/rgba?\\([^)]*,\\s*0\\s*\\)$/.test(bg)) { painted = (typeof box.className === 'string' ? box.className.split(' ')[0] : box.tagName) + ' ' + bg; break; }
      box = box.parentElement;
    }
    const name = (typeof el.className === 'string' ? el.className.split(' ')[0] : el.tagName) || el.tagName;
    el.setAttribute('data-mf-c', String(n));
    // A glyph filled with a background gradient (background-clip: text) is not
    // painted in its CSS colour at all: its colour has to come from the pixels.
    const gradient = /rgba?\\([^)]*,\\s*0\\)$/.test(cs.webkitTextFillColor || '') && cs.backgroundImage !== 'none';
    out.push({ color: p.slice(0, 3), alpha: (p.length > 3 ? p[3] : 1) * op, size: parseFloat(cs.fontSize) || 14, bold: (parseInt(cs.fontWeight, 10) || 400) >= 600, text: (el.textContent || '').trim().slice(0, 30), name, parent: typeof el.parentElement?.className === 'string' ? el.parentElement.className.split(' ')[0] : '', painted, gradient });
    n++;
  }
  return JSON.stringify(out);
})()`;
// Element boxes [left, top, right, bottom], read either side of the captures:
// a rail that auto-scrolls or a late poster that shifts layout must not be
// measured at a stale position.
const RECTS = `JSON.stringify([...document.querySelectorAll('[data-mf-c]')].map(el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }))`;
const isStroke = (a, b, x, y) => { const i = (y * a.w + x) * a.bpp; for (let c = 0; c < 3; c++) if (Math.abs(a.data[i + c] - b.data[i + c]) >= 48) return true; return false; };
// Glyph strokes of one element: pixels that differ between the two frames,
// inside its box, as a flat [x, y, x, y, …] list in frame pixels.
function findStrokes(bgImg, loudImg, rect) {
  const S = SCALE, out = [];
  const x0 = Math.max(0, Math.floor(rect[0] * S)), y0 = Math.max(0, Math.floor(rect[1] * S));
  const x1 = Math.min(bgImg.w - 1, Math.ceil(rect[2] * S)), y1 = Math.min(bgImg.h - 1, Math.ceil(rect[3] * S));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (isStroke(bgImg, loudImg, x, y)) out.push(x, y);
  return out;
}
// Strokes inside a box are not necessarily THAT element's: text hidden under
// the fixed header shares its box with the header's own labels. So the page is
// asked, for a spread of the strokes, whether the topmost element at the point
// is the text (or a child / ancestor of it) or something covering it. Result
// per element: [one verdict per sampled point (1 = the text is on top), the
// first thing covering it]; every stroke inherits the verdict of the sampled
// stroke nearest to it in order.
const OWNED = (payload) => evaluate(`(() => {
  const els = [...document.querySelectorAll('[data-mf-c]')];
  return JSON.stringify(${JSON.stringify(payload)}.map(([idx, pts]) => {
    const t = els[idx]; const verdicts = []; let first = '';
    for (const [x, y] of pts) {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      const h = document.elementFromPoint(x, y);
      if (h && (h === t || t.contains(h) || h.contains(t))) verdicts.push(1);
      else { verdicts.push(0); if (!first) first = h ? (typeof h.className === 'string' && h.className ? h.className.split(' ')[0] : h.tagName) : 'nothing'; }
    }
    return [verdicts, first];
  }));
})()`);
const SAMPLE_POINTS = 24;
// A pixel that is pure background: identical (within a few units) in both
// frames. The fringe of an anti-aliased neighbour letter differs by less
// than the stroke threshold but is still darker than the surface — sampling
// it as "background" read 4.1:1 for a 5.7:1 label.
const isPure = (a, b, x, y) => { const i = (y * a.w + x) * a.bpp; for (let c = 0; c < 3; c++) if (Math.abs(a.data[i + c] - b.data[i + c]) >= 10) return false; return true; };
// The surface under an element, read from the pixels next to its own strokes.
// Returns
//   share  — how many of those pixels fall in the most frequent colour bin;
//   flat   — the mean colour of that bin when share >= 0.6, else null (text
//            over artwork or a gradient has no single colour to measure
//            against);
//   locals — one mean colour per stroke, for sampling over artwork.
// Bins are coarse (8 levels per channel) on purpose: the anti-aliased fringe
// of a thin glyph tints the pixels beside it by a few units, and a finer
// grid let that tint split one flat surface into several bins — every light
// tint or dock gradient then fell through to stroke sampling, which
// under-reports exactly the small dark text the check exists for.
// On a flat surface the contrast is the one of WCAG 1.4.3 — the text colour
// against the surface colour — and it is decided by the formula on the
// computed colour, the way axe and Lighthouse do it. Sampling means around
// thin dark letters on a light page read the fringe as background and
// under-reported: 4.2:1 for a 6.0:1 label, 2.7:1 for 5.5:1.
function surround(bgImg, loudImg, strokes, ownOf) {
  const step = Math.max(1, Math.round(SCALE));
  const bins = new Map(); let pure = 0;
  const locals = []; let sr = 0, sg = 0, sb = 0, sk = 0;
  for (let i = 0; i < strokes.length; i += 2) {
    if (!ownOf(i >> 1)) continue;
    const x = strokes[i], y = strokes[i + 1];
    let r = 0, g = 0, b = 0, k = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx * step, ny = y + dy * step;
      if (nx < 0 || ny < 0 || nx >= bgImg.w || ny >= bgImg.h || !isPure(bgImg, loudImg, nx, ny)) continue;
      const j = (ny * bgImg.w + nx) * bgImg.bpp;
      const pr = bgImg.data[j], pg = bgImg.data[j + 1], pb = bgImg.data[j + 2];
      r += pr; g += pg; b += pb; k++; pure++;
      const key = ((pr >> 5) << 10) | ((pg >> 5) << 5) | (pb >> 5);
      const bin = bins.get(key) || [0, 0, 0, 0];
      bin[0] += pr; bin[1] += pg; bin[2] += pb; bin[3]++;
      bins.set(key, bin);
    }
    if (k < 3) continue;
    locals.push([r / k, g / k, b / k]);
    sr += r; sg += g; sb += b; sk += k;
  }
  if (locals.length < 2) return { hidden: true };
  let best = null;
  for (const bin of bins.values()) if (!best || bin[3] > best[3]) best = bin;
  const share = best[3] / pure;
  return { hidden: false, locals, mean: [sr / sk, sg / sk, sb / sk], share, flat: share >= 0.6 ? [best[0] / best[3], best[1] / best[3], best[2] / best[3]] : null };
}
// ---- Minimal PNG encoder + zoomed strip, for AUDIT_DEBUG -------------------
// Each flagged element is saved as one image: as designed | text hidden |
// text forced to magenta, enlarged, so a failure can be judged by eye.
const CRC_TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (buf) => { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function encodePng(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3); }
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8); out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// `rect` is in CSS px ([left, top, right, bottom]); the crop is grown a little and scaled by nearest neighbour.
function panel(img, rect, grow, zoom) {
  const x0 = Math.max(0, Math.floor((rect[0] - grow) * SCALE)), y0 = Math.max(0, Math.floor((rect[1] - grow) * SCALE));
  const x1 = Math.min(img.w, Math.ceil((rect[2] + grow) * SCALE)), y1 = Math.min(img.h, Math.ceil((rect[3] + grow) * SCALE));
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
  const data = Buffer.alloc(w * zoom * h * zoom * 3);
  for (let y = 0; y < h * zoom; y++) for (let x = 0; x < w * zoom; x++) {
    const i = ((y0 + ((y / zoom) | 0)) * img.w + x0 + ((x / zoom) | 0)) * img.bpp, o = (y * w * zoom + x) * 3;
    data[o] = img.data[i]; data[o + 1] = img.data[i + 1]; data[o + 2] = img.data[i + 2];
  }
  return { w: w * zoom, h: h * zoom, data };
}
function strip(file, imgs, rect) {
  const span = rect[2] - rect[0];
  const zoom = span > 400 ? 1 : span > 200 ? 2 : 4, gap = 6;
  const panels = imgs.map((img) => panel(img, rect, 6, zoom));
  const w = panels.reduce((s, p) => s + p.w, 0) + gap * (panels.length - 1), h = Math.max(...panels.map((p) => p.h));
  const out = Buffer.alloc(w * h * 3, 255); let x = 0;
  for (const p of panels) { for (let y = 0; y < p.h; y++) p.data.copy(out, (y * w + x) * 3, y * p.w * 3, (y + 1) * p.w * 3); x += p.w + gap; }
  fs.writeFileSync(file, encodePng(w, h, out));
}
async function contrastPass(tag = 'pass') {
  const raw = await evaluate(COLLECT);
  if (raw && raw.error) return { error: raw.error };
  const items = JSON.parse(raw || '[]');
  if (!items.length) return { checked: 0, low: [], hidden: 0 };
  try {
    const low = []; let checked = 0, hidden = 0;
    let pending = items.map((it, idx) => ({ ...it, idx }));
    for (let round = 0; round < 4 && pending.length; round++) {
      // The page as designed, for glyphs whose colour no style declares
      // (gradient fills) and for the review strip.
      await setTextPaint(''); await sleep(90);
      const naturalPng = pending.some((it) => it.gradient) || process.env.AUDIT_DEBUG ? await screenshot() : null;
      await setTextPaint('transparent'); await sleep(90);
      const before = JSON.parse(await evaluate(RECTS));
      const bgPng = await screenshot();
      await setTextPaint(LOUD); await sleep(90);
      const loudPng = await screenshot();
      await setTextPaint('transparent');
      const after = JSON.parse(await evaluate(RECTS));
      const bgImg = decodePng(bgPng), loudImg = decodePng(loudPng);
      const naturalImg = naturalPng ? decodePng(naturalPng) : null;
      // AUDIT_DEBUG keeps the exact frames that were measured, per pass.
      if (process.env.AUDIT_DEBUG) {
        fs.writeFileSync(path.join(SHOTS, `audit-frame-${tag}-${round}-natural.png`), naturalPng);
        fs.writeFileSync(path.join(SHOTS, `audit-frame-${tag}-${round}-bg.png`), bgPng);
        fs.writeFileSync(path.join(SHOTS, `audit-frame-${tag}-${round}-loud.png`), loudPng);
        console.error(`     [debug] ${tag} r${round}: png ${bgImg.w}x${bgImg.h}, viewport ${await evaluate('innerWidth + "x" + innerHeight')}, dpr ${await evaluate('devicePixelRatio')}, scrollY ${await evaluate('scrollY')}, measuring ${pending.length}`);
      }
      const moved = []; const found = [];
      for (const it of pending) {
        const b = before[it.idx], a = after[it.idx];
        // The element slid while the frames were captured (smooth scroll still
        // settling, marquee rail, hero rotating): measure it again next round.
        if (!b || !a || b.some((v, i) => Math.abs(v - a[i]) > 0.5)) { moved.push(it); continue; }
        // Not (yet) on screen: an entrance fade that has not started, or text
        // kept for assistive tech only.
        if (it.alpha < 0.05) { hidden++; continue; }
        const strokes = findStrokes(bgImg, loudImg, b);
        if (strokes.length < 4) { hidden++; continue; }          // nothing of it reaches the screen
        found.push({ it, b, strokes });
      }
      // Which of those strokes are the element's own (not a label on top of it)?
      const stride = found.map(f => Math.max(1, Math.floor(f.strokes.length / 2 / SAMPLE_POINTS)));
      const own = JSON.parse(await OWNED(found.map((f, i) => [f.it.idx, Array.from({ length: Math.floor(f.strokes.length / 2 / stride[i]) }, (_, k) => [(f.strokes[2 * k * stride[i]] + 0.5) / SCALE, (f.strokes[2 * k * stride[i] + 1] + 0.5) / SCALE])])));
      if (process.env.AUDIT_DEBUG) console.error(`     [debug] own verdicts: ${found.slice(0, 12).map((f, i) => `${f.it.name}=${own[i][0].filter(Boolean).length}/${own[i][0].length}${own[i][1] ? '(' + own[i][1] + ')' : ''}@${[(f.strokes[0] + 0.5) / SCALE, (f.strokes[1] + 0.5) / SCALE]}`).join('  ')}`);
      const crops = [];
      const flag = (f, it, ratio, large, bg, how, fg) => {
        if (ratio >= (large ? 3 : 4.5)) return;
        low.push({ ratio: Math.round(ratio * 10) / 10, size: Math.round(it.size), text: it.text, bg: bg.map(Math.round).join(','), fg: fg ? fg.map(Math.round).join(',') : '', at: f.b.map(Math.round), where: (it.parent ? it.parent + ' > ' : '') + it.name, painted: it.painted, how });
        crops.push(f.b);
      };
      found.forEach((f, i) => {
        const it = f.it;
        const textColor = (bg) => [0, 1, 2].map(c => it.alpha * it.color[c] + (1 - it.alpha) * bg[c]);
        const ownStroke = (s) => own[i][0][Math.min(own[i][0].length - 1, (s / stride[i]) | 0)] === 1;
        const large = it.size >= 24 || (it.size >= 18.66 && it.bold);
        checked++;
        if (it.gradient && naturalImg) {
          // Each stroke pixel of the natural frame against the pixel under it
          // in the text-hidden frame. Pixels that barely differ are the
          // anti-aliased edge of the glyph, not its colour.
          const ratios = [];
          for (let s = 0; 2 * s < f.strokes.length; s++) {
            if (!ownStroke(s)) continue;
            const x = f.strokes[2 * s], y = f.strokes[2 * s + 1];
            const a = naturalImg.px(x, y), b = bgImg.px(x, y);
            if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 144) continue;
            ratios.push(contrast(a, b));
          }
          if (!ratios.length) { hidden++; checked--; return; }
          ratios.sort((p, q) => p - q);
          flag(f, it, ratios[Math.floor(ratios.length * 0.1)], large, bgImg.px(f.strokes[0], f.strokes[1]), 'gradient fill, measured from pixels', naturalImg.px(f.strokes[0], f.strokes[1]));
          return;
        }
        const m = surround(bgImg, loudImg, f.strokes, ownStroke);
        if (m.hidden) { hidden++; checked--; return; }
        if (m.flat) { flag(f, it, contrast(textColor(m.flat), m.flat), large, m.flat, 'flat surface', textColor(m.flat)); return; }
        // 10th percentile across the strokes: a word that is unreadable over
        // part of its background is still caught.
        const ratios = m.locals.map(bg => contrast(textColor(bg), bg)).sort((a, b) => a - b);
        flag(f, it, ratios[Math.floor(ratios.length * 0.1)], large, m.mean, 'sampled around strokes');
      });
      if (process.env.AUDIT_DEBUG && naturalImg) low.slice(low.length - crops.length).forEach((x, k) => { x.crop = `audit-low-${tag}-${k}.png`; strip(path.join(SHOTS, x.crop), [naturalImg, bgImg, loudImg], crops[k]); });
      pending = moved;
    }
    // Anything still moving after the last round was never measured; say so
    // instead of letting it vanish from the totals.
    if (pending.length) low.push({ ratio: 0, size: 0, text: `${pending.length} element(s) kept moving`, bg: '-', at: '', where: pending.map(x => x.name).filter((v, i, a) => a.indexOf(v) === i).slice(0, 4).join(','), painted: '', how: 'never measured: still moving' });
    return { checked, low, hidden };
  } finally {
    await evaluate(`(() => { const s = document.getElementById(${JSON.stringify(HIDE_ID)}); if (s) s.remove(); document.querySelectorAll('[data-mf-c]').forEach(e => e.removeAttribute('data-mf-c')); })()`);
  }
}

const LAYOUT = `(() => {
  const vw = innerWidth;
  const out = { theme: document.documentElement.getAttribute('data-theme') };
  out.docOverflowX = document.documentElement.scrollWidth - vw;
  const clippedByAncestor = (el) => {
    let p = el.parentElement;
    while (p && p !== document.body) {
      const o = getComputedStyle(p).overflowX;
      if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return true;
      p = p.parentElement;
    }
    return false;
  };
  const spill = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    if (r.right > vw + 1 && r.left < vw && !clippedByAncestor(el)) {
      spill.push((typeof el.className === 'string' ? el.className : el.tagName).split(' ')[0].slice(0, 34) + ' right=' + Math.round(r.right));
      if (spill.length >= 6) break;
    }
  }
  out.spill = spill;
  // Truncated headings. A few pixels of sub-line rounding is not truncation.
  const trunc = [];
  for (const el of document.querySelectorAll('h1,h2,h3,h4,.home-shelf__title,.cat-genre-heading,.cat-genre-sub,.lang-hub-name,.lang-hub-sub,.home-hero__title')) {
    if (el.closest('.home-shelf__track')) continue;      // rail card titles clamp by design
    const r = el.getBoundingClientRect();
    if (r.width < 4) continue;
    const cs = getComputedStyle(el);
    const cutX = el.scrollWidth > el.clientWidth + 3 && cs.overflowX !== 'visible';
    const cutY = el.scrollHeight > el.clientHeight + 6 && cs.overflowY !== 'visible';
    if (cutX || cutY) trunc.push((cutX ? 'X' : 'Y') + ':' + (el.textContent || '').trim().slice(0, 34));
  }
  out.truncated = trunc.slice(0, 8);
  const tiny = [];
  if (${IS_MOBILE ? 'true' : 'false'}) {
    const seen = new Set();
    for (const el of document.querySelectorAll('button, a[href], [role="button"], input, select')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 44 || r.width < 44) {
        const name = (el.getAttribute('aria-label') || el.textContent || el.className || el.tagName).trim().slice(0, 24);
        const key = name + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
        if (!seen.has(key)) { seen.add(key); tiny.push(key); }
      }
      if (tiny.length >= 10) break;
    }
  }
  out.tinyTargets = tiny;
  const imgs = [...document.querySelectorAll('img')];
  out.images = { total: imgs.length, broken: imgs.filter(i => i.complete && i.naturalWidth === 0 && i.src).length };
  out.imgNoAlt = imgs.filter(i => !i.getAttribute('alt') && !i.getAttribute('aria-label') && !i.getAttribute('role')).length;
  out.btnNoName = [...document.querySelectorAll('button')].filter(b => !(b.textContent || '').trim() && !b.getAttribute('aria-label') && !b.getAttribute('title') && b.getBoundingClientRect().width > 0).length;
  return JSON.stringify(out);
})()`;

const report = [];
const issues = { spill: [], truncated: [], tiny: [], lowContrast: [], brokenImgs: 0, imgNoAlt: 0, btnNoName: 0, overflowX: 0, checked: 0 };
async function audit(label, shots) {
  const d = JSON.parse(await evaluate(LAYOUT));
  // Contrast is measured across the first three screens of each page.
  let checked = 0, hidden = 0; const low = [];
  for (let step = 0; step < 3; step++) {
    await evaluate(`window.scrollTo(0, ${step} * Math.round(innerHeight * 0.85))`);
    await sleep(500);
    // Scrolling starts the entrance fades of the cards that come into view;
    // they are measured once they have finished, not half-way through.
    await settle();
    const c = await contrastPass(`${label.replace(/\s+/g, '-')}-s${step}`);
    if (c && c.error) { low.push('contrast pass failed: ' + c.error); break; }
    checked += c.checked; hidden += c.hidden || 0;
    c.low.forEach(x => low.push(x));
    if (c.checked === 0 && step > 0) break;
  }
  await evaluate(`window.scrollTo(0, 0)`);
  await sleep(500);
  if (shots) await shot(shots);
  const seen = new Set();
  const uniqLow = low.filter(x => { if (typeof x !== 'object') return true; const k = x.text + x.ratio; if (seen.has(k)) return false; seen.add(k); return true; });
  report.push(`  [${label}] overflowX=${d.docOverflowX} images=${d.images.total} broken=${d.images.broken} imgNoAlt=${d.imgNoAlt} btnNoName=${d.btnNoName} | contrast: ${checked} visible text elements checked (${hidden} hidden under overlays, not counted), ${uniqLow.length} below WCAG AA`);
  if (d.spill.length) report.push(`     SPILL: ${d.spill.join(' | ')}`);
  if (d.truncated.length) report.push(`     TRUNCATED: ${d.truncated.join(' | ')}`);
  if (d.tinyTargets.length) report.push(`     TINY (<44px): ${d.tinyTargets.join(' | ')}`);
  if (uniqLow.length) report.push(`     LOW CONTRAST: ${uniqLow.map(x => typeof x === 'string' ? x : `${x.ratio}:1 ${x.size}px "${x.text}" in <${x.where}> ${x.fg ? `rgb(${x.fg}) on ` : 'over '}rgb(${x.bg}) [${x.how}; nearest painted box: ${x.painted}]${process.env.AUDIT_DEBUG ? ` @${x.at} → ${x.crop || ''}` : ''}`).join(' | ')}`);
  issues.spill.push(...d.spill); issues.truncated.push(...d.truncated); issues.tiny.push(...d.tinyTargets);
  issues.lowContrast.push(...uniqLow); issues.brokenImgs += d.images.broken; issues.imgNoAlt += d.imgNoAlt; issues.btnNoName += d.btnNoName;
  issues.overflowX = Math.max(issues.overflowX, d.docOverflowX); issues.checked += checked;
}

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', { width: +W, height: +H, deviceScaleFactor: SCALE, mobile: IS_MOBILE });
// The theme is read from localStorage at boot — seed it before first load.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('vickyflix_theme', ${JSON.stringify(THEME)}); } catch (e) {}` });

const t0 = Date.now();
await send('Page.navigate', { url: BASE + '/' });
let readyMs = null;
for (let i = 0; i < 90; i++) {
  await sleep(500);
  const n = await evaluate(`document.querySelectorAll('.home-shelf').length`);
  if (typeof n === 'number' && n >= 3) { readyMs = Date.now() - t0; break; }
}
await sleep(2500);
// A dock item's own label element ("My List"); the desktop nav has none, so
// its text is used, with a glued-on count badge dropped ("My List1").
// `querySelector('.vf-dock-label, span')` returned the icon wrapper (first in
// document order) — an empty string — so every phone tab reported NAV NOT
// FOUND and phone audits only ever covered Home and a title page.
const nav = (label) => evaluate(`(() => { const want = ${JSON.stringify(label.toLowerCase())}; const text = (e) => ((e.querySelector('.vf-dock-label') || {}).textContent || e.textContent).trim().toLowerCase(); const el = [...document.querySelectorAll('.vf-nav-link, .vf-dock-item')].find(e => text(e).replace(/\\s*\\d+$/, '').trim() === want && e.getBoundingClientRect().width > 0); if (el) { el.click(); return true; } return false; })()`);
// Measure only a page at rest. Cards and hero text fade in; a capture taken
// half-way reads a semi-transparent chip under semi-transparent text and
// reports 4.1:1 for a pair that is 7:1 when settled. Finite animations and
// transitions (entrance fades, slides) must have finished; infinite,
// decorative ones (skeleton shimmer, logo glow) are ignored. The budget is
// 40 steps: big tabs stagger hundreds of card reveals (index × ~40 ms), and
// a 5 s cap measured the tail of the fade — light-theme "See all" and card
// meta read 4.1–4.5:1 mid-fade while their settled colours are 5.4–6.0:1.
const SETTLE_STEPS = 40;
const settle = async () => {
  for (let i = 0; i < SETTLE_STEPS; i++) {
    const busy = await evaluate(`(() => { const vh = window.innerHeight || 800; const loading = [...document.images].some(i => !i.complete && i.getBoundingClientRect().top < vh); if (loading) return true; if (!document.getAnimations) return false; return document.getAnimations().some(a => { if (a.playState !== 'running') return false; const timing = a.effect && a.effect.getTiming ? a.effect.getTiming() : null; if (timing && (timing.iterations === Infinity || timing.duration === Infinity)) return false; const target = a.effect && a.effect.target; return Boolean(target && target.getBoundingClientRect && target.getBoundingClientRect().width > 0); }); })()`);
    if (busy !== true) return true;
    await sleep(250);
  }
  return false;
};

report.push(`## UI AUDIT ${NAME} ${W}x${H} theme=${THEME}  cold→shelves: ${readyMs === null ? 'TIMEOUT>45s' : readyMs + 'ms'}`);
// AUDIT_PAGES=home,movies,detail narrows a run to the pages being worked on.
const ONLY = (process.env.AUDIT_PAGES || 'home,movies,series,genres,languages,mylist,detail').split(',').map(s => s.trim()).filter(Boolean);
const want = (key) => ONLY.includes(key);
if (want('home')) { await settle(); await audit('home', `${NAME}-${THEME}-home.png`); }
for (const [key, label] of [['movies', 'Movies'], ['series', 'Series'], ['genres', 'Genres'], ['languages', 'Languages'], ['mylist', 'My List']]) {
  if (!want(key)) continue;
  const ok = await nav(label);
  if (!ok) {
    // The phone dock has no Genres tab; genres are reached through Movies.
    report.push(IS_MOBILE && key === 'genres' ? `  [${key}] (no direct tab on phone — reached via the Movies sections)` : `  [${key}] NAV NOT FOUND`);
    continue;
  }
  await sleep(2800);
  const rested = await settle();
  await audit(key, key === 'movies' ? `${NAME}-${THEME}-movies.png` : key === 'languages' ? `${NAME}-${THEME}-languages.png` : null);
  if (!rested) report.push(`     (note: [${key}] was still animating after ${(SETTLE_STEPS * 0.25).toFixed(1)} s — transitional states may be measured)`);
}
// A title page: hero art over a blurred backdrop, then the body of the page.
if (want('detail')) {
  await nav('Movies'); await sleep(2000);
  await evaluate(`(() => { const c = document.querySelector('.home-shelf [role="button"], .home-shelf article'); if (c) c.click(); })()`);
  await sleep(3200);
  await settle();
  const onDetail = await evaluate(`Boolean(document.querySelector('.det-page'))`);
  if (onDetail) await audit('title page', `${NAME}-${THEME}-detail.png`);
  else report.push('  [title page] could not be opened');
}

report.push(`  console errors: ${consoleErrors.length}`);
[...new Set(consoleErrors)].slice(0, 6).forEach(e => report.push('     ' + e));
const badReq = [...new Set(failedReq)];
report.push(`  failed / 4xx-5xx requests: ${badReq.length}`);
badReq.slice(0, 8).forEach(e => report.push('     ' + e));
const count = issues.lowContrast.filter(x => typeof x === 'object').length;
report.push(`  TOTALS: ${issues.overflowX > 0 ? 'horizontal overflow; ' : ''}${issues.spill.length} spills; ${issues.truncated.length} truncated headings; ${issues.tiny.length} small targets; ${issues.brokenImgs} broken images; ${issues.imgNoAlt} images without alt; ${issues.btnNoName} unnamed buttons; ${count}/${issues.checked} text elements below AA contrast; ${consoleErrors.length} console errors; ${badReq.length} failed requests`);
console.log(report.join('\n'));
ws.close(); await closeBrowser();
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
process.exit(0);
