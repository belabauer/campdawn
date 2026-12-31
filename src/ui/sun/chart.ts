/** 360° horizon chart: skyline profile with the sun's path for the date drawn over it. */
import type { Horizon } from '../../engine/horizon.ts';
import type { DayResult, SunPathPoint } from '../../engine/crossings.ts';
import { formatTime } from '../../engine/time.ts';

const NS = 'http://www.w3.org/2000/svg';
const W = 720, H = 280;
const M = { l: 34, r: 10, t: 12, b: 26 };

export interface ChartInput {
  horizon: Horizon;
  path: SunPathPoint[];
  solstices: { label: string; path: SunPathPoint[] }[];
  terrain: DayResult;
  tz: string;
  hour12: boolean;
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
}

/** Split a path into runs, breaking where it wraps around north (0°/360°) or when `key` changes. */
function runs(points: SunPathPoint[], key: (p: SunPathPoint) => boolean) {
  const out: { lit: boolean; pts: SunPathPoint[] }[] = [];
  let cur: { lit: boolean; pts: SunPathPoint[] } | null = null;
  let prev: SunPathPoint | null = null;
  for (const p of points) {
    const k = key(p);
    const wrap = prev && Math.abs(p.azimuth - prev.azimuth) > 180;
    if (!cur || cur.lit !== k || wrap) {
      cur = { lit: k, pts: cur && !wrap ? [cur.pts[cur.pts.length - 1]] : [] };
      out.push(cur);
    }
    cur.pts.push(p);
    prev = p;
  }
  return out;
}

export function renderHorizonChart(svg: SVGSVGElement, input: ChartInput, readout: HTMLElement): void {
  const { horizon, path, solstices, terrain, tz, hour12 } = input;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.replaceChildren();

  let minA = Infinity, maxA = -Infinity;
  for (const a of horizon.angles) { if (a < minA) minA = a; if (a > maxA) maxA = a; }
  let maxSun = 0;
  for (const s of solstices) for (const p of s.path) maxSun = Math.max(maxSun, p.elevation);
  for (const p of path) maxSun = Math.max(maxSun, p.elevation);
  const yMin = Math.min(-2, Math.floor(minA - 1));
  const yMax = Math.min(90, Math.max(20, Math.ceil(Math.max(maxA, maxSun) / 10) * 10 + 5));

  const x = (az: number) => M.l + (az / 360) * (W - M.l - M.r);
  const y = (e: number) => M.t + ((yMax - e) / (yMax - yMin)) * (H - M.t - M.b);
  const plotBottom = H - M.b;

  // Grid and axes.
  const g = el('g', { class: 'grid' }, svg);
  for (let e = Math.ceil(yMin / 10) * 10; e <= yMax; e += 10) {
    el('line', { x1: M.l, x2: W - M.r, y1: y(e), y2: y(e), class: e === 0 ? 'zero' : '' }, g);
    el('text', { x: M.l - 6, y: y(e) + 4, 'text-anchor': 'end' }, g).textContent = `${e}°`;
  }
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'N'];
  for (let i = 0; i <= 8; i++) {
    const az = i * 45;
    el('line', { x1: x(az), x2: x(az), y1: M.t, y2: plotBottom, class: 'v' }, g);
    el('text', { x: x(az), y: H - 8, 'text-anchor': 'middle', class: i % 2 ? 'minor' : 'major' }, g).textContent = names[i];
  }

  // Solstice paths for context.
  for (const s of solstices) {
    for (const r of runs(s.path, () => true)) {
      const pts = r.pts.filter((p) => p.elevation > yMin - 5);
      if (pts.length < 2) continue;
      el('polyline', { points: pts.map((p) => `${x(p.azimuth)},${y(p.elevation)}`).join(' '), class: 'solstice' }, svg);
    }
    const top = s.path.reduce((a, b) => (b.elevation > a.elevation ? b : a));
    if (top.elevation > yMin) el('text', { x: x(top.azimuth), y: y(top.elevation) - 4, 'text-anchor': 'middle', class: 'sol-label' }, svg).textContent = s.label;
  }

  // Skyline.
  const n = horizon.angles.length;
  let d = `M ${x(0)} ${plotBottom}`;
  for (let i = 0; i <= n; i++) d += ` L ${x(i * horizon.azStep)} ${y(horizon.angles[i % n])}`;
  d += ` L ${x(360)} ${plotBottom} Z`;
  el('path', { d, class: 'terrain' }, svg);

  // Today's sun path: solid where lit, dashed where behind terrain.
  for (const r of runs(path, (p) => p.elevation > horizon.angleAt(p.azimuth))) {
    const pts = r.pts.filter((p) => p.elevation > yMin - 5);
    if (pts.length < 2) continue;
    el('polyline', { points: pts.map((p) => `${x(p.azimuth)},${y(p.elevation)}`).join(' '), class: r.lit ? 'sun lit' : 'sun shaded' }, svg);
  }

  // Sunrise / sunset markers.
  const mark = (t: number | null, cls: string) => {
    if (t === null) return;
    const p = path.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
    const az = p.azimuth, e = horizon.angleAt(az);
    el('circle', { cx: x(az), cy: y(e), r: 5, class: `mark ${cls}` }, svg);
    el('text', { x: x(az), y: y(e) - 9, 'text-anchor': 'middle', class: 'mark-label' }, svg).textContent = formatTime(t, tz, hour12);
  };
  mark(terrain.sunrise, 'rise');
  mark(terrain.sunset, 'set');

  // Hover readout.
  const cursor = el('line', { x1: 0, x2: 0, y1: M.t, y2: plotBottom, class: 'cursor', visibility: 'hidden' }, svg);
  const onMove = (ev: PointerEvent) => {
    const rect = svg.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / rect.width) * W;
    const az = Math.max(0, Math.min(360, ((px - M.l) / (W - M.l - M.r)) * 360));
    cursor.setAttribute('x1', String(x(az))); cursor.setAttribute('x2', String(x(az)));
    cursor.setAttribute('visibility', 'visible');
    const dist = horizon.distAt(az);
    const distTxt = Number.isFinite(dist) ? (dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${Math.round(dist)} m`) : 'open horizon';
    const near = path.filter((p) => Math.abs(p.azimuth - az) < 2 && p.elevation > -1);
    const sun = near.length ? ` · sun here at ${formatTime(near[0].t, tz, hour12)} (${near[0].elevation.toFixed(1)}°)` : '';
    readout.textContent = `Azimuth ${az.toFixed(0)}° · skyline ${horizon.angleAt(az).toFixed(1)}° at ${distTxt}${sun}`;
  };
  svg.onpointermove = onMove;
  svg.onpointerdown = onMove;
  svg.onpointerleave = () => cursor.setAttribute('visibility', 'hidden');
}

/** 24-hour strip: flat-horizon daylight vs terrain sun windows. */
export function renderStrip(container: HTMLElement, terrain: DayResult, flat: DayResult, tz: string, hour12: boolean): void {
  const span = terrain.dayEnd - terrain.dayStart;
  const pct = (t: number) => `${(((t - terrain.dayStart) / span) * 100).toFixed(3)}%`;
  const wpct = (a: number, b: number) => `${(((b - a) / span) * 100).toFixed(3)}%`;
  container.replaceChildren();
  const bar = document.createElement('div');
  bar.className = 'strip-bar';
  for (const w of flat.windows) {
    const s = document.createElement('div');
    s.className = 'seg flat';
    s.style.left = pct(w.start); s.style.width = wpct(w.start, w.end);
    bar.appendChild(s);
  }
  for (const w of terrain.windows) {
    const s = document.createElement('div');
    s.className = 'seg lit';
    s.style.left = pct(w.start); s.style.width = wpct(w.start, w.end);
    s.title = `${formatTime(w.start, tz, hour12)}–${formatTime(w.end, tz, hour12)}`;
    bar.appendChild(s);
  }
  container.appendChild(bar);
  const ticks = document.createElement('div');
  ticks.className = 'strip-ticks';
  for (let h = 0; h <= 24; h += 6) {
    const t = document.createElement('span');
    t.style.left = `${(h / 24) * 100}%`;
    t.textContent = h === 24 ? '' : hour12 ? `${h % 12 || 12}${h < 12 ? 'a' : 'p'}` : `${String(h).padStart(2, '0')}`;
    ticks.appendChild(t);
  }
  container.appendChild(ticks);
}
