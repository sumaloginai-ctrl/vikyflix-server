import React from 'react';

/**
 * TvLogo — Brushed Titanium & Satin Champagne-Gold "M" brand mark
 * exclusive to MovieFlix TV. Uses the studio-rendered 3D sculpture
 * generated via Nano Banana (same master artwork across app icon,
 * Android TV launcher banner, welcome ident MP4, rail, and splash).
 */
export default function TvLogo({
  size = 38,
  variant = 'mark',
  className = '',
  showWordmark = false
}) {
  const img = (
    <img
      src="/tv-brand-mark.png"
      alt="MovieFlix TV"
      width={size}
      height={size}
      className={'tvx-brand-mark-img' + (className ? ' ' + className : '')}
      draggable={false}
    />
  );

  if (variant === 'full' || showWordmark) {
    return (
      <span className="tvx-logo-lockup">
        {img}
        <span className="tvx-logo-wordmark">
          <span className="tvx-logo-movie">MOVIEFLIX</span>
          <span className="tvx-logo-tvpill">TV</span>
        </span>
      </span>
    );
  }

  return img;
}
