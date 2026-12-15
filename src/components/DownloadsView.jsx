import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Check,
  Clock,
  Download,
  Film,
  Loader2,
  Pause,
  Play,
  Plus,
  Trash2,
  TriangleAlert,
  WifiOff,
  X
} from 'lucide-react';

import Poster from './Poster';
import { useBackHandler } from '../backNav';
import {
  OFFLINE_QUALITIES,
  DEFAULT_OFFLINE_QUALITY,
  deleteDownload,
  downloadSupport,
  enqueueDownload,
  getOfflineSnapshot,
  getOfflineSource,
  initOffline,
  pauseDownload,
  probeSource,
  resumeDownload,
  revokeOfflineSource,
  setStorageCapBytes,
  subscribeOffline
} from '../offline/index.js';
import '../styles/downloads.css';

/**
 * DownloadsView — the offline library.
 *
 * Owns no durable state of its own: the engine (src/offline/) persists the
 * queue, progress and files, and this view renders its snapshot. Three parts:
 *   1. storage summary (used/cap, device quota, configurable cap),
 *   2. the download list (poster, status, progress, pause/resume/cancel/
 *      delete, Play offline),
 *   3. a two-step "Add download" sheet that shows exactly what will be saved
 *      (title, audio edition, fixed quality, real or estimated size) and
 *      refuses unavailable titles from the same resolve gate the player uses.
 *
 * Playback here is a deliberately minimal overlay (one <video> over the
 * resolved blob source) so offline viewing works TODAY. Once the lead wires
 * `getOfflineSource` into VideoPlayer.jsx (see src/offline/WIRING.md) the
 * "Play offline" button can hand the title to the main player instead; the
 * engine API does not change.
 */

const CAP_OPTIONS_GB = [2, 4, 8, 16, 32];
const GB = 1024 * 1024 * 1024;
const NOTICE_MS = 5000;

const STATUS_LABEL = {
  queued: 'Queued',
  downloading: 'Downloading',
  paused: 'Paused',
  done: 'Ready',
  failed: 'Failed'
};

function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value <= 0) return '0 MB';
  if (value >= 1024 * 1024 * 1024) return (value / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  if (value >= 1024 * 1024) return Math.round(value / (1024 * 1024)) + ' MB';
  return Math.max(1, Math.round(value / 1024)) + ' KB';
}

function runtimeLabel(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  if (value < 60) return '';
  const hours = Math.floor(value / 3600);
  const minutes = Math.round((value % 3600) / 60);
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function dateLabel(timestamp) {
  const value = Number(timestamp) || 0;
  if (!value) return '';
  try {
    return new Date(value).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
  } catch (e) {
    return '';
  }
}

function progressPercent(record) {
  const total = Number(record.totalBytes) || 0;
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((Number(record.bytes) || 0) / total * 100)));
}

function recordMetaLine(record) {
  const parts = [];
  if (record.year) parts.push(record.year);
  const runtime = record.formattedDuration || runtimeLabel(record.runtime);
  if (runtime) parts.push(runtime);
  parts.push((record.resolution || record.quality) + (String(record.resolution || '').length > 4 ? '' : 'p'));
  if (record.audioLabel) parts.push(record.audioLabel);
  return parts.join(' · ');
}

function StatusChip({ record }) {
  return (
    <span className={'dl-status dl-status--' + record.status}>
      {STATUS_LABEL[record.status] || record.status}
    </span>
  );
}

/** Row progress: determinate when the size is known, indeterminate otherwise. */
function DownloadProgress({ record }) {
  const percent = progressPercent(record);
  const label = percent == null
    ? formatBytes(record.bytes) + ' saved'
    : formatBytes(record.bytes) + ' of ' + formatBytes(record.totalBytes) + ' · ' + percent + '%';
  return (
    <div className="dl-progress">
      <div
        className={'dl-progress-bar' + (percent == null ? ' is-indeterminate' : '')}
        role="progressbar"
        aria-label={'Download progress for ' + record.title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent == null ? undefined : percent}
        aria-valuetext={label}
      >
        <span
          className="dl-progress-fill"
          style={percent == null ? { width: '45%' } : { width: percent + '%' }}
        />
      </div>
      <span className="dl-progress-label">{label}</span>
    </div>
  );
}

export default function DownloadsView({ items = [], catalogItems = [], initialItem = null, onInitialSeeded = null, onBack = null, onBrowse = null }) {
  const snapshot = useSyncExternalStore(subscribeOffline, getOfflineSnapshot, getOfflineSnapshot);
  const downloads = snapshot.downloads;
  const summary = snapshot.summary;
  const settings = snapshot.settings;

  const [isOnline, setIsOnline] = useState(() => {
    try { return typeof navigator === 'undefined' || navigator.onLine !== false; } catch (e) { return true; }
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [candidate, setCandidate] = useState(null);
  const [audioIndex, setAudioIndex] = useState(null);
  const [quality, setQuality] = useState(DEFAULT_OFFLINE_QUALITY);
  const [probe, setProbe] = useState(null);
  const [sheetError, setSheetError] = useState('');
  const [starting, setStarting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [notice, setNotice] = useState(null);
  const [offlinePlayer, setOfflinePlayer] = useState(null);
  const [playerError, setPlayerError] = useState('');
  const probeSeq = useRef(0);
  const noticeTimer = useRef(null);

  // Title-page entry (owner 2026-12-15): open the download confirmation sheet
  // immediately for the title the user tapped "Download" on. Seeded once per
  // id so closing the sheet does not reopen it; the parent clears the target.
  const seededItemRef = useRef('');
  useEffect(() => {
    if (!initialItem) return;
    const id = String(initialItem.id || initialItem.subjectId || '');
    if (!id || seededItemRef.current === id) return;
    seededItemRef.current = id;
    setProbe(null);
    setSheetError('');
    setAudioIndex(null);
    setQuality(DEFAULT_OFFLINE_QUALITY);
    setCandidate(initialItem);
    setPickerOpen(true);
    if (typeof onInitialSeeded === 'function') onInitialSeeded();
  }, [initialItem, onInitialSeeded]);

  // Load persisted state once; the engine is idempotent and shared with the
  // player hook, so this is cheap even if the view is reopened.
  useEffect(() => {
    initOffline();
  }, []);

  useEffect(() => {
    const markOnline = () => setIsOnline(true);
    const markOffline = () => setIsOnline(false);
    window.addEventListener('online', markOnline);
    window.addEventListener('offline', markOffline);
    return () => {
      window.removeEventListener('online', markOnline);
      window.removeEventListener('offline', markOffline);
    };
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    };
  }, [notice]);

  const showNotice = useCallback((type, text) => {
    setNotice({ type, text });
  }, []);

  /* ---- Candidate lists for the picker -------------------------------- */

  const watchCandidates = useMemo(() => {
    const list = Array.isArray(items) ? items : [];
    const out = [];
    for (let i = 0; i < list.length && out.length < 60; i++) {
      if (downloadSupport(list[i]).supported) out.push(list[i]);
    }
    return out;
  }, [items]);

  const catalogCandidates = useMemo(() => {
    const seen = new Set(watchCandidates.map((m) => String(m.id)));
    const source = Array.isArray(catalogItems) ? catalogItems : [];
    const out = [];
    for (let i = 0; i < source.length && out.length < 24; i++) {
      const movie = source[i];
      if (!movie || seen.has(String(movie.id))) continue;
      if (downloadSupport(movie).supported) out.push(movie);
    }
    return out;
  }, [catalogItems, watchCandidates]);

  const downloadedMediaIds = useMemo(() => {
    const ids = new Set();
    for (let i = 0; i < downloads.length; i++) ids.add(downloads[i].mediaId);
    return ids;
  }, [downloads]);

  /* ---- Picker flow ---------------------------------------------------- */

  const closeTopLayer = useCallback(() => {
    if (offlinePlayer) {
      revokeOfflineSource(offlinePlayer.source);
      setOfflinePlayer(null);
      setPlayerError('');
      return true;
    }
    if (candidate) {
      setCandidate(null);
      setProbe(null);
      setSheetError('');
      return true;
    }
    if (pickerOpen) {
      setPickerOpen(false);
      return true;
    }
    return false;
  }, [offlinePlayer, candidate, pickerOpen]);

  useBackHandler(Boolean(offlinePlayer || candidate || pickerOpen), closeTopLayer);

  useEffect(() => {
    if (!pickerOpen && !offlinePlayer) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeTopLayer();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pickerOpen, offlinePlayer, closeTopLayer]);

  const openPicker = useCallback(() => {
    setPickerOpen(true);
    setCandidate(null);
    setProbe(null);
    setSheetError('');
    setNotice(null);
  }, []);

  const closePicker = useCallback(() => {
    setPickerOpen(false);
    setCandidate(null);
    setProbe(null);
    setSheetError('');
  }, []);

  const pickCandidate = useCallback((movie) => {
    setCandidate(movie);
    setAudioIndex(null);
    setQuality(DEFAULT_OFFLINE_QUALITY);
    setProbe(null);
    setSheetError('');
  }, []);

  // Probe whenever the chosen title/edition/quality changes. The sequence
  // token makes late responses from a previous choice harmless.
  useEffect(() => {
    if (!candidate) return undefined;
    const seq = ++probeSeq.current;
    setProbe({ status: 'checking' });
    probeSource({ media: candidate, audioIndex, quality })
      .then((result) => {
        if (seq !== probeSeq.current) return;
        setProbe({
          status: result.ok ? 'ready' : 'blocked',
          result
        });
      })
      .catch(() => {
        if (seq !== probeSeq.current) return;
        setProbe({
          status: 'blocked',
          result: { ok: false, availability: 'retryable', error: 'Could not check this title. Try again.' }
        });
      });
    return () => { probeSeq.current += 1; };
  }, [candidate, audioIndex, quality]);

  const handleStart = useCallback(async () => {
    if (!candidate || !probe || probe.status !== 'ready' || starting) return;
    setStarting(true);
    setSheetError('');
    const result = await enqueueDownload({
      media: candidate,
      audioIndex,
      quality,
      probe: probe.result
    });
    setStarting(false);
    if (result.ok) {
      closePicker();
      showNotice('success', 'Download queued — progress is on the list below.');
      return;
    }
    setSheetError(result.error || 'This download could not be started.');
    if (result.lruSuggestion && result.lruSuggestion.titles.length) {
      setProbe({ status: 'blocked', result: { ...probe.result, lruSuggestion: result.lruSuggestion } });
    }
  }, [candidate, probe, starting, audioIndex, quality, closePicker, showNotice]);

  /* ---- Row actions ---------------------------------------------------- */

  const handlePause = useCallback((record) => {
    pauseDownload(record.id).catch(() => {});
  }, []);

  const handleResume = useCallback((record) => {
    resumeDownload(record.id).catch(() => {});
  }, []);

  const handleDelete = useCallback(async (record) => {
    setConfirmDeleteId(null);
    const result = await deleteDownload(record.id);
    if (result.ok) showNotice('info', 'Download deleted.');
    else showNotice('error', result.error || 'Could not delete this download.');
  }, [showNotice]);

  const handlePlayOffline = useCallback(async (record) => {
    setPlayerError('');
    const source = await getOfflineSource(record.mediaId, record.audioIndex);
    if (!source) {
      showNotice('error', 'This saved file could not be opened. Delete it and download again.');
      return;
    }
    setOfflinePlayer({ record, source });
  }, [showNotice]);

  const closePlayer = useCallback(() => {
    if (offlinePlayer) revokeOfflineSource(offlinePlayer.source);
    setOfflinePlayer(null);
    setPlayerError('');
  }, [offlinePlayer]);

  const handleCapChange = useCallback((event) => {
    const gigabytes = Number(event.target.value) || 8;
    setStorageCapBytes(gigabytes * GB).catch(() => {});
  }, []);

  const usedPercent = summary.capBytes > 0
    ? Math.min(100, Math.round((summary.downloadBytes / summary.capBytes) * 100))
    : 0;

  const capOptions = useMemo(() => {
    const list = CAP_OPTIONS_GB.slice();
    const current = summary.capBytes;
    if (current > 0 && !list.some((gb) => gb * GB === current)) {
      list.push(Math.round(current / GB));
      list.sort((a, b) => a - b);
    }
    return list;
  }, [summary.capBytes]);

  const candidateVersions = candidate && Array.isArray(candidate.audioVersions)
    ? candidate.audioVersions.filter((version) => version && version.subjectId != null)
    : [];
  const probeResult = probe && probe.result ? probe.result : null;
  const probeSizeLabel = probeResult
    ? (probeResult.totalBytes > 0
      ? formatBytes(probeResult.totalBytes)
      : (probeResult.estimatedBytes > 0 ? 'about ' + formatBytes(probeResult.estimatedBytes) + ' (estimated)' : 'size unknown'))
    : '';

  return (
    <div className="dl-page">
      <header className="dl-header">
        <div className="dl-shell dl-header-inner">
          <button type="button" className="vf-btn ghost dl-back" onClick={onBack} aria-label="Back to My List">
            <ArrowLeft size={18} />
            <span>Back</span>
          </button>
          <div className="dl-heading">
            <span className="dl-eyebrow">Offline library</span>
            <h1 className="dl-title">Downloads</h1>
            <p className="dl-subtitle">
              Saved titles play without a connection. Each download keeps one audio edition at one fixed quality.
            </p>
          </div>
          <button type="button" className="vf-btn primary dl-add" onClick={openPicker}>
            <Plus size={18} />
            <span>Add download</span>
          </button>
        </div>
      </header>

      <div className="dl-shell dl-body">
        {!isOnline && (
          <p className="dl-banner" role="status">
            <WifiOff size={16} />
            <span>You&rsquo;re offline — downloads on this device still play.</span>
          </p>
        )}

        {snapshot.storageError && (
          <p className="dl-banner is-warning" role="alert">
            <TriangleAlert size={16} />
            <span>{snapshot.storageError}</span>
          </p>
        )}

        {notice && (
          <p className={'dl-notice is-' + notice.type} role="status">
            {notice.text}
          </p>
        )}

        <section className="dl-storage vf-surface" aria-label="Download storage">
          <div className="dl-storage-head">
            <span className="dl-storage-title">
              <Download size={16} />
              <span>Storage</span>
            </span>
            <label className="dl-cap">
              <span className="dl-cap-label">Cap</span>
              <select
                className="dl-cap-select"
                value={summary.capBytes > 0 ? Math.round(summary.capBytes / GB) : 8}
                onChange={handleCapChange}
                aria-label="Download storage cap"
              >
                {capOptions.map((gigabytes) => (
                  <option key={gigabytes} value={gigabytes}>{gigabytes} GB</option>
                ))}
              </select>
            </label>
          </div>
          <div
            className={'dl-meter' + (summary.overCap ? ' is-over' : '')}
            role="progressbar"
            aria-label="Offline storage used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={usedPercent}
          >
            <span className="dl-meter-fill" style={{ width: usedPercent + '%' }} />
          </div>
          <div className="dl-storage-lines">
            <span>
              <strong>{formatBytes(summary.downloadBytes)}</strong> of {formatBytes(summary.capBytes)} used
              {' · '}{summary.count} {summary.count === 1 ? 'title' : 'titles'}
            </span>
            {snapshot.deviceStorage && snapshot.deviceStorage.quota > 0 && (
              <span>
                Device: {formatBytes(Math.max(0, snapshot.deviceStorage.quota - snapshot.deviceStorage.usage))} free of{' '}
                {formatBytes(snapshot.deviceStorage.quota)}
              </span>
            )}
            <span className="dl-backend">
              {snapshot.storageBackend === 'opfs'
                ? 'Stored as files on this device'
                : snapshot.storageBackend === 'idb'
                  ? 'Stored in the browser database'
                  : snapshot.storageBackend === 'pending'
                    ? 'Preparing storage…'
                    : 'Temporary storage (not saved after closing)'}
            </span>
          </div>
          {summary.overCap && (
            <p className="dl-cap-warning" role="alert">
              <TriangleAlert size={15} />
              <span>
                Your downloads are over the cap. Delete a title or raise the cap — nothing is removed automatically.
              </span>
            </p>
          )}
        </section>

        {downloads.length === 0 ? (
          <section className="dl-empty" aria-live="polite">
            <div className="dl-empty-icon" aria-hidden="true">
              <Download size={38} />
            </div>
            <h2>No downloads yet</h2>
            <p>
              Download a movie and it plays without a connection. You choose the audio edition and quality
              before it starts, and the size is shown up front.
            </p>
            <div className="dl-empty-actions">
              <button type="button" className="vf-btn primary" onClick={openPicker}>
                <Plus size={18} />
                <span>Add download</span>
              </button>
              {onBrowse && (
                <button type="button" className="vf-btn ghost" onClick={onBrowse}>
                  Browse the catalog
                </button>
              )}
            </div>
          </section>
        ) : (
          <div className="dl-list" role="list" aria-label="Downloaded titles">
            {downloads.map((record) => {
              const busy = record.status === 'downloading' || record.status === 'queued';
              return (
                <article key={record.id} className="dl-row vf-surface" role="listitem">
                  <Poster
                    item={record}
                    src={record.poster}
                    alt={record.title}
                    ratio="2 / 3"
                    className="dl-row-poster"
                  />
                  <div className="dl-row-main">
                    <div className="dl-row-heading">
                      <h3 className="dl-row-title">{record.title}</h3>
                      <StatusChip record={record} />
                    </div>
                    <p className="dl-row-meta">{recordMetaLine(record)}</p>
                    {(busy || record.status === 'paused' || record.status === 'failed') && (
                      <DownloadProgress record={record} />
                    )}
                    {record.status === 'done' && (
                      <p className="dl-row-meta dl-row-meta--done">
                        {formatBytes(record.bytes)} · downloaded {dateLabel(record.downloadedAt)}
                      </p>
                    )}
                    {record.error && record.status !== 'downloading' && (
                      <p className="dl-row-error" role="alert">{record.error}</p>
                    )}
                  </div>
                  <div className="dl-row-actions">
                    {confirmDeleteId === record.id ? (
                      <div className="dl-confirm" role="group" aria-label={'Confirm delete ' + record.title}>
                        <span className="dl-confirm-text">Delete this download?</span>
                        <button
                          type="button"
                          className="vf-btn ghost dl-action"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          className="vf-btn primary dl-action"
                          onClick={() => handleDelete(record)}
                        >
                          Delete
                        </button>
                      </div>
                    ) : (
                      <React.Fragment>
                        {record.status === 'done' && (
                          <button
                            type="button"
                            className="vf-btn primary dl-action"
                            onClick={() => handlePlayOffline(record)}
                            aria-label={'Play ' + record.title + ' offline'}
                          >
                            <Play size={16} fill="currentColor" />
                            <span>Play offline</span>
                          </button>
                        )}
                        {busy && (
                          <button
                            type="button"
                            className="vf-btn ghost dl-action"
                            onClick={() => handlePause(record)}
                            aria-label={'Pause download of ' + record.title}
                          >
                            <Pause size={16} />
                            <span>Pause</span>
                          </button>
                        )}
                        {(record.status === 'paused' || record.status === 'failed') && (
                          <button
                            type="button"
                            className="vf-btn primary dl-action"
                            onClick={() => handleResume(record)}
                            aria-label={'Resume download of ' + record.title}
                          >
                            <Play size={16} />
                            <span>{record.status === 'failed' ? 'Retry' : 'Resume'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="vf-btn ghost dl-icon-btn"
                          onClick={() => setConfirmDeleteId(record.id)}
                          aria-label={'Delete download of ' + record.title}
                          title="Delete download"
                        >
                          <Trash2 size={16} />
                        </button>
                      </React.Fragment>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {downloads.length > 0 && (
          <p className="dl-footnote">
            <Clock size={14} />
            <span>Downloads pause if the browser closes. Resume them here next time — nothing restarts by itself.</span>
          </p>
        )}
      </div>

      {/* ==================== ADD DOWNLOAD SHEET ====================
          Rendered through a portal: the Downloads page has an entrance
          animation (a CSS stacking context), which would otherwise put the
          fixed mobile dock (z-index 190) above this sheet and swallow taps on
          its bottom action row. */}
      {pickerOpen && createPortal((
        <div className="dl-sheet-backdrop" onClick={closePicker} role="presentation">
          <div
            className="dl-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Add a download"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="dl-sheet-head">
              <div className="dl-sheet-head-text">
                <span className="dl-eyebrow">{candidate ? 'Confirm download' : 'Add a download'}</span>
                <h2 className="dl-sheet-title">{candidate ? candidate.title : 'Pick a title'}</h2>
              </div>
              <button
                type="button"
                className="vf-btn ghost dl-icon-btn"
                onClick={candidate ? () => { setCandidate(null); setProbe(null); setSheetError(''); } : closePicker}
                aria-label={candidate ? 'Back to title picker' : 'Close'}
              >
                {candidate ? <ArrowLeft size={17} /> : <X size={17} />}
              </button>
            </header>

            {!candidate ? (
              <div className="dl-sheet-body">
                {watchCandidates.length === 0 && catalogCandidates.length === 0 && (
                  <div className="dl-sheet-empty">
                    <Film size={34} />
                    <p>No downloadable titles are loaded right now.</p>
                    <p className="dl-sheet-hint">
                      Downloads support online MovieBox movies. Save a title to My List, or browse the catalog
                      while online, then come back here.
                    </p>
                    {onBrowse && (
                      <button type="button" className="vf-btn ghost" onClick={onBrowse}>
                        Browse the catalog
                      </button>
                    )}
                  </div>
                )}
                {watchCandidates.length > 0 && (
                  <React.Fragment>
                    <h3 className="dl-sheet-section">From My List</h3>
                    <div className="dl-pick-list">
                      {watchCandidates.map((movie) => (
                        <button
                          key={movie.id}
                          type="button"
                          className="dl-pick-row"
                          onClick={() => pickCandidate(movie)}
                        >
                          <Poster item={movie} alt={movie.title} ratio="2 / 3" className="dl-pick-poster" />
                          <span className="dl-pick-text">
                            <span className="dl-pick-title">{movie.title}</span>
                            <span className="dl-pick-meta">
                              {[movie.year, movie.formattedDuration || runtimeLabel(movie.duration)].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                          {downloadedMediaIds.has(String(movie.id)) && (
                            <span className="dl-pick-badge">
                              <Check size={13} /> In downloads
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </React.Fragment>
                )}
                {catalogCandidates.length > 0 && (
                  <React.Fragment>
                    <h3 className="dl-sheet-section">More from the catalog</h3>
                    <div className="dl-pick-list">
                      {catalogCandidates.map((movie) => (
                        <button
                          key={movie.id}
                          type="button"
                          className="dl-pick-row"
                          onClick={() => pickCandidate(movie)}
                        >
                          <Poster item={movie} alt={movie.title} ratio="2 / 3" className="dl-pick-poster" />
                          <span className="dl-pick-text">
                            <span className="dl-pick-title">{movie.title}</span>
                            <span className="dl-pick-meta">
                              {[movie.year, movie.formattedDuration || runtimeLabel(movie.duration)].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                          {downloadedMediaIds.has(String(movie.id)) && (
                            <span className="dl-pick-badge">
                              <Check size={13} /> In downloads
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </React.Fragment>
                )}
              </div>
            ) : (
              <div className="dl-sheet-body dl-config">
                <div className="dl-config-head">
                  <Poster
                    item={candidate}
                    alt={candidate.title}
                    ratio="2 / 3"
                    className="dl-config-poster"
                  />
                  <div className="dl-config-info">
                    <p className="dl-config-meta">
                      {[candidate.year, candidate.formattedDuration || runtimeLabel(candidate.duration)]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <p className="dl-config-note">
                      {downloadSupport(candidate).supported
                        ? 'One audio edition at one fixed quality. This file stays on this device only.'
                        : downloadSupport(candidate).reason}
                    </p>
                  </div>
                </div>

                {candidateVersions.length > 1 && (
                  <div className="dl-field">
                    <span className="dl-field-label">Audio edition</span>
                    <div className="dl-pills" role="group" aria-label="Audio edition">
                      {candidateVersions.map((version, index) => (
                        <button
                          key={String(version.subjectId) + '-' + index}
                          type="button"
                          className={'dl-pill' + (audioIndex === index ? ' is-active' : '')}
                          aria-pressed={audioIndex === index}
                          onClick={() => setAudioIndex(index)}
                        >
                          {version.language || 'Audio ' + (index + 1)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="dl-field">
                  <span className="dl-field-label">Quality</span>
                  <div className="dl-pills" role="group" aria-label="Download quality">
                    {OFFLINE_QUALITIES.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className={'dl-pill' + (quality === option.id ? ' is-active' : '')}
                        aria-pressed={quality === option.id}
                        onClick={() => setQuality(option.id)}
                        title={option.hint}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="dl-what" role="status">
                  {probe && probe.status === 'checking' && (
                    <span className="dl-probe is-checking">
                      <Loader2 size={16} className="dl-spin" />
                      <span>Checking availability and size…</span>
                    </span>
                  )}
                  {probe && probe.status === 'ready' && (
                    <span className="dl-probe is-ok">
                      <Check size={16} />
                      <span>
                        {quality + 'p'} · {candidateVersions.length > 1 ? (candidateVersions[audioIndex] || {}).language || 'Original audio' : 'Original audio'}
                        {' · '}{probeSizeLabel}
                      </span>
                    </span>
                  )}
                  {probe && probe.status === 'blocked' && probeResult && (
                    <span className="dl-probe is-error" role="alert">
                      <TriangleAlert size={16} />
                      <span>{probeResult.error}</span>
                    </span>
                  )}
                </div>

                {probeResult && probeResult.lruSuggestion && probeResult.lruSuggestion.titles.length > 0 && (
                  <p className="dl-sheet-hint">
                    Oldest completed downloads (suggested, nothing is deleted automatically):{' '}
                    {probeResult.lruSuggestion.titles.join(', ')}.
                  </p>
                )}

                {sheetError && <p className="dl-sheet-error" role="alert">{sheetError}</p>}

                <div className="dl-sheet-actions">
                  <button
                    type="button"
                    className="vf-btn ghost"
                    onClick={() => { setCandidate(null); setProbe(null); setSheetError(''); }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="vf-btn primary"
                    onClick={handleStart}
                    disabled={!probe || probe.status !== 'ready' || starting}
                  >
                    {starting ? <Loader2 size={16} className="dl-spin" /> : <Download size={16} />}
                    <span>{starting ? 'Starting…' : 'Start download'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ), document.body)}

      {/* ==================== MINIMAL OFFLINE PLAYER ==================== */}
      {offlinePlayer && createPortal((
        <div className="dl-player-backdrop" role="dialog" aria-modal="true" aria-label={'Playing ' + offlinePlayer.record.title + ' offline'}>
          <div className="dl-player-panel">
            <header className="dl-player-head">
              <div className="dl-player-head-text">
                <span className="dl-eyebrow">Playing offline</span>
                <h2 className="dl-player-title">{offlinePlayer.record.title}</h2>
                <p className="dl-player-meta">
                  {[formatBytes(offlinePlayer.source.size), (offlinePlayer.record.resolution || offlinePlayer.record.quality) + 'p', offlinePlayer.record.audioLabel]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <button
                type="button"
                className="vf-btn ghost dl-icon-btn"
                onClick={closePlayer}
                aria-label="Close offline player"
              >
                <X size={18} />
              </button>
            </header>
            <video
              className="dl-player-video"
              src={offlinePlayer.source.url}
              controls
              autoPlay
              playsInline
              onError={() => setPlayerError('This saved file can\u2019t be played on this device.')}
            />
            {playerError && <p className="dl-player-error" role="alert">{playerError}</p>}
            <p className="dl-player-note">
              Playing from this device. The main player prefers this file too once offline playback is wired in
              (see src/offline/WIRING.md).
            </p>
          </div>
        </div>
      ), document.body)}
    </div>
  );
}
