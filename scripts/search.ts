/**
 * Runs a search from the terminal, for tuning and timing.
 * npm run search -- [west south east north] [minStraightMiles]
 * Downloads are cached in .cache/.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import type { Cache } from '../src/engine/camps/cache.ts';
import { M_PER_MILE } from '../src/engine/geo.ts';
import { prepare } from '../src/engine/camps/pipeline.ts';
import { search } from '../src/engine/camps/search.ts';

const file = (key: string) => `.cache/${key.replace(/[^\w.-]/g, '_')}`;
const fileCache: Cache = {
  async get(key) {
    try { return deserialize(readFileSync(file(key))); } catch { return undefined; }
  },
  async set(key, value) {
    mkdirSync('.cache', { recursive: true });
    writeFileSync(file(key), serialize(value));
  },
};

const args = process.argv.slice(2).map(Number);
const [west, south, east, north] = args.length >= 4 ? args : [-111.9, 35.0, -111.6, 35.27];
const miles = args.length === 5 ? args[4] : args.length === 1 ? args[0] : 1;
const area = { west, south, east, north };

const data = await prepare(area, fileCache, (m) => console.error(m));
const t0 = performance.now();
const result = search(data.spots, {
  area,
  landManagers: ['USFS', 'BLM'],
  criteria: [
    { kind: 'pavementDistance', measure: 'straight', minM: miles * M_PER_MILE, importance: 'required' },
    { kind: 'slope', maxDeg: 5, importance: 'required' },
    { kind: 'slope', maxDeg: 5, importance: 'preferred' },
  ],
});
const searchMs = performance.now() - t0;

console.log('timings ms', Object.fromEntries(Object.entries(data.timings).map(([k, v]) => [k, Math.round(v)])), 'cached:', data.cached.join(',') || 'none');
console.log(`search ${Math.round(searchMs)} ms; ${data.spots.length} candidates, ${result.considered} on chosen land, ${result.matching} match`);
const count = (f: (s: (typeof data.spots)[number]) => string) => data.spots.reduce<Record<string, number>>((a, s) => ((a[f(s)] = (a[f(s)] ?? 0) + 1), a), {});
console.log('positions', count((s) => s.position), 'surface', count((s) => s.surface), 'land', count((s) => String(s.manager)));
console.log('no route to pavement', data.spots.filter((s) => s.drivingM === Infinity).length);
for (const [i, s] of result.spots.entries()) {
  console.log([i + 1, s.score.toFixed(2), `${s.lat.toFixed(5)},${s.lon.toFixed(5)}`, `${(s.straightM / M_PER_MILE).toFixed(1)}mi`,
    `drive ${(s.drivingM / M_PER_MILE).toFixed(1)}mi`, s.position, `${s.slopeDeg.toFixed(1)}deg`, `${Math.round(s.elevationM)}m`, s.road, s.warnings.join('; ')].join('  '));
}
