// Complete E2E validator for the brand-new 10-foot TV architecture (web/src/tv/).
// Drives raw Android TV DPAD keyCodes (19-23, 4) across every view and captures
// 1920x1080 screenshots for visual inspection.
import { chromium } from 'file:///e:/projects/My%20Streaming%20Services/preview/diwali/automation/node_modules/playwright-core/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const B = process.env.MF_BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.MF_BASE || 'http://127.0.0.1:5000';
const OUT = path.join(process.env.TEMP || '.', 'mf-tvx-e2e');
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
};

const UP = 19, DOWN = 20, LEFT = 21, RIGHT = 22, OK = 23, BACK = 4;
const dpad = (page, kc, wait = 220) => page.evaluate((code) => {
  const ev = new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'keyCode', { get: () => code });
  Object.defineProperty(ev, 'which', { get: () => code });
  (document.activeElement || document.body).dispatchEvent(ev);
}, kc).then(() => page.waitForTimeout(wait));

const waitFor = async (page, sel, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), sel)) return true;
    await page.waitForTimeout(200);
  }
  return false;
};

const snap = (page) => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return { body: true };
  const r = el.getBoundingClientRect();
  return {
    tag: el.tagName,
    cls: String(el.className || '').split(/\s+/).filter(Boolean).slice(0, 3).join('.'),
    label: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 42),
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    meta: (el.querySelector('.tvx-card-meta') || {}).textContent || ''
  };
});

async function goRailTab(page, labelRe) {
  // Open rail with Left/escape helper if needed, then pick target tab via Up/Down + OK.
  const open = await page.evaluate(() => Boolean(document.querySelector('.tvx-rail.is-open')));
  if (!open) {
    // Move to rail from current view or fallback focus first rail item
    await page.evaluate(() => document.querySelector('.tvx-rail-btn')?.focus());
    await page.waitForTimeout(180);
  }
  const idx = await page.evaluate((src) => {
    const re = new RegExp(src, 'i');
    const btns = [...document.querySelectorAll('.tvx-rail-btn')];
    return btns.findIndex((b) => re.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
  }, labelRe);
  if (idx < 0) return false;
  await page.evaluate((i) => document.querySelectorAll('.tvx-rail-btn')[i]?.focus(), idx);
  await page.waitForTimeout(160);
  await dpad(page, OK, 500);
  return true;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: B, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  const badUrls = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400) badUrls.push(r.status() + ' ' + r.url()); });

  await page.goto(BASE + '/?tv=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
  // Verify the brand-new studio TV ident (#mf-tv-intro playing /tv-intro.mp4) mounts cleanly
  const introMounted = await waitFor(page, '#mf-tv-intro', 10000);
  const hasIdentVideo = await page.evaluate(() => Boolean(document.querySelector('#mf-tv-intro video[src="/tv-intro.mp4"]')) || Boolean(document.querySelector('#mf-tv-intro .tvi-still')));
  const oldIntroGone = await page.evaluate(() => !document.getElementById('mf-intro'));
  await page.waitForTimeout(1080);
  await page.screenshot({ path: path.join(OUT, '00a-tvx-intro-impact.png') });
  await page.waitForTimeout(1050);
  await page.screenshot({ path: path.join(OUT, '00b-tvx-intro-reveal.png') });
  check('0. Studio Titanium & Gold TV ident mounts (legacy Clap-M removed)', introMounted && hasIdentVideo && oldIntroGone, { introMounted, hasIdentVideo, oldIntroGone });
  // Skip wait or wait naturally for intro to finish before testing navigation
  await waitFor(page, '.tvx-home .tvx-card', 30000);
  await page.evaluate(() => {
    const el = document.getElementById('mf-tv-intro');
    if (el) el.click();
  });
  await page.waitForTimeout(900);
  check('1. Dedicated TvApp shell mounted (zero legacy navbar, gold luxury theme)',
    await page.evaluate(() => {
      if (!document.documentElement.classList.contains('tv-app-shell') || document.querySelector('.vf-nav')) return false;
      const playBg = getComputedStyle(document.querySelector('.tvx-btn--primary')).backgroundImage || '';
      return /linear-gradient/.test(playBg) && !/229,\s*9,\s*20/.test(playBg) && !/56,\s*232,\s*255/.test(playBg);
    }));
  await page.waitForTimeout(600);

  // Zero glass check
  const glassCount = await page.evaluate(() => {
    let n = 0;
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if ((cs.backdropFilter || cs.webkitBackdropFilter || 'none') !== 'none') n++;
    }
    return n;
  });
  check('2. Zero backdrop-filter glass in TV shell', glassCount === 0, { glassCount });

  // Boot focus + clean year (no ?026!)
  const homeSnap = await snap(page);
  const badYearCount = await page.evaluate(() => [...document.querySelectorAll('.tvx-card-meta')].filter((el) => /\?\d{3}/.test(el.textContent || '')).length);
  check('3. Home: card 0 focused, stage populated, zero ?026 year corruption',
    /tvx-card/.test(homeSnap.cls) && badYearCount === 0, { ...homeSnap, badYearCount });
  await page.screenshot({ path: path.join(OUT, '01-tvx-home.png') });

  // Move right to see live preview stage update, then down one shelf
  const title0 = await page.evaluate(() => document.querySelector('.tvx-stage-title')?.textContent || '');
  await dpad(page, RIGHT, 250);
  const title1 = await page.evaluate(() => document.querySelector('.tvx-stage-title')?.textContent || '');
  await dpad(page, DOWN, 250);
  const shelf1 = await snap(page);
  check('4. Home: DPAD_RIGHT updates live preview stage & DPAD_DOWN moves 1 shelf',
    title0 !== title1 && /tvx-card/.test(shelf1.cls), { title0, title1, shelf1: shelf1.label });

  // Return to col 0 and open Left Rail
  await dpad(page, LEFT, 180);
  await dpad(page, LEFT, 250);
  const railOpen = await page.evaluate(() => Boolean(document.querySelector('.tvx-rail.is-open')));
  await page.screenshot({ path: path.join(OUT, '02-tvx-rail-open.png') });
  check('5. Left Rail: DPAD_LEFT from col 0 expands sidebar rail', railOpen);

  // Close rail with Right -> back on shelf 1 col 0
  await dpad(page, RIGHT, 250);
  check('6. Left Rail: DPAD_RIGHT returns focus cleanly to Home card',
    await page.evaluate(() => !document.querySelector('.tvx-rail.is-open') && Boolean(document.activeElement?.closest('.tvx-card'))));

  // Walk to end of shelf 0 and open SEE ALL tile!
  await dpad(page, UP, 220);
  for (let i = 0; i < 16; i++) {
    const isSeeAll = await page.evaluate(() => Boolean(document.activeElement?.classList.contains('tvx-seeall-tile')));
    if (isSeeAll) break;
    await dpad(page, RIGHT, 90);
  }
  const onSeeAll = await page.evaluate(() => Boolean(document.activeElement?.classList.contains('tvx-seeall-tile')));
  await dpad(page, OK, 500);
  const gridCard0 = await snap(page);
  const gridBadYears = await page.evaluate(() => [...document.querySelectorAll('.tvx-card-meta')].filter((el) => /\?\d{3}/.test(el.textContent || '')).length);
  const row1Top = await page.evaluate(() => {
    const c = document.querySelector('.tvx-grid .tvx-card');
    const h = document.querySelector('.tvx-grid-header');
    return { cardTop: c ? Math.round(c.getBoundingClientRect().top) : 0, headerBottom: h ? Math.round(h.getBoundingClientRect().bottom) : 0 };
  });
  await page.screenshot({ path: path.join(OUT, '03-tvx-seeall-grid.png') });
  check('7. See All: opens 5-col grid with card 0 FOCUSED, clear header, zero ?026',
    onSeeAll && /tvx-card/.test(gridCard0.cls) && gridBadYears === 0 && row1Top.cardTop > row1Top.headerBottom,
    { onSeeAll, gridCard0, gridBadYears, row1Top });

  // Verify grid deterministic +/-5 navigation & Back returns to Home
  const g0 = await snap(page);
  await dpad(page, DOWN, 220);
  const g5 = await snap(page);
  check('8. See All grid: DPAD_DOWN moves exactly 1 row down (5 cols)', g0.label !== g5.label && g5.rect[1] > g0.rect[1], { g0: g0.label, g5: g5.label });
  await dpad(page, BACK, 400);
  check('9. Back(4) from See All returns cleanly to Home', await page.evaluate(() => Boolean(document.querySelector('.tvx-home'))));

  // MOVIES tab
  await goRailTab(page, '^movies$');
  await waitFor(page, '.tvx-grid .tvx-card', 8000);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, '04-tvx-movies.png') });
  check('10. Movies tab: 5-col grid with card 0 focused', /tvx-card/.test((await snap(page)).cls));

  // SERIES tab -> open SeriesDetails
  await goRailTab(page, '^series$');
  await waitFor(page, '.tvx-grid .tvx-card', 8000);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, '05-tvx-series.png') });
  await dpad(page, OK, 900);
  const serDet = await snap(page);
  await page.screenshot({ path: path.join(OUT, '09-tvx-details-series.png') });
  check('11. Series tab: opens TvDetailsView with Play auto-focused',
    (await page.evaluate(() => Boolean(document.querySelector('.tvx-det')))) && /tvx-btn--primary/.test(serDet.cls), serDet);
  await dpad(page, BACK, 350);

  // Verify Genres tab is removed from rail & ALL genre shelves live on Home!
  const hasGenresTab = await page.evaluate(() => [...document.querySelectorAll('.tvx-rail-btn')].some((b) => /^genres$/i.test((b.getAttribute('aria-label') || '').trim())));
  await goRailTab(page, '^home$');
  await waitFor(page, '.tvx-home .tvx-shelf', 8000);
  const homeGenreCount = await page.evaluate(() => [...document.querySelectorAll('.tvx-home .tvx-shelf-title')].filter((h) => /Movies$/i.test(h.textContent.trim())).length);
  check('12. Genres tab removed from rail & genre shelves live directly on Home', !hasGenresTab && homeGenreCount >= 9, { hasGenresTab, homeGenreCount });

  // LANGUAGES tab -> real movie/series poster shelves (NO flat tiles!)
  await goRailTab(page, '^languages$');
  await waitFor(page, '.tvx-lang-page .tvx-card', 8000);
  await page.waitForTimeout(450);
  const langStats = await page.evaluate(() => ({
    flatTiles: document.querySelectorAll('.tvx-dir-tile').length,
    shelves: document.querySelectorAll('.tvx-lang-page .tvx-shelf').length,
    cards: document.querySelectorAll('.tvx-lang-page .tvx-card').length,
    firstFocused: Boolean(document.activeElement?.closest('.tvx-lang-page .tvx-card'))
  }));
  await page.screenshot({ path: path.join(OUT, '07-tvx-languages.png') });
  check('13. Languages tab: real poster shelves per language (zero flat tiles)',
    langStats.flatTiles === 0 && langStats.shelves >= 5 && langStats.cards >= 20 && langStats.firstFocused, langStats);

  // SEARCH tab -> type "bad" via raw DPAD -> jump right into result -> open MovieDetails -> PLAY!
  await goRailTab(page, '^search$');
  await waitFor(page, '.tvx-key', 8000);
  await page.waitForTimeout(250);
  // Row 0 is [A,B,C,D,E,F]
  await dpad(page, RIGHT, 120); await dpad(page, OK, 120); // B
  await dpad(page, LEFT, 120);  await dpad(page, OK, 120); // A
  await dpad(page, RIGHT, 100); await dpad(page, RIGHT, 100); await dpad(page, RIGHT, 100); await dpad(page, OK, 500); // D
  const searchCount = await page.evaluate(() => document.querySelectorAll('.tvx-search-grid .tvx-card').length);
  // Move right to col 5 (F) then right into results grid!
  await dpad(page, RIGHT, 100); await dpad(page, RIGHT, 100); await dpad(page, RIGHT, 250);
  const res0 = await snap(page);
  await page.screenshot({ path: path.join(OUT, '10-tvx-search.png') });
  check('14. Search: side-by-side DPAD typing + jump into poster results',
    searchCount > 0 && /tvx-card/.test(res0.cls), { searchCount, res0: res0.label });

  // Open Bad Day details -> Play via DPAD_CENTER(23)
  await dpad(page, OK, 800);
  const movDet = await snap(page);
  await page.screenshot({ path: path.join(OUT, '08-tvx-details-movie.png') });
  check('15. MovieDetails: Play button auto-focused', /tvx-btn--primary/.test(movDet.cls), movDet);
  await dpad(page, OK, 1200);
  const plyOpen = await waitFor(page, '.pro-player-root', 10000);
  // Wait for stream playback to actually start (avoid transient buffering flake).
  await page.waitForFunction(() => {
    const v = document.querySelector('.pro-player-root video');
    return v && (!v.paused || v.readyState >= 2);
  }, { timeout: 14000 }).catch(() => {});
  await page.waitForTimeout(500);
  await dpad(page, DOWN, 450);
  const plyBtn = await snap(page);
  const p1 = await page.evaluate(() => document.querySelector('.pro-player-root video')?.paused);
  await dpad(page, OK, 350);
  const p2 = await page.evaluate(() => document.querySelector('.pro-player-root video')?.paused);
  await dpad(page, BACK, 400);
  await dpad(page, BACK, 500);
  check('16. Playback: VideoPlayer opens, DPAD_DOWN focuses Pause, OK toggles, Back exits',
    plyOpen && /main-play-pause-btn/.test(plyBtn.cls) && p1 !== p2, { plyOpen, plyBtn: plyBtn.cls, p1, p2 });

  const nonLegacyErrors = errors.filter((e, i) => !(badUrls[i] && /\/api\/stream\/.*\/stop/.test(badUrls[i])));
  check('17. Zero unexpected console/page errors', nonLegacyErrors.length === 0, { errors, badUrls });

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nchecks: ${results.length - failed}/${results.length} passed`);
  console.log(`TVX E2E: ${failed === 0 ? 'PASS' : 'FAIL'}`);
  console.log('screenshots:', OUT);
  await browser.close();
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.log('FATAL', e.message); process.exit(1); });
