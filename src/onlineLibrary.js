// Online library (MovieBox catalog) integration.
// The online titles are merged straight into the app's All Movies and
// Web Series pages so the whole catalog behaves like the web setup — one
// unified library of local files + online content, with no separate tab.
// Unicode script ranges → language (titles written in native scripts)
const LANG_SCRIPT_TESTS = [
  { re: /[\u0900-\u097F]/, lang: 'Hindi' },        // Devanagari
  { re: /[\u0B80-\u0BFF]/, lang: 'Tamil' },        // Tamil
  { re: /[\u0C00-\u0C7F]/, lang: 'Telugu' },       // Telugu
  { re: /[\u0C80-\u0CFF]/, lang: 'Kannada' },      // Kannada
  { re: /[\u0D00-\u0D7F]/, lang: 'Malayalam' },    // Malayalam
  { re: /[\u0A00-\u0A7F]/, lang: 'Punjabi' },      // Gurmukhi
  { re: /[\u0600-\u06FF]/, lang: 'Arabic' },       // Arabic
  { re: /[\uAC00-\uD7AF\u1100-\u11FF]/, lang: 'Korean' },   // Hangul
  { re: /[\u3040-\u30FF]/, lang: 'Japanese' },     // Kana
  { re: /[\u4E00-\u9FFF]/, lang: 'Chinese' },      // CJK
  { re: /[\u0400-\u04FF]/, lang: 'Russian' },      // Cyrillic
  { re: /[\u0E00-\u0E7F]/, lang: 'Thai' }          // Thai
];

const LANG_WORD_RE = /\b(hindi|tamil|telugu|malayalam|kannada|punjabi|korean|japanese|chinese|mandarin|cantonese|spanish|espanol|filipino|tagalog|indonesian|arabic|turkish|russian|french|german|deutsch)\b/i;

const LANG_SYNONYMS = {
  hindi: 'Hindi', tamil: 'Tamil', telugu: 'Telugu', malayalam: 'Malayalam',
  kannada: 'Kannada', punjabi: 'Punjabi',
  korean: 'Korean', japanese: 'Japanese', chinese: 'Chinese', mandarin: 'Chinese',
  cantonese: 'Chinese', spanish: 'Spanish', espanol: 'Spanish', filipino: 'Filipino',
  tagalog: 'Filipino', indonesian: 'Indonesian', arabic: 'Arabic', turkish: 'Turkish',
  russian: 'Russian', french: 'French', german: 'German', deutsch: 'German'
};

const normLang = (word) => LANG_SYNONYMS[String(word || '').toLowerCase()] || null;

export function detectOnlineLanguage(movie) {
  const title = (movie && movie.title) || '';

  // 1. Explicit "[Language]" / "(Language)" annotation or trailing tag
  const annotation = (title.match(/[\[\(]([^\]\)]{2,24})[\]\)]/) || [null, null])[1];
  if (annotation) {
    const word = (annotation.match(LANG_WORD_RE) || [null])[0];
    if (word) return normLang(word);
    for (const t of LANG_SCRIPT_TESTS) if (t.re.test(annotation)) return t.lang;
  }
  const trail = title.match(/\b(hindi|tamil|telugu|malayalam|kannada|bengali|punjabi|english|korean|japanese|chinese|spanish|french|filipino|indonesian|turkish|arabic|russian)\b\s*$/i);
  if (trail) return normLang(trail[1]) || (trail[1][0] + trail[1].slice(1).toLowerCase());

  // 2. Title written natively in another script
  for (const t of LANG_SCRIPT_TESTS) if (t.re.test(title)) return t.lang;

  // 3. Industry genre markers imply the language
  const genreText = (movie && movie.genres ? movie.genres.join(' ') : '') || '';
  if (/bollywood|qawwali|ghazal/i.test(genreText)) return 'Hindi';
  if (/kollywood/i.test(genreText)) return 'Tamil';
  if (/\btollywood\b/i.test(genreText)) return 'Telugu';

  // 4. Language keywords anywhere in the title
  const word = (title.match(LANG_WORD_RE) || [null])[0];
  if (word) return normLang(word);

  // No evidence at all. Claiming 'English' by default was the single
  // biggest category defect: 23k rows — Korean films, Thai films, Indian
  // regional films without annotations — all sat in the English hub.
  // Returning null means "unknown": the title simply claims no language
  // category until the enrichment stamp or its own evidence says otherwise.
  return null;
}

// Film country → the language the film was MADE in. MovieBox dub rows
// inherit the film's own country, so this repairs "A Dog's Perfect
// Christmas [Tamil]" (country Canada) into English without a detail fetch.
const COUNTRY_LANGUAGE = {
  'United Kingdom': 'English', 'United States': 'English', 'USA': 'English',
  'United States of America': 'English', 'Canada': 'English', 'Australia': 'English',
  'New Zealand': 'English', 'Ireland': 'English',
  'South Korea': 'Korean', 'Korea': 'Korean', 'Japan': 'Japanese',
  'France': 'French', 'Spain': 'Spanish', 'Mexico': 'Spanish',
  'Russia': 'Russian', 'China': 'Chinese', 'Hong Kong': 'Chinese',
  'Taiwan': 'Chinese', 'Germany': 'German', 'Turkey': 'Turkish',
  'Thailand': 'Thai', 'Brazil': 'Portuguese', 'Portugal': 'Portuguese',
  'Italy': 'Italian', 'Indonesia': 'Indonesian', 'Vietnam': 'Vietnamese',
  'Nepal': 'Nepali', 'Sri Lanka': 'Sinhala'
};

const INDUSTRY_BY_LANGUAGE = {  English: 'Hollywood',
  Hindi: 'Bollywood',
  Tamil: 'Kollywood',
  Telugu: 'Tollywood',
  Malayalam: 'Mollywood',
  Kannada: 'Sandalwood',
  Punjabi: 'Punjabi Cinema',
  Korean: 'Korean Cinema',
  Japanese: 'Japanese Cinema',
  Chinese: 'Chinese Cinema',
  Spanish: 'Spanish Cinema',
  Filipino: 'Filipino Cinema',
  Indonesian: 'Indonesian Cinema',
  Arabic: 'Arabic Cinema',
  Turkish: 'Turkish Cinema',
  Russian: 'Russian Cinema',
  French: 'French Cinema',
  German: 'German Cinema'
};

export function detectOnlineIndustry(movie) {
  const genreText = ((movie && movie.genres) || []).join(' ');
  if (/nollywood/i.test(genreText)) return 'Nollywood';
  const detected = detectOnlineLanguage(movie);
  return (detected && INDUSTRY_BY_LANGUAGE[detected]) || 'International';
}

// MovieBox/local genre tokens → all matching catalog genre ids. A single raw
// genre field can contain several values, and membership is intentionally
// multi-label (e.g. "Action, Crime, Thriller" belongs to all three).
const GENRE_ALIASES = [
  [/\b(science fiction|sci[ -]?fi)\b/i, 'Sci-Fi'],
  [/\b(thriller|mystery|suspense)\b/i, 'Thriller'],
  [/\b(action|adventure|martial arts|war)\b/i, 'Action'],
  [/\b(crime|heist|gangster|police|investigation)\b/i, 'Crime'],
  [/\b(comedy|sitcom)\b/i, 'Comedy'],
  [/\bdrama\b/i, 'Drama'],
  [/\b(horror|supernatural)\b/i, 'Horror'],
  [/\b(romance|romantic)\b/i, 'Romance'],
  [/\b(animation|animated|cartoon)\b/i, 'Animation'],
  [/\b(fantasy|myth)\b/i, 'Fantasy']
];

export function mapCatalogGenres(rawGenres) {
  const values = Array.isArray(rawGenres) ? rawGenres : String(rawGenres || '').split(/[,;|/]+/);
  const raw = values
    .map((genre) => typeof genre === 'string' ? genre.trim() : String(genre?.name || '').trim())
    .filter(Boolean);
  const mapped = new Set();
  for (const value of raw) {
    for (const [re, label] of GENRE_ALIASES) {
      if (re.test(value)) mapped.add(label);
    }
  }
  return [...mapped, ...raw.filter((genre) => !mapped.has(genre))];
}

// A title can legitimately carry several genres, but a shelf row needs ONE
// home. Ordering by "most defining" genre keeps broad umbrella tags (Drama,
// Comedy) from pulling a horror film or a sci-fi film into the wrong row.
// Example: "Unholy Night" is Comedy + Horror at the source; it belongs in
// Horror, not Comedy. Documentary is distinct (non-fiction) and leads.
const PRIMARY_GENRE_PRIORITY = [
  'Documentary', 'Horror', 'Sci-Fi', 'Fantasy', 'Crime',
  'Thriller', 'Action', 'Romance', 'Comedy', 'Drama'
];
const PRIMARY_GENRE_LOOKUP = new Set(PRIMARY_GENRE_PRIORITY.map((g) => g.toLowerCase()));

export function pickPrimaryGenre(genres) {
  const list = (Array.isArray(genres) ? genres : []).map((g) => String(g || '').trim());
  for (const priority of PRIMARY_GENRE_PRIORITY) {
    if (list.some((g) => g.toLowerCase() === priority.toLowerCase())) return priority;
  }
  return list[0] || '';
}

// Canonical genre order for cards, shelves and detail pages: the primary
// genre first, then any other known shelf genre, then free-form source tags.
export function orderGenresForDisplay(genres) {
  const list = [...new Set((Array.isArray(genres) ? genres : [])
    .map((g) => String(g || '').trim())
    .filter(Boolean))];
  const present = new Set(list.map((g) => g.toLowerCase()));
  // Emit the canonical spelling ("Drama", "Sci-Fi") even when the source
  // shipped "drama" — card meta must never show a raw lowercase tag.
  const known = PRIMARY_GENRE_PRIORITY.filter((g) => present.has(g.toLowerCase()));
  const rest = list.filter((g) => !PRIMARY_GENRE_LOOKUP.has(g.toLowerCase()));
  return [...known, ...rest];
}

// The MovieBox site slaps language/quality brackets onto titles —
// "Gatta Kusthi [Hindi]", "The Vvaan [Hindi][CAM]" — even when the row's
// audio is the original language. The app keeps the display name clean
// (audio edition stays available in the player's Audio menu).
const TITLE_LANG_RE = /^[a-z\s]*\b(hindi|english|tamil|telugu|malayalam|kannada|bengali|bangla|punjabi|korean|japanese|chinese|mandarin|cantonese|spanish|spanishlatam|latam|esla|ptbr|filipino|tagalog|indonesian|turkish|arabic|russian|urdu|dutch|polish|marathi|gujarati|gujurati|oriya|odia|assamese|bhojpuri|french|german|italian|portuguese|vietnamese|thai|ukrainian|kurdish|malay|malaysia|persian|farsi|original|dual\s*audio)(\s+(dubbed|dub|subbed|sub|cam|camrip|hd|ts|version|audio))?$/i;
const TITLE_QUALITY_RE = /^(cam|camrip|ts|hdtv|hd|4k|uhd|hdrip|webrip|web[ -]?dl|hdr|bluray|blu[ -]?ray|1080p|720p|480p|360p|hq|dubbed|dub|sub|subbed)$/i;
const TITLE_FORMAT_RE = /^(full movie|full episode|full episodes|full series|complete series|movie|web series|tv series)$/i;
// MovieBox also ships per-region EDITIONS, not just audio languages. The
// "Version française" row of a film duplicated the Hindi row on every shelf:
// both displayed the same clean title, so the catalog looked like it had two
// copies. These tags identify an edition, never part of the film's name.
const TITLE_EDITION_RE = /^(version\s+fran[çc]aise|version\s+originale|en\s+fran[çc]ais|vf|vostfr|vf\s*\/\s*vostfr|espa[nñ]ol|latino|deutsch|italiano|portugu[êe]s|original\s+audio|original|multi\s*audio|(?:thai|english|hindi|tamil|telugu|spanish|french|international)\s+version|[\u0600-\u06FF\s]{2,})$/i;

export function cleanCatalogTitle(raw) {
  let t = String(raw || '');
  // Drop bracketed language/quality/edition tags: [Hindi], (English Dubbed),
  // [CAM], [Version française], [SpanishLatam], [Gujarati], [Ukrainian]…
  t = t.replace(/[\[\(]([^\]\)]{1,36})[\]\)]/g, (full, inner) => {
    const w = inner.trim();
    return TITLE_LANG_RE.test(w) || TITLE_QUALITY_RE.test(w) || TITLE_FORMAT_RE.test(w) || TITLE_EDITION_RE.test(w) ? ' ' : full;
  });
  // Trailing language/edition word: "The Traitors Telugu" → "The Traitors"
  t = t.replace(/\s*[-–]?\s*\b(hindi|english|tamil|telugu|malayalam|kannada|bengali|bangla|punjabi|korean|japanese|chinese|mandarin|cantonese|spanish|spanishlatam|filipino|indonesian|turkish|arabic|russian|urdu|marathi|gujarati|gujurati|oriya|odia|assamese|bhojpuri|french|german|italian|portuguese|vietnamese|thai|ukrainian|kurdish|malay|malaysia|persian|farsi)\s*(dubbed|dub|subbed|sub)?\s*$/i, '');
  t = t.replace(/\s*[-–]?\s*\bversion\s+fran[çc]aise\s*$/i, '');
  return t.replace(/\s{2,}/g, ' ').replace(/[\s\-–]+$/, '').trim();
}

/**
 * Normalized visible title used solely to detect duplicate cards that render
 * with identical labels inside the same section/shelf/grid.
 */
export function normalizedSectionTitle(raw) {
  let t = String(cleanCatalogTitle(raw) || raw || '');
  t = t
    .replace(/^www\.[a-z0-9.\-_]+\s*-\s*/gi, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ');
  return t
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function sectionYearOf(m) {
  if (!m) return 0;
  const raw = m.metadata?.year || m.year || (m.releaseDate ? String(m.releaseDate).slice(0, 4) : 0);
  const y = parseInt(raw, 10);
  return !isNaN(y) && y > 1900 ? y : 0;
}

/**
 * Guarantees a single section/shelf/grid never renders the same movie or show
 * twice: deduplicates by id/subjectId AND by normalized display title + year
 * (and identical title+releaseDate or same-year+country across mixed types).
 */
export function dedupeSectionItems(items) {
  if (!Array.isArray(items) || items.length === 0) return items || [];
  const out = [];
  const seenIds = new Set();
  const seenTypedYear = new Set();
  const seenTypedNoYear = new Set();
  const seenDateKey = new Set();
  const seenTitleCountryYear = new Set();

  for (let i = 0; i < items.length; i++) {
    const m = items[i];
    if (!m) continue;
    const idKey = m.id ? String(m.id) : (m.subjectId ? `mb_${m.subjectId}` : '');
    if (idKey && seenIds.has(idKey)) continue;

    const norm = normalizedSectionTitle(m.title);
    const isSeries = m._online ? String(m.subjectType) === '2' : Boolean(m.isSeries || m.subjectType === 2 || (Array.isArray(m.seasons) && m.seasons.length));
    const kind = isSeries ? 'S' : 'M';
    const year = sectionYearOf(m);
    const rd = m.releaseDate ? String(m.releaseDate).slice(0, 10) : '';
    const country = String(m.countryName || '').trim().toLowerCase();

    if (norm) {
      if (year) {
        const tyKey = `${kind}|${norm}|${year}`;
        if (seenTypedYear.has(tyKey)) continue;
        // Catch missing-year twin that already entered with year=0
        if (seenTypedNoYear.has(`${kind}|${norm}`)) continue;
        if (rd && seenDateKey.has(`${norm}|${rd}`)) continue;
        if (country && seenTitleCountryYear.has(`${norm}|${year}|${country}`)) continue;
        seenTypedYear.add(tyKey);
        if (rd) seenDateKey.add(`${norm}|${rd}`);
        if (country) seenTitleCountryYear.add(`${norm}|${year}|${country}`);
      } else {
        const tnKey = `${kind}|${norm}`;
        if (seenTypedNoYear.has(tnKey)) continue;
        // If a dated entry with exact same type + title already sits in this shelf, skip
        let existsTyped = false;
        for (const k of seenTypedYear) {
          if (k.startsWith(tnKey + '|')) { existsTyped = true; break; }
        }
        if (existsTyped) continue;
        seenTypedNoYear.add(tnKey);
      }
    }

    if (idKey) seenIds.add(idKey);
    out.push(m);
  }
  return out;
}


// Title-language scoring for the content we never show: Philippines/Tagalog
// and Nollywood/Igbo titles often arrive with blank country + generic
// "Drama" genre, so grammar markers are the only reliable signal.
const __TAG_STRONG = /\b(ang|ng|mga|alindog|dilag|lihim|pag-ibig|pagibig|puso|sinta|halik|tinik|baliw|tahanan|akong|ikaw|vivamax|teleserye|pinoy|kagandahan|kahindik)\b/i;
const __TAG_WEAK = /\b(si|ni|sa|kay|ko|mo|ka|rin|din|daw|ba|yung|nung|ako|siya|kami|tayo|sila|ito|iyan|iyon|doon|dito|kung|dahil|namin|amin|iyo|kanila|pala|naman|at)\b/gi;
const __NG_STRONG = /\b(nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood|onye|odinaka|chineke|chukwu|ekene|ikenga|odogwu|olorisa|orisa|orisha|obatala|iyami|aladura|abeni|ayaba|sango|osun)\b/i;
const __NG_WEAK = /\b(emeka|ngozi|uche|ife|nwa|obi|ezinne|amaka|somto)\b/gi;
function __foreignTitle(title) {
  const t = String(title || '').toLowerCase();
  if (__TAG_STRONG.test(t) || __NG_STRONG.test(t)) return true;
  const tagWeak = new Set((t.match(__TAG_WEAK) || []).map(w => w.toLowerCase()));
  if (tagWeak.size >= 2) return true;
  const ngWeak = new Set((t.match(__NG_WEAK) || []).map(w => w.toLowerCase()));
  return ngWeak.size >= 2;
}

// Every keyword the two content-policy scanners (this file's isExcludedOnline
// and App.jsx's _isExcludedItemImpl) look for in a title, synopsis or
// language list. One pass over the text replaces eight separate regex scans
// per title — on 65k titles that was a third of the boot pipeline. The
// separators cannot occur in the text, so word boundaries are unchanged, and
// the verdicts are identical: qa/content-filter-parity.mjs checks every title
// of the live catalog against the original rule-by-rule implementation.
const POLICY_KEYWORDS = /\b(bengali|bangla|urdu|nollywood|yoruba|igbo|hausa|naija|nigerian|ghallywood|african movie|indonesia|indonesian|bahasa|sinetron|philippines|filipino|tagalog|pinoy|vivaone|vivamax|teleserye|calapan|punjabi|pollywood|marathi)\b/gi;
export function scanPolicyKeywords(title, desc, third) {
  const found = new Set();
  // A global match returns every keyword the text contains; lowercase keys
  // match what the callers test for (the original regexes were /i).
  for (const word of `${title}\u0001${desc}\u0001${third || ''}`.match(POLICY_KEYWORDS) || []) found.add(word.toLowerCase());
  return found;
}

export function isExcludedOnline(m) {
  if (!m) return false;
  const title = String(m.title || '');
  const desc = String(m.description || m.summary || '');
  const country = String(m.countryName || '');
  const genres = (m.genres || []).map(g => (typeof g === 'string' ? g : g.name || '')).join(' ');
  const hit = scanPolicyKeywords(title, desc, genres);
  const any = (...words) => words.some(w => hit.has(w));
  // For rules that read only the title and synopsis: a keyword that turned up
  // solely in the genre list is re-checked against those two fields, so the
  // verdict is exactly the original rule's.
  const inText = (re, ...words) => any(...words) && (re.test(title) || re.test(desc));
  // Bengali / Bangla
  if (any('bengali', 'bangla')) return true;
  if (/[\u0980-\u09FF]/.test(title) || /[\u0980-\u09FF]/.test(desc)) return true;
  if (/bangladesh/i.test(country)) return true;
  // Urdu / Pakistani
  if (any('urdu')) return true;
  if (/pakistan/i.test(country) && !/india/i.test(title)) return true;
  // Nigerian / Nollywood / African Web Uploads
  if (/nigeria|ghana|ivory coast|côte d'ivoire|congo|cameroon|south africa|kenya|tanzania|uganda|zambia|zimbabwe|senegal|ethiopia|mozambique|botswana|namibia|rwanda|somalia/i.test(country)) return true;
  if (any('nollywood', 'yoruba', 'igbo', 'hausa', 'naija', 'nigerian', 'ghallywood')) return true;
  // Indonesian
  if (/indonesia/i.test(country) || inText(/\b(indonesia|indonesian|bahasa|sinetron)\b/i, 'indonesia', 'indonesian', 'bahasa', 'sinetron')) return true;
  // Philippines / Filipino / Tagalog
  if (/philippines|filipino|tagalog/i.test(country) || inText(/\b(philippines|filipino|tagalog|pinoy|vivaone|vivamax|teleserye)\b/i, 'philippines', 'filipino', 'tagalog', 'pinoy', 'vivaone', 'vivamax', 'teleserye')) return true;
  if (__foreignTitle(title)) return true;
  // Punjabi / Pollywood
  if (any('punjabi', 'pollywood')) return true;
  if (/[\u0A00-\u0A7F]/.test(title) || /[\u0A00-\u0A7F]/.test(desc)) return true;
  // Marathi
  return any('marathi');
}

export const isBengaliOnline = isExcludedOnline;

/**
 * Adapt a flat online record (poster / genres / year at the top level) to the
 * shared library card shape (metadata + _genres + _languages) so the merged
 * cards render identically to local files.
 */
export function decorateOnlineMovie(m) {
  if (isExcludedOnline(m)) return null;
  const rawGenres = Array.isArray(m.genres) ? m.genres : (m.genres ? [m.genres] : []);
  const mappedGenres = mapCatalogGenres(rawGenres);
  const orderedGenres = orderGenresForDisplay(mappedGenres);
  const primaryGenre = pickPrimaryGenre(orderedGenres);
  // The card's language = the film's ORIGINAL language — never a dub.
  // MovieBox serves one row per audio edition ("Drones [Tamil][CAM]"), so
  // classifying by the edition's audio filed English films under "Tamil"
  // and Telugu films under whatever dub sorted first. Priority: the
  // authoritative stamp the server records from the dubs array, then the
  // film's own country (dub rows inherit the film's country), then title
  // detection. Dub languages stay available as audio on the title.
  const isForeignOrigin = Boolean(m.countryName && m.countryName !== "India" && m.countryName !== "Pakistan");
  const stamped = (typeof m.originalLanguage === 'string' &&
    !/^(original|dual(\s+audio)?)$/i.test(m.originalLanguage))
    ? m.originalLanguage
    : null;
  const countryLang = COUNTRY_LANGUAGE[String(m.countryName || '').trim()] || null;
  const detectedLang = detectOnlineLanguage(m);
  // An Indian row whose title is a language-tagged DUB edition and whose
  // editions include a different non-South Indian language has no reliable
  // origin: "Chaalchitro [Tamil]" is a Bengali series with Hindi/Telugu
  // dubs, and "Student of the Year 3 [Malayalam]" is a Hindi film. Claiming
  // the title's tag as the film's language put those dubs in Tamil/Malayalam
  // shelves. Unknown is the honest answer until the source stamps the
  // original; such a title simply claims no language collection.
  const AMBIGUOUS_ORIGIN_LANGS = new Set(['Hindi', 'Bengali', 'Punjabi', 'Marathi', 'Gujarati', 'Urdu']);
  const isIndianCountry = String(m.countryName || '').trim() === 'India';
  const editionLangs = Array.isArray(m.audioVersions)
    ? m.audioVersions.map((v) => v && v.language).filter((l) => l && !/^(original|dual(\s+audio)?)$/i.test(l))
    : [];
  const ambiguousDubOrigin = isIndianCountry && !stamped && !countryLang && detectedLang
    && editionLangs.some((l) => AMBIGUOUS_ORIGIN_LANGS.has(l) && l !== detectedLang);
  // language may legitimately be null ("unknown") — such a title claims NO
  // language category rather than a wrong one. It stays reachable through
  // search, genres and home shelves, and the enrichment stamp promotes it
  // into its true category the moment the source reveals the original.
  const language = ambiguousDubOrigin ? null : (stamped || countryLang || detectedLang);
  const industry = isForeignOrigin ? "Hollywood" : detectOnlineIndustry(m);
  const releaseTs = m.releaseDate ? new Date(m.releaseDate).getTime() : 0;
  const y = parseInt(m.year, 10);
  const fallbackTs = !isNaN(y) && y > 1900 ? new Date(`${y}-06-15`).getTime() : 0;
  const calculatedAddedAt = (!isNaN(releaseTs) && releaseTs > 0)
    ? releaseTs
    : ((typeof m.addedAt === 'number' && m.addedAt > 0) ? m.addedAt : fallbackTs);
  // The fallback synopsis is built from the raw row title, so quality and
  // language tags leak into it: "Watch The Unknown[CAM] online…". Strip the
  // tag vocabulary from display copy (the title cleaner already does this).
  const cleanDesc = (t) => String(t || '').replace(/\s*\[(?:CAM|HDTS|HD|HINDI|TAMIL|TELUGU|MALAYALAM|KANNADA|ENGLISH|DUBBED|ORIGINAL|ORG)\]/gi, '').trim();
  const displayDescription = cleanDesc(m.description);

  const allLanguages = mergePlayableLanguages(language ? [language] : [], m.audioVersions);

  return {
    ...m,
    addedAt: calculatedAddedAt,
    title: cleanCatalogTitle(m.title) || m.title,
    seriesTitle: m.seriesTitle ? cleanCatalogTitle(m.seriesTitle) : m.seriesTitle,
    description: displayDescription,
    poster: m.posterUrl || m.poster,
    backdrop: m.backdropUrl || m.posterUrl || m.backdrop,
    metadata: {
      poster: m.posterUrl || m.poster,
      backdrop: m.backdropUrl || m.posterUrl || m.backdrop,
      rating: m.rating,
      year: m.year,
      summary: displayDescription,
      genres: orderedGenres
    },
    // Canonical order (primary genre first) so every shelf, card and detail
    // page agrees on what kind of film this is. Free-form source tags follow.
    _genres: orderedGenres,
    _primaryGenre: primaryGenre,
    // Language collections are ORIGIN collections. A dub is an audio option,
    // not a second nationality: the Tamil edition of a Hindi film must not
    // appear in Tamil Cinema, and the Hindi edition of a Tamil film belongs
    // to Tamil Cinema (the film's origin), not Bollywood. When the source
    // gives no reliable original language the title claims no language
    // collection instead of a wrong one.
    _languages: language ? [language] : [],
    _allLanguages: allLanguages,
    _industry: industry,
    _online: true
  };
}

export function getItemRecency(item) {
  if (!item) return 0;
  if (item.releaseDate) {
    const ts = new Date(item.releaseDate).getTime();
    if (!isNaN(ts) && ts > 0) return ts;
  }
  if (typeof item.addedAt === 'number' && item.addedAt > 0) return item.addedAt;
  const y = parseInt(item.metadata?.year || item.year, 10);
  if (!isNaN(y) && y > 1900) {
    return new Date(`${y}-06-15`).getTime();
  }
  return 0;
}

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Returns true strictly if the title was released or added within the last 7 days (1 week).
 * After 1 week has passed, it is no longer marked as NEW.
 */
export function isItemNew(item) {
  if (!item) return false;
  const currentYear = new Date().getFullYear();
  const year = parseInt(item.metadata?.year || item.year || (item.releaseDate ? String(item.releaseDate).slice(0, 4) : 0), 10);
  if (year && year < currentYear) {
    return false;
  }
  // "New" means newly ADDED to our catalog — a film that hit the source this
  // week belongs on the New Releases shelf even if it premiered months ago
  // (the old releaseDate-only rule silently hid them; the "Sigma" bug).
  const discTs = typeof item.discoveredAt === 'number' ? item.discoveredAt : 0;
  const relTs = item.releaseDate ? new Date(item.releaseDate).getTime() : 0;
  const ts = discTs > 0 ? discTs : ((relTs > 0) ? relTs : (typeof item.addedAt === 'number' ? item.addedAt : 0));
  if (!ts) return false;
  const ageMs = Date.now() - ts;
  return ageMs >= -86400000 * 2 && ageMs <= ONE_WEEK_MS;
}


export function isNewReleaseItem(item, windowDays = 30) {
  if (!item) return false;
  // "New Releases" = films that hit cinema/release recently. Strictly the
  // movie's own release date within 30 days — nothing about when we first
  // saw the row. (When a title entered OUR catalog is "Recently Added".)
  const relTs = item.releaseDate ? new Date(item.releaseDate).getTime() : 0;
  if (isNaN(relTs) || relTs <= 0) return false;
  // Future-dated junk (the source stamps rows "2027") must never qualify —
  // in a newest-first sort it would pin the top slot forever.
  if (relTs > Date.now() + 2 * 86400000) return false;
  return Date.now() - relTs <= windowDays * 86400000;
}

// "Holiday" collection — Christmas & festive titles, Amazon-collections
// style. Title and genre tags decide; the description only counts for the
// strong keywords so unrelated films don't leak in via filler text.
export function isHolidayItem(item) {
  if (!item) return false;
  const HOLIDAY_RE = /\b(christmas|xmas|santa|jingle|noel|holiday)\b/i;
  const STRONG_RE = /\b(christmas|xmas|santa)\b/i;
  const genres = Array.isArray(item.genres) ? item.genres.join(' ') : '';
  if (HOLIDAY_RE.test(item.title || '')) return true;
  if (HOLIDAY_RE.test(genres)) return true;
  return STRONG_RE.test(item.description || '');
}

export function isRecentlyAddedItem(item, windowDays = 1) {
  if (!item) return false;
  // "Recently Added" = titles that entered OUR catalog in the last day.
  // The arrival stamp is refreshed for rows inside the source's publish log,
  // so this is the app's own intake feed.
  const discTs = typeof item.discoveredAt === 'number' ? item.discoveredAt : 0;
  if (!discTs || Date.now() - discTs > windowDays * 86400000) return false;

  // Country backfills stamp every harvested row with a fresh arrival time.
  // Without a release-year guard, a 2014 film picked up today sits beside
  // this week's premieres under "Recently Added". Keep the shelf to the
  // current release year; older films still live in their genre shelves.
  const releaseTs = item.releaseDate ? new Date(item.releaseDate).getTime() : 0;
  if (!isNaN(releaseTs) && releaseTs > 0) {
    if (releaseTs > Date.now() + 2 * 86400000) return false;
    return new Date(releaseTs).getFullYear() === new Date().getFullYear();
  }
  const year = parseInt(item.metadata?.year || item.year, 10);
  return !isNaN(year) && year === new Date().getFullYear();
}

/** Source rows stamped with a future release date (the "2028" junk) must
 *  not pin the top of a newest-first category shelf. */
export function isFutureDatedItem(item, toleranceDays = 2) {
  if (!item || !item.releaseDate) return false;
  const relTs = new Date(item.releaseDate).getTime();
  return !isNaN(relTs) && relTs > Date.now() + toleranceDays * 86400000;
}

export function mergePlayableLanguages(baseLangs, audioVersions) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    if (!raw) return;
    const clean = String(raw).replace(/\s+(dub|audio)$/i, '').trim();
    if (
      !clean ||
      /^(original(\s+audio)?|dual(\s+audio)?|esla|ptbr|multi\s*audio|vostfr)$/i.test(clean) ||
      /\bsub(?:bed|s|titles?)?$/i.test(clean)
    ) {
      return;
    }
    const normalized = normLang(clean) || (clean.charAt(0).toUpperCase() + clean.slice(1));
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(normalized);
    }
  };
  if (Array.isArray(baseLangs)) {
    for (let i = 0; i < baseLangs.length; i++) push(baseLangs[i]);
  }
  if (Array.isArray(audioVersions)) {
    for (let i = 0; i < audioVersions.length; i++) {
      push(audioVersions[i] && audioVersions[i].language);
    }
  }
  return out;
}

const INDIAN_LANGUAGE_SET = new Set([
  'hindi', 'tamil', 'telugu', 'malayalam', 'kannada', 'bengali',
  'punjabi', 'marathi', 'gujarati', 'oriya', 'odia', 'assamese', 'bhojpuri', 'urdu'
]);

function getLanguageSortTier(item, targetLangLower) {
  if (!item || isFutureDatedItem(item)) return -1;
  const isNative =
    (Array.isArray(item._languages) && item._languages.some((l) => String(l).toLowerCase() === targetLangLower)) ||
    String(item.originalLanguage || '').toLowerCase() === targetLangLower;
  if (!INDIAN_LANGUAGE_SET.has(targetLangLower)) return isNative ? 2 : 1;
  const country = String(item.countryName || '').trim().toLowerCase();
  const isIndian =
    country === 'india' ||
    item._industry === 'Bollywood' ||
    item._industry === 'South Indian' ||
    (Array.isArray(item._languages) && item._languages.some((l) => INDIAN_LANGUAGE_SET.has(String(l).toLowerCase()))) ||
    (Array.isArray(item._genres) && item._genres.some((g) => /^(kollywood|tollywood|bollywood|mollywood|sandalwood)$/i.test(String(g))));
  return (isNative || isIndian) ? 2 : 1;
}

/**
 * Comparator for a single language collection: future-dated junk sinks,
 * native/Indian titles precede foreign-country dubs, and ties sort by recency
 * (with native-origin edge on identical timestamps).
 */
export function compareLanguagePriority(a, b, langName) {
  const t = String(langName || '').trim().toLowerCase();
  if (!t) return getItemRecency(b) - getItemRecency(a);
  const ta = getLanguageSortTier(a, t);
  const tb = getLanguageSortTier(b, t);
  if (ta !== tb) return tb - ta;
  const recDiff = getItemRecency(b) - getItemRecency(a);
  if (recDiff !== 0) return recDiff;
  const na = (
    (Array.isArray(a._languages) && a._languages.some((l) => String(l).toLowerCase() === t)) ||
    String(a.originalLanguage || '').toLowerCase() === t
  ) ? 1 : 0;
  const nb = (
    (Array.isArray(b._languages) && b._languages.some((l) => String(l).toLowerCase() === t)) ||
    String(b.originalLanguage || '').toLowerCase() === t
  ) ? 1 : 0;
  return nb - na;
}

export function sortLanguageItems(items, langName) {
  if (!Array.isArray(items) || items.length <= 1 || !langName) return items || [];
  return items.slice().sort((a, b) => compareLanguagePriority(a, b, langName));
}

function commonPrefixLength(a, b) {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

function withinOneEditDistance(a, b) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a.charCodeAt(i) === b.charCodeAt(j)) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else { i++; j++; }
    }
  }
  if (i < la || j < lb) edits++;
  return edits <= 1;
}

function searchWordMatchesToken(word, tok) {
  if (!word || !tok) return false;
  if (word === tok) return true;
  if (tok.length >= 3 && word.indexOf(tok) === 0) return true;
  if (tok.length >= 4 && word.indexOf(tok) >= 0) return true;
  if (tok.length >= 4 && word.length >= 4 && withinOneEditDistance(tok, word)) return true;
  if (tok.length >= 5 && word.length >= 5 && Math.abs(tok.length - word.length) <= 3) {
    const pfx = commonPrefixLength(tok, word);
    const minReq = Math.max(5, Math.ceil(Math.min(tok.length, word.length) * 0.65));
    if (pfx >= minReq) return true;
  }
  return false;
}

export function parseSearchQuery(rawQuery) {
  const q = String(rawQuery || '').toLowerCase().trim();
  const tokens = q ? q.split(/[^a-z0-9]+/).filter(Boolean) : [];
  const anchors = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.length >= 3) {
      anchors.push(t.slice(0, 3));
      if (t.length >= 6) anchors.push(t.slice(-3));
    } else if (t.length >= 2) {
      anchors.push(t);
    }
  }
  return { q, tokens, anchors };
}

/**
 * Shared relevance score across Web and TV search modals: supports exact/prefix
 * /substring matches, multi-word + prefix/1-edit typo tolerance ("Aakasala oka
 * tara" -> "Aakasamlo Oka Tara"), and breaks equal scores toward complete
 * multi-audio cards so dedupe keeps all dubbed editions (e.g. Tamil).
 */
export function matchSearchScore(item, titleLower, hayLower, queryOrParsed) {
  const parsed = typeof queryOrParsed === 'string' ? parseSearchQuery(queryOrParsed) : queryOrParsed;
  const q = parsed && parsed.q ? parsed.q : '';
  if (!q) return 0;
  const tokens = parsed.tokens || [];
  let base = 0;

  if (hayLower.indexOf(q) >= 0) {
    if (titleLower === q) base = 100;
    else if (titleLower.indexOf(q) === 0) base = 80;
    else if (titleLower.indexOf(q) >= 0) base = 60;
    else base = 12;
  } else {
    const anchors = parsed.anchors || [];
    const hasAnchor = !anchors.length || anchors.some((a) => hayLower.indexOf(a) >= 0);
    if (hasAnchor && tokens.length === 1 && q.length >= 4) {
      const titleWords = titleLower.split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
      if (titleWords.some((w) => searchWordMatchesToken(w, q))) base = 40;
    } else if (hasAnchor && tokens.length >= 2) {
      const titleWords = titleLower.split(/[^a-z0-9]+/).filter(Boolean);
      const hayWords = hayLower.split(/[^a-z0-9]+/).filter(Boolean);
      let matched = 0;
      let titleHits = 0;
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (titleWords.some((w) => searchWordMatchesToken(w, tok))) {
          matched++;
          titleHits++;
        } else if (hayWords.some((w) => w === tok || (tok.length >= 4 && w.indexOf(tok) === 0))) {
          matched++;
        }
      }
      if (matched === tokens.length && titleHits >= 1) {
        base = 45 + Math.round((titleHits / tokens.length) * 20);
      }
    }
  }

  if (base <= 0) return 0;
  const rating = parseFloat((item && item.metadata && item.metadata.rating) || (item && item.rating)) || 0;
  const avLen = item && Array.isArray(item.audioVersions) ? Math.min(item.audioVersions.length, 8) : 0;
  return base + Math.min(rating, 9.9) + avLen * 0.12;
}
