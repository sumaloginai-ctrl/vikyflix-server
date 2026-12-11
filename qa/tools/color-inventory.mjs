// Inventory of colours in a stylesheet that assume a dark canvas.
// usage: node qa/tools/color-inventory.mjs <file>
import fs from 'node:fs';
const file = process.argv[2];
const lines = fs.readFileSync(file, 'utf8').split('\n');

// Flatten the sheet into { media, selector, body } (one nesting level of
// @media is tracked; @keyframes bodies are skipped).
const rules = [];
let media = '', selector = '', body = '', inKeyframes = false;
for (const line of lines) {
  const opens = (line.match(/\{/g) || []).length;
  const closes = (line.match(/\}/g) || []).length;
  if (/^\s*@media/.test(line)) { media = line.trim().replace(/\s*\{$/, ''); continue; }
  if (/^\s*@keyframes/.test(line)) inKeyframes = true;
  if (inKeyframes) { if (closes > opens) inKeyframes = false; continue; }
  if (opens && !closes) { selector = line.replace(/\s*\{$/, '').trim(); body = ''; continue; }
  if (line.trim() === '}') { if (selector) rules.push({ media, selector, body }); selector = ''; body = ''; continue; }
  if (selector) body += line.trim() + ' ';
}

const BG = /(background|background-image|background-color)\s*:[^;]*/gi;
const DARK = /#[0-4][0-9a-f]{5}\b|#[0-4][0-9a-f]{2}\b|rgba\(\s*(?:[0-9]|1[0-9]|20)\s*,\s*(?:[0-9]|1[0-9]|2[0-9])\s*,\s*(?:[0-9]|1[0-9]|3[0-9])\s*,/i;
const WHITE_TEXT = /(?:^|\s|;)color\s*:\s*(?:#fff\b|#ffffff\b|white\b|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,)/i;
const WHITE_ALPHA = /rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0?\.\d+\s*\)/gi;

const whiteText = [], darkBg = [], whiteAlpha = [];
for (const r of rules) {
  if (WHITE_TEXT.test(r.body)) whiteText.push(r);
  const bgs = (r.body.match(BG) || []).join('; ');
  if (DARK.test(bgs)) darkBg.push(r);
  else if (WHITE_ALPHA.test(r.body)) whiteAlpha.push(r);
}
const show = (title, list) => {
  console.log(`\n== ${title}: ${list.length} ==`);
  list.forEach(r => console.log(`  ${r.media ? '[' + r.media.replace('@media ', '') + '] ' : ''}${r.selector.slice(0, 72)} { ${r.body.trim().slice(0, 140)} }`));
};
show('rules that set white text colour', whiteText);
show('rules with a dark background literal', darkBg);
const decls = new Map();
for (const r of whiteAlpha) for (const m of r.body.matchAll(WHITE_ALPHA)) decls.set(m[0].replace(/\s+/g, ''), (decls.get(m[0].replace(/\s+/g, '')) || 0) + 1);
console.log(`\n== other rules using white-alpha for surfaces/borders: ${whiteAlpha.length} ==`);
console.log('  distinct values:', [...decls.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0] + ' ×' + e[1]).join('  '));
