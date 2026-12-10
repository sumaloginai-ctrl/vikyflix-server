import React, { useState, useEffect, useRef } from 'react';
import { X, RefreshCw, MonitorSmartphone, Loader2 } from 'lucide-react';
import { reportApiError } from '../telemetry.js';
import {
  getCwSyncCode,
  setCwSyncCode,
  isCwSyncEnabled,
  setCwSyncEnabled,
  generateCwSyncCode,
  isValidCwSyncCode,
  pushCwNow,
  pullCwSync
} from '../watchHistory.js';

/**
 * CwSyncModal — Continue Watching cross-device pairing (no accounts).
 *
 * Visual language follows SearchModal/AppUpdateModal (fixed blurred
 * backdrop + one glass panel) but stays 100% on aurora.css tokens and the
 * `.vf-btn` primitives so both themes and the 44px target rule hold with
 * zero new stylesheet files. Buttons are real <button>s (TV D-pad, arrow
 * keys, Escape all work; Escape mirrors SearchModal's own handler).
 *
 * What it does (state lives in watchHistory.js/localStorage):
 *   - shows this device's household code, with create/regenerate;
 *   - joins another device's code (pull-merges newest-wins immediately);
 *   - the on/off toggle stops both directions (push and pull).
 */
export default function CwSyncModal({ isOpen, onClose }) {
  const [code, setCode] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [joinValue, setJoinValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const joinRef = useRef(null);
  const createRef = useRef(null);

  // Mirror the persisted pairing state every time the sheet opens.
  useEffect(() => {
    if (!isOpen) return;
    setCode(getCwSyncCode());
    setEnabled(isCwSyncEnabled());
    setJoinValue('');
    setStatus('');
    setError('');
    const t = setTimeout(() => {
      (getCwSyncCode() ? joinRef.current : createRef.current)?.focus();
    }, 40);
    return () => clearTimeout(t);
  }, [isOpen]);

  // Escape closes — same contract as the search palette.
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  // Create (or regenerate) a household code: this device immediately pushes
  // its current list so the new bucket is not empty for the first joiner.
  // Regenerating abandons the old code's bucket — other devices re-join.
  const handleCreate = () => {
    const next = generateCwSyncCode();
    setCwSyncCode(next);
    setCwSyncEnabled(true);
    setCode(next);
    setEnabled(true);
    setError('');
    setBusy(true);
    setStatus(`Household code ${next} created — other devices can join with it.`);
    pushCwNow({ force: true }).then((r) => {
      setBusy(false);
      if (!r.ok && !r.skipped) {
        setStatus(`Household code ${next} created — it will reach the server on the next save.`);
      }
    });
  };

  // Join an existing household: adopt the code, merge its list newest-wins,
  // then push this device's list back so the household gains it too.
  const handleJoin = () => {
    const next = joinValue.trim().toUpperCase();
    if (!isValidCwSyncCode(next)) {
      setError('Codes are 6 characters: letters and digits 2-9 (no I, O, 0 or 1).');
      return;
    }
    setCwSyncCode(next);
    setCwSyncEnabled(true);
    setCode(next);
    setEnabled(true);
    setError('');
    setBusy(true);
    setStatus(`Joining ${next}…`);
    pullCwSync().then((r) => {
      if (r.ok) {
        setStatus(
          `Joined ${next}` +
          (r.changed > 0 ? ` — merged ${r.changed} newer ${r.changed === 1 ? 'entry' : 'entries'}.` : ' — no newer entries on the household yet.')
        );
        pushCwNow({ force: true }); // share this device's list back, best-effort
      } else {
        setStatus(`Joined ${next} — but the server could not be reached; entries merge on the next app open.`);
        reportApiError('api/cw', r.status || 0, 'GET');
      }
      setBusy(false);
    });
  };

  // The toggle is the master switch. Without a code there is nothing to
  // sync, so it refuses to turn on and points at create/join instead.
  const handleToggle = () => {
    const next = !enabled;
    if (next && !code) {
      setError('Create a code here first, or join another device\u2019s code.');
      return;
    }
    setCwSyncEnabled(next);
    setEnabled(next);
    setError('');
    if (!next) {
      setStatus('Sync off — this device keeps its own list only.');
      return;
    }
    setBusy(true);
    setStatus('Sync on — merging the household list…');
    pullCwSync().then((r) => {
      if (r.ok) {
        setStatus(
          `Sync on` +
          (r.changed > 0 ? ` — merged ${r.changed} newer ${r.changed === 1 ? 'entry' : 'entries'}.` : '.') +
          ` Pushes after each save, pulls on every app open.`
        );
        pushCwNow({ force: true });
      } else {
        setStatus('Sync on — could not reach the server; will merge on the next app open.');
        reportApiError('api/cw', r.status || 0, 'GET');
      }
      setBusy(false);
    });
  };

  const inputFilter = (v) => v.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '').slice(0, 6);

  return (
    <div
      className="cws-backdrop"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 340,
        background: 'var(--bg-glass)',
        backdropFilter: 'blur(14px) saturate(120%)',
        WebkitBackdropFilter: 'blur(14px) saturate(120%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
        animation: 'vf-fade-in 0.18s ease-out'
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Continue Watching sync"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(440px, 100%)',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
          background: 'var(--bg-glass-strong)',
          backdropFilter: 'blur(24px) saturate(140%)',
          WebkitBackdropFilter: 'blur(24px) saturate(140%)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-xl)',
          boxShadow: 'var(--shadow-modal)',
          padding: '24px',
          animation: 'vf-scale-in 0.22s var(--ease-out)'
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span
            aria-hidden="true"
            style={{
              width: '40px',
              height: '40px',
              display: 'grid',
              placeItems: 'center',
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              boxShadow: 'var(--edge-light)',
              color: 'var(--primary)',
              flexShrink: 0
            }}
          >
            <MonitorSmartphone size={19} />
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h3
              style={{
                margin: 0,
                fontSize: '1.05rem',
                fontWeight: 800,
                letterSpacing: 'var(--tracking-tight)',
                color: 'var(--text-main)',
                lineHeight: 1.2
              }}
            >
              Continue Watching Sync
            </h3>
            <p
              style={{
                margin: '2px 0 0',
                fontSize: 'var(--fs-meta)',
                fontWeight: 500,
                color: 'var(--text-muted)',
                lineHeight: 1.45
              }}
            >
              Pick up on any screen — no account, the code is the only key.
            </p>
          </div>
          <button
            type="button"
            className="vf-btn ghost"
            onClick={onClose}
            aria-label="Close sync settings"
            style={{ width: '44px', padding: 0, flexShrink: 0 }}
          >
            <X size={16} />
          </button>
        </div>

        {/* The one-line contract */}
        <p
          style={{
            margin: 0,
            fontSize: 'var(--fs-meta)',
            fontWeight: 500,
            lineHeight: 1.5,
            color: 'var(--text-muted)'
          }}
        >
          Syncs your Continue Watching list — titles, episodes, watch progress and
          last-watched time — between devices that share this code. Nothing else
          leaves this device.
        </p>

        {/* This device's code */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            padding: '12px 16px',
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            boxShadow: 'var(--edge-light)'
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <span
              style={{
                display: 'block',
                fontSize: 'var(--fs-meta)',
                fontWeight: 800,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: 'var(--text-dim)'
              }}
            >
              This device&rsquo;s sync code
            </span>
            {code ? (
              <span
                style={{
                  display: 'inline-block',
                  marginTop: '4px',
                  fontSize: '1.35rem',
                  fontWeight: 900,
                  letterSpacing: '0.32em',
                  color: 'var(--text-main)'
                }}
              >
                {code}
              </span>
            ) : (
              <span
                style={{
                  display: 'inline-block',
                  marginTop: '4px',
                  fontSize: 'var(--fs-body)',
                  fontWeight: 600,
                  color: 'var(--text-dim)'
                }}
              >
                Not set — create one or join below
              </span>
            )}
          </div>
          {code ? (
            <button
              type="button"
              className="vf-btn ghost"
              ref={createRef}
              onClick={handleCreate}
              aria-label="Regenerate this device's sync code"
              title="Regenerate this device's sync code"
              style={{ width: '44px', padding: 0, flexShrink: 0 }}
            >
              <RefreshCw size={16} />
            </button>
          ) : (
            <button
              type="button"
              className="vf-btn primary"
              ref={createRef}
              onClick={handleCreate}
              style={{ flexShrink: 0 }}
            >
              {busy ? <Loader2 size={16} className="vf-spin" /> : null}
              <span>Create code</span>
            </button>
          )}
        </div>

        {/* Join another household */}
        <div>
          <span
            style={{
              display: 'block',
              marginBottom: '8px',
              fontSize: 'var(--fs-meta)',
              fontWeight: 800,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              color: 'var(--text-dim)'
            }}
          >
            Join another device&rsquo;s code
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              ref={joinRef}
              type="text"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              value={joinValue}
              onChange={(e) => { setJoinValue(inputFilter(e.target.value)); setError(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && isValidCwSyncCode(joinValue)) handleJoin(); }}
              placeholder="6-character code"
              aria-label="Household code to join"
              style={{
                flex: 1,
                minWidth: 0,
                height: '44px',
                padding: '0 14px',
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-strong)',
                borderRadius: 'var(--radius-pill)',
                color: 'var(--text-main)',
                fontSize: '0.95rem',
                fontWeight: 800,
                letterSpacing: '0.28em',
                textAlign: 'center',
                caretColor: 'var(--primary)'
              }}
            />
            <button
              type="button"
              className="vf-btn primary"
              onClick={handleJoin}
              disabled={!isValidCwSyncCode(joinValue)}
              style={{ flexShrink: 0 }}
            >
              <span>Join</span>
            </button>
          </div>
        </div>

        {/* On/off toggle — the master switch for both directions */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            padding: '12px 16px',
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            boxShadow: 'var(--edge-light)'
          }}
        >
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="Continue Watching sync"
            onClick={handleToggle}
            style={{
              width: '68px',
              height: '44px',
              display: 'grid',
              placeItems: 'center',
              padding: 0,
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            <span
              aria-hidden="true"
              style={{
                position: 'relative',
                display: 'block',
                width: '44px',
                height: '24px',
                borderRadius: 'var(--radius-pill)',
                border: '1px solid var(--border-strong)',
                background: enabled ? 'var(--primary-gradient)' : 'var(--bg-elevated)',
                transition: 'background var(--dur-fast) linear'
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  top: '2px',
                  left: enabled ? '23px' : '2px',
                  width: '18px',
                  height: '18px',
                  borderRadius: '50%',
                  background: 'var(--text-main)',
                  boxShadow: 'var(--shadow-card)',
                  transition: 'left var(--dur-base) var(--ease-out)'
                }}
              />
            </span>
          </button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 'var(--fs-body)', fontWeight: 700, color: 'var(--text-main)' }}>
              Sync {enabled ? 'on' : 'off'}
            </span>
            <span
              style={{
                display: 'block',
                marginTop: '2px',
                fontSize: 'var(--fs-meta)',
                fontWeight: 500,
                color: 'var(--text-dim)',
                lineHeight: 1.4
              }}
            >
              {enabled
                ? 'Pushes a few seconds after each save · pulls on every app open.'
                : 'Nothing is sent or fetched — this device keeps its own list.'}
            </span>
          </div>
        </div>

        {/* Feedback */}
        {status && (
          <p role="status" style={{ margin: 0, fontSize: 'var(--fs-meta)', fontWeight: 600, color: 'var(--text-muted)', lineHeight: 1.5 }}>
            {status}
          </p>
        )}
        {error && (
          <p role="alert" style={{ margin: 0, fontSize: 'var(--fs-meta)', fontWeight: 600, color: 'var(--primary-hover)', lineHeight: 1.5 }}>
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
