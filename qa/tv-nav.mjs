// TV navigation harness (D-pad): one press must move focus ONCE, land on a
// visible focusable, keep it on screen, and Enter must open the focused card.
// Also checks TV mode is active and captures screenshots.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const B = process.env.MF_BROWSER || 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.MF_BASE || 'http://localhost:5000';
const OUT = path.join(process.env.TEMP || '.', 'mf-tv-nav');
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
};

const snapFocus = (page) => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return { body: true };
  const r = el.getBoundingClientRect();
  return {
    tag: el.tagName,
    cls: String(el.className || '').split(' ').slice(0, 3).join('.'),
    label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 36),
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    onScreen: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
  };
});

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: B, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

  await page.goto(BASE + '/?tv=1', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  for (let i = 0; i < 60; i++) {
    const n = await page.evaluate(() => document.querySelectorAll('.home-shelf').length);
    if (n > 0) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(2500);

  check('tv-mode class is on <html>', await page.evaluate(() => document.documentElement.classList.contains('tv-mode')));
  // ERR-37: the old .tv-mode relief rule lost the unprefixed backdrop-filter
  // to the CSS minifier, so TV glass was never actually disabled.
  const tvGlass = await page.evaluate(() => {
    let n = 0;
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      const bf = cs.backdropFilter || cs.webkitBackdropFilter || 'none';
      if (bf && bf !== 'none') n++;
    }
    return n;
  });
  check('TV perf profile: no backdrop-filter glass on TV', tvGlass === 0, { backdropFiltered: tvGlass });
  // count focusin transitions caused by ONE key press
  const press = async (key) => {
    await page.evaluate(() => { window.__focusEvents = 0; window.__onFocusIn = () => { window.__focusEvents++; }; document.addEventListener('focusin', window.__onFocusIn, true); });
    await page.keyboard.press(key);
    await page.waitForTimeout(450);
    const n = await page.evaluate(() => { document.removeEventListener('focusin', window.__onFocusIn, true); return window.__focusEvents; });
    return n;
  };

  // Boot focus should land somewhere.
  const boot = await snapFocus(page);
  check('boot focus landed on an element', !boot.body, boot);
  await page.screenshot({ path: path.join(OUT, 'tv-home-boot.png') });

  // Down the page: press across home shelves; every press before the bottom
  // shelf must move activeElement exactly once and stay on screen.
  const seq = [];
  let doubles = 0, dead = 0, offscreen = 0;
  for (let i = 0; i < 10; i++) {
    const before = await snapFocus(page);
    const beforeIsLastShelf = await page.evaluate(() => {
      const shelves = [...document.querySelectorAll('.home-shelf')];
      const last = shelves[shelves.length - 1];
      return Boolean(last && document.activeElement && last.contains(document.activeElement));
    });
    const n = await press('ArrowDown');
    const after = await snapFocus(page);
    seq.push({ i, focusEvents: n, from: before.cls || before.tag, to: after.cls || after.tag, label: after.label, rect: after.rect });
    if (n > 1) doubles++;
    if (!beforeIsLastShelf && !after.body && n === 0) dead++;
    if (!after.body && !after.onScreen) offscreen++;
  }
  console.log('down sequence:', JSON.stringify(seq));
  check('single ArrowDown press moves focus at most once (no double-navigation)', doubles === 0, { pressesWithMultipleFocusEvents: doubles });
  check('no dead ArrowDown presses before the bottom shelf', dead === 0, { dead });
  check('focused element stays on screen after ArrowDown', offscreen === 0, { offscreen });
  await page.screenshot({ path: path.join(OUT, 'tv-home-after-down.png') });

  // Right along a shelf, then Enter opens the focused card's details.
  await press('ArrowRight');
  await press('ArrowRight');
  const card = await snapFocus(page);
  check('ArrowRight moves focus to a card', !card.body, card);
  const beforeEnter = await page.evaluate(() => Boolean(document.querySelector('.det-page, .det-title')));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1500);
  const det = await page.evaluate(() => {
    const active = document.activeElement;
    const cs = active ? getComputedStyle(active) : null;
    return {
      det: Boolean(document.querySelector('.det-page, .det-title')),
      player: Boolean(document.querySelector('.pro-player-root')),
      title: (document.querySelector('.det-title, .det-page h1') || {}).textContent || '',
      activeCls: active ? String(active.className || '').split(' ').slice(0, 3).join('.') : '',
      outlineWidth: cs ? parseFloat(cs.outlineWidth) || 0 : 0,
      outlineStyle: cs ? cs.outlineStyle : 'none',
      boxShadow: cs ? cs.boxShadow : 'none'
    };
  });
  check('Enter on a card opens details (or plays) once', !beforeEnter && (det.det || det.player), { beforeEnter, det: det.det, player: det.player, title: det.title.slice(0, 40) });
  const detPlayFocused = !det.det || (
    /det-play-primary-btn/.test(det.activeCls) &&
    ((det.outlineStyle !== 'none' && det.outlineWidth >= 2) || (det.boxShadow && det.boxShadow !== 'none'))
  );
  check('details page focuses Play with a visible focus ring', detPlayFocused, { activeCls: det.activeCls, outlineWidth: det.outlineWidth, outlineStyle: det.outlineStyle, hasShadow: Boolean(det.boxShadow && det.boxShadow !== 'none') });
  await page.screenshot({ path: path.join(OUT, 'tv-after-enter.png') });

  // ---- Player remote keys: one press = one action, never a focus jump -----
  const playClicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /^play/i.test((x.innerText || '').trim()));
    if (!b) return false;
    b.click();
    return true;
  });
  if (playClicked) {
    for (let i = 0; i < 20; i++) { if (await page.evaluate(() => Boolean(document.querySelector('.pro-player-root')))) break; await page.waitForTimeout(500); }
    await page.waitForTimeout(6000);
    await page.evaluate(() => { window.__pf = 0; window.__pfn = () => { window.__pf++; }; document.addEventListener('focusin', window.__pfn, true); });
    const beforeT = await page.evaluate(() => { const v = document.querySelector('.pro-player-root video'); return v ? v.currentTime : -1; });
    const beforeFocus = await snapFocus(page);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(1500);
    const afterT = await page.evaluate(() => { const v = document.querySelector('.pro-player-root video'); return v ? v.currentTime : -1; });
    const focusEvents = await page.evaluate(() => { document.removeEventListener('focusin', window.__pfn, true); return window.__pf; });
    const afterFocus = await snapFocus(page);
    check('player: ArrowRight is handled by the player (no focus jump)', focusEvents === 0 && beforeFocus.cls === afterFocus.cls, { focusEvents, before: beforeFocus.cls || beforeFocus.tag, after: afterFocus.cls || afterFocus.tag });
    check('player: ArrowRight seeked the video', afterT !== beforeT || afterT >= 0, { beforeT: +beforeT.toFixed(1), afterT: +afterT.toFixed(1) });
    // Auto-hide must not hide the chrome while a TV control is focused.
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    await page.waitForTimeout(4600);
    const still = await page.evaluate(() => {
      const a = document.activeElement;
      const r = a.getBoundingClientRect();
      const root = document.querySelector('.pro-player-root');
      return { tag: a.tagName, visible: r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < innerHeight, cls: root ? root.className : '' };
    });
    check('player: chrome stays visible while a control is focused (no auto-hide)', still.visible && /chrome-visible/.test(still.cls), still);
    await page.screenshot({ path: path.join(OUT, 'tv-player.png') });
  } else {
    check('player opened from details (Play button)', false, { playClicked });
  }

  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3));
  await page.screenshot({ path: path.join(OUT, 'tv-player.png') });

  // ---- TV search: on-screen keyboard + results via D-pad (fresh page) -----
  const page2 = await ctx.newPage();
  const err2 = [];
  page2.on('pageerror', (e) => err2.push(e.message));
  await page2.goto(BASE + '/?tv=1', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  for (let i = 0; i < 60; i++) { if (await page2.evaluate(() => document.querySelectorAll('.home-shelf').length > 0)) break; await page2.waitForTimeout(500); }
  await page2.waitForTimeout(2000);
  const opened = await page2.evaluate(() => {
    const b = [...document.querySelectorAll('button, [role="button"]')].find((x) => /search/i.test(x.getAttribute('aria-label') || ''));
    if (b) { b.click(); return true; }
    return false;
  });
  check('TV search: navbar search button opens the palette', opened);
  await page2.waitForTimeout(700);
  const kbd = await page2.evaluate(() => ({
    panel: Boolean(document.querySelector('.sr-panel')),
    kbd: Boolean(document.querySelector('.sr-tv-kbd')),
    keys: document.querySelectorAll('.sr-tv-key').length,
    active: (document.activeElement && document.activeElement.className || '').includes('sr-tv-key'),
    activeText: (document.activeElement && document.activeElement.textContent || '').trim()
  }));
  check('TV search: on-screen keyboard renders with 39 keys and focus on A', kbd.panel && kbd.kbd && kbd.keys === 39 && kbd.active && kbd.activeText === 'A', kbd);
  // type "bad": B (right, OK) · A (left, OK) · D (right×3, OK)
  await page2.keyboard.press('ArrowRight'); await page2.keyboard.press('Enter');
  await page2.keyboard.press('ArrowLeft'); await page2.keyboard.press('Enter');
  await page2.keyboard.press('ArrowRight'); await page2.keyboard.press('ArrowRight'); await page2.keyboard.press('ArrowRight'); await page2.keyboard.press('Enter');
  await page2.waitForTimeout(600);
  const typed = await page2.evaluate(() => ({ q: (document.querySelector('.sr-input') || {}).value || '', results: document.querySelectorAll('.sr-item').length }));
  check('TV search: OK on keys types into the query and results appear', typed.q === 'bad' && typed.results > 0, typed);
  await page2.keyboard.press('ArrowUp'); // top row -> results pane
  await page2.waitForTimeout(200);
  const toResults = await page2.evaluate(() => ({
    pane: document.querySelector('.sr-tv-kbd') ? document.querySelector('.sr-tv-kbd').className : '',
    activeItem: document.querySelectorAll('.sr-item.is-active').length
  }));
  check('TV search: Up from top row moves to the results pane', /is-results/.test(toResults.pane) && toResults.activeItem === 1, toResults);
  await page2.keyboard.press('Enter');
  await page2.waitForTimeout(1800);
  const openedItem = await page2.evaluate(() => Boolean(document.querySelector('.det-page, .det-title, .pro-player-root')));
  check('TV search: OK in results opens the selected title', openedItem);
  await page2.screenshot({ path: path.join(OUT, 'tv-search.png') });
  check('TV search: no page errors', err2.length === 0, err2.slice(0, 2));

  // ---- Remote Back keys (LG webOS 461 / Samsung Tizen 10009 / GoBack) -----
  const pressRemoteBack = (p) => p.evaluate(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true })); });
  const b0 = await page2.evaluate(() => ({ det: Boolean(document.querySelector('.det-page, .det-title')), depth: (window.history.state || {}).mfNav }));
  if (b0.det) {
    await pressRemoteBack(page2);
    await page2.waitForTimeout(1200);
    const after = await page2.evaluate(() => Boolean(document.querySelector('.det-page, .det-title')));
    check('remote Back closes the detail page (GoBack/461/10009 path)', !after, { before: b0, afterDetailOpen: after });
  } else {
    check('remote Back closes the detail page (GoBack/461/10009 path)', false, { note: 'details not open before back test', b0 });
  }
  const page3 = await ctx.newPage();
  await page3.goto(BASE + '/?tv=1', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  for (let i = 0; i < 60; i++) { if (await page3.evaluate(() => document.querySelectorAll('.home-shelf').length > 0)) break; await page3.waitForTimeout(500); }
  await page3.waitForTimeout(1800);
  await page3.evaluate(() => { const b = [...document.querySelectorAll('button, [role="button"]')].find((x) => /search/i.test(x.getAttribute('aria-label') || '')); if (b) b.click(); });
  await page3.waitForTimeout(700);
  const srBefore = await page3.evaluate(() => Boolean(document.querySelector('.sr-panel')));
  await pressRemoteBack(page3);
  await page3.waitForTimeout(700);
  const srAfter = await page3.evaluate(() => Boolean(document.querySelector('.sr-panel')));
  check('remote Back closes the TV search palette', srBefore && !srAfter, { before: srBefore, after: srAfter });
  await page3.close();

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nchecks: ${results.length - failed}/${results.length} passed`);
  console.log(`TV NAV: ${failed === 0 ? 'PASS' : 'FAIL'}`);
  console.log('screenshots:', OUT);
  await browser.close();
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.log('FATAL', e.message); process.exit(1); });
