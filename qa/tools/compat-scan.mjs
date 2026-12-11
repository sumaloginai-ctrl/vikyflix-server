// Which engine features does the built app depend on? Counts occurrences of
// syntax / APIs / CSS features in the production bundle, each with the first
// Chrome version that supports it, so the list can be compared with the
// engines on real TVs (old WebViews, webOS, Tizen).
//
// A TV or TV box that kept its factory WebView cannot PARSE syntax newer than
// its engine — the result is a blank app, not a degraded one. web/vite.config.js
// lowers syntax to chrome63; this scan is how that claim is checked:
//
//   node qa/tools/compat-scan.mjs web/dist/assets
//
// Rule (ERR-17): the newest JS requirement of the APP and PLAYER blocks must
// stay at or below Chrome 71 (Capacitor's floor). CSS listed below Chrome 88
// must have a fallback (aspect-ratio has one: see .vf-poster in aurora.css).
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] || 'web/dist/assets';
if (!fs.existsSync(dir)) { console.error(`usage: node qa/tools/compat-scan.mjs <dist/assets dir>   ("${dir}" not found)`); process.exit(2); }
const files = fs.readdirSync(dir).filter((f) => /\.(js|css)$/.test(f));
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const main = files.filter((f) => /\.js$/.test(f) && !/VideoPlayer/.test(f)).map(read).join('\n');
const player = files.filter((f) => /VideoPlayer.*\.js$/.test(f)).map(read).join('\n');
const css = files.filter((f) => /\.css$/.test(f)).map(read).join('\n');
const count = (text, re) => (text.match(re) || []).length;

const JS = [
  ['optional chaining ?. / nullish ??', 80, /\?\.[a-zA-Z_$\[(]|(\w|\)|\])\s*\?\?\s*[^\?=]/g],
  ['logical assignment ??= ||= &&=', 85, /(\?\?=|\|\|=|&&=)/g],
  ['class private fields #x', 74, /this\.#[a-z]|#[a-z_]+\s*[=;(]/g],
  ['class static block `static {`', 94, /static\s*\{/g],
  ['Array.prototype.at()', 92, /\.at\(-?\d/g],
  ['Object.hasOwn()', 93, /Object\.hasOwn\(/g],
  ['structuredClone()', 98, /structuredClone\(/g],
  ['String.replaceAll()', 85, /\.replaceAll\(/g],
  ['findLast / findLastIndex', 97, /\.findLast(Index)?\(/g],
  ['toSorted / toReversed', 110, /\.to(Sorted|Reversed)\(/g],
  ['AbortSignal.timeout()', 103, /AbortSignal\.timeout\(/g],
  ['requestIdleCallback', 47, /requestIdleCallback/g],
  ['scheduler.yield / postTask', 94, /scheduler\.(yield|postTask)/g],
  ['Array.groupBy', 117, /Object\.groupBy\(|\.groupBy\(/g],
  ['Intl.Segmenter', 87, /Intl\.Segmenter/g],
  ['top-level await', 89, /^\s*(const|let|var)?\s*[^;\n]*=\s*await\s/gm],
  ['numeric separators 1_000', 75, /\b\d[\d_]*_\d[\d_]*\b/g],
  ['globalThis', 71, /globalThis/g],
  ['queueMicrotask()', 71, /queueMicrotask/g],
  ['Promise.allSettled / any', 76, /Promise\.(allSettled|any)\(/g],
  ['Object.fromEntries()', 73, /Object\.fromEntries\(/g],
  ['.flat() / .flatMap()', 69, /\.flatMap\(|\.flat\(\)/g],
  ['String.matchAll()', 73, /\.matchAll\(/g],
  ['ResizeObserver', 64, /ResizeObserver/g],
  ['IntersectionObserver', 51, /IntersectionObserver/g],
  ['AbortController', 66, /AbortController/g],
  ['Element.toggleAttribute()', 69, /toggleAttribute\(/g],
  ['String.padStart()', 57, /\.padStart\(/g],
  ['Promise.prototype.finally', 63, /\.finally\(/g],
  ['async generators / for await', 63, /for await\(/g],
  // A regex literal with the d/v flag: it must START after an operator or an
  // opening bracket. (A looser pattern read the division in "*8/v.duration"
  // as the flag /v and put the player chunk at Chrome 90.) The body is one
  // bounded character class on purpose — nested quantifiers here backtracked
  // for over a minute on a 350 KB bundle.
  ['regex flag d / v', 90, /(?:^|[[({,;=:!&|?+\-*%<>\^~]|return\s+)\/[^/\n]{1,200}\/[gimsuy]*[dv][gimsuydv]*(?=[,.;)\s}]|$)/g],
  ['BigInt literal', 67, /\d[\d_]*n\b/g],
];
const CSS = [
  [':has()', 105, /:has\(/g],
  [':is() / :where()', 88, /:(is|where)\(/g],
  [':focus-visible', 86, /:focus-visible/g],
  ['color-mix()', 111, /color-mix\(/g],
  ['inset: (shorthand)', 87, /[{;\s]inset\s*:[^;}]/g],
  ['inset-inline / inset-block', 87, /inset-(inline|block)/g],
  ['aspect-ratio', 88, /aspect-ratio\s*:/g],
  ['clamp() / min() / max()', 79, /(clamp|min|max)\(/g],
  ['dvh / svh / lvh units', 108, /\d(sv|lv|dv)h\b/g],
  ['@container', 105, /@container/g],
  ['@layer', 99, /@layer/g],
  ['text-wrap: balance', 114, /text-wrap\s*:/g],
  ['scrollbar-gutter', 94, /scrollbar-gutter/g],
  ['content-visibility', 85, /content-visibility/g],
  ['overflow: clip', 90, /overflow(-[xy])?\s*:\s*clip/g],
  ['CSS nesting (&)', 112, /(^|[{,]\s*)&\s*[.:\[{ >+~]/gm],
  ['backdrop-filter', 76, /(^|[^-])backdrop-filter/g],
  ['unprefixed mask*', 120, /(^|[^-])mask(-image)?\s*:/gm],
  ['scroll-behavior', 61, /scroll-behavior/g],
  ['overscroll-behavior', 63, /overscroll-behavior/g],
  ['gap (flex or grid)', 84, /(^|[^-])gap\s*:/gm],
  ['grid / subgrid', 57, /(display\s*:\s*grid|subgrid)/g],
  ['position: sticky', 56, /position\s*:\s*sticky/g],
  ['env() / safe-area', 69, /env\(safe-area/g],
  ['@supports', 28, /@supports/g],
];
const row = ([name, ver, re], text) => `  ${String(count(text, re)).padStart(5)}  Chrome ${String(ver).padStart(3)}+  ${name}`;
const show = (title, list, text, floor) => {
  console.log(`\n${title}`);
  const rows = list.map((f) => [count(text, f[2]), f]).filter(([n]) => n).sort((a, b) => b[1][1] - a[1][1]);
  rows.forEach(([n, f]) => console.log(row(f, text)));
  const newest = rows.length ? rows[0][1][1] : 0;
  const ok = newest <= floor;
  console.log(`  -> newest required feature: Chrome ${newest}+ ${floor ? (ok ? `(within the Chrome ${floor} floor)` : `(ABOVE the Chrome ${floor} floor — FAIL)`) : ''} (${rows.length} of ${list.length} feature families present)`);
  return ok;
};
const a = show('APP JS (boot chunk)', JS, main, 71);
const b = show('PLAYER JS (on-demand chunk)', JS, player, 71);
show('CSS (all)', CSS, css, 0);
console.log(a && b ? '\nCOMPAT SCAN: PASS' : '\nCOMPAT SCAN: FAIL');
process.exit(a && b ? 0 : 1);
