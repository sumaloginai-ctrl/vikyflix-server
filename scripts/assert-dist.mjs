// Assert the built site is actually shippable (ERR-33, 2026-12-15).
//
// Why this exists: `vite build` EMPTIES outDir before writing. If the build is
// interrupted (session killed, OOM, a teammate restarting the PC) the dist
// folder is left with fonts/icons but NO index.html — and the live site then
// answers 404 on / while /api/health stays 200, so health-only monitoring
// reports "clean" (the site was down ~2.5 days that way).
//
// Run after every build (wired into `npm run build`): exits 0 only when
// dist/index.html exists, is non-trivial, references a built asset, and every
// referenced hashed asset file is present on disk.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, '..', 'dist');
const indexPath = path.join(dist, 'index.html');
const fail = (msg) => {
  console.error('DIST ASSERT FAILED: ' + msg);
  process.exit(1);
};

let html;
try {
  html = fs.readFileSync(indexPath, 'utf8');
} catch {
  fail('missing ' + indexPath + ' — the build did not complete (dist was emptied but never written)');
}
if (html.length < 1000) fail('index.html is suspiciously small (' + html.length + ' bytes)');
if (!/id=["']root["']/.test(html)) fail('index.html has no app root element');
if (!/assets\/[A-Za-z0-9._-]+\.js/.test(html)) fail('index.html references no built JS asset');

// Every local asset referenced by index.html must exist (a half-written build
// leaves dangling hashes and the page loads a blank screen).
const refs = [...html.matchAll(/(?:src|href)=["'](\/?assets\/[^"']+)["']/g)].map((m) => m[1]);
if (!refs.length) fail('index.html references no /assets/ files');
for (const ref of refs) {
  const file = path.join(dist, ref.replace(/^\//, ''));
  if (!fs.existsSync(file)) fail('referenced asset missing: ' + ref);
}

const jsFiles = fs.readdirSync(path.join(dist, 'assets')).filter((n) => n.endsWith('.js'));
if (jsFiles.length < 2) fail('only ' + jsFiles.length + ' JS chunks in assets — build looks truncated');

console.log('DIST ASSERT OK: index.html ' + html.length + ' bytes, ' + refs.length + ' linked assets present, ' + jsFiles.length + ' JS chunks');
