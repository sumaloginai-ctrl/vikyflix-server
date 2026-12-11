// Lists synchronous filesystem calls in the server code and flags the ones
// that can block the event loop for a long time: inside a loop, inside a
// request handler, or inside a timer.
//
// Why: warmMovieBoxPosters() called fs.existsSync() once per catalog row —
// 65,000 synchronous lookups in a row — every 20 minutes, and with the disk
// busy each one took 4.5 ms. The whole server (pages, posters, streams,
// /api/health) froze for 3 to 12 minutes, at 0 % CPU (ERR-23). One lookup is
// microseconds when the disk is quiet; the rule is about how many run back to
// back.
//
//   node qa/tools/fs-sync-scan.mjs server        exit 1 when a call is flagged
//
// How: one pass per file tracking brace depth (strings, template literals,
// regular-expression literals and comments are skipped), with a stack of the
// blocks that are open at each point: loop, request handler, timer or plain
// function. Only the modules the server actually loads are scanned (index.js
// and everything it requires). A call is FLAGGED when it is
//   - in a loop, or in a timer, or
//   - a bulk call in a request handler (readFileSync, readdirSync, …).
// A single existsSync()/statSync() in a handler is a NOTE: microseconds
// when the disk is quiet, and not what froze the server.
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] || 'server');
const SYNC = /\bfs\.(existsSync|statSync|lstatSync|readdirSync|readFileSync|writeFileSync|appendFileSync|mkdirSync|rmSync|rmdirSync|unlinkSync|renameSync|copyFileSync|cpSync|accessSync|openSync|realpathSync|statfsSync)\s*\(/;
const BULK = /^(readdirSync|readFileSync|writeFileSync|appendFileSync|openSync|cpSync|renameSync|copyFileSync|rmSync|rmdirSync)$/;
const LOOP = /\b(for\s*\(|while\s*\(|\.forEach\s*\(|\.map\s*\(|\.filter\s*\(|\.some\s*\(|\.every\s*\(|\.reduce\s*\(|\.sort\s*\()/;
const HANDLER = /\b(app|router|api)\.(get|post|put|patch|delete|use|all)\s*\(/;
const TIMER = /\bset(Interval|Timeout)\s*\(/;

// Kind of the block opened by the "{" that follows `head` (the code since the previous statement end).
const kindOf = (head) => (HANDLER.test(head) ? 'handler' : TIMER.test(head) ? 'timer' : LOOP.test(head) ? 'loop' : /function\b|=>|\bcatch\b|\bfinally\b|\bif\b|\belse\b|\btry\b/.test(head) ? 'function' : '');

// Returns [{ index, call, line, kinds: [...] }] plus nothing else: the scanner below is the only reader of the source.
function scan(source) {
  const stack = [];           // { kind, line, headAtOpen }
  const hits = [];
  let i = 0; let line = 1; let headStart = 0;      // head: code since the last ; { or }
  const n = source.length;
  const statementEnd = () => { headStart = i + 1; };
  while (i < n) {
    const c = source[i], d = source[i + 1];
    if (c === '\n') { line++; i++; continue; }
    if (c === '/' && d === '/') { while (i < n && source[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(source[i] === '*' && source[i + 1] === '/')) { if (source[i] === '\n') line++; i++; } i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') { i++; while (i < n && source[i] !== c) { if (source[i] === '\\') i++; if (source[i] === '\n') line++; i++; } i++; continue; }
    if (c === '{') { stack.push({ kind: kindOf(source.slice(headStart, i)), line }); statementEnd(); i++; continue; }
    if (c === '}') { stack.pop(); statementEnd(); i++; continue; }
    if (c === ';') { statementEnd(); i++; continue; }
    if (c === '/' && isRegexStart(source, i)) { i++; while (i < n && source[i] !== '/') { if (source[i] === '\\') i++; if (source[i] === '[') { while (i < n && source[i] !== ']') i++; } if (source[i] === '\n') break; i++; } i++; continue; }
    // A synchronous fs call at this position?
    if (c === 'f' && source.startsWith('fs.', i)) {
      const rest = source.slice(i, i + 40);
      const m = rest.match(SYNC);
      if (m) {
        // The statement so far (same line / since the last statement end) may hold a loop header on the same line.
        const head = source.slice(headStart, i);
        const kinds = stack.map((b) => b.kind);
        const loopHere = LOOP.test(head) || LOOP.test(source.slice(i, source.indexOf('\n', i) < 0 ? n : source.indexOf('\n', i)));
        hits.push({ name: m[1], call: `fs.${m[1]}(`, line, inLoop: kinds.includes('loop') || loopHere, where: [...kinds].reverse().find(Boolean) || 'module', blocks: stack.filter((b) => b.kind).map((b) => `${b.kind}@${b.line}`) });
      }
    }
    i++;
  }
  return hits;
}
// A "/" starts a regex literal when the previous non-space character is an operator, an opening bracket or the start of the file.
function isRegexStart(s, at) {
  let j = at - 1;
  while (j >= 0 && /\s/.test(s[j])) j--;
  return j < 0 || /[(,=:!&|?{};\n+*\-%<>^~]/.test(s[j]);
}

// The modules the server loads: index.js plus everything it requires locally.
function loadedModules(entry) {
  const seen = new Set(); const order = [];
  const visit = (file) => {
    if (seen.has(file) || !fs.existsSync(file)) return;
    seen.add(file); order.push(file);
    const source = fs.readFileSync(file, 'utf8');
    for (const m of source.matchAll(/require\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      const target = path.resolve(path.dirname(file), m[1]);
      visit(fs.existsSync(target) && fs.statSync(target).isDirectory() ? path.join(target, 'index.js') : `${target}.js`);
    }
  };
  visit(path.join(dir, entry));
  return order;
}

const files = loadedModules('index.js');
let flagged = 0; let noted = 0; let allowedCount = 0; let total = 0;
for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const lines = source.split(/\r?\n/);
  const hits = scan(source);
  if (!hits.length) continue;
  console.log(`\n${path.relative(dir, file)}`);
  for (const h of hits) {
    // An explicit, reasoned allowance written next to the call: the loop is
    // over a small, bounded set. Anything new without it still fails.
    const allowed = lines.slice(Math.max(0, h.line - 7), h.line).some((l) => l.includes('fs-sync-scan: ok'));
    const heavy = h.inLoop || h.where === 'timer' || (h.where === 'handler' && BULK.test(h.name));
    const bad = heavy && !allowed;
    const note = !heavy && h.where === 'handler';
    if (bad) flagged++;
    if (allowed) allowedCount++;
    if (note) noted++;
    total++;
    console.log(`  ${bad ? 'FLAG ' : allowed ? 'allow' : note ? 'note ' : 'ok   '} line ${String(h.line).padStart(4)}  ${h.call.padEnd(20)} ${h.inLoop ? 'in a loop' : 'in ' + h.where}${h.blocks.length ? `   [${h.blocks.join(' > ')}]` : ''}`);
  }
}
console.log(`\n${total} synchronous fs call(s) in the ${files.length} module(s) the server loads; ${flagged} flagged; ${allowedCount} allowed with a reason next to the call; ${noted} single lookups in handlers (noted).`);
console.log(flagged ? 'FS SYNC SCAN: FAIL — each flagged call blocks every request while it waits on disk' : 'FS SYNC SCAN: PASS');
process.exit(flagged ? 1 : 0);
