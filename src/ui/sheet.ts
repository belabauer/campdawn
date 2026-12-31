/**
 * On narrow screens the panel is a bottom sheet over a full-screen map, with
 * four resting heights: min (only the handle), peek (what the mode needs most),
 * half, and full. Swipe the handle to step between them, or tap it to move up
 * from min and then cycle peek, half, full. Wide screens keep the side panel.
 */
import type { Map as MlMap } from 'maplibre-gl';

export type SheetState = 'min' | 'peek' | 'half' | 'full';

/** Lowest first. */
const ORDER: SheetState[] = ['min', 'peek', 'half', 'full'];
/** Room for the handle alone, above the home indicator. */
const MIN_PX = 34;
/** A swipe longer than this always moves at least one step. */
const SWIPE_PX = 30;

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
  const inset = parseFloat(getComputedStyle(panel).getPropertyValue('--safe-bottom')) || 0;
  // Where the map ends at the sheet, leave it the larger share: it is what gets searched.
  return { min: MIN_PX + inset, peek, half: Math.max(peek, vh * (mode().mapAboveSheet ? 0.45 : 0.55)), full: vh * 0.92 };
}

function apply(h: number, animate: boolean) {
  panel.style.transition = animate ? 'height 0.22s ease-out' : 'none';
  panel.style.height = `${h}px`;
}

let placedMin = false;

/** How far the map reaches down: to the minimized or peek line, or to the top of the sheet. */
function placeMap(): void {
  const h = heights();
  const root = document.documentElement.style;
  const before = map.getContainer().clientHeight;
  root.setProperty('--peek', `${Math.round(state === 'min' ? h.min : h.peek)}px`);
  // A full sheet covers the map instead of squeezing it to a sliver.
  if (mode().mapAboveSheet) root.setProperty('--map-bottom', `${Math.round(state === 'full' ? h.half : h[state])}px`);
  else root.removeProperty('--map-bottom');
  map.resize();
  // Minimizing uncovers more map below; what was on screen stays where it was.
  const grew = map.getContainer().clientHeight - before;
  if (grew && placedMin !== (state === 'min')) map.panBy([0, grew / 2], { duration: 0 });
  placedMin = state === 'min';
}

export const narrowScreen = () => narrow.matches;
export const sheetState = (): SheetState => state;

export function setSheet(s: SheetState): void {
  if (!narrow.matches) return;
  state = s;
  panel.classList.toggle('sheet-min', s === 'min');
  panel.classList.toggle('sheet-peek', s === 'peek');
  if (s === 'min' || s === 'peek') panel.scrollTop = 0;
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
      panel.classList.remove('sheet', 'sheet-min', 'sheet-peek');
      panel.style.height = '';
      document.documentElement.style.removeProperty('--peek');
      document.documentElement.style.removeProperty('--map-bottom');
      map.resize();
    }
  };
  narrow.addEventListener('change', layout);
  window.addEventListener('resize', () => refreshSheet());

  const cycle = () => setSheet(state === 'min' ? 'peek' : state === 'peek' ? 'half' : state === 'half' ? 'full' : 'peek');
  const step = (by: 1 | -1) => ORDER[Math.max(0, Math.min(ORDER.length - 1, ORDER.indexOf(state) + by))];
  // Keyboard activation: a click that no pointer made. The arrows step like a swipe.
  handle.addEventListener('click', (e) => { if (e.detail === 0) cycle(); });
  handle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    setSheet(step(e.key === 'ArrowUp' ? 1 : -1));
  });

  // Drag the handle; a short tap cycles.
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
    if (moved) panel.classList.remove('sheet-min', 'sheet-peek'); // dragging up needs what these hide
    const h = heights();
    panel.style.height = `${Math.max(h.min, Math.min(h.full, startH + dy))}px`;
  });
  // The system can take the touch over (a home gesture): settle back where the drag began.
  handle.addEventListener('pointercancel', () => setSheet(state));
  handle.addEventListener('pointerup', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    if (!moved) { cycle(); return; }
    // Snap to the nearest resting height, leaning toward the drag direction.
    const now = panel.getBoundingClientRect().height, h = heights();
    const up = now > startH;
    let best: SheetState = state, bestD = Infinity;
    for (const s of ORDER) {
      const d = Math.abs(h[s] - now) - (up === (h[s] > startH) ? 40 : 0);
      if (d < bestD) { bestD = d; best = s; }
    }
    setSheet(best === state && Math.abs(now - startH) > SWIPE_PX ? step(up ? 1 : -1) : best);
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
