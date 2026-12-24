'use strict';
/**
 * Compact catalog wire format — opt-in via `?compact=1` on
 * `GET /api/moviebox/catalog`. The default (full) format is untouched, so
 * apps already installed keep working.
 *
 * Same information as the full catalog; nothing is dropped. What is constant
 * or derivable is simply not repeated 65,000 times:
 *   - `subjectId` is the id without its `mb_` prefix, `year` is the release
 *     year, `isSeries` follows `subjectType`, the proxy artwork paths follow
 *     the id, `formattedDuration` follows `duration`, and `source` /
 *     `videoUrl` / `hasResource` / `dubsEnriched` have a default value.
 *     Anything that does NOT follow the rule travels in `extra`.
 *   - Small vocabularies (genres, countries, languages, the quality corner,
 *     CDN URL prefixes) are sent once as dictionaries.
 *   - Half of all descriptions are the source site's generated sentence
 *     "Watch <title> online in high definition on VikyFlix MovieBox."; a
 *     marker lets the client rebuild it from the title.
 *   - Rows are arrays in a fixed order instead of objects with 27 key names.
 *
 * `qa/catalog-parity.mjs` decodes this format with the web client's own
 * decoder and checks every field of every row against the full format.
 * Change the layout here and in web/src/catalogCompact.js together.
 *
 * Row layout (index → meaning):
 *    0 id digits        1 title             2 releaseDate      3 addedAt
 *    4 discoveredAt     5 rating            6 duration         7 genres (dict.g)
 *    8 posterUrl        9 backdropUrl      10 detailPath      11 corner (dict.k)
 *   12 country (dict.c) 13 orig. lang      14 description     15 audio editions
 *   16 flags            17 extra (only when flagged)
 * URL value: null, or [prefix index into dict.u, remainder].
 * Original language: 0 = none, else index into dict.l plus one.
 * Edition: [language index into dict.l, subjectId, detailPath].
 * A null in a scalar slot means the full item has no value there.
 */

const FLAG_SERIES = 1;             // subjectType 2 and isSeries true (else 1 / false)
const FLAG_BACKDROP_IS_POSTER = 2; // backdrop is the poster proxy path
const FLAG_NO_RESOURCE = 4;        // hasResource false (else true)
const FLAG_EXTRA = 8;              // row[17] holds an object of exceptions
const FLAG_DUBS_FALSE = 16;        // dubsEnriched false (else true)
const FLAG_DUBS_UNDEF = 32;        // dubsEnriched has no value
const FLAG_NO_POSTER_KEY = 64;     // the full item has no `poster` key
const FLAG_NO_BACKDROP_KEY = 128;  // the full item has no `backdrop` key

const BOILERPLATE = /^Watch (.+) online in high definition on VikyFlix MovieBox\.?$/;
const HANDLED_KEYS = new Set(['id', 'subjectId', 'title', 'year', 'releaseDate', 'addedAt', 'description', 'genres', 'rating',
  'poster', 'posterUrl', 'backdrop', 'backdropUrl', 'subjectType', 'videoUrl', 'detailPath', 'hasResource', 'corner',
  'countryName', 'duration', 'formattedDuration', 'isSeries', 'source', 'discoveredAt', 'dubsEnriched', 'audioVersions',
  'originalLanguage']);

// The label the catalog carries for a runtime in seconds ("2h 19m", "45m").
function formatDuration(seconds) {
  const min = Math.round(Number(seconds) / 60);
  if (!Number.isFinite(min) || min <= 0) return undefined;
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;
}

const hasValue = (v) => v !== undefined && v !== null;

function encodeCompactCatalog(payload) {
  const movies = Array.isArray(payload.movies) ? payload.movies : [];
  const dictionaries = { g: [], c: [], k: [], l: [], u: [] };
  const indexers = {};
  for (const name of Object.keys(dictionaries)) {
    const seen = new Map();
    indexers[name] = (value) => {
      if (!seen.has(value)) { seen.set(value, seen.size); dictionaries[name].push(value); }
      return seen.get(value);
    };
  }
  const { g: genre, c: country, k: corner, l: language, u: prefix } = indexers;

  const url = (value) => {
    if (!hasValue(value)) return null;
    const s = String(value);
    const cut = s.lastIndexOf('/') + 1;
    return [prefix(s.slice(0, cut)), s.slice(cut)];
  };

  const rows = movies.map((m) => {
    const id = String(m.id || '');
    const digits = id.startsWith('mb_') ? id.slice(3) : id;
    // .jpg suffix lets Cloudflare's default cache store thumbnails at the edge.
    const posterPath = `/api/moviebox/poster/${id}.jpg`;
    const backdropPath = `/api/moviebox/backdrop/${id}.jpg`;
    let flags = 0;
    const extra = {};

    if (m.subjectType === 2) flags |= FLAG_SERIES;
    else if (m.subjectType !== 1) extra.subjectType = m.subjectType;
    if (m.isSeries !== (m.subjectType === 2)) extra.isSeries = m.isSeries;
    if (m.subjectId !== digits) extra.subjectId = m.subjectId;

    const release = String(m.releaseDate || '');
    if (m.year !== release.slice(0, 4)) extra.year = m.year;

    // The same rows the full format serves. /api/moviebox/catalog slims each
    // row before sending (slimCatalogMovies in index.js); the compact encoding
    // reproduces those rules here so both formats carry identical data —
    // qa/catalog-parity.mjs live compares the two responses of one server.
    // The first version skipped this and shipped a `detailUrl` on every row
    // that the full format drops.
    // Rows saved before the .jpg suffix existed carry the extensionless proxy
    // path; normalise so the NO_POSTER_KEY / BACKDROP_IS_POSTER defaults match
    // the full format's slimmed output.
    const artPath = (value) => (typeof value === 'string'
      && /^\/api\/moviebox\/(?:poster|backdrop)\/mb_[^./?#]+$/.test(value) ? `${value}.jpg` : value);
    const posterValue = artPath(m.poster);
    const backdropValue = artPath(m.backdrop);
    const noPosterKey = !('poster' in m) || posterValue === m.posterUrl;
    const noBackdropKey = !('backdrop' in m) || backdropValue === m.backdropUrl || backdropValue === m.posterUrl;
    if (noPosterKey) flags |= FLAG_NO_POSTER_KEY;
    else if (posterValue !== posterPath) extra.poster = posterValue;
    if (noBackdropKey) flags |= FLAG_NO_BACKDROP_KEY;
    else if (backdropValue === posterPath) flags |= FLAG_BACKDROP_IS_POSTER;
    else if (backdropValue !== backdropPath) extra.backdrop = backdropValue;

    if (m.hasResource !== true) {
      if (m.hasResource === false) flags |= FLAG_NO_RESOURCE; else extra.hasResource = m.hasResource;
    }
    if (m.dubsEnriched !== true) {
      flags |= m.dubsEnriched === false ? FLAG_DUBS_FALSE : FLAG_DUBS_UNDEF;
    }
    if (hasValue(m.videoUrl)) extra.videoUrl = m.videoUrl;
    if (m.source !== 'MovieBox') extra.source = m.source;
    if (m.formattedDuration !== formatDuration(m.duration)) extra.formattedDuration = m.formattedDuration;

    let rating = null;
    if (typeof m.rating === 'string') rating = m.rating;
    else if (hasValue(m.rating)) extra.rating = m.rating;

    let genres = null;
    if (Array.isArray(m.genres)) genres = m.genres.map((x) => genre(typeof x === 'string' ? x : String(x && x.name !== undefined ? x.name : x)));
    else extra.genres = m.genres;

    let description = m.description;
    if (typeof description === 'string' && BOILERPLATE.test(description) && BOILERPLATE.exec(description)[1] === m.title) {
      description = 1;
    }

    let editions = null;
    if (Array.isArray(m.audioVersions)) {
      editions = m.audioVersions.map((v) => (v && typeof v === 'object'
        ? [language(String(v.language)), v.subjectId, v.detailPath]
        : v));
    } else if ('audioVersions' in m) {
      extra.audioVersions = m.audioVersions;
    }

    for (const key of Object.keys(m)) {
      // audioVersions is the editions column; detailUrl is dropped by the slimming.
      if (key !== 'audioVersions' && key !== 'detailUrl' && !HANDLED_KEYS.has(key)) extra[key] = m[key];
    }

    const row = new Array(17);
    row[0] = digits;
    row[1] = m.title;
    row[2] = release;
    row[3] = m.addedAt;
    row[4] = hasValue(m.discoveredAt) ? m.discoveredAt : null;
    row[5] = rating;
    row[6] = hasValue(m.duration) ? m.duration : null;
    row[7] = genres;
    row[8] = url(m.posterUrl);
    row[9] = url(m.backdropUrl);
    row[10] = hasValue(m.detailPath) ? m.detailPath : null;
    row[11] = hasValue(m.corner) ? corner(String(m.corner)) : null;
    row[12] = hasValue(m.countryName) ? country(String(m.countryName)) : null;
    row[13] = hasValue(m.originalLanguage) ? language(String(m.originalLanguage)) + 1 : 0;
    row[14] = hasValue(description) ? description : null;
    row[15] = editions;
    row[16] = flags;
    if (Object.keys(extra).length) { row[16] = flags | FLAG_EXTRA; row[17] = extra; }
    return row;
  });

  return {
    compact: 1,
    v: 1,
    source: payload.source,
    fetchedAt: payload.fetchedAt,
    total: payload.total === undefined ? movies.length : payload.total,
    ...(payload.limited ? { limited: true } : {}),
    dict: dictionaries,
    rows,
  };
}

module.exports = { encodeCompactCatalog, formatDuration };
