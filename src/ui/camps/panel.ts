/** Camps mode: filters, the search of the visible map, and the ranked spots. */
import { Marker, Popup, type Map as MlMap } from 'maplibre-gl';
import { MAIN_ROAD_MARGIN_M } from '../../engine/camps/fetch.ts';
import type { Manager } from '../../engine/camps/land.ts';
import type { Ranked, SearchResult } from '../../engine/camps/search.ts';
import type { Criterion, SearchSpec } from '../../engine/camps/spec.ts';
import type { Position } from '../../engine/camps/terrain.ts';
import type { WorkerRequest, WorkerResponse } from '../../engine/camps/worker.ts';
import { AREA_HALF_KM } from '../../engine/area.ts';
import { boxInside, boxSizeM, limitBox, M_PER_MILE, type BBox } from '../../engine/geo.ts';
import { areaForSearch, listAreas } from '../../engine/store.ts';
import { $ } from '../dom.ts';
import { campsHash } from '../link.ts';
import type { AppMode } from '../mode.ts';
import type { MorningAnswer, SpotSun } from '../sun/panel.ts';
import { narrowScreen, setSheet, sheetState } from '../sheet.ts';
import { FEET_PER_M } from '../units.ts';
import { CampsLayers } from './layers.ts';
import { addLegend } from './legend.ts';

/** How far down the ranked list the morning filter looks for its 20. */
const MORNING_TRIES = 100;
/** Largest search: the same window as a downloaded area. */
export const MAX_SEARCH_M = AREA_HALF_KM * 2000;
/** Pavement further than this is beyond the downloaded roads. */
const ROAD_REACH_MI = MAIN_ROAD_MARGIN_M / M_PER_MILE;
const VIEW_KEY = 'campdawn:camps-view';
const POSITION: Record<Position, string> = { ridge: 'Ridge', valley: 'Valley', flat: 'Flat', slope: 'Hillside' };

/** Where the map was last in Camps mode. */
export function savedCampsView(): { zoom: number; lat: number; lon: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
    return v && [v.zoom, v.lat, v.lon].every(Number.isFinite) ? v : null;
  } catch { return null; }
}

const miles = (m: number) => (m === Infinity ? `> ${ROAD_REACH_MI.toFixed(1)} mi` : `${(m / M_PER_MILE).toFixed(1)} mi`);
const drive = (m: number) => (m === Infinity ? 'no mapped route to pavement' : `${(m / M_PER_MILE).toFixed(1)} mi unpaved drive`);

/** Builds elements with text only: road names come from a public map anyone can edit. */
function el(tag: string, className: string, ...children: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function details(s: Ranked): HTMLElement[] {
  return [
    el('span', '', `${POSITION[s.position]} · ${miles(s.straightM)} from pavement`),
    el('span', 'camps-sub', `${drive(s.drivingM)} · slope ${s.slopeDeg.toFixed(0)}° · ${Math.round(s.elevationM * FEET_PER_M).toLocaleString('en-US')} ft`),
    el('span', 'camps-sub', `${s.road}${s.deadEnd ? ' (dead end)' : ''} · ${s.manager} · score ${Math.round(s.score * 100)}`),
    el('span', 'camps-sub camps-coords', `${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}`),
    ...(s.warnings.length ? [el('span', 'camps-warn', s.warnings.join(' · '))] : []),
  ];
}

/** What Camps mode asks of the sun engine about a spot. */
export interface SpotSunSource {
  /** Times already worked out, without loading anything. */
  known(lat: number, lon: number): SpotSun | null;
  /** Work them out, moving the sun pin there; see Sun mode's sunAt. */
  compute(lat: number, lon: number, onProgress: (message: string) => void): Promise<SpotSun | string | null>;
  /** Show the spot in Sun mode: horizon chart and date. */
  open(lat: number, lon: number): void;
  /** The date Sun mode is on, and changing it; the app has one date. */
  dateAt(lat: number, lon: number): string;
  setDate(iso: string, lat: number, lon: number): void;
  /** Drop the morning check and any terrain it is still loading. */
  stopMorning(): void;
  morning(
    area: { lat: number; lon: number; halfKm: number }, spots: { lat: number; lon: number }[],
    minutes: number, onProgress: (message: string) => void,
  ): Promise<MorningAnswer>;
}

function button(text: string, className: string, onClick: () => void): HTMLElement {
  const b = el('button', className, text) as HTMLButtonElement;
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/**
 * A spot's popup. Sunrise and sunset are on a button in Camps mode, as they can mean
 * several MB of elevation; in Sun mode opening a spot moves the pin there, as a tap would.
 */
function popup(s: Ranked, rank: number, sun: SpotSunSource, campsActive: () => boolean, learned: () => void): Popup {
  const link = el('a', '', 'Open in Google Maps') as HTMLAnchorElement;
  link.href = `https://www.google.com/maps/search/?api=1&query=${s.lat.toFixed(5)},${s.lon.toFixed(5)}`;
  link.target = '_blank';
  link.rel = 'noopener';
  const box = el('div', 'camps-sun');
  const p = new Popup({ offset: 14, maxWidth: '280px', className: 'camps-popup' })
    .setDOMContent(el('div', '', el('strong', '', `Spot ${rank}`), ...details(s), box, link));

  /** Redraw the sun part, and let the popup find room for its new height. */
  const put = (...nodes: HTMLElement[]) => {
    box.replaceChildren(...nodes);
    if (p.isOpen()) p.setLngLat(p.getLngLat());
  };
  const show = (t: SpotSun) => put(
    el('strong', 'camps-times', t.times),
    el('span', 'camps-sub', `${t.day[0].toUpperCase()}${t.day.slice(1)}, behind the terrain`),
    el('span', 'camps-sub', t.note),
    button('Open in Sun mode', 'linkish camps-more', () => { p.remove(); sun.open(s.lat, s.lon); }),
  );
  const ask = () => button('Sunrise and sunset', 'btn camps-ask', () => void work());
  const work = async () => {
    const line = el('span', 'camps-sub', 'Working out the sun…');
    put(line);
    const r = await sun.compute(s.lat, s.lon, (m) => { line.textContent = m; });
    if (r === null) return put(ask());
    if (typeof r === 'string') return put(el('span', 'camps-warn', r), ask());
    show(r);
    learned();
  };
  p.on('open', () => {
    const known = sun.known(s.lat, s.lon);
    if (!campsActive()) void work();
    else if (known) show(known);
    else put(ask());
  });
  return p;
}

export function createCampsMode(map: MlMap, sun: SpotSunSource): AppMode & { popupOpen(): boolean } {
  const form = $<HTMLFormElement>('camps-filters');
  const go = $<HTMLButtonElement>('camps-go');
  const status = $('camps-status');
  const list = $('camps-results');

  let active = false, entered = false, loading = false;
  let worker: Worker | null = null;
  let areaId = 0, searchId = 0;
  let area: BBox | null = null;
  /** The area whose data the worker holds. */
  let ready: BBox | null = null;
  let readyNote = '';
  let markers: Marker[] = [];
  /** The listed spots and the line in each row for its sun times. */
  let sunLines: { spot: Ranked; line: HTMLElement }[] = [];

  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const morningOn = () => field('morning').checked;
  /** Which run of the morning check is current, and the date last checked. */
  let morningRun = 0, checkedDate = '';
  const centre = (b: BBox) => ({ lat: (b.south + b.north) / 2, lon: (b.west + b.east) / 2 });

  /** The date box follows the app's one date. */
  function showDate() {
    const at = ready ? centre(ready) : { lat: map.getCenter().lat, lon: map.getCenter().lng };
    field('morningDate').value = sun.dateAt(at.lat, at.lon);
  }

  /** Show in the list whatever times are known, for the date Sun mode is on. */
  function fillSunLines() {
    for (const { spot, line } of sunLines) {
      const t = sun.known(spot.lat, spot.lon);
      line.textContent = t ? `${t.times} (${t.day})` : '';
    }
  }
  let mapLoaded = false;

  const enable = () => { go.disabled = !mapLoaded || loading; };
  const layers = new CampsLayers(map, () => { mapLoaded = true; enable(); });
  addLegend(map, (shown) => layers.showDots(shown));
  enable();

  const say = (text: string, error = false) => {
    status.textContent = text;
    status.classList.toggle('error', error);
  };

  const checked = (name: string) => [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((i) => i.value);
  const numberIn = (name: string) => {
    const v = (form.elements.namedItem(name) as HTMLInputElement).value;
    return v === '' ? undefined : Number(v);
  };

  /** The requirements shown when nothing matches use these names, in the same order as the criteria. */
  function readSpec(box: BBox): { spec: SearchSpec; labels: string[] } {
    const criteria: Criterion[] = [];
    const labels: string[] = [];
    const add = (c: Criterion, label: string) => { criteria.push(c); labels.push(label); };
    const minPaved = numberIn('minPaved'), maxDrive = numberIn('maxDrive'), maxSlope = numberIn('maxSlope');
    const terrain = checked('terrain') as Position[];
    if (minPaved) add({ kind: 'pavementDistance', measure: 'straight', minM: Math.min(minPaved, Math.floor(ROAD_REACH_MI)) * M_PER_MILE, importance: 'required' }, 'distance from pavement');
    if ((form.elements.namedItem('preferFarther') as HTMLInputElement).checked) {
      add({ kind: 'pavementDistance', measure: 'straight', importance: 'preferred' }, '');
    }
    if ((form.elements.namedItem('preferDeadEnd') as HTMLInputElement).checked) add({ kind: 'deadEnd', importance: 'preferred' }, '');
    if (maxDrive !== undefined) add({ kind: 'pavementDistance', measure: 'driving', maxM: maxDrive * M_PER_MILE, importance: 'required' }, 'unpaved driving limit');
    if (maxSlope !== undefined) {
      add({ kind: 'slope', maxDeg: maxSlope, importance: 'required' }, 'ground slope');
      add({ kind: 'slope', maxDeg: maxSlope, importance: 'preferred' }, '');
    }
    if (terrain.length) {
      add({ kind: 'terrain', anyOf: terrain, importance: 'required' }, 'terrain');
      add({ kind: 'terrain', anyOf: terrain, importance: 'preferred' }, '');
    }
    return { spec: { area: box, landManagers: checked('land') as Manager[], criteria }, labels };
  }

  function runSearch() {
    if (!morningOn()) sun.stopMorning();
    if (ready) worker?.postMessage({ type: 'search', id: ++searchId, spec: readSpec(ready).spec, limit: morningOn() ? MORNING_TRIES : 20 } satisfies WorkerRequest);
  }

  /** The worker is only started by the first search. */
  function startWorker(): Worker {
    const w = new Worker(new URL('../../engine/camps/worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WorkerResponse>) => receive(e.data);
    w.onerror = (e) => {
      console.error(e);
      e.preventDefault();
      w.terminate();
      worker = null;
      ready = null;
      loading = false;
      enable();
      say('The analysis stopped unexpectedly (the device may be low on memory). Search again.', true);
    };
    return w;
  }

  function receive(m: WorkerResponse) {
    if (m.type === 'results') {
      if (m.id === searchId) showResults(m.result, m.ms);
      return;
    }
    if (m.id !== areaId) return;
    if (m.type === 'progress') return say(m.message);
    loading = false;
    enable();
    if (m.type === 'error') return searchFailed(m.message);
    ready = area;
    layers.set('roads', m.roads);
    layers.set('land', m.land);
    const seconds = (m.timings.total / 1000).toFixed(1);
    readyNote += `\nLoaded in ${seconds} s${m.cached.length ? ` (${m.cached.join(', ')} from cache)` : ''}`;
    console.info('timings (ms)', m.timings, 'cached', m.cached);
    runSearch();
  }

  function searchFailed(message: string) {
    if (fromStored) return say(message, true);
    const why = navigator.onLine ? message : 'No network, and no downloaded area with campsite data covers this view.';
    // A weak signal reads as online: a download that covers the view can still answer.
    void startSearch(asked!, true, why);
  }

  /** The view the latest search was asked for, and whether it is reading a download. */
  let asked: BBox | null = null, fromStored = false;

  function searchView() {
    // A full sheet covers the map: come down so the status and the area can be seen.
    if (narrowScreen() && sheetState() === 'full') setSheet('half');
    $('panel').scrollTo({ top: 0, behavior: 'smooth' });
    // On phones the map ends where the sheet begins, so this is what is on screen.
    const b = map.getBounds();
    asked = { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
    void startSearch(asked, !navigator.onLine);
  }

  /**
   * Search a view. A downloaded area that holds the whole search answers it at once, signal or
   * not, as it does sun times. Otherwise it is downloaded (the 30-day cache may answer), unless
   * `useStored`: then a download holding any part of the view will do. `failed` says why
   * downloading did not work.
   */
  async function startSearch(view: BBox, useStored: boolean, failed?: string) {
    const id = ++areaId;
    ready = null;
    showResults(null);
    loading = true;
    enable();
    say('Starting…');
    const limited = limitBox(view, MAX_SEARCH_M);
    const areas = await listAreas().catch(() => []);
    if (id !== areaId) return;
    const whole = areaForSearch(areas, limited);
    const covered = !!whole && boxInside(limited, whole.area.bounds);
    const stored = covered ? whole : useStored ? areaForSearch(areas, view) : null;
    if (failed && !stored) {
      loading = false;
      enable();
      return say(failed, true);
    }

    fromStored = !!stored;
    const previous = JSON.stringify(area);
    const size = (box: BBox) => {
      const { width, height } = boxSizeM(box);
      return `${(width / M_PER_MILE).toFixed(0)} × ${(height / M_PER_MILE).toFixed(0)} mi`;
    };
    const longer = (box: BBox) => Math.max(boxSizeM(view).width / boxSizeM(box).width, boxSizeM(view).height / boxSizeM(box).height);
    if (stored) {
      area = limitBox(stored.box, MAX_SEARCH_M); // a download reaches a little past the largest search
      readyNote = `${failed ? `${failed}\n` : ''}Area ${size(area)} from the downloaded area "${stored.area.name}", saved ${new Date(stored.area.campsite!.fetched).toLocaleDateString()}`
        + (longer(area) > 1.05 ? ` (the ${covered ? 'middle of the view' : 'part of the view inside it'})` : '');
    } else {
      const round = (v: number) => Math.round(v * 1000) / 1000;
      area = { west: round(limited.west), south: round(limited.south), east: round(limited.east), north: round(limited.north) };
      readyNote = `Area ${size(area)}${longer(area) > 1.05 ? ' (the middle of the view)' : ''}`;
    }
    // The morning check of another area is no use now, nor is the terrain it is still loading.
    if (JSON.stringify(area) !== previous) sun.stopMorning();
    const { west, south, east, north } = area;
    layers.showResults();
    layers.set('area', { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[west, south], [east, south], [east, north], [west, north], [west, south]] } });
    (worker ??= startWorker()).postMessage({ type: 'prepare', id, area, stored: stored?.area.id } satisfies WorkerRequest);
  }

  function showResults(result: SearchResult | null, ms = 0) {
    morningRun++; // an older check no longer applies
    listSpots([]);
    layers.set('matches', {
      type: 'FeatureCollection',
      features: (result?.matches ?? []).map((coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates } })),
    });
    if (!result) return;

    let text = `${readyNote}\n${result.matching.toLocaleString('en-US')} of ${result.considered.toLocaleString('en-US')} roadside points on the chosen land match (${Math.round(ms)} ms).`;
    if (!result.matching && ready) {
      const worst = [...result.failures].sort((a, b) => b.count - a.count)[0];
      text += worst?.count ? `\nThe ${readSpec(ready).labels[worst.index]} requirement removed the most.` : '\nNo unpaved roads on the chosen land here.';
    }
    if (morningOn() && result.spots.length) return void checkMorningSun(result.spots, text);
    say(result.matching ? `${text} The list has the best ${result.spots.length}.` : text);
    listSpots(result.spots);
  }

  /** Narrow the ranked spots to those with direct sun in time. */
  async function checkMorningSun(spots: Ranked[], text: string) {
    const run = ++morningRun;
    const [hours, mins] = field('morningBy').value.split(':').map(Number);
    if (!ready || !Number.isFinite(hours)) return say(`${text}\nPick a time for the morning sun filter.`);
    showDate();
    checkedDate = field('morningDate').value;
    const { width, height } = boxSizeM(ready);
    const area = { ...centre(ready), halfKm: Math.ceil(Math.max(width, height) / 200) / 10 + 0.2 };
    say(`${text}\nChecking morning sun…`);
    const answer = await sun.morning(area, spots, hours * 60 + mins,
      (message) => { if (run === morningRun) say(`${text}\n${message}`); });
    if (run !== morningRun || answer.kind === 'superseded') return;
    if (answer.kind === 'error') {
      // No terrain is no reason to lose the search: list the spots, and say they are unfiltered.
      const best = spots.slice(0, 20);
      say(`${text}\nMorning sun not checked: ${answer.message}\nThe list has the best ${best.length} without it.`, true);
      return listSpots(best);
    }
    const passing = spots.filter((_, i) => answer.passes[i]);
    const by = field('morningBy').value;
    const found = passing.length
      ? `${passing.length} of ${answer.passes.length} spots checked, best first, have direct sun by ${by} (${answer.day}).`
      : `None of the best ${answer.passes.length} spots has direct sun by ${by} (${answer.day}). Try a later time.`;
    say(`${text}\n${found} Dots show every point passing the other filters.`);
    listSpots(passing);
  }

  /** Replace the numbered markers and the list. */
  function listSpots(spots: Ranked[]) {
    for (const m of markers) m.remove();
    markers = [];
    sunLines = [];
    list.replaceChildren();

    spots.forEach((s, i) => {
      const dot = el('button', 'camps-rank', String(i + 1)) as HTMLButtonElement;
      dot.type = 'button';
      dot.setAttribute('aria-label', `Spot ${i + 1}`);
      const marker = new Marker({ element: dot }).setLngLat([s.lon, s.lat]).setPopup(popup(s, i + 1, sun, () => active, fillSunLines)).addTo(map);
      markers.push(marker);

      const line = el('span', 'camps-suntimes');
      sunLines.push({ spot: s, line });
      const row = el('button', '', el('span', 'camps-rank', String(i + 1)), el('span', '', ...details(s), line)) as HTMLButtonElement;
      row.type = 'button';
      row.addEventListener('mouseenter', () => dot.classList.add('active'));
      row.addEventListener('mouseleave', () => dot.classList.remove('active'));
      row.addEventListener('click', () => {
        if (narrowScreen() && sheetState() === 'full') setSheet('half');
        for (const other of markers) if (other.getPopup()?.isOpen()) other.togglePopup();
        // A phone's map is short: put the spot below the middle so the popup above it fits.
        const down = narrowScreen() ? Math.round(map.getContainer().clientHeight * 0.3) : 0;
        map.flyTo({ center: [s.lon, s.lat], zoom: 15.5, offset: [0, down] });
        marker.togglePopup();
      });
      list.append(el('li', '', row));
    });
    fillSunLines();
  }

  go.addEventListener('click', searchView);
  let debounce = 0;
  form.addEventListener('input', (e) => {
    if ((e.target as HTMLInputElement).name === 'morningDate') {
      const at = ready ? centre(ready) : { lat: map.getCenter().lat, lon: map.getCenter().lng };
      sun.setDate((e.target as HTMLInputElement).value, at.lat, at.lon);
      fillSunLines();
    }
    clearTimeout(debounce);
    debounce = window.setTimeout(runSearch, 150);
  });
  form.addEventListener('submit', (e) => e.preventDefault());

  /** Keep the address and the remembered view in step with the map. */
  function remember() {
    if (!active) return;
    const c = map.getCenter();
    const view = { zoom: map.getZoom(), lat: c.lat, lon: c.lng };
    history.replaceState(null, '', campsHash(view));
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* storage unavailable */ }
  }
  map.on('moveend', remember);

  return {
    peekHeight() {
      // The note and filters sit above the button but are hidden at the lowest height; leave them out.
      const note = $('camps-note');
      const hidden = note.offsetParent ? form.offsetTop + form.offsetHeight + 10 - note.offsetTop : 0;
      return $('camps-peek-end').offsetTop - hidden + 4;
    },
    mapAboveSheet: true,
    words: { button: 'Download area around the middle of the map', nowhere: '' },
    popupOpen: () => markers.some((m) => m.getPopup()?.isOpen()),
    // The results stay on the map in both modes; only the panel is Camps mode's own.
    enter() {
      active = true;
      showDate();
      // The date may have been changed in Sun mode.
      if (morningOn() && ready && field('morningDate').value !== checkedDate) runSearch();
      else fillSunLines();
      remember();
      // The first time, open the sheet far enough to show the filters.
      if (!entered && narrowScreen() && sheetState() === 'peek') setSheet('half');
      entered = true;
    },
    leave() {
      active = false;
    },
    located() {},
    downloadTarget: () => { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; },
    goTo() {},
    areasChanged() {},
    // A resumed app may have slept past midnight: "today" is then another date.
    resume() {
      showDate();
      if (morningOn() && ready && field('morningDate').value !== checkedDate) runSearch();
      else fillSunLines();
    },
  };
}
