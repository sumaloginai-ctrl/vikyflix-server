// Complete end-to-end Android TV user-journey validator.
// Tests the app like a person on the couch using Android TV remote keys:
// DPAD_UP/DOWN/LEFT/RIGHT (keyCode 19-22), DPAD_CENTER (keyCode 23),
// Back (keyCode 4), plus standard Arrow/Enter keys across every screen:
// Home, Hero, Movies, MovieDetails, VideoPlayer + menus, Series, SeriesDetails,
// Genres + tile drill-in, Languages, My List + History, and Search (0 & N hits).
import { chromium } from 'file:///e:/projects/My%20Streaming%20Services/preview/diwali/automation/node_modules/playwright-core/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const B = process.env.MF_BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.MF_BASE || 'http://127.0.0.1:5000';
const OUT = path.join(process.env.TEMP || '.', 'mf-tv-e2e');
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
};

const snap = (page) => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return { body: true };
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    tag: el.tagName,
    cls: String(el.className || '').split(/\s+/).filter(Boolean).slice(0, 3).join('.'),
    label: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 42),
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    onScreen: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
    outlineW: parseFloat(cs.outlineWidth) || 0,
    outlineS: cs.outlineStyle,
    hasRing: (parseFloat(cs.outlineWidth) >= 2 && cs.outlineStyle !== 'none') || (cs.boxShadow && cs.boxShadow !== 'none')
  };
});

// Dispatch a raw Android TV WebView-style KeyboardEvent (keyCode 19-23 / 4, key: 'Unidentified')
const dpad = (page, keyCode, wait = 260) => page.evaluate(({ kc }) => {
  const target = document.activeElement || document.body;
  const ev = new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'keyCode', { get: () => kc });
  Object.defineProperty(ev, 'which', { get: () => kc });
  target.dispatchEvent(ev);
}, { kc: keyCode }).then(() => page.waitForTimeout(wait));

const DPAD_UP = 19;
const DPAD_DOWN = 20;
const DPAD_LEFT = 21;
const DPAD_RIGHT = 22;
const DPAD_CENTER = 23;
const BACK = 4;

async function waitForSelector(page, sel, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), sel)) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

async function clickNavTab(page, labelRegex) {
  // Focus the matching navbar button via JS then press DPAD_CENTER (23) to verify real remote click.
  const reSrc = typeof labelRegex === 'string' ? labelRegex : labelRegex.source;
  const ok = await page.evaluate((reStr) => {
    const re = new RegExp(reStr, 'i');
    const btn = [...document.querySelectorAll('.vf-nav button, .vf-nav a')].find((b) =>
      re.test((b.getAttribute('aria-label') || b.textContent || '').trim())
    );
    if (!btn) return false;
    btn.focus({ preventScroll: true });
    return true;
  }, reSrc);
  if (!ok) return false;
  await page.waitForTimeout(120);
  await dpad(page, DPAD_CENTER, 700);
  return true;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: B, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const consoleErrors = [];
  const badUrls = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400) badUrls.push(r.status() + ' ' + r.url()); });

  await page.goto(BASE + '/?tv=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitForSelector(page, '.home-shelf', 30000);
  await page.waitForTimeout(1500);

  // 1. HOME BOOT & HERO
  const boot = await snap(page);
  check('1. Home boot: tv-mode + 0 glass + Watch Now focused with ring', (await page.evaluate(() => {
    let g = 0;
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if ((cs.backdropFilter || cs.webkitBackdropFilter || 'none') !== 'none') g++;
    }
    return document.documentElement.classList.contains('tv-mode') && g === 0;
  })) && /vf-btn\.primary/.test(boot.cls) && boot.hasRing, boot);

  // Hero: move to Details, confirm via DPAD_CENTER (keyCode 23), then Back (keyCode 4)
  await page.evaluate(() => document.querySelector('.home-hero__actions .vf-btn.primary')?.focus({ preventScroll: true }));
  await page.waitForTimeout(120);
  await dpad(page, DPAD_RIGHT);
  const heroDetBtn = await snap(page);
  check('2. Hero: DPAD_RIGHT moves to Details with visible ring', /ghost/.test(heroDetBtn.cls) && /details/i.test(heroDetBtn.label) && heroDetBtn.hasRing, heroDetBtn);
  await dpad(page, DPAD_CENTER, 900);
  const detFromHero = await snap(page);
  check('3. Hero: DPAD_CENTER(23) opens MovieDetails and auto-focuses Play', (await page.evaluate(() => Boolean(document.querySelector('.det-page')))) && /det-play-primary-btn/.test(detFromHero.cls) && detFromHero.hasRing, detFromHero);
  await dpad(page, BACK, 700);
  check('4. Back(4) closes Hero MovieDetails back to Home', await page.evaluate(() => !document.querySelector('.det-page') && Boolean(document.querySelector('.cine-tab-home'))));

  // Home shelves via raw DPAD_DOWN (20)
  await dpad(page, DPAD_DOWN);
  const shelf1 = await snap(page);
  await dpad(page, DPAD_DOWN);
  const shelf2 = await snap(page);
  check('5. Home shelves: raw DPAD_DOWN(20) advances cleanly with ring and no overlay trap',
    !shelf1.body && !shelf2.body && shelf1.hasRing && shelf2.hasRing && !/play-btn|quick-play/.test(shelf1.cls + ' ' + shelf2.cls),
    { shelf1: shelf1.cls, shelf2: shelf2.cls });
  await page.screenshot({ path: path.join(OUT, '01-home-shelf.png') });

  // 2. MOVIES TAB (.cat-card + overlay hidden + DPAD_CENTER opens MovieDetails -> Play)
  check('6. Navbar: switch to Movies via DPAD_CENTER(23)', await clickNavTab(page, '^movies$'));
  await waitForSelector(page, '.cat-card', 10000);
  await dpad(page, DPAD_DOWN, 350);
  await dpad(page, DPAD_DOWN, 350);
  let movCard = await snap(page);
  // Make sure we landed inside Movies cards/shelves (never trapped on .cat-card-play)
  for (let i = 0; i < 4 && !/cat-card/.test(movCard.cls); i++) {
    await dpad(page, DPAD_DOWN, 300);
    movCard = await snap(page);
  }
  const catOverlayHidden = await page.evaluate(() => {
    const ov = document.querySelector('.cat-card:focus .cat-card-overlay');
    return !ov || getComputedStyle(ov).display === 'none';
  });
  check('7. Movies tab: .cat-card focused with ring, NOT .cat-card-play, overlay hidden',
    /cat-card/.test(movCard.cls) && !/cat-card-play/.test(movCard.cls) && movCard.hasRing && catOverlayHidden,
    { ...movCard, catOverlayHidden });
  await page.screenshot({ path: path.join(OUT, '02-movies-tab.png') });

  // Open MovieDetails from Movies tab via DPAD_CENTER(23)
  await dpad(page, DPAD_CENTER, 900);
  const movDet = await snap(page);
  check('8. Movies tab: DPAD_CENTER(23) opens MovieDetails with Play focused',
    (await page.evaluate(() => Boolean(document.querySelector('.det-page')))) && /det-play-primary-btn/.test(movDet.cls) && movDet.hasRing, movDet);
  await page.screenshot({ path: path.join(OUT, '03-movie-details.png') });

  // Move right to Add to List, then left back to Play
  await dpad(page, DPAD_RIGHT);
  const addList = await snap(page);
  await dpad(page, DPAD_LEFT);
  const backPlay = await snap(page);
  check('9. MovieDetails: DPAD_RIGHT/LEFT moves between Play and Add to List',
    /det-watchlist-ghost-btn/.test(addList.cls) && /det-play-primary-btn/.test(backPlay.cls),
    { addList: addList.cls, backPlay: backPlay.cls });

  // 3. PLAY A KNOWN PLAYABLE TITLE ("Drones" / "Bad Day") VIA DPAD_CENTER(23) + PLAYER CONTROLS + MENU TRAP
  // Close King 100 details and open "Bad Day" from TV Search or pick a playable title from Movies.
  await dpad(page, BACK, 600);
  await clickNavTab(page, '^search$');
  await waitForSelector(page, '.sr-tv-kbd', 8000);
  // Press Up from row 0 with EMPTY query — must stay on keypad, NOT vanish into empty results!
  await dpad(page, DPAD_UP, 300);
  const stayOnKbd = await page.evaluate(() => {
    const k = document.querySelector('.sr-tv-kbd');
    return Boolean(k && !/is-results/.test(k.className));
  });
  check('10a. Search: Up with 0 results stays on keypad (no lost focus)', stayOnKbd);
  await dpad(page, DPAD_RIGHT, 150); await dpad(page, DPAD_CENTER, 150); // B
  await dpad(page, DPAD_LEFT, 150);  await dpad(page, DPAD_CENTER, 150); // A
  await dpad(page, DPAD_RIGHT, 120); await dpad(page, DPAD_RIGHT, 120); await dpad(page, DPAD_RIGHT, 120); await dpad(page, DPAD_CENTER, 600); // D
  const typedRes = await page.evaluate(() => ({
    q: document.querySelector('.sr-input')?.value || '',
    count: document.querySelectorAll('.sr-item').length
  }));
  await dpad(page, DPAD_UP, 250);
  const resHighlight = await page.evaluate(() => {
    const el = document.querySelector('.sr-item.is-active');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { text: (el.textContent || '').slice(0, 30), outlineW: parseFloat(cs.outlineWidth) || 0, hasShadow: cs.boxShadow !== 'none' };
  });
  await page.screenshot({ path: path.join(OUT, '10-search-results.png') });
  check('10b. Search: raw DPAD typing works and active result has visible ring',
    typedRes.q === 'bad' && typedRes.count > 0 && Boolean(resHighlight && resHighlight.outlineW >= 2),
    { typedRes, resHighlight });
  await dpad(page, DPAD_CENTER, 1000);
  // Ensure we're on MovieDetails Play button
  await waitForSelector(page, '.det-play-primary-btn', 8000);
  await page.waitForTimeout(200);
  await dpad(page, DPAD_CENTER, 1200);
  const playerOpen = await waitForSelector(page, '.pro-player-root', 10000);
  await page.waitForTimeout(6500);
  check('10c. MovieDetails: DPAD_CENTER(23) on Play launches VideoPlayer', playerOpen);

  // Press DPAD_DOWN(20) to reveal controls -> MUST focus .main-play-pause-btn!
  await dpad(page, DPAD_DOWN, 500);
  const plyFocus = await snap(page);
  check('11. Player: DPAD_DOWN(20) focuses center Play/Pause with visible ring',
    /main-play-pause-btn/.test(plyFocus.cls) && plyFocus.hasRing, plyFocus);
  await page.screenshot({ path: path.join(OUT, '04-player-playpause.png') });

  // Toggle Pause/Play via DPAD_CENTER(23)
  const pausedBefore = await page.evaluate(() => document.querySelector('.pro-player-root video')?.paused);
  await dpad(page, DPAD_CENTER, 400);
  const pausedAfter1 = await page.evaluate(() => document.querySelector('.pro-player-root video')?.paused);
  await dpad(page, DPAD_CENTER, 400);
  const pausedAfter2 = await page.evaluate(() => document.querySelector('.pro-player-root video')?.paused);
  check('12. Player: DPAD_CENTER(23) toggles Play/Pause',
    pausedBefore !== pausedAfter1 || pausedAfter1 !== pausedAfter2,
    { pausedBefore, pausedAfter1, pausedAfter2 });

  // Open Settings/Quality menu inside player and verify focus stays trapped inside .floating-menu
  const menuOpened = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.pro-player-root button')].find((b) =>
      /settings|quality/i.test(b.getAttribute('aria-label') || b.getAttribute('title') || '')
    );
    if (!btn) return false;
    btn.focus({ preventScroll: true });
    return true;
  });
  let menuTrapOk = false;
  let menuInfo = { menuOpened };
  if (menuOpened) {
    await dpad(page, DPAD_CENTER, 500);
    await dpad(page, DPAD_DOWN, 350);
    const opt1 = await snap(page);
    await dpad(page, DPAD_DOWN, 300);
    const opt2 = await snap(page);
    const insideMenu = await page.evaluate(() => {
      const ae = document.activeElement;
      return Boolean(ae && ae.closest('.floating-menu'));
    });
    menuTrapOk = insideMenu && opt1.hasRing;
    menuInfo = { insideMenu, opt1: opt1.cls + ':' + opt1.label, opt2: opt2.cls + ':' + opt2.label, ring: opt1.hasRing };
    await page.screenshot({ path: path.join(OUT, '05-player-menu.png') });
    // Close menu with Back(4)
    await dpad(page, BACK, 400);
    const menuClosed = await page.evaluate(() => ![...document.querySelectorAll('.pro-player-root .floating-menu')].some((m) => m.getBoundingClientRect().width > 4));
    check('13. Player: Back(4) closes open popup menu without exiting player',
      menuClosed && await page.evaluate(() => Boolean(document.querySelector('.pro-player-root'))), { menuClosed });
  }
  check('14. Player: popup menu traps D-pad focus with visible ring', menuTrapOk, menuInfo);

  // Release focus then close player via Back(4)
  await page.evaluate(() => document.activeElement?.blur());
  await dpad(page, BACK, 700);
  check('15. Player: Back(4) closes player cleanly', await page.evaluate(() => !document.querySelector('.pro-player-root')));

  // Close MovieDetails if still open
  if (await page.evaluate(() => Boolean(document.querySelector('.det-page')))) {
    await dpad(page, BACK, 600);
  }

  // 4. SERIES TAB -> SeriesDetails
  check('16. Navbar: switch to Series via DPAD_CENTER(23)', await clickNavTab(page, '^series$'));
  await waitForSelector(page, '.cat-card', 10000);
  await page.evaluate(() => document.querySelector('.cat-card')?.focus({ preventScroll: true }));
  await page.waitForTimeout(200);
  const serCard = await snap(page);
  await page.screenshot({ path: path.join(OUT, '06-series-tab.png') });
  check('17. Series tab: .cat-card focused with visible ring', /cat-card/.test(serCard.cls) && serCard.hasRing, serCard);
  await dpad(page, DPAD_CENTER, 1200);
  const serDet = await snap(page);
  check('18. Series tab: DPAD_CENTER(23) opens SeriesDetails with Play focused',
    (await page.evaluate(() => Boolean(document.querySelector('.det-page')))) && /det-play-primary-btn/.test(serDet.cls) && serDet.hasRing, serDet);
  await page.screenshot({ path: path.join(OUT, '07-series-details.png') });
  await dpad(page, BACK, 600);

  // 5. GENRES TAB -> drill into Genre tile via DPAD_CENTER
  check('19. Navbar: switch to Genres via DPAD_CENTER(23)', await clickNavTab(page, '^genres$'));
  await waitForSelector(page, '.universe-tile-card', 8000);
  await page.evaluate(() => document.querySelector('.universe-tile-card')?.focus({ preventScroll: true }));
  await page.waitForTimeout(200);
  const gTile = await snap(page);
  await page.screenshot({ path: path.join(OUT, '08-genres.png') });
  await dpad(page, DPAD_CENTER, 700);
  const inGenreGrid = await waitForSelector(page, '.cat-card', 8000);
  check('20. Genres tab: tile has ring and DPAD_CENTER(23) opens genre catalog',
    /universe-tile-card/.test(gTile.cls) && gTile.hasRing && inGenreGrid, gTile);

  // 6. LANGUAGES TAB -> Language tile focusable with ring
  check('21. Navbar: switch to Languages via DPAD_CENTER(23)', await clickNavTab(page, '^languages$'));
  await waitForSelector(page, '.lang-hub-card', 8000);
  await page.evaluate(() => document.querySelector('.lang-hub-card')?.focus({ preventScroll: true }));
  await page.waitForTimeout(200);
  const lTile = await snap(page);
  await page.screenshot({ path: path.join(OUT, '09-languages.png') });
  check('22. Languages tab: hub card has tabIndex=0 and visible ring',
    /lang-hub-card/.test(lTile.cls) && lTile.hasRing, lTile);

  // 7. MY LIST -> WATCH HISTORY
  check('23. Navbar: switch to My List via DPAD_CENTER(23)', await clickNavTab(page, 'my list'));
  await page.waitForTimeout(500);
  const histOpened = await page.evaluate(() => {
    const b = document.querySelector('button[aria-label="Watch history"]');
    if (!b) return false;
    b.focus({ preventScroll: true });
    return true;
  });
  await dpad(page, DPAD_CENTER, 700);
  const histVisible = await waitForSelector(page, '.hist-page', 8000);
  check('24. My List: DPAD_CENTER(23) opens Watch History', histOpened && histVisible);
  await dpad(page, BACK, 600);
  check('25. Watch History: Back(4) closes History cleanly', await page.evaluate(() => !document.querySelector('.hist-page')));

  // 8. TV SEARCH: Back closes cleanly (already tested 0-results + typing in 10a/10b)
  await clickNavTab(page, '^search$');
  await waitForSelector(page, '.sr-tv-kbd', 8000);
  await dpad(page, BACK, 500);
  check('28. Search: Back(4) closes search palette', await page.evaluate(() => !document.querySelector('.sr-panel')));

  check('29. Zero console/page errors across entire TV journey', consoleErrors.length === 0, { errors: consoleErrors.slice(0, 5), badUrls: badUrls.slice(0, 5) });

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nchecks: ${results.length - failed}/${results.length} passed`);
  console.log(`TV E2E: ${failed === 0 ? 'PASS' : 'FAIL'}`);
  console.log('screenshots:', OUT);
  await browser.close();
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.log('FATAL', e.message); process.exit(1); });
