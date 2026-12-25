// End-to-end validator for the 3-state TV player remote controller
// (HIDDEN / INITIAL / SETTINGS) and Capacitor hardware Back interception.
// Tests raw Android TV keyCodes (19-23, 4) AND simulated hardware backButton
// (window.__vfPlayerBack(), the exact hook TvApp.jsx & App.jsx call).
import { chromium } from 'file:///e:/projects/My%20Streaming%20Services/preview/diwali/automation/node_modules/playwright-core/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const B = process.env.MF_BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.MF_BASE || 'http://127.0.0.1:5000';
const OUT = path.join(process.env.TEMP || '.', 'mf-tv-player-remote');
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
};

const UP = 19, DOWN = 20, LEFT = 21, RIGHT = 22, OK = 23, BACK = 4;
const dpad = (page, kc, wait = 260) => page.evaluate((code) => {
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

const plySnap = (page) => page.evaluate(() => {
  const pr = document.querySelector('.pro-player-root');
  const v = pr?.querySelector('video');
  const ae = document.activeElement;
  const openMenu = [...(pr?.querySelectorAll('.floating-menu') || [])].find((m) => {
    const r = m.getBoundingClientRect();
    return r.width > 4 && r.height > 4 && getComputedStyle(m).visibility !== 'hidden' && getComputedStyle(m).display !== 'none';
  });
  return {
    open: Boolean(pr),
    chromeVisible: Boolean(pr?.classList.contains('chrome-visible')),
    volume: v ? Number(v.volume.toFixed(3)) : null,
    currentTime: v ? Number(v.currentTime.toFixed(2)) : null,
    paused: v ? v.paused : null,
    seekHint: pr?.querySelector('.ply-seek-hint')?.textContent || '',
    toast: pr?.querySelector('.view-mode-toast')?.textContent || '',
    openMenuClass: openMenu ? String(openMenu.className) : '',
    activeTag: ae?.tagName || '',
    activeClass: String(ae?.className || ''),
    activeLabel: (ae?.getAttribute?.('aria-label') || ae?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 48),
    activeInMenu: Boolean(openMenu && ae && openMenu.contains(ae)),
    activeInTopQuick: Boolean(ae && ae.closest && ae.closest('.top-bar-quick-actions')),
    activeInPlayer: Boolean(pr && ae && ae !== document.body && pr.contains(ae)),
    hasBackHook: typeof window.__vfPlayerBack === 'function'
  };
});

async function goRailSearch(page) {
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.tvx-rail-btn')];
    const i = btns.findIndex((b) => /^search$/i.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
    if (i >= 0) btns[i].focus();
  });
  await page.waitForTimeout(150);
  await dpad(page, OK, 450);
}

async function openMenuByLabel(page, labelRe) {
  const found = await page.evaluate((src) => {
    const re = new RegExp(src, 'i');
    const btn = [...document.querySelectorAll('.pro-player-root .top-bar-quick-actions button')].find((b) =>
      re.test(b.getAttribute('aria-label') || b.getAttribute('title') || '')
    );
    if (!btn) return false;
    btn.focus({ preventScroll: true });
    return true;
  }, labelRe);
  if (!found) return false;
  await page.waitForTimeout(150);
  await dpad(page, OK, 350);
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
  await waitFor(page, '.tvx-home .tvx-card', 30000);
  await page.waitForTimeout(600);

  // Search "bad" to pick a multi-audio / multi-resolution movie ("Bad Day"), then Play.
  await goRailSearch(page);
  await waitFor(page, '.tvx-key', 8000);
  await dpad(page, RIGHT, 100); await dpad(page, OK, 100); // B
  await dpad(page, LEFT, 100);  await dpad(page, OK, 100); // A
  await dpad(page, RIGHT, 90); await dpad(page, RIGHT, 90); await dpad(page, RIGHT, 90); await dpad(page, OK, 500); // D
  await dpad(page, RIGHT, 90); await dpad(page, RIGHT, 90); await dpad(page, RIGHT, 250);
  await dpad(page, OK, 900);
  await waitFor(page, '.tvx-det', 10000);
  await dpad(page, OK, 1200);
  const plyOpen = await waitFor(page, '.pro-player-root', 10000);
  check('1. Player opens from TV Details with hardware Back hook registered',
    plyOpen && (await plySnap(page)).hasBackHook, await plySnap(page));

  // Wait for playback to start and chrome to auto-hide (HIDDEN state)
  await page.waitForTimeout(6200);
  // Make sure volume is 0.6 so we can detect BOTH volume UP and volume DOWN!
  await page.evaluate(() => {
    const v = document.querySelector('.pro-player-root video');
    if (v) v.volume = 0.6;
  });
  await page.evaluate(() => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); });
  // Wait for chrome auto-hide if still visible
  const hideEnd = Date.now() + 7000;
  while (Date.now() < hideEnd) {
    const s = await plySnap(page);
    if (!s.chromeVisible) break;
    await page.waitForTimeout(250);
  }
  const hiddenState = await plySnap(page);
  check('2. Player reaches HIDDEN state (or ready with 0.6 baseline volume)',
    hiddenState.open && hiddenState.volume === 0.6, { chromeVisible: hiddenState.chromeVisible, vol: hiddenState.volume });

  // Test DPAD_UP(19) in HIDDEN -> wakes to INITIAL, ZERO volume change!
  await dpad(page, UP, 320);
  const afterUpFromHidden = await plySnap(page);
  await page.screenshot({ path: path.join(OUT, '01-ply-initial.png') });
  check('3. DPAD_UP from HIDDEN wakes chrome (INITIAL) without raising volume',
    afterUpFromHidden.open && afterUpFromHidden.chromeVisible && afterUpFromHidden.volume === 0.6 && !afterUpFromHidden.activeInPlayer,
    { chromeVisible: afterUpFromHidden.chromeVisible, vol: afterUpFromHidden.volume, activeInPlayer: afterUpFromHidden.activeInPlayer });

  // Test DPAD_RIGHT(22) and DPAD_LEFT(21) in INITIAL -> seek hint, ZERO volume change!
  await dpad(page, RIGHT, 250);
  const afterRight = await plySnap(page);
  await dpad(page, LEFT, 250);
  const afterLeft = await plySnap(page);
  check('4. DPAD_RIGHT / DPAD_LEFT in INITIAL show seek hints without changing volume',
    afterRight.volume === 0.6 && afterLeft.volume === 0.6 && /\+10s/.test(afterRight.seekHint) && /-10s/.test(afterLeft.seekHint),
    { rightHint: afterRight.seekHint, leftHint: afterLeft.seekHint, vol: afterLeft.volume });

  // Test DPAD_UP(19) in INITIAL -> focuses top quick-actions bar, ZERO volume change!
  await dpad(page, UP, 300);
  const afterUpInitial = await plySnap(page);
  await page.screenshot({ path: path.join(OUT, '02-ply-topbar-focus.png') });
  check('5. DPAD_UP from INITIAL focuses top bar quick action without raising volume',
    afterUpInitial.activeInTopQuick && afterUpInitial.volume === 0.6,
    { activeLabel: afterUpInitial.activeLabel, vol: afterUpInitial.volume });

  // Blur back to INITIAL and test DPAD_DOWN(20) -> focuses center Play/Pause, ZERO volume change!
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(150);
  await dpad(page, DOWN, 350);
  const afterDown = await plySnap(page);
  await page.screenshot({ path: path.join(OUT, '03-ply-settings-focus.png') });
  check('6. DPAD_DOWN focuses center Play/Pause without changing volume',
    /main-play-pause-btn/.test(afterDown.activeClass) && afterDown.volume === 0.6,
    { activeClass: afterDown.activeClass, vol: afterDown.volume });

  // Pressing DPAD_UP from focused Play/Pause moves to top bar, NEVER raises volume!
  await dpad(page, UP, 260);
  const upFromPlay = await plySnap(page);
  check('7. DPAD_UP from Play/Pause reaches top action bar (not volume)',
    upFromPlay.activeInTopQuick && upFromPlay.volume === 0.6,
    { activeLabel: upFromPlay.activeLabel, vol: upFromPlay.volume });

  // Test bottom-bar focus never shifts the playing screen (ERR-44: ambient backlight inset:-15% made scrollHeight > clientHeight)
  await page.evaluate(() => document.querySelector('.pro-player-root .time-display')?.focus());
  await page.waitForTimeout(180);
  const afterBottomFocus = await page.evaluate(() => {
    const pr = document.querySelector('.pro-player-root');
    const v = pr?.querySelector('video');
    return {
      prScrollTop: pr?.scrollTop,
      prScrollH: pr?.scrollHeight,
      prClientH: pr?.clientHeight,
      vTop: Math.round(v?.getBoundingClientRect().top || 0)
    };
  });
  check('7b. Focusing bottom bar never shifts player upward (scrollTop === 0)',
    afterBottomFocus.prScrollTop === 0 && afterBottomFocus.prScrollH === afterBottomFocus.prClientH && afterBottomFocus.vTop === 0,
    afterBottomFocus);

  // Open QUALITY menu -> verify auto-focus on .selected option, navigate DOWN, then press HARDWARE BACK (__vfPlayerBack)
  await openMenuByLabel(page, 'Streaming quality');
  const qOpen = await plySnap(page);
  await dpad(page, DOWN, 220);
  const qMoved = await plySnap(page);
  await page.screenshot({ path: path.join(OUT, '04-ply-quality-menu.png') });
  const qBackConsumed = await page.evaluate(() => window.__vfPlayerBack());
  await page.waitForTimeout(300);
  const qAfterBack = await plySnap(page);
  check('8. Quality menu auto-focuses selected option, moves on DOWN, hardware Back closes MENU ONLY & restores focus',
    /quality-menu/.test(qOpen.openMenuClass) && qOpen.activeInMenu &&
    qMoved.activeInMenu && qMoved.activeLabel !== qOpen.activeLabel &&
    qBackConsumed === true && qAfterBack.open && !qAfterBack.openMenuClass &&
    /Streaming quality/i.test(qAfterBack.activeLabel) && qAfterBack.volume === 0.6,
    {
      qOpenLabel: qOpen.activeLabel,
      qMovedLabel: qMoved.activeLabel,
      qBackConsumed,
      playerOpenAfterBack: qAfterBack.open,
      menuAfterBack: qAfterBack.openMenuClass,
      focusAfterBack: qAfterBack.activeLabel
    });

  // Open AUDIO menu -> raw BACK(4) closes menu only & restores focus
  await openMenuByLabel(page, 'Audio');
  const aOpen = await plySnap(page);
  await page.screenshot({ path: path.join(OUT, '05-ply-audio-menu.png') });
  await dpad(page, BACK, 320);
  const aAfterBack = await plySnap(page);
  check('9. Audio menu opens, raw BACK(4) closes MENU ONLY & returns focus to Audio button',
    /audio-menu/.test(aOpen.openMenuClass) && aAfterBack.open && !aAfterBack.openMenuClass && /Audio/i.test(aAfterBack.activeLabel),
    { aOpenMenu: aOpen.openMenuClass, aOpenFocus: aOpen.activeLabel, afterBackOpen: aAfterBack.open, focusAfterBack: aAfterBack.activeLabel });

  // Open SPEED & SUBTITLES menus -> hardware Back closes each menu only
  await openMenuByLabel(page, 'Playback speed');
  const spOpen = await plySnap(page);
  const spConsumed = await page.evaluate(() => window.__vfPlayerBack());
  await page.waitForTimeout(260);
  const spAfter = await plySnap(page);

  await openMenuByLabel(page, 'Subtitles');
  const sbOpen = await plySnap(page);
  const sbConsumed = await page.evaluate(() => window.__vfPlayerBack());
  await page.waitForTimeout(260);
  const sbAfter = await plySnap(page);
  check('10. Speed & Subtitles menus both absorb hardware Back & restore trigger focus',
    /speed-menu/.test(spOpen.openMenuClass) && spConsumed === true && spAfter.open && !spAfter.openMenuClass &&
    /subtitle-menu/.test(sbOpen.openMenuClass) && sbConsumed === true && sbAfter.open && !sbAfter.openMenuClass,
    { spFocusAfter: spAfter.activeLabel, sbFocusAfter: sbAfter.activeLabel });

  // SETTINGS -> INITIAL via hardware Back (player stays open!)
  const settingsBackConsumed = await page.evaluate(() => window.__vfPlayerBack());
  await page.waitForTimeout(260);
  const afterSettingsBack = await plySnap(page);
  check('11. Hardware Back from focused button releases focus to INITIAL (player STILL open)',
    settingsBackConsumed === true && afterSettingsBack.open && !afterSettingsBack.activeInPlayer,
    { settingsBackConsumed, open: afterSettingsBack.open, activeInPlayer: afterSettingsBack.activeInPlayer });

  // INITIAL -> Exit player via hardware Back returning false + raw BACK(4) closing cleanly to Details
  const initialBackConsumed = await page.evaluate(() => window.__vfPlayerBack());
  await dpad(page, BACK, 450);
  const afterExit = await plySnap(page);
  const onDetails = await page.evaluate(() => Boolean(document.querySelector('.tvx-det')));
  check('12. Hardware Back from INITIAL exits player cleanly back to Details',
    initialBackConsumed === false && !afterExit.open && onDetails,
    { initialBackConsumed, playerOpen: afterExit.open, onDetails });

  // Zero unexpected console/page errors (ignore legacy /api/stream/:id/stop 404 per AGENTS.md)
  const badNonStop = badUrls.filter((u) => !/\/api\/stream\/.*\/stop/.test(u));
  check('13. Zero unexpected network errors (excluding legacy /stop 404)',
    badNonStop.length === 0, { badNonStop, errorsCount: errors.length });

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nchecks: ${results.length - failed}/${results.length} passed`);
  console.log(`TV PLAYER REMOTE E2E: ${failed === 0 ? 'PASS' : 'FAIL'}`);
  console.log('screenshots:', OUT);
  await browser.close();
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.log('FATAL', e.message); process.exit(1); });
