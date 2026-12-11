// Print the RGB value of a PNG at given CSS-pixel coordinates — for checking
// what an audit frame actually contains at a sample point.
// usage: node qa/tools/png-pixels.mjs <frame.png> <scale> x,y [x,y ...]
import fs from 'node:fs';
import zlib from 'node:zlib';

const [file, scale = '1', ...points] = process.argv.slice(2);
const buf = fs.readFileSync(file);
let p = 8, w = 0, h = 0, bpp = 4; const idat = [];
while (p < buf.length) {
  const len = buf.readUInt32BE(p); const type = buf.toString('latin1', p + 4, p + 8);
  const data = buf.subarray(p + 8, p + 8 + len);
  if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bpp = data[9] === 2 ? 3 : 4; }
  else if (type === 'IDAT') idat.push(data);
  else if (type === 'IEND') break;
  p += 12 + len;
}
const raw = zlib.inflateSync(Buffer.concat(idat)); const stride = w * bpp; const out = Buffer.alloc(h * stride);
let prev = Buffer.alloc(stride);
for (let y = 0; y < h; y++) {
  const f = raw[y * (stride + 1)]; const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)); const cur = out.subarray(y * stride, (y + 1) * stride);
  for (let x = 0; x < stride; x++) {
    const a = x >= bpp ? cur[x - bpp] : 0; const b = prev[x]; const c = x >= bpp ? prev[x - bpp] : 0; let v = line[x];
    if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
    else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
    cur[x] = v & 255;
  }
  prev = cur;
}
const S = +scale;
console.log(`${file}: ${w}x${h} (scale ${S})`);
// --magenta x0,y0,x1,y1: bounding boxes of magenta blobs (the audit's forced
// text colour) inside a region — "where is text actually painted?"
// --find r,g,b,tol x0,y0,x1,y1: same for any colour (e.g. the amber of the
// rating chips) — "is this text visible in a natural frame?"
const SCAN = points[0] === '--magenta' ? [[255, 0, 255], 60, points[1]] : points[0] === '--find' ? [points[1].split(',').map(Number).slice(0, 3), +points[1].split(',')[3], points[2]] : null;
if (SCAN) {
  const [target, tol, region] = SCAN;
  const [x0, y0, x1, y1] = region.split(',').map(v => Math.round(v * S));
  const seen = new Uint8Array(w * h); const blobs = [];
  const isMag = (x, y) => { const i = (y * w + x) * bpp; return Math.abs(out[i] - target[0]) <= tol && Math.abs(out[i + 1] - target[1]) <= tol && Math.abs(out[i + 2] - target[2]) <= tol; };
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
    if (seen[y * w + x] || !isMag(x, y)) continue;
    const stack = [[x, y]]; seen[y * w + x] = 1; let n = 0, bx0 = x, bx1 = x, by0 = y, by1 = y;
    while (stack.length) {
      const [cx, cy] = stack.pop(); n++; bx0 = Math.min(bx0, cx); bx1 = Math.max(bx1, cx); by0 = Math.min(by0, cy); by1 = Math.max(by1, cy);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
        const nx = cx + dx, ny = cy + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h || seen[ny * w + nx] || !isMag(nx, ny)) continue;
        seen[ny * w + nx] = 1; stack.push([nx, ny]);
      }
    }
    if (n >= 3) blobs.push({ css: [bx0 / S, by0 / S, bx1 / S, by1 / S].map(Math.round), px: n });
  }
  blobs.sort((a, b) => a.css[1] - b.css[1] || a.css[0] - b.css[0]);
  console.log(`  ${blobs.length} matching blob(s):`); blobs.slice(0, 40).forEach(b => console.log(`   x ${b.css[0]}..${b.css[2]}  y ${b.css[1]}..${b.css[3]}  (${b.px}px)`));
  process.exit(0);
}
for (const pt of points) {
  const [x, y] = pt.split(',').map(Number);
  const px = (xx, yy) => { const i = (Math.min(h - 1, yy) * w + Math.min(w - 1, xx)) * bpp; return [out[i], out[i + 1], out[i + 2]]; };
  // 3x3 mean around the point, as the audit samples
  let r = 0, g = 0, b = 0, k = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const q = px(Math.round(x * S) + dx * Math.max(1, S), Math.round(y * S) + dy * Math.max(1, S)); r += q[0]; g += q[1]; b += q[2]; k++; }
  console.log(`  (${x},${y}) mean rgb(${Math.round(r / k)},${Math.round(g / k)},${Math.round(b / k)})  single rgb(${px(Math.round(x * S), Math.round(y * S)).join(',')})`);
}
