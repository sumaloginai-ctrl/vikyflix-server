const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

// Convert SRT text format to WebVTT format
function srtToVtt(srtContent) {
  let vtt = 'WEBVTT\n\n' + srtContent
    .replace(/\r\n|\r/g, '\n')
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');

  return vtt;
}

// Search online subtitles for a movie title
async function searchOnlineSubtitles(cleanTitle, year) {
  const subtitles = [];

  try {
    // 1. Get IMDb TT-ID
    const query = cleanTitle.replace(/[^a-z0-9]/gi, '_').toLowerCase();
    const imdbRes = await axios.get(`https://v3.sg.media-imdb.com/suggestion/x/${query}.json`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      timeout: 4000
    });

    const items = imdbRes.data?.d || [];
    const best = items.find(d => d.id?.startsWith('tt')) || items[0];
    const imdbId = best?.id;

    // The id arrives in an upstream answer and is used to build the next
    // URL: accept only the IMDb id shape, nothing else.
    if (!/^tt\d{1,10}$/.test(String(imdbId || ''))) return subtitles;

    // 2. Fetch subtitle list from yts-subs
    const ytsUrl = `https://yts-subs.com/movie-imdb/${imdbId}`;
    const pageRes = await axios.get(ytsUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      timeout: 5000
    });

    const html = pageRes.data;
    const rowRegex = /<tr[^>]*>[\s\S]*?<span class="sub-lang">([^<]+)<\/span>[\s\S]*?<a href="(\/subtitles\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let match;

    while ((match = rowRegex.exec(html)) !== null) {
      const lang = match[1].trim();
      const subUrlPath = match[2].trim();
      const rawName = match[3].replace(/<[^>]+>/g, '').replace(/subtitle\s*/gi, '').trim();
      const uniqueSubId = crypto.createHash('sha256').update(subUrlPath + '_' + subtitles.length).digest('hex');

      subtitles.push({
        id: uniqueSubId,
        lang: lang,
        name: rawName || `${lang} Subtitle`,
        sourceUrl: `https://yts-subs.com${subUrlPath}`
      });
    }
  } catch (err) {
    console.warn(`[Subtitles] Search error for '${cleanTitle}':`, err.message);
  }

  return subtitles;
}

// ---- Outbound guard for subtitle fetching ----
// Every URL this module fetches is untrusted input (it arrives in a request
// body). https only, never a literal private/loopback address, and redirects
// may not leave the allowlisted provider hosts — otherwise this server, which
// runs on the owner's home machine, becomes an open proxy into their network.
const isPrivateHost = (hostname) => {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === 'metadata.google.internal' ||
    /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) ||
    /^0\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^::1$|^fc|^fd|^fe80/.test(h) || h === '[::1]';
};
const safeOutboundUrl = (raw) => {
  try {
    const u = new URL(String(raw || ''));
    return u.protocol === 'https:' && !u.username && !u.password && !isPrivateHost(u.hostname) ? u.href : null;
  } catch (e) {
    return null;
  }
};
// Redirects stay on the provider's own hosts.
const redirectGuard = (options) => {
  const host = String(options.hostname || options.host || '').toLowerCase();
  if (isPrivateHost(host)) throw new Error('Blocked redirect to a private address');
};

// Download subtitle zip from provider, extract SRT and convert to VTT
async function downloadAndConvertSubtitle(sourceUrl, targetVttPath) {
  try {
    const pageUrl = safeOutboundUrl(sourceUrl);
    if (!pageUrl) throw new Error('Subtitle source rejected');

    // 1. Get the download page to find the base64 data-link or zip link
    const pageRes = await axios.get(pageUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      timeout: 5000,
      maxContentLength: 3 * 1024 * 1024,
      maxRedirects: 3,
      beforeRedirect: redirectGuard
    });

    const dataLinkMatch = pageRes.data.match(/data-link="([^"]+)"/i);
    let zipUrl = null;

    if (dataLinkMatch) {
      zipUrl = Buffer.from(dataLinkMatch[1], 'base64').toString('utf8');
    } else {
      const zipMatch = pageRes.data.match(/href="([^"]+\.zip)"/i) || pageRes.data.match(/href="(\/subtitle\/[^"]+\.zip)"/i);
      if (zipMatch) {
        zipUrl = zipMatch[1].startsWith('http') ? zipMatch[1] : `https://yts-subs.com${zipMatch[1]}`;
      }
    }

    if (!zipUrl) {
      throw new Error('Download zip link not found on page');
    }
    const safeZipUrl = safeOutboundUrl(zipUrl);
    if (!safeZipUrl) throw new Error('Subtitle archive link rejected');

    // 2. Download zip buffer
    const zipRes = await axios.get(safeZipUrl, {
      responseType: 'arraybuffer',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      timeout: 6000,
      maxContentLength: 20 * 1024 * 1024,
      maxRedirects: 3,
      beforeRedirect: redirectGuard
    });

    const zip = new AdmZip(Buffer.from(zipRes.data));
    const zipEntries = zip.getEntries();

    let srtText = null;
    for (const entry of zipEntries) {
      if (!/\.(srt|vtt)$/i.test(entry.entryName)) continue;
      // Zip-bomb guard: a subtitle track is kilobytes, never tens of megabytes.
      if (entry.header && entry.header.size > 8 * 1024 * 1024) continue;
      srtText = entry.getData().toString('utf8');
      break;
    }

    if (!srtText) {
      throw new Error('No .srt file found inside zip');
    }
    if (srtText.length > 8 * 1024 * 1024) {
      throw new Error('Subtitle file is too large');
    }

    // 3. Convert to WebVTT and save
    const vttText = srtToVtt(srtText);
    const dir = path.dirname(targetVttPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    fs.writeFileSync(targetVttPath, vttText, 'utf8');
    return true;
  } catch (err) {
    console.error('[Subtitles] Download/Convert error:', err.message);
    throw err;
  }
}

/**
 * Store an uploaded/converted subtitle — the one write path for custom and
 * online subtitle files. The directory comes from the caller's allowlisted
 * title id (subtitleDirFor in index.js) and the filename must be a plain
 * basename this code builds (hex hash, fixed .vtt extension): the resolved
 * target is checked against the title directory's boundary before writing.
 */
function writeSubtitleFile(dir, filename, content) {
  const root = path.resolve(String(dir));
  const target = path.resolve(root, String(filename));
  if (target === root || !target.startsWith(root + path.sep)) throw new Error('subtitle path rejected');
  if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

module.exports = {
  srtToVtt,
  searchOnlineSubtitles,
  downloadAndConvertSubtitle,
  isPrivateHost,
  writeSubtitleFile
};
