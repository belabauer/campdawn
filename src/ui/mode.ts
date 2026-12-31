/** What the shell (map, location, offline areas, sheet) asks of a mode. */
import type { LngLat } from 'maplibre-gl';

export type ModeId = 'sun' | 'camps';

export interface Fix { lat: number; lon: number; accuracy?: number }

export interface AppMode {
  /** How much of the panel stays visible at the phone sheet's lowest height, in pixels. */
  peekHeight(): number;
  /** On phones: the map ends where the sheet begins, instead of running behind it. */
  readonly mapAboveSheet: boolean;
  /** The offline panel's download button, what it says with nowhere to download, and a line under it. */
  readonly words: { button: string; nowhere: string; note: string };
  /** The mode was switched to: draw its map layers and controls. */
  enter(): void;
  leave(): void;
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
