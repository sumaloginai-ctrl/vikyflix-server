import React from 'react';

/**
 * TvLogo — "Aurora Prism M" brand identity exclusive to MovieFlix TV.
 *
 * Sculpted geometric optical prism formed from 4 interlocking crystal blades
 * (Left Pillar, Left Ribbon, Right Ribbon, Right Pillar) embracing a radiant
 * champagne-white diamond aperture at the center apex. Zero legacy red, zero
 * flat box — pure Celestial Sapphire, Aurora Cyan, Iris Violet & Gold.
 *
 * Exported geometry constants are shared with TvWelcomeIntro.jsx so the
 * theatrical intro blades fly in and lock directly into this exact emblem.
 */
export const PRISM_BLADES = {
  // Left outer upright crystal pillar (angled subtly inward like a cinema beam)
  leftPillar: 'M18 148 L36 30 Q38 18 50 18 L66 18 L48 148 Q46 158 36 158 L24 158 Q16 158 18 148 Z',
  // Left descending diagonal ribbon folding into the apex
  leftWing: 'M46 22 Q50 16 58 20 L103 82 L88 106 L41 40 Q37 33 46 22 Z',
  // Right descending diagonal ribbon folding into the apex
  rightWing: 'M154 22 Q150 16 142 20 L97 82 L112 106 L159 40 Q163 33 154 22 Z',
  // Right outer upright crystal pillar
  rightPillar: 'M182 148 L164 30 Q162 18 150 18 L134 18 L152 148 Q154 158 164 158 L176 158 Q184 158 182 148 Z',
  // Luminous inner chevron bridge connecting the bottom wing folds
  bridge: 'M86 102 L100 124 L114 102 L100 84 Z',
  // Central floating cinema star-diamond aperture
  star: 'M100 32 L106.5 49 L123.5 55.5 L106.5 62 L100 79 L93.5 62 L76.5 55.5 L93.5 49 Z'
};

let logoUidCounter = 0;

function nextId() {
  logoUidCounter += 1;
  return 'tvp_' + logoUidCounter;
}

export default function TvLogo({
  size = 38,
  variant = 'mark',
  className = '',
  showWordmark = false
}) {
  const uidRef = React.useRef(null);
  if (!uidRef.current) uidRef.current = nextId();
  const id = uidRef.current;

  const h = Math.round(size * 0.88);
  const svg = (
    <svg
      viewBox="0 0 200 176"
      width={size}
      height={h}
      className={'tvx-prism-svg' + (className ? ' ' + className : '')}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id + '_l'} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#67f4ff" />
          <stop offset="48%" stopColor="#0ea5e9" />
          <stop offset="100%" stopColor="#3730a3" />
        </linearGradient>
        <linearGradient id={id + '_lw'} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#a5f3fc" />
          <stop offset="45%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#6366f1" />
        </linearGradient>
        <linearGradient id={id + '_rw'} x1="100%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#e879f9" />
          <stop offset="45%" stopColor="#a855f7" />
          <stop offset="100%" stopColor="#4f46e5" />
        </linearGradient>
        <linearGradient id={id + '_r'} x1="100%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#c084fc" />
          <stop offset="50%" stopColor="#6366f1" />
          <stop offset="100%" stopColor="#1e1b4b" />
        </linearGradient>
        <linearGradient id={id + '_br'} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#38e8ff" />
          <stop offset="50%" stopColor="#818cf8" />
          <stop offset="100%" stopColor="#c084fc" />
        </linearGradient>
        <radialGradient id={id + '_star'} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="52%" stopColor="#ffe59e" />
          <stop offset="100%" stopColor="#38e8ff" stopOpacity="0.8" />
        </radialGradient>
        <linearGradient id={id + '_edge'} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.72" />
          <stop offset="60%" stopColor="#ffffff" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Outer pillars */}
      <path d={PRISM_BLADES.leftPillar} fill={'url(#' + id + '_l)'} />
      <path d={PRISM_BLADES.rightPillar} fill={'url(#' + id + '_r)'} />
      {/* Interlocking diagonal ribbons */}
      <path d={PRISM_BLADES.leftWing} fill={'url(#' + id + '_lw)'} />
      <path d={PRISM_BLADES.rightWing} fill={'url(#' + id + '_rw)'} />
      {/* Apex crystal bridge */}
      <path d={PRISM_BLADES.bridge} fill={'url(#' + id + '_br)'} />
      {/* Crisp bevel specular ridges */}
      <path d={PRISM_BLADES.leftPillar} fill={'url(#' + id + '_edge)'} opacity="0.35" />
      <path d={PRISM_BLADES.rightWing} fill={'url(#' + id + '_edge)'} opacity="0.28" />
      {/* Radiant central aperture star */}
      <path d={PRISM_BLADES.star} fill={'url(#' + id + '_star)'} />
      <circle cx="100" cy="55.5" r="4.2" fill="#ffffff" />
    </svg>
  );

  if (variant === 'full' || showWordmark) {
    return (
      <span className="tvx-logo-lockup">
        {svg}
        <span className="tvx-logo-wordmark">
          <span className="tvx-logo-movie">MOVIE</span>
          <span className="tvx-logo-flix">FLIX</span>
          <span className="tvx-logo-tvpill">TV</span>
        </span>
      </span>
    );
  }

  return svg;
}
