/** The shell: the map, location, offline areas, help and app updates around the modes. */
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { Map as MlMap, NavigationControl, ScaleControl, setWorkerUrl } from 'maplibre-gl';
// MapLibre looks for its worker next to its own module, which the production build does not copy: ship it as a file.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import sources from '../../config/sources.json' with { type: 'json' };
import { EngineClient } from '../engine/client.ts';
import { createCampsMode, savedCampsView } from './camps/panel.ts';
import { $, readPref, writePref } from './dom.ts';
import { locationErrorMessage, locationNeedsInstall, openHelp, setupHelp } from './help.ts';
import { addButtons } from './map-ui.ts';
import { parseCampsHash } from './link.ts';
import type { AppMode, ModeId } from './mode.ts';
import { showError, showProgress } from './notices.ts';
import { setupOffline, refreshAreas, updateButton } from './offline.ts';
import { refreshSheet, setSheet, setupSheet, sheetState } from './sheet.ts';
import { createSunMode, EXAMPLE, savedSunView } from './sun/panel.ts';
import { registerTopoProtocol, TOPO_TILES } from './tiles.ts';

const client = new EngineClient();

// ---------- Map ----------
setWorkerUrl(maplibreWorkerUrl);
registerTopoProtocol();

// The address says which mode; without one, the last mode used.
const SUN_LINK = /^#-?\d/;
const campsLink = parseCampsHash(location.hash);
const initial: ModeId = campsLink ? 'camps' : SUN_LINK.test(location.hash) ? 'sun' : readPref('mode', 'sun') === 'camps' ? 'camps' : 'sun';

/** First visit in Camps mode: forest roads north of Flagstaff. */
const CAMPS_EXAMPLE = { lat: 35.13, lon: -111.75, zoom: 10.6 };
const pin = savedSunView();
const sunView = pin ? { ...pin, zoom: 12 } : { ...EXAMPLE, zoom: 13 };
const view = initial === 'camps' ? campsLink?.view ?? savedCampsView() ?? CAMPS_EXAMPLE : sunView;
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
  center: [view.lon, view.lat],
  zoom: view.zoom,
  attributionControl: { compact: true },
});
map.addControl(new NavigationControl(), 'top-right');
map.addControl(new ScaleControl({ unit: 'imperial' }), 'bottom-left');

const sun = createSunMode(map, client);
const camps = createCampsMode(map, {
  known: sun.knownAt,
  compute: sun.sunAt,
  dateAt: sun.dateAt,
  setDate: sun.setDate,
  morning: sun.morning,
  stopMorning: sun.stopMorning,
  open: (lat, lon) => {
    setMode('sun');
    if (sheetState() === 'min') setSheet('peek'); // the times are what was asked for
    sun.pinSpot(lat, lon);
  },
});
sun.addColorKey(); // last, so it sits under the overlay chip and the basemap switch
const modes: Record<ModeId, AppMode> = { sun, camps };
let current = initial;
const active = (): AppMode => modes[current];

// ---------- Modes ----------
/** Show one mode's panel and map controls. */
function showMode(id: ModeId) {
  current = id;
  for (const other of Object.keys(modes) as ModeId[]) {
    $(`${other}-panel`).hidden = other !== id;
    document.body.classList.toggle(`mode-${other}`, other === id);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === id));
  $('panel').setAttribute('aria-label', id === 'sun' ? 'Sun times' : 'Campsite search');
}

function setMode(id: ModeId) {
  if (id === current) return;
  active().leave();
  showProgress(null);
  showError(null);
  showMode(id);
  writePref('mode', id);
  $('panel').scrollTop = 0;
  const before = map.getContainer().clientHeight;
  active().enter();
  refreshSheet();
  updateButton();
  // On a phone the two sheets end the map at different heights: keep what is drawn where it was.
  const grew = map.getContainer().clientHeight - before;
  if (grew) map.panBy([0, grew / 2], { duration: 0 });
}

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
  b.addEventListener('click', () => setMode(b.dataset.mode as ModeId));
}
// A link typed or followed while the app is open.
addEventListener('hashchange', () => {
  const hash = location.hash;
  const link = parseCampsHash(hash);
  if (link) {
    setMode('camps');
    if (link.view) map.jumpTo({ center: [link.view.lon, link.view.lat], zoom: link.view.zoom });
  } else if (SUN_LINK.test(hash)) {
    setMode('sun');
    history.replaceState(null, '', hash); // entering the mode rewrote it
    sun.start();
    const to = savedSunView();
    if (to) map.jumpTo({ center: [to.lon, to.lat] });
  }
});

addButtons(map, {
  locate: locateMe,
  areas: () => {
    setSheet('full');
    $('offline').scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  help: () => openHelp(),
});
setupHelp();

map.on('mousemove', (e) => sun.hover(e.lngLat));
map.on('click', (e) => {
  // A tap on a campsite opens it, and a tap elsewhere while one is open only closes it.
  if ((e.originalEvent.target as Element).closest?.('.camps-rank') || camps.popupOpen()) return;
  if (current === 'sun') sun.click(e.lngLat);
  else sun.tapValue(e.lngLat);
});

function locateMe() {
  if (!('geolocation' in navigator)) return showError(locationErrorMessage(null));
  showProgress('Getting your location…');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const fix = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy };
      showProgress(null);
      showError(null); // an earlier try may have left one
      map.flyTo({ center: [fix.lon, fix.lat], zoom: Math.max(map.getZoom(), 13) });
      active().located(fix);
    },
    (err) => {
      showProgress(null);
      console.warn('Location failed', err.code, err.message);
      if (sheetState() === 'min') setSheet('peek'); // the message is in the panel
      showError(locationErrorMessage(err));
      if (locationNeedsInstall(err)) {
        const how = document.createElement('button');
        how.type = 'button'; how.className = 'linkish'; how.textContent = 'How to install';
        how.onclick = () => openHelp('install');
        $('error').append(' ', how);
      }
    },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 },
  );
}

// ---------- Bottom sheet, offline areas, app updates ----------
showMode(initial);
setupSheet(map, active);
setupOffline({
  map, client,
  getTarget: () => active().downloadTarget(),
  words: () => active().words,
  goTo: (lat, lon) => {
    setSheet('peek');
    map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 12) });
    active().goTo(lat, lon);
  },
  // Every mode, shown or not: an area downloaded in one serves the other.
  onAreasChanged: () => { for (const mode of Object.values(modes)) mode.areasChanged(); },
});
void refreshAreas();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    // Installed iPhone apps are usually resumed, not reloaded, so look for a new
    // version whenever the app comes back to the front, and every 30 min while open.
    const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 30 * 60 * 1000);
  }).catch((e) => console.warn('Service worker failed', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) $('update').hidden = false;
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { sun.resume(); camps.resume(); }
});

(window as { campdawnReady?: boolean }).campdawnReady = true; // past the start-up check in index.html

// ---------- Start ----------
if (initial === 'sun') sun.start();
else camps.enter();
refreshSheet();
