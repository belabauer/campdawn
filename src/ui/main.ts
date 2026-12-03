import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { Map as MlMap, Marker, NavigationControl, ScaleControl } from 'maplibre-gl';
import sources from '../../config/sources.json' with { type: 'json' };
import { HorizonClient, type HorizonResult } from '../engine/client.ts';
import { flatDay, sunPath, terrainDay, type DayResult } from '../engine/crossings.ts';
import { sunPosition } from '../engine/sun.ts';
import {
  addDays, formatTime, isoDate, localDayRange, parseIsoDate, timeZoneAt, todayIn, type LocalDate,
} from '../engine/time.ts';
import { renderHorizonChart, renderStrip } from './chart.ts';

const EYE_HEIGHT = 1.7;
const hour12 = false;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

interface Point { lat: number; lon: number; source: 'map' | 'gps' | 'link' | 'typed'; accuracy?: number }

const state: {
  point: Point | null;
  tz: string;
  /** null = follow "today" in the point's time zone. */
  date: LocalDate | null;
  result: HorizonResult | null;
} = { point: null, tz: 'UTC', date: null, result: null };

const client = new HorizonClient();

// ---------- Map ----------
const saved = readHash() ?? readSaved();
const map = new MlMap({
  container: 'map',
  style: {
    version: 8,
    sources: {
      topo: {
        type: 'raster',
        tiles: [sources.topo.tiles],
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
  marker.setLngLat([p.lon, p.lat]).addTo(map);
  ($('coord') as HTMLInputElement).value = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
  writeHash();
  try { localStorage.setItem('terrain-sun:last', JSON.stringify({ lat: p.lat, lon: p.lon })); } catch { /* storage unavailable */ }
  showError(null);
  showProgress('Loading elevation…');
  try {
    state.result = await client.query(p.lat, p.lon, EYE_HEIGHT, (m) => showProgress(m));
    showProgress(null);
    render();
  } catch (err) {
    if (err instanceof Error && err.message === 'superseded') return;
    showProgress(null);
    showError(`Could not compute the horizon: ${err instanceof Error ? err.message : err}`);
  }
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
  const r = state.result, p = state.point;
  $('empty').hidden = !!r;
  $('result').hidden = !r;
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
  $('status').textContent =
    `${src} · ${state.tz} · Elevation: USGS 3DEP online (${tiers}) · data ${(r.dataMs / 1000).toFixed(1)} s, horizon ${Math.round(r.horizonMs)} ms, sun ${Math.round(crossMs)} ms`;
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
    const v = JSON.parse(localStorage.getItem('terrain-sun:last') ?? 'null');
    return v && Number.isFinite(v.lat) && Number.isFinite(v.lon) ? v : null;
  } catch { return null; }
}
function writeHash() {
  if (!state.point) return;
  const h = `#${state.point.lat.toFixed(5)},${state.point.lon.toFixed(5)}${state.date ? ',' + isoDate(state.date) : ''}`;
  if (location.hash !== h) history.replaceState(null, '', h);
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
