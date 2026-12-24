/**
 * Decoder for the server's compact catalog wire format — see
 * `server/catalog-compact.js` for the layout; the two must change together.
 * `qa/catalog-parity.mjs` proves the round trip against the full format.
 *
 * The result has the same item shape the full catalog has, so everything
 * downstream (decoration, filters, shelves, the player) is unchanged.
 * Every item gets the same properties in the same order, which keeps the
 * objects one shape for the engine.
 */

const FLAG_SERIES = 1;
const FLAG_BACKDROP_IS_POSTER = 2;
const FLAG_NO_RESOURCE = 4;
const FLAG_EXTRA = 8;
const FLAG_DUBS_FALSE = 16;
const FLAG_DUBS_UNDEF = 32;
const FLAG_NO_POSTER_KEY = 64;
const FLAG_NO_BACKDROP_KEY = 128;

// The label the catalog carries for a runtime in seconds ("2h 19m", "45m").
export function formatDuration(seconds) {
  const min = Math.round(Number(seconds) / 60);
  if (!Number.isFinite(min) || min <= 0) return undefined;
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;
}

export function isCompactCatalog(data) {
  return Boolean(data && data.compact === 1 && Array.isArray(data.rows) && data.dict);
}

export function expandCompactCatalog(data) {
  const { g, c, k, l, u } = data.dict;
  const rows = data.rows;
  const movies = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = `mb_${r[0]}`;
    const flags = r[16] | 0;
    const series = (flags & FLAG_SERIES) !== 0;
    // .jpg suffix lets Cloudflare's default cache store thumbnails at the edge.
    const posterPath = `/api/moviebox/poster/${id}.jpg`;
    const duration = r[6];
    const av = r[15];
    // A null in an optional scalar slot means "no value" — restore it as
    // undefined, the state the full format has when the key is missing.
    const optional = (v) => (v === null ? undefined : v);
    const m = {
      id,
      subjectId: id.slice(3),
      title: r[1],
      year: r[2].slice(0, 4),
      releaseDate: r[2],
      addedAt: r[3],
      description: r[14] === 1
        ? `Watch ${r[1]} online in high definition on VikyFlix MovieBox.`
        : r[14],
      genres: optional(r[7] === null ? undefined : r[7].map((x) => g[x])),
      rating: r[5],
      poster: (flags & FLAG_NO_POSTER_KEY) ? undefined : posterPath,
      posterUrl: r[8] === null ? undefined : u[r[8][0]] + r[8][1],
      backdrop: (flags & FLAG_NO_BACKDROP_KEY)
        ? undefined
        : ((flags & FLAG_BACKDROP_IS_POSTER) ? posterPath : `/api/moviebox/backdrop/${id}.jpg`),
      backdropUrl: r[9] === null ? undefined : u[r[9][0]] + r[9][1],
      subjectType: series ? 2 : 1,
      videoUrl: null,
      detailPath: optional(r[10]),
      hasResource: (flags & FLAG_NO_RESOURCE) === 0,
      corner: r[11] === null ? undefined : k[r[11]],
      countryName: r[12] === null ? undefined : c[r[12]],
      duration: optional(duration),
      formattedDuration: formatDuration(duration),
      isSeries: series,
      source: 'MovieBox',
      discoveredAt: optional(r[4]),
      dubsEnriched: (flags & FLAG_DUBS_FALSE) ? false : ((flags & FLAG_DUBS_UNDEF) ? undefined : true),
      audioVersions: av === null
        ? undefined
        : av.map((v) => (Array.isArray(v) ? { subjectId: v[1], language: l[v[0]], detailPath: v[2] } : v)),
      originalLanguage: r[13] ? l[r[13] - 1] : undefined,
    };
    if (flags & FLAG_EXTRA) Object.assign(m, r[17]);
    movies[i] = m;
  }
  return {
    source: data.source,
    fetchedAt: data.fetchedAt,
    total: data.total,
    ...(data.limited ? { limited: true } : {}),
    // Incremental catalog responses (GET /api/moviebox/catalog/delta) reuse
    // the compact row format and add these two markers; normal catalogs never
    // carry them, so the decoded shape for /catalog is unchanged.
    ...(data.delta ? { delta: 1 } : {}),
    ...(Array.isArray(data.removed) ? { removed: data.removed } : {}),
    movies,
  };
}
