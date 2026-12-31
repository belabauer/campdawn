/** The shell: the map, location, offline areas, help and app updates around the modes. */
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { Map as MlMap, NavigationControl, ScaleControl, setWorkerUrl } from 'maplibre-gl';
// MapLibre looks for its worker next to its own module, which the production build does not copy: ship it as a file.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import sources from '../../config/sources.json' with { type: 'json' };
import { EngineClient } from '../engine/client.ts';
import { $ } from './dom.ts';
import { locationErrorMessage, locationNeedsInstall, openHelp, setupHelp } from './help.ts';
import { addButtons } from './map-ui.ts';
import type { AppMode } from './mode.ts';
import { showError, showProgress } from './notices.ts';
import { setupOffline, refreshAreas } from './offline.ts';
import { setSheet, setupSheet } from './sheet.ts';
import { createSunMode, EXAMPLE, savedSunView } from './sun/panel.ts';
import { registerTopoProtocol, TOPO_TILES } from './tiles.ts';

const client = new EngineClient();

// ---------- Map ----------
setWorkerUrl(maplibreWorkerUrl);
registerTopoProtocol();
const saved = savedSunView();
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
  center: saved ? [saved.lon, saved.lat] : [EXAMPLE.lon, EXAMPLE.lat],
  zoom: saved ? 12 : 13,
  attributionControl: { compact: true },
});
map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');

const sun = createSunMode(map, client);
const active = (): AppMode => sun;

addButtons(map, {
  locate: locateMe,
  areas: () => {
    setSheet('full');
    $('offline').scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  help: () => openHelp(),
});
setupHelp();

map.on('mousemove', (e) => active().hover(e.lngLat));
map.on('click', (e) => active().click(e.lngLat));

function locateMe() {
  if (!('geolocation' in navigator)) return showError(locationErrorMessage(null));
  showProgress('Getting your location…');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const fix = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy };
      showProgress(null);
      map.flyTo({ center: [fix.lon, fix.lat], zoom: Math.max(map.getZoom(), 13) });
      active().located(fix);
    },
    (err) => {
      showProgress(null);
      console.warn('Location failed', err.code, err.message);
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
setupSheet(map, () => $('peek-end'));
setupOffline({
  map, client,
  getTarget: () => active().downloadTarget(),
  goTo: (lat, lon) => {
    setSheet('peek');
    map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 12) });
    active().goTo(lat, lon);
  },
  onAreasChanged: () => active().areasChanged(),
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
  if (document.visibilityState === 'visible') active().resume();
});

(window as { campdawnReady?: boolean }).campdawnReady = true; // past the start-up check in index.html

// ---------- Start ----------
sun.start();
