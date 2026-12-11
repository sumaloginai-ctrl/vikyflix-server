// One-off migration for the poster cache rename (2026-12-02 audit):
// the server now names cached artwork by sha256 of its URL instead of md5.
// This script renames existing files to their new names IN PLACE — a local
// rename per file, never a re-download — so the first warmer cycle after the
// restart finds every poster already cached.
//
//   node scripts/poster-hash-migrate.mjs
//
// Reads CACHE_DIR from server/.env exactly like the server does; prints only
// counts, never paths. Run it once BEFORE restarting the server.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import url from 'node:url';

const serverDir = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..', 'server');
// Minimal .env reader (no dependency on the server's dotenv here).
const env = {};
try {
  for (const line of fs.readFileSync(path.join(serverDir, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch (e) { /* no .env: the default cache directory is used */ }
const CACHE_DIR = env.CACHE_DIR || path.join(serverDir, 'cache');
const POSTERS = path.join(CACHE_DIR, 'posters');
// The catalog snapshot lives at the fixed path moviebox.js uses.
const SNAPSHOT = path.join(serverDir, 'cache', 'moviebox_cache.json');

const md5name = (remote, prefix) => prefix + crypto.createHash('md5').update(remote).digest('hex').substring(0, 20);
const shaname = (remote, prefix) => prefix + crypto.createHash('sha256').update(remote).digest('hex').substring(0, 20);

const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
const movies = Array.isArray(snapshot) ? snapshot : (Array.isArray(snapshot.movies) ? snapshot.movies : []);
console.log(`rows in snapshot: ${movies.length}`);

// One directory listing answers every "does it exist?" below — the same rule
// as the fixed warmer. (An earlier draft did one existsSync per name and took
// tens of minutes against this folder's 135k entries.)
const cached = new Set(fs.readdirSync(POSTERS));
console.log(`files in the poster cache: ${cached.size}`);

let renamed = 0; let alreadyNew = 0; let missing = 0; let colliding = 0;
const seen = new Set();
for (const row of movies) {
  if (!row) continue;
  const posterRemote = row.posterUrl
    || (typeof row.poster === 'string' && row.poster.startsWith('http') ? row.poster : null);
  const backdropRemote = row.backdropUrl
    || (typeof row.backdrop === 'string' && row.backdrop.startsWith('http') ? row.backdrop : null)
    || posterRemote;
  for (const [remote, prefix] of [[posterRemote, 'mb_'], [backdropRemote, 'mb_bd_']]) {
    if (!remote) continue;
    for (const suffix of ['', '_w700']) {
      const from = md5name(remote, prefix) + suffix + '.jpg';
      const to = shaname(remote, prefix) + suffix + '.jpg';
      const pair = from + '\u0000' + to;
      if (seen.has(pair)) continue;
      seen.add(pair);
      if (!cached.has(from)) { if (cached.has(to)) alreadyNew++; else missing++; continue; }
      if (cached.has(to)) { colliding++; continue; }   // both names present: keep the new one
      fs.renameSync(path.join(POSTERS, from), path.join(POSTERS, to));
      cached.delete(from); cached.add(to);
      renamed++;
      if (renamed % 20000 === 0) console.log(`  … ${renamed} renamed so far`);
    }
  }
}
console.log(`renamed: ${renamed}; already under the new name: ${alreadyNew}; not cached (left for the warmer): ${missing}; both names present (kept the new): ${colliding}`);
console.log(renamed + alreadyNew > 0 ? 'POSTER HASH MIGRATION: OK' : 'POSTER HASH MIGRATION: nothing to do');
