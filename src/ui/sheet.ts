/**
 * On narrow screens the panel is a bottom sheet over a full-screen map, with
 * three resting heights: peek (what the mode needs most), half, and full. Drag the
 * handle, or tap it, to move between them. Wide screens keep the side panel.
 */
import type { Map as MlMap } from 'maplibre-gl';

export type SheetState = 'peek' | 'half' | 'full';

/** What the sheet needs to know about the mode in the panel. */
export interface SheetMode { peekHeight(): number; mapAboveSheet: boolean }

const narrow = window.matchMedia('(max-width: 800px)');

let panel: HTMLElement;
let map: MlMap;
let mode: () => SheetMode;
let state: SheetState = 'peek';

function heights(): Record<SheetState, number> {
  const vh = window.innerHeight;
  // Peek: what the mode wants in view at the lowest height (sun times and date, or the search button and status).
  const peek = Math.min(vh * 0.45, mode().peekHeight());
  // Where the map ends at the sheet, leave it the larger share: it is what gets searched.
  return { peek, half: Math.max(peek, vh * (mode().mapAboveSheet ? 0.45 : 0.55)), full: vh * 0.92 };
}

function apply(h: number, animate: boolean) {
  panel.style.transition = animate ? 'height 0.22s ease-out' : 'none';
  panel.style.height = `${h}px`;
}

/** How far the map reaches down: to the peek line, or to the top of the sheet. */
function placeMap(): void {
  const h = heights();
  const root = document.documentElement.style;
  root.setProperty('--peek', `${Math.round(h.peek)}px`);
  // A full sheet covers the map instead of squeezing it to a sliver.
  if (mode().mapAboveSheet) root.setProperty('--map-bottom', `${Math.round(state === 'peek' ? h.peek : h.half)}px`);
  else root.removeProperty('--map-bottom');
  map.resize();
}

export const narrowScreen = () => narrow.matches;
export const sheetState = (): SheetState => state;

export function setSheet(s: SheetState): void {
  if (!narrow.matches) return;
  state = s;
  panel.classList.toggle('sheet-peek', s === 'peek');
  if (s === 'peek') panel.scrollTop = 0;
  apply(heights()[s], true);
  placeMap();
}

/** True on a phone while the sheet is at its lowest. */
export function peeking(): boolean {
  return narrow.matches && state === 'peek';
}

/** Recompute heights after the content above the peek line changed. */
export function refreshSheet(): void {
  if (!narrow.matches) return;
  placeMap();
  apply(heights()[state], false);
}

/** current: the mode now in the panel. */
export function setupSheet(m: MlMap, current: () => SheetMode): void {
  map = m;
  mode = current;
  panel = document.getElementById('panel')!;
  const handle = document.getElementById('sheet-handle')!;

  const layout = () => {
    if (narrow.matches) {
      panel.classList.add('sheet');
      refreshSheet();
      setSheet(state);
    } else {
      panel.classList.remove('sheet', 'sheet-peek');
      panel.style.height = '';
      document.documentElement.style.removeProperty('--peek');
      document.documentElement.style.removeProperty('--map-bottom');
      map.resize();
    }
  };
  narrow.addEventListener('change', layout);
  window.addEventListener('resize', () => refreshSheet());

  const cycle = () => setSheet(state === 'peek' ? 'half' : state === 'half' ? 'full' : 'peek');
  // Keyboard activation: a click that no pointer made.
  handle.addEventListener('click', (e) => { if (e.detail === 0) cycle(); });

  // Drag the handle; a short tap cycles peek → half → full → peek.
  let startY = 0, startH = 0, moved = false;
  handle.addEventListener('pointerdown', (e) => {
    if (!narrow.matches) return;
    startY = e.clientY; startH = panel.getBoundingClientRect().height; moved = false;
    handle.setPointerCapture(e.pointerId);
    panel.style.transition = 'none';
  });
  handle.addEventListener('pointermove', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const dy = startY - e.clientY;
    if (Math.abs(dy) > 4) moved = true;
    if (moved) panel.classList.remove('sheet-peek'); // dragging up needs what peek hides
    const h = heights();
    panel.style.height = `${Math.max(h.peek, Math.min(h.full, startH + dy))}px`;
  });
  handle.addEventListener('pointerup', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    if (!moved) { cycle(); return; }
    // Snap to the nearest resting height, leaning toward the drag direction.
    const now = panel.getBoundingClientRect().height, h = heights();
    const up = now > startH;
    const order: SheetState[] = ['peek', 'half', 'full'];
    let best: SheetState = state, bestD = Infinity;
    for (const s of order) {
      const d = Math.abs(h[s] - now) - (up === (h[s] > startH) ? 40 : 0);
      if (d < bestD) { bestD = d; best = s; }
    }
    setSheet(best);
  });

  // Anything above the peek line that appears or changes size (the update line, an
  // error, progress, the date picker) moves the line: keep the peek height in step.
  let queued = false;
  const ro = new ResizeObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; refreshSheet(); });
  });
  for (const el of panel.querySelectorAll('[data-above-peek]')) ro.observe(el);

  layout();
}
