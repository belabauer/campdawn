/**
 * Offline areas panel: download an area around the pin or the map's middle, list stored areas
 * (outlined on the map), add campsite data to older ones, delete them, and show whether the
 * device is online.
 */
import type { Map as MlMap, GeoJSONSource } from 'maplibre-gl';
import type { EngineClient } from '../engine/client.ts';
import { AREA_HALF_KM, estimateMB } from '../engine/area.ts';
import { deleteArea, listAreas, type AreaMeta } from '../engine/store.ts';
import { installTip, openHelp } from './help.ts';
import { M_PER_MILE } from '../engine/geo.ts';

interface Deps {
  map: MlMap;
  client: EngineClient;
  getTarget: () => { lat: number; lon: number } | null;
  words: () => { button: string; nowhere: string };
  goTo: (lat: number, lon: number) => void;
  onAreasChanged: () => void;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let deps: Deps;
let downloading = false;

export function setupOffline(d: Deps): void {
  deps = d;
  const net = () => {
    const el = $('net');
    el.textContent = navigator.onLine ? 'Online' : 'Offline';
    el.classList.toggle('off', !navigator.onLine);
    updateButton();
    void refreshAreas(); // "Add campsite data" needs a connection
  };
  window.addEventListener('online', net);
  window.addEventListener('offline', net);
  net();

  $('area-dl').addEventListener('click', () => void download());

  d.map.on('load', () => {
    d.map.addSource('areas', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    d.map.addLayer({ id: 'areas', type: 'line', source: 'areas', paint: { 'line-color': '#b45309', 'line-width': 2, 'line-dasharray': [3, 2] } });
    void refreshAreas();
  });
  setInterval(updateButton, 1000);
}

/** What this browser lacks for offline areas (empty: all there). Online use works regardless. */
export function offlineMissing(): string[] {
  const g = globalThis as Record<string, unknown>;
  const missing: string[] = [];
  if (!('indexedDB' in g) || !g.indexedDB) missing.push('on-device storage (IndexedDB)');
  if (!g.CompressionStream || !g.DecompressionStream) missing.push('compression streams');
  if (!('serviceWorker' in navigator)) missing.push('service workers');
  return missing;
}

/** Call when the mode changes, so the button does not wait for the next tick. */
export function updateButton() {
  const btn = $<HTMLButtonElement>('area-dl');
  const p = deps.getTarget();
  const missing = offlineMissing();
  const words = deps.words();
  btn.textContent = words.button;
  btn.disabled = downloading || !p || !navigator.onLine || missing.length > 0;
  if (!downloading) {
    $('area-note').textContent = missing.length
      ? `Offline areas don't work in this browser (it lacks ${missing.join(', ')}). Everything else works while online; a current Chrome, Safari or Firefox supports them.`
      : !navigator.onLine ? 'Downloading needs a network connection.'
      : !p ? words.nowhere
      : `About ${estimateMB(p.lat, AREA_HALF_KM)} MB for ${side(AREA_HALF_KM)}: elevation for it and the land up to 60 mi around it, the topo map, and roads and land for campsite search.`;
  }
}

async function download() {
  const p = deps.getTarget();
  if (!p || downloading) return;
  const name = $<HTMLInputElement>('area-name').value.trim() || `${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}`;
  downloading = true;
  updateButton();
  const bar = $<HTMLProgressElement>('area-progress');
  bar.hidden = false; bar.value = 0;
  const note = $('area-note');
  const result = $('area-result');
  note.textContent = 'Starting…';
  result.textContent = '';

  // Ask the browser to keep our storage (Safari may otherwise evict it after weeks without use).
  const persisted = await navigator.storage?.persist?.().catch(() => false);

  try {
    void refreshAreas();
    const area = await deps.client.download(p.lat, p.lon, AREA_HALF_KM, name, (m, f) => {
      note.textContent = m;
      if (f !== undefined) bar.value = f;
    });
    const tip = installTip();
    result.textContent = `"${area.name}" is ready offline (${mb(area.bytes)}).` +
      (area.campsiteError ? ` Campsite data could not be fetched (${area.campsiteError}) Sun times work; use "Add campsite data" in the list to try again.` : '') +
      (area.missingTiles ? ` ${area.missingTiles} map tiles could not be fetched.` : '') +
      (tip ? ` ${tip} ` : persisted ? '' : ' The browser did not promise to keep it; open the app now and then.');
    if (tip) {
      const how = document.createElement('button');
      how.type = 'button'; how.className = 'linkish'; how.textContent = 'How to install';
      how.onclick = () => openHelp('install');
      result.append(how);
    }
    $<HTMLInputElement>('area-name').value = '';
    deps.onAreasChanged();
  } catch (e) {
    result.textContent = `Download failed: ${e instanceof Error ? e.message : e}`;
    console.error('Area download failed', e);
  } finally {
    downloading = false;
    bar.hidden = true;
    await refreshAreas();
    updateButton();
  }
}

/** For an area downloaded without campsite data, or before it was part of a download. */
async function addCampsite(area: AreaMeta) {
  if (downloading) return;
  downloading = true;
  updateButton();
  const note = $('area-note');
  const result = $('area-result');
  note.textContent = 'Starting…';
  result.textContent = '';
  try {
    void refreshAreas();
    const saved = await deps.client.addCampsiteData(area.id, (m) => { note.textContent = m; });
    result.textContent = `"${saved.name}" now has campsite data (${mb(saved.campsite!.bytes)}).`;
    deps.onAreasChanged();
  } catch (e) {
    result.textContent = `Could not add campsite data: ${e instanceof Error ? e.message : e}`;
    console.error('Adding campsite data failed', e);
  } finally {
    downloading = false;
    await refreshAreas();
    updateButton();
  }
}

export async function refreshAreas(): Promise<void> {
  let areas: AreaMeta[] = [];
  try { areas = await listAreas(); } catch (e) { console.warn('Offline storage unavailable', e); }

  const list = $('area-list');
  list.replaceChildren(...areas.map((a) => {
    const li = document.createElement('li');
    const ready = a.status === 'ready';
    const incomplete = !ready && !downloading;
    li.innerHTML = `
      <div class="area-main">
        <b></b>
        <span class="badge ${ready ? 'ready' : 'partial'}">${ready ? 'Ready offline' : incomplete ? 'Incomplete' : 'Downloading'}</span>
      </div>
      <div class="area-meta">${side(a.halfKm)} · ${mb(a.bytes)} · ${new Date(a.created).toLocaleDateString()}</div>
      <div class="area-meta">${a.campsite ? `Sun times and campsite search (roads from ${new Date(a.campsite.fetched).toLocaleDateString()})` : 'Sun times only: no campsite data'}</div>
      <div class="area-actions">
        ${ready && !a.campsite ? '<button type="button" class="linkish" data-act="campsite">Add campsite data</button>' : ''}
        <button type="button" class="linkish" data-act="go">Show</button>
        <button type="button" class="linkish" data-act="del">Delete</button>
      </div>`;
    li.querySelector('b')!.textContent = a.name;
    const add = li.querySelector<HTMLButtonElement>('[data-act=campsite]');
    if (add) {
      add.disabled = downloading || !navigator.onLine;
      add.onclick = () => void addCampsite(a);
    }
    li.querySelector<HTMLButtonElement>('[data-act=go]')!.onclick = () => deps.goTo(a.lat, a.lon);
    const del = li.querySelector<HTMLButtonElement>('[data-act=del]')!;
    // The running download would write the area back; it removes itself if it fails.
    del.disabled = !ready && downloading;
    del.onclick = async () => {
      if (!confirm(`Delete the offline area "${a.name}" (${mb(a.bytes)}) from this device?`)) return;
      await deleteArea(a.id);
      await refreshAreas();
      deps.onAreasChanged();
    };
    return li;
  }));
  $('area-empty').hidden = areas.length > 0;

  const src = deps?.map.getSource('areas') as GeoJSONSource | undefined;
  src?.setData({
    type: 'FeatureCollection',
    features: areas.map((a) => ({
      type: 'Feature', properties: { name: a.name },
      geometry: {
        type: 'Polygon',
        coordinates: [[[a.bounds.west, a.bounds.south], [a.bounds.east, a.bounds.south], [a.bounds.east, a.bounds.north], [a.bounds.west, a.bounds.north], [a.bounds.west, a.bounds.south]]],
      },
    })),
  });

  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  $('storage').textContent = est?.usage !== undefined
    ? `This app uses ${mb(est.usage)} on this device${persisted ? '; the browser keeps it' : ''}.`
    : '';
}

/** The size of an area, e.g. "12 × 12 mi". */
function side(halfKm: number) {
  const mi = Math.round((halfKm * 2000) / M_PER_MILE);
  return `${mi} × ${mi} mi`;
}

function mb(bytes: number) {
  return `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
}
