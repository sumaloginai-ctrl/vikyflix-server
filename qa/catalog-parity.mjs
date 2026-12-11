// Proves the compact catalog format is lossless, and shows what it saves.
//
// The reference is the FULL catalog exactly as the server serves it. The
// server's encoder (server/catalog-compact.js) runs here on that reference,
// the result goes through JSON (as on the wire), and the web client's own
// decoder (web/src/catalogCompact.js) rebuilds the items. Every field of
// every item is then compared with the reference; absent and null are treated
// as the same "no value", as every reader of the catalog does.
//
// usage: node qa/catalog-parity.mjs [live|offline]
//   offline (default) encodes here — no server restart needed
//   live            also fetches ?compact=1 from the server and checks that
//                   the running server's own encoding decodes identically
// exit code 1 on any mismatch.
import zlib from 'node:zlib';
import compactEncoder from '../server/catalog-compact.js';
import { expandCompactCatalog, isCompactCatalog } from '../web/src/catalogCompact.js';

const BASE = process.env.BASE_URL || 'http://localhost:5000';
const mode = process.argv[2] || 'offline';
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
const ms = (t) => `${Date.now() - t} ms`;
let failures = 0;

const getJson = async (url) => {
  const res = await fetch(url, { headers: { 'Accept-Encoding': 'identity' } });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  const text = await res.text();
  return { text, json: JSON.parse(text) };
};

// "No value" is one state: the key is missing, undefined or null.
function same(a, b, path, out) {
  const na = a === undefined || a === null ? null : a;
  const nb = b === undefined || b === null ? null : b;
  if (na === null || nb === null || typeof na !== 'object' || typeof nb !== 'object') {
    if (na !== nb) { out.push(`${path}: full=${JSON.stringify(na)} compact=${JSON.stringify(nb)}`); return false; }
    return true;
  }
  if (Array.isArray(na) !== Array.isArray(nb)) { out.push(`${path}: array vs object`); return false; }
  if (Array.isArray(na)) {
    if (na.length !== nb.length) { out.push(`${path}: length ${na.length} vs ${nb.length}`); return false; }
    return na.every((v, i) => same(v, nb[i], `${path}[${i}]`, out));
  }
  const keys = new Set([...Object.keys(na), ...Object.keys(nb)]);
  let ok = true;
  for (const k of keys) if (!same(na[k], nb[k], `${path}.${k}`, out)) ok = false;
  return ok;
}

function compare(reference, decoded, label) {
  const ref = Array.isArray(reference) ? reference : reference.movies;
  const got = Array.isArray(decoded) ? decoded : decoded.movies;
  const diffs = [];
  let bad = 0;
  if (ref.length !== got.length) { diffs.push(`item count ${ref.length} vs ${got.length}`); bad++; }
  for (let i = 0; i < Math.min(ref.length, got.length); i++) {
    const out = [];
    if (!same(ref[i], got[i], `#${i}`, out)) { bad++; if (diffs.length < 12) diffs.push(...out.slice(0, 3)); }
  }
  let fields = 0;
  for (const m of ref) fields += Object.keys(m).length;
  console.log(`  ${label}: ${got.length} items, ${fields} fields compared — ${bad === 0 ? 'IDENTICAL' : `${bad} item(s) DIFFER`}`);
  diffs.forEach(d => console.log(`     ${d}`));
  if (bad) failures++;
  return bad === 0;
}

console.log(`## CATALOG PARITY (${mode}) against ${BASE}`);
const tFetch = Date.now();
const full = await getJson(`${BASE}/api/moviebox/catalog`);
const reference = full.json;
const fullBytes = Buffer.byteLength(full.text, 'utf8');
const fullGz = zlib.gzipSync(Buffer.from(full.text, 'utf8'), { level: 6 }).length;
console.log(`  full format: ${(fullBytes / 1048576).toFixed(1)} MB raw, ${kb(fullGz)} gzip, fetched in ${ms(tFetch)}`);

if (mode === 'live') {
  const t = Date.now();
  const live = await getJson(`${BASE}/api/moviebox/catalog?compact=1`);
  if (!isCompactCatalog(live.json)) { console.log('  server did not return the compact format (old server code still running?)'); process.exit(1); }
  compare(reference, expandCompactCatalog(live.json), 'server encoding');
  console.log(`  fetched + parsed in ${ms(t)}`);
}

// Offline: the server's encoder on the reference, through JSON, client decoder.
let t = Date.now();
const encoded = compactEncoder.encodeCompactCatalog(reference);
const encodeMs = Date.now() - t;
t = Date.now();
const wire = JSON.stringify(encoded);
const compactBytes = Buffer.byteLength(wire, 'utf8');
const compactGz = zlib.gzipSync(Buffer.from(wire, 'utf8'), { level: 6 }).length;
t = Date.now();
const parsed = JSON.parse(wire);
const parseMs = Date.now() - t;
t = Date.now();
const decoded = expandCompactCatalog(parsed);
const expandMs = Date.now() - t;
compare(reference, decoded, 'local encoding');
let boiler = 0, extra = 0;
for (const r of parsed.rows) { if (r[14] === 1) boiler++; if (r[16] & 8) extra++; }
console.log(`  compact: ${(compactBytes / 1048576).toFixed(1)} MB raw (${(fullBytes / compactBytes).toFixed(1)}x smaller), ${kb(compactGz)} gzip (${(fullGz / compactGz).toFixed(1)}x smaller)`);
console.log(`  encode ${encodeMs} · parse ${parseMs} (full format parses in ~${Math.round(parseMs * fullBytes / compactBytes)} by proportion) · expand ${expandMs}`);
console.log(`  dictionaries ${kb(Buffer.byteLength(JSON.stringify(encoded.dict), 'utf8'))} · boilerplate descriptions rebuilt from the title: ${boiler} · rows with exceptions: ${extra}`);
process.exit(failures ? 1 : 0);
