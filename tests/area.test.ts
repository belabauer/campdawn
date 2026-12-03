import { describe, expect, it } from 'vitest';
import { boundsAround, latToTileY, lonToTileX, packElevation, tilesFor, unpackElevation } from '../src/engine/area.ts';

describe('offline area packing', () => {
  it('round-trips elevation to within 1/8 m, keeps no-data, and compresses', async () => {
    const w = 300, h = 200;
    const data = new Float32Array(w * h);
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      data[r * w + c] = 1500 + 800 * Math.sin(c / 40) * Math.cos(r / 30) + (c * 7 + r * 13) % 5 * 0.3;
    }
    data[5] = NaN; data[w * 10 + 3] = NaN;
    data[w * 20] = -85.2; data[w * 20 + 1] = 6190.4; // Death Valley, Denali
    const packed = await packElevation(data, w);
    const back = await unpackElevation(packed, w);
    let worst = 0;
    for (let i = 0; i < data.length; i++) {
      if (Number.isNaN(data[i])) { expect(Number.isNaN(back[i])).toBe(true); continue; }
      worst = Math.max(worst, Math.abs(back[i] - data[i]));
    }
    expect(worst).toBeLessThanOrEqual(0.125);
    expect(packed.byteLength).toBeLessThan(data.length * 2 * 0.7);
  });
});

describe('tile maths', () => {
  it('matches known slippy-map tiles', () => {
    // Yosemite Valley at zoom 12.
    expect(lonToTileX(-119.5936, 12)).toBe(687);
    expect(latToTileY(37.7456, 12)).toBe(1583); // (1 − ln(tan φ + sec φ)/π)/2 · 4096 = 1583.6
  });

  it('covers a 20 × 20 km area with a sensible number of tiles', () => {
    const tiles = tilesFor(boundsAround(37.7456, -119.5936, 10));
    const z15 = tiles.filter((t) => t.z === 15).length;
    expect(z15).toBeGreaterThan(300);
    expect(z15).toBeLessThan(700);
    expect(tiles.length).toBeLessThan(1000);
  });
});
