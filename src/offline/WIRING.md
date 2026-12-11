# Offline playback — wiring for `web/src/VideoPlayer.jsx`

**Status: NOT APPLIED.** `VideoPlayer.jsx` is owned by dev-playerq in this
wave; the lead applies these lines after that work lands. Nothing else in the
offline feature depends on them: the Downloads library plays a saved file in
its own lightweight overlay, and the main player simply keeps streaming until
the hook below is wired.

## What the hook gives the player

```js
const src = await getOfflineSource(media, selectedAudioIndex);
// null                      -> no local copy for this title/edition: stream as today
// { url, size, duration, mime, title, downloadId, revoke } otherwise
//   url  : blob: URL over the stored file (the whole file, already verified)
//   size : exact stored byte count
//   duration: runtime seconds recorded at download time (0 when unknown)
```

`getOfflineSource(mediaOrId, audioIndex)` accepts the player's `media` object
(best: it resolves the exact audio edition through `media.audioVersions` and
`selectedAudioIndex`) or a plain media id. It matches only `status === 'done'`
records, i.e. only files whose byte count was verified against the stream.
The returned URL is cached per download for the life of the page; call
`src.revoke()` when the player closes if you want to release it early (it is
also revoked automatically when the download is deleted).

## Exact lines (3 edits, ~14 lines total)

Anchor line numbers below are from `VideoPlayer.jsx` as of 2026-12-11 20:30 IST
(dev-playerq finished, lead wired cast into the player), but anchors matter
more than numbers — search for the quoted text.

### 1. Import — with the other `./` imports at the top of `VideoPlayer.jsx`
(just after `import { getMediaPoster } from './utils/mediaUtils';`, before
`import './styles/player.css';`)

```js
import { getOfflineSource } from './offline/downloadEngine.js';
```

### 2. State + resolve effect — insert next to the other player state

Anchor: right after `const [streamStart, setStreamStart] = useState(0);`
(currently ~line 240)

```js
  // Offline downloads: a completed local copy is preferred over streaming.
  // The URL is created from the stored file (blob: today; see
  // offline/WIRING.md for the Capacitor Filesystem upgrade path).
  const [offlineStreamUrl, setOfflineStreamUrl] = useState('');
  useEffect(() => {
    let alive = true;
    setOfflineStreamUrl('');
    getOfflineSource(media, selectedAudioIndex)
      .then((src) => { if (alive && src) setOfflineStreamUrl(src.url); })
      .catch(() => {});
    return () => { alive = false; };
  }, [mediaId, selectedAudioIndex]);
```

(`mediaId` is already declared above this point in the file: `const mediaId = media && media.id;`,
currently line 430. Do not depend on `media` object identity — it is re-created
for episodes.)

### 3. Prefer the local file — replace the single `streamUrl` line

Current line (currently line 1349, inside the `getStreamUrl()` callback's
consumer):

```js
  const streamUrl = getStreamUrl();
```

Replace with:

```js
  const remoteStreamUrl = getStreamUrl();
  const streamUrl = offlineStreamUrl || remoteStreamUrl;
```

That is the whole preference rule: when a saved copy of the currently selected
title + audio edition exists it is played locally (even online — zero server
bandwidth); switching the audio menu changes `selectedAudioIndex`, the effect
re-resolves, and an edition that was not downloaded falls back to streaming.
Everything downstream already keys off `streamUrl`: the init effect, the
recovery path, HLS/MP4 detection (`blob:` contains no `.m3u8`, so the direct
MP4 branch is taken) and seek handling all work unchanged.

### Optional 1-line safety in `recoverAndPlay` (recommended)

The recovery path appends a cache-buster to the URL. A `blob:` URL must not be
mangled; if the player ever takes that path over a local file, use:

```js
const isBlob = streamUrl.indexOf('blob:') === 0;
const freshUrl = isBlob ? streamUrl : streamUrl + (streamUrl.includes('?') ? '&' : '?') + 'r=' + Date.now();
```

## Notes / limits of this increment

- **Movies only.** Series are refused by the engine (`downloadSupport`), so the
  hook returns `null` for a series and the player streams as before. Episode
  downloads are the next increment (same Range engine + `?se=&ep=`).
- **Fixed quality + fixed audio edition per download.** The hook never
  transcodes; a local file is played as saved. The quality menu stays useful
  only for streamed titles, which is honest: an offline copy is one file.
- **Resolve gate:** an offline title still runs the ERR-5 HEAD probe against
  the blob URL, which fails as `inconclusive` and opens the gate (one rejected
  fetch, no error surfaced). If that is undesirable, open the gate
  synchronously when `offlineStreamUrl` is non-empty in the resolve-gate
  effect — not required for behaviour.
- **Restart policy:** after an app restart, in-flight/queued downloads are
  `paused` (never auto-resumed); a completed file is playable immediately.
- **Native upgrade:** the stored `blob:` source is the browser/WebView path.
  Once `@capacitor/filesystem` is approved and installed (it is NOT a
  dependency today), add a payload backend that writes to `Directory.Data`
  and returns a `file://` URI; then `getOfflineSource` should wrap it with
  `Capacitor.convertFileSrc(uri)` before the player sees it. Android
  background downloads need a native foreground service — out of scope here.
