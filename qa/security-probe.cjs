// Server hardening probe. Read-only and non-destructive:
//  - the traversal check requests server/package.json (a non-sensitive file)
//    and never requests secrets
//  - it never triggers a catalog refresh or a scan
//  - the two POST checks use inputs that must be REJECTED before any file is
//    written or any outbound request is made
// usage: node qa/security-probe.cjs [base]      (default http://localhost:5000)
const BASE = process.argv[2] || process.env.BASE_URL || 'http://localhost:5000';
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail });
const T = (o = {}) => ({ ...o, signal: AbortSignal.timeout(10000) });
const text = async (r) => (await r.text()).slice(0, 80).replace(/\s+/g, ' ');

(async () => {
  console.log(`\n===== SECURITY ${BASE} =====`);

  // 1. Response headers
  const home = await fetch(BASE + '/', T());
  const h = Object.fromEntries(home.headers.entries());
  const csp = h['content-security-policy'] || '';
  check('Content-Security-Policy present', csp.length > 0);
  check('CSP forbids framing (clickjacking)', /frame-ancestors 'none'/.test(csp));
  check('CSP forbids plugins/objects', /object-src 'none'/.test(csp));
  check('CSP restricts scripts to same origin', /script-src 'self'/.test(csp));
  check('X-Content-Type-Options: nosniff', h['x-content-type-options'] === 'nosniff');
  check('X-Frame-Options: DENY', h['x-frame-options'] === 'DENY');
  check('Referrer-Policy set', Boolean(h['referrer-policy']));
  check('Permissions-Policy set', Boolean(h['permissions-policy']));
  check('Framework banner hidden (no x-powered-by)', !h['x-powered-by'], h['x-powered-by'] || '');
  if (BASE.startsWith('https://')) check('HSTS enabled', Boolean(h['strict-transport-security']));
  else console.log('  (HSTS is only sent on https — not checked for a http base)');

  // 2. Admin routes reject callers without the key
  for (const [method, p] of [['GET', '/api/telemetry/status'], ['GET', '/api/activity/status'], ['POST', '/api/moviebox/refresh']]) {
    const r = await fetch(BASE + p, T({ method }));
    check(`${method} ${p} rejects a missing key`, r.status === 401 || r.status === 429, `${r.status} ${await text(r)}`);
  }
  const wrong = await fetch(BASE + '/api/telemetry/status', T({ headers: { 'x-admin-key': 'wrong-key' } }));
  check('Admin route rejects a wrong key', wrong.status === 401);

  // 3. Path traversal on the subtitle file route (harmless file)
  const traversal = [
    '/api/movies/..%2F/subtitles/custom/package.json',
    '/api/movies/..%2F..%2F/subtitles/custom/package.json',
    '/api/movies/%2e%2e%2f/subtitles/custom/package.json',
    '/api/movies/..%5C/subtitles/custom/package.json',
    '/api/movies/..%2F/subtitles/custom/..%2Fpackage.json',
    '/api/movies/abc/subtitles/custom/..%2F..%2Fpackage.json',
  ];
  for (const p of traversal) {
    const r = await fetch(BASE + p, T());
    check(`Traversal blocked: ${p.slice(11, 58)}`, r.status !== 200, `${r.status} ${await text(r)}`);
  }

  // 4. Traversal / SSRF on the two POST subtitle routes (must be rejected
  //    before any write or outbound fetch)
  const sub = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nprobe' }) };
  const up = await fetch(BASE + '/api/movies/..%2Fqa-probe/subtitles/upload', T(sub));
  check('Upload rejects a traversal id (arbitrary file write)', up.status === 400, `${up.status} ${await text(up)}`);
  for (const url of ['http://127.0.0.1:5000/api/health', 'http://169.254.169.254/latest/meta-data/', 'https://localhost/', 'https://evil.example.com/sub.srt', 'file:///etc/passwd']) {
    const r = await fetch(BASE + '/api/movies/mb_1/subtitles/download', T({ ...sub, body: JSON.stringify({ sourceUrl: url }) }));
    check(`Subtitle download refuses ${url}`, r.status === 400, `${r.status} ${await text(r)}`);
  }

  // 5. Sensitive paths are not served
  for (const p of ['/.env', '/server/.env', '/.git/config', '/package.json', '/server.log', '/.git/HEAD', '/promo/generate_audio.js', '/promo/render_promo.js', '/download/..%2F..%2Fserver%2F.env']) {
    const r = await fetch(BASE + p, T());
    check(`Not served: ${p}`, r.status !== 200, `${r.status} ${r.headers.get('content-type') || ''}`);
  }
  const promo = await fetch(BASE + '/promo/', T());
  check('Promo page itself still loads', promo.status === 200, String(promo.status));

  // 6. Body limits
  const big = await fetch(BASE + '/api/telemetry/events', T({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events: [{ type: 'x', detail: 'a'.repeat(1024 * 1024) }] }) }));
  check('Oversized (1 MB) JSON body rejected', big.status === 413, String(big.status));

  // 7. Brute-force throttle on the admin key
  let throttled = 0;
  for (let i = 0; i < 12; i++) {
    const r = await fetch(BASE + '/api/telemetry/status', T({ headers: { 'x-admin-key': 'guess-' + i } }));
    if (r.status === 429) throttled++;
  }
  check('Admin-key guesses get throttled (429)', throttled > 0, `${throttled}/12 throttled`);

  // 8. CORS
  const okOrigin = BASE.startsWith('https://vikyflix.uk') ? 'https://localhost' : 'https://localhost';
  const allowed = await fetch(BASE + '/api/health', T({ headers: { Origin: okOrigin } }));
  check(`CORS allows the app origin (${okOrigin})`, allowed.headers.get('access-control-allow-origin') === okOrigin);
  const denied = await fetch(BASE + '/api/health', T({ headers: { Origin: 'https://evil.example.com' } }));
  check('CORS does not answer an unknown origin', !denied.headers.get('access-control-allow-origin'), denied.headers.get('access-control-allow-origin') || '');

  // 9. Routing hygiene
  const api404 = await fetch(BASE + '/api/does-not-exist', T());
  check('Unknown API path is a JSON 404', api404.status === 404 && /json/.test(api404.headers.get('content-type') || ''));
  const post = await fetch(BASE + '/', T({ method: 'POST' }));
  check('POST to the app shell is refused', post.status === 405 || post.status === 404, String(post.status));
  const spa = await fetch(BASE + '/tv', T());
  check('TV entry route serves the app', spa.status === 200);

  results.forEach(r => console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  → ' + r.detail : ''}`));
  const failed = results.filter(r => !r.ok).length;
  console.log(`  SUMMARY: ${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('probe crashed:', e.message); process.exit(2); });
