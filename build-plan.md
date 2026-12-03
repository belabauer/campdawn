# Build plan: milestones 1–5

Dec 3, 2026 · updated: the sun overlay prototype and some engine work were done in Phase 0

## Overview

After a go from Phase 0, four milestones take the prototype to a v1 you can rely on in the field, in roughly 7–10 working weeks. A fifth holds optional work for later. Each one starts from the code the previous one left, so they run in order.

1. **M1 Engine hardening** (1–2 weeks): the Phase 0 engine made complete and robust.
2. **M2 Offline MVP** (2–3 weeks): the four screens and proper area downloads, tested in the laptop browser.
3. **M3 On the phone** (1 week + a trip): iPhone polish, then a 3-day trip with no signal.
4. **M4 v1 overlay** (2–3 weeks): scale the Phase 0 overlay prototype to downloaded areas, plus spot query and saved spots.
5. **M5 Later** (pick as needed): static hosting, coverage outside the US, WebAssembly, Android.

**Change of order:** the sun overlay was pulled forward into Phase 0 step 1. That prototype is a CPU shadow caster in the Web Worker with four modes, a banded legend and a hover readout, covering 12 × 12 km around a pin from online data. M4 now starts from it instead of from scratch. Phase 0 also built two M1 items, marked below.

Every milestone ends with its tests passing and a short entry in `docs/changelog.md`. The durations are rough guesses for planning, not commitments.

## M1 Engine hardening

Goal: the engine handles every case the spec names, runs off the main thread, and stays within the error Phase 0 measured.

**Tasks**

1. **Split horizon from sun.** *Done in Phase 0.* The skyline at a point does not depend on the date, so it is computed once; changing the date only reruns the cheap sun part.
2. **Sun windows.** Report every lit interval, not just first and last. Ignore flickers shorter than 1 minute where the sun grazes a ridge.
3. **Edge cases.** No direct sun all day; sun all day (Alaska in summer); daylight-saving changeover days; points near the edges of USGS 1° tiles, where several tiles must be stitched; missing elevation cells, filled from the 1 arc-second model.
4. **Settings in the engine.** Observer eye height (default 1.7 m) and far-field range (default 100 km, 50 km allowed).
5. **Confidence hint.** Return "normal" or "low" with a reason: low when the skyline at the crossing is within 300 m, or when filled cells lie on the ray.
6. **Web Worker.** *Done in Phase 0* for the horizon and the overlay. What's left: check it on the iPhone.
7. **Regression set.** Turn the Phase 0 trip log into a test file: each observation must stay within its Phase 0 error plus 1 minute.

**Tests added**

- Synthetic wall with a notch: the notch produces a sun window of the expected length.
- Synthetic pit deeper than the sun ever climbs: "no direct sun" result.
- A point exactly on a tile corner gives the same skyline as a point 1 m away.
- Fairbanks in June: sun all day handled; a DST changeover date gives correct local times.

**Exit:** all tests pass, including the regression set; a point query takes under 2 s on the iPhone, off the main thread.

## M2 Offline MVP

Goal: the four screens from the spec, proper area downloads, and everything working in the laptop browser with the network off.

**Decide first:** the area file format. Recommended: one zip-style archive per area holding a manifest, the DEM blocks and the topo tiles, stored in OPFS. One file keeps delete, export and re-import simple.

**Tasks**

1. **App shell:** four screens (Today, Horizon, Map, Offline areas) plus Settings, with bottom-tab navigation sized for a phone.
2. **Today screen:** the two big times with flat-horizon times and minutes lost, the sun-window strip, date chips, and the status line (GPS accuracy, data source, confidence).
3. **Horizon screen:** an SVG skyline chart with the sun's path for the date, the crossings marked, and optional solstice paths.
4. **Map screen:** USGS topo tiles, plus an OpenStreetMap layer for trails, campsites and water; tap a point to open the Today view for it; attribution shown.
5. **Area manager:** pick an area by box, radius or GPX track; show the size estimate; download through a queue that resumes after interruptions; request persistent storage; "Ready offline" badge; delete; export and import.
6. **Online mode:** stream tiles on demand into a capped cache (default 500 MB, least-recently-used evicted).
7. **Offline time zones:** bundle simplified US time-zone boundaries and convert UTC results to local time.
8. **Service worker:** precache every app file at install (for example with vite-plugin-pwa); runtime caching for streamed tiles.
9. **No-area fallback:** flat-horizon times, clearly labelled, and the nearest downloaded area.

**Tests added**

- Playwright end-to-end tests on desktop Chrome and WebKit (close to iPhone Safari): download an area, go offline, reload, get sun times.
- An interrupted download resumes and ends with a valid area.
- Unit tests for the area archive: write, read back, and checksum.

**Exit:** every MVP feature works in the laptop browser with the network off, and the end-to-end tests pass in WebKit.

## M3 On the phone

Goal: the MVP feels like a real app on the iPhone and survives a 3-day trip with no signal.

**Tasks**

1. **Install polish:** app icons and Apple touch icons, launch screen, standalone display, and a theme colour that suits the dark theme.
2. **iPhone layout:** safe-area insets around the notch and home bar, large type for the two key times, dark theme for night use, comfortable touch targets.
3. **Updates:** when the laptop is reachable, check for a new version; show "Update available"; apply it on the next launch without touching stored areas.
4. **Storage safety:** show whether persistent storage was granted; export areas to the Files app and re-import them; warn before a trip if an area is not "Ready offline".
5. **Battery:** one location fix per request, no background tracking; the engine idles when the app is hidden.
6. **Pre-trip checklist screen:** areas ready, storage granted, app version, last test time.

**Field test**

- [ ] Flight-mode pass at home (the release checklist from the spec).
- [ ] A 3-day trip with no signal: the app opens and gives times every day.
- [ ] Log sun times as in Phase 0; add them to the regression set.
- [ ] Note anything confusing or slow in the field; fix before M4.

**Exit:** the 3-day trip passes with no failures that need the laptop.

## M4 v1 overlay

Goal: the sun-shading map over a downloaded area, plus spot query, saved spots and the observer-height setting.

**Starting point (from Phase 0):**
- `src/engine/overlay.ts` is the CPU reference caster, with a test against point queries.
- `src/ui/sun-layer.ts` holds the four modes, adaptive pin-relative bands with a band-width slider, hatching and the legend; opacity is fixed.
- Date changes recompute in the worker and keep the old layer until the new one is ready.

**Tasks**

1. **Reference shadow caster (CPU, TypeScript).** Prototype done in Phase 0. Scale it from 6 × 6 km at 10 m (nested in a 20 × 20 km sweep at ~40 m) around a pin to the whole downloaded area: 30 m grid, about 670 × 670 cells for 20 × 20 km. Replace the single far-field horizon at the centre with far-field elevation at the edges, and read from the stored area so it works offline.
2. **Measure on the iPhone.** If the CPU version already meets 10 s for a full overlay, keep it and skip step 3.
3. **Fast path.** Port the sweep to a WebGPU compute shader and keep the CPU version as the fallback. If WebGPU is missing and the CPU path is too slow, move the sweep to Rust/WebAssembly (see M5).
4. **Time stepping:** done in Phase 0 (2-minute steps, first-lit, last-lit and sun hours per cell, skipping steps while the sun is below the far skyline). Optional: limit to the morning and evening windows if the iPhone needs the time.
5. **Map layer:** modes, bands, legend, opacity and hatching are done in Phase 0 (colourised on the CPU into an image layer). Move colouring to a custom GPU layer only if the larger grid makes switching modes slow.
6. **Isochrones:** optional lines every 30 minutes, traced from the grid (marching squares).
7. **Date changes:** done in Phase 0.
8. **Spot query:** tap any point for a bottom sheet with its times, horizon chart, and distance and climb from you.
9. **Saved spots:** name and save points (IndexedDB), show them as pins, compare their times side by side.
10. **Observer height** in Settings, wired to the engine.

**Tests added**

- The overlay agrees with point queries at 100 random cells within one time step (2 minutes). Phase 0 checks 25 cells of a synthetic valley within 3 minutes; extend it to real stored areas.
- The GPU and CPU shadow casters produce identical masks for the same input.
- A synthetic valley: the east-facing slope gets morning sun first, the west-facing slope keeps evening sun longest.

**Exit:** the overlay builds in under 10 s on the iPhone, the agreement test passes, and one trip uses the overlay to pick a campsite.

## M5 Later options

These are independent. Pick one only when a real need shows up.

| Option | When | Main work |
| --- | --- | --- |
| Free static host (e.g. GitHub Pages) | Updating through the laptop gets annoying | Build and deploy from CI to a fixed HTTPS address. Stored areas belong to the old address, so reinstall and re-import exported areas once. |
| Rust/WebAssembly engine | The overlay is too slow without WebGPU | Port the horizon and shadow sweep to a Rust crate built with wasm-pack; the TypeScript engine's tests become its reference. |
| Multi-day view | Longer trips | Sun times for each night of an itinerary, using the cached skylines. |
| Coverage outside the US | Trips abroad | Copernicus GLO-30/90 as the elevation source by region. A base map is the hard part: OpenTopoMap forbids bulk downloads, so a self-built topo map (hillshade and contours from the elevation data plus OpenStreetMap) is needed, and that probably needs hosting. World time zones. |
| Android | Someone wants it | Test in Chrome on Android; most of the app should work unchanged. |
| Commercial version | A decision to sell | Self-hosted copies of the data instead of the free public services; see the Decided table in the spec. |

## Working with Claude Code

Keep each session to one numbered task or a few small ones, with `docs/` holding the spec, the Phase 0 plan and this plan. A `CLAUDE.md` in the repository tells every session where the docs are, how to run the tests, and the conventions (UTC inside the engine, azimuth clockwise from north, data addresses only in `config/sources.json`).

| Milestone | Mostly | Model |
| --- | --- | --- |
| M1 Engine hardening | Geometry, edge cases, tests | Opus |
| M2 Offline MVP | Screens, storage, service worker | Sonnet; Opus for the area archive and download queue |
| M3 On the phone | Polish, update flow | Sonnet |
| M4 v1 overlay | Shadow casting, GPU shader | Opus; Sonnet for the map layer UI, saved spots, settings |
| M5 Later | Varies | Opus for a WebAssembly port; Sonnet for hosting and Android |

For each task: ask for the tests first, run them yourself, commit when they pass, then start a fresh session for the next task.
