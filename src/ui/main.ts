import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { Map as MlMap, Marker, NavigationControl, ScaleControl, setWorkerUrl } from 'maplibre-gl';
// MapLibre looks for its worker next to its own module, which the production build does not copy: ship it as a file.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import sources from '../../config/sources.json' with { type: 'json' };
import { EngineClient, type HorizonResult, type OverlayResult } from '../engine/client.ts';
import { flatDay, sunPath, terrainDay, type DayResult } from '../engine/crossings.ts';
import { sunPosition } from '../engine/sun.ts';
import {
  addDays, formatTime, isoDate, localDayRange, parseIsoDate, timeZoneAt, todayIn, type LocalDate,
} from '../engine/time.ts';
import { renderHorizonChart, renderStrip } from './chart.ts';
import { registerTopoProtocol, TOPO_TILES } from './tiles.ts';
import { setupOffline, refreshAreas } from './offline.ts';
import { colourise, fmtDur, hideOnMap, MODE_LABELS, N_BANDS, showOnMap, STEPS_MIN, type Colourised, type OverlayMode } from './sun-layer.ts';

const EYE_HEIGHT = 1.7;
const hour12 = false;
/** Overlay: shown area around the point, swept area (for shadows from outside it), time step. */
const OVERLAY = { displayHalfKm: 3, sweepHalfKm: 10, stepMin: 2 };
/** Fixed overlay opacity: enough colour to read the bands, enough topo to see the terrain. */
const OVERLAY_OPACITY = 0.55;
/** Band width already used per pin and mode; only ever grows, so colours stay comparable across dates. */
const bandSteps = new Map<string, number>();
/** Band width the user picked with the slider (minutes), or null for auto. Kept across pins and dates. */
let bandManual: number | null = null;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

interface Point { lat: number; lon: number; source: 'map' | 'gps' | 'link' | 'typed'; accuracy?: number }

const state: {
  point: Point | null;
  tz: string;
  /** null = follow "today" in the point's time zone. */
  date: LocalDate | null;
  result: HorizonResult | null;
  overlayMode: OverlayMode;
  overlay: { key: string; result: OverlayResult } | null;
  overlayKey: string | null;
  coloured: Colourised | null;
  /** Offline with no elevation here: show flat-horizon times only. */
  flatOnly: boolean;
} = {
  point: null, tz: 'UTC', date: null, result: null, flatOnly: false,
  overlayMode: readPref('overlayMode', 'off') as OverlayMode,
  overlay: null, overlayKey: null, coloured: null,
};

const client = new EngineClient();

// ---------- Map ----------
setWorkerUrl(maplibreWorkerUrl);
registerTopoProtocol();
const saved = readHash() ?? readSaved();
const map = new MlMap({
  container: 'map',
  style: {
    version: 8,
    sources: {
      topo: {
        type: 'raster',
        tiles: [TOPO_TILES],
        tileSize: 256,
        maxzoom: sources.topo.maxzoom,
        attribution: sources.topo.attribution,
      },
    },
    layers: [{ id: 'topo', type: 'raster', source: 'topo' }],
  },
  center: saved ? [saved.lon, saved.lat] : [-98.5, 39.5],
  zoom: saved ? 12 : 3.5,
  attributionControl: { compact: true },
});
map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');

const markerEl = document.createElement('div');
markerEl.className = 'pin';
const marker = new Marker({ element: markerEl });

map.on('click', (e) => setPoint({ lat: e.lngLat.lat, lon: e.lngLat.lng, source: 'map' }));

// ---------- Sun overlay control (map toolbar) ----------
const ovBox = document.createElement('div');
ovBox.className = 'maplibregl-ctrl overlay-ctrl';
ovBox.innerHTML = `
  <div class="ov-row">
    <label for="ov-mode">Sun overlay</label>
    <select id="ov-mode">
      <option value="off">Off</option>
      ${Object.entries(MODE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
    </select>
  </div>
  <div class="ov-body">
    <div class="ov-row" id="ov-band-row">
      <label for="ov-band">Bands</label>
      <input id="ov-band" type="range" min="0" max="${STEPS_MIN.length - 1}" step="1" aria-describedby="ov-band-text">
    </div>
    <div class="ov-band-note"><span id="ov-band-text"></span> <button id="ov-band-auto" type="button" class="linkish" hidden>auto</button></div>
    <div id="ov-status" class="ov-status"></div>
    <div id="ov-legend" class="ov-legend"></div>
    <div id="ov-hover" class="ov-hover"></div>
  </div>`;
map.addControl({ onAdd: () => ovBox, onRemove: () => ovBox.remove() }, 'top-left');
const ovMode = ovBox.querySelector<HTMLSelectElement>('#ov-mode')!;
const ovBand = ovBox.querySelector<HTMLInputElement>('#ov-band')!;
const ovBandAuto = ovBox.querySelector<HTMLButtonElement>('#ov-band-auto')!;
ovMode.value = state.overlayMode;
ovBand.addEventListener('input', () => { bandManual = STEPS_MIN[Number(ovBand.value)]; updateOverlay(); });
ovBandAuto.addEventListener('click', () => { bandManual = null; updateOverlay(); });
ovBox.classList.toggle('off', state.overlayMode === 'off');
for (const ev of ['click', 'dblclick', 'mousedown', 'touchstart', 'wheel']) ovBox.addEventListener(ev, (e) => e.stopPropagation());

ovMode.addEventListener('change', () => {
  state.overlayMode = ovMode.value as OverlayMode;
  writePref('overlayMode', state.overlayMode);
  ovBox.classList.toggle('off', state.overlayMode === 'off');
  updateOverlay();
});
map.on('mousemove', (e) => {
  const d = state.overlayMode !== 'off' ? state.coloured?.describe(e.lngLat.lat, e.lngLat.lng) : null;
  $('ov-hover').textContent = d ? `Here: ${d}` : '';
});

// ---------- Controls ----------
$('locate').addEventListener('click', () => {
  if (!('geolocation' in navigator)) return showError('This browser has no location service.');
  showProgress('Getting your location…');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const p: Point = { lat: pos.coords.latitude, lon: pos.coords.longitude, source: 'gps', accuracy: pos.coords.accuracy };
      map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 13) });
      setPoint(p);
    },
    (err) => { showProgress(null); showError(`Location unavailable: ${err.message}`); },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 },
  );
});

$('coord-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const m = /(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/.exec(($('coord') as HTMLInputElement).value);
  if (!m) return showError('Enter coordinates as "lat, lon", e.g. 37.7459, -119.5936');
  const lat = Number(m[1]), lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return showError('Coordinates out of range.');
  map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 13) });
  setPoint({ lat, lon, source: 'typed' });
});

for (const b of document.querySelectorAll<HTMLButtonElement>('.chip[data-day]')) {
  b.addEventListener('click', () => {
    const n = Number(b.dataset.day);
    state.date = n === 0 ? null : addDays(todayIn(state.tz), n);
    render();
  });
}
$('date').addEventListener('change', (e) => {
  const d = parseIsoDate((e.target as HTMLInputElement).value);
  if (d) { state.date = isoDate(d) === isoDate(todayIn(state.tz)) ? null : d; render(); }
});

// ---------- Flow ----------
async function setPoint(p: Point) {
  state.point = p;
  state.tz = timeZoneAt(p.lat, p.lon);
  state.result = null;
  state.flatOnly = false;
  marker.setLngLat([p.lon, p.lat]).addTo(map);
  ($('coord') as HTMLInputElement).value = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
  writeHash();
  try { localStorage.setItem('campdawn:last', JSON.stringify({ lat: p.lat, lon: p.lon })); } catch { /* storage unavailable */ }
  showError(null);
  showProgress('Loading elevation…');
  const horizonDone = client.horizon(p.lat, p.lon, EYE_HEIGHT, (m) => showProgress(m));
  updateOverlay();
  try {
    state.result = await horizonDone;
    showProgress(null);
    render();
  } catch (err) {
    if (err instanceof Error && err.message === 'superseded') return;
    showProgress(null);
    if (err instanceof Error && err.message.startsWith('No elevation data')) {
      state.flatOnly = true;
      render();
      return;
    }
    showError(`Could not compute the horizon: ${err instanceof Error ? err.message : err}`);
  }
}

/** Recompute or recolour the overlay for the current point, date and mode. */
async function updateOverlay() {
  const p = state.point;
  const status = $('ov-status');
  if (state.overlayMode === 'off' || !p) {
    hideOnMap(map);
    $('ov-legend').replaceChildren();
    $('ov-hover').textContent = '';
    status.textContent = state.overlayMode !== 'off' ? 'Pick a spot on the map first.' : '';
    state.coloured = null;
    return;
  }
  const date = currentDate();
  const key = `${p.lat.toFixed(5)},${p.lon.toFixed(5)},${isoDate(date)}`;
  const [s, e] = localDayRange(date, state.tz);
  if (state.overlay?.key !== key) {
    if (state.overlayKey === key) return; // already computing this one
    state.overlayKey = key;
    status.textContent = 'Computing sun overlay…';
    try {
      const result = await client.overlay(p.lat, p.lon, s, e, { eyeHeight: EYE_HEIGHT, ...OVERLAY }, (m) => { status.textContent = m; });
      state.overlay = { key, result };
    } catch (err) {
      if (err instanceof Error && err.message === 'superseded') return;
      state.overlayKey = null;
      status.textContent = `Overlay failed: ${err instanceof Error ? err.message : err}`;
      return;
    } finally {
      if (state.overlayKey === key) state.overlayKey = null;
    }
    if ((state.overlayMode as OverlayMode) === 'off') return; // switched off while computing
  }
  const { result } = state.overlay!;
  const flat = flatDay(s, e, p.lat, p.lon);
  const mode = state.overlayMode as Exclude<OverlayMode, 'off'>;
  // The pin's own times from the point query, when it is for this same pin and date.
  const pinDay = state.result && state.result.horizon.lat === p.lat && state.result.horizon.lon === p.lon
    ? terrainDay(s, e, p.lat, p.lon, state.result.horizon) : null;
  const stepKey = `${p.lat.toFixed(5)},${p.lon.toFixed(5)}|${mode}`;
  const col = colourise({
    ov: result.overlay, mode, tz: state.tz, hour12,
    pinRise: pinDay?.sunrise ?? null, pinSet: pinDay?.sunset ?? null, pinLat: p.lat, pinLon: p.lon,
    flatRise: flat.sunrise, flatSet: flat.sunset, minStep: bandSteps.get(stepKey), fixedStep: bandManual,
  });
  bandSteps.set(stepKey, col.autoStep);
  // Band slider: shows the width in use; hidden for sun hours (hour bands).
  const banded = mode !== 'hours';
  $('ov-band-row').hidden = !banded;
  ovBox.querySelector<HTMLElement>('.ov-band-note')!.hidden = !banded;
  if (banded) {
    ovBand.value = String(Math.max(0, STEPS_MIN.indexOf(col.step)));
    $('ov-band-text').textContent = `${fmtDur(col.step)} bands, up to ${fmtDur(N_BANDS * col.step)}+${bandManual === null ? ' (auto)' : ''}`;
    ovBandAuto.hidden = bandManual === null;
    if (bandManual !== null) ovBandAuto.textContent = `auto: ${fmtDur(col.autoStep)}`;
  }
  state.coloured = col;
  $('ov-hover').textContent = '';
  const draw = () => showOnMap(map, result.overlay, col.canvas, OVERLAY_OPACITY);
  if (map.isStyleLoaded()) draw(); else map.once('load', draw);
  const km = OVERLAY.displayHalfKm * 2;
  status.textContent = `${km} × ${km} km around the pin · ${Math.round(result.cellM)} m cells · ${(result.computeMs / 1000).toFixed(1)} s`;
  renderLegend(col);
}

function renderLegend(col: Colourised) {
  const el = $('ov-legend');
  el.replaceChildren();
  const title = document.createElement('div');
  title.className = 'ov-legend-title';
  title.textContent = col.legend.title;
  el.appendChild(title);
  if (col.legend.note) {
    const note = document.createElement('div');
    note.className = 'ov-band-note ov-legend-note';
    note.textContent = col.legend.note;
    el.appendChild(note);
  }
  const rows = document.createElement('div');
  rows.className = 'ov-bands';
  for (const b of col.legend.bands) {
    const row = document.createElement('div');
    row.innerHTML = `<span class="sw" style="background:${b.color}"></span><span>${b.label}</span>`;
    rows.appendChild(row);
  }
  if (col.legend.hasNoSun) {
    const row = document.createElement('div');
    row.innerHTML = `<span class="sw hatch"></span><span>no direct sun</span>`;
    rows.appendChild(row);
  }
  el.appendChild(rows);
}

function currentDate(): LocalDate {
  return state.date ?? todayIn(state.tz);
}

function render() {
  const date = currentDate();
  const today = todayIn(state.tz);
  ($('date') as HTMLInputElement).value = isoDate(date);
  for (const b of document.querySelectorAll<HTMLButtonElement>('.chip[data-day]')) {
    b.classList.toggle('active', isoDate(addDays(today, Number(b.dataset.day))) === isoDate(date));
  }
  writeHash();
  updateOverlay();
  const r = state.result, p = state.point;
  const flatOnly = !r && state.flatOnly && !!p;
  $('empty').hidden = !!r || flatOnly;
  $('result').hidden = !r && !flatOnly;
  $('terrain-only').hidden = flatOnly;
  if (flatOnly) return renderFlatOnly(p!, date, today);
  if (!r || !p) return;

  const t0 = performance.now();
  const [s, e] = localDayRange(date, state.tz);
  const h = r.horizon;
  const terr = terrainDay(s, e, p.lat, p.lon, h);
  const flat = flatDay(s, e, p.lat, p.lon);
  const path = sunPath(s, e, p.lat, p.lon, 4, h.observerElevation);
  const solstices = [
    { label: 'Jun 21', d: { year: date.year, month: 6, day: 21 } },
    { label: 'Dec 21', d: { year: date.year, month: 12, day: 21 } },
  ].map(({ label, d }) => {
    const [a, b] = localDayRange(d, state.tz);
    return { label, path: sunPath(a, b, p.lat, p.lon, 10, h.observerElevation) };
  });
  const crossMs = performance.now() - t0;

  const fmt = (t: number) => formatTime(t, state.tz, hour12);
  $('place').textContent = `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)} · ground ${Math.round(h.groundElevation)} m · ${dateLabel(date, today)}`;
  showTime('rise', terr, flat, 'rise');
  showTime('set', terr, flat, 'set');

  renderStrip($('strip'), terr, flat, state.tz, hour12);
  const inner = terr.windows.length > 1
    ? `Sun windows: ${terr.windows.map((w) => `${w.startsBeforeDay ? '…' : fmt(w.start)}–${w.endsAfterDay ? '…' : fmt(w.end)}`).join(', ')}. `
    : '';
  const flatHours = flat.litMinutes / 60;
  $('windows').textContent = `${inner}Direct sun ${hm(terr.litMinutes)} of ${hm(flat.litMinutes)} possible${flatHours > 0 ? ` (${Math.round((terr.litMinutes / flat.litMinutes) * 100)}%)` : ''}.`;

  renderHorizonChart($('chart') as unknown as SVGSVGElement, { horizon: h, path, solstices, terrain: terr, tz: state.tz, hour12 }, $('readout'));
  renderHints(terr, p);

  const src = p.source === 'gps' ? `GPS ±${Math.round(p.accuracy ?? 0)} m` : p.source === 'map' ? 'Map point' : p.source === 'typed' ? 'Typed coordinates' : 'Link';
  const tiers = r.tiers.map((t) => `${t.name} ${Math.round(t.cellM)} m${t.fromCache ? ' (cached)' : ''}`).join(', ');
  const elev = r.area ? `offline area "${r.area}"` : 'USGS 3DEP online';
  $('status').textContent =
    `${src} · ${state.tz} · Elevation: ${elev} (${tiers}) · data ${(r.dataMs / 1000).toFixed(1)} s, horizon ${Math.round(r.horizonMs)} ms, sun ${Math.round(crossMs)} ms`;
}

/** Offline with no downloaded area here: flat-horizon times, clearly labelled. */
function renderFlatOnly(p: Point, date: LocalDate, today: LocalDate) {
  const [s, e] = localDayRange(date, state.tz);
  const flat = flatDay(s, e, p.lat, p.lon);
  const fmt = (t: number | null) => (t === null ? '—' : formatTime(t, state.tz, hour12));
  $('place').textContent = `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)} · ${dateLabel(date, today)}`;
  for (const [id, t] of [['rise', flat.sunrise], ['set', flat.sunset]] as const) {
    $(id).textContent = fmt(t);
    $(id).classList.add('muted');
    $(`${id}-sub`).textContent = 'Flat horizon only: terrain not known here';
  }
  renderStrip($('strip'), flat, flat, state.tz, hour12);
  $('windows').textContent = '';
  const why = navigator.onLine
    ? 'No USGS elevation for this spot (outside coverage, e.g. at sea or abroad).'
    : 'No elevation for this spot: you are offline and no downloaded area covers it.';
  $('hints').replaceChildren(...[
    `${why} These are textbook times for a flat horizon; in valleys the real sunrise is later and sunset earlier.`,
  ].map((t) => { const li = document.createElement('li'); li.textContent = t; return li; }));
  $('status').textContent = `${state.tz} · Elevation: none${navigator.onLine ? '' : ' (offline)'}`;
}

function showTime(id: 'rise' | 'set', terr: DayResult, flat: DayResult, kind: 'rise' | 'set') {
  const t = kind === 'rise' ? terr.sunrise : terr.sunset;
  const f = kind === 'rise' ? flat.sunrise : flat.sunset;
  const fmt = (x: number) => formatTime(x, state.tz, hour12);
  const big = $(id), sub = $(`${id}-sub`);
  big.classList.remove('muted');
  if (terr.state === 'none') {
    big.textContent = 'No sun'; big.classList.add('muted');
    sub.textContent = f !== null ? `Flat horizon ${fmt(f)} — terrain blocks the sun all day` : 'The sun stays below the horizon all day';
    return;
  }
  if (t === null) {
    big.textContent = terr.state === 'allDay' ? 'All day' : '—';
    big.classList.add('muted');
    sub.textContent = terr.state === 'allDay' ? 'Sun stays above the skyline all day' : 'No crossing on this date';
    return;
  }
  big.textContent = fmt(t);
  if (f === null) { sub.textContent = 'Flat horizon: no ' + (kind === 'rise' ? 'sunrise' : 'sunset'); return; }
  const lost = Math.round(((kind === 'rise' ? t - f : f - t)) / 60000);
  const what = lost > 0 ? `${lost} min ${kind === 'rise' ? 'later' : 'earlier'}` : lost < 0 ? `${-lost} min ${kind === 'rise' ? 'earlier' : 'later'}` : 'same';
  sub.innerHTML = `Flat horizon ${fmt(f)} · <b>${what}</b>`;
}

function renderHints(terr: DayResult, p: Point) {
  const h = state.result!.horizon;
  const items: string[] = [];
  for (const [t, name] of [[terr.sunrise, 'sunrise'], [terr.sunset, 'sunset']] as const) {
    if (t === null) continue;
    const az = sunPosition(t, p.lat, p.lon).azimuth;
    const d = h.distAt(az);
    if (d < 300) items.push(`Low confidence at ${name}: the skyline there is only ${Math.round(d)} m away. Trees, rocks and small ridges close by are not in the elevation model.`);
  }
  if (Math.abs(p.lat) > 55) items.push('High latitude: the sun crosses the horizon at a shallow angle, so small skyline errors shift times by several minutes.');
  if (h.missingFraction > 0.01) items.push(`${(h.missingFraction * 100).toFixed(0)}% of elevation samples were missing (outside USGS coverage) and treated as sea level.`);
  items.push('Bare-earth elevation: forest on the skyline makes the real sun arrive later and leave earlier.');
  $('hints').replaceChildren(...items.map((t) => { const li = document.createElement('li'); li.textContent = t; return li; }));
}

// ---------- Helpers ----------
function hm(min: number) {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}
function dateLabel(d: LocalDate, today: LocalDate) {
  if (isoDate(d) === isoDate(today)) return 'today';
  if (isoDate(d) === isoDate(addDays(today, 1))) return 'tomorrow';
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}
function showProgress(msg: string | null) {
  const el = $('progress');
  el.hidden = !msg;
  el.textContent = msg ?? '';
}
function showError(msg: string | null) {
  const el = $('error');
  el.hidden = !msg;
  el.textContent = msg ?? '';
}
function readHash(): { lat: number; lon: number; date?: string } | null {
  const m = /^#(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d{4}-\d{2}-\d{2}))?/.exec(location.hash);
  return m ? { lat: Number(m[1]), lon: Number(m[2]), date: m[3] } : null;
}
function readSaved(): { lat: number; lon: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem('campdawn:last') ?? 'null');
    return v && Number.isFinite(v.lat) && Number.isFinite(v.lon) ? v : null;
  } catch { return null; }
}
function readPref(k: string, d: string): string {
  try { return localStorage.getItem(`campdawn:${k}`) ?? d; } catch { return d; }
}
function writePref(k: string, v: string) {
  try { localStorage.setItem(`campdawn:${k}`, v); } catch { /* storage unavailable */ }
}
function writeHash() {
  if (!state.point) return;
  const h = `#${state.point.lat.toFixed(5)},${state.point.lon.toFixed(5)}${state.date ? ',' + isoDate(state.date) : ''}`;
  if (location.hash !== h) history.replaceState(null, '', h);
}

// ---------- Offline areas, app updates ----------
setupOffline({
  map, client,
  getPoint: () => state.point,
  goTo: (lat, lon) => {
    map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 12) });
    setPoint({ lat, lon, source: 'map' });
  },
  onAreasChanged: () => { if (state.point && (state.flatOnly || !state.result?.area)) setPoint(state.point); },
});
void refreshAreas();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service worker failed', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) $('update').hidden = false;
  });
}

// ---------- Start ----------
const fromLink = readHash();
if (fromLink) {
  state.tz = timeZoneAt(fromLink.lat, fromLink.lon);
  state.date = fromLink.date ? parseIsoDate(fromLink.date) : null;
  setPoint({ lat: fromLink.lat, lon: fromLink.lon, source: 'link' });
} else {
  render();
}
