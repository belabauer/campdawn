/**
 * Sun mode's map controls: the sun-overlay chip, the compact legend bar (tap for
 * the full legend, × to put it away), and the tap bubble that shows the overlay value at a spot
 * with a "Move pin here" button.
 */
import { Popup, type Map as MlMap, type LngLat } from 'maplibre-gl';
import { readPref, writePref } from '../dom.ts';
import { control, svg } from '../map-ui.ts';
import { MODE_LABELS, type Colourised, type OverlayMode } from './sun-layer.ts';

const SUN_ICON = svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>');

/** The "Sun overlay" chip: a native select (on iPhone it opens the system picker). */
export function addOverlayChip(map: MlMap, mode: OverlayMode, onChange: (m: OverlayMode) => void): HTMLSelectElement {
  const el = document.createElement('div');
  el.className = 'maplibregl-ctrl overlay-chip';
  el.innerHTML = `${SUN_ICON}<select id="ov-mode" aria-label="Sun overlay">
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

const KEY_HIDDEN = 'sun-key-hidden';

/** Compact legend: one colour bar labelled at its ends (and middle); tap to see every band. */
export class LegendBar {
  private el = document.createElement('div');
  private bar: HTMLElement;
  private labels: HTMLElement;
  private full: HTMLElement;
  private hover: HTMLElement;

  constructor() {
    this.el.className = 'maplibregl-ctrl color-key';
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="legend-bar">
        <div class="lb-head">
          <button type="button" class="lb-toggle" aria-expanded="false" title="Show all bands">
            <span class="lb-bar"></span>
            <span class="lb-labels"><span></span><span></span><span></span></span>
          </button>
          <button type="button" class="lb-close" aria-label="Hide color key" title="Hide color key">×</button>
        </div>
        <div class="lb-full" hidden></div>
        <div class="lb-hover"></div>
      </div>
      <button type="button" class="lb-show">Show color key</button>`;
    this.bar = this.el.querySelector('.lb-bar')!;
    this.labels = this.el.querySelector('.lb-labels')!;
    this.full = this.el.querySelector('.lb-full')!;
    this.hover = this.el.querySelector('.lb-hover')!;
    const toggle = this.el.querySelector<HTMLButtonElement>('.lb-toggle')!;
    toggle.onclick = () => {
      this.full.hidden = !this.full.hidden;
      toggle.setAttribute('aria-expanded', String(!this.full.hidden));
    };
    const box = this.el.querySelector<HTMLElement>('.legend-bar')!;
    const close = this.el.querySelector<HTMLButtonElement>('.lb-close')!;
    const reopen = this.el.querySelector<HTMLButtonElement>('.lb-show')!;
    const set = (hidden: boolean) => {
      box.hidden = hidden;
      reopen.hidden = !hidden;
    };
    close.onclick = () => { set(true); writePref(KEY_HIDDEN, '1'); reopen.focus(); };
    reopen.onclick = () => { set(false); writePref(KEY_HIDDEN, ''); close.focus(); };
    set(readPref(KEY_HIDDEN, '') === '1');
  }

  /** Top left, below whatever is there already: call once the other top-left controls are on the map. */
  addTo(map: MlMap): void {
    control(map, this.el, 'top-left');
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
