/**
 * Topo tiles through a custom MapLibre protocol: a tile stored with an offline
 * area is used first, then the network. Offline, zoom levels deeper than the
 * stored ones are drawn by enlarging the matching part of a stored parent tile.
 */
import { addProtocol } from 'maplibre-gl';
import { getTile } from '../engine/store.ts';
import { tileUrl, TILE_ZOOMS } from '../engine/area.ts';
import { timeoutSignal } from '../engine/net.ts';

export const TOPO_PROTOCOL = 'campdawn-topo';
export const TOPO_TILES = `${TOPO_PROTOCOL}://{z}/{x}/{y}`;

export function registerTopoProtocol(): void {
  addProtocol(TOPO_PROTOCOL, async (params, abort) => {
    const m = /:\/\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
    if (!m) throw new Error(`Bad tile URL ${params.url}`);
    const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])];

    const stored = await getTile(z, x, y).catch(() => undefined);
    if (stored) return { data: stored.data };

    // Deeper than the stored zooms, an enlarged stored tile is a fine stand-in, so on a
    // weak connection give the network only a few seconds before using it.
    if (navigator.onLine) {
      const t = timeoutSignal(z > TILE_ZOOMS.max ? 4000 : 15000, abort.signal);
      try {
        const res = await fetch(tileUrl(z, x, y), { signal: t.signal });
        if (res.ok) return { data: await res.arrayBuffer() };
      } catch (e) {
        if (abort.signal.aborted) throw e;
      } finally {
        t.clear();
      }
    }

    // Offline (or the tile failed): enlarge part of a stored ancestor tile.
    if (typeof OffscreenCanvas === 'undefined') throw new Error(`Tile ${z}/${x}/${y} unavailable`);
    for (let up = 1; z - up >= TILE_ZOOMS.min; up++) {
      const pz = z - up, px = x >> up, py = y >> up;
      const parent = await getTile(pz, px, py).catch(() => undefined);
      if (!parent) continue;
      const n = 2 ** up, size = 256 / n;
      const sx = (x - px * n) * size, sy = (y - py * n) * size;
      const bmp = await createImageBitmap(new Blob([parent.data], { type: parent.type }));
      const canvas = new OffscreenCanvas(256, 256);
      const ctx = canvas.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, sx, sy, size, size, 0, 0, 256, 256);
      bmp.close();
      return { data: await createImageBitmap(canvas) };
    }
    throw new Error(`Tile ${z}/${x}/${y} unavailable offline`);
  });
}
