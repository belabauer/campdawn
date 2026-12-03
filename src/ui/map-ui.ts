/**
 * Map controls: the sun-overlay chip, the locate and offline-areas buttons,
 * the compact legend bar (tap for the full legend), and the tap bubble that
 * shows the overlay value at a spot with a "Move pin here" button.
 */
import { Popup, type Map as MlMap, type LngLat } from 'maplibre-gl';
import { MODE_LABELS, type Colourised, type OverlayMode } from './sun-layer.ts';

const svg = (path: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICON = {
  locate: svg('<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2"/>'),
  areas: svg('<path d="M12 3 2 8l10 5 10-5-10-5z"/><path d="m2 16 10 5 10-5"/><path d="m2 12 10 5 10-5"/>'),
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><path d="M12 17.2v.1"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
};

/** Keep taps and scrolls on a control from reaching the map. */
function isolate(el: HTMLElement) {
  for (const ev of ['click', 'dblclick', 'mousedown', 'touchstart', 'wheel', 'pointerdown']) el.addEventListener(ev, (e) => e.stopPropagation());
}

function control(map: MlMap, el: HTMLElement, pos: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right') {
  isolate(el);
  map.addControl({ onAdd: () => el, onRemove: () => el.remove() }, pos);
}

/** The "Sun overlay" chip: a native select (on iPhone it opens the system picker). */
export function addOverlayChip(map: MlMap, mode: OverlayMode, onChange: (m: OverlayMode) => void): HTMLSelectElement {
  const el = document.createElement('div');
  el.className = 'maplibregl-ctrl overlay-chip';
  el.innerHTML = `${ICON.sun}<select id="ov-mode" aria-label="Sun overlay">
      <option value="off">Sun overlay</option>
      ${Object.entries(MODE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
    </select>`;
  const sel = el.querySelector('select')!;
  sel.value = mode;
  el.classList.toggle('on', mode !== 'off');
  sel.addEventListener('change', () => { el.classList.toggle('on', sel.value !== 'off'); onChange(sel.value as OverlayMode); });
  control(map, el, 'top-left');
  return sel;
}

export function addButtons(map: MlMap, on: { locate: () => void; areas: () => void; help: () => void }): void {
  const el = document.createElement('div');
  el.className = 'maplibregl-ctrl maplibregl-ctrl-group map-buttons';
  el.innerHTML = `
    <button type="button" data-act="locate" title="Use my location" aria-label="Use my location">${ICON.locate}</button>
    <button type="button" data-act="areas" title="Offline areas" aria-label="Offline areas">${ICON.areas}</button>
    <button type="button" data-act="help" title="Help and install" aria-label="Help and install">${ICON.help}</button>`;
  el.querySelector<HTMLButtonElement>('[data-act=locate]')!.onclick = on.locate;
  el.querySelector<HTMLButtonElement>('[data-act=areas]')!.onclick = on.areas;
  el.querySelector<HTMLButtonElement>('[data-act=help]')!.onclick = on.help;
  control(map, el, 'top-right');
}

/** Compact legend: one colour bar labelled at its ends (and middle); tap to see every band. */
export class LegendBar {
  private el = document.createElement('div');
  private bar: HTMLElement;
  private labels: HTMLElement;
  private full: HTMLElement;
  private hover: HTMLElement;

  constructor(map: MlMap) {
    this.el.className = 'maplibregl-ctrl legend-bar';
    this.el.hidden = true;
    this.el.innerHTML = `
      <button type="button" class="lb-toggle" aria-expanded="false" title="Show all bands">
        <span class="lb-bar"></span>
        <span class="lb-labels"><span></span><span></span><span></span></span>
      </button>
      <div class="lb-full" hidden></div>
      <div class="lb-hover"></div>`;
    this.bar = this.el.querySelector('.lb-bar')!;
    this.labels = this.el.querySelector('.lb-labels')!;
    this.full = this.el.querySelector('.lb-full')!;
    this.hover = this.el.querySelector('.lb-hover')!;
    const toggle = this.el.querySelector<HTMLButtonElement>('.lb-toggle')!;
    toggle.onclick = () => {
      this.full.hidden = !this.full.hidden;
      toggle.setAttribute('aria-expanded', String(!this.full.hidden));
    };
    control(map, this.el, 'bottom-left');
  }

  show(col: Colourised | null): void {
    this.el.hidden = !col;
    this.hover.textContent = '';
    if (!col) return;
    const { bands, title, centre, hasNoSun } = col.legend;
    this.bar.replaceChildren(...bands.map((b) => {
      const s = document.createElement('span');
      s.style.background = b.color;
      return s;
    }));
    const [l, m, r] = this.labels.children as unknown as HTMLElement[];
    l.textContent = bands[0]?.label ?? '';
    m.textContent = centre ?? '';
    r.textContent = bands[bands.length - 1]?.label ?? '';

    const rows = bands.map((b) => `<div><span class="sw" style="background:${b.color}"></span><span>${b.label}</span></div>`);
    if (hasNoSun) rows.push('<div><span class="sw hatch"></span><span>no direct sun</span></div>');
    this.full.innerHTML = `<div class="ov-legend-title"></div><div class="ov-bands">${rows.join('')}</div>`;
    this.full.querySelector('.ov-legend-title')!.textContent = title;
  }

  setHover(text: string): void {
    this.hover.textContent = text;
  }
}

let bubble: Popup | null = null;

/** A small bubble at a tapped spot: the overlay value there, and a button to move the pin. */
export function showTapBubble(map: MlMap, at: LngLat, text: string, onMove: () => void): void {
  bubble?.remove();
  const el = document.createElement('div');
  el.className = 'tap-bubble';
  const p = document.createElement('div');
  p.textContent = text;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn';
  btn.textContent = 'Move pin here';
  btn.onclick = () => { bubble?.remove(); onMove(); };
  el.append(p, btn);
  bubble = new Popup({ closeButton: false, maxWidth: '240px', offset: 8 }).setLngLat(at).setDOMContent(el).addTo(map);
}

export function closeTapBubble(): void {
  bubble?.remove();
}
