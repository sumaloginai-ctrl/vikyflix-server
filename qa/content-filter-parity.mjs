// The content policy is a hard constraint (AGENTS.md rule 1). The catalog
// scanners were rewritten to make one keyword pass per title instead of
// eight; this test proves the decisions did not change.
//
// The ORACLE below is the original implementation, kept verbatim. The code
// under test is what the app runs today (web/src/onlineLibrary.js and the
// scanner inside web/src/App.jsx, sliced out of the file). Both are run over
// every title of the live catalog — raw, and again after decoration, which is
// how the app uses each — and over synthetic edge cases.
//
// usage: node qa/content-filter-parity.mjs        (BASE_URL to pick the server)
// exit code 1 on any disagreement.
import { isExcludedOnline, decorateOnlineMovie, scanPolicyKeywords } from '../web/src/onlineLibrary.js';
import fs from 'node:fs';

const BASE = process.env.BASE_URL || 'http://localhost:5000';

// ---- Oracle: the original scanners, verbatim ---------------------------------
function oracleForeignTitle(title) {
  const __TAG_STRONG = /\b(ang|ng|mga|alindog|dilag|lihim|pag-ibig|pagibig|puso|sinta|halik|tinik|baliw|tahanan|akong|ikaw|vivamax|teleserye|pinoy|kagandahan|kahindik)\b/i;
  const __TAG_WEAK = /\b(si|ni|sa|kay|ko|mo|ka|rin|din|daw|ba|yung|nung|ako|siya|kami|tayo|sila|ito|iyan|iyon|doon|dito|kung|dahil|namin|amin|iyo|kanila|pala|naman|at)\b/gi;
  const __NG_STRONG = /\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood|onye|odinaka|chineke|chukwu|ekene|ikenga|odogwu|olorisa|orisa|orisha|obatala|iyami|aladura|abeni|ayaba|sango|osun)\b/i;
  const __NG_WEAK = /\b(emeka|ngozi|uche|ife|nwa|obi|ezinne|amaka|somto)\b/gi;
  const t = String(title || '').toLowerCase();
  if (__TAG_STRONG.test(t) || __NG_STRONG.test(t)) return true;
  const tagWeak = new Set((t.match(__TAG_WEAK) || []).map(w => w.toLowerCase()));
  if (tagWeak.size >= 2) return true;
  const ngWeak = new Set((t.match(__NG_WEAK) || []).map(w => w.toLowerCase()));
  return ngWeak.size >= 2;
}

function oracleIsExcludedOnline(m) {
  if (!m) return false;
  const title = String(m.title || '');
  const desc = String(m.description || m.summary || '');
  const country = String(m.countryName || '');
  const genres = (m.genres || []).map(g => (typeof g === 'string' ? g : g.name || '')).join(' ');
  if (/\b(bengali|bangla)\b/i.test(title) || /\b(bengali|bangla)\b/i.test(desc) || /\b(bengali|bangla)\b/i.test(genres)) return true;
  if (/[\u0980-\u09FF]/.test(title) || /[\u0980-\u09FF]/.test(desc)) return true;
  if (/bangladesh/i.test(country)) return true;
  if (/\burdu\b/i.test(title) || /\burdu\b/i.test(desc) || /\burdu\b/i.test(genres)) return true;
  if (/pakistan/i.test(country) && !/india/i.test(title)) return true;
  if (/nigeria|ghana|ivory coast|côte d'ivoire|congo|cameroon|south africa|kenya|tanzania|uganda|zambia|zimbabwe|senegal|ethiopia|mozambique|botswana|namibia|rwanda|somalia/i.test(country)) return true;
  if (/\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood)\b/i.test(title) ||
      /\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood)\b/i.test(desc) ||
      /\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood)\b/i.test(genres)) return true;
  if (/indonesia/i.test(country) || /\b(indonesia|indonesian|bahasa|sinetron)\b/i.test(title) || /\b(indonesia|indonesian|bahasa|sinetron)\b/i.test(desc)) return true;
  if (/philippines|filipino|tagalog/i.test(country) || /\b(philippines|filipino|tagalog|pinoy|vivaone|vivamax|teleserye)\b/i.test(title) || /\b(philippines|filipino|tagalog|pinoy|vivaone|vivamax|teleserye)\b/i.test(desc)) return true;
  if (oracleForeignTitle(title)) return true;
  if (/\b(punjabi|pollywood)\b/i.test(title) || /\b(punjabi|pollywood)\b/i.test(desc) || /\b(punjabi|pollywood)\b/i.test(genres)) return true;
  if (/[\u0A00-\u0A7F]/.test(title) || /[\u0A00-\u0A7F]/.test(desc)) return true;
  if (/\bmarathi\b/i.test(title) || /\bmarathi\b/i.test(desc) || /\bmarathi\b/i.test(genres)) return true;
  return false;
}

function oracleIsExcludedItemImpl(t) {
  if (!t) return false;
  const title = String(t.title || '');
  const desc = String(t.metadata?.summary || t.description || '');
  const country = String(t.countryName || '');
  const langs = (t._languages || []).join(' ');
  if (/\b(bengali|bangla)\b/i.test(title) || /\b(bengali|bangla)\b/i.test(desc) || /\b(bengali|bangla)\b/i.test(langs)) return true;
  if (/[\u0980-\u09FF]/.test(title) || /[\u0980-\u09FF]/.test(desc)) return true;
  if (/bangladesh/i.test(country)) return true;
  if (/\burdu\b/i.test(title) || /\burdu\b/i.test(desc) || /\burdu\b/i.test(langs)) return true;
  if (/pakistan/i.test(country) && !/india/i.test(title)) return true;
  if (/nigeria|ghana|ivory coast|côte d'ivoire|congo|cameroon|south africa|kenya|tanzania|uganda|zambia|zimbabwe|senegal|ethiopia|mozambique|botswana|namibia|rwanda|somalia/i.test(country)) return true;
  if (/\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood|african movie)\b/i.test(title) ||
      /\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood|african movie)\b/i.test(desc)) return true;
  const rVal = parseFloat(t.metadata?.rating || t.rating);
  if (!isNaN(rVal) && rVal <= 0) return true;
  if (t.rating === '0.0' || t.rating === '0') return true;
  if (!country && (!t.rating || rVal <= 0)) return true;
  if (/indonesia/i.test(country) || /\b(indonesia|indonesian|bahasa|sinetron)\b/i.test(title) || /\b(indonesia|indonesian|bahasa|sinetron)\b/i.test(desc)) return true;
  if (/philippines|filipino|tagalog/i.test(country) || /\b(philippines|filipino|tagalog|pinoy|vivaone|vivamax|teleserye|calapan)\b/i.test(title) || /\b(philippines|filipino|tagalog|pinoy|vivaone|vivamax|teleserye|calapan)\b/i.test(desc)) return true;
  if (/\b(punjabi|pollywood)\b/i.test(title) || /\b(punjabi|pollywood)\b/i.test(desc) || /\b(punjabi|pollywood)\b/i.test(langs)) return true;
  if (/[\u0A00-\u0A7F]/.test(title) || /[\u0A00-\u0A7F]/.test(desc)) return true;
  if (/\bmarathi\b/i.test(title) || /\bmarathi\b/i.test(desc) || /\bmarathi\b/i.test(langs)) return true;
  return false;
}

// ---- Code under test ------------------------------------------------------------
const app = fs.readFileSync(new URL('../web/src/App.jsx', import.meta.url), 'utf8');
const a = app.indexOf('// Title-language scoring for the content we never show');
const b = app.indexOf('  const isExcludedItem = (t)', a);
if (a < 0 || b < 0) throw new Error('could not find the app-level scanner in web/src/App.jsx');
const underTest = new Function('scanPolicyKeywords', `${app.slice(a, b)}\nreturn { _isExcludedItemImpl, __foreignTitle };`)(scanPolicyKeywords);
const newItem = (t) => underTest._isExcludedItemImpl(t) || (t && underTest.__foreignTitle(t.title));
const oldItem = (t) => oracleIsExcludedItemImpl(t) || (t && oracleForeignTitle(t.title));

let mismatches = 0;
const report = (label, total, bad, examples) => {
  console.log(`  ${label}: ${total} checked — ${bad === 0 ? 'IDENTICAL' : `${bad} DISAGREE`}`);
  examples.slice(0, 10).forEach(e => console.log(`     ${e}`));
  if (bad) mismatches += bad;
};

console.log(`## CONTENT FILTER PARITY against ${BASE}`);
const res = await fetch(`${BASE}/api/moviebox/catalog`, { headers: { 'Accept-Encoding': 'identity' } });
if (!res.ok) { console.log(`  catalog fetch failed: HTTP ${res.status}`); process.exit(1); }
const movies = (await res.json()).movies || [];

// 1. Raw rows, as isExcludedOnline sees them.
{
  let bad = 0, excluded = 0; const ex = [];
  for (const m of movies) {
    const o = oracleIsExcludedOnline(m), n = isExcludedOnline(m);
    if (o) excluded++;
    if (o !== n) { bad++; if (ex.length < 10) ex.push(`${m.title}: oracle=${o} new=${n}`); }
  }
  report('raw rows (isExcludedOnline)', movies.length, bad, ex);
  console.log(`     (excluded by this rule: ${excluded})`);
}
// 2. Decorated rows, as the app-level scanner sees them.
{
  let bad = 0, kept = 0, excluded = 0; const ex = [];
  for (const m of movies) {
    const d = decorateOnlineMovie(m);
    if (!d) continue;
    kept++;
    const o = oldItem(d), n = newItem(d);
    if (o) excluded++;
    if (o !== n) { bad++; if (ex.length < 10) ex.push(`${d.title}: oracle=${o} new=${n}`); }
  }
  report('decorated rows (app scanner)', kept, bad, ex);
  console.log(`     (excluded by this rule: ${excluded})`);
}
// 3. Synthetic edge cases: every keyword, in every field, on their own.
{
  const groups = [
    ['bengali', 'bangla'], ['urdu'], ['nollywood', 'yoruba', 'igbo', 'hausa', 'naija', 'nigerian', 'ghallywood'],
    ['indonesia', 'indonesian', 'bahasa', 'sinetron'], ['philippines', 'filipino', 'tagalog', 'pinoy', 'vivaone', 'vivamax', 'teleserye'],
    ['punjabi', 'pollywood'], ['marathi'],
  ];
  const onlyApp = ['african movie', 'calapan'];
  const cases = [];
  const base = { title: 'A Plain Film', description: 'A plain story.', countryName: 'United States', genres: ['Drama'], rating: '7.0', year: '2024' };
  for (const word of [...groups.flat(), ...onlyApp]) {
    for (const form of [word, word.toUpperCase(), `The ${word} Story`, `${word[0].toUpperCase()}${word.slice(1)}`]) {
      cases.push({ ...base, title: form });                                   // keyword in the title
      cases.push({ ...base, description: `Watch ${form} online` });           // keyword in the synopsis
      cases.push({ ...base, genres: ['Drama', form] });                       // keyword as a genre tag
    }
    // keyword only in the decorated language list
    cases.push({ decorated: { ...decorateOnlineMovie(base), _languages: [word[0].toUpperCase() + word.slice(1)] } });
  }
  cases.push({ ...base, countryName: 'Bangladesh' }, { ...base, countryName: 'Pakistan' }, { ...base, countryName: 'Pakistan', title: 'My India' });
  for (const c of ['Nigeria', 'Ghana', 'South Africa', 'Kenya', 'Indonesia', 'Philippines']) cases.push({ ...base, countryName: c });
  cases.push({ ...base, title: 'বাংলা সিনেমা' }, { ...base, description: 'বাংলা সিনেমা' }, { ...base, title: 'ਪੰਜਾਬੀ ਫ਼ਿਲਮ' });
  cases.push({ ...base, rating: '0.0' }, { ...base, rating: 0 }, { ...base, countryName: '', rating: '' }, { ...base, rating: null });
  cases.push({ ...base, title: 'Ang Lihim ng Puso' }, { ...base, title: 'Si Ni sa Kay' }, { ...base, title: 'Naija Boys' }, { ...base, title: 'Emeka and Ngozi' });
  let bad = 0; const ex = [];
  for (const c of cases) {
    if (c.decorated) {
      const o = oldItem(c.decorated), n = newItem(c.decorated);
      if (o !== n) { bad++; ex.push(`langs-only ${JSON.stringify(c.decorated._languages)}: oracle=${o} new=${n}`); }
      continue;
    }
    const o1 = oracleIsExcludedOnline(c), n1 = isExcludedOnline(c);
    if (o1 !== n1) { bad++; ex.push(`raw ${JSON.stringify(c).slice(0, 90)}: oracle=${o1} new=${n1}`); }
    const d = decorateOnlineMovie(c);
    if (d) { const o2 = oldItem(d), n2 = newItem(d); if (o2 !== n2) { bad++; ex.push(`decorated ${JSON.stringify(c).slice(0, 90)}: oracle=${o2} new=${n2}`); } }
  }
  report('synthetic edge cases', cases.length, bad, ex);
}

process.exit(mismatches ? 1 : 0);
