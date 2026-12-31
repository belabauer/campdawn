/**
 * Map overlay (spec, "Map overlay"): colours each cell of an area overlay in
 * bands. Sunrise and sunset are compared with the pin, so "that slope gets
 * sun 30 minutes earlier than here" reads straight off the map; band widths
 * adapt to the terrain (10 min up to 2 h) so deep valleys don't saturate.
 * Cells with no direct sun all day are hatched grey.
 */
import type { Map as MlMap, ImageSource } from 'maplibre-gl';
import type { SunOverlay } from '../../engine/overlay.ts';
import { formatTime } from '../../engine/time.ts';

export type OverlayMode = 'off' | 'rise' | 'set' | 'hours' | 'lost';

export const MODE_LABELS: Record<Exclude<OverlayMode, 'off'>, string> = {
  rise: 'Sunrise',
  set: 'Sunset',
  hours: 'Sun hours',
  lost: 'Minutes lost',
};

// Colour stops. Pin-relative modes are diverging: warm = better than the pin
// (earlier sunrise, later sunset), cool = worse, near-white = about the same.
const BETTER = ['#fde9a9', '#fbc85a', '#f59a3b', '#e8701f', '#cc4b0c', '#9c3105'];
const WORSE = ['#d5e3f0', '#a9c3e0', '#7c9bcc', '#5b73b5', '#3f4c97', '#1d2b6b'];
const SAME: [number, number, number] = [246, 245, 238];
const HOURS = ['#8a8f98', '#a9a684', '#cdbd5c', '#f0cd2e', '#ffd60a']; // grey (0 h) → yellow (max)
const LOST = ['#ffffff', '#e3d5f3', '#c0a2e3', '#9364cc', '#6a32a8', '#3b0f70']; // white (0) → purple (most lost)

function hex(c: string): [number, number, number] {
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
}
function ramp(stops: string[], t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
  const a = hex(stops[i]), b = hex(stops[i + 1]);
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

export interface LegendBand { color: string; label: string }
export interface Legend {
  title: string;
  note?: string;
  /** Short label for the middle of a diverging legend bar. */
  centre?: string;
  bands: LegendBand[];
  hasNoSun: boolean;
}

export interface Colourised {
  canvas: HTMLCanvasElement;
  legend: Legend;
  /** Band width used, minutes (hours mode: hours). */
  step: number;
  /** The width auto mode would pick. Pass back as minStep to keep the auto scale stable across dates. */
  autoStep: number;
  /** Value under a cell, formatted, for hover readouts. */
  describe(lat: number, lon: number): string | null;
}

/** Bands per side (pin-relative) or in total (absolute); the last one is open-ended. */
export const N_BANDS = 6;
/** Candidate band widths in minutes; the smallest that keeps most cells out of the last band wins. */
export const STEPS_MIN = [10, 15, 20, 30, 60, 120];
/** Share of sunlit cells near the pin that should fall below the open-ended last band. */
const COVER = 0.7;
/** Band widths are chosen from cells within this distance of the pin: campsite choice is local. */
const NEAR_PIN_M = 1000;

/** "45 min", "1 h", "1 h 30 min". */
export function fmtDur(min: number): string {
  const m = Math.round(Math.abs(min));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

function quantile(vals: number[], q: number): number {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

export interface ColouriseInput {
  ov: SunOverlay;
  mode: Exclude<OverlayMode, 'off'>;
  tz: string;
  hour12: boolean;
  /** The pin's own terrain sunrise/sunset (UTC ms) from the point query, if known. */
  pinRise: number | null;
  pinSet: number | null;
  pinLat: number;
  pinLon: number;
  /** Flat-horizon sunrise/sunset at the pin (UTC ms), for "minutes lost" and as a fallback reference. */
  flatRise: number | null;
  flatSet: number | null;
  /** Smallest band width auto mode may pick (keeps the scale stable across dates for one pin). */
  minStep?: number;
  /** Band width chosen by the user, minutes; overrides auto. Ignored for sun hours. */
  fixedStep?: number | null;
}

export function colourise(inp: ColouriseInput): Colourised {
  const { ov, mode, tz, hour12 } = inp;
  const n = ov.width * ov.height;
  const fmt = (min: number) => formatTime(ov.dayStart + min * 60000, tz, hour12);
  const toMin = (t: number | null) => (t === null ? NaN : (t - ov.dayStart) / 60000);
  const lit = (i: number) => ov.rise[i] === ov.rise[i];

  // The pin's own cell. It is the reference for sunrise/sunset, so the colours compare like with like:
  // the point query uses 10 m elevation and can see close terrain (a boulder ridge 30 m away) that the
  // overlay's ~40 m cells smooth out. Comparing cells with the point query would then paint the pin's
  // own surroundings as "much earlier/later".
  const pc = Math.floor((inp.pinLon - ov.west) / ov.dLon), pr = Math.floor((ov.north - inp.pinLat) / ov.dLat);
  const pinCell = pc >= 0 && pr >= 0 && pc < ov.width && pr < ov.height ? pr * ov.width + pc : -1;

  let ref = NaN;
  let refLabel = '';
  let note: string | undefined;
  let centre: string | undefined;
  if (mode === 'rise' || mode === 'set') {
    const fromQuery = toMin(mode === 'rise' ? inp.pinRise : inp.pinSet);
    const fromCell = pinCell >= 0 && lit(pinCell) ? (mode === 'rise' ? ov.rise[pinCell] : ov.set[pinCell]) : NaN;
    if (fromCell === fromCell) {
      ref = fromCell; refLabel = `the pin (${fmt(ref)} on this map)`; centre = `same as pin, ${fmt(ref)}`;
      if (fromQuery === fromQuery && Math.abs(fromQuery - fromCell) > 5) {
        note = `The pin itself: ${fmt(fromQuery)}. The panel uses 33 ft elevation and sees close terrain that this map's coarser cells smooth out.`;
      }
    } else if (fromQuery === fromQuery) {
      ref = fromQuery; refLabel = `the pin (${fmt(ref)})`; centre = `same as pin, ${fmt(ref)}`;
      note = 'The pin\'s map cell gets no direct sun; compared with the panel time instead.';
    } else {
      // The pin gets no direct sun: compare with the flat-horizon time instead.
      ref = toMin(mode === 'rise' ? inp.flatRise : inp.flatSet);
      refLabel = ref === ref ? `flat horizon (${fmt(ref)}) — no sun at the pin` : '';
      centre = ref === ref ? `same as flat, ${fmt(ref)}` : undefined;
    }
  }
  const flatRise = toMin(inp.flatRise), flatSet = toMin(inp.flatSet);

  // Value per cell. Pin-relative modes: positive = better than the reference.
  const value = (i: number): number => {
    if (!lit(i)) return NaN;
    switch (mode) {
      case 'rise': return ref - ov.rise[i];
      case 'set': return ov.set[i] - ref;
      case 'lost': return Math.max(0, ov.rise[i] - flatRise) + Math.max(0, flatSet - ov.set[i]);
      case 'hours': return ov.litMin[i] / 60;
    }
  };
  const vals = new Float32Array(n);
  const sample: number[] = []; // values near the pin, for choosing band widths
  const all: number[] = [];
  let hasNoSun = false;
  const cellX = ov.dLon * 111195 * Math.cos((inp.pinLat * Math.PI) / 180), cellY = ov.dLat * 111195;
  for (let i = 0; i < n; i++) {
    const v = value(i);
    vals[i] = v;
    if (!(v === v)) { hasNoSun = true; continue; }
    if (i % 3 === 0) all.push(v);
    const dx = ((i % ov.width) - pc) * cellX, dy = (Math.floor(i / ov.width) - pr) * cellY;
    if (dx * dx + dy * dy <= NEAR_PIN_M * NEAR_PIN_M) sample.push(v);
  }
  if (sample.length < 50) sample.push(...all); // pin outside the area or mostly unlit around it

  interface Band { color: [number, number, number]; label: string }
  let bands: Band[];
  let bandOf: (v: number) => number;
  let title: string;
  let step: number;
  let autoStep: number;
  const pick = (need: number) => {
    autoStep = STEPS_MIN.find((x) => x >= Math.max(need, inp.minStep ?? 0)) ?? STEPS_MIN[STEPS_MIN.length - 1];
    return inp.fixedStep ?? autoStep;
  };

  if (mode === 'rise' || mode === 'set') {
    // Diverging: "about the same" in the middle, N bands each way, the last open-ended.
    step = pick(quantile(sample.map(Math.abs), COVER) / (N_BANDS - 0.5));
    const [good, bad] = mode === 'rise' ? ['earlier', 'later'] : ['later', 'earlier'];
    const side = (k: number) => (k < N_BANDS ? `~${fmtDur(k * step)}` : `${fmtDur(N_BANDS * step)}+`);
    bands = [];
    for (let k = N_BANDS; k >= 1; k--) bands.push({ color: ramp(BETTER, (k - 1) / (N_BANDS - 1)), label: `${side(k)} ${good}` });
    bands.push({ color: SAME, label: `about the same (±${fmtDur(step / 2)})` });
    for (let k = 1; k <= N_BANDS; k++) bands.push({ color: ramp(WORSE, (k - 1) / (N_BANDS - 1)), label: `${side(k)} ${bad}` });
    bandOf = (v) => {
      const k = Math.min(N_BANDS, Math.round(Math.abs(v) / step));
      return v >= 0 ? N_BANDS - k : N_BANDS + k;
    };
    title = `${mode === 'rise' ? 'Sunrise' : 'Sunset'} vs ${refLabel}`;
  } else if (mode === 'lost') {
    step = pick(quantile(sample, COVER) / N_BANDS);
    bands = Array.from({ length: N_BANDS + 1 }, (_, k) => ({
      color: ramp(LOST, k / N_BANDS),
      label: k < N_BANDS ? `${fmtDur(k * step)}–${fmtDur((k + 1) * step)}` : `> ${fmtDur(N_BANDS * step)}`,
    }));
    bandOf = (v) => Math.min(N_BANDS, Math.floor(v / step));
    title = 'Minutes lost vs flat horizon';
  } else {
    let lo = Infinity, hi = -Infinity;
    for (const v of sample) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (lo === Infinity) { lo = 0; hi = 1; }
    step = autoStep = Math.max(hi - lo > 6 ? 1 : 0.5, inp.minStep ?? 0);
    const base = Math.floor(lo / step) * step;
    const nb = Math.max(1, Math.ceil((hi - base) / step + 1e-9));
    const h = (x: number) => (x % 1 ? x.toFixed(1) : x.toFixed(0));
    bands = Array.from({ length: nb }, (_, k) => ({
      color: ramp(HOURS, nb === 1 ? 0 : k / (nb - 1)),
      label: `${h(base + k * step)}–${h(base + (k + 1) * step)} h`,
    }));
    bandOf = (v) => Math.max(0, Math.min(nb - 1, Math.floor((v - base) / step)));
    title = 'Hours of direct sun';
  }

  const canvas = document.createElement('canvas');
  canvas.width = ov.width; canvas.height = ov.height;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(ov.width, ov.height);
  for (let r = 0; r < ov.height; r++) {
    for (let c = 0; c < ov.width; c++) {
      const i = r * ov.width + c, p = i * 4, v = vals[i];
      if (v === v) {
        const col = bands[bandOf(v)].color;
        img.data[p] = col[0]; img.data[p + 1] = col[1]; img.data[p + 2] = col[2]; img.data[p + 3] = 255;
      } else if ((r + c) % 6 < 2) {
        img.data[p] = 90; img.data[p + 1] = 94; img.data[p + 2] = 102; img.data[p + 3] = 255; // hatch
      } else {
        img.data[p] = 150; img.data[p + 1] = 154; img.data[p + 2] = 162; img.data[p + 3] = 110;
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    canvas,
    step,
    autoStep: autoStep!,
    legend: {
      title,
      note,
      centre,
      bands: bands.map((b) => ({ color: `rgb(${b.color.map(Math.round).join(',')})`, label: b.label })),
      hasNoSun,
    },
    describe(lat, lon) {
      const c = Math.floor((lon - ov.west) / ov.dLon), r = Math.floor((ov.north - lat) / ov.dLat);
      if (c < 0 || r < 0 || c >= ov.width || r >= ov.height) return null;
      const i = r * ov.width + c, v = vals[i];
      if (!(v === v)) return 'no direct sun';
      const d = Math.round(v);
      switch (mode) {
        case 'rise': return `sunrise ${fmt(ov.rise[i])} · ${d === 0 ? 'same as pin' : `${fmtDur(d)} ${d > 0 ? 'earlier' : 'later'}`}`;
        case 'set': return `sunset ${fmt(ov.set[i])} · ${d === 0 ? 'same as pin' : `${fmtDur(d)} ${d > 0 ? 'later' : 'earlier'}`}`;
        case 'lost': return `${fmtDur(v)} lost (sun ${fmt(ov.rise[i])}–${fmt(ov.set[i])})`;
        case 'hours': return `${v.toFixed(1)} h of direct sun`;
      }
    },
  };
}

const SRC = 'sun-overlay';

/** Puts the canvas on the map (below nothing, above the topo layer), or replaces it. */
export function showOnMap(map: MlMap, ov: SunOverlay, canvas: HTMLCanvasElement, opacity: number): void {
  const east = ov.west + ov.width * ov.dLon, south = ov.north - ov.height * ov.dLat;
  const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [
    [ov.west, ov.north], [east, ov.north], [east, south], [ov.west, south],
  ];
  const url = canvas.toDataURL('image/png');
  const src = map.getSource(SRC) as ImageSource | undefined;
  if (src) src.updateImage({ url, coordinates });
  else {
    map.addSource(SRC, { type: 'image', url, coordinates });
    map.addLayer({ id: SRC, type: 'raster', source: SRC, paint: { 'raster-opacity': opacity, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } }, map.getLayer('camps-land') ? 'camps-land' : undefined);
  }
  map.setLayoutProperty(SRC, 'visibility', 'visible');
}

export function hideOnMap(map: MlMap): void {
  if (map.getLayer(SRC)) map.setLayoutProperty(SRC, 'visibility', 'none');
}
