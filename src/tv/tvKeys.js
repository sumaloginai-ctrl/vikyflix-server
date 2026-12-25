// Shared keyboard normalization and safe display formatters for the
// dedicated 10-foot Android TV interface (web/src/tv/).
// Kept Chrome 63+ compatible (no optional chaining assignments, no modern regex flags).

export function getTvAction(e) {
  if (!e) return null;
  const k = e.key || '';
  const kc = e.keyCode || e.which || 0;

  if (k === 'Escape' || k === 'Back' || k === 'GoBack' || k === 'BrowserBack' ||
      kc === 4 || kc === 461 || kc === 10009) {
    return 'BACK';
  }
  if (k === 'ArrowUp' || k === 'Up' || kc === 19 || kc === 38) return 'UP';
  if (k === 'ArrowDown' || k === 'Down' || kc === 20 || kc === 40) return 'DOWN';
  if (k === 'ArrowLeft' || k === 'Left' || kc === 21 || kc === 37) return 'LEFT';
  if (k === 'ArrowRight' || k === 'Right' || kc === 22 || kc === 39) return 'RIGHT';
  if (k === 'Enter' || k === ' ' || k === 'Spacebar' || k === 'Select' || k === 'OK' || k === 'Center' ||
      kc === 23 || kc === 66 || kc === 13) {
    return 'OK';
  }
  return null;
}

export function getItemYear(item) {
  if (!item) return '';
  const raw = (item.metadata && item.metadata.year) || item.year ||
    (item.releaseDate ? String(item.releaseDate).slice(0, 4) : '');
  const m = String(raw || '').match(/(19|20)\d{2}/);
  return m ? m[0] : '';
}

export function getItemYearNum(item) {
  const y = parseInt(getItemYear(item), 10);
  return Number.isFinite(y) && y > 1900 ? y : 0;
}

export function getItemRating(item) {
  if (!item) return '';
  const raw = (item.metadata && item.metadata.rating) || item.rating;
  const num = parseFloat(raw);
  return Number.isFinite(num) && num > 0 ? num.toFixed(1) : '';
}

export function getItemGenres(item) {
  if (!item) return [];
  const raw = (Array.isArray(item._genres) && item._genres.length ? item._genres : null) ||
    (Array.isArray(item.genres) && item.genres.length ? item.genres : null) ||
    (item.metadata && Array.isArray(item.metadata.genres) && item.metadata.genres.length ? item.metadata.genres : null) ||
    (typeof item.genre === 'string' ? item.genre.split(',').map((s) => s.trim()) : []);
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr.map((g) => String(g || '').trim()).filter(Boolean);
}

export function getItemRuntime(item) {
  if (!item) return '';
  if (item.formattedDuration) return String(item.formattedDuration);
  if (typeof item.duration === 'number' && item.duration > 0) {
    const mins = item.duration > 500 ? Math.round(item.duration / 60) : Math.round(item.duration);
    if (mins >= 60) return Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm';
    return mins + 'm';
  }
  return '';
}

export function getItemSynopsis(item) {
  if (!item) return '';
  const raw = (item.metadata && (item.metadata.summary || item.metadata.overview)) ||
    item.description || item.overview || '';
  return String(raw).replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
}

export function getItemLanguages(item) {
  if (!item) return [];
  const raw = item._allLanguages || item._languages || [];
  if (Array.isArray(raw) && raw.length) {
    return raw.map((l) => String(l || '').trim()).filter(Boolean);
  }
  if (item.originalLanguage) return [String(item.originalLanguage).trim()];
  return [];
}

export function isItemSeries(item) {
  if (!item) return false;
  return Boolean(
    item.isSeries ||
    item.subjectType === 2 ||
    (Array.isArray(item.seasons) && item.seasons.length > 0) ||
    Number(item.totalSeasons) > 0
  );
}

export function getCardMetaLine(item) {
  const parts = [];
  const year = getItemYear(item);
  const genre = getItemGenres(item)[0] || (isItemSeries(item) ? 'Series' : 'Movie');
  if (year) parts.push(year);
  if (genre) parts.push(genre);
  return parts.join(' \u00B7 ');
}

export function focusEl(el, scrollOpts) {
  if (!el || typeof el.focus !== 'function') return;
  try {
    el.focus({ preventScroll: true });
  } catch (err) {
    try { el.focus(); } catch (err2) {}
  }
  if (scrollOpts && typeof el.scrollIntoView === 'function') {
    try {
      el.scrollIntoView({
        block: scrollOpts.block || 'nearest',
        inline: scrollOpts.inline || 'nearest',
        behavior: 'auto'
      });
    } catch (err) {}
  }
}
