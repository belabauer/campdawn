/** What the shell (map, location, offline areas) asks of a mode. */
import type { LngLat } from 'maplibre-gl';

export interface Fix { lat: number; lon: number; accuracy?: number }

export interface AppMode {
  /** The pointer moved over the map. */
  hover(at: LngLat): void;
  /** A tap or click on the map. */
  click(at: LngLat): void;
  /** "Use my location" succeeded; the map is already on its way there. */
  located(fix: Fix): void;
  /** Where "Download area" centres, or null when there is nowhere yet. */
  downloadTarget(): { lat: number; lon: number } | null;
  /** "Show" on a stored area; the map is already on its way there. */
  goTo(lat: number, lon: number): void;
  /** An area was downloaded or deleted. */
  areasChanged(): void;
  /** The app came back to the front. */
  resume(): void;
}
