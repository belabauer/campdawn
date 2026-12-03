# Terrain Sun

When does direct sun actually reach a spot, given the surrounding terrain? A browser app with a USGS topo map, terrain-aware sunrise and sunset next to the flat-horizon times, sun windows, and a 360° horizon chart. See [spec.md](spec.md) and [phase0-plan.md](phase0-plan.md).

**Status:** Phase 0, step 1 (local website at home) is built. Steps 2 (iPhone install, offline area) and 3 (sun log on trips) are not started.

Licensed under MIT OR Apache-2.0. Data: USGS 3DEP elevation and The National Map basemap (public domain).

## Run it

Node 22 is installed in `~/.local/node` (not on the default PATH):

```bash
export PATH="$HOME/.local/node/bin:$PATH"
npm install
npm run dev          # http://localhost:5173
npm test             # engine tests
npm run query -- 37.7456 -119.5936 2026-12-21   # point query from the terminal
```

Links keep the point and date: `http://localhost:5173/#37.74560,-119.59360,2026-12-21`.

## How it works

- `src/engine/sun.ts`: NOAA solar-position formulas, written from the published equations, plus Saemundsson refraction adjusted for pressure at the observer's altitude.
- `src/engine/dem-loader.ts`: reads USGS 3DEP cloud-optimised GeoTIFFs straight from the public S3 bucket, in windows, in three rings set in `config/sources.json`:

  | Ring | Source | Cell | Typical first download |
  | --- | --- | --- | --- |
  | 0–5 km | 1/3″ DEM, full resolution | ~10 m | ~4–5 MB |
  | 5–20 km | 1/3″ DEM, overview 2 | ~40 m | ~4 MB |
  | 20–100 km | 1″ DEM, overview 2 | ~120 m | ~11 MB |

  Each ring loads a little extra margin, so follow-up taps nearby reuse it ("cached" in the status line).
- `src/engine/horizon.ts`: 1,440 rays (0.25°), steps of one cell growing to 0.5 % of distance, earth curvature and refraction `(1 − k)·d²/2R` with k = 0.13, cells within 2 cells of the observer ignored, eye height 1.7 m. Each ray stops early once no terrain could rise above the current skyline.
- `src/engine/crossings.ts`: sun sampled every minute, transitions bisected to 5 s. "Lit" means the apparent upper limb clears the skyline. Flat-horizon times use the textbook −0.833° convention (same as NOAA and USNO).
- `src/engine/worker.ts`: elevation loading and the horizon run in a Web Worker; changing the date only recomputes the cheap sun part.
- `src/engine/overlay.ts` + `src/ui/sun-layer.ts`: optional **sun overlay** on the map (spec v1 feature, pulled forward). It covers 6 × 6 km around the pin at the full 10 m resolution (the same data as the point query) and works by shadow casting, one sweep along the sun direction per 2-minute step. Each step first sweeps a coarser 20 × 20 km square at ~40 m, only to get the shadows that terrain outside the 6 km square casts into it; the 10 m sweep starts from those. Terrain beyond 20 × 20 km comes in through a far-field horizon seen from the pin. About 1–2 s on a laptop (`scripts/bench-overlay.ts` times it at a real place). Modes are sunrise, sunset, sun hours and minutes lost. Sunrise and sunset are compared with the pin's own overlay cell, so the pin's surroundings read "about the same" (it normally matches the panel within a few minutes; the legend notes a gap over 5 min) on a diverging scale: "about the same" in the middle, six bands each way, the last open-ended. Band widths adapt to the terrain within 1 km of the pin (10 min to 2 h), and for one pin they only grow, so dates stay comparable. A "Bands" slider overrides the width (it starts at the auto value; "auto" resets it). Minutes lost uses the same widths; sun hours use 1-hour bands. Cells that get no direct sun are hatched. A map-toolbar control holds the mode, band slider, legend and a hover readout; opacity is fixed at 55%. The overlay agrees with full point queries within 3 min (test), and at Yosemite Lodge on 21 Dec it gives 10:36 against 10:39.
- Time zones come from a bundled boundary lookup (`@photostructure/tz-lookup`), so they work offline.

## What step 1 found so far

- **Browser access:** all three USGS sources (1/3″ DEM, 1″ DEM, topo tiles) send `Access-Control-Allow-Origin: *` and support range requests. No laptop helper script is needed.
- **Browser cache:** reading the elevation files through the browser's HTTP cache sometimes returned corrupt range responses (LZW decode errors on repeat visits). Elevation is therefore fetched with `cache: 'no-store'`, every response's length is checked, and loaded grids are kept in memory.
- **Speed (laptop):** first query at a new place is about 6 s, almost all of it download. Horizon 50–250 ms, sun crossings under 30 ms. Nearby follow-ups reuse the loaded rings.
- **Sample answers** (21 Dec 2026, terrain vs flat horizon):

  | Place | Sunrise | Sunset |
  | --- | --- | --- |
  | Kansas plains (38.5, −98.5) | 07:47 vs 07:47 | 17:15 vs 17:16 |
  | Yosemite Valley, Lower Falls area | 10:39 vs 07:10 (+210 min) | 16:01 vs 16:43 (−42 min) |
  | Phantom Ranch, Grand Canyon floor | 11:07 vs 07:35 (+212 min) | 15:36 vs 17:17 (−102 min) |
  | Mt Whitney summit | 06:50 vs 07:01 (11 min earlier) | 16:53 vs 16:41 (12 min later) |

- **Spec notes:**
  - Refraction is applied at the sun's upper limb, not its centre. This agrees with the textbook −0.833° on a flat horizon.
  - The far field uses the ~120 m overview of the 1″ DEM rather than a resample to 90 m. That keeps one query near 20 MB.
  - The sunset time I first had for the NREL SPA example was wrong and was corrected against USNO (17:19).

## Tests (`npm test`)

- Sun position vs the NREL SPA reference example (elevation, azimuth, refraction).
- Flat-horizon sunrise/sunset vs USNO at Denver, Seattle, Miami, Anchorage and Honolulu, within 1 min; polar day and night.
- Flat synthetic terrain: terrain times equal flat-horizon times within 1 min at six latitudes and dates.
- Ring wall and one-sided ridge at known angles: horizon equals the analytic angle, and sunrise/sunset equal an independent bisection within 1 min.
- Edge cases: no-sun pit, two sun windows around a tower, earlier sunrise from a summit; DST days of 23 h and 25 h.
- Overlay vs point queries at 25 cells of a synthetic valley: within 3 min; the same for a 10 m grid nested in a 40 m outer grid; far-field horizon blocking.

## Step 1 play-around checks (yours)

- [ ] Flat places (a beach, the Great Plains): terrain within a minute or two of flat.
- [ ] A mountain top: sunrise slightly earlier than flat.
- [ ] Deep places: Yosemite Valley, the Grand Canyon floor, a valley near home.
- [ ] Horizon chart against a photo of a skyline you know.
- [ ] Winter vs summer at the same spot.
- [ ] A point query takes under about 2 seconds (first load at a new place is ~6 s of download; nearby repeats are faster).

Done when about 10 places you know look right.
