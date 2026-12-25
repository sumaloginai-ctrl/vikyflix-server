import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PRISM_BLADES } from './TvLogo';
import './tv-intro.css';

const WORD_MOVIE = 'MOVIE'.split('');
const WORD_FLIX = 'FLIX'.split('');
const MIN_DISPLAY_MS = 3250;
const HARD_CAP_MS = 6500;
const EXIT_MS = 640;

/**
 * TvWelcomeIntro — "The Aurora Gate"
 * Theatrical 60fps launch sequence exclusive to MovieFlix TV:
 *   Act 1: Midnight-sapphire warp stardust + rotating volumetric aurora ribbons
 *   Act 2: 4 sculpted Prism M crystal blades fly in & lock with optical flare,
 *          triple shockwaves, diamond ignition, and radial spark explosion
 *   Act 3: Wide-tracked MOVIEFLIX TV wordmark + Aurora laser hairline + tagline
 *   Act 4: Ethereal major-9th cinema audio bloom (auto-graceful if blocked)
 *   Act 5: Smooth iris-portal scale dissolve into the TV Home stage
 */
export default function TvWelcomeIntro({ catalogReady = false, onDone }) {
  const [exiting, setExiting] = useState(false);
  const canvasRef = useRef(null);
  const startedAtRef = useRef(Date.now());
  const doneRef = useRef(false);
  const audioRef = useRef(null);

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    setExiting(true);
    setTimeout(() => {
      if (onDone) onDone();
    }, EXIT_MS);
  }, [onDone]);

  // Respect prefers-reduced-motion cleanly
  useEffect(() => {
    try {
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const t = setTimeout(finish, 850);
        return () => clearTimeout(t);
      }
    } catch (e) {}
    return undefined;
  }, [finish]);

  // Hold until both minimum choreography time AND catalog readiness pass (capped at 6.5s).
  useEffect(() => {
    const elapsed = Date.now() - startedAtRef.current;
    const timers = [];
    if (catalogReady) {
      const wait = Math.max(0, MIN_DISPLAY_MS - elapsed);
      timers.push(setTimeout(finish, wait));
    }
    const capWait = Math.max(0, HARD_CAP_MS - elapsed);
    timers.push(setTimeout(finish, capWait));
    return () => {
      timers.forEach((t) => clearTimeout(t));
    };
  }, [catalogReady, finish]);

  // Allow instant skip on OK / Enter / Space / Back / Click
  useEffect(() => {
    const onKey = (e) => {
      const kc = e.keyCode || 0;
      const k = e.key;
      if (
        k === 'Enter' || k === ' ' || k === 'Escape' || k === 'GoBack' || k === 'Backspace' ||
        kc === 13 || kc === 23 || kc === 32 || kc === 66 || kc === 4 || kc === 27
      ) {
        e.preventDefault();
        e.stopPropagation();
        finish();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [finish]);

  // Optional ethereal major-9th cinema bloom (C2 sub + C3/G3/D4/B4 shimmer + diamond chime)
  useEffect(() => {
    let ctx = null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return undefined;
      ctx = new AC();
      audioRef.current = ctx;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, now);
      master.gain.exponentialRampToValueAtTime(0.45, now + 0.35);
      master.gain.exponentialRampToValueAtTime(0.0001, now + 3.1);
      master.connect(ctx.destination);

      // Warm sub-bass pulse synced to blade lock (~1.06s)
      const sub = ctx.createOscillator();
      const subG = ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(104, now + 0.96);
      sub.frequency.exponentialRampToValueAtTime(48, now + 1.48);
      sub.frequency.exponentialRampToValueAtTime(36, now + 2.8);
      subG.gain.setValueAtTime(0.0001, now + 0.96);
      subG.gain.exponentialRampToValueAtTime(0.75, now + 1.08);
      subG.gain.exponentialRampToValueAtTime(0.0001, now + 2.85);
      sub.connect(subG);
      subG.connect(master);
      sub.start(now + 0.96);
      sub.stop(now + 2.95);

      // Lush major-9th pad swell
      const notes = [130.81, 196.0, 293.66, 493.88];
      notes.forEach((f, idx) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        const lp = ctx.createBiquadFilter();
        o.type = idx % 2 === 0 ? 'triangle' : 'sine';
        o.frequency.setValueAtTime(f, now + 0.28);
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(280, now + 0.28);
        lp.frequency.exponentialRampToValueAtTime(1600, now + 1.25);
        lp.frequency.exponentialRampToValueAtTime(480, now + 2.9);
        g.gain.setValueAtTime(0.0001, now + 0.28);
        g.gain.linearRampToValueAtTime(0.14 / (idx * 0.35 + 1), now + 1.15);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 2.95);
        o.connect(lp);
        lp.connect(g);
        g.connect(master);
        o.start(now + 0.28);
        o.stop(now + 3.0);
      });

      // Crystalline diamond chime on ignition
      const chime = ctx.createOscillator();
      const chimeG = ctx.createGain();
      chime.type = 'sine';
      chime.frequency.setValueAtTime(1174.66, now + 1.06); // D6
      chime.frequency.exponentialRampToValueAtTime(1760, now + 1.45); // A6
      chimeG.gain.setValueAtTime(0.0001, now + 1.06);
      chimeG.gain.linearRampToValueAtTime(0.09, now + 1.12);
      chimeG.gain.exponentialRampToValueAtTime(0.0001, now + 2.3);
      chime.connect(chimeG);
      chimeG.connect(master);
      chime.start(now + 1.06);
      chime.stop(now + 2.4);
    } catch (e) {
      /* Autoplay policy or missing Web Audio API — fail silently */
    }
    return () => {
      if (ctx && ctx.state !== 'closed') {
        ctx.close().catch(() => {});
      }
    };
  }, []);

  // 60fps Canvas: 3D warp starfield + volumetric aurora ribbons + radial spark explosion
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let raf = 0;
    let w = 0;
    let h = 0;
    let dpr = 1;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    // Palette tokens: Aurora Cyan, Electric Indigo, Iris Violet, Champagne Gold
    const colors = ['#67f4ff', '#38bdf8', '#818cf8', '#c084fc', '#ffe59e'];

    // 3D perspective stardust particles rushing forward
    const stars = Array.from({ length: 82 }, (_, i) => ({
      x: (Math.random() - 0.5) * 2.2,
      y: (Math.random() - 0.5) * 2.2,
      z: Math.random() * 1.0 + 0.08,
      size: Math.random() * 1.9 + 0.7,
      speed: Math.random() * 0.008 + 0.005,
      color: colors[i % colors.length]
    }));

    // Impact sparks erupting at exact moment blades lock (t = 1.06s)
    const sparks = Array.from({ length: 64 }, (_, i) => {
      const ang = (Math.PI * 2 * i) / 64 + (Math.random() - 0.5) * 0.25;
      const spd = 2.6 + Math.random() * 8.2;
      return {
        x: 0,
        y: 0,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 1.2 + Math.random() * 2.6,
        alpha: 0.75 + Math.random() * 0.25,
        color: colors[i % colors.length]
      };
    });

    const t0 = performance.now();
    let burstStarted = false;
    let burstT0 = 0;

    const frame = (now) => {
      const sec = (now - t0) / 1000;
      ctx.clearRect(0, 0, w, h);
      const cx = w * 0.5;
      const cy = h * 0.44;

      // 1. Soft rotating volumetric aurora ribbons (pure radial gradients — super fast!)
      const ribbons = [
        { ox: Math.sin(sec * 0.7) * w * 0.16, oy: Math.cos(sec * 0.5) * h * 0.08, r: w * 0.42, c0: 'rgba(14, 165, 233, 0.20)', c1: 'rgba(56, 232, 255, 0)' },
        { ox: Math.cos(sec * 0.62) * w * 0.18, oy: Math.sin(sec * 0.55) * h * 0.1, r: w * 0.46, c0: 'rgba(139, 92, 246, 0.22)', c1: 'rgba(168, 85, 247, 0)' },
        { ox: Math.sin(sec * 0.45 + 1.8) * w * 0.12, oy: Math.cos(sec * 0.4 + 1.2) * h * 0.07, r: w * 0.30, c0: 'rgba(255, 210, 117, 0.10)', c1: 'rgba(255, 210, 117, 0)' }
      ];
      for (let i = 0; i < ribbons.length; i++) {
        const rb = ribbons[i];
        const g = ctx.createRadialGradient(cx + rb.ox, cy + rb.oy, 10, cx + rb.ox, cy + rb.oy, rb.r);
        g.addColorStop(0, rb.c0);
        g.addColorStop(1, rb.c1);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }

      // 2. 3D Warp-Starfield (fast rush during act 1, gentle float after lock)
      const warpFactor = sec < 1.15 ? 2.1 : Math.max(0.32, 2.1 - (sec - 1.15) * 1.45);
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        s.z -= s.speed * warpFactor;
        if (s.z <= 0.04) {
          s.z = 1.05;
          s.x = (Math.random() - 0.5) * 2.2;
          s.y = (Math.random() - 0.5) * 2.2;
        }
        const px = cx + (s.x / s.z) * (w * 0.36);
        const py = cy + (s.y / s.z) * (h * 0.42);
        if (px < -20 || px > w + 20 || py < -20 || py > h + 20) continue;
        const depth = 1 - Math.min(1, s.z);
        const rad = s.size * (0.45 + depth * 1.7);
        ctx.globalAlpha = 0.16 + depth * 0.72;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // 3. Radial crystalline explosion right when the diamond ignites (t = 1.06s)
      if (sec >= 1.06) {
        if (!burstStarted) {
          burstStarted = true;
          burstT0 = now;
        }
        const bSec = (now - burstT0) / 1000;
        if (bSec < 2.2) {
          const fade = Math.max(0, 1 - bSec / 2.2);
          for (let i = 0; i < sparks.length; i++) {
            const p = sparks[i];
            p.x += p.vx;
            p.y += p.vy;
            p.vx *= 0.955;
            p.vy *= 0.955;
            ctx.globalAlpha = p.alpha * fade * fade;
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.arc(cx + p.x, cy + p.y, p.r * (0.5 + fade * 0.8), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
      }

      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <div
      id="mf-tv-intro"
      className={exiting ? 'is-exiting' : ''}
      role="presentation"
      onClick={finish}
    >
      <canvas ref={canvasRef} className="tvi-canvas" aria-hidden="true" />
      <div className="tvi-aura" aria-hidden="true" />
      <div className="tvi-beam" aria-hidden="true" />
      <div className="tvi-beam tvi-beam--second" aria-hidden="true" />
      <div className="tvi-flare" aria-hidden="true" />
      <div className="tvi-ring tvi-ring--1" aria-hidden="true" />
      <div className="tvi-ring tvi-ring--2" aria-hidden="true" />
      <div className="tvi-ring tvi-ring--3" aria-hidden="true" />

      <div className="tvi-stage">
        <div className="tvi-emblem-wrap">
          <div className="tvi-core-flash" aria-hidden="true" />

          {/* Rotating optical lens-aperture arc */}
          <svg className="tvi-orbit-svg" viewBox="0 0 200 200" aria-hidden="true">
            <defs>
              <linearGradient id="tvi-orbit-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#67f4ff" stopOpacity="0.95" />
                <stop offset="50%" stopColor="#818cf8" stopOpacity="0.55" />
                <stop offset="100%" stopColor="#e879f9" stopOpacity="0.1" />
              </linearGradient>
            </defs>
            <circle className="tvi-orbit-arc" cx="100" cy="100" r="82" />
            <circle cx="100" cy="18" r="3.2" fill="#ffe59e" />
          </svg>

          {/* Animated Prism M assembly */}
          <svg className="tvi-prism-svg" viewBox="0 0 200 176" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <defs>
              <linearGradient id="tvi_l" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#67f4ff" />
                <stop offset="48%" stopColor="#0ea5e9" />
                <stop offset="100%" stopColor="#3730a3" />
              </linearGradient>
              <linearGradient id="tvi_lw" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#a5f3fc" />
                <stop offset="45%" stopColor="#38bdf8" />
                <stop offset="100%" stopColor="#6366f1" />
              </linearGradient>
              <linearGradient id="tvi_rw" x1="100%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#e879f9" />
                <stop offset="45%" stopColor="#a855f7" />
                <stop offset="100%" stopColor="#4f46e5" />
              </linearGradient>
              <linearGradient id="tvi_r" x1="100%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#c084fc" />
                <stop offset="50%" stopColor="#6366f1" />
                <stop offset="100%" stopColor="#1e1b4b" />
              </linearGradient>
              <linearGradient id="tvi_br" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#38e8ff" />
                <stop offset="50%" stopColor="#818cf8" />
                <stop offset="100%" stopColor="#c084fc" />
              </linearGradient>
              <radialGradient id="tvi_star" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#ffffff" />
                <stop offset="52%" stopColor="#ffe59e" />
                <stop offset="100%" stopColor="#38e8ff" stopOpacity="0.88" />
              </radialGradient>
              <linearGradient id="tvi_sheen_g" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
                <stop offset="45%" stopColor="#ffffff" stopOpacity="0.72" />
                <stop offset="60%" stopColor="#67f4ff" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
              </linearGradient>
              <clipPath id="tvi_clip">
                <path d={PRISM_BLADES.leftPillar} />
                <path d={PRISM_BLADES.rightPillar} />
                <path d={PRISM_BLADES.leftWing} />
                <path d={PRISM_BLADES.rightWing} />
                <path d={PRISM_BLADES.bridge} />
              </clipPath>
            </defs>

            <path className="tvi-blade tvi-blade--lp" d={PRISM_BLADES.leftPillar} fill="url(#tvi_l)" />
            <path className="tvi-blade tvi-blade--rp" d={PRISM_BLADES.rightPillar} fill="url(#tvi_r)" />
            <path className="tvi-blade tvi-blade--lw" d={PRISM_BLADES.leftWing} fill="url(#tvi_lw)" />
            <path className="tvi-blade tvi-blade--rw" d={PRISM_BLADES.rightWing} fill="url(#tvi_rw)" />
            <path className="tvi-blade tvi-blade--bridge" d={PRISM_BLADES.bridge} fill="url(#tvi_br)" />

            <g clipPath="url(#tvi_clip)">
              <polygon
                className="tvi-sheen"
                points="-60,0 40,0 -20,180 -120,180"
                fill="url(#tvi_sheen_g)"
              />
            </g>

            <g className="tvi-star">
              <path d={PRISM_BLADES.star} fill="url(#tvi_star)" />
              <circle cx="100" cy="55.5" r="4.8" fill="#ffffff" />
            </g>
          </svg>
        </div>

        <div className="tvi-wordmark" aria-label="MOVIEFLIX TV">
          {WORD_MOVIE.map((ch, idx) => (
            <span
              key={'m' + idx}
              className="tvi-ch"
              style={{ animationDelay: (1520 + idx * 52) + 'ms' }}
            >
              {ch}
            </span>
          ))}
          {WORD_FLIX.map((ch, idx) => (
            <span
              key={'f' + idx}
              className="tvi-ch tvi-ch--flix"
              style={{ animationDelay: (1780 + idx * 52) + 'ms' }}
            >
              {ch}
            </span>
          ))}
          <span className="tvi-tvpill">TV</span>
        </div>

        <div className="tvi-hairline" aria-hidden="true" />
        <div className="tvi-tagline">Cinema Beyond The Ordinary</div>
      </div>

      <div className="tvi-skip">Press OK to skip</div>
    </div>
  );
}
