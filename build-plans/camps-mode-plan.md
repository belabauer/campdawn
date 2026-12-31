# campdawn plan: Camps mode (merging in Campspur)

Dec 31, 2026 · steps 1–4 and 6 done and published from `main` · step 5 dropped · the offline search and the upgrade of saved areas are not yet checked on an iPhone

## Overview

Campspur (`~/projects/campsite-finder`) finds promising dispersed campsites on unpaved roads on US public land. This plan merges it into campdawn as a second mode, **Camps**, next to **Sun**. Campspur's repository is kept, private. Both modes share one map, one location, one set of downloaded areas and one installed app.

**Goals**

- Everything Campspur does today works in campdawn, on the desktop website as well as on the phone (see [Feature checklist](#feature-checklist)). The one deliberate exception is the largest search size.
- Search results for the same area are unchanged.
- One area download serves both modes, so a campsite search works with no signal.
- Link the modes: see the sun at a found spot, and filter spots by morning sun.

**Non-goals**

- Whether camping is allowed. Camps mode finds promising spots; checking the rules stays with the user, and the app says so.
- Features Campspur planned but never built: presets, a spot details view, GPX export, copying coordinates, the text search box, views, trees, nearness to water, road roughness. They come after this, built once, inside campdawn.
- Offline aerial photos.

**Starting point (Dec 31, 2026):** campdawn's 45 tests and Campspur's 25 tests pass. Both use TypeScript, Vite, MapLibre 6, geotiff and USGS 3DEP. `net.ts` is identical in the two; `dem.ts`, `geo.ts` and `dem-loader.ts` have drifted apart. Campspur's repository is now private and its site is no longer published.

## Settled

- **Campspur is kept.** Its repository stays private and its site unpublished; nothing of it is deleted.
- **One window size: 20 × 20 km (about 12 × 12 mi).** It is the largest Camps search (Campspur allows 30 × 30 km) and the size of a downloaded area. The 10 × 10 km choice goes away; areas already downloaded at that size keep working.
- **Miles and feet in both modes**, with no units setting. The code keeps working in metres. campdawn's elevations, distances, map scale and area sizes change from metric.

## Design

### Modes

A **Sun / Camps** switch at the top of the panel. The last mode is remembered (`campdawn:mode`).

| | Shared | Sun mode | Camps mode |
| --- | --- | --- | --- |
| Map | all of it: topo/aerial, pin, sun overlay, roads, public land, searched area, match dots, numbered spots, legends, offline area outlines | | |
| Panel | bottom sheet, offline areas, help, update notice | sun times, date, horizon chart | filters, search button, status, ranked results |
| Tap on the map | on a spot, shows its details and sun times | elsewhere, moves the pin | elsewhere, the overlay's value if it is on |

Switching modes changes the panel only; the map stays as it is (changed after trying step 3: campsites found in Camps should stay visible in Sun).

**Desktop** (wider than 800 px). The map fills the window beside campdawn's side panel, which is on the right (Campspur's is on the left) and 360–460 px wide. The switch sits at its top. In Camps mode the panel holds the filters, the search button, the status and the ranked list, in that order, with offline areas below. The sun chip and topo/aerial sit side by side at the top left of the map; the Camps legend takes the bottom right. Camps styles need a dark version, which Campspur does not have. Campspur's phone layout starts at 700 px today and moves to campdawn's 800 px.

**Phone.** campdawn's sheet (`src/ui/sheet.ts`) serves both modes, with each mode saying where its peek line is. One difference matters: campdawn's map fills the screen behind the sheet, while Campspur ends its map where the sheet begins. "Search this view" must therefore search only the part of the map not covered by the sheet.

**Links.** Existing `#lat,lon,date` links keep opening Sun mode. Camps mode uses `#camps,zoom,lat,lon`, updated as the map moves. Old Campspur bookmarks are not carried over: the site they point to is gone.

**First visit.** A first visit that opens in Camps mode starts at Flagstaff, as Campspur does. Sun mode keeps its Yosemite example, which is Park Service land that the default Camps filters leave out.

### Linking the modes

- **Sun times on a spot.** A spot's popup gives its sunrise and sunset behind the terrain and moves the pin there: at once in Sun mode, on a button in Camps mode (it can cost a download). **Open in Sun mode** shows the horizon chart.
- **Morning sun** filter: "direct sun by 8:00" on a chosen date. It runs only on spots that already pass every other filter, in rank order, until 20 are listed or 100 have been tried. The date is the same one Sun mode uses.
- **Same terrain, same times.** The filter uses a downloaded area when one covers the search, otherwise three elevation rings around the searched area, held in memory. Point queries inside the searched area use those rings too.

### Code layout

```
src/engine/            shared: dem, dem-loader, geo, net, store, area
src/engine/camps/      roads, candidates, distance, deadends, terrain, land, water,
                       search, spec, fetch, cache, pipeline, stored, worker
src/engine/            sun: horizon, crossings, overlay, time, sun, morning, worker
src/ui/                shell: main, map-ui, sheet, offline, help, tiles, mode, link, units, dom, notices
src/ui/sun/            panel, chart, sun-layer, controls
src/ui/camps/          panel, layers, legend
scripts/search.ts      `npm run search`
tests/camps/           Campspur's tests
```

- **Merging the shared files.** `geo.ts` takes the union of both. `dem.ts` keeps campdawn's `cropGrid` and `DemTier`. `dem-loader.ts` gets one `loadBox(box, source, overview)` holding the tile reading; `loadTier` and Campspur's `loadDem` become thin callers of it.
- **Its own worker.** Camps mode keeps Campspur's worker instead of joining the sun engine's queue. A search that takes many seconds then cannot hold up a sun query, a crash affects one mode, and the worker can be stopped to free memory (the results stay on screen, and the next filter change reloads the area from the cache). The cost: area elevation can be in memory twice.
- `main.ts` (about 500 lines, assumes one mode) is split into the shell and the Sun panel before any Camps code arrives.

### Downloads and offline

One "Download area" stores everything for both modes.

| Data | Today | Change |
| --- | --- | --- |
| Elevation rings (10 m, 40 m, 120 m) | stored | none: the 20 m search grid is built from them |
| Topo tiles, zoom 8–15 | stored | none |
| Roads and water (Overpass) | not stored | new, with Campspur's margins: all drivable roads 5 km beyond the area, main roads 10 km |
| Land status (BLM) | not stored | new |

- **Size.** Roads and land for a 20 × 20 km area are 1.6–2.0 MB gzipped (two areas near Flagstaff), on top of the 20–25 MB an area takes today.
- **Search grid.** Sample the stored 10 m ring at 20 m cell centres. Outside it (the search needs 2.5 km beyond the area, about a third of the grid) sample the 40 m ring. Checked in step 1.
- **Storage.** A new `layers` store, keyed `<areaId>/<name>`, holding gzipped JSON. The database goes from version 1 to 2. The upgrade only adds the store, so existing areas stay. `deleteArea` must remove the layers too. After the upgrade, older app code can no longer open the database, so this change cannot simply be reverted.
- **Failures.** Elevation and tiles behave as today. Roads and land are fetched last. If they fail, the area is kept and marked "Sun only", with an **Add campsite data** button. Areas downloaded before this change show the same button.
- **Search area.** "Search this view" takes the visible map, limited to the middle 20 × 20 km. Offline it is also clipped to one downloaded area.
- **Online.** Camps mode fetches as Campspur does today, keeping its 30-day cache. Stored areas do not expire; each shows its download date.

### Things that change for existing campdawn users

- **Units and area size.** As under Settled: miles and feet, and one area size.
- **Credits.** Add OpenStreetMap (ODbL) and BLM to the map attribution, help and README, which now say USGS public domain only.
- **Wording.** Help, README and the manifest description mention campsite search and the note about camping rules.

## Feature checklist

What Campspur does today, read from its code. Each is checked on the desktop website and at phone width before step 3 is merged. Ticked items were checked on the branch in a desktop browser, at laptop size or emulated phone size (not yet on an iPhone).

**Filters**

- [x] Land: Forest Service, BLM (both on by default), Park Service, State, Other public
- [x] At least N mi from pavement (default 1, steps of 0.25, up to 6)
- [x] Prefer farther from pavement
- [x] At most N mi of unpaved driving (empty means any)
- [x] Prefer dead-end roads
- [x] Ground slope up to N° (default 5)
- [x] Terrain: ridge, valley, flat, hillside (none ticked means any)
- [x] Changing a filter updates the results at once, with no new download

**Running a search**

- [x] "Search this view", disabled while the map or a download is loading
- [ ] Progress messages; a new search cancels the running one
- [x] The searched area's size, noting when only the middle of the view was used
- [x] Load time, and which data came from the cache
- [x] How many roadside points match, out of how many considered
- [x] When nothing matches, which requirement removed the most, or that there are no unpaved roads on the chosen land
- [ ] A busy road server is retried after 30 s; errors are shown in words
- [x] Downloads cached for 30 days

**Results**

- [x] The best 20, numbered
- [x] Each shows terrain position, distance from pavement, unpaved driving distance, slope, elevation, road name, dead end, land manager, score and coordinates
- [ ] Warnings: surface unknown, restricted access, 4WD only, rough road
- [x] Hovering a result highlights its marker (desktop)
- [x] Clicking a result zooms to it and opens its popup
- [x] A marker's popup repeats the details, with "Open in Google Maps"
- [x] Road names are shown as plain text only (anyone can edit them in OpenStreetMap)

**Map**

- [x] Roads coloured by surface: unpaved, unknown, paved
- [x] Public land shaded by manager
- [x] Dashed outline of the searched area
- [x] A dot for every matching point; dots can be hidden, and the choice is remembered
- [x] Legend: can be closed, remembers that, starts closed on a phone
- [x] Topo and aerial basemaps
- [x] Zoom buttons, compass, scale in miles
- [x] The map position is in the address, so a view can be bookmarked

**Around the app**

- [x] The note that it does not check whether camping is allowed
- [x] Phone sheet: minimize, half and full, by drag, tap or keyboard
- [x] `npm run search -- west south east north miles` from the terminal

Not ticked: the code for these came over unchanged, but the situations did not come up. Progress and the rough-road warning were seen; a cancelled search, a busy server and the other three warnings were not.

## Steps

Pushing to `main` publishes the site, so each step is built on a branch and merged when its exit check passes. The plan was to merge step 3 together with step 4, so the published app never has a Camps mode that fails offline. Step 4 was built after step 6; publishing is still to be decided. Every code step ends with `npm test` and `npm run build` passing.

### 1. Check the two risks

No app changes.

- **Offline elevation.** A script runs a 20 × 20 km search near Flagstaff twice: on today's 20 m data, and on a 20 m grid built from 10 m and 40 m data that has been through `packElevation`. Compare terrain class and slope for every candidate, and the top 20.
- **Phone memory.** Campspur is no longer published, so serve it from the computer: in its folder run `npm run build`, then `npx vite preview --host`, and open port 4180 at the computer's IP address on the iPhone, on the same Wi-Fi. Zoom until "Search this view" reports about 12 × 12 mi and search three times in different places. A 20 × 20 km search works on about 1.8 million elevation cells in several arrays.

**Exit:** at least 95% of candidates keep their terrain class, at least 18 of the top 20 have a match within 400 m, and the phone search completes each time. If elevation fails, store a 20 m layer per area. If memory fails, reduce what the analysis holds at once before shrinking the window.

**Results so far (Dec 31, 2026)**

Offline elevation **passes**. Two 20 × 20 km areas, the second in canyon country. Both runs used the same roads and land; the offline grid came from campdawn's own loader and packing.

| Measure | 35.135, −111.75 | 34.93, −111.80 |
| --- | --- | --- |
| Candidates | 6,615 | 3,058 |
| Same terrain class | 98.8% | 99.0% |
| Same side of the 5° slope limit | 99.7% | 99.4% |
| Elevation difference, median / 95th percentile | 0.07 / 1.7 m | 0.24 / 4.1 m |
| Top 20 within 400 m: default filters | 19 | 18 |
| Top 20 within 400 m: prefer farther, ridge | 19, 19 | 19, 19 |

With valley required, all of the first list (15 spots, then 7) had a match.

Phone memory **passes**: the searches completed on the iPhone. In Node on the laptop the analysis added 130–160 MB at its peak, once 380 MB, depending on when memory was reclaimed.

That memory is working space, not download. With no cache, a 20 × 20 km search at 35.135, −111.75 downloads 9.7 MB of elevation, 7.8 MB of roads (the road server sent them uncompressed; 1.3 MB compressed) and 0.9 MB of land status. A campdawn sun query at the same point downloads 34.5 MB.

### 2. Split campdawn into shell and Sun mode

Move code only. Make the sheet and the offline panel independent of what the Sun panel contains.

**Exit:** all tests pass unchanged; in the browser at laptop and phone widths, point queries, date changes, the overlay, offline areas and help behave as before.

### 3. Camps mode, online

- Move Campspur's engine, tests and search script; merge the shared files.
- Add the mode switch, the Camps panel and map layers, the worker, the link format and the credits.
- Set the largest search and the download size to 20 × 20 km, and change Sun mode to miles and feet.
- Change the `User-Agent` in `fetch.ts` and the storage key names to campdawn's.
- In `terrain.ts`, build the slope averaging table once instead of twice (saves about 22 MB while analysing, same results).

**Exit:** all 70 tests pass; the same area gives the same top 20 in Campspur and in campdawn; a sun query answers while a search is downloading; every item in the feature checklist is ticked at laptop and phone widths.

**Done on the branch (Dec 31, 2026).** 70 tests pass. On two areas near Flagstaff every candidate and the top 20 are identical to Campspur's. A sun query answered in 0.2 s (elevation already loaded) while a search was downloading. A 12 × 12 mi area downloaded in Camps mode (18 MB) served Sun mode from storage.

Differences from the design: on phones the Camps sheet's half height is 45% of the screen (Sun keeps 55%), so more of the map is searched; a picked spot is placed below the middle there so its popup fits; a link typed while the app is open now switches to its mode.

### 4. Offline campsite search

- Database version 2 and the `layers` store; download and delete them with the area.
- **Add campsite data** for existing areas.
- Build the search grid from stored rings.
- Size estimate and area list show the campsite data.

**Tests added:** grid built from rings matches a synthetic surface; layers survive packing round-trips; a failed roads download keeps the area.

**Exit:** with the network off, a downloaded area gives sun times and a campsite search, including after a reload. An area made with the old version still works after the upgrade, checked on the iPhone.

**Done on the branch (Dec 31, 2026), except the iPhone check.** 80 tests pass. In a headless Chrome on the laptop, an area downloaded with the previous build survived the upgrade and took campsite data (2.1 MB). With no server and no outside hosts, after a reload, it ran a search (about 1 s), the morning sun filter and Sun mode. A fresh download was 22 MB, and deleting it removed its roads and land.

Differences from the design: a downloaded area that holds the whole search answers it even online, so a weak signal costs nothing there; to get newer roads, download the area again. A search whose download fails while the device reads as online also falls back to a downloaded area that holds part of the view. The search cache keeps the latest 4 areas.

### 5. Remove Campspur

**Dropped** (Dec 31, 2026). The repository is private and there is nothing wrong with keeping it.

### 6. Connect the modes

- Sun times on spot details.
- **Morning sun** filter. Inside a downloaded area it reads stored data. Online it needs the elevation rings for the searched area (34–54 MB downloaded near Flagstaff, depending on the area). It first asked before loading them; that second step was removed, so ticking the filter is the go-ahead.

**Tests added:** on synthetic terrain, the filter keeps the east-facing spot and drops the one behind a ridge; it stops after 20 passes or 100 tries; clock times across a change of clocks.

**Exit:** a filtered spot's sunrise matches what Sun mode shows for it.

**Done on the branch (Dec 31, 2026).** 74 tests pass. Near Flagstaff, three filtered spots gave the same sunrise and sunset in Sun mode, one of them also after a reload with Sun mode loading its own terrain. In a desktop browser, checking 61 spots after a change of time took about 7 s with the terrain loaded. Not tried: an iPhone (speed and memory), and the filter over a downloaded area.

## Open questions

Each has a default, so none blocks step 1.

1. **Campspur's history and plan.** campdawn's repository is public; Campspur's is private. The code was copied in without its history; the history and `PLAN.md` stay with Campspur.
2. **Licence.** Campspur has no licence file. Default: the moved code takes campdawn's MIT OR Apache-2.0, which makes it public under that licence.
3. **Overpass load.** It is a shared free service. Default: one request per area and the existing 30 s back-off; if other people start using the app heavily, prepare road files instead.
