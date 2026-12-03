// Scratch benchmark: overlay timing at a real place. Usage: node ... scripts/bench-overlay.ts lat lon date
import { loadTiers } from '../src/engine/dem-loader.ts';
import { cropGrid } from '../src/engine/dem.ts';
import { computeHorizon } from '../src/engine/horizon.ts';
import { computeSunOverlay } from '../src/engine/overlay.ts';
import { localDayRange, timeZoneAt, parseIsoDate } from '../src/engine/time.ts';
const [lat, lon] = [Number(process.argv[2]), Number(process.argv[3])];
const tz = timeZoneAt(lat, lon);
const [start, end] = (localDayRange as any)(parseIsoDate(process.argv[4]), tz);
const { tiers, info } = await loadTiers(lat, lon, () => {});
const near = tiers[info.findIndex((t) => t.name === 'near')], mid = tiers[info.findIndex((t) => t.name === 'mid')];
for (const [disp, sw] of [[3, 10], [3, 6], [2, 6]]) {
  const t0 = performance.now();
  const far = computeHorizon(lat, lon, tiers, { minDistM: sw * 1000, azStepDeg: 1 });
  const t1 = performance.now();
  const grid = cropGrid(near.grid, lat, lon, disp * 1000), outer = cropGrid(mid.grid, lat, lon, sw * 1000);
  const ov = computeSunOverlay(grid, lat, lon, start, end, (a) => far.angleAt(a), { stepMin: 2, crop: { halfSizeM: disp * 1000 }, outer });
  const t2 = performance.now();
  console.log(`disp ±${disp} sweep ±${sw}: far ${(t1 - t0).toFixed(0)} ms, overlay ${(t2 - t1).toFixed(0)} ms, fine ${grid.width}x${grid.height}, outer ${outer.width}x${outer.height}, sweeps ${ov.sweeps}`);
}
