# campdawn

Two tools on one topo map, switched at the top of the panel:

- **Sun:** when does direct sun actually reach a spot, given the surrounding terrain? Terrain-aware sunrise and sunset next to the flat-horizon times, sun windows, and a 360° horizon chart.
- **Camps:** promising dispersed campsites on unpaved roads on US public land, ranked by your filters, with sunrise and sunset for each spot and an optional "direct sun by" filter. It does not check whether camping is allowed.

Licensed under MIT OR Apache-2.0. Data: USGS 3DEP elevation and The National Map basemap and imagery (public domain), so it covers the United States only; roads and water © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL); land status from the BLM Surface Management Agency layer.

## Install on an iPhone

1. Open **https://belabauer.github.io/campdawn/** in Safari.
2. Share → Add to Home Screen, with "Open as Web App" on.
3. Open the installed app, tap a spot or use your location, and download an area for offline use while on Wi-Fi.

The installed app gives the map, sun times and campsite search with no network inside downloaded areas. It picks up new versions by itself when online. It also runs in any desktop browser at the same address.

## Run it

Needs Node 22.

```bash
npm install
npm run dev          # http://localhost:5173
npm test             # engine tests
npm run search       # campsite search around Flagstaff from the terminal, cached in .cache/
                     # or: npm run search -- west south east north miles-from-pavement
npm run query -- 37.7456 -119.5936 2026-12-21   # point query from the terminal
npm run phone        # production build, served at port 4173 (HTTPS once certs/ exists)
```

Links keep the point and date: `http://localhost:5173/#37.74560,-119.59360,2026-12-21`. Camps mode keeps the map view: `#camps,10.60,35.1300,-111.7500`.

Every push to `main` is built, tested and published to GitHub Pages by `.github/workflows/pages.yml`.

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
- `src/engine/crossings.ts`: sun sampled every minute, transitions bisected to 5 s. "Lit" means the apparent upper limb clears the skyline. Flat-horizon times use the textbook −0.833° convention (same as NOAA and USNO). Because of the 1-minute sampling, a sun window shorter than about a minute (a glimpse through a narrow notch) can be missed.
- `src/engine/worker.ts`: elevation loading and the horizon run in a Web Worker; changing the date only recomputes the cheap sun part.
- `src/engine/overlay.ts` + `src/ui/sun/sun-layer.ts`: optional **sun overlay** on the map. It covers 6 × 6 km around the pin at the full 10 m resolution (the same data as the point query) and works by shadow casting, one sweep along the sun direction per 2-minute step. Each step first sweeps a coarser 20 × 20 km square at ~40 m, only to get the shadows that terrain outside the 6 km square casts into it; the 10 m sweep starts from those. Terrain beyond 20 × 20 km comes in through a far-field horizon seen from the pin. About 1–2 s on a laptop (`scripts/bench-overlay.ts` times it at a real place). Modes are sunrise, sunset, sun hours and minutes lost. Sunrise and sunset are compared with the pin's own overlay cell, so the pin's surroundings read "about the same" (it normally matches the panel within a few minutes; the legend notes a gap over 5 min) on a diverging scale: "about the same" in the middle, six bands each way, the last open-ended. Band widths adapt to the terrain within 1 km of the pin (10 min to 2 h), and for one pin they only grow, so dates stay comparable. A "Band width" slider in the panel overrides the width (it starts at the auto value; "auto" resets it). Minutes lost uses the same widths; sun hours use 1-hour bands. Cells that get no direct sun are hatched. A chip at the top left of the map picks the mode; a colour bar below the chip is the legend (tap it for every band, × hides it) and shows the value under the mouse. With the overlay on, tapping the map shows the value there and a "Move pin here" button; with it off, a tap moves the pin. Opacity is fixed at 55%. The overlay agrees with full point queries within 3 min (test), and at Yosemite Lodge on 21 Dec it gives 10:36 against 10:39.
- **Offline areas** (`src/engine/area.ts`, `src/engine/store.ts`, `src/ui/offline.ts`): the download button stores a 20 × 20 km (about 12 × 12 mi) square around the pin in Sun mode, or around the middle of the map in Camps mode: the 10 m ring over the area, the ~40 m ring 20 km beyond it, the ~120 m ring 100 km beyond it, the topo map at zoom 8–15, and, for campsite search, roads, water and land status (gzipped, about 2 MB; an area saved without them has an **Add campsite data** button). Elevation is packed as quarter-metre integers, delta-coded per row and gzipped. An area is about 20–25 MB. Everything lives in IndexedDB (not OPFS, which Safari only partly supports for writing). The app asks the browser for persistent storage. Inside an area, point queries and the overlay read only stored data; map tiles come from storage first, and zoom 16+ is drawn by enlarging stored zoom-15 tiles when offline. Areas are outlined on the map and can be deleted. Offline with no area for a spot, the panel shows flat-horizon times, clearly labelled. A download that fails is removed rather than kept half-finished. If iOS drops the storage connection while the app sleeps, it is reopened.
- **Layout** (`src/ui/sheet.ts`, `src/ui/map-ui.ts`): on a phone the map fills the screen and the panel is a bottom sheet. Minimized, only its grip shows; one step up shows the mode switch and the sun times and date (in Camps mode, the search button and status, with the map ending where the sheet begins); drag or tap the handle for the details, the overlay settings and offline areas. The map buttons at the top right are "Use my location", "Offline areas" and "?" (help). On a laptop the panel sits beside the map.
- **Help and install** (`src/ui/help.ts`): the "?" sheet explains the app and shows install steps for the device it is on (iPhone Safari, other iPhone browsers, Android, desktop). On a phone that is not running the installed app, a banner at the top offers the steps (or, where the browser supports it, a real Install button); dismissing it hides it for 30 days. After a download outside the installed app on iPhone, the result line explains why to install: Safari may clear site data after about a week without use, and the Home Screen app has its own storage.
- **Installable app**: `public/manifest.webmanifest`, icons in `public/icons/` (drawn by `npm run icons`), and a service worker (`src/sw-template.js`) that the build writes with the exact list of app files, so the installed app opens with no network. The installed app checks for a new build when it opens or comes back to the front; a "new version is ready" line offers a reload. Downloaded areas survive updates.
- **Camps mode** (`src/engine/camps/`, `src/ui/camps/`): "Search this view" takes the visible map, at most the middle 20 × 20 km (about 12 × 12 mi). Its own worker downloads roads and water from OpenStreetMap (Overpass; 5 km beyond the area, main roads 10 km), land status from BLM, and 1/3″ elevation at half resolution (about 20 m cells), then finds points along unpaved roads and ranks them by distance from pavement, slope and terrain position. Filters re-rank without downloading again. Downloads of the latest 4 areas are cached for 30 days. A downloaded area that holds the whole search answers it, online or not; with no connection, or when a download fails, it searches the part of the view inside one, on an elevation grid built from the stored rings (`src/engine/camps/stored.ts`). The **Morning sun** filter (`src/engine/morning.ts`) computes the horizon of each spot down the ranked list until 20 have direct sun by the chosen time or 100 have been tried; outside a downloaded area the search then also loads elevation rings for the searched area (about 35–55 MB).
- Time zones come from a bundled boundary lookup (`@photostructure/tz-lookup`), so they work offline.

## Notes

- **Browser access:** all three USGS sources (1/3″ DEM, 1″ DEM, topo tiles) send `Access-Control-Allow-Origin: *` and support range requests. No laptop helper script is needed.
- **Browser cache:** reading the elevation files through the browser's HTTP cache sometimes returned corrupt range responses (LZW decode errors on repeat visits). Elevation is therefore fetched with `cache: 'no-store'`, every response's length is checked, and loaded grids are kept in memory.
- **Weak signal:** every elevation request has a 15 s time limit and is tried twice. Only a 404/403 counts as "no data here" (sea, abroad); any other failure is reported as a failed download and tried again on the next query, never stored as missing terrain. A new query aborts the one still loading. Map tiles deeper than the stored zoom give the network 4 s before an enlarged stored tile is used.
- **Speed (laptop):** first query at a new place is about 6 s, almost all of it download. Horizon 50–250 ms, sun crossings under 30 ms. Nearby follow-ups reuse the loaded rings.
- **Sample answers** (21 Dec 2026, terrain vs flat horizon):

  | Place | Sunrise | Sunset |
  | --- | --- | --- |
  | Kansas plains (38.5, −98.5) | 07:47 vs 07:47 | 17:15 vs 17:16 |
  | Yosemite Valley, Lower Falls area | 10:39 vs 07:10 (+210 min) | 16:01 vs 16:43 (−42 min) |
  | Phantom Ranch, Grand Canyon floor | 11:07 vs 07:35 (+212 min) | 15:36 vs 17:17 (−102 min) |
  | Mt Whitney summit | 06:50 vs 07:01 (11 min earlier) | 16:53 vs 16:41 (12 min later) |

## Test a local build on a phone

To try changes on a phone before pushing, serve a production build from your computer over HTTPS. Replace `your-computer.local` with your computer's local name (on a Mac: System Settings → General → Sharing → Local hostname).

1. Install [mkcert](https://github.com/FiloSottile/mkcert) and make a certificate (once):
   ```bash
   mkcert -install
   mkdir -p certs && mkcert -cert-file certs/cert.pem -key-file certs/key.pem your-computer.local localhost
   ```
2. Put mkcert's root certificate on the phone (once): AirDrop the file `rootCA.pem` from the folder `mkcert -CAROOT` prints (never `rootCA-key.pem`), install it under Settings → General → VPN & Device Management, then turn on full trust under Settings → General → About → Certificate Trust Settings.
3. Serve the app: `npm run phone`, then open `https://your-computer.local:4173` in Safari on the phone (same Wi-Fi). Share → Add to Home Screen.

## Tests (`npm test`)

- Sun position vs the NREL SPA reference example (elevation, azimuth, refraction).
- Flat-horizon sunrise/sunset vs USNO at Denver, Seattle, Miami, Anchorage and Honolulu, within 1 min; polar day and night.
- Flat synthetic terrain: terrain times equal flat-horizon times within 1 min at six latitudes and dates.
- Ring wall and one-sided ridge at known angles: horizon equals the analytic angle, and sunrise/sunset equal an independent bisection within 1 min.
- Edge cases: no-sun pit, two sun windows around a tower, earlier sunrise from a summit; DST days of 23 h and 25 h.
- Overlay vs point queries at 25 cells of a synthetic valley: within 3 min; the same for a 10 m grid nested in a 40 m outer grid; far-field horizon blocking.
- Offline areas: elevation packing round-trips within 1/8 m and keeps no-data cells; slippy-map tile numbers and tile counts for a 20 × 20 km area.
- Network failures (faked fetch): a 404 means no data and is remembered; a dropped connection, timeout, server error or cut-off body is retried once and reported as a failed download, not remembered, and never becomes "outside coverage".
