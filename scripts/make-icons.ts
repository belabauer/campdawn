// Draws the app icons (dawn sky, rising sun, mountain ridge) and writes PNGs to public/icons.
// No image libraries: 4× supersampled pixels, PNG encoded with zlib.
// Usage: npm run icons
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const SKY_TOP: RGB = [24, 30, 64];
const SKY_MID: RGB = [124, 58, 112];
const SKY_LOW: RGB = [249, 146, 60];
const SUN: RGB = [255, 214, 102];
const FAR: RGB = [62, 48, 78];
const NEAR: RGB = [21, 23, 28];

/** Colour at (x, y) in a unit square (y down). */
function shade(x: number, y: number): RGB {
  // Near ridge: straight segments through a few points (a peak left, a saddle, a shoulder right).
  const pts = [[0, 0.80], [0.18, 0.66], [0.34, 0.54], [0.52, 0.72], [0.70, 0.76], [0.86, 0.66], [1, 0.74]];
  let k = 0;
  while (k < pts.length - 2 && x > pts[k + 1][0]) k++;
  const t = (x - pts[k][0]) / (pts[k + 1][0] - pts[k][0]);
  const nearRidge = pts[k][1] + (pts[k + 1][1] - pts[k][1]) * Math.max(0, Math.min(1, t));
  if (y > nearRidge) return NEAR;
  // Far ridge, softer.
  const far = 0.68 - 0.04 * Math.sin(x * 8 + 0.6) - 0.015 * Math.sin(x * 21);
  if (y > far) return FAR;
  // Sun rising over the far ridge.
  const dx = x - 0.64, dy = y - 0.62;
  const r = Math.hypot(dx, dy);
  if (r < 0.15) return SUN;
  const glow = Math.max(0, 1 - (r - 0.15) / 0.25) ** 2 * 0.35;
  const sky = y < 0.45 ? mix(SKY_TOP, SKY_MID, y / 0.45) : mix(SKY_MID, SKY_LOW, Math.min(1, (y - 0.45) / 0.2));
  return mix(sky, SUN, glow);
}

function render(size: number): Buffer {
  const ss = 4;
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let py = 0; py < size; py++) {
    raw[py * (size * 3 + 1)] = 0; // filter: none
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const c = shade((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size);
        r += c[0]; g += c[1]; b += c[2];
      }
      const o = py * (size * 3 + 1) + 1 + px * 3;
      raw[o] = Math.round(r / ss / ss); raw[o + 1] = Math.round(g / ss / ss); raw[o + 2] = Math.round(b / ss / ss);
    }
  }
  return png(size, size, raw);
}

function png(w: number, h: number, raw: Buffer): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync('public/icons', { recursive: true });
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]] as const) {
  writeFileSync(`public/icons/${name}`, render(size));
  console.log(`public/icons/${name}`);
}
