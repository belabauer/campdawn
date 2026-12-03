# Terrain-Aware Sunrise/Sunset App — Spec

Dec 3, 2026 · Draft v0.2 — the sun overlay moved forward into Phase 0 as a prototype

## Overview

The app tells a camper when direct sun actually reaches their spot, given the surrounding terrain, not the textbook sunrise and sunset for a flat horizon. In a deep valley the difference can be an hour or more at each end of the day. It is a web app installed from the browser (no app store), works fully offline once an area has been downloaded, covers the United States first, and is open source.

**Goals**

- Terrain-aware sunrise and sunset for the user's GPS position and any chosen date, accurate to about ±2 minutes where the elevation model is good.
- A map overlay that shows which nearby spots get sun earlier in the morning or keep it longer in the evening, to help pick a campsite.
- Offline mode: download an area at home, then use everything with no network.
- Use only public elevation and map data, fetched straight from public sources: no server or hosting of our own.

**Non-goals (v1)**

- Shade from trees, buildings or tents (the elevation model mostly does not hold them).
- Coverage outside the United States; weather and cloud forecasts; manual horizon correction (e.g. pointing the camera at the skyline).
- Moon rise and set, photography planning features, AR camera view (candidates for later).

**Primary users and use cases**

- Campers and hikers choosing where to pitch a tent: "Which side of the lake gets morning sun?"
- Planning wake-up time and when it gets cold: "When does the sun leave camp tonight?"
- Trip prep at home: look up the sun at tomorrow's site and download the area.

## Features

The MVP covers the point answer for the user's location plus offline download. The map overlay was pulled forward: a CPU prototype is part of Phase 0 (around a chosen point, online data). The full overlay over downloaded areas follows in v1.

| Feature | What the user gets | Release |
| --- | --- | --- |
| Locate me | GPS fix (works without network), or tap or search a point on the map | MVP |
| Terrain sun times | Terrain sunrise and sunset, beside the flat-horizon times and the minutes lost at each end | MVP |
| Date picker | Any date; defaults to today, with "tomorrow" one tap away | MVP |
| Horizon chart | 360° skyline profile with the sun's path for the chosen date drawn over it | MVP |
| Sun windows | All lit periods when the sun dips behind a peak midday and comes back | MVP |
| Offline areas | Pick an area on the map, download elevation and basemap, manage stored areas | MVP |
| Topo basemap | Contours, hillshade, trails, water, peaks | MVP |
| Sun overlay | Shading over the map: sunrise time, sunset time, or hours of direct sun per cell | Prototype in Phase 0; full in v1 |
| Spot query | Tap any map point for its sun times and horizon | Basic in Phase 0 (tap the map); full in v1 |
| Saved spots | Name and save campsites; compare their sun times side by side | v1 |
| Observer height | Eye height above ground (default 1.7 m), e.g. for a tent vs a ridge lookout | v1 |
| Multi-day view | Sun times for each night of a trip itinerary | Later |

**Key user stories**

1. At camp with no signal, I open the app and see "Sun reaches you 08:42 (flat horizon 07:31)" within 3 seconds.
2. At home, I draw a box around my route, download it in under a minute on Wi-Fi, and later use it in flight mode.
3. Looking at the overlay, I spot a bench 300 m up the slope that keeps the sun 50 minutes longer and walk there.

## Computation

Terrain sunrise is the first moment the sun's upper edge rises above the local skyline. The engine computes the skyline from the elevation model, the sun's path from an astronomical algorithm, and finds where the two cross.

### 1. Horizon profile (point query)

1. Observer height z₀ = DEM elevation at the GPS point (bilinear), plus eye height (default 1.7 m). GPS altitude is ignored: it is too noisy.
2. For each azimuth from 0° to 360° in 0.25° steps (1,440 rays), march outward from the observer and sample the DEM.
3. Step size grows with distance: one DEM cell near the observer, then about 0.5% of the distance. Max range 100 km by default (far peaks still subtend 1–2° in high ranges).
4. At each sample, the apparent elevation angle is atan((z − z₀ − c) / d), with earth-curvature and refraction drop c = (1 − k) · d² / (2R), R = 6,371 km, k ≈ 0.13.
5. The horizon angle h(az) is the maximum over the ray. Near-field ripples are smoothed: a sample counts only if its cell is at least 2 cells from the observer.

Cost: about 1,440 × ~1,500 samples ≈ 2 million DEM lookups, well under 1 second on a phone.

### 2. Sun position

- NREL Solar Position Algorithm (SPA), or the lighter NOAA algorithm (±0.01°, enough here), giving azimuth and true elevation for any UTC time and position.
- Apparent elevation adds atmospheric refraction (Saemundsson's formula, standard pressure and temperature; adjusted for observer altitude).
- Upper limb = centre elevation + 0.266° (the sun's semi-diameter).

### 3. Finding the crossings

1. Sample the sun every 1 minute over the day; mark each minute lit if upper-limb elevation > h(sun azimuth), interpolating h between rays.
2. Refine each lit/unlit transition by bisection to 5 seconds.
3. Terrain sunrise = first unlit→lit transition; terrain sunset = last lit→unlit. Inner transitions are reported as sun windows.
4. Edge cases: no transition (in shadow all day, e.g. a north-facing gully in winter), polar day and polar night, and a sun that only grazes a ridge.

Results are computed in UTC and shown in the location's time zone, which is looked up from a bundled time-zone boundary file so it works offline.

### 4. Accuracy

- Near the horizon the sun climbs about 0.15–0.25° per minute at mid-latitudes, and far less at high latitudes. A 0.1° horizon error is therefore roughly 30 seconds at 45° latitude, and several minutes in the Arctic.
- Target: ±2 minutes against observation at mid-latitudes with the 10 m USGS elevation model, where the skyline is more than about 500 m away.
- Main error sources: DEM resolution for close ridges, trees on the skyline (a 20 m tree 300 m away adds about 4°), and refraction near a low horizon. The UI shows a confidence hint when the skyline at the crossing is within 300 m.

### 5. Area computation (for the overlay)

A per-cell horizon for every cell is too expensive, so the overlay uses shadow casting per time step instead:

1. For the chosen date, step through the morning window (from flat-horizon sunrise until every cell is lit, capped at +5 h) in 2-minute steps; the same for the evening.
2. At each step, cast shadows across the grid along the sun's azimuth with a single sweep per line (O(cells) per step), on the GPU where available.
3. Record for each cell the first time it is lit (sunrise) and the last time it is lit (sunset). Total direct-sun hours come from the same pass.
4. Cells near the grid edge use a coarser far-field DEM around the area so distant peaks still cast shadows in.

Budget: a 1,024 × 1,024 grid (about 30 × 30 km at 30 m) times about 300 steps should run in under 5 s on a recent phone GPU, under 30 s on CPU.

**Phase 0 prototype (built).** A CPU version in TypeScript, run in the Web Worker, with these simplifications:

- It shows 6 × 6 km around the chosen point at the full 10 m resolution, so the pin's own cell matches the point query. Each step also sweeps 20 × 20 km at ~40 m, which supplies the shadows cast into the shown area from outside it.
- It uses the ~40 m mid ring of the elevation data, not 30 m.
- It steps through the whole day in 2-minute steps, skipping steps while the sun is below the far-field skyline, rather than separate morning and evening windows.
- Terrain beyond the swept square comes from one far-field horizon computed at the centre, not a far-field DEM per edge cell.
- Times are step midpoints (±1 min).

It takes about 1 s on a laptop. A test checks it against point queries at 25 cells of a synthetic valley (within 3 min).

## Data sources

For the US, every layer comes from public government or community sources that the browser fetches directly; there is no server of our own. USGS data is public domain. Access details are from memory and are checked in milestone 1.

| Dataset | Resolution | Coverage | Access | Role |
| --- | --- | --- | --- | --- |
| USGS 3DEP 1/3 arc-second DEM | ~10 m | Lower 48, Hawaii; Alaska varies | Cloud-optimised GeoTIFFs in a public AWS bucket, 1° × 1° tiles, read in windows | Near-field elevation |
| USGS 3DEP 1 arc-second DEM | ~30 m | US and border areas | Same bucket | Far-field elevation (beyond ~10 km), resampled to 90 m |
| USGS 3DEP 1 m lidar | 1 m | Large but patchy | Same bucket, by project | Later: sharper close ridges |
| USGS National Map topo basemap | Raster tiles | US | Public tile service | Topo base map: contours, trails, names, land cover |
| OpenStreetMap via Overpass API | Vector | Global | Public query API, fair use | Extra trails, campsites, water sources |

**Notes**

- **Browser access (CORS):** each source must allow web pages from another address to read it. If one does not, a small local script on the laptop downloads that layer and the app imports it as a file. Still no hosting.
- **Bare earth:** 3DEP holds no trees or buildings. Skylines are sharper than reality, and forested ridges read low. See Risks.
- **Be polite to USGS services:** an offline area is a few thousand tiles. Throttle downloads, cap area size, and check the current USGS service terms.
- **Attribution:** credit USGS, and OpenStreetMap contributors (ODbL), on the map and in About.
- **Outside the US later:** Copernicus GLO-30/90 (also public on AWS) is the drop-in replacement for 3DEP.

## Offline mode

The largest downloadable area, 20 × 20 km, takes about 20–30 MB of browser storage, and then every feature works in flight mode. The app fetches the area straight from the public sources, packs it, and stores it on the phone. All computation runs on the device.

**Download flow**

1. The user drags a box on the map, picks "around this point" with a radius of up to 10 km, or imports a GPX track (area = track buffered by 5 km). Areas are capped at 20 × 20 km; a longer route becomes several areas.
2. The app shows the estimated size and asks the browser for persistent storage, so the browser won't clear the area.
3. It downloads in the background and resumes after interruptions: near-field DEM windows, the far-field DEM, basemap tiles and an OpenStreetMap extract.
4. It checks the files and marks the area "Ready offline". The area then appears in an "Offline areas" list with size, date and a delete action.
5. Optional: export the area as a single file to keep a backup, or to load it on a second phone.

**Package contents and estimated size** (20 × 20 km, the maximum)

| Layer | Extent | Resolution | Size (estimate) |
| --- | --- | --- | --- |
| Near-field DEM | The area | 10 m, stored as int16 | ~4–6 MB |
| Far-field DEM | Area + 100 km margin | Resampled to 90 m | ~6–10 MB |
| USGS topo tiles | The area, zoom 8–15 | Raster | ~9–14 MB |
| OpenStreetMap extract | The area | Vector | < 2 MB |
| Time-zone boundaries | US | — | < 1 MB, part of the app |

The far-field margin is what lets distant peaks shade the area. It can drop to 50 km in gentle terrain, which roughly halves that layer.

**Behaviour without a downloaded area**

- Online: data streams on demand and is cached, with a user-adjustable cap (default 500 MB).
- Offline with no area for this spot: the app shows flat-horizon times from GPS and the clock, labels them clearly, and lists the nearest downloaded area.
- GPS works offline; time comes from the device clock.

**Storage:** a service worker caches the app itself. Area packages live in the browser's private file system (OPFS), one file per area, which keeps deleting and exporting simple.

## Map overlay

The overlay colours every 30 m cell by how early the sun reaches it (or how late it keeps it), drawn semi-transparent over the topo map. It comes from the area computation in Computation §5 and is computed for the visible area of a downloaded package.

**Modes** (one at a time, switch in the map toolbar)

| Mode | Value per cell | Colour scale |
| --- | --- | --- |
| Sunrise | Minutes the sun first reaches the cell earlier or later than at the pin | Diverging: warm (earlier than the pin) through near-white (about the same) to deep blue (later) |
| Sunset | Minutes the sun last leaves the cell later or earlier than at the pin | Diverging: warm (later than the pin) through near-white (about the same) to deep blue (earlier) |
| Sun hours | Total hours of direct sun that day | Sequential, grey (0 h) to yellow (max) |
| Minutes lost | Sunrise delay + sunset advance vs flat horizon | Sequential, white (0) to purple (most lost) |

Cells that get no direct sun all day are hatched grey in every mode.

**Display rules**

- Fixed opacity of about 55%, with no slider to keep the toolbar simple; hillshade stays visible underneath.
- **Sunrise and sunset compare each cell with the pin**, because choosing a campsite means asking which nearby spots beat this one. The scale is diverging: an "about the same" band in the middle, then six bands each way, the last open-ended (e.g. "3 h+ earlier"). If the pin gets no direct sun, the flat-horizon time is the reference instead.
- **Band widths adapt to the terrain.** The app picks from 10, 15, 20, 30, 60 or 120 min: the smallest width that keeps the middle 70% of cells within 1 km of the pin out of the last band. That gives 10-minute bands in gentle terrain and in summer, and 30-minute bands with a "3 h+" cap in Yosemite Valley in winter. For one pin the width only ever grows, so stepping through dates keeps colours comparable. Minutes lost (vs flat horizon) uses the same adaptive widths; sun hours use 1-hour bands.
- **A "Bands" slider** overrides the automatic width with one of those same steps. Auto can be fooled by steep slopes nobody camps on (e.g. the canyon walls next to Fruita Campground, Capitol Reef), and only the user knows which spots matter. The slider starts at the auto value; once moved, the choice is kept across pins and dates until the user taps "auto". It is hidden for sun hours.
- The legend title shows the reference time, and the hover readout gives the cell's exact local time and its difference from the pin.
- Optional isochrone lines (e.g. every 30 minutes) drawn on top, labelled with the time.
- Tapping a cell opens the spot query: its times, its horizon chart, its distance and climb from the user.
- The date picker drives the overlay; changing date recomputes in the background with a progress hint and keeps the old layer until the new one is ready.

**Rendering:** the result is a float raster in the area's grid; it is colourised on the GPU as a custom raster layer in the map renderer, so changing mode or opacity needs no recomputation.

**Phase 0 prototype (built):**
- All four modes, adaptive bands relative to the pin with a slider to override the band width, hatching for cells with no sun, fixed opacity, and the old layer kept until the new one is ready.
- A hover readout of the value under the cursor.
- Computed around the pin from online data, not for the visible area of a downloaded package.
- Colourised on the CPU into a MapLibre image layer; changing mode or opacity still needs no recomputation.
- Not yet built: isochrone lines, and tapping a cell for its distance and climb.

## Architecture

The app is a static web app with no backend: the browser fetches public data directly and does all computation itself. The same files run as a local website on the laptop during development, and later as an app installed on the phone from the browser.

```mermaid
flowchart LR
  subgraph App["Installed web app (works fully offline)"]
    UI["App UI (TypeScript)<br/>Today · Horizon · Map · Offline areas"]
    Map["Map (MapLibre GL JS)<br/>basemap, contours, sun overlay layer"]
    Dev["Browser services<br/>Geolocation, clock, time-zone boundaries"]
    Engine["Sun engine (TypeScript; WebAssembly later if needed)<br/>sun position, horizon profile + crossing search,<br/>shadow casting for the overlay"]
    Store["Offline store<br/>area packages in OPFS, service worker cache"]
    UI --> Map
    Engine -- overlay raster --> Map
    Dev -- position, time --> Engine
    Store -- DEM --> Engine
    Store --> Map
  end
  subgraph Sources["Public data sources"]
    DEM["USGS 3DEP elevation<br/>public AWS bucket, COG"]
    Topo["USGS topo basemap<br/>National Map tile service"]
    OSM["OpenStreetMap<br/>via Overpass API"]
  end
  Laptop["Your laptop<br/>local HTTPS web server<br/>dev, testing, install"]
  Sources -- "download area / stream tiles" --> Store
  Laptop -- "app files (once, over Wi-Fi)" --> App
```

The app UI asks the sun engine for sun times. The engine reads elevation from the offline store and position from the browser, and hands the overlay raster to the map. The laptop only serves the app's own files.

**Stack**

| Part | Choice | Why |
| --- | --- | --- |
| Sun engine | TypeScript first; Rust compiled to WebAssembly only if the overlay needs the speed | One language to start; WebAssembly is a later speed-up |
| App UI | TypeScript, built with Vite into static files | No server needed to run it; small, fast build |
| Map | MapLibre GL JS | Open source; raster and vector layers, custom overlay layers, no API key |
| GPU compute | WebGPU, with a WebAssembly CPU fallback | Shadow casting in seconds where WebGPU exists; check support on the target phones |
| Offline | Service worker for the app; OPFS for area packages; persistent-storage request | Standard browser features for installed web apps |
| Local server | Vite dev server with a locally trusted HTTPS certificate (mkcert) | Phones only allow GPS, offline mode and install over HTTPS |

### Local website first, then the phone

Start as a local website. An installed web app is the same website plus a manifest and a service worker, so moving to the phone is a last step rather than a rewrite.

1. **Laptop browser at localhost.** Browsers treat localhost as secure, so location, the service worker, offline mode and WebGPU all work. Most development and testing happens here, with the network switched off to test offline.
2. **Phone on the same Wi-Fi.** The iPhone opens the laptop's fixed local name (e.g. https://yourlaptop.local) over HTTPS. The mkcert root certificate is installed and trusted on the iPhone once.
3. **Install and pack for the trip.** Use "Add to Home Screen" from that page, download the trip's areas while still on Wi-Fi, then leave: the app runs from the phone with no network and never contacts the laptop in the field. The laptop is only needed to install the app and to deliver app updates. Area downloads go from the phone straight to the public sources over any internet connection. The service worker must therefore cache every file the app uses at install time: code, WebAssembly, map style, fonts and icons.

**Limits of no hosting:** the phone only gets app updates when it is connected to the laptop again. Browser storage belongs to the address the app came from. If the laptop's address changes, the app has to be reinstalled and its downloaded areas are lost. A fixed local name for the laptop (e.g. yourlaptop.local) and a fixed port avoid this. If these limits start to hurt, a free static host (e.g. GitHub Pages) is the only change needed.

## Screens

Four screens cover the MVP; the home screen answers the main question without any taps.

1. **Today (home)** — Two large numbers: terrain sunrise and terrain sunset, each with the flat-horizon time and "−72 min" beneath. A strip below shows sun windows across the day. Date chips: Today, Tomorrow, pick date. A status line shows location source (GPS ± accuracy), data source (offline area name or online) and a confidence hint.
2. **Horizon** — A 360° skyline chart (azimuth on x, elevation angle on y) with the sun's path for the date as a curve, sunrise and sunset marked where they cross the skyline, and compass labels. Optional overlay of the winter and summer solstice paths for context.
3. **Map** — Topo basemap, user position, the overlay with its mode toggle, band-width slider and legend. Tap a point for a bottom sheet with that spot's times and a link to its horizon. Saved spots shown as pins.
4. **Offline areas** — List of packages (name, size, date downloaded), a "Download new area" flow on the map, total storage used, delete.

**Settings:** 12/24 h time, units (m/ft), observer eye height, far-field range, cache size, attribution and licences.

**Design notes**

- Readable outdoors: high contrast, large type for the two key times, a dark theme for use at night that keeps night vision.
- Every time shown says whether it is terrain-aware or flat-horizon; offline vs online is always visible.
- First launch asks for location "while using" only, explaining it never leaves the device.

## Quality, testing and risks

**Non-functional requirements**

| Area | Requirement |
| --- | --- |
| Speed | Point sun times in < 3 s from app open with a GPS fix; overlay for a 20 × 20 km area in < 10 s on a 3-year-old phone |
| Accuracy | ±2 min vs observation at mid-latitudes where the skyline is > 500 m away |
| Battery | No background location; one overlay computation uses < 1% battery |
| Offline | Every MVP feature works in flight mode with a downloaded area |
| Privacy | Location never leaves the device; no account needed; no analytics on location |
| Platforms | Installed web app in current Safari on iPhone; desktop browsers for development and planning. Android not supported for now |
| Storage | Package size shown before download; user controls cache cap |

**Testing**

- Unit tests for sun position against published NREL SPA reference values.
- Flat-terrain check: on the open sea or a large plain, terrain times must match flat-horizon times within 1 min.
- Synthetic DEMs (a single cone, a wall at a known angle) with analytically known answers.
- Field validation: 20+ timestamped observations or timelapses of sunrise or sunset in varied terrain (deep valley, open ridge, forest), recording the error per site.
- Cross-check the overlay against point queries at random cells (must agree within one time step).
- Offline test pass in flight mode on iPhone for every release.

**Risks**

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Trees or rocks close by form the real skyline; 3DEP is bare earth, so forest is missing entirely | Times off by 10+ min under forest | Show a confidence hint; later, consider a public canopy-height layer |
| A data source blocks browser access (CORS) | App cannot download that layer directly | Test every source in milestone 1; fall back to a local helper script on the laptop |
| Browser clears stored areas | No data on the trip | Request persistent storage; show a "Ready offline" check before leaving; keep exported area files to re-import |
| Laptop's local address changes | Installed app can't update; reinstalling loses areas | Fixed local name and port for the laptop; free static host later if needed |
| USGS services throttle tile downloads | Slow or failed area downloads | Throttle, cap area size, retry with backoff |
| DEM voids or artefacts in steep terrain | Wrong horizon in some directions | Fill from the 1 arc-second DEM; smooth outliers; flag low-quality tiles |
| WebGPU missing or slow on a phone | Overlay slow | WebAssembly CPU fallback with the same tests |
| Alaska: sun skims the horizon | Large timing error from small angle errors | Show wider uncertainty at high latitudes |

## Milestones and open questions

A short feasibility phase comes first: three steps that show whether the app works and is worth building. Only after a go does the build start, as a local website first, with installing on the phone as the last step.

### Phase 0: feasibility

| Step | What you do | Go if |
| --- | --- | --- |
| 1. Local website at home | Map, sun times, horizon chart and a prototype sun overlay on the laptop; try places you know | Answers look right at about 10 familiar places, and the overlay agrees with point queries there |
| 2. Install on the iPhone | Install from the laptop over Wi-Fi, download an area, use it in airplane mode | Works offline after a restart and after a week |
| 3. Local trips | Log when the sun actually arrives and leaves at camp; check the overlay against the sunny and shady spots around camp | Median error within ±5 min at open spots, and terrain often shifts times by more than 15 min |

The engine is written in TypeScript for Phase 0. The prototype overlay already runs in about 1 s on a laptop CPU. Rust/WebAssembly or WebGPU comes back only if the full-size overlay is too slow on the iPhone.

Step-by-step plan for this phase: [phase0-plan.md](phase0-plan.md)

### Build milestones (after a go)

1. **Engine** — Harden the Phase 0 engine: sun windows, edge cases (no-sun days, far-field range), confidence hint. Exit: Phase 0 tests plus edge-case tests pass.
2. **Offline MVP** — Area download into browser storage, service worker, the four screens. Exit: everything works in the laptop browser with the network off.
3. **On the phone** — Serve over local HTTPS, install on an iPhone, download an area, take it on a real trip. Exit: works for 3 days with no signal.
4. **v1: overlay** — Starts from the Phase 0 CPU prototype. Adds the overlay over downloaded areas (20 × 20 km at 30 m, works offline), WebGPU only if the CPU path misses the budget on the iPhone, isochrones, the full spot query, saved spots and observer height. Exit: overlay meets the 10 s budget and agrees with point queries.
5. **Later, if needed** — Free static host for easy updates; Copernicus data for coverage outside the US.

**Open questions**

- [ ] Confirm the licence: recommended is dual MIT OR Apache-2.0 (see Decided).

**Decided**

| Decision | Consequence |
| --- | --- |
| Open source | Public repository; write the sun algorithm from the published papers rather than copying NREL's reference C code, whose licence is restrictive |
| "First direct sun" defines sunrise and sunset | The sun's upper edge clearing the skyline, as in Computation; no other definitions in v1 |
| No horizon correction by the user | Trees accepted as a known accuracy limit, handled by the confidence hint; not tested in Phase 0 |
| US first, browser-installed app, no hosting | See Data sources and Architecture |
| iPhone only (Safari); no Android for now | Install from the laptop over Wi-Fi with a locally trusted HTTPS certificate (iPhone has no USB option); WebGPU and storage persistence in Safari are checked in Phase 0 |
| Sun overlay prototype pulled into Phase 0 (Dec 2026) | Built in step 1 next to the point query, so the field steps can also judge whether the overlay helps pick a campsite. Step 2's offline area must carry the data the overlay needs. M4 shrinks to scaling it up, offline use, and the remaining overlay features |
| Areas up to 20 × 20 km | About 20–30 MB per area; overlay grid of about 670 × 670 cells at 30 m, so 10 m is affordable later |
| Licence (recommended): MIT OR Apache-2.0 | The Rust ecosystem's standard; Apache-2.0 adds a patent grant, MIT keeps reuse simple. Data keeps its own terms: USGS public domain, OpenStreetMap ODbL with attribution |
| Commercial version: option kept open, not designed for | Only two cheap choices protect it: a permissive licence, and data-source addresses in a config file. All data used allows commercial use; at scale, the free public services would need replacing with self-hosted copies |
