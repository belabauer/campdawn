/** What the user is looking for. Every input method produces one of these. */
import type { BBox } from '../geo.ts';
import type { Manager } from './land.ts';
import type { Position } from './terrain.ts';

export type Criterion = { importance: 'required' | 'preferred'; weight?: number } & (
  | { kind: 'pavementDistance'; measure: 'straight' | 'driving'; minM?: number; maxM?: number }
  | { kind: 'terrain'; anyOf: Position[] }
  | { kind: 'slope'; maxDeg: number }
  | { kind: 'deadEnd' }
);

export interface SearchSpec {
  area: BBox;
  landManagers: Manager[];
  criteria: Criterion[];
}
