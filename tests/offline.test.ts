import { describe, expect, it, vi } from 'vitest';
import { addCampsiteDataTo, downloadArea, packJson, unpackJson } from '../src/engine/area.ts';
import { KEEP_AREAS, keptAreas, MAX_AGE_MS } from '../src/engine/camps/cache.ts';
import { gridFromRings } from '../src/engine/camps/stored.ts';
import { DEG, expandBox, M_PER_DEG_LAT } from '../src/engine/geo.ts';
import { areaForSearch, type AreaMeta } from '../src/engine/store.ts';
import { syntheticGrid } from './helpers.ts';

/** An in-memory stand-in for the device storage, and a road server that can be down. */
const fake = vi.hoisted(() => ({ areas: new Map<string, any>(), layers: new Map<string, ArrayBuffer>(), roadsDown: false }));

vi.mock('../src/engine/store.ts', async (real) => ({
  ...(await real<typeof import('../src/engine/store.ts')>()),
  putArea: async (a: AreaMeta) => { fake.areas.set(a.id, { ...a }); },
  listAreas: async () => [...fake.areas.values()],
  putGrid: async () => {},
  hasTile: async () => false,
  putTile: async () => {},
  putLayers: async (id: string, layers: Record<string, ArrayBuffer>, fetched: number) => {
    const meta = fake.areas.get(id);
    if (!meta) return null;
    for (const [name, data] of Object.entries(layers)) fake.layers.set(`${id}/${name}`, data);
    const bytes = Object.values(layers).reduce((s, b) => s + b.byteLength, 0);
    fake.areas.set(id, { ...meta, bytes: meta.bytes + bytes, campsite: { bytes, fetched } });
    return fake.areas.get(id);
  },
}));
vi.mock('../src/engine/dem-loader.ts', async (real) => ({
  ...(await real<typeof import('../src/engine/dem-loader.ts')>()),
  loadTier: async () => ({ grid: syntheticGrid(40, -105, 500, 100, () => 1500), info: { tiles: ['t'], missingTiles: [] } }),
}));
vi.mock('../src/engine/camps/fetch.ts', () => ({
  fetchRoads: async () => {
    if (fake.roadsDown) throw new Error('Could not download road data. Try again.');
    return [{ id: 1, nodes: [1, 2], geometry: [{ lat: 40, lon: -105 }, { lat: 40.001, lon: -105 }], tags: { highway: 'track' } }];
  },
  fetchLand: async () => [],
}));

const lat = 40, lon = -105;

describe('search grid from stored rings', () => {
  // A tilted plane; the two rings differ by 100 m so the source of each cell shows.
  const plane = (east: number, north: number) => 1500 + 0.05 * east + 0.02 * north;
  const near = syntheticGrid(lat, lon, 1000, 10, plane);
  const mid = syntheticGrid(lat, lon, 4000, 40, (e, n) => plane(e, n) + 100);
  const box = expandBox({ west: near.west, east: near.east, south: near.south, north: near.north }, 500);
  const grid = gridFromRings(box, near, mid);

  it('has cells twice the near ring’s, on its cell edges, covering the box', () => {
    expect(grid.dLat).toBeCloseTo(near.dLat * 2, 12);
    const cells = (near.west - grid.west) / grid.dLon;
    expect(Math.abs(cells - Math.round(cells))).toBeLessThan(1e-6);
    expect(grid.west).toBeLessThanOrEqual(box.west);
    expect(grid.east).toBeGreaterThanOrEqual(box.east);
    expect(grid.south).toBeLessThanOrEqual(box.south);
    expect(grid.north).toBeGreaterThanOrEqual(box.north);
  });

  it('samples the near ring inside it and the mid ring beyond', () => {
    let fromNear = 0, fromMid = 0;
    for (let r = 0; r < grid.height; r++) for (let c = 0; c < grid.width; c++) {
      const x = grid.west + (c + 0.5) * grid.dLon, y = grid.north - (r + 0.5) * grid.dLat;
      const truth = plane((x - lon) * M_PER_DEG_LAT * Math.cos(lat * DEG), (y - lat) * M_PER_DEG_LAT);
      const error = grid.data[r * grid.width + c] - truth;
      if (Math.abs(error) < 0.1) fromNear++;
      else if (Math.abs(error - 100) < 0.1) fromMid++;
    }
    expect(fromNear + fromMid).toBe(grid.width * grid.height);
    expect(fromNear).toBeGreaterThan(9000); // about 100 × 100 cells of 20 m
    expect(fromMid).toBeGreaterThan(9000);
  });
});

describe('stored campsite data', () => {
  it('survives packing', async () => {
    const roads = Array.from({ length: 200 }, (_, id) => ({ id, nodes: [id, id + 1], tags: { highway: 'track', name: 'Cañon Rd' } }));
    const packed = await packJson(roads);
    expect(await unpackJson(packed)).toEqual(roads);
    expect(packed.byteLength).toBeLessThan(JSON.stringify(roads).length / 3);
  });

  it('keeps the area when the roads cannot be downloaded, and takes them later', async () => {
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(10)));
    fake.roadsDown = true;
    const area = await downloadArea({ id: 'a', name: 'Test', lat, lon, halfKm: 0.5 }, () => {});
    expect(area.campsiteError).toContain('road data');
    expect(fake.areas.get('a')).toMatchObject({ status: 'ready' });
    expect(fake.areas.get('a').campsite).toBeUndefined();
    expect(fake.layers.size).toBe(0);

    fake.roadsDown = false;
    const added = await addCampsiteDataTo('a', () => {});
    expect(added.campsite!.bytes).toBeGreaterThan(0);
    expect(added.bytes).toBe(area.bytes + added.campsite!.bytes);
    expect([...fake.layers.keys()]).toEqual(['a/roads', 'a/land']);
    vi.unstubAllGlobals();
  });
});

describe('choosing a downloaded area for a search', () => {
  const area = (id: string, west: number, extra: Partial<AreaMeta> = {}) => ({
    id, status: 'ready', campsite: { bytes: 1, fetched: 0 },
    bounds: { west, east: west + 0.2, south: 40, north: 40.2 }, ...extra,
  }) as AreaMeta;
  const view = { west: -105.05, east: -104.9, south: 40.05, north: 40.15 };

  it('takes the one covering most of the view, clipped to it', () => {
    const found = areaForSearch([area('little', -105.2 - 0.02), area('most', -105)], view)!;
    expect(found.area.id).toBe('most');
    expect(found.box).toEqual({ west: -105, east: -104.9, south: 40.05, north: 40.15 });
  });

  it('takes a view under 1 km across when the area holds all of it', () => {
    const close = { west: -104.9, east: -104.895, south: 40.1, north: 40.105 };
    expect(areaForSearch([area('a', -105)], close)!.box).toEqual(close);
  });

  it('passes over areas without campsite data, unfinished ones and slivers', () => {
    expect(areaForSearch([
      area('old', -105.1, { campsite: undefined }),
      area('unfinished', -105.1, { status: 'downloading' }),
      area('sliver', -105.249),
      area('elsewhere', -104),
    ], view)).toBeNull();
  });
});

describe('the search download cache', () => {
  it('keeps only the latest few areas, and none over a month old', () => {
    const now = 10 * MAX_AGE_MS;
    const index = Object.fromEntries(Array.from({ length: KEEP_AREAS + 2 }, (_, i) => [`area${i}`, now - i * 1000]));
    expect(Object.keys(keptAreas(index, now))).toEqual(Array.from({ length: KEEP_AREAS }, (_, i) => `area${i}`));
    expect(keptAreas({ old: now - MAX_AGE_MS - 1, fresh: now }, now)).toEqual({ fresh: now });
  });
});
