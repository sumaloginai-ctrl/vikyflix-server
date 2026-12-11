// Self-check for the "regex flag d / v" pattern in qa/tools/compat-scan.mjs:
// real flagged regex literals are found, divisions are not. Uses the same
// source text as the tool so the two cannot drift apart silently.
// usage: node qa/tools/compat-scan.selftest.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, 'compat-scan.mjs'), 'utf8');
const line = source.split('\n').find((l) => l.includes("['regex flag d / v'"));
if (!line) { console.log('pattern line not found in compat-scan.mjs'); process.exit(2); }
const literal = line.slice(line.indexOf('/(?:^') , line.lastIndexOf('/g') + 2);
const pattern = eval(literal);                      // the tool's own regex literal
const cases = [
  ['const m = s.match(/(a)(b)/d);', 1],
  ['x = y.replace(/\\p{L}+/vu, "")', 1],
  ['if (/^[a-z]+$/v.test(s)) ok()', 1],
  ['v.bitrate=(t[1]-t[0])*8/v.duration|0', 0],
  ['return a/b/d/c', 0],
  ['(a+b)/d', 0],
];
let bad = 0;
for (const [text, want] of cases) {
  const n = (text.match(pattern) || []).length;
  if (n !== want) bad++;
  console.log(`  ${n === want ? 'ok  ' : 'BAD '} ${n} match(es), wanted ${want}: ${text}`);
}
// And it must be fast on a big input without a closing slash (the failure mode).
const big = '/'.repeat(1) + 'a'.repeat(400000);
const t = Date.now();
(big.match(pattern) || []);
const ms = Date.now() - t;
console.log(`  ${ms < 2000 ? 'ok  ' : 'BAD '} 400 KB without a closing slash scanned in ${ms} ms`);
if (ms >= 2000) bad++;
console.log(bad ? `COMPAT-SCAN SELFTEST: ${bad} FAILURE(S)` : 'COMPAT-SCAN SELFTEST: PASS');
process.exit(bad ? 1 : 0);
