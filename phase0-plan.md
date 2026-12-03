# Phase 0 implementation plan

Dec 3, 2026 · updated: sun overlay prototype added to step 1

## Overview

Phase 0 is three steps, each answering one question. Together they decide whether to build the full app.

1. **At home, on the laptop** (1–2 weeks): does a local website with a map give plausible sun times, and does a sun overlay on the map make sense?
2. **On the iPhone** (a few days): does it install and work with no network?
3. **On local trips** (as trips allow): are the times accurate where you actually camp?

**What Phase 0 builds:** a map, sun times and a horizon chart for any point, a prototype sun overlay around that point, downloading one area for offline use, and a button to log when the sun actually arrives or leaves. Everything else in the spec waits: the full-size and GPU overlay, isochrones, saved spots, multi-day views, polish.

**Change of order:** the sun overlay was planned for build milestone M4 (v1). It was pulled forward into step 1 as a CPU prototype, so steps 2 and 3 can also test whether it helps pick a campsite.

**One simplification:** the engine is written in TypeScript, like the rest of the app, so there is one language and no WebAssembly build step. A point query is about 2 million elevation lookups, which is fine in plain TypeScript. The prototype overlay (shadow casting, about 1 s on a laptop) is plain TypeScript too. Rust/WebAssembly or WebGPU comes back only if the full-size overlay later needs the speed.

## Setup

One small repository, one web app that grows through the three steps.

```
terrain-sun/
  README.md  LICENSE-MIT  LICENSE-APACHE
  config/sources.json     data source addresses
  src/
    engine/               dem.ts  horizon.ts  sun.ts  crossings.ts  overlay.ts
    ui/                   map, sun-times panel, horizon chart, sun overlay layer, sun log
    offline/              service worker, area download and storage
  tests/                  synthetic terrain, flat horizon, sun position
  observations/           exported sun logs from trips
```

**Tools**

- Node 22, Vite, TypeScript, Vitest.
- MapLibre GL JS for the map; geotiff.js to read USGS elevation files in windows over HTTP.
- Sun position: implement NOAA's published solar-position formulas (about 100 lines), checked against NOAA's online calculator. Simpler libraries skip refraction, which matters most right at the horizon.
- For step 2: mkcert for a local HTTPS certificate, and a fixed local name for the laptop (e.g. `yourlaptop.local`).

## Step 1: local website at home

Question: do the answers look right for places you know? The website runs on the laptop at localhost and reads elevation and map tiles straight from USGS.

**Build**

1. A full-screen map with USGS topo tiles. Tap a point, or press "Use my location".
2. For that point: terrain sunrise and sunset beside the flat-horizon times, any sun windows, and a date picker.
3. A horizon chart: the skyline in every direction with the sun's path for the date drawn over it.
4. The engine behind it: read USGS elevation near the point (10 m) and out to 100 km (30 m, thinned to 90 m), build the skyline, find where the sun crosses it.
5. Automated tests: flat terrain must match flat-horizon times within 1 minute; a synthetic wall at a known angle must give the expected time; sun times must match NOAA's calculator at 5 US places.
6. **Sun overlay prototype** (pulled forward from M4):
   - A map-toolbar control: Off, Sunrise, Sunset, Sun hours or Minutes lost, with a legend and a hover readout. Sunrise and sunset are shown relative to the pin, in bands that adapt to the terrain (10 min up to 2 h) with a slider to override the width; opacity is fixed.
   - Computed by shadow casting (spec, Computation §5) for 6 × 6 km around the pin on the 10 m elevation, nested in a 20 × 20 km sweep on the ~40 m ring for shadows from outside, in 2-minute steps.
   - Test: the overlay agrees with point queries within 3 minutes at sample cells of a synthetic valley.

If the browser is refused access to a data source, this step finds out. A small script on the laptop then downloads that layer instead.

**Play-around checks**

- [ ] Flat places (a beach, the Great Plains): terrain times within a minute or two of flat-horizon times.
- [ ] A mountain top: sunrise slightly earlier than flat, because the skyline sits below horizontal.
- [ ] Deep places: Yosemite Valley, the Grand Canyon floor, a valley near home: late sunrise, early sunset, by plausible amounts.
- [ ] Horizon chart against a photo of a skyline you know: peaks and gaps in the right directions and heights.
- [ ] Winter vs summer at the same spot: the differences make sense (lower winter sun, longer shadows).
- [ ] A point query takes under about 2 seconds on the laptop.
- [ ] Overlay at a few of the same places: the hover value at the pin is within a few minutes of the point query.
- [ ] Overlay shading matches what you know: north-facing slopes in winter shaded or hatched, open ridges and south-facing benches lit early.

Done when about 10 places you know look right.

## Step 2: on the iPhone

Question: does the app install and keep working with no network?

**Build**

1. A manifest and a service worker that stores every app file on the phone at install.
2. A "Download this area" button: a 20 × 20 km box around the current point (elevation near and far, plus topo tiles), stored on the phone. The app asks Safari to keep it, and shows the size and a "Ready offline" badge.
3. A clear online/offline indicator, and sun times computed from stored data when offline.
4. The overlay works offline as well. The area package must include the ~40 m ring for the swept square around the area, not just the area itself.

**Install (once)**

1. Make an HTTPS certificate for `yourlaptop.local` with mkcert; install mkcert's root certificate on the iPhone and turn on full trust (Settings → General → About → Certificate Trust Settings).
2. Serve a production build at `https://yourlaptop.local` on a fixed port.
3. Open it in Safari on the iPhone, then Share → Add to Home Screen.

**Checks**

- [ ] Location works in the installed app.
- [ ] Download an area near home over Wi-Fi; note the size and time taken.
- [ ] Airplane mode on: the app opens, the map shows the area, and sun times appear for your location.
- [ ] After a phone restart: same.
- [ ] After a week without opening it: same, and the area is still there.
- [ ] A point query on the phone takes under about 2 seconds.
- [ ] The overlay appears in airplane mode; note how long it takes on the phone (laptop: about 1 s).
- [ ] Back on home Wi-Fi with a new app version: the update arrives and the area is still there.

Done when all checks pass.

## Step 3: local trips

Question: are the predicted times close to what you see at camp, and is the difference from flat-horizon times big enough to matter?

**Build**

1. A "Log sun" button with two choices, "sun arrived" and "sun left". It stores the time, GPS position and accuracy, the app's prediction for that spot, and an optional note.
2. An option to attach a photo of the skyline in the sun's direction.
3. Export of the log as a CSV file, to share from the phone to the laptop.

**On each trip**

- Before leaving: download the areas, and check the "Ready offline" badge.
- At camp: press "Log sun" when direct sunlight reaches or leaves your spot. Watch shadows or the ground, never the sun itself.
- Log both ends of the day where you can; a missed one is fine.
- Optional: before choosing a pitch, look at the overlay. Note whether it pointed to a sunnier or shadier spot nearby, and whether that turned out true.

Aim for 10 or more observations over a few trips, mixing open spots and spots in valleys.

**Back home**

| Look at | Good result |
| --- | --- |
| Error = predicted − logged, per observation | Median within ±5 min at open spots |
| Terrain vs flat-horizon times at your campsites | Often more than 15 min apart, so the app adds something |
| Large misses | Explained by the horizon chart vs the skyline photo (trees, a close ridge, a GPS error) |
| Overlay at camp | It pointed to spots that really got sun earlier or kept it longer |

**Decision:** if the times are close and the difference matters, go on to the build milestones in the spec. If the times are off, find the cause first. If terrain rarely changes the times where you camp, stop or narrow the idea to canyons and deep valleys.

## Working with Claude Code

Use Claude Code on the laptop, with one fresh session per step. Start each one by pointing it at the spec and this plan, exported as Markdown into a `docs/` folder.

| Work | Model |
| --- | --- |
| Engine: elevation reading, skyline, sun position, crossings, shadow casting, and their tests | Opus |
| Map, panels, horizon chart, overlay layer, offline storage, sun log | Sonnet |
| Reviewing the trip results in step 3 | Opus |

Ask for the engine tests before the engine code: the flat-terrain and synthetic-wall cases are what make a plausible-looking answer trustworthy.
