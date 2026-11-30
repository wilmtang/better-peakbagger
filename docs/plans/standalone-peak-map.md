# Standalone peak map

**Design and implementation · November 29, 2026**

A hiker can open the extension from any browser tab, choose the map icon beside Photo Topos, find a summit, and check the daylight or weather there. Right-clicking the ridge below the summit answers a different question about that exact spot. Both tasks take place in one extension tab. **View on Peakbagger** is an optional link.

Build the page as one Svelte 5 component tree. The list, selected summit and point readout in the mocks share the same components at desktop and narrow widths. TypeScript controllers own MapLibre, provider requests and extension permissions.

**Peak source.** The same bounded, signed-out request for native markers near Mount Rainier received an HTTP 403 Cloudflare challenge in command-line, Chrome and Firefox tests. The two browsers used fresh profiles with an unpacked extension and all Peakbagger tabs closed. The standalone map uses a packaged CC0 catalog of Wikidata peaks with explicit Peakbagger IDs. The November 29, 2026 snapshot has 9,361 validated entries. Coverage varies, and the panel names Wikidata as the source. **View on Peakbagger** links by ID. [Existing native feed](../../src/maps/peak-markers.ts) · [Wikidata ID property](https://www.wikidata.org/wiki/Property:P3109) · [Catalog refresh](../../scripts/refresh-peak-catalog.mts)

For each feature release, review catalog age and refresh when the snapshot is at least three months old. Run the refresh script once. It uses a bounded Wikidata Query Service export, keeps only one-to-one item and Peakbagger IDs with unambiguous coordinates, and preserves the previous file if validation fails or coverage drops materially. Review the count, new omissions and known IDs before committing a refresh. [Wikidata licensing](https://www.wikidata.org/wiki/Wikidata:Licensing)

## Open the map

![390-pixel popup with the new folded-map button focused between the Photo Topos and Settings buttons. Its tooltip reads Open peak map.](evidence/standalone-peak-map/popup.png)

- In the popup header, use **Photo Topos → Open peak map → Settings** in both visual and keyboard order. The folded-map glyph uses the existing header-button treatment, focus ring, and native accessible name and tooltip **Open peak map**. Keep it available on unrelated tabs and during capture. A launch failure uses the header's reserved status space and leaves focus on the map button. [Popup header](../../popup/popup.html) · [Popup sizing](../../popup/popup.css)
- Open a fixed, packaged top-level page in the current window. Repeated activation returns to the existing map in that window with its camera and selection intact. Serialize overlapping opens. A fresh tab starts at Mount Rainier at the first dot-visible zoom, giving a new visitor a real area to explore without requesting their location.
- A new or directly opened tab shows **Load map**, the first location and the name of the starting basemap provider. **Go to coordinates** changes the starting point locally. Load starts the map and the local catalog lookup. Returning to a loaded tab resumes it. [Basemap selection and attribution](../map-layers.md#vector-basemap-in-2d)

## Explore and select

These first-pass mocks use illustrative terrain, peak names, dates and readings. The controls and WebGL recovery below show the later implementation. The three desktop frames share a 1192 × 684 viewport.

**At a regional scale**, the person can see where they are and decide where to zoom. **Zoom to peaks** advances to the threshold around the current map center. The peak catalog stays out of the visible map at this scale.

![Regional map without peak rings. The Peaks in view rail explains the zoom threshold and provides a Zoom to peaks button.](evidence/standalone-peak-map/regional.png)

**At summit scale**, the same records drive the rings and the alphabetized **Peaks in view** list. Coordinates distinguish peaks with the same name. Selecting either representation opens that summit in the rail. Hit areas extend beyond the painted rings. If several overlap, offer the short list under the pointer. The map and list together give keyboard and touch users access to every displayed peak.

![Four amber rings on a hiking map, with the four selectable names and coordinates listed beside it.](evidence/standalone-peak-map/in-view.png)

**With a peak selected**, its name, coordinates and available planning cards occupy the same rail. An outlined ring and name label distinguish the selection. Right-clicking the slope opens a transient point readout while Larch Peak remains selected. Closing the readout restores the map. **Peaks in view** returns to the list without moving the camera.

![Larch Peak and its Sun and Moon, weather, cloud and snow cards in the rail. A separate Map location popup shows the elevation at a point on the slope.](evidence/standalone-peak-map/summit.png)

### Dot visibility and data states

Use the native ground scale. The flat MapLibre view checks the **unrounded camera zoom**. MapLibre uses a 512-pixel world tile. Its zoom 11 covers the same ground as Leaflet zoom 12 with a 256-pixel tile. There is no second cut-off at higher zooms. [Existing threshold and dot treatment](../../src/terrain/terrain-frame-runtime.ts)

| Condition | Map and rail |
| --- | --- |
| Zoom below 11, including 10.99 | Remove all peak dots, hit targets and list results immediately. An already-open summit card stays readable. |
| Zoom 11 or above, camera moving | Keep the dots geographically anchored. Make stale results ineligible for selection until the viewport settles. |
| Eligible, settled camera | Query the local catalog after 250 ms. Draw the same signed IDs in the map and list. Keep the selected name on the map while its ring is visible. |
| Empty viewport | “No mapped peaks in this view.” Keep pan, zoom and coordinates available. |
| More than 400 mapped peaks in view | Keep the most prominent results first for the cap, then alphabetize the displayed list. Ask the user to zoom in for more. |
| Catalog unavailable | Offer Retry for the local file. The basemap and point inspection remain usable. |

Normalize wrapped longitudes and examine at most two boxes at the date line.
Use a 6° maximum span per axis as a guard on the local read. Amber rings identify
peaks with Peakbagger ID mappings. The map makes no claim about climbed status.

## Cards follow their subject

Selecting a dot looks up the name, coordinates and optional unambiguous
Wikidata elevation and country in the same catalog. **View on Peakbagger**
uses the selected signed ID. Missing elevation stays absent. Point inspection
and weather-model terrain elevation each have their own labels and can differ
from the catalog's summit elevation.

| Card | For a selected summit | For an inspected point |
| --- | --- | --- |
| **Sun & Moon** | With the feature on, calculate locally from the summit coordinate, local day and packaged time zone. Show local times and preserve the calculator's date/time controls in its detail view. | The transient readout stays compact. |
| **Summit weather** | With weather on, use the existing forecast, archive, models and source details. Label provider-model elevation when a verified summit elevation is missing. Air quality stays inside weather. | **Forecast and archive for this location** explicitly opens **Location weather** for the point, with `elevation: null`. A return action restores the previous summit or list. |
| **Summit Cloud Cover** | Requires its own feature setting, an unambiguous catalog elevation and eligible model coverage. Keep the Experimental label. | Requires a summit subject. |
| **Nearby snow** | Requires the SNOTEL setting and an unambiguous US nation and eligible longitude, including Alaska across the date line. Match stations within 50 km locally. Show station name, distance, observation time and source. Distinguish an eligible area with no stations from a failed catalog read. | The snow-depth layer supplies the modeled point reading. Station observations remain identified by station. |

Read feature gates and the user's peak-card ordering from settings. Use the standalone tab's own single-column disclosure state. Initially open the local Sun & Moon summary when enabled and start remote cards collapsed. Fetch only for an eligible, expanded, visible card. A new summit cancels the previous subject's work. Honor the existing units, model choices, cache lifetimes and cooldowns. A selected summit stays pinned while panning, reading a point or zooming out. Ascent forms, GPX, saved-ascent archives and account-only actions require other subjects. [Card conventions](../card-conventions.md) · [Settings schema](../../src/settings/settings-schema.ts) · [Weather](../weather.md) · [Nearby snow](../nearby-snow.md)

Catalog metadata is available on selection, so the card list is determined before the first card render. Preserve reading position and the focused control when settings change card availability. Disclosure and Retry controls keep their hit area throughout loading, success, cooldown and error. A failed refresh can retain a timestamped reading for the **same** subject only.

## Inspect a point

**Right-click** or macOS Control-click samples the actual map coordinate, even when the pointer is on a peak ring. Primary click on a ring selects the summit. **Inspect point** arms a one-shot crosshair for the next tap or click. A map with keyboard focus accepts arrow-key pan, +/- zoom and Shift+F10 or the Context Menu key to inspect the visible map center. In crosshair mode Enter confirms the center and Escape cancels. Gestures on controls, cards or links keep their ordinary browser behavior.

![390 by 790 dark-mode mock. Two overlays are on. A small crosshair marks the inspected slope, and the sheet shows coordinates, estimated elevation in both units, slope angle, unavailable snow depth and the explicit location-weather action.](evidence/standalone-peak-map/inspect-narrow.png)

Show selectable coordinates immediately, approximate Mapterhorn elevation in both units, and only the point rows applicable to the enabled, visible layers at that zoom and location. Preserve selected public-land subtypes, regional coverage, opacity, permissions, legends and analysis/source dates. A reading of zero is data. “Unavailable” and “Service busy” are separate states. Weather starts only on its explicit action, subject to settings and cooldown. [Location menu](../../src/maps/map-location-menu.ts) · [Point-query registry](../../src/maps/map-layer-inspection.ts) · [Privacy contract](../../PRIVACY.md#optional-map-overlays-and-3d-terrain)

The Overlays menu includes Sentinel-2 capture selection, Snow depth, Slope
angle, Public lands, SNOTEL stations, Wildfires and saved custom layers. It
shares the native provider renderers and point query registry. Snow, slope,
and supported public-land subtypes provide point readings. Station and fire
markers have their own details. BC parcel tiles require optional host access.
The current providers supply no BC parcel point query. [Overlay coverage](../map-overlay-coverage.md) · [Layer guide](../map-layers.md)

At widths of 760 CSS px and up, use a map and a roughly 320–380 px rail that allows long titles to wrap. Below that, keep the map and a single docked sheet. Browsing starts with a compact **Peaks in view** button and count. Tap it for the accessible list. Selecting a peak opens its cards. Inspection temporarily replaces the sheet and restores its previous contents, scroll and focus on Close. Give the sheet a visible Close or Back control and a scrollable body on short screens or at 200% zoom. Keep the map controls, marked point and linked credits clear of the sheet. Use explicit sheet buttons so dragging is optional.

The desktop point dialog stays inside the visible map rectangle. Reserve space for both units, each applicable layer row and the weather action before measuring it. On narrow screens those same rows scroll inside the sheet. Reinspection replaces the previous request. Dismissal, camera or layer changes, navigation and suspension invalidate the old result. Escape returns focus to the invoker or the map if its ring disappeared. Panning and late responses never steal focus. Use one keyboard stop to enter the in-view list, arrow keys within it, and Enter to select. Keep the same focused ID across result refreshes when possible. Keep text selection possible in the readout. Respect reduced motion, the extension theme and browser zoom. [Existing panel tokens](../../src/theme/panel.css)

## Reusable Svelte components

A small TypeScript entry mounts `PeakMapPage.svelte` once with `mountIsland` in an empty element on the packaged page. The root composes the toolbar, map, list, cards and inspector as ordinary Svelte children. Components use `<script lang="ts">`, typed `$props()` and callbacks. The page controller supplies display data and handles user actions. Focus, keyboard navigation and disclosure rendering stay close to their markup. [Typed mount adapter](../../src/ui/svelte-island.ts) · [Repository Svelte conventions](modern-stack-adoption.md#ui-ownership-and-lifetime)

| Component | Where it is used | Contract |
| --- | --- | --- |
| `CoordinateSearch` (existing) | Peak.aspx toolbar and standalone toolbar | Reuse the parser, input, validation, focus and keyboard handling. Let the standalone adapter accept a valid destination before Load, store it locally, and show a starting-location confirmation. A rendered pin requires a ready map. Keep the native adapter's loading guard and summit-relative summary. [Component](../../src/maps/CoordinateSearch.svelte) · [Native adapter](../../src/maps/coordinate-search.ts) |
| `MapViewport` | Renderer host and availability states | Attach one MapLibre renderer to an empty host and report readiness and errors. The viewport presents consent to load the initial basemap and graphics recovery. |
| `MapControls`, `MapOverlayControls`, `MapOverlayDetail` | Same controls in 2D and 3D | The typed view model drives basemap, zoom, 3D, compass, overlays and credits. The standalone controller shares the terrain overlay renderer and inspection registry. [Overlay controller](../../src/maps/standalone/peak-map-overlays.ts) |
| `TerrainConsent` | First terrain enable | Describe Mapterhorn's elevation tile requests and use the shared 3D setting. Confirm the setting before connecting to the provider. |
| `PeakList` | Peaks in view and the chooser for overlapping rings | Accept a current set of validated rows and an `onSelect(id)` callback. Key rows by signed peak ID. The enclosing view supplies the heading, loading, empty or capped-result state. Choosing the same ID from either list opens the same detail view. |
| `PeakDetails`, `PeakPlanning` and `PlanningCard` | Selected summit in the rail or sheet | `PeakPlanning` composes the eligible features in the user's order. `PlanningCard` supplies a labelled disclosure, a stable heading/action area and a dedicated mount for the shared weather, cloud or snow content. Sun & Moon uses its existing disclosure. |
| `WeatherCard` and `SunMoonCard` | Planning cards. The same `WeatherCard` also serves the explicit location forecast. | Weather takes a discriminated summit or point subject. The point carries coordinates and null elevation. The existing cloud panel mounts `SummitCloudControls` once, preserving its labelled model/date inputs and guarded Refresh. The snow chart and Sun calculator use dedicated DOM hosts with cleanup. [Cloud controls](../../src/weather/SummitCloudControls.svelte) · [Snow chart](../../src/snow/snotel-chart.ts) · [Sun calculator](../../src/sun/sun-calculator.ts) |
| `PointReadout` | Anchored desktop dialog and narrow inspection sheet | Render coordinates, both elevation units and ordered layer readings from one inspection result. Accept callbacks for Close and location weather. The page positions the surface and remembers the invoker. Only the explicit forecast action changes the weather subject. [Inspection queries](../../src/maps/map-layer-inspection.ts) |

**One owner per interaction.** The page controller retains the authorized camera session, current viewport request, selected summit and independently inspected point. Feature controllers own eligibility, cancellation, cooldowns and result identity. A component paints a new result through props. Load, Retry, coordinate submission and forecast selection go through explicit callbacks. Build allowlisted plain payloads at the extension-message boundary. Keep MapLibre instances, provider clients, keys and Svelte reactive objects out of those payloads.

The coordinate-search stylesheet scopes common input, focus and target-size rules to the search component. Both toolbars supply positioning and theme tokens for the compact search trigger. [Coordinate search styles](../../src/maps/coordinate-search.css)

For point inspection, share the TypeScript elevation and layer-query coordination with the native location menu. The standalone page renders its result through `PointReadout`. The overlay controller shares state, selected land types, provider coverage and cooldowns between the visible controls and the registered inspection context. [Native location menu](../../src/maps/map-location-menu.ts) · [Layer control](../../src/maps/map-layer-control.ts)

**Responsive layout and lifetime.** Give the list, summit details and point readout stable mount positions. CSS places one readout over the map or in the sheet. While the sheet covers the details, hide and deactivate them, retain their disclosure/scroll state and remove their controls from keyboard navigation. Crossing 760 px resizes the existing map and restores focus by ID if the active control becomes hidden. A subject change invalidates that feature's pending work. A persisted pagehide suspends requests, timers and rendering while `mountIsland` holds prop updates. Resume eligible work on pageshow. Final disposal removes the renderer, subscriptions, inspection registration and mounted tree. [Page lifecycle](../../src/ui/page-lifecycle.ts) · [Card read gate](../../src/ui/card-read-gate.ts)

**Sharing with native pages.** Dedicated native entries start weather and cloud on Peak.aspx. The native map-layer bridge starts snow and supplies its shared SNOTEL client. The same feature owners accept typed subjects and explicit content hosts on the standalone map. The native layout owner handles native table placement, moves and disclosures. [Peak weather](../../src/weather/peak-weather.ts) · [Snow mount](../../src/snow/peak-snow.ts) · [Native bridge](../../src/maps/map-layer-bridge.ts) · [Summit Cloud](../../src/weather/summit-cloud.ts) · [Card conventions](../card-conventions.md)

## Implementation and release checks

1. **Prove the data path.** The signed-out direct-feed probe returned 403 in both packaged browsers. Verify the linked local dataset in the shipped tab with no Peakbagger tab, cookies or login. Validate known IDs, bound the asset and pin antimeridian, provisional-ID, ambiguity and cap behavior in catalog tests.
2. **Build the Svelte page.** Place the page entry and components under the already checked maps and feature directories. Register the HTML, styles and `map/peak-map.js` output in the Vite build. Use the shared Svelte compiler settings and link the panel theme CSS before mounting. Add only the page entry to the two island-owner lint lists and its output to the Svelte bundle allowlist. Verify that the popup, worker and MAIN-world outputs remain free of the Svelte runtime. The interactive MapLibre adapter retains trusted Maptoolkit selection, validated assets and visible credits. If the basemap fails, keep the peak list and cards accessible. [Compiler](../../scripts/svelte-build.mts) · [Build entries](../../scripts/build-config.mts) · [Import policy](../../eslint.config.mts) · [Bundle guard](../../test/project/svelte-bundles.test.mts) · [Vector renderer](../../src/maps/vector-map-frame.ts)
3. **Prove component reuse.** Mount the compiled components against typed fixtures in both browsers. Exercise coordinate submission in the cold page and in the native loading state, both peak-list selection paths, summit-to-point weather and return, and independent card disclosures. Cross the 760 px breakpoint with an inspection pending. Assert zero provider requests for a coordinate entered before Load. Across resize, assert one canvas, one readout, one set of labelled cloud controls and no duplicate provider read. Verify that closing the readout restores summit and focus. Feed an enabled unsupported overlay into the adapter and assert that it contributes no badge count, reading or request. Suspend, resume and dispose with late results. Run the existing native coordinate and cloud fixtures alongside these cases, then typecheck, lint, build and run the bundle guard. Add the exact top-level packaged page to the existing allowed keyed-weather readers and keep key management in Settings. [Native coordinate fixture](../../test/dom/coordinate-search.dom.mts) · [Cloud control fixture](../../test/dom/summit-cloud-island.dom.mts) · [Island lifecycle fixture](../../test/dom/svelte-island.dom.mts) · [Keyed weather route](../../src/background/open-meteo-routes.ts)
4. **Verify consent and lifetimes.** No active-tab scraping, hidden website tab/frame, geolocation, background polling or account discovery. Keep camera, peak results, requests and selection in tab memory. The local coordinate parser accepts supported coordinates and map links without a geocoder. Validate bounds, external links and responses. Keep the base provider's existing session/caching terms. Publish the new triggers, fields, providers and retention in the privacy guide before release. [Coordinate parser](../../src/maps/coordinate-parse.ts) · [Privacy guide](../../PRIVACY.md)
5. **Exercise the actual extension.** Drive the popup from an unrelated tab, reuse the map, and verify the direct-open path. Assert zero peak hit targets below 11, one settled list at 11, rapid pans, date-line halves, a provisional ID, duplicate names, valid empty and capped results. Verify zero source requests to Peakbagger and Wikidata during navigation. Assert that right-clicking on the peak inspects the pointer, changing subjects drops stale card data, and opening the point readout issues zero weather requests. Verify opt-outs, point rows at overlay boundaries, permission denial, no-data versus zero, and keyed weather isolation.
6. **Check the transitions visually.** Use the real unpacked extension in hidden Chrome and Firefox with deterministic, provider-faithful fixtures. Inspect light and dark at 1280 × 800, 390 × 790, 320 × 568 and 200% browser zoom. Exercise pointer, touch-equivalent tap, keyboard, long names, slow reads, failures, repeated Retry and closure. Assert map/rail boundaries, heading position, action rectangles, scroll and focus across asynchronous transitions with a 1 CSS px rounding tolerance. Check hardware WebGL and the renderer-failure state.

## First implementation verification

- The live hiking map loaded in signed-out, hidden Chrome 159 and Firefox 159 with hardware Metal at 1280 × 800. The packaged map listed 25 peaks around Mount Rainier. The page made no requests to the Peakbagger or Wikidata hosts during the check. Catalog tests cover the date line, provisional IDs, ambiguous metadata and the result cap.
- Hidden packaged-browser tests used a real MapLibre canvas with local provider fixtures. They exercised the popup entry and tab reuse, the zoom threshold, the Rainier planning cards, basemap error and Retry, right-click inspection, narrow keyboard inspection and focus restoration. With all three overlays enabled, right-click showed unavailable snow, a mapped public land category and a valid zero slope. The desktop point panel and Close button kept their rectangles through a held elevation request. The narrow checks covered dark mode at 390 × 790 and 320 × 568 CSS px, including 200% browser zoom in Firefox.
- In hidden Chrome, the 390 px popup placed **Open peak map** between the photo and Settings buttons visually and in Tab order. In light mode at 1280 × 800, direct-open coordinate entry made no provider requests before Load. With WebGL withheld in that run, the local list and Rainier cards stayed usable.
- The shipped Svelte bundle canceled the first forecast when a second point replaced it. The Chrome regression test failed with stale visible coordinates when the forecast's key was removed in a disposable copy of the bundle. It passed with the key in both browsers. The native coordinate search, Summit Cloud and map-location menu browser suites also passed in both engines. [Weather regression fixture](../../test/dom/maps/standalone-peak-map.dom.mts)
- The Node suite passed 2,239 tests. Typecheck, lint and the full hidden Chrome unpacked-extension verifier also passed. The keyed-weather route tests check the exact top-level sender and preserve the Settings-only management route. [Worker tests](../../test/background/open-meteo-routes.test.mts)

Live verification covered the hiking basemap. Weather and point readings used fixtures. WebGL context loss after startup, live card providers, the full resize and retry matrix, physical touch and native browser focus remain release checks.

## Design review

The author and independent reviewer inspected all five static mocks and agreed on the final proposal. We agreed to use a single public-peak symbol, preserve the selected summit during point inspection, and name both hiking-map providers before the first load. A second review traced the proposed Svelte components to the existing search, card and inspection owners. It resolved how cold coordinate entry, responsive mounting and unsupported overlays behave across hosts. The implementation review led to fixes for viewport timing, overlay cooldowns, hidden card reads and stale location forecasts. The reviewer rechecked the fixes and found no remaining blocking code issues.


## Map controls and WebGL recovery

Keep the native map's arrangement with Overlays and coordinate entry at the
top left, the basemap at the top right, and 3D and zoom at the bottom right.
The compass appears during terrain viewing and resets north and tilt. The
short-screen layout stacks the planning rail below the map and places zoom
controls in a row. Collapse the rail for a larger map. Map locations open in
the docked sheet at narrow widths.

One MapLibre map draws flat and pitched views. The default is Esri
Topographic, with Esri Satellite, Esri Light Gray and Maptoolkit Hiking as
alternatives. On a basemap change, retain the current map and its credits until
the new imagery draws. Show Retry if the requested provider fails. Keep the
summit, overlay choices and viewport while switching. Mapterhorn terrain
starts after the existing 3D consent and only when requested.

A WebGL 2 startup failure or context loss leaves the map area with a short
explanation and **Retry map**. Keep the peak list and selected summit usable.
The list can look up another set of nearby local peaks through coordinate
entry. Context loss closes map-location results and cancels their requests.
Retry reconstructs the renderer and restores the center, zoom, saved pin and
last working basemap. [Implementation](../../src/maps/standalone/peak-map-page.ts) · [Privacy guide](../../PRIVACY.md#standalone-peak-map)

These captures use the actual unpacked extension with synthetic imagery and
elevation responses.

![Desktop terrain with a selected Mount Rainier ring, the expanded Overlays panel, planning cards, and the compass.](evidence/standalone-peak-map/controls-webgl.png)

![Dark narrow map with a point crosshair, visible credits and a docked location readout.](evidence/standalone-peak-map/inspection-webgl.png)

![Dark narrow WebGL-unavailable state with Retry map and the selected summit's planning cards.](evidence/standalone-peak-map/webgl-unavailable.png)

## Parity audit closure ledger

### Fixed and verified

- Hidden Chrome 159 and Firefox 159 ran the 12 hardware map cases and four
  DOM cases. The hardware trials exercised the consent gate, 3D tilt, compass,
  raster and vector basemap swaps, an enabled slope overlay, right-click and
  a zero-degree slope reading. The canvas, summit and open overlay settings
  survived the view changes. The selected summit stayed visible and selectable
  on pitched terrain, and a right-click at its ring opened the point reading. [Standalone map verifier](../../scripts/verify-standalone-map.mts)
- A held basemap retry kept the previous imagery, focus and button rectangle
  at 390 × 790. A browser denied WebGL still showed the local Rainier list and
  planning cards with no provider traffic. Context loss dismissed the open
  inspection and Retry restored the summit marker without camera movement.
  [Browser cases](../../test/dom/maps/standalone-peak-map.dom.mts)
- The worker regression checks all three map settings writes. It also checks
  that a mixed patch, an embedded copy and a different packaged path are
  rejected. [Worker test](../../test/background/background-capture.test.mts)
- The shared wildfire and custom renderer suites passed in both browsers.
  They cover click precedence, source replacement, stacking, retry and
  teardown. The code and rendered UX reviews found and closed problems with
  worker consent, pitched summit visibility and inspection-marker stacking.
- The unpacked extension opened and reused the map tab from the popup. Hidden
  Chrome 159 on Apple M3 Pro Metal showed the desktop controls at 1280 × 800,
  the dark inspection and recovery states at 390 × 790, and the inspection
  sheet at 320 × 568 CSS px with 200% browser zoom. Two reviewers verified the
  credited map and sheet remained separate and the crosshair stayed visible
  when the inspected location coincided with the selected summit.

### Intentionally not changed

- Browsing without WebGL uses the bundled catalog and planning cards.
  A second interactive map renderer is outside the approved scope.
- The standalone basemap choices are three Esri layers and Maptoolkit Hiking.
  Peakbagger's CalTopo, USFS/CalTopo, MyTopo, OpenTopoMap, OpenStreetMap,
  Esri USA Topo, Sentinel as a basemap, Bing/Google and regional layers
  depend on other provider terms, coverage or native integrations. Sentinel
  imagery is available as an overlay.
- Account-specific peak colors, native route/GPX and ascent actions depend on
  signed-in views or an ascent subject. Public and private custom layers
  retain their existing controls and permission flow.

### Changed but not fully proven

- The standalone provider tests use deterministic imagery, terrain and point
  responses. Live Sentinel capture search, the BC approval prompt, private
  custom-layer credentials and SNOTEL card handoff still need release checks
  against the actual providers.
- Native window focus, assistive speech and physical touch remain outside the
  hidden-browser evidence.
- Removing only the viewport reset from a disposable build did not reproduce
  the missing-marker failure after the billboard change. The current recovery
  check confirms the marker returns without panning.
