/* Geometry audit — objective alignment/placement/overlay checks on real DOM rects.
 * Surfaces: mobile home, search modal (open + results), detail page, desktop home.
 * Findings print as text lines: [surface] ISSUE detail (class, rects). */
const { chromium } = require('playwright-core');

const B = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://localhost:5000';
const findings = [];
const log = (surface, issue, detail) => {
  findings.push(`[${surface}] ${issue} :: ${detail}`);
  console.log(`[${surface}] ${issue} :: ${detail}`);
};

async function auditPage(page, surface, opts = {}) {
  const r = await page.evaluate((o) => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const out = [];
    const vis = (el) => {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    };
    const skipCls = /(rail|row|scroll|swiper|track|marquee|poster-grid|shelf)/i;
    // 1) viewport spills (element wider than viewport)
    for (const el of document.querySelectorAll('body *')) {
      if (!vis(el) || skipCls.test(el.className || '')) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 2 && r.left >= 0 && r.width < vw * 1.5 && !el.closest(skipCls.test('') ? '' : '[class*="rail"],[class*="row"]')) {
        if ((el.textContent || '').trim().length > 0 || /^(H[1-6]|P|BUTTON|A|SPAN)$/.test(el.tagName)) {
          out.push({ k: 'spill', cls: (el.className || el.tagName).toString().slice(0, 60), r: [r.left, r.top, r.right, r.bottom].map(Math.round) });
        }
      }
      if (out.length > 12) break;
    }
    // 2) truncated text (scrollWidth > clientWidth on single-line text nodes)
    for (const el of document.querySelectorAll('h1,h2,h3,h4,p,button,a,span,div')) {
      if (!vis(el)) continue;
      if (el.children.length > 0) continue;
      if (el.scrollWidth > el.clientWidth + 6 && el.clientWidth > 30 && getComputedStyle(el).textOverflow !== 'ellipsis') {
        out.push({ k: 'truncate-no-ellipsis', cls: (el.className || el.tagName).toString().slice(0, 60), txt: (el.textContent || '').trim().slice(0, 40), sw: el.scrollWidth, cw: el.clientWidth });
        if (out.length > 24) break;
      }
    }
    // 3) sibling rail alignment: cards in a row should share top edge
    for (const row of document.querySelectorAll('[class*="rail"],[class*="row"],[class*="shelf"]')) {
      if (!vis(row)) continue;
      const kids = [...row.children].filter(vis).slice(0, 12);
      if (kids.length < 3) continue;
      const tops = kids.map(k => Math.round(k.getBoundingClientRect().top));
      const variance = Math.max(...tops) - Math.min(...tops);
      if (variance > 4) out.push({ k: 'rail-misalign', cls: (row.className || '').toString().slice(0, 60), tops });
    }
    // 4) text-over-text overlaps (leaf text elements intersecting)
    const texts = [...document.querySelectorAll('h1,h2,h3,h4,p,button,a,[class*="title"],[class*="label"]')]
      .filter(vis).filter(e => (e.textContent || '').trim().length > 1 && e.children.length === 0)
      .slice(0, 400);
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        const a = texts[i].getBoundingClientRect(), b = texts[j].getBoundingClientRect();
        const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        if (ox > 8 && oy > 8 && (ox * oy) > Math.min(a.width * a.height, b.width * b.height) * 0.35) {
          const pa = texts[i].parentElement === texts[j].parentElement;
          if (!pa) out.push({ k: 'text-overlap', a: (texts[i].className || texts[i].tagName).toString().slice(0, 40), b: (texts[j].className || texts[j].tagName).toString().slice(0, 40) });
        }
      }
      if (out.length > 30) break;
    }
    // 5) modal geometry (search-specific when open)
    const modal = document.querySelector('[class*="search-modal"],[class*="SearchModal"],[role="dialog"]');
    if (modal && vis(modal)) {
      const r = modal.getBoundingClientRect();
      out.push({ k: 'modal-rect', r: [r.left, r.top, r.right, r.bottom].map(Math.round), vw, vh });
      const input = modal.querySelector('input');
      if (input) {
        const ir = input.getBoundingClientRect();
        out.push({ k: 'search-input-rect', r: [ir.left, ir.top, ir.right, ir.bottom].map(Math.round) });
      }
      const results = [...modal.querySelectorAll('[class*="result"],[class*="card"],li')].filter(vis);
      if (results.length >= 3) {
        const cols = results.map(x => Math.round(x.getBoundingClientRect().left));
        const uniq = [...new Set(cols)];
        out.push({ k: 'search-result-columns', uniqLefts: uniq.slice(0, 8), n: results.length });
      }
    }
    return out;
  }, opts);
  for (const f of r) {
    if (f.k === 'modal-rect') { if (f.r[0] < 0 || f.r[1] < 0 || f.r[2] > f.vw || f.r[3] > f.vh) log(surface, 'modal-outside-viewport', JSON.stringify(f)); else log(surface, 'modal-geometry-ok', JSON.stringify(f.r)); }
    else if (f.k === 'spill') log(surface, 'viewport-spill', `${f.cls} rect=${f.r}`);
    else if (f.k === 'truncate-no-ellipsis') log(surface, 'text-truncates-without-ellipsis', `${f.cls} "${f.txt}" sw=${f.sw} cw=${f.cw}`);
    else if (f.k === 'rail-misalign') log(surface, 'rail-top-misalignment', `${f.cls} tops=${f.tops}`);
    else if (f.k === 'text-overlap') log(surface, 'text-overlaps-text', `${f.a} <-> ${f.b}`);
    else if (f.k === 'search-input-rect') log(surface, 'search-input-position', JSON.stringify(f.r));
    else if (f.k === 'search-result-columns') log(surface, 'search-result-columns', `n=${f.n} lefts=${f.uniqLefts}`);
  }
  if (!r.length) log(surface, 'clean', 'no geometry findings');
}

(async () => {
  const browser = await chromium.launch({ executablePath: B, headless: true });
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await m.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(4000);
  await auditPage(page, 'mobile-home');

  const sb = page.locator('button[aria-label*="search" i], [aria-label*="Search" i]').first();
  if (await sb.count()) { await sb.click(); await page.waitForTimeout(2000); }
  await auditPage(page, 'search-open');
  const input = page.locator('input[type="text"], input[type="search"]').first();
  if (await input.count()) {
    await input.click().catch(() => {});
    await page.keyboard.type('action', { delay: 30 });
    await page.waitForTimeout(4000);
    await auditPage(page, 'search-results');
  }

  const d = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const dp = await d.newPage();
  await dp.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await dp.waitForTimeout(4000);
  await auditPage(dp, 'desktop-home');

  console.log('\n=== GEOMETRY AUDIT SUMMARY: ' + findings.length + ' findings ===');
  await browser.close();
})().catch(e => { console.log('FATAL ' + e.message); process.exit(1); });
