/**
 * On narrow screens the panel is a bottom sheet over a full-screen map, with
 * three resting heights: peek (sun times and date), half, and full. Drag the
 * handle, or tap it, to move between them. Wide screens keep the side panel.
 */
import type { Map as MlMap } from 'maplibre-gl';

export type SheetState = 'peek' | 'half' | 'full';

const narrow = window.matchMedia('(max-width: 800px)');

let panel: HTMLElement;
let map: MlMap;
let state: SheetState = 'peek';

function heights(): Record<SheetState, number> {
  const vh = window.innerHeight;
  // Peek: everything down to the end of the date row.
  const peekEnd = document.getElementById('peek-end')!;
  const peek = Math.min(vh * 0.45, peekEnd.offsetTop + 4);
  return { peek, half: Math.max(peek, vh * 0.55), full: vh * 0.92 };
}

function apply(h: number, animate: boolean) {
  panel.style.transition = animate ? 'height 0.22s ease-out' : 'none';
  panel.style.height = `${h}px`;
}

export function setSheet(s: SheetState): void {
  if (!narrow.matches) return;
  state = s;
  panel.classList.toggle('sheet-peek', s === 'peek');
  if (s === 'peek') panel.scrollTop = 0;
  apply(heights()[s], true);
}

/** Recompute heights after the content above the peek line changed. */
export function refreshSheet(): void {
  if (!narrow.matches) return;
  const peek = heights().peek;
  document.documentElement.style.setProperty('--peek', `${Math.round(peek)}px`);
  map.resize();
  apply(heights()[state], false);
}

export function setupSheet(m: MlMap): void {
  map = m;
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
      map.resize();
    }
  };
  narrow.addEventListener('change', layout);
  window.addEventListener('resize', () => refreshSheet());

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
    const h = heights();
    panel.style.height = `${Math.max(h.peek, Math.min(h.full, startH + dy))}px`;
  });
  handle.addEventListener('pointerup', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    if (!moved) { setSheet(state === 'peek' ? 'half' : state === 'half' ? 'full' : 'peek'); return; }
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
  const peekEnd = document.getElementById('peek-end')!;
  for (const el of Array.from(panel.children)) {
    if (el === peekEnd) break;
    if (el !== handle) ro.observe(el);
  }

  // Tapping the times while peeking opens the details.
  document.getElementById('result')!.addEventListener('click', () => { if (narrow.matches && state === 'peek') setSheet('half'); });

  layout();
}
