/**
 * Command-line point query against live USGS data, for checking places without the UI.
 *   node --experimental-strip-types scripts/query.ts <lat> <lon> [YYYY-MM-DD]
 */
import { loadTiers } from '../src/engine/dem-loader.ts';
import { computeHorizon } from '../src/engine/horizon.ts';
import { flatDay, terrainDay } from '../src/engine/crossings.ts';
import { formatTime, localDayRange, parseIsoDate, timeZoneAt, todayIn } from '../src/engine/time.ts';

const [lat, lon] = [Number(process.argv[2]), Number(process.argv[3])];
if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
  console.error('usage: query.ts <lat> <lon> [YYYY-MM-DD]');
  process.exit(1);
}
const tz = timeZoneAt(lat, lon);
const date = (process.argv[4] && parseIsoDate(process.argv[4])) || todayIn(tz);

const t0 = performance.now();
const { tiers, info } = await loadTiers(lat, lon);
const t1 = performance.now();
const h = computeHorizon(lat, lon, tiers);
const t2 = performance.now();
const [s, e] = localDayRange(date, tz);
const terr = terrainDay(s, e, lat, lon, h);
const flat = flatDay(s, e, lat, lon);
const t3 = performance.now();

const f = (t: number | null) => (t === null ? '—' : formatTime(t, tz));
const diff = (a: number | null, b: number | null) => (a === null || b === null ? '' : `${Math.round((a - b) / 60000)} min`);
console.log(`${lat}, ${lon}  ${tz}  ${date.year}-${date.month}-${date.day}`);
for (const i of info) console.log(`  tier ${i.name}: ${i.cellM.toFixed(0)} m cells, ${i.width}×${i.height}, tiles ${i.tiles.join(' ')}${i.missingTiles.length ? ' missing ' + i.missingTiles.join(' ') : ''}, ${i.ms.toFixed(0)} ms`);
console.log(`  ground ${h.groundElevation.toFixed(1)} m, missing data ${(h.missingFraction * 100).toFixed(1)}%, ${h.samples} samples`);
console.log(`  terrain sunrise ${f(terr.sunrise)}  (flat ${f(flat.sunrise)}, ${diff(terr.sunrise, flat.sunrise)})`);
console.log(`  terrain sunset  ${f(terr.sunset)}  (flat ${f(flat.sunset)}, ${diff(flat.sunset, terr.sunset)})`);
console.log(`  windows: ${terr.windows.map((w) => `${f(w.start)}–${f(w.end)}`).join(', ') || 'none'}  state ${terr.state}`);
const maxI = h.angles.reduce((m, v, i, a) => (v > a[m] ? i : m), 0);
console.log(`  highest skyline ${h.angles[maxI].toFixed(1)}° at az ${(maxI * h.azStep).toFixed(1)}°, ${(h.dist[maxI] / 1000).toFixed(1)} km`);
console.log(`  timing: data ${(t1 - t0).toFixed(0)} ms, horizon ${(t2 - t1).toFixed(0)} ms, crossings ${(t3 - t2).toFixed(0)} ms`);
