import React, { useState, useEffect, useCallback } from 'react';
import { Bell, BellOff, Loader2 } from 'lucide-react';
import {
  isWebPushSupported,
  getPushState,
  enablePush,
  disablePush
} from '../push.js';

/**
 * NotificationsPanel - the "new release alerts" settings surface.
 *
 * Shown on the My List page (the app has no separate settings page; the other
 * personal, device-level setting - Continue Watching sync - lives on the same
 * screen). Renders nothing at all when the platform cannot do Web Push (TV
 * browsers, the Capacitor APK/TV shell, insecure origins), so no currently
 * shipped surface changes on those platforms.
 *
 * Permission rule: Notification.requestPermission() runs ONLY inside
 * enablePush(), i.e. after the user taps the toggle. This component never
 * prompts on mount.
 *
 * Visual language follows CwSyncModal: inline styles on aurora.css tokens,
 * no new stylesheet, 44px touch targets, real <button role="switch">.
 */
export default function NotificationsPanel() {
  const [supported, setSupported] = useState(false);
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!isWebPushSupported()) {
      setSupported(false);
      return;
    }
    setSupported(true);
    try {
      const next = await getPushState();
      setState(next);
    } catch (e) {
      setState({ supported: true, permission: 'default', subscribed: false, count: null });
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (!isWebPushSupported()) return;
      if (!mounted) return;
      setSupported(true);
      try {
        const next = await getPushState();
        if (mounted) setState(next);
      } catch (e) {
        if (mounted) setState({ supported: true, permission: 'default', subscribed: false, count: null });
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  if (!supported || !state) return null;

  const on = Boolean(state.subscribed);
  const permission = state.permission || 'default';
  const quietHours = (state.quietHours && state.quietHours.start && state.quietHours.end)
    ? `${state.quietHours.start}-${state.quietHours.end}`
    : '22:00-08:00';
  const maxPerDay = Number(state.maxPerDay) > 0 ? Number(state.maxPerDay) : 3;

  const handleToggle = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (on) {
        const result = await disablePush();
        if (result.ok) {
          setStatus('Notifications off - this device will not receive release alerts.');
        } else {
          setError('Could not turn notifications off. Check the connection and try again.');
        }
      } else {
        const result = await enablePush();
        if (result.ok) {
          setStatus('Notifications on - new releases and new episodes will arrive here.');
        } else if (result.reason === 'denied') {
          setError('Notifications are blocked for this site. Allow them in your browser settings, then try again.');
        } else if (result.reason === 'dismissed') {
          setError('Notification permission was not granted.');
        } else if (result.reason === 'no-service-worker') {
          setError('The offline app is still starting. Reload the page once, then switch this on.');
        } else if (result.reason === 'no-server-key') {
          setError('The notification service is not configured on the server yet.');
        } else if (result.reason === 'subscribe-failed') {
          setError('This browser could not create a push subscription. Try a different browser or reload.');
        } else {
          setError('Could not reach the notification service. Try again in a moment.');
        }
      }
      await refresh();
    } catch (e) {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const statusLine = on
    ? `On${typeof state.count === 'number' && state.count > 0 ? ` - ${state.count} ${state.count === 1 ? 'device' : 'devices'} subscribed` : ''}. Quiet hours ${quietHours}, max ${maxPerDay} a day.`
    : permission === 'denied'
      ? 'Blocked by the browser - allow notifications for this site to switch alerts on.'
      : 'Off - turn on to hear about new releases and new episodes.';

  return (
    <section
      className="vf-surface"
      aria-label="Notification settings"
      style={{
        marginTop: '28px',
        padding: '18px 20px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px'
      }}
    >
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
            color: on ? 'var(--primary)' : 'var(--text-muted)',
            flexShrink: 0
          }}
        >
          {on ? <Bell size={19} /> : <BellOff size={19} />}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h3
            style={{
              margin: 0,
              fontSize: '1.02rem',
              fontWeight: 800,
              letterSpacing: 'var(--tracking-tight)',
              color: 'var(--text-main)',
              lineHeight: 1.2
            }}
          >
            New release alerts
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
            New movies and new episodes of series you have watched. No account - this device keeps an anonymous push subscription.
          </p>
        </div>
      </div>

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
          aria-checked={on}
          aria-label="New release notifications"
          onClick={handleToggle}
          disabled={busy}
          style={{
            width: '68px',
            height: '44px',
            display: 'grid',
            placeItems: 'center',
            padding: 0,
            background: 'transparent',
            border: 'none',
            cursor: busy ? 'wait' : 'pointer',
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
              background: on ? 'var(--primary-gradient)' : 'var(--bg-elevated)',
              transition: 'background var(--dur-fast) linear'
            }}
          >
            <span
              style={{
                position: 'absolute',
                top: '2px',
                left: on ? '23px' : '2px',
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
            {busy ? 'Working...' : on ? 'Notifications on' : 'Notifications off'}
          </span>
          {/* Secondary ink is --text-muted, not --text-dim: on a phone the
              fixed dock's shadow falls over the bottom of this card, so the
              audit samples rgb(225,225,227) under the state line, where
              --text-dim (#5d667c) is only 4.4:1. --text-muted (#4b5568) is
              5.75:1 there and 7.5:1 on the card; dark gains contrast too
              (#7f8a9d 5.3:1 -> #aab3c8 8.8:1 on the row surface). Scoped to
              this card; the global --text-dim token is untouched. */}
          <span
            style={{
              display: 'block',
              marginTop: '2px',
              fontSize: 'var(--fs-meta)',
              fontWeight: 500,
              color: 'var(--text-muted)',
              lineHeight: 1.4
            }}
          >
            {statusLine}
          </span>
        </div>
        {busy && <Loader2 size={16} className="vf-spin" aria-hidden="true" />}
      </div>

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
    </section>
  );
}
