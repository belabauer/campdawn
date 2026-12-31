/**
 * The "direct sun by" filter for campsite spots: work down a ranked list, computing
 * each spot's horizon, until enough of them have had direct sun by the given time.
 */
import { terrainDay, type DayResult } from './crossings.ts';
import type { DemTier } from './dem.ts';
import { computeHorizon } from './horizon.ts';

export interface MorningRule {
  /** The local day, as UTC ms. */
  start: number;
  end: number;
  /** Direct sun must have reached the spot by this instant, UTC ms. */
  by: number;
  eyeHeight: number;
  /** Stop once this many spots pass, or this many have been tried. */
  want: number;
  tries: number;
}

export interface Checked { lat: number; lon: number; day: DayResult; passes: boolean }

export function sunBy(day: DayResult, by: number): boolean {
  return day.windows.length > 0 && day.windows[0].start <= by;
}

/**
 * Check spots in the order given. Yields between spots, so other requests get a turn;
 * resolves null if `stale` says nobody wants the answer any more.
 */
export async function checkMorning(
  spots: { lat: number; lon: number }[], tiers: DemTier[], rule: MorningRule,
  onProgress?: (tried: number, passed: number, of: number) => void,
  stale?: () => boolean,
): Promise<Checked[] | null> {
  const checked: Checked[] = [];
  const of = Math.min(spots.length, rule.tries);
  let passed = 0;
  for (let i = 0; i < of && passed < rule.want; i++) {
    const { lat, lon } = spots[i];
    const horizon = computeHorizon(lat, lon, tiers, { eyeHeight: rule.eyeHeight });
    const day = terrainDay(rule.start, rule.end, lat, lon, horizon);
    const passes = sunBy(day, rule.by);
    if (passes) passed++;
    checked.push({ lat, lon, day, passes });
    onProgress?.(checked.length, passed, of);
    await new Promise((r) => setTimeout(r, 0));
    if (stale?.()) return null;
  }
  return checked;
}
