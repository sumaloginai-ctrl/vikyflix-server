#!/usr/bin/env node
/*
 * MovieFlix PWA icon generator - no npm dependencies.
 *
 * The brand mark is NOT re-drawn here: the exact SVG path data is read from
 * web/public/favicon.svg, which carries the same Clap M geometry as the
 * index.html boot splash and web/src/components/VikyFlixLogo.jsx.
 *
 * Rasterizer: flattens the M/L/Q path segments, scanline-fills them at a 4x
 * supersample and downsamples for anti-aliasing. The PNG encoder writes
 * IHDR/IDAT/IEND chunks directly with node:zlib (the only "library" used).
 *
 * Usage (from web/):
 *   node scripts/generate-pwa-icons.mjs
 *
 * Outputs (committed, so the Vite build never depends on this script):
 *   public/icons/icon-192.png           any-purpose tile, 192x192
 *   public/icons/icon-512.png           any-purpose tile, 512x512
 *   public/icons/maskable-192.png       full-bleed maskable, 192x192
 *   public/icons/maskable-512.png       full-bleed maskable, 512x512
 *   public/icons/apple-touch-icon.png   full-bleed, 180x180
 *   public/icons/icon.svg               vector fallback (any purpose)
 *   public/icons/icon-monochrome.svg    white-on-transparent monochrome badge
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = join(HERE, '..');
const PUBLIC_DIR = join(WEB_ROOT, 'public');
const OUT_DIR = join(PUBLIC_DIR, 'icons');

/* Aurora dark tokens (web/src/styles/aurora.css):
 *   --bg-deep  #06070c   canvas / splash
 *   --bg-base  #0a0c14   surface
 * Brand mark: #ffffff, as in the boot splash / navbar logo. */
const BG_DEEP = [6, 7, 12];
const BG_BASE = [10, 12, 20];
const FG = [255, 255, 255];

const MARK_W = 200;
const MARK_H = 250;

// ---------------------------------------------------------------------------
// Brand source
// ---------------------------------------------------------------------------

function readBrandPaths() {
  const svg = readFileSync(join(PUBLIC_DIR, 'favicon.svg'), 'utf8');
  const paths = [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]);
  if (paths.length !== 4) {
    throw new Error(`expected 4 Clap M paths in favicon.svg, found ${paths.length}`);
  }
  return paths;
}

// Flatten one SVG path (absolute M/L/Q/Z only - the brand mark uses no other
// command) into a list of closed polylines.
function flattenPath(d, curveSteps) {
  const tokens = d.match(/[MLQZmlqz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || [];
  const subpaths = [];
  let current = null;
  let px = 0;
  let py = 0;
  let cmd = null;
  let i = 0;
  const next = () => Number(tokens[i++]);

  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) cmd = tokens[i++];
    if (cmd === null) throw new Error('path data does not start with a command');
    const upper = cmd.toUpperCase();
    if (upper !== cmd) throw new Error(`relative path command "${cmd}" is not supported`);

    if (upper === 'M') {
      px = next();
      py = next();
      current = [[px, py]];
      subpaths.push(current);
      cmd = 'L'; // an M followed by more pairs is an implicit lineto
    } else if (upper === 'L') {
      px = next();
      py = next();
      current.push([px, py]);
    } else if (upper === 'Q') {
      const qx = next();
      const qy = next();
      const x = next();
      const y = next();
      for (let s = 1; s <= curveSteps; s += 1) {
        const t = s / curveSteps;
        const a = (1 - t) * (1 - t);
        const b = 2 * (1 - t) * t;
        const c = t * t;
        current.push([a * px + b * qx + c * x, a * py + b * qy + c * y]);
      }
      px = x;
      py = y;
    } else if (upper === 'Z') {
      // The polygon is closed implicitly by the rasterizer.
    } else {
      throw new Error(`unsupported path command "${cmd}"`);
    }
  }
  return subpaths;
}

// Brand mark contours, transformed from the 200x250 viewBox into pixel space.
function markContours(paths, size, markFraction) {
  const scale = (size * markFraction) / MARK_H;
  const tx = (size - MARK_W * scale) / 2;
  const ty = (size - MARK_H * scale) / 2;
  const contours = [];
  for (const d of paths) {
    for (const sub of flattenPath(d, 24)) {
      contours.push(sub.map(([x, y]) => [x * scale + tx, y * scale + ty]));
    }
  }
  return contours;
}

function roundedRectContour(size, radius) {
  const r = Math.min(radius, size / 2);
  const pts = [];
  const arc = (cx, cy, start) => {
    for (let s = 0; s <= 12; s += 1) {
      const a = start + (Math.PI / 2) * (s / 12);
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  };
  arc(size - r, r, -Math.PI / 2);
  arc(size - r, size - r, 0);
  arc(r, size - r, Math.PI / 2);
  arc(r, r, Math.PI);
  return pts;
}

// ---------------------------------------------------------------------------
// Scanline coverage rasterizer (even-odd over the supplied contours)
// ---------------------------------------------------------------------------

function rasterizeContours(contours, size, supersample = 4) {
  const edges = [];
  for (const pts of contours) {
    for (let k = 0; k < pts.length; k += 1) {
      const a = pts[k];
      const b = pts[(k + 1) % pts.length];
      if (a[1] !== b[1]) edges.push([a[0], a[1], b[0], b[1]]);
    }
  }
  const coverage = new Float32Array(size * size);
  const rows = size * supersample;
  const rowCount = new Float32Array(size);
  const xs = [];

  for (let r = 0; r < rows; r += 1) {
    const y = (r + 0.5) / supersample;
    rowCount.fill(0);
    xs.length = 0;
    for (let e = 0; e < edges.length; e += 1) {
      const [x1, y1, x2, y2] = edges[e];
      const lo = y1 < y2 ? y1 : y2;
      const hi = y1 < y2 ? y2 : y1;
      if (y < lo || y >= hi) continue;
      xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const pa = Math.max(xs[k], 0) * supersample;
      const pb = Math.min(xs[k + 1], size) * supersample;
      if (pb <= pa) continue;
      const first = Math.floor(pa / supersample);
      const last = Math.min(size - 1, Math.floor((pb - 1e-9) / supersample));
      for (let p = first; p <= last; p += 1) {
        const lo = Math.max(pa, p * supersample);
        const hi = Math.min(pb, (p + 1) * supersample);
        if (hi > lo) rowCount[p] += (hi - lo) / supersample;
      }
    }
    const base = Math.floor(r / supersample) * size;
    for (let p = 0; p < size; p += 1) {
      coverage[base + p] += rowCount[p] / supersample;
    }
  }
  return coverage;
}

function fullBleedCoverage(size) {
  const coverage = new Float32Array(size * size);
  coverage.fill(1);
  return coverage;
}

// ---------------------------------------------------------------------------
// PNG encoding (RGBA8, filter 0) - node:zlib only
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Composition + outputs
// ---------------------------------------------------------------------------

function compose(size, bgColor, bgCoverage, markCoverage) {
  const rgba = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    const bc = bgCoverage[i];
    const mc = markCoverage[i];
    const mix = (bg, fg) => Math.round(bg + (fg - bg) * mc);
    rgba[i * 4] = mix(bgColor[0], FG[0]);
    rgba[i * 4 + 1] = mix(bgColor[1], FG[1]);
    rgba[i * 4 + 2] = mix(bgColor[2], FG[2]);
    rgba[i * 4 + 3] = Math.round(bc * 255);
  }
  return rgba;
}

function tileIcon(size, { markFraction, radius, background }) {
  const paths = readBrandPaths();
  const bgCoverage = radius > 0 ? rasterizeContours([roundedRectContour(size, radius)], size) : fullBleedCoverage(size);
  const markCoverage = rasterizeContours(markContours(paths, size, markFraction), size);
  return encodePng(size, compose(size, background, bgCoverage, markCoverage));
}

function svgIcon(size, { markFraction, background, rounded }) {
  const paths = readBrandPaths();
  const scale = (size * markFraction) / MARK_H;
  const tx = ((size - MARK_W * scale) / 2).toFixed(2);
  const ty = ((size - MARK_H * scale) / 2).toFixed(2);
  const rect = background
    ? `<rect width="${size}" height="${size}"${rounded ? ` rx="${Math.round(size * 0.22)}"` : ''} fill="${hex(background)}"/>`
    : '';
  const body = paths.map((d) => `<path fill="#ffffff" d="${d}"/>`).join('');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="MovieFlix">`,
    '  <!-- Generated by web/scripts/generate-pwa-icons.mjs from web/public/favicon.svg. Do not hand-edit. -->',
    `  ${rect}`,
    `  <g transform="translate(${tx} ${ty}) scale(${scale.toFixed(4)})">${body}</g>`,
    '</svg>',
    '',
  ].join('\n');
}

function hex(rgb) {
  return `#${rgb.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  const outputs = [
    // Any-purpose: rounded dark tile, generous padding around the mark.
    ['icon-192.png', tileIcon(192, { markFraction: 0.64, radius: 42, background: BG_DEEP })],
    ['icon-512.png', tileIcon(512, { markFraction: 0.64, radius: 112, background: BG_DEEP })],
    // Maskable: full-bleed background, mark inside the 80% safe circle.
    ['maskable-192.png', tileIcon(192, { markFraction: 0.57, radius: 0, background: BG_DEEP })],
    ['maskable-512.png', tileIcon(512, { markFraction: 0.57, radius: 0, background: BG_DEEP })],
    // iOS masks the corners itself, so the source must be full-bleed.
    ['apple-touch-icon.png', tileIcon(180, { markFraction: 0.62, radius: 0, background: BG_DEEP })],
  ];

  for (const [name, buf] of outputs) {
    writeFileSync(join(OUT_DIR, name), buf);
    console.log(`wrote icons/${name} (${buf.length} bytes)`);
  }

  const vector = svgIcon(512, { markFraction: 0.64, background: BG_BASE, rounded: true });
  writeFileSync(join(OUT_DIR, 'icon.svg'), vector);
  console.log('wrote icons/icon.svg (vector fallback)');

  const monochrome = svgIcon(512, { markFraction: 0.70, background: null, rounded: false });
  writeFileSync(join(OUT_DIR, 'icon-monochrome.svg'), monochrome);
  console.log('wrote icons/icon-monochrome.svg (white on transparent)');
}

main();
