/** Distances are kept in metres and shown in miles and feet. */
import { M_PER_MILE } from '../engine/geo.ts';

export const FEET_PER_M = 3.28084;

export function feet(m: number): string {
  return `${Math.round(m * FEET_PER_M).toLocaleString('en-US')} ft`;
}

export function miles(m: number): string {
  return `${(m / M_PER_MILE).toFixed(1)} mi`;
}

/** Feet close by, miles further off. */
export function distance(m: number): string {
  return m < 0.2 * M_PER_MILE ? feet(m) : miles(m);
}
