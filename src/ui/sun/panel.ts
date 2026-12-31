/**
 * Sun mode: the pin, sun times and horizon chart for it, and the sun overlay.
 */
import { Marker, type LngLat, type Map as MlMap } from 'maplibre-gl';
import { EngineClient, type HorizonResult, type OverlayResult } from '../../engine/client.ts';
import { flatDay, sunPath, terrainDay, type DayResult } from '../../engine/crossings.ts';
import { sunPosition } from '../../engine/sun.ts';
import {
  addDays, formatTime, isoDate, localDayRange, localTime, parseIsoDate, timeZoneAt, todayIn, type LocalDate,
} from '../../engine/time.ts';
import { $, readPref, writePref } from '../dom.ts';
import { M_PER_MILE } from '../../engine/geo.ts';
import { distance, feet } from '../units.ts';
import type { AppMode, Fix } from '../mode.ts';
import { showError, showProgress } from '../notices.ts';
import { peeking, refreshSheet, setSheet } from '../sheet.ts';
import { renderHorizonChart, renderStrip } from './chart.ts';
import { addOverlayChip, closeTapBubble, LegendBar, showTapBubble } from './controls.ts';
import { colourise, fmtDur, hideOnMap, N_BANDS, showOnMap, STEPS_MIN, type Colourised, type OverlayMode } from './sun-layer.ts';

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

interface Point { lat: number; lon: number; source: 'map' | 'gps' | 'link' | 'typed' | 'example' | 'spot'; accuracy?: number }

/** Sun times for a campsite spot, ready to show. */
export type MorningAnswer =
  /** Whether each spot checked, in the order given, has direct sun in time. */
  | { kind: 'done'; passes: boolean[]; day: string }
  | { kind: 'error'; message: string }
  | { kind: 'superseded' };

export interface SpotSun {
  /** "today", "tomorrow" or the date picked in Sun mode. */
  day: string;
  /** "Sunrise 10:39 · sunset 16:01" behind the terrain, or why there is none. */
  times: string;
  /** The flat-horizon times beside it, or why only those are known. */
  note: string;
}

/** First visit: Yosemite Valley near Yosemite Lodge, where terrain delays winter sunrise by hours. */
export const EXAMPLE = { lat: 37.7456, lon: -119.5936 };

/** Where a link or the last visit left the pin; null on a first visit. */
export function savedSunView(): { lat: number; lon: number } | null {
  return readHash() ?? readSaved();
}

export function createSunMode(map: MlMap, client: EngineClient) {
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
    flatReason: 'coverage' | 'network';
  } = {
    point: null, tz: 'UTC', date: null, result: null, flatOnly: false, flatReason: 'coverage',
    overlayMode: readPref('overlayMode', 'off') as OverlayMode,
    overlay: null, overlayKey: null, coloured: null,
  };
  let loading = false;
  /** The date "Today" meant when the panel was last drawn. */
  let shownToday = '';
  /** Times already worked out, by spot and date, so a campsite list can show them. */
  const spotTimes = new Map<string, SpotSun>();
  let lastError = '';

  const firstVisit = !savedSunView();
  let active = false;

  const markerEl = document.createElement('div');
  markerEl.className = 'pin';
  const marker = new Marker({ element: markerEl });

  // ---------- Map controls ----------
  const ovMode = addOverlayChip(map, state.overlayMode, (m) => {
    state.overlayMode = m;
    writePref('overlayMode', m);
    closeTapBubble();
    updateOverlay();
  });
  const legendBar = new LegendBar();
  const ovBand = $<HTMLInputElement>('ov-band');
  const ovBandAuto = $<HTMLButtonElement>('ov-band-auto');
  ovBand.max = String(STEPS_MIN.length - 1);
  ovBand.addEventListener('input', () => { bandManual = STEPS_MIN[Number(ovBand.value)]; updateOverlay(); });
  ovBandAuto.addEventListener('click', () => { bandManual = null; updateOverlay(); });

  // ---------- Controls ----------
  $('date-chip').addEventListener('click', () => {
    const pick = $('date-pick');
    pick.hidden = !pick.hidden;
    $('date-chip').setAttribute('aria-expanded', String(!pick.hidden));
    refreshSheet();
  });
  const closeDatePick = () => { $('date-pick').hidden = true; $('date-chip').setAttribute('aria-expanded', 'false'); };

  for (const b of document.querySelectorAll<HTMLButtonElement>('.chip[data-day]')) {
    b.addEventListener('click', () => {
      const n = Number(b.dataset.day);
      state.date = n === 0 ? null : addDays(todayIn(state.tz), n);
      closeDatePick();
      render();
    });
  }
  $('date').addEventListener('change', (e) => {
    const d = parseIsoDate((e.target as HTMLInputElement).value);
    if (d) { state.date = isoDate(d) === isoDate(todayIn(state.tz)) ? null : d; closeDatePick(); render(); }
  });

  // Tapping the times while the phone sheet is at its lowest opens the details.
  $('result').addEventListener('click', () => { if (peeking()) setSheet('half'); });

  // ---------- Flow ----------
  /** The latest point query, finished or not. */
  let latestQuery: Promise<void> = Promise.resolve();
  function setPoint(p: Point, onProgress?: (message: string) => void): Promise<void> {
    return (latestQuery = queryPoint(p, onProgress));
  }

  async function queryPoint(p: Point, onProgress?: (message: string) => void) {
    lastError = '';
    state.point = p;
    state.tz = timeZoneAt(p.lat, p.lon);
    state.result = null;
    state.flatOnly = false;
    // Around a campsite's number the pin is a ring, so both can be read.
    markerEl.classList.toggle('ring', p.source === 'spot');
    marker.setLngLat([p.lon, p.lat]).addTo(map);
    closeTapBubble();
    writeHash();
    try { localStorage.setItem('campdawn:last', JSON.stringify({ lat: p.lat, lon: p.lon })); } catch { /* storage unavailable */ }
    if (active) {
      showError(null);
      showProgress('Loading elevation…');
    }
    loading = true;
    const horizonDone = client.horizon(p.lat, p.lon, EYE_HEIGHT, (m) => { if (active) showProgress(m); onProgress?.(m); });
    updateOverlay();
    try {
      state.result = await horizonDone;
      loading = false;
      if (active) showProgress(null);
      render();
    } catch (err) {
      if (err instanceof Error && err.message === 'superseded') return;
      loading = false;
      if (active) showProgress(null);
      if (err instanceof Error && err.message.startsWith('No elevation data')) {
        state.flatOnly = true;
        state.flatReason = err.message.includes('download failed') ? 'network' : 'coverage';
        render();
        return;
      }
      lastError = `Could not compute the horizon: ${err instanceof Error ? err.message : err}`;
      if (active) showError(lastError);
    }
  }

  /** Recompute or recolour the overlay for the current point, date and mode. */
  async function updateOverlay() {
    const p = state.point;
    const status = $('ov-status');
    ovMode.value = state.overlayMode;
    if (state.overlayMode === 'off' || !p) {
      hideOnMap(map);
      legendBar.show(null);
      $('ov-note').textContent = '';
      $('ov-settings').hidden = state.overlayMode === 'off';
      status.textContent = state.overlayMode !== 'off' ? 'Pick a spot on the map first.' : '';
      state.coloured = null;
      return;
    }
    const date = currentDate();
    const key = overlayKeyNow()!;
    const [s, e] = localDayRange(date, state.tz);
    if (state.overlay?.key !== key) {
      if (state.overlayKey === key) return; // already computing this one
      state.overlayKey = key;
      status.textContent = 'Computing sun overlay…';
      try {
        const result = await client.overlay(p.lat, p.lon, s, e, { eyeHeight: EYE_HEIGHT, ...OVERLAY }, (m) => { status.textContent = m; });
        // The pin or date may have changed while this ran (and a cached overlay been drawn).
        if (overlayKeyNow() !== key) return;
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
    $('ov-settings').hidden = false;
    $('ov-band-row').hidden = !banded;
    $('ov-band-note').hidden = !banded;
    if (banded) {
      ovBand.value = String(Math.max(0, STEPS_MIN.indexOf(col.step)));
      $('ov-band-text').textContent = `${fmtDur(col.step)} bands, up to ${fmtDur(N_BANDS * col.step)}+${bandManual === null ? ' (auto)' : ''}`;
      ovBandAuto.hidden = bandManual === null;
      if (bandManual !== null) ovBandAuto.textContent = `auto: ${fmtDur(col.autoStep)}`;
    }
    state.coloured = col;
    const draw = () => showOnMap(map, result.overlay, col.canvas, OVERLAY_OPACITY);
    if (map.isStyleLoaded()) draw(); else map.once('load', draw);
    const mi = ((OVERLAY.displayHalfKm * 2000) / M_PER_MILE).toFixed(1);
    status.textContent = `${mi} × ${mi} mi around the pin · ${feet(result.cellM)} cells · ${(result.computeMs / 1000).toFixed(1)} s`;
    legendBar.show(col);
    $('ov-note').textContent = col.legend.note ?? '';
  }

  function overlayKeyNow(): string | null {
    const p = state.point;
    return p ? `${p.lat.toFixed(5)},${p.lon.toFixed(5)},${isoDate(currentDate())}` : null;
  }

  function currentDate(): LocalDate {
    return state.date ?? todayIn(state.tz);
  }

  function render() {
    const date = currentDate();
    const today = todayIn(state.tz);
    shownToday = isoDate(today);
    ($('date') as HTMLInputElement).value = isoDate(date);
    const dl = dateLabel(date, today);
    const short = new Date(Date.UTC(date.year, date.month - 1, date.day)).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric' });
    $('date-chip').textContent = dl === 'today' || dl === 'tomorrow' ? `${dl[0].toUpperCase()}${dl.slice(1)}, ${short}` : dl;
    for (const b of document.querySelectorAll<HTMLButtonElement>('.chip[data-day]')) {
      b.classList.toggle('active', isoDate(addDays(today, Number(b.dataset.day))) === isoDate(date));
    }
    writeHash();
    updateOverlay();
    const r = state.result, p = state.point;
    const flatOnly = !r && state.flatOnly && !!p;
    $('empty').hidden = !!r || flatOnly;
    $('result').hidden = !r && !flatOnly;
    $('details').hidden = !r && !flatOnly;
    $('terrain-only').hidden = flatOnly;
    requestAnimationFrame(refreshSheet);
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
    spotTimes.set(timesKey(p, date), describeTimes(terr, flat, date, today, state.tz));

    const fmt = (t: number) => formatTime(t, state.tz, hour12);
    $('place').textContent = `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)} · ground ${feet(h.groundElevation)} · ${dateLabel(date, today)}`;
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

    const src = p.source === 'gps' ? `GPS ±${feet(p.accuracy ?? 0)}` : p.source === 'map' ? 'Map point' : p.source === 'typed' ? 'Typed coordinates' : p.source === 'spot' ? 'Campsite spot' : p.source === 'example' ? 'Example: Yosemite Valley' : 'Link';
    const tiers = r.tiers.map((t) => `${t.name} ${feet(t.cellM)}${t.fromCache ? ' (cached)' : ''}`).join(', ');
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
    const why = !navigator.onLine
      ? 'No elevation for this spot: you are offline and no downloaded area covers it.'
      : state.flatReason === 'network'
        ? 'The elevation for this spot could not be downloaded (weak or no connection). Tap the spot again to retry.'
        : 'No USGS elevation for this spot (outside coverage, e.g. at sea or abroad).';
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

  const timesKey = (at: { lat: number; lon: number }, date: LocalDate) => `${at.lat.toFixed(5)},${at.lon.toFixed(5)},${isoDate(date)}`;

  function describeTimes(terr: DayResult, flat: DayResult, date: LocalDate, today: LocalDate, tz: string): SpotSun {
    const fmt = (t: number | null) => (t === null ? '—' : formatTime(t, tz, hour12));
    const times = terr.state === 'none' ? 'No direct sun all day'
      : terr.state === 'allDay' ? 'Direct sun all day'
      : `Sunrise ${fmt(terr.sunrise)} · sunset ${fmt(terr.sunset)}${terr.windows.length > 1 ? ' (with gaps)' : ''}`;
    return { day: dateLabel(date, today), times, note: `Flat horizon ${fmt(flat.sunrise)} · ${fmt(flat.sunset)}` };
  }

  /** What is already known about a spot on the date Sun mode shows. */
  function knownAt(lat: number, lon: number): SpotSun | null {
    const today = todayIn(timeZoneAt(lat, lon));
    const date = state.date ?? today;
    const known = spotTimes.get(timesKey({ lat, lon }, date));
    // Worked out now: what was "tomorrow" when computed may be "today".
    return known ? { ...known, day: dateLabel(date, today) } : null;
  }

  function renderHints(terr: DayResult, p: Point) {
    const h = state.result!.horizon;
    const items: string[] = [];
    for (const [t, name] of [[terr.sunrise, 'sunrise'], [terr.sunset, 'sunset']] as const) {
      if (t === null) continue;
      const az = sunPosition(t, p.lat, p.lon).azimuth;
      const d = h.distAt(az);
      if (d < 300) items.push(`Low confidence at ${name}: the skyline there is only ${distance(d)} away. Trees, rocks and small ridges close by are not in the elevation model.`);
    }
    if (Math.abs(p.lat) > 55) items.push('High latitude: the sun crosses the horizon at a shallow angle, so small skyline errors shift times by several minutes.');
    if (h.missingFraction > 0.01) items.push(`${(h.missingFraction * 100).toFixed(0)}% of elevation samples were missing (outside USGS coverage) and treated as sea level.`);
    items.push('Bare-earth elevation: forest on the skyline makes the real sun arrive later and leave earlier.');
    $('hints').replaceChildren(...items.map((t) => { const li = document.createElement('li'); li.textContent = t; return li; }));
  }

  function hm(min: number) {
    const h = Math.floor(min / 60), m = Math.round(min % 60);
    return h ? `${h} h ${m} min` : `${m} min`;
  }
  function dateLabel(d: LocalDate, today: LocalDate) {
    if (isoDate(d) === isoDate(today)) return 'today';
    if (isoDate(d) === isoDate(addDays(today, 1))) return 'tomorrow';
    return new Date(Date.UTC(d.year, d.month - 1, d.day)).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }
  function writeHash() {
    if (!active || !state.point) return;
    const h = `#${state.point.lat.toFixed(5)},${state.point.lon.toFixed(5)}${state.date ? ',' + isoDate(state.date) : ''}`;
    if (location.hash !== h) history.replaceState(null, '', h);
  }

  // ---------- What the shell calls ----------
  return {
    peekHeight: () => $('peek-end').offsetTop + 4,
    mapAboveSheet: false,
    words: { button: 'Download area around the pin', nowhere: 'Pick a spot on the map first.' },
    // The pin, overlay and legend stay on the map in both modes; only the panel is Sun mode's own.
    enter() {
      active = true;
      if (!state.point) {
        history.replaceState(null, '', location.pathname + location.search);
        return render();
      }
      if (loading) { showProgress('Loading elevation…'); writeHash(); updateOverlay(); }
      else render();
    },
    leave() {
      active = false;
      closeTapBubble();
    },
    /** Sun times at a campsite spot, moving the pin there. A string says what went wrong; null, that another spot replaced this one. */
    async sunAt(lat: number, lon: number, onProgress: (message: string) => void): Promise<SpotSun | string | null> {
      const spot: Point = { lat, lon, source: 'spot' };
      void setPoint(spot, onProgress);
      // A downloaded area arriving queries the same spot again: wait for that answer instead.
      let query;
      do { query = latestQuery; await query; } while (query !== latestQuery && state.point === spot);
      if (state.point !== spot) return null;
      if (state.result) return knownAt(lat, lon);
      if (!state.flatOnly) return lastError || 'Could not work out the sun here.';
      const date = currentDate();
      const [s, e] = localDayRange(date, state.tz);
      const flat = flatDay(s, e, lat, lon);
      return { ...describeTimes(flat, flat, date, todayIn(state.tz), state.tz), note: 'Flat horizon only: terrain not known here' };
    },
    knownAt,
    addColorKey: () => legendBar.addTo(map),
    stopMorning: () => client.stopMorning(),
    /** The date in use, as yyyy-mm-dd: today where the spot is, unless one was picked. */
    dateAt: (lat: number, lon: number) => isoDate(state.date ?? todayIn(timeZoneAt(lat, lon))),
    setDate(iso: string, lat: number, lon: number) {
      const date = parseIsoDate(iso);
      if (!date) return;
      state.date = isoDate(date) === isoDate(todayIn(timeZoneAt(lat, lon))) ? null : date;
      if (state.point) render();
    },
    /** Which of these spots have direct sun by a clock time, working down the list. */
    async morning(
      area: { lat: number; lon: number; halfKm: number }, spots: { lat: number; lon: number }[],
      minutes: number, onProgress: (message: string) => void,
    ): Promise<MorningAnswer> {
      const tz = timeZoneAt(area.lat, area.lon);
      const today = todayIn(tz);
      const date = state.date ?? today;
      const [start, end] = localDayRange(date, tz);
      const rule = { start, end, by: localTime(date, minutes, tz), eyeHeight: EYE_HEIGHT, want: 20, tries: 100 };
      try {
        const checked = await client.morning(area, spots.map((s) => ({ lat: s.lat, lon: s.lon })), rule, onProgress);
        for (const c of checked) spotTimes.set(timesKey(c, date), describeTimes(c.day, flatDay(start, end, c.lat, c.lon), date, today, tz));
        return { kind: 'done', passes: checked.map((c) => c.passes), day: dateLabel(date, today) };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return message === 'superseded' ? { kind: 'superseded' } : { kind: 'error', message };
      }
    },
    /** Put the pin on a campsite spot, unless it is there already. */
    pinSpot(lat: number, lon: number) {
      if (state.point?.lat !== lat || state.point.lon !== lon || (!state.result && !loading)) setPoint({ lat, lon, source: 'spot' });
    },
    /** A tap on the map outside Sun mode: the overlay's value there, if one is drawn. */
    tapValue(at: LngLat) {
      const d = state.overlayMode !== 'off' ? state.coloured?.describe(at.lat, at.lng) : null;
      if (d) showTapBubble(map, at, d.charAt(0).toUpperCase() + d.slice(1), () => setPoint({ lat: at.lat, lon: at.lng, source: 'map' }));
    },
    // Mouse: the overlay value under the cursor.
    hover(at: LngLat) {
      const d = state.overlayMode !== 'off' ? state.coloured?.describe(at.lat, at.lng) : null;
      legendBar.setHover(d ? `Here: ${d}` : '');
    },
    // Tap or click: with the overlay on, a bubble with the value there and "Move pin here";
    // with it off, the pin moves straight away.
    click(at: LngLat) {
      const move = () => setPoint({ lat: at.lat, lon: at.lng, source: 'map' });
      const d = state.overlayMode !== 'off' ? state.coloured?.describe(at.lat, at.lng) : null;
      if (d) showTapBubble(map, at, d.charAt(0).toUpperCase() + d.slice(1), move);
      else move();
    },
    located(fix: Fix) { setPoint({ ...fix, source: 'gps' }); },
    downloadTarget: () => state.point,
    goTo(lat: number, lon: number) { setPoint({ lat, lon, source: 'map' }); },
    areasChanged() { if (state.point && (state.flatOnly || !state.result?.area)) setPoint(state.point); },
    // "Today" is worked out when drawing; a resumed app may have been asleep past midnight.
    resume() {
      if (state.date !== null || !state.point) return;
      if (isoDate(todayIn(state.tz)) === shownToday) return;
      render();
      updateOverlay();
    },
    /** Opening in this mode, or following a link to it: the linked spot, or the example on a first visit. */
    start() {
      active = true;
      const fromLink = readHash();
      if (fromLink) {
        state.tz = timeZoneAt(fromLink.lat, fromLink.lon);
        state.date = fromLink.date ? parseIsoDate(fromLink.date) : null;
        setPoint({ lat: fromLink.lat, lon: fromLink.lon, source: 'link' });
      } else if (firstVisit) {
        setPoint({ ...EXAMPLE, source: 'example' });
      } else {
        render();
      }
    },
  } satisfies AppMode & Record<string, unknown>;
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
