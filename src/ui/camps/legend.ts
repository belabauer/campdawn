/** Camps mode's map colours, and the legend that explains them. The map style uses the same constants. */
import type { Map as MlMap } from 'maplibre-gl';
import { readPref, writePref } from '../dom.ts';
import { control } from '../map-ui.ts';

export const ROAD_COLORS = { unpaved: '#e66a00', unknown: '#8e44ad', paved: '#b2182b' };
export const LAND_COLORS = { USFS: '#1b7a3d', BLM: '#d99a00', NPS: '#6a3d9a', STATE: '#1f78b4', OTHER: '#777777' };
export const MATCH_COLOR = '#111111';

const HIDDEN_KEY = 'camps-legend-hidden';
const DOTS_KEY = 'camps-dots-hidden';

type Kind = 'spot' | 'dot' | 'line' | 'dashed' | 'fill';
const GROUPS: [string, [Kind, string, string][]][] = [
  ['Spots', [
    ['spot', '', 'Best 20 matches'],
    ['dot', MATCH_COLOR, 'Every point that passes your filters'],
  ]],
  ['Roads (OpenStreetMap)', [
    ['line', ROAD_COLORS.unpaved, 'Unpaved'],
    ['line', ROAD_COLORS.unknown, 'Surface unknown'],
    ['line', ROAD_COLORS.paved, 'Paved'],
    ['dashed', '#999999', 'Printed on the topo map, not used'],
  ]],
  ['Land shading', [
    ['fill', LAND_COLORS.USFS, 'Forest Service'],
    ['fill', LAND_COLORS.BLM, 'BLM'],
    ['fill', LAND_COLORS.NPS, 'Park Service'],
    ['fill', LAND_COLORS.STATE, 'State'],
    ['fill', LAND_COLORS.OTHER, 'Other public'],
  ]],
  ['Area', [['dashed', 'currentColor', 'Searched area']]], // readable on light and dark
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function swatch(kind: Kind, color: string): HTMLElement {
  const s = el('span', `swatch ${kind}`, kind === 'spot' ? '1' : '');
  if (color) s.style.setProperty('--c', color);
  s.setAttribute('aria-hidden', 'true');
  return s;
}

/** The button on the dot row. `onChange` is also called once at the start, with the remembered choice. */
function dotToggle(row: HTMLElement, onChange: (shown: boolean) => void): HTMLButtonElement {
  const button = el('button', 'legend-toggle');
  button.type = 'button';
  const set = (hidden: boolean) => {
    button.textContent = hidden ? 'Show' : 'Hide';
    button.setAttribute('aria-label', hidden ? 'Show dots' : 'Hide dots');
    row.classList.toggle('off', hidden);
    writePref(DOTS_KEY, hidden ? '1' : '');
    onChange(!hidden);
  };
  button.addEventListener('click', () => set(!row.classList.contains('off')));
  set(readPref(DOTS_KEY, '') === '1');
  return button;
}

/** Adds the legend to the map. `onDots` shows or hides the match dots. */
export function addLegend(map: MlMap, onDots: (shown: boolean) => void): void {
  const box = el('div', 'maplibregl-ctrl camps-legend');
  const hide = el('button', 'legend-toggle', 'Hide');
  const show = el('button', 'legend-show', 'Show legend');
  hide.type = show.type = 'button';
  const body = el('div', 'legend-body', el('div', 'legend-head', el('strong', '', 'Legend'), hide));
  for (const [title, rows] of GROUPS) {
    body.append(el('div', 'legend-title', title));
    for (const [kind, color, label] of rows) {
      const row = el('div', 'legend-row', swatch(kind, color), el('span', '', label));
      if (kind === 'dot') row.append(dotToggle(row, onDots));
      body.append(row);
    }
  }
  box.append(body, show);
  control(map, box, 'bottom-right');

  const set = (hidden: boolean) => {
    body.hidden = hidden;
    show.hidden = !hidden;
  };
  hide.addEventListener('click', () => { set(true); writePref(HIDDEN_KEY, '1'); show.focus(); });
  show.addEventListener('click', () => { set(false); writePref(HIDDEN_KEY, '0'); hide.focus(); });
  // Until you choose, it starts closed on a phone, where it would cover the map.
  const choice = readPref(HIDDEN_KEY, '');
  set(choice === '' ? matchMedia('(max-width: 800px)').matches : choice === '1');
}
