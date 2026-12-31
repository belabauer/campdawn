/** Camps mode's map layers and its topo / aerial switch. */
import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import type { Feature, FeatureCollection } from 'geojson';
import sources from '../../../config/sources.json' with { type: 'json' };
import { control } from '../map-ui.ts';
import { LAND_COLORS, MATCH_COLOR, ROAD_COLORS } from './legend.ts';

const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };
const OVERLAYS = ['camps-land', 'camps-roads', 'camps-area', 'camps-matches'];

export class CampsLayers {
  private searched = false;
  private base: 'topo' | 'imagery' = 'topo';
  private dots = true;
  private map: MlMap;

  /** Call before the map's style has loaded: the layers go in as soon as it has, hidden until the first search. */
  constructor(map: MlMap, onReady: () => void) {
    this.map = map;
    this.addSwitch();
    map.once('style.load', () => { this.add(); this.apply(); onReady(); });
  }

  private add(): void {
    const map = this.map;
    const hidden = { visibility: 'none' as const };
    map.addSource('camps-imagery', { type: 'raster', tiles: [sources.imagery.tiles], tileSize: 256, maxzoom: sources.imagery.maxzoom, attribution: sources.topo.attribution });
    map.addSource('camps-land', { type: 'geojson', data: empty, attribution: 'Land: BLM' });
    map.addSource('camps-roads', { type: 'geojson', data: empty, attribution: 'Roads © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>' });
    map.addSource('camps-area', { type: 'geojson', data: empty });
    map.addSource('camps-matches', { type: 'geojson', data: empty });
    map.addLayer({ id: 'camps-imagery', type: 'raster', source: 'camps-imagery', layout: hidden });
    map.addLayer({ id: 'camps-land', type: 'fill', source: 'camps-land', layout: hidden, paint: { 'fill-opacity': 0.12, 'fill-color': ['match', ['get', 'manager'], 'USFS', LAND_COLORS.USFS, 'BLM', LAND_COLORS.BLM, 'NPS', LAND_COLORS.NPS, 'STATE', LAND_COLORS.STATE, LAND_COLORS.OTHER] } });
    map.addLayer({ id: 'camps-roads', type: 'line', source: 'camps-roads', layout: hidden, paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 14, 2], 'line-opacity': ['match', ['get', 'surface'], 'paved', 0.5, 0.85], 'line-color': ['match', ['get', 'surface'], 'paved', ROAD_COLORS.paved, 'unknown', ROAD_COLORS.unknown, ROAD_COLORS.unpaved] } });
    map.addLayer({ id: 'camps-area', type: 'line', source: 'camps-area', layout: hidden, paint: { 'line-color': '#222', 'line-width': 2, 'line-dasharray': [3, 2] } });
    map.addLayer({ id: 'camps-matches', type: 'circle', source: 'camps-matches', layout: hidden, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 12, 3, 15, 5], 'circle-color': MATCH_COLOR, 'circle-stroke-color': '#fff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0.3, 14, 1.5] } });
  }

  private addSwitch(): void {
    const el = document.createElement('div');
    el.className = 'maplibregl-ctrl camps-basemap';
    el.innerHTML = `
      <label><input type="radio" name="base" value="topo" checked> Topo</label>
      <label><input type="radio" name="base" value="imagery"> Aerial</label>`;
    el.addEventListener('change', (e) => { this.base = (e.target as HTMLInputElement).value as 'topo' | 'imagery'; this.apply(); });
    control(this.map, el, 'top-left');
  }

  private apply(): void {
    const map = this.map;
    if (!map.getLayer('camps-imagery')) return;
    const set = (id: string, on: boolean) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    const aerial = this.base === 'imagery';
    set('topo', !aerial);
    set('camps-imagery', aerial);
    for (const id of OVERLAYS) set(id, this.searched && (id !== 'camps-matches' || this.dots));
  }

  /** From the first search on, its layers, credits and legend belong to the map in both modes. */
  showResults(): void {
    this.searched = true;
    document.body.classList.add('has-search');
    this.apply();
  }
  showDots(on: boolean): void { this.dots = on; this.apply(); }

  /** Does nothing until the style has loaded; there is nothing to draw or clear before that. */
  set(layer: 'land' | 'roads' | 'area' | 'matches', data: FeatureCollection | Feature): void {
    (this.map.getSource(`camps-${layer}`) as GeoJSONSource | undefined)?.setData(data);
  }
}
