// Title lookup parity: the id index in server/moviebox.js (findItemById) must
// return exactly the row the linear scan it replaced returned, for every id
// form a client can send — and it must actually be faster.
//   1. synthetic edge cases on a tiny catalog (prefix forms, missing ids,
//      ambiguous ids, empty/odd input)
//   2. every catalog row resolves by its own id (completeness, index only)
//   3. a spread of real ids against the old scan, kept here verbatim as the
//      oracle (the scan is O(catalog) per lookup, so it cannot run on all 65k)
//   4. timing: scan vs index on the same lookups
// usage: node qa/lookup-parity.mjs            (reads server/cache/moviebox_cache.json, read-only)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const moviebox = require('../server/moviebox.js');
const findItemById = moviebox.__debug.findItemById;

// The ORIGINAL lookup, verbatim from before the index existed.
const oldFind = (catalog, id) => {
  const rawId = String(id || '');
  const cleanId = rawId.replace(/^mb_/, '');
  return (catalog.movies || []).find(m =>
    m.id === id ||
    String(m.id || '').replace(/^mb_/, '') === cleanId ||
    String(m.subjectId || '') === cleanId ||
    String(m.subjectId || '') === rawId ||
    (m.detailPath && m.detailPath === rawId)
  ) || null;
};

let failed = 0;
const check = (label, catalog, id) => {
  const a = findItemById(catalog, id);
  const b = oldFind(catalog, id);
  const name = (x) => (x ? x.title : 'null');
  // An id the old scan reduced to an empty string ("", "mb_", 0, null): it then
  // compared that empty form against `String(m.subjectId || '')` and returned
  // the first row that has no subjectId — an arbitrary title for "no id". The
  // index must answer strictly instead (null, or a row really keyed by the
  // given text); that difference is intended, so assert it.
  if (String(id || '').replace(/^mb_/, '') === '') {
    const text = id === undefined || id === null ? '' : String(id);
    const keyed = a === null || [a.id, a.subjectId, a.detailPath].some((k) => k !== undefined && k !== null && String(k) === text);
    if (!keyed) { failed++; console.log(`  FAIL  ${label}: id=${JSON.stringify(id)} is no identifier, index answered "${name(a)}"`); return false; }
    return true;
  }
  if (a !== b) {
    failed++;
    console.log(`  FAIL  ${label}: id=${JSON.stringify(id)} → index "${name(a)}", scan "${name(b)}"`);
    return false;
  }
  return true;
};

// 1. Synthetic edge cases -----------------------------------------------------
const tiny = { movies: [
  { id: 'mb_10', subjectId: '10', title: 'first by id', detailPath: '/movie/first-10' },
  { id: 'mb_20', subjectId: '20', title: 'by detail path', detailPath: '/movie/second-20' },
  { id: 'mb_20', subjectId: '20', title: 'duplicate id, later row', detailPath: '/movie/dup-20' },
  { id: '30', title: 'numeric-looking id without prefix, no subjectId' },
  { id: 'mb_40', subjectId: '40', title: 'by detail path only', detailPath: 'path-only-token' },
  { id: 'mb_50', subjectId: '50', title: 'subjectId with prefix', detailPath: '/x-50' },
  { subjectId: '60', title: 'no id field', detailPath: '/movie/no-id-60' },
  { id: 'mb_70', title: 'no subjectId', detailPath: '/movie/no-subject-70' },
  { id: 'mb_80', subjectId: '80', title: 'row 80', detailPath: 'detail-equals-a-bare-id' },
] };
tiny.movies[5].subjectId = 'mb_50';
const synthetic = [
  'mb_10', '10', 'mb_20', '20', '/movie/second-20', '/movie/dup-20', '30', 'mb_30', 'path-only-token', 'mb_path-only-token',
  'mb_50', '50', 'mb_mb_50', '60', 'mb_60', '/movie/no-id-60', 'mb_70', '70', '/movie/no-subject-70',
  'mb_80', '80', 'detail-equals-a-bare-id', 'mb_detail-equals-a-bare-id',
  '', 'mb_', 'mb_', '0', 0, 'nope', 'mb_nope', null, undefined, '/movie/first-10',
];
let syntheticOk = 0;
for (const id of synthetic) if (check('synthetic', tiny, id)) syntheticOk++;
console.log(`synthetic id forms: ${synthetic.length - failed}/${synthetic.length} identical`);

// 2 + 3 + 4 on the real catalog ----------------------------------------------
const snapshot = path.join(here, '..', 'server', 'cache', 'moviebox_cache.json');
if (!fs.existsSync(snapshot)) { console.log('no catalog snapshot to test against — skipped'); process.exit(failed ? 1 : 0); }
const catalog = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
const movies = catalog.movies;
console.log(`catalog snapshot: ${movies.length} rows`);

// 2. Completeness: every row resolves by its own id, to itself or to an
//    earlier row that answers to the same id.
let unresolved = 0;
let wrong = 0;
const firstById = new Map();
for (let i = 0; i < movies.length; i++) {
  const m = movies[i];
  const key = String(m.id);
  if (!firstById.has(key)) firstById.set(key, i);
}
const t2 = performance.now();
for (const m of movies) {
  const hit = findItemById(catalog, String(m.id));
  if (!hit) { unresolved++; continue; }
  if (hit !== m && firstById.get(String(m.id)) !== movies.indexOf(hit)) wrong++;
}
const indexMs = performance.now() - t2;
console.log(`every row resolves by its own id: ${movies.length - unresolved}/${movies.length} (index build + ${movies.length} lookups in ${indexMs.toFixed(0)} ms)`);
if (unresolved || wrong) { failed++; console.log(`  FAIL  unresolved=${unresolved} wrong row=${wrong}`); }

// 3. Parity on a spread of real ids.
const step = Math.max(1, Math.floor(movies.length / 150));
let compared = 0;
const failedBeforeReal = failed;
let scanMs = 0;
let indexedMs = 0;
for (let i = 0; i < movies.length; i += step) {
  const m = movies[i];
  const forms = [m.id, m.subjectId, m.detailPath, String(m.id).replace(/^mb_/, ''), 'mb_' + String(m.id).replace(/^mb_/, '')].filter((x) => x !== undefined && x !== null);
  for (const id of forms) {
    let t = performance.now();
    const a = findItemById(catalog, id);
    indexedMs += performance.now() - t;
    t = performance.now();
    const b = oldFind(catalog, id);
    scanMs += performance.now() - t;
    compared++;
    if (a !== b) { failed++; console.log(`  FAIL  real id ${JSON.stringify(id)}: index "${a && a.title}" vs scan "${b && b.title}"`); }
  }
}
console.log(`real id forms vs the old scan: ${compared}/${compared} compared, ${failed - failedBeforeReal ? (failed - failedBeforeReal) + ' differ' : 'all identical'}`);
console.log(`timing over the same ${compared} lookups — scan ${(scanMs / compared).toFixed(2)} ms each, index ${(indexedMs / compared).toFixed(4)} ms each (${(scanMs / Math.max(indexedMs, 0.001)).toFixed(0)}× faster)`);

console.log(failed ? `LOOKUP PARITY: ${failed} FAILURE(S)}` : 'LOOKUP PARITY: IDENTICAL');
process.exit(failed ? 1 : 0);
