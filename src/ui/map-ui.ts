/** Map controls shared by the modes: the locate, offline-areas and help buttons. */
import type { Map as MlMap } from 'maplibre-gl';

export const svg = (path: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICON = {
  locate: svg('<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2"/>'),
  areas: svg('<path d="M12 3 2 8l10 5 10-5-10-5z"/><path d="m2 16 10 5 10-5"/><path d="m2 12 10 5 10-5"/>'),
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><path d="M12 17.2v.1"/>'),
};

/** Keep taps and scrolls on a control from reaching the map. */
function isolate(el: HTMLElement) {
  for (const ev of ['click', 'dblclick', 'mousedown', 'touchstart', 'wheel', 'pointerdown']) el.addEventListener(ev, (e) => e.stopPropagation());
}

export function control(map: MlMap, el: HTMLElement, pos: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right') {
  isolate(el);
  map.addControl({ onAdd: () => el, onRemove: () => el.remove() }, pos);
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
