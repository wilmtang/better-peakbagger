# Architecture and design guide

This is the maintained technical guide to Better Peakbagger. It explains the
runtime topology, feature ownership, trust boundaries, and failure behavior
that must remain true as the extension changes.

Use [development.md](development.md) for build and test operations and
[releasing.md](releasing.md) for store releases. Root-level documents in this
directory are living design notes. Unfinished proposals belong in
[plans/](plans/); completed plans and point-in-time investigations are
[archived records](plans/README.md#archived-records) and are not descriptions of the current runtime.

## Architecture at a glance

```mermaid
flowchart TB
    user["User action"]

    subgraph provider["Owned Garmin or Strava activity"]
        providerPage["provider-page.js<br/>MAIN world, injected on demand<br/>ownership gate + raw GPX parse"]
    end

    subgraph extension["Manifest V3 extension"]
        popup["Popup and options"]
        worker["background.js<br/>capture jobs, draft identity,<br/>map handoffs, GitHub writes"]
        photoPage["Photo topo editor + library<br/>extension-owned tab"]
        photoDb["IndexedDB<br/>photo catalog, projects,<br/>pixels, journal, secrets"]
        sync["storage.sync<br/>preferences"]
        local["storage.local<br/>GitHub, ImgBB + Open-Meteo credentials,<br/>favorites, drafts, terrain index"]
        session["storage.session<br/>30-minute jobs, drafts,<br/>save snapshots, pending auth"]
    end

    subgraph peakbagger["Peakbagger tab"]
        isolated["Isolated-world bundles<br/>extension APIs, settings, DOM,<br/>draft fill, filters, backup UI"]
        main["MAIN-world coordinators<br/>GPX Analyzer, Peak map, BigMap<br/>offline Sun/Moon + page map state"]
        master["Peakbagger MasterMap iframe<br/>native Leaflet map and peak feed"]
        terrainBridge["terrain-map.ts<br/>isolated consent + frame bridge"]
        terrainFrame["Extension-owned terrain frame<br/>packaged MapLibre + cache"]
    end

    peakApi["Peakbagger<br/>login + summit corridor endpoints"]
    imgbb["ImgBB API<br/>flattened photo upload"]
    github["GitHub API<br/>user-selected repository"]
    gaia["Gaia GPS map<br/>visible import preview"]
    onx["onX Backcountry<br/>visible import preview"]
    caltopo["CalTopo map<br/>object import review"]
    alltrails["AllTrails custom route<br/>visible upload preview"]
    tiles["Mapterhorn / Maptoolkit /<br/>selected raster provider"]

    user --> providerPage
    user --> isolated
    user --> popup
    providerPage -- "allowlisted analysis fields only" --> worker
    isolated <--> worker
    popup <--> worker
    photoPage <--> worker
    photoPage <--> photoDb
    photoPage --> imgbb
    sync -- "read + change notifications" --> popup
    sync -- "read + change notifications" --> isolated
    worker <--> sync
    worker <--> session
    worker <--> local
    worker <--> peakApi
    worker <--> github
    worker --> gaia
    worker --> onx
    worker --> caltopo
    worker --> alltrails
    isolated <-->|"validated postMessage"| main
    main <--> master
    main <-->|"bounded map messages"| terrainBridge
    terrainBridge <--> terrainFrame
    terrainFrame <--> tiles
```

The diagram encodes six important boundaries:

1. Raw provider GPX stays in the provider page. The worker receives parsed,
   allowlisted fields, never the source XML.
2. MAIN-world modules can read Peakbagger's page globals but cannot call
   extension APIs. Isolated-world modules can call extension APIs but cannot
   read page-owned JavaScript state. Narrow, validated `postMessage` channels
   connect the two.
3. MapLibre runs in an extension-owned frame. It receives bounded geometry and
   map configuration, not source GPX, and it contacts tile providers only after
   the user enables and opens 3D.
4. The background worker coordinates short transactions and GitHub writes. It
   does not own multi-minute profile-page reads, and it never fetches raw
   provider or saved-ascent GPX itself.
5. The photo editor stores pixels and projects in local IndexedDB. Only a
   flattened export crosses the optional ImgBB boundary; API and deletion
   credentials never enter Peakbagger or GitHub.
6. Final Peakbagger review and Save always belong to the user. Saved-GPX
   handoffs stop at the provider's preview or import review. CalTopo,
   AllTrails and Gaia recheck the destination and file input after waiting
   for the page, before assigning a track.

## Deep dives

- [Shipped runtime and bundle ownership](#deep-dive-shipped-runtime-and-bundle-ownership)
- [Execution worlds, settings, and message bridges](#deep-dive-execution-worlds-settings-and-message-bridges)
- [Garmin/Strava capture and local GPX processing](#deep-dive-garminstrava-capture-and-local-gpx-processing)
- [Trip-report editor](#deep-dive-trip-report-editor)
- [Photo topo editor and local library](#deep-dive-photo-topo-editor-and-local-library)
- [GPX Analyzer and native 2D map integration](#deep-dive-gpx-analyzer-and-native-2d-map-integration)
- [Sun and Moon position calculator](sun-position.md)
- [Historical ascent weather](weather.md#historical-ascent-weather)
- [Summit forecasts and recent weather](weather.md#peak-forecasts-and-map-point-weather)
- [Nearby SNOTEL observations](nearby-snow.md)
- [Opt-in 3D terrain](#deep-dive-opt-in-3d-terrain)
- [Peak markers and non-ascent map surfaces](#deep-dive-peak-markers-and-non-ascent-map-surfaces)
- [Ascent filtering and in-page sorting](#deep-dive-ascent-filtering-and-in-page-sorting)
- [Favorite climbers](#deep-dive-favorite-climbers)
- [GitHub ascent and TR backup](#deep-dive-github-ascent-and-tr-backup)
- [Gaia saved-GPX handoff](gaia-import.md)
- [onX Backcountry saved-GPX handoff](onx-import.md)
- [Site-wide theme startup](#deep-dive-site-wide-theme-startup)
- [Storage and lifecycle](#deep-dive-storage-and-lifecycle)
- [Verification boundaries](#deep-dive-verification-boundaries)

Where a focused design note is more precise than this overview, the deep dive
links to it instead of maintaining a second copy of the same contract.

## Deep dive: shipped runtime and bundle ownership

Better Peakbagger ships one Manifest V3 extension for Chrome and Firefox.
Vite bundles ES modules into `dist/`. The browser loaders, verifiers and
store packagers use that output directory.

Assembly has three owners.

- `manifest.json` owns permissions, URL matches, execution worlds, separately
  loaded vendor order, and browser entry points.
- `scripts/build-config.mts` owns bundle composition, entry-point roots, copied
  files, and packaged vendor assets.
- `scripts/build.mts` publishes a complete generation built by
  `scripts/vite-build.mts`.

Classic browser entry points become self-contained IIFE bundles. ES imports
determine module evaluation order inside a bundle. Chart.js and marked remain
copied browser globals ordered by the manifest. The time zone borders load the
same way; see [Time zone borders](#time-zone-borders). SunCalc is bundled only into the MAIN-world GPX Analyzer (which
also owns the track-less saved-ascent summit card) and Peak-map consumers for
Sun and Moon position, Sun rise/set, and Moon phase; their shared scoped
stylesheet is listed only on those two manifest entries. The extension-owned
terrain frame is a native module that directly
imports MapLibre's copied main ESM artifact; its main module, module worker, and
shared module remain separate, unmodified package artifacts.

The worker ships once as `dist/background.js`. Chrome references it as the
service worker and Firefox references the same file as its background script.
There is no parallel raw-source worker list and no `importScripts` fallback.

### Time zone borders

Exact borders are too large to ship: `geo-tz` holds about 30 MB. The build turns
them into one 1.2 MB data file instead of committing a copy or bundling one into
each script.

```text
geo-tz (npm, updated by Dependabot)
  → scripts/time-zone-borders.mts    joins tiles, simplifies to 100 m, checks for gaps
  → dist/vendor/time-zones.js        publishes globalThis.BPBTimeZones
  → src/time/time-zone-at.ts         coordinate → IANA zone, synchronous, about 0.2 ms
  → src/time/mountain-time.ts        clocks and dates through the browser's Intl
```

- **Loading.** Chrome injects a file only once per page and `run_at`, even for two
  worlds, and separate manifest entries run in no fixed order. So the isolated
  world loads the file at `document_start`, and each MAIN entry that reads it lists
  it first at `document_end`. The terrain frame and the standalone map load it in
  their own pages. A synchronous lookup lets cards build without a waiting state.
- **Trust.** The borders are public data. In the MAIN world a page could replace
  them, as it could Chart.js, and would change only the clocks it shows.
- **Failure.** Without the file, or with a zone the browser does not know, times
  use the labelled longitude estimate.
- **License.** The file is a derivative of OpenStreetMap data under the ODbL.
  `THIRD_PARTY_NOTICES.txt` and `ACKNOWLEDGEMENTS.md` carry the credit.

See [mountain-local-time.md](mountain-local-time.md) for the method, accuracy and
update process.

### Surface ownership

| Shipped surface | Primary owner | Boundary |
| --- | --- | --- |
| Background coordination | `src/background/background.ts`, `src/background/github-routes.ts`, `src/background/gpx-handoff-routes.ts`, `src/background/gaia-routes.ts`, `src/background/onx-routes.ts`, `src/background/alltrails-routes.ts`, `src/background/caltopo-routes.ts`, `src/background/terrain-activation.ts`, `src/background/terrain-prefetch.ts` | Shared state/queues and dispatch, GitHub auth/backup routes, bounded saved-GPX handoffs, one-use terrain activation capabilities, and bounded terrain cache warming inside one worker bundle |
| Provider extraction | `src/capture/provider-page.ts` | On-demand MAIN-world injection into the active owned activity |
| Capture Peakbagger transport | `src/peakbagger/peakbagger-page.ts` | On-demand MAIN-world login and summit-box requests from a canonical Peakbagger tab; exact endpoint allowlist, no cookie API |
| Ascent editor | `src/ascent/ascent-draft.ts`, `src/ascent/ascent-upload.ts`, `src/reports/report-editor.ts` | Isolated-world form fill, local-file processing, report editing |
| Photo topo editor and library | `photos/photos.ts`, `photos/guide.html`, `photos/guide.ts`, `src/photos/photo-project.ts`, `src/photos/photo-renderer.ts`, `src/photos/photo-library.ts`, `src/photos/photo-store.ts`, `src/photos/photo-archive.ts` | Extension-page editing/export, authoritative local catalog, blobs, operation journal, per-photo delete capability, CSP-safe project download and import, and the packaged user guide |
| Ascent analysis | `src/gpx/gpx-analyzer.ts`, `src/gpx/gpx-segment-diagnostics.ts` | MAIN-world GPX/chart/native-map integration; pure saved-ascent segment interpretation, separate from shared capture metrics |
| 2D vector basemap | `src/maps/basemap-memory.ts`, `src/maps/vector-map.ts`, `src/maps/vector-map-bridge.ts`, `src/maps/vector-map-frame.ts`, `src/maps/vector-map-request.ts`, `src/maps/vector-map-availability.ts`, `src/maps/vector-basemap.ts` | Native Leaflet pane/camera ownership with packaged MapLibre in an extension-origin frame; trusted selection or a scoped local preference, isolated bridge and separate one-use worker authorization before direct Maptoolkit requests. Camera-coupled cartography bitmaps are committed atomically to a page canvas below native overlays, with one capture in flight and parent-clock redraws. 3D keeps the last page pixels for an immediate return, and discards them if the camera moved off them. A provider-scoped MapLibre protocol retains rate-limit headers; the isolated document owns the bounded cooldown. A narrow MapLibre 6 tile-manager adapter checks settled viewport availability. |
| Standalone peak map | [Experimental gate](../src/maps/standalone/peak-map-gate.ts) · [Page and components](../src/maps/standalone/PeakMapPage.svelte) · [Summit sources](standalone-peak-markers.md) · [Renderer](../src/maps/standalone/peak-map-renderer.ts) | Experimental and off by default: a small gate script loads the page's code only while the switch is on, and reloads an open page when it goes off. Packaged Svelte page with one WebGL 2 MapLibre renderer for flat maps and 3D terrain. The zoom-gated catalog paints first. A bounded worker route adds live Peakbagger markers after the viewport settles and corrects bundled positions; replies are [cached by area](standalone-peak-markers.md#cached-areas) for a week. Shares planning-card content, overlay renderers, the coordinate parser and point queries. [Place search](../src/maps/standalone/PlaceSearch.svelte) searches the bundled summit names and aliases before graphics load. Builds configured for local service testing can add online results after separate consent. The popup-only worker route reuses one tab per window. |
| Historical ascent weather | `src/ascent/ascent-weather.ts`, `src/ascent/ascent-weather-subject.ts`, `src/weather/` | Independent isolated card, strict native summit/date, bounded credential-free Open-Meteo CORS requests, pure model/day policy, tab-memory results; weather requests have no GPX or worker dependency |
| Peak weather | `src/weather/peak-weather.ts`, `src/weather/peak-weather-subject.ts`, `src/weather/weather-week.ts` | Independent isolated card beneath the native right-column map, current-page summit metadata, up to sixteen past/forecast days, independent named-model choices saved in portable settings, bounded combined requests and tab-memory results |
| Nearby snow | `src/snow/peak-snow.ts`, `src/snow/snotel-client.ts`, `src/snow/snotel-data.ts`, `src/snow/snotel-map-source.ts`, `src/maps/map-layer-bridge.ts` | Independent isolated western-US/Alaska peak card, local station matching within 50 km, bounded credential-free NRCS requests with fixed station time offsets, seven-day public catalog cache and page-memory observations. Opt-in 2D/3D station overlay receives at most 50 public station records through a read-only bridge, revalidated in each renderer; the independent `showSnotel` gate controls all SNOTEL surfaces and requests, retaining legacy weather opt-outs |
| Map Layers menu | `src/maps/map-layers.ts`, `src/maps/map-layer-control.ts`, `src/maps/overlay-list.ts`, `src/maps/overlay-search.ts`, `src/maps/map-overlay-order.ts`, `src/maps/map-overlay-leaflet.ts`, `src/terrain/terrain-overlays.ts`, `src/maps/slope-source.ts`, `src/maps/cell-coverage.ts`, `src/background/map-layer-handoff.ts` | One collapsed upper-left overlay control across ascent, peak, BigMap and standalone maps; basemap selectors stay separate at the upper-right. One searchable list with settings under each row; its saved order, kept in the custom-layer library, decides stacking on Leaflet and MapLibre. Portable opacity, land-type and cell-carrier selection, renderer-owned Sentinel catalogs, bounded once-faded scene mosaics, slope shading from the device's chosen source (local AWS Terrain Tiles by default, or USGS 3DEP), independent USGS slope readings and USGS fee-ownership tiles, per-carrier 2021 LTE masks redrawn as stripes, viewport NRCS metadata and tab-bound one-use Full Screen handoffs. Shared schema validation never widens analyzer settings writes. |
| Custom map overlays | `src/maps/custom-overlay-schema.ts`, `src/maps/custom-overlay-control.ts`, `src/maps/custom-overlay-bridge.ts`, `src/maps/custom-overlay-editor.ts`, `src/maps/custom-overlay-client.ts`, `src/maps/custom-overlay-render.ts`, `src/background/custom-overlay-store.ts` | Separate local registry with serialized revision checks; only the packaged editor changes definitions. Public validated configuration crosses the isolated bridge; direct anonymous CORS requests stay with the active renderer. Packaged, disposable workers decode bounded GeoJSON/MVT; private sources instead use the constrained worker relay described below. Early Leaflet discovery attaches one owner per map, including unnamed/late instances. Typed IDs/revisions and opacity extend the existing terrain/Full Screen contract without widening trusted basemap styles or settings writes. |
| Avalanche forecasts | `src/avalanche/forecast-providers.ts`, `src/avalanche/forecast-coverage.ts`, `src/avalanche/forecast-core.ts`, `src/avalanche/forecast-session.ts`, `src/avalanche/forecast-reading.ts`, `src/avalanche/forecast-shapes.ts`, `src/avalanche/forecast-layer.ts`, `src/maps/map-summit.ts`, `src/maps/avalanche-style.ts`, `src/maps/avalanche-leaflet.ts`, `src/terrain/terrain-avalanche.ts` | One provider table with a field adapter for each of Canada and the US; validation, session, readings and drawing are shared. One page-memory forecast layer per map owner feeds the zones, the row and the right-click links, so they cannot disagree. The row rates the summit `map-summit.ts` finds, or else the map center. The 3D frame never requests forecasts: the page posts danger levels and boundaries, which the bridge and the frame each validate. Whole-country credential-free CORS requests, separate provider failures and cooldowns, expiry without a request, noninteractive drawing in Leaflet and MapLibre from one style. No worker |
| Wildfire data and rendering | `src/maps/wildfire-core.ts`, `src/maps/wildfire-client.ts`, `src/maps/wildfire-session.ts`, `src/maps/wildfire-leaflet.ts`, `src/terrain/terrain-wildfires.ts` | Fixed WF-only NIFC queries, validated public identities/geometry and independent component freshness; bounded page-memory viewport transactions owned by the visible renderer. Typed metadata alone crosses the frame bridge, with retry-only actions and no privileged API exposure. Native vectors retain priority. |
| Map location menu | `src/maps/map-location-menu.ts`, `src/maps/map-stats.ts`, `src/maps/map-elevation.ts`, `src/maps/peak-weather-map.ts` | Shared MAIN-world coordinates and approximate terrain elevation on native and 3D maps; explicit right-click, bounded credential-free Mapterhorn reads and tab-memory tiles. Independent of weather/3D opt-outs; forecast requests stay with the isolated peak weather card. Its last row shows the map zoom and opens Stats for nerds, a per-map panel of renderer and slope-layer readings that makes no requests. |
| Peak card layout | `src/maps/peak-cards.ts`, `src/ui/peak-card-layout.ts` | Isolated owner of standalone Sun & Moon, weather and snow column placement, row ordering and disclosures. Uses schema-validated synced settings and the worker's patch queue; never widens page-world settings writes. The MAIN-world sun calculator retains its native disclosure handler. Native map and legend remain outside the reorderable rows. |
| Mountain time and Sun/Moon planning | `src/time/mountain-time.ts`, `src/time/time-zone-at.ts`, `src/sun/sun-position.ts`, `src/sun/sun-state.ts`, `src/sun/sun-calculator.ts`, `src/sun/ascent-summit-sun.ts` | Pure offline zone/civil-time and astronomy policy plus ephemeral Peak/GPX interaction state and shared DOM presentation; no storage owner. The track-less ascent card alone reads the native peak page for summit coordinates |
| Terrain lifecycle, bridge, and renderer | `src/terrain/terrain-coordinator.ts`, `src/terrain/terrain-lifecycle.ts`, `src/terrain/terrain-map.ts`, `src/terrain/terrain-frame.ts`, `src/terrain/terrain-frame-runtime.ts` | Shared MAIN-world state machine and parked-frame TTL, trusted-event activation in the isolated bridge, a feature-gated extension-frame entry, and the renderer runtime |
| Full Screen and Peak maps | `src/maps/big-map.ts`, `src/maps/peak-map.ts` | MAIN-world native-map coordinators |
| Peakbagger document lifecycle | `src/ui/page-lifecycle.ts` | Shared persisted `pagehide` suspend, `pageshow` revalidation, and non-persisted terminal disposal for analyzer, map, and upload surfaces |
| Ascent lists | `src/ascent/ascent-filter.ts`, `src/profile/profile-backup.ts` | Isolated-world filter/sort and owner-only backup pipeline |
| Link to your own list view | `src/lists/list-my-ascents.ts` | Isolated `document_start` link on `List.aspx` pages showing another climber. Replaces only `cid` with the id proven by the native account bar; mounts while the page streams so rows never move. Peakbagger renders List Priority and quick-add controls only for the signed-in climber (`cid` theirs, missing or `0`), so those pages get no link. No storage, requests or setting |
| Favorite climbers | `src/favorites/favorite-climbers.ts`, `src/favorites/climber-favorite.ts`, `options/favorites.ts`, `options/climber-list-backup.ts` | Pure local-data contract, climber-page toggle, standalone list manager, and its Settings backup surface |
| Settings and theme | `src/settings/settings-schema.ts`, `src/settings/settings.ts`, `src/theme/theme-resolve.ts`, `src/theme/theme.ts`, `src/theme/panel-theme.ts`, `options/options.ts`, `src/ui/section-nav.ts` | Pure schema and theme resolution, portable/device storage access, synchronous page startup, settings wiring, and section navigation |
| Report-draft manager | `src/reports/report-drafts.ts`, `options/drafts.ts` | Shared pure draft contract plus device-local list/copy/delete UI |
| Saved-ascent and TR backup | `src/ascent/ascent-page.ts`, `src/ascent/ascent-backup.ts` | Owner-only page read and user-facing backup state |
| Saved-GPX map handoffs | `src/ascent/ascent-gaia.ts`, `src/gpx/saved-gpx-source.ts`, `src/background/gpx-handoff-routes.ts`, `src/gaia/gaia-import.ts`, `src/onx/onx-import.ts`, `src/alltrails/alltrails-import.ts`, `src/caltopo/caltopo-import.ts` | One shared trusted-click surface, destination-scoped optional permission, exact-tab adapter injection, visible previews, and manual Gaia Save, onX Import, AllTrails Upload, or CalTopo Import/Save |
| Peakbagger request boundary | `src/peakbagger/peakbagger-request.ts`, `src/peakbagger/peakbagger-response.ts`, `src/peakbagger/peakbagger-error.ts`, `src/peakbagger/peakbagger-cloudflare.ts`, `src/peakbagger/peakbagger-account.ts` | Authenticated fetch policy, response and account-evidence validation, typed failures, and managed-challenge detection/recovery copy in worker and page transports |
| GitHub integration | `src/background/github-routes.ts`, `src/github/github-error-copy.ts`, `src/github/github-errors.ts`, `src/github/github-api.ts`, `src/github/github-auth.ts`, `src/github/github-client.ts`, `src/github/github-write-queue.ts`, `src/github/github-backup.ts`, `src/photos/photo-backup.ts`, `options/photos.ts` | Worker-only routes and credentials, typed/authenticated transport, Git Data writes, ordering/coalescing, ascent payloads, and metadata-only photo recovery |
| Open-Meteo API key | `src/weather/open-meteo-key.ts`, `src/weather/open-meteo-auth.ts`, `src/weather/open-meteo-transport.ts`, `src/background/open-meteo-routes.ts`, `options/open-meteo-key.ts` | Optional device-local BYOK credential, checked on Save and read only by the worker; content scripts see a non-secret flag and route counted data requests through the worker, falling back to the free service when no key is saved or Open-Meteo declines it. Metadata requests stay keyless. |
| ImgBB integration | `src/background/photo-routes.ts`, `src/photos/imgbb-auth.ts`, `src/photos/imgbb-client.ts`, `options/imgbb.ts` | Optional permission, device-local BYOK credential leased only to the exact packaged photo page for direct upload, scoped report return; no account gallery or remote deletion |
| Manual settings transfer | `src/settings/settings-transfer.ts`, `src/background/settings-file-routes.ts`, `options/settings-backup.ts` | Versioned known-setting file with a 1 MiB UTF-8 import ceiling and bounded parsed structure; manual files include private map definitions/parameters, while saved account credentials require opt-in. Exact-options-page worker revalidation and reads/writes, live account credential validation, confirmation and unencrypted-private-file warning. GitHub snapshots exclude private definitions/credentials. |

Extend the owning surface rather than publishing cross-feature globals.
`globalThis.BPBTimeZones` holds only the packaged time zone borders. Two
deliberate page-realm globals bridge worker-injected functions where an ES
import cannot cross: `globalThis.BPBProviderPage` owns provider extraction, and
`globalThis.BPBPeakbaggerPage` owns only capture's login and summit-box request
shapes. They are adapter APIs, not general module seams.

### Live Peakbagger reads

User-triggered Peakbagger reads share one fail-closed boundary. The pure
`src/peakbagger/peakbagger-response.ts` validates both status and resource-specific body
shape because a login page or `PBError.aspx` redirect can finish as HTTP 200.
`src/peakbagger/peakbagger-cloudflare.ts` separately owns the stricter managed-challenge
signature used by peakbagger-cli: status 403 plus either `cf-mitigated:
challenge` or `Just a moment` within the first 2,000 body characters. It also
owns the shared human-check copy and recovery action. `src/peakbagger/peakbagger-request.ts`
enforces the authenticated, no-cache fetch policy, a bounded timeout,
response-body and DOM-parser handling, and Peakbagger-origin validation.
`src/peakbagger/peakbagger-error.ts` maps the remaining typed failures to consistent copy
and recovery actions for sign-out, network, timeout, rate limit, server, missing
resource, page drift, parser, identity, and device-storage failures.

The Buddy/favorites surfaces, profile and individual backup, saved-GPX analyzer,
login checks, and capture summit lookup all use that boundary. Activity capture
invokes it in a canonical Peakbagger tab because a worker request can be
challenged even while the signed-in site works. `src/peakbagger/peakbagger-page.ts`
allows `/Default.aspx` and bounded `/Async/pllbb2.aspx` queries for capture, plus
the standalone map's exact `/Async/PLLBB.aspx` viewport query. It does not
read cookies. When capture has just opened or waited for a Peakbagger page, the
page adapter may instead return only allowlisted global-account navigation
links; the worker requires `My Home Page`, a second account control, one
consistent positive climber ID, and the exact fresh page URL. Ambiguous evidence
falls back to the live `/Default.aspx` request, while an already-loaded user tab
always receives that live request. The worker probes/injects the adapter once,
then each request checks its version inline and permits one bounded reinjection
if the page lost the helper. The worker revalidates returned URL, status, byte
limit, and body shape before using the result. Callers may add stricter identity
and schema checks, but do not translate transport failures again. Two reads
deliberately keep surface-specific orchestration: provider GPX export is not a Peakbagger
request, and native map-marker polling treats an aborted superseded camera
request as normal. Neither exception duplicates the user-facing Peakbagger
error mapper.

### Provider response lifetime and cooldowns

Read-only weather, snow, satellite, public-land, marker, style and DEM request
owners relinquish unread responses on every exit, including HTTP and metadata
rejection before a bounded reader is acquired. Use the best-effort
`cancelResponseBody` helper in `src/net/rate-limit.ts`; do not wait on a remote
stream's cancellation to report the original result. Explicit stream readers
also release their locks. Consuming a body successfully preserves its parsed
data and existing cache policy.

Weather, model-update metadata, snow, vector-style and DEM clients, and the BC
tile worker apply a five-minute local backoff to a confirmed 429 without a
usable reset header. A valid bounded provider reset still takes precedence.
Concurrent responses cannot shorten an existing longer deadline or replace its
matching explanation with an earlier time. This is request-owner state; it does
not add a persistent provider history or retry uncertain writes. Existing cached
results stay readable under each owner's cache policy.

The capture worker applies the same five-minute fallback to Peakbagger 429s.
Its longest active deadline is retained in memory and in `storage.session`,
serialized across concurrent refusals and admission checks. A failed session
write preserves the current worker's deadline; surviving a worker restart
requires that write to succeed. Ordinary and forced captures both wait for
expiry before the origin scheduler resumes.

### Sidebar section navigation

Settings remains one continuous document inside the `.content` scroll
container. Sidebar entries are ordinary fragment links, so the URL, history,
keyboard behavior, and modified-click behavior stay browser-native. The
controller is `src/ui/section-nav.ts`, and it adds only active-section
tracking, a nav lock that prevents the highlight from sweeping through
intermediate sections, and a distance-aware override of the CSS motion.
`options/options.ts` and `photos/guide.ts` each call `initSectionNav()` and own
nothing else about it — the behavior below is shared by both pages, so a change
here moves the photo guide's contents list too.

A normal click keeps smooth scrolling only when the target is no farther than:

```text
min(2 * content viewport height, 1,200 px)
```

Longer jumps temporarily set the nested scroller to `scroll-behavior: auto`,
then restore stylesheet control after the browser has performed the fragment
scroll. CSS independently disables smooth scrolling for reduced-motion users.
Initial fragment loads are also forced to land immediately and then normalized
against the nested scroller's `scroll-margin-top`; users should never watch the
page travel through a dynamically tall favorite-climber list merely to reach a
later section. Nearby jumps retain motion because it still conveys spatial
context without becoming a delay.

The distance calculation uses current bounding rectangles rather than list
length, so it covers any dynamically tall section, browser zoom level, and
viewport size. A zero-height test environment falls back to ordinary anchor
behavior. `test/options/options-ui.browser.mts` pins the threshold, initial deep-link
override, nav lock, scroll spy, bottom clamp, and modified-click boundary; the
real browser verifier exercises a 1,500-row favorite list and a long jump in
both browser families.

## Deep dive: execution worlds, settings, and message bridges

### Why the extension uses more than one world

Most content scripts run in the isolated extension world. They share the page
DOM while retaining `chrome.*` APIs and protection from page JavaScript. This
is the correct home for settings access, theme startup, filtering, form filling,
backup controls, and the terrain frame bridge.

Three coordinators run in the page's MAIN world because they need page-owned
state:

- `src/gpx/gpx-analyzer.ts` reads Peakbagger's same-origin MasterMap frame and its
  Leaflet globals for route and hover synchronization.
- `src/maps/big-map.ts` identifies and restyles Peakbagger's native Full Screen GPS
  layers without replacing their interactions.
- `src/maps/peak-map.ts` mirrors the native map context and peak feed into 3D.

All three compose `src/terrain/terrain-coordinator.ts` for the common
idle/loading/active lifecycle, timeout recovery, camera handoff, toggle and
compass state. Subject validation and init-payload construction stay in the
owning surface so sharing lifecycle mechanics does not weaken page-specific
eligibility checks.

The analyzer, Full Screen map, Peak map, and ascent-upload processor also
compose `src/ui/page-lifecycle.ts`. A persisted `pagehide` is suspension for the
browser back/forward cache: durable UI and subscriptions stay mounted while
transient deadlines and pending capture work pause. Persisted `pageshow`
revalidates current iframe/document identity and refreshes settings. Only a
non-persisted page exit performs terminal disposal. `src/gpx/map-viewport.ts`
owns and releases its window resize listener, observer, timer, and scheduled
invalidation as part of that terminal path.

`src/capture/provider-page.ts` is also MAIN-world code, but it is injected only after a
toolbar click into the active Garmin or Strava page. Its page realm owns the
authenticated same-origin export request.

MAIN-world code cannot call `chrome.storage` or runtime messaging. Isolated
code cannot read JavaScript globals created by Peakbagger or the provider.
Moving a module between worlds therefore changes both its privileges and the
data it can observe; it is an architecture change, not a packaging detail.

### One settings schema

`src/settings/settings-schema.ts` is the only source of settings defaults, bounds, and
validators. It is pure so storage writers, MAIN-world readers, and the terrain
frame can all import the same checks. `src/settings/settings.ts` adds
storage access and subscriptions; it does not redefine the schema. Portable
preferences use `storage.sync.bpbSettings`. The versioned device record in
`storage.local.bpbDeviceSettings` includes the local Maptoolkit choice, map
dimensions, terrain cache budget, automatic Instagram loading and GitHub
transfer choices. Settings files select only portable keys,
even when importing older files. The [storage report](settings-storage-and-sync.md)
contains the complete inventory and migration policy.

An upgrade migrates legacy local weather, overlay and tool defaults only where
no synced choice exists. Fresh installation does not publish default-filled
sync settings. Existing local GitHub connections retain legacy transfer choices;
new devices start with automatic transfers off. Worker mutations serialize both
stores and roll back the local half when the sync write fails. Privacy gates
read current settings without waiting for legacy UI preferences; export and
migration explicitly request those legacy preferences.

Passive reads through `get()` are deliberately fail-soft: a surface can render
schema defaults when sync storage is temporarily unavailable. Privacy gates,
preservation/export actions, and other operations that need an authoritative
snapshot use `requireCurrent()` and stop when storage cannot be read. Writes are
also not fail-soft. Every extension context sends a `SETTINGS_PATCH` operation
to the background worker, whose single queue performs the authoritative
read-clean-write sequence. A failed authoritative read or write rejects the
operation; it must never turn fallback defaults into a replacement settings
record. Callers retain their last confirmed settings for rollback and report
the persistence failure rather than presenting an optimistic control as saved.
`SETTINGS_PATCH` and `FAVORITES_MUTATE` share one sender gate — extension pages
and the Peakbagger content scripts — so the worker's two mutation routes fail
closed instead of trusting whatever reaches runtime messaging.
Packaged UI authorization uses `src/background/sender-policy.ts`: the browser's
extension identity and exact packaged path are checked, with top-frame identity
required for senders associated with a tab.
Web-accessible terrain and guide frames are not privileged UI. Capture controls
belong to the packaged popup; GitHub actions declare their permitted Settings,
climber-list or photo surfaces, and report-draft management belongs to its own
manager page.

Every value received through `window.postMessage` is untrusted and is cleaned
again through the shared schema. Validation is intentionally idempotent: a
value written by `settings.clean()` is accepted unchanged when a page-world or
terrain consumer validates it again.

### The bridges

The default `units` preference retains its existing auto/metric/imperial values.
Five validated measurement overrides inherit it unless explicitly configured:
distance, elevation, temperature, precipitation, and wind. Settings exposes these
under General → Units. Display resolution and weather conversions share
`src/ui/units.ts`; weather requests, caches, calculations, and native draft form
values keep their canonical/source units. Settings files include the overrides;
older settings and files inherit their existing default without a migration write.
Peak weather and snow share `src/peakbagger/peak-units.ts` to resolve automatic
units from the first unit in the native elevation heading. Missing or ambiguous
headings leave the shared resolver's imperial fallback intact.

The ascent-page `src/settings/bridge.ts` exchanges settings with the MAIN-world analyzer
and pushes live storage changes back to it. Page-world writes are restricted to
the analyzer’s distance/elevation units, route/casing colors and map viewport size. Theme, feature gates, capture privacy preferences,
and every other setting remain writable only from extension-owned surfaces.
The existing allowlisted `units` wire key now translates only to the two track
overrides. It cannot change the default or weather overrides, and those new
storage keys are not independently allowlisted for page-world writes. The page
client applies the same shared-schema translation for optimism and rollback.
Bridge writes carry request identities. The analyzer layers pending optimistic
patches over its last confirmed settings; a failed worker operation removes
only that patch and rolls the affected controls back without discarding a
newer pending change. Each request has a five-second acknowledgement deadline.
A missing reply is a failure, late confirmed snapshots can still advance the
base beneath newer pending writes, and page disposal clears every timer. Every
successful bridge snapshot also carries a transport-only monotonic revision.
An older acknowledgement can settle its own request but cannot replace a newer
external storage push; an uncorrelated push never claims that pending local
writes are already included. These ordering fields are protocol metadata, not
settings schema, storage, or export fields.

The BigMap and Peak-page bridges are read-only and send only the fields their
coordinators need. `src/terrain/terrain-map.ts` separately validates messages between a
page coordinator and the extension-owned frame. Tags, direction fields, source
and origin checks, bounded payload validators, and all-or-nothing parsing keep
unrelated or malformed page messages from becoming renderer input.

### Public error boundary

`src/background/public-errors.ts` is the worker-owned boundary for failures
that cross runtime messaging. Known typed product errors may carry curated
actionable copy; unexpected browser, storage, scripting, tab, and parser
exceptions stay in contextual logs and become a fixed public recovery error.
Provider, upload, and draft surfaces likewise render only normalized codes and
messages. Raw exception text is diagnostic evidence, never product copy.

## Deep dive: Garmin/Strava capture and local GPX processing

Two entry points share one analysis and draft pipeline:

```mermaid
flowchart LR
    provider["Owned provider activity<br/>toolbar click + activeTab"]
    file["User-selected GPX<br/>on ascentedit.aspx"]
    parse["Parse on the page<br/>source XML remains there"]
    analyze["background analyzeTrack()<br/>validate + complete corridor lookup<br/>encounter scoring + derived fields"]
    job["storage.session metadata + GPX generation<br/>30-minute TTL"]
    drafts["Identity-bound ascent drafts<br/>cleaned GPX + Preview once"]
    review["User reviews and clicks Save"]

    provider --> parse
    file --> parse
    parse -- "segments, optional waypoint lat/lon/name,<br/>optional normalized trip name" --> analyze
    analyze --> job --> drafts --> review
```

### 1. On-demand provider access and ownership

Capture intentionally has no persistent Garmin or Strava host permission. (The
optional [Strava heatmap](map-layers.md#strava-heatmap) origin serves map tiles
only and cannot reach an activity.) The
toolbar click grants `activeTab` access to one activity, and the worker injects
the provider adapter into that page's MAIN world.

Before export, the adapter requires a signed-in viewer identity, a matching
activity-author identity, and the provider's owner-only edit control. Missing,
contradictory, foreign-origin, malformed, or changed DOM is not proof of
ownership. Activity and profile links are accepted only on the exact supported
provider hosts. The generation-owned adapter observes the relevant page roots
for up to eight seconds so a staged SPA render can become verifiably owned;
signed-out, not-owner, human-check, activity-changed, and exhausted-readiness
states remain distinct and fail closed. The worker verifies Peakbagger login
before it asks the provider page for coordinates. It also requires an
authoritative settings read before provider injection; unsupported tabs are
rejected before that read because they cannot start capture. The local-file
controller requires the same read before parsing, and the worker independently
re-reads those privacy choices before retaining allowlisted fields. A storage
failure captures nothing.

The compared identities stay in the page realm. `publicOwnership()` narrows
both the ownership reply and the capture result to the verdict — `ok`, a
failure `code`, the provider, and the activity id — so the Garmin or Strava
profile identifier that proved ownership never reaches the worker. It is
evidence for the decision, not part of it, and PRIVACY.md's capture allowlist
does not include it.

Garmin and Strava keep separate DOM and export adapters because those are
undocumented provider dependencies. Their shared output is intentionally
narrow; a provider change should fail that adapter, not weaken ownership or
fall through to a second scraping strategy.

Strava ownership uses the activity-specific edit URL and is independent of its
visible label. Garmin still corroborates identity with the English "Edit an
Activity" accessible control because no stable localized structural equivalent
has been established. An unrecognized localized Garmin UI therefore fails
closed as `ownership-unverified`; that is a compatibility limit, not a proof of
non-ownership.

### 2. One parser and two representations

`src/gpx/gpx-parse.ts` is the shared on-page parser for provider exports and local
file selection. It returns track segments with latitude, longitude, optional
elevation and time; optional waypoint latitude, longitude, and normalized name;
and an optional normalized first track name. It never returns source XML.

Before parsing a provider response, the adapter classifies its final URL,
status, content type, documented challenge marker, and—only where necessary—a
small bounded body prefix. Sign-out, human check, rate limit, forbidden,
unavailable, changed-response, no-GPS, and invalid-GPX outcomes stay distinct;
raw headers and bodies never cross the page boundary. The page owns one
30-second deadline covering response headers, bounded body read, parse, and
result construction. The worker allows a two-second dispatch/clone margin so
its wrapper cannot replace the page's accurate timeout with an earlier generic
failure.

The analysis representation preserves every valid source point long enough to
validate the track, calculate geometry, find summit encounters, and derive
ascent fields. A separate upload representation is serialized later from an
allowlist and reduced to Peakbagger's budget. This separation is the privacy
boundary: the code does not redact the provider document in place.

Raw local-file GPX also remains on `ascentedit.aspx`. A real user file-selection
event offers **Attach GPX** (the native Preview path with the chosen file)
and, on new-ascent forms, **Process**. Existing `aid` forms offer attachment
only; the worker also refuses summit processing on edits. The draft filler's
synthetic file change is ignored so it cannot recursively process its own
cleaned upload. The original disk file is never changed.
`src/gpx/gpx-attachment.ts` prepares the file before native Preview or direct
Save. Over the combined 3,000-point limit, it reserves all waypoints and uses
the capture reducer to select track points without a summit lookup. Removing
only the unselected point elements preserves track boundaries and the original
metadata on retained points. The `removeGpxTimestamps` preference strips
timestamps from the upload copy.
Preparation excludes the original input from form submission and blocks Preview
and Save until replacement completes; invalid XML/read/replacement failures
clear the native upload. A checkbox scoped to that file can restore timestamps.
Processing retains the full-resolution page-owned file for summit matching
and date/time derivation.

The page sends only an opaque page-session id, monotonically increasing
selection generation, and random selection nonce before analysis starts. File
name, size, modification time, MIME type, and file bytes remain page-owned;
only parsed allowlisted analysis fields can enter the worker job. Replacing or
clearing the selection invalidates that identity before any late result can
apply.

### 3. Validation and complete summit lookup

`src/background/background.ts` funnels both entry points through `analyzeTrack()` and the
pure algorithms in `src/capture/capture-core.ts`. The pipeline sanitizes coordinates,
preserves segment boundaries, rejects unusable time/elevation data, and computes
corridor boxes from the validated track.

The worker queries Peakbagger for every corridor box through one origin-wide
FIFO scheduler capped at four in-flight requests across all activity tabs.
Only network and server failures receive one bounded jittered retry. A
Cloudflare challenge stops active and queued sibling work and preserves the
exact leased helper tab for user recovery; a validated rate limit does the same
and stores its bounded retry time in `storage.session` so a worker restart
cannot resume early. Results are not presented until the whole lookup succeeds.
A partial response is not equivalent to “no peaks,” because presenting it would
silently omit summits and could create the wrong drafts.

The popup renders the transaction as stable, truthful phases: validating the
activity, waiting for the provider, verifying ownership, checking Peakbagger,
exporting GPX, processing the track, searching summit areas, and preparing
results. Summit lookup publishes completed/total area progress only when it
crosses the next decile, bounding session writes to eleven. A terminal failure
retains its failed stage. One shared pure error policy owns each public title,
message, retry safety, and recovery kind; the popup maps that kind to at most
one direct action such as reload, sign in, return to the provider, open the
preserved Peakbagger check, wait, or use a shorter track.

Popup start, cancellation, clearing, and draft opening advance an operation
revision. Every awaited reply and scheduled status poll checks that revision
before painting or scheduling more work, so an obsolete reply cannot revive
progress after cancellation or replace a newer result.

Successful and already-opened jobs can be reused, but terminal errors are not
replayed after a new toolbar gesture: the worker rechecks the page and session.
No-GPS and no-match results remain reusable until the user explicitly chooses
**Check again**. A validated cooldown is authoritative even for a forced retry.

Shared distance, elevation-gain, and scoring primitives live in
`src/gpx/gpx-metrics.ts` and `src/capture/capture-core.ts`. The ascent-page analyzer and the
draft pipeline must not grow independent versions of the same math.

### 4. Confidence is evidence

Candidate summits are reduced to encounters along the track, then classified
from independent evidence such as closest approach, prominence-relative
geometry, track direction, and elevation behavior. Strong matches are selected
by default; Probable matches remain opt-in. Neither label claims that the user
summited the mountain.

`src/capture/capture-core.ts` assigns four classifications, but only two clear
the visible-match bar. The remaining two reach a surface solely through the
bound-peak closest-approach fallback below, and
`src/capture/match-confidence.ts` owns what every surface calls them: Strong,
Probable, or **Off track**, with one CSS tone each. Confidence copy is the one
place in this product that must not overstate, so no renderer may re-derive
that name — a summit picker that said "Off track" and a draft banner that then
said "Probable match" were each spelling the mapping as their own two-way
ternary.

Track encounter order and confidence order serve different purposes. Encounter
order determines same-date Peakbagger suffixes and trip-name ordering.
Confidence order determines which draft tabs open first. Mixing the two would
make suffixes change when scoring changes.

The original detector research and implementation rationale is retained as a
historical note in
[archive/peakbagger-gpx-ascent-detection-research.md](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/peakbagger-gpx-ascent-detection-research.md);
the current code and this guide own shipped behavior.

### 5. Capture resource and cancellation contract

Local files, provider exports, the page parser, and the worker enforce the same
fail-closed contract before summit detection:

| Resource | Limit |
| --- | ---: |
| Encoded GPX body and decoded GPX text | 64 MiB each |
| Parsed track points / track segments / waypoints | 100,000 / 50 / 3,000 |
| One Peakbagger summit response | 1 MiB |
| Parsed Peakbagger summits / route encounters | 5,000 / 256 |
| One Peakbagger GPX response | 64 MiB |
| Other Peakbagger HTML responses | 8 MiB |
| Corridor boxes / total attempts / concurrent Peakbagger requests origin-wide | 64 / 128 / 4 |
| Complete sanitize, corridor, and detection transaction | 60 seconds |

Response bodies are counted while streaming after content decoding; a missing,
compressed, or dishonest `Content-Length` does not bypass the limit. The
100,000-point scale case remains supported when its route fits the bounded
corridor plan. Oversized or excessively fragmented input is rejected with an
actionable error and is never silently truncated into a partial summit result.
The point budget covers more than 24 hours at one fix per second; the byte budget
also accommodates Garmin's per-point extensions. It does not expand the summit
request, elapsed-time, or final 3,000-point upload budgets.
Cancellation, job replacement, source closure, and expiry abort both the
page-owned provider request and the worker-owned Peakbagger lookup generation.
Provider ownership and export use their page-owned eight- and 30-second
deadlines; the worker adds only the documented dispatch margin. Helper-page
work remains separately bounded. Page cancellation is best-effort and never
delays the Cancel response.

Detection indexes route edges into bounded geographic cells and builds each
segment's cumulative distance and elevation range data once. Peak matching and
the exact priority simplifier yield at internal checkpoints on an 8 ms CPU
slice, then recheck cancellation and the monotonic 60-second transaction
budget. Late work cannot restore an abandoned generation, and the cooperative
path is regression-tested against explicit encounter and reduction fixtures,
including protected points, tie-breaking, and cancellation.

Peakbagger login and summit requests made through a signed-in page are one
bounded capture-owned transaction. Every tab query, helper probe/injection,
account read, and page request races the capture signal and a 20-second
deadline; an abandoned page promise can settle only into a terminal handler.
Temporary request tabs carry a generation-bound `storage.session` lease with
their exact URL. Activation or navigation permanently transfers ownership to
the user, while release or restart cleanup may remove only an expired,
unadopted tab whose current URL still exactly matches the lease.

Provider parsing is preflighted before DOM construction and is measured in
hidden native Chrome and Firefox at 1,000, 5,000, 20,000, and 100,000 points plus
a 100,000-point Garmin-shaped export with extensions and limit-plus-one rejection.
Local developer/test realms can opt into
`BPB_CAPTURE_DIAGNOSTICS` for one allowlisted duration/count record covering
admission through storage and popup-to-ready. The hook writes only to the local
console, is inert by default, and cannot accept URLs, identities, coordinates,
GPX, page text, or response bodies.

### 6. Reduction and serialization

Peakbagger accepts at most 3,000 uploaded points and at most 50 track segments.
Retained waypoints consume the same 3,000-point budget as trackpoints. Reduction
preserves segment endpoints and summit-relevant points, then distributes the
remaining budget over the route. A track that cannot retain every segment
safely fails closed instead of flattening or silently deleting segments.

The newly serialized GPX contains only trackpoint latitude/longitude, available
elevation/time, segment structure, and—when enabled—waypoint
latitude/longitude/name. It excludes provider extensions, device and health
fields, source descriptions, waypoint symbols/elevation/time, and arbitrary
XML. `src/ascent/ascent-draft.ts` validates this private GPX again before attaching it
to Peakbagger's form.

With timestamp removal enabled, the worker serializes both timed and timeless
allowlisted tracks into the generation-owned session payload. Capture results
choose the variant once, at the start of draft opening; local Process snapshots
the per-file choice when analysis starts. Draft delivery and saved-GPX verification
read the same frozen variant. The default is an ordinary validated boolean in
`storage.sync`, manual settings exports, and GitHub settings backups. Per-operation
exceptions stay in session state and never change the default.

### 7. Draft identity, ordering, and exactly-once Preview

Capture jobs and prepared drafts live in `storage.session` and expire after 30
minutes. Bounded mutable job metadata holds only a generation-specific payload
reference; the immutable reduced GPX lives under its own session key. Payload
publication precedes the metadata pointer, failed publication rolls back, and
startup/alarm reconciliation migrates legacy embedded payloads, rejects missing
generations or the GPX variant required for delivery, and removes orphans,
including unusable records created by that migration. Cancellation, expiry,
replacement, source closure without retained drafts, selection invalidation, and successful consumption remove
the owned payload. Single-summit consumption ends at Preview; multi-summit
consumption ends only after all manual saves are checked. Draft delivery and
acknowledgments require the extension's top-frame content script on the actual
Peakbagger ascent-edit URL, with matching sender tab, job, peak and climber.
Payload-supplied IDs cannot substitute for the sender's URL. Every selected
draft is registered before its tab navigates,
closing the race between content-script startup and worker state.

Selection, opening, Preview completion, replacement, and cleanup share one
per-source lifecycle queue and generation. Opening first enters a persisted
`opening` phase that locks selection, then revalidates the job and opening
generation after each asynchronous boundary. Job and draft completion commit
together. On cancellation or failure, rollback restores only exact records
owned by that opening and closes only tabs it created; it cannot restore or
mutate a replacement job. Stored reusable tab URLs are revalidated before reuse
so stale identities cannot receive a new draft.

After a verified manual save, the worker checks that the next tab still shows
the expected new-ascent form and has no pending navigation before reloading
it with the shared trip. Existing ascent edits cannot accept a draft or
confirm its save. **Show opened drafts** prefers the first unsaved summit
even when a save confirmation stays at the original form URL.

Alphabetical suffixes are assigned only among selected drafts sharing one
ascent date and follow track encounter order. Singleton dates keep a blank
suffix. Encounter time is analysis metadata and is never written to
`SuffixText`.

Multi-peak trip names use the activity-local start date in `YYYY-MM-DD` form,
including for overnight tracks whose first summit is reached the next day.
When no date is available, selected summit names in track order provide the
fallback, limited to 200 characters.

Multi-summit drafts advance after a confirmed manual Save, not after Preview.
The save-success content script reads the owned saved ascent, its actual trip
selection, and its stored GPX. The complete ordered coordinates must match the
retained upload. Final display, edit-form, and GPX response URLs must retain the
requested origin, resource path, and one matching ascent ID; matching coordinates
from another ascent cannot confirm a save. A missing/empty/different GPX or ambiguous trip keeps the queue
pending with an explicit repair and recheck action. The first saved trip ID is
reused by subsequent ascents; each next form is opened afresh so its native
Trip dropdown and WebForms validation contain that trip. Queued, preparing, or
blocked draft forms disable both Save controls and block implicit Save submissions until
GPS Preview is confirmed; disconnecting the capture restores native controls,
except in an open form that lost its previewed track.
The gate is established before queuing the first readiness lookup, including
implicit submissions. Explicit ordinary-form replies restore original native
control state; worker errors, missing replies and unknown actions stay blocked.
Verified peak IDs remain with the capture job after their tabs close or navigate,
so reviewing drafts cannot recreate saved ascents. A partial save keeps the
original selection locked, preserving suffixes and trip sequences when unsaved
drafts reopen. Closing a previewed tab, or reviewing drafts after it navigates
away before confirmation, stops the remaining queue rather than guessing whether
it was saved. No Save action is automated.

`src/ascent/ascent-draft.ts` may trigger GPS Preview exactly once. A reload or repeated
handshake offers recovery instead of clicking Preview again. A finished
Preview vouches only for a document that shows Peakbagger's success status: a
form loaded again without it keeps Save blocked. An explicit retry reuses the
retained GPX and keeps typed values; without a retained copy, a native Preview
of an attached file releases Save. The draft stays recorded as previewed until
that retry, because its ascent may already be saved. The guard lasts as long as
the 30-minute draft record; a form loaded after that is an ordinary ascent form. No extension path
clicks either Save control; the user reviews all derived values and saves.

Before the page mutates a field or attaches GPX, it claims a short-lived,
one-use apply lease for the exact draft generation and document. A new document
can replace an abandoned lease immediately, while the old document cannot
acknowledge the replacement. Browsers without `documentId` use a fresh
content-script nonce. Same-document waits retry at the lease's expiry. The shared
page lifecycle cancels that timer and invalidates incomplete work on suspension;
persisted restoration starts a fresh guarded lookup without waiting for an old
runtime promise. Late replies/acknowledgments cannot authorize Save or replay
Preview. The page snapshots every
target, rechecks ownership through the transaction, and confirms only after the
mutation completes. Rejection, expiry, source replacement, or clearing rolls
back values still owned by that lease without overwriting a later user edit.
After failed preparation, Save remains guarded and a persistent reload action
replaces busy feedback. Reload does not bypass Preview; clearing the capture
restores the ordinary native Save state, with the same lost-track exception.

For local files, one detected summit fills immediately. Multiple summits open an
on-page picker; siblings become ordinary prepared draft tabs. A bound page whose
peak only brushes the track shows an explicit “use anyway” closest-approach
choice rather than promoting it silently. The completed implementation plan is
archived at
[archive/gpx-upload-processing.md](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/gpx-upload-processing.md).

The field-level data disclosure is canonical in [PRIVACY.md](../PRIVACY.md).

## Deep dive: trip-report editor

`src/reports/report-editor.ts` owns Rich, Markdown, and Plain views over
Peakbagger's submitted `JournalText`. Conversions pass through the allowlisted
model in `src/reports/report-markup.ts`; the active view flushes before Preview,
Save, postback, page exit, or feature disablement. Final Save remains native.

`src/reports/report-drafts.ts` defines bounded, expiring recovery identities.
The editor and `options/drafts.ts` share that contract; restoration is explicit.
The worker serializes generation-checked mutations and retains recovery data
until `src/ascent/ascent-saved.ts` confirms a matching pending Save intent.

See [trip-report-editor.md](trip-report-editor.md) for conversion paths,
sanitization, lossy-import protection, media restrictions, and draft lifecycle.

`src/reports/instagram-url.ts` validates post identity without a network or DOM
parser. The AST stores ordinary links; `instagram-ui.js` enhances only standalone
post links in Rich/Markdown previews and saved-ascent readers. Its device-local,
default-off preference never crosses the page-world settings bridge. Loading
uses the trusted-action boundary and `src/background/instagram-frames.ts` to
issue a one-use capability tied to one tab, source document and private active
load nonce. The packaged `reports/instagram.html` wrapper consumes that grant;
only its sandboxed cross-origin child frame runs provider code. It retains
Instagram's own origin (`allow-scripts allow-same-origin`) because carousel video
loaders make same-origin requests that fail CORS from an opaque origin. Provider
links open in a new tab (`allow-popups allow-popups-to-escape-sandbox`); forms
and top navigation stay blocked in the frame. The
wrapper's CSP confines child navigation to `https://www.instagram.com`. It has no
Peakbagger-origin access or extension APIs. No API token, oEmbed lookup, remote
extension code or proxy is involved. Native post loading requires no Instagram
host permission; the optional display helper below requests separate access.
The [iframe sandbox semantics](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox)
retain the provider's own origin; they do not make it same-origin with its parent.

The captioned provider endpoint keeps author text inside the sandbox. The wrapper
accepts only a numeric `MEASURE` message from its actual child WindowProxy
**and** the exact `https://www.instagram.com` origin. Opaque/null and other origins
are rejected. `src/reports/instagram-sizing.ts` bounds
that height to 320–1,600 pixels at both frame boundaries. Completion waits for the
first valid measurement, with a one-second post-load fallback to a scrolling
viewport; the report expands once and ignores later resizing. Pending content is
unpainted and inert, rather than visibility-hidden, so the provider can measure
without pausing its rendering callbacks or becoming keyboard accessible.

`instagram-display-registration.js` serializes dynamic registration of packaged
isolated-world `instagram-provider.js` and CSS after optional
`https://www.instagram.com/*` permission is granted in Settings. Only captioned
`/p/` and `/reel/` embed paths match. The helper inspects/changes the document only
after a message from its actual packaged parent WindowProxy and exact extension
origin. Its configuration contains only enabled state and a validated light/dark
theme. The worker owns permission checks; the exact child wrapper can query only
the read-only boolean. Permission events notify extension views and Peakbagger
frames so wrappers re-read authoritative state, including Firefox's restricted
embedded-extension API context. Removal unregisters future injection and clears
existing helpers' theme marker. No page-world settings bridge is widened.

The provider helper only applies the authenticated theme. It does not inspect
carousel slots, hide controls, intercept clicks or move the native player.
Scoped CSS colors chrome/text and monochrome icon sprites; it never filters
images or video. The wrapper follows stored/system theme changes without
reloading or resizing the post. Captions, media URLs and cookies are never
extracted or messaged.

The pending player uses the same content width as the completed player. The
absolute offset starts inside the card's border, so it matches the 10px padding,
not padding plus border. A two-pixel increase at completion formerly triggered
Instagram's asynchronous resize-state race: its inner/outer width updates could
overwrite each other and leave the cached visible width at zero, enabling an
extra whole-slide step. Fixing BPB's width removes that trigger without needing
Instagram permission or changing Instagram's controls.

`src/reports/report-protection.json` installs Chrome's saved-ascent response CSP
before parsing. Firefox uses the synchronous `report-protection-firefox.js`
header listener with the shared policy because its DNR implementation lacks the
Cloudflare response-header exclusion. Existing site CSP is preserved. Chrome
uses `declarativeNetRequestWithHostAccess`, so rules act only on the required
Peakbagger hosts and Chrome shows no "Block content on any page" warning; a rule
for another host would be ignored without access to it. The CSP blocks native
Instagram frames and scripts in saved ascents, and user activation does not
unlock them. Images, video and stylesheets hotlinked from Instagram can load.
The first document-start content entry rebuilds native report cells through the
allowlisted AST at DOM readiness, before visibility controls mount, and supplies
a fixed native Quick Search replacement. Before rebuilding,
`report-script-source.ts` snapshots bounded original executable source;
`report-script-notice.ts` renders it only through text nodes in a compact native
disclosure. Detached frame-source parsing never inserts or fetches its contents.
Private WeakSet ownership and outer-root selection prevent repeated sanitization
or overlapping cells from counting BPB's own controls. Native MasterMap frames
retain their scripts; unrelated top-level lists retain their native behavior.
The boundary does not protect readers without BPB or documents synthesized by a
pre-existing hostile site service worker outside the network stack. See
[PRIVACY](../PRIVACY.md#trip-report-reader-protection).

## Deep dive: photo topo editor and local library

The report image popover opens the extension-owned photo tab. The worker binds
its single-use return context to the source document, report identity, editor
tab, and expiry; only a validated HTTPS image result may return. A failed
insertion does not undo a successful upload.

`photos/photos.ts` owns UI orchestration; the pure project and renderer modules
own annotation validation and metadata-free export; `src/photos/photo-store.ts`
owns IndexedDB pixels, projects, revisions, upload journals, and tombstones.
The pure `src/photos/photo-url.ts` owns bounded HTTPS URL validation, reused
independently by upload responses, catalog entries, and stored delete secrets.
Replacement waits for outgoing saves, and concurrent writes compare revisions.
Published edits create new versions. Report display size never resizes the
full-resolution export.

The saved key remains in device-local extension storage and is never exposed to
Peakbagger, another website, GitHub, browser sync, or status UI. The worker uses
it for user-initiated TR photo uploads and provides it to the exact packaged
photo page for a direct ImgBB upload. Manual settings-file export is a separate,
explicit credential-transfer choice. Ambiguous uploads are not automatically retried.

ImgBB decides upload size. Local source processing is bounded to 128 MiB encoded,
64 megapixels decoded, and 16,384 pixels per side; project bundles have a 40 MiB limit.
Optional GitHub recovery contains metadata and public URLs, excludes pixels and
credentials, and cannot restore remote deletion capabilities.

See [photo-topo-editor.md](photo-topo-editor.md) for transaction states, resource
limits, credential transfer, library maintenance, and recovery contracts;
`photos/guide.html` is the packaged user guide.

## Deep dive: GPX Analyzer and native 2D map integration

### Extraction and metrics

`src/gpx/gpx-analyzer.ts` runs only when an ascent page exposes Peakbagger's stored
GPX download link. It fetches that saved track in the page session, parses
trackpoints and segment breaks, and admits route, elevation, and time data as
independent capabilities. Invalid points split map geometry rather than
joining a route across a gap.

Distance and gain come from `src/gpx/gpx-metrics.ts`. The analyzer reports adjusted
metrics and shows a raw-versus-adjusted note when the difference is material.
Timestamped tracks add elapsed time, time-to-summit/back, local clock labels,
multi-day boundaries, and possible camping stops.

Peakbagger can serve a structurally valid GPX whose points have coordinates
but no `<ele>` values, especially when an older or transformed source retained
only route geometry. Those tracks still receive a continuity-aware route
distance, the extension-owned 2D overlay, and the opt-in 3D route. Progressing
timestamps produce a cumulative-distance-over-time chart; without them, a
compact distance scrubber retains chart-to-map inspection. When only part of a
route lacks elevation, its complete coordinate path still owns distance and
timing while the elevation profile breaks across the missing run instead of
smoothing, counting gain, or drawing through it. Values outside the
conservative −1,000 to 10,000 metre terrestrial range are excluded as suspect.
Better Peakbagger does not invent a missing elevation profile from the 3D map.

Per-point `<time>` values are also optional and can be degraded by a source or
export conversion. One observed Peakbagger export copied a single generated
timestamp onto every trackpoint. At least two valid timestamps must advance
before any time view is shown. A missing or malformed timestamp no longer
erases the valid timed runs around it: the chart breaks at that sample,
coverage is disclosed, and the elapsed value is labelled **Known time span**
rather than complete duration. Full start/back, summit-duration, and camping
inferences remain limited to complete timing, and camping also requires continuity between timed groups.

The shared GPX parser accepts only its supported ISO-shaped timestamp forms and
validates their calendar fields, leap days, `24:00` boundary, and timezone
offset before calling the platform date parser. A nonexistent date is invalid
input, not a normalized instant, so analyzer and capture consumers take the
same degraded-time path.

Saved-ascent analysis first diagnoses suspect segments with the pure
`gpx-segment-diagnostics.js` policy. Exact degenerate duplicates and a narrowly
qualified distant singleton may be excluded in an explainable, reversible
interpreted view. Source identities/counts and separate metric results are
retained; the shared `computeMetrics` API does not filter segments implicitly,
so capture and draft calculations keep their existing input contract. See the
[segment policy](gpx-data-quality.md#suspect-segments-on-saved-ascents) for exact
criteria and fallback behavior.

The native map keeps its source geometry. Extension-owned map paths preserve
GPX document order and explicit `<trkseg>` geometry within the chosen view. Metrics and charts sequence whole segments by
time only when every segment is internally chronological and the segment
ranges do not overlap; otherwise they preserve source order. Individual
trackpoints are never reordered. After that safe sequencing, a segment boundary
does not automatically split distance or the chart: endpoints within 100 metres
share coordinate continuity unless their timestamps imply an impossible jump,
and gain/elevation continuity additionally requires two plausible endpoint
elevations within 100 metres. This recovers recorder pauses and out-of-order
multi-day exports without connecting a same-elevation teleport or an
implausible vertical reset. Duplicate timestamps retain source order; an
all-equal series still omits time-derived output instead of reporting a false
zero duration.

The complete degraded-data behavior matrix, including the no-coordinate empty
state, is maintained in
[gpx-data-quality.md](gpx-data-quality.md#resulting-chart).

Clock times use the climb's local timezone resolved offline from the starting
coordinate with the [packaged borders](#time-zone-borders). Failure falls back to a labelled
longitude estimate and never breaks the panel or sends coordinates to a time
service. When a saved GPX looks like local time labelled as UTC, the panel offers
a reversible local reading and never applies it alone. See
[mountain-local-time.md](mountain-local-time.md) for the timezone, DST,
mislabelled-file, fallback, and performance design.

Chart.js renders elevation, route-progress, and route-position modes. When both
elevation series exist, initial visibility follows the user setting while
legend clicks affect only the current view. Hovered points retain their
original coordinates in every mode, allowing one chart point to drive either
the native Leaflet hover marker or the 3D highlight. Click/tap and arrow keys
select a point, an explicit **Copy coordinates** action copies it, and
double-click remains a shortcut. Selection and copy results use a live status
region. If the Clipboard API fails, the analyzer exposes a selected read-only
coordinate field for the platform's ordinary copy command.

That same authoritative point selection updates the offline Sun and Moon
calculator.
A valid point timestamp owns its mountain-local date and time; an untimed point
uses only a complete saved ascent date and a labelled preview time. Moving the
astronomy time slider has no reverse path into chart selection, Leaflet, or
terrain.
Peak pages use their separately validated summit subject and retain a date
input. The complete claims, date-source rules, bearing coupling, and privacy
contract are maintained in [sun-position.md](sun-position.md).

### Shared page layout controls

`src/ui/column-resize.ts` and its stylesheet own bounded pointer/keyboard column
resizing and the click alternative. The ascent and peak table owners recognize
only their native adjacent table pairs; peak pages retain their map and details
nodes. Peak divider width is page-local `pbPeakTableSplit.v1`, independently of
ascent width. Narrow viewports stack the columns and hide the divider.

Peak cards use schema-validated `peakCardOrder` and `peakCardColumns` alongside
independent disclosure flags. Drag previews stay outside document flow; a drop
commits order and column together through the existing settings patch queue.
The native map/legend stay together. Left-column cards can precede (`details`)
or follow (`details-bottom`) the native peak details; existing saved `details`
placements stay above. Missing cards retain their settings slots. Arrow keys and the
shared `src/ui/layout-menu.ts` provide alternatives to dragging.

Peak layout and ascent card docking share `src/ui/card-pointer-drag.ts` for
pointer ownership, threshold, capture/cancellation and edge autoscroll. Their
ghost/transform previews, native destinations, keyboard placement and settings
policies remain with their adapters. Peak weather, Summit Cloud Cover and ascent
weather share `src/ui/card-read-gate.ts` for read eligibility/lazy start and
`src/ui/latest-read.ts` for cancellation and latest-response ownership. Visibility
does not choose freshness or erase retained results. Weather charts share
`src/weather/weather-chart-scale.ts` and interval-aware hourly series/table code;
the ascent chart retains historical/GPX overlays and the peak chart its additional
metrics/reference heights. Opt-in `src/ui/card.css` supplies both weather cards'
palette/shell before feature CSS. See [card conventions](card-conventions.md) for
the current integration contracts and execution-world boundaries.

### Independent historical weather

Saved-ascent weather runs in an isolated bundle without a GPX/map dependency.
Its strict saved-date/peak reader performs a guarded first-party summit lookup;
public-provider weather reads omit credentials/referrers and have bounded
responses and page-memory caches. An optional user-supplied Open-Meteo key is
device-local and worker-owned: with one saved, the weather clients' shared
transport (`src/weather/open-meteo-transport.ts`) hands counted data requests
to `src/background/open-meteo-routes.ts`, which fetches the matching
`customer-` host so the keyed URL never starts in the Peakbagger page. The archive supplies a timestamp-only validated
GPX cursor channel, not track/location transfer or a privileged settings bridge.
Native report/Save ownership and restored GPS-node handlers remain intact.

Peak weather independently reads current-page summit metadata and supports an
explicit map-point action. Cloud pressure profiles and AQI have their own input,
capability and cache owners. Portable model/placement preferences contain no
coordinates, ascent identity or downloaded weather. Shared helpers do not merge
historical dates, provider policy or cross-IIFE cache state.

The single [weather guide](weather.md) owns feature behavior, model selection,
request counts, forecast/archival day semantics, limits, verification and audit
history. The [card conventions](card-conventions.md) own shared UI contracts.

### The fragile Leaflet seam

Peakbagger places its map in a same-origin `MasterMap.aspx` iframe and currently
publishes the Leaflet library as `L` and the map instance as
`mapsPlaceholder`. These are private, undocumented page globals. The analyzer
must run in MAIN world to read them; same-origin DOM access from an isolated
content script would not grant access to the page realm's JavaScript objects.
The iframe's `t` query parameter selects the native map context, while `d` is
an overloaded subject ID whose meaning follows that context. The maintained
mapping, including the distinction between `t=G` and `gt`, is documented in
[peakbagger-map-types.md](peakbagger-map-types.md).

The analyzer draws an extension-owned route line and casing without mutating
Peakbagger's native layers. Both are non-interactive and sent behind the native
route and markers. Segment breaks and the shared map-point budget are
preserved. On chart hover or keyboard selection, an extension-owned circle
marker moves to the selected coordinate; pointer hover is hidden when it ends.

The map iframe can reload underneath the parent. The analyzer re-resolves the
iframe, map, overlay and hover marker to avoid stale Leaflet objects. Missing globals, changed frame structure, cross-origin
access, or an unfamiliar Leaflet API disables only the affected overlay or
hover behavior. The chart and native map remain usable without console noise or
page mutation.

The parent page owns an accessible resizable viewport. Pointer and keyboard
resizing call Leaflet's `invalidateSize(false)` and persist only after the
interaction settles so key repeat does not exhaust `storage.sync` write quotas.
The map and Analyzer share a wrapping flex layout: when the chosen map width
leaves enough room for a usable chart they sit side by side, and enlarging the
map (or narrowing the page) naturally moves the Analyzer below it. In the split
layout the map stays sticky while the Analyzer scrolls.
The isolated `src/maps/basemap-memory.ts` reads the saved preference once
in each MasterMap document or Full Screen page with its own picker. It waits
for the native switch handler and map before applying a supported layer.
Missing choices leave the native default and the stored preference intact.
Only a trusted choice or Retry can start a save. The page adapter confirms
that a new Leaflet tile belongs to a changed layer or that Peakbagger
activated the selected Google or Bing map. For Maptoolkit the isolated
bridge waits for a valid renderer bitmap and its display on the map canvas.
All compatible maps honor the original device key. The worker clears
local choices on a synced opt-out and keeps the latest selection time in
`storage.session` so in-flight loads stay ordered across worker restarts.
Restoring it uses the same isolated vector bridge and one-use worker
authorization as a direct selection. The private code stays out of native
change events and portable settings. The standalone map shares all four of
its basemaps with Peakbagger’s 2D maps. The worker keeps the last compatible choice in
the local device record when a Peakbagger-only layer supersedes it. Settings
pushes never switch open maps. The standalone page waits for the settings
read to settle and discloses the provider before enabling **Load map**. When
location was allowed before the page opened, a visible tab reads one coarse
position after those settings settle and starts the map without the click.

## Deep dive: opt-in 3D terrain

MAIN-world surfaces own the native map and subject. The isolated terrain bridge
owns consent and an extension-origin frame; packaged MapLibre owns rendering.
Every message boundary revalidates bounded coordinate-only geometry and display
metadata. Raw GPX, track times/elevations, and page credentials stay outside the
frame.

3D is disabled by default. Trusted activation enables it; only then may an idle
toggle's hover/focus warm bounded DEM tiles. Mapterhorn elevation is required,
while selected raster or Maptoolkit imagery may fail independently.

Native 2D stays visible until terrain is usable and returns on fatal failure.
Switching exchanges center and equivalent zoom; bearing and pitch remain 3D
state. The bridge briefly parks a stopped frame for quick re-entry, with bounded
GPU retention. The frame and worker share a bounded, lock-coordinated DEM cache;
cache failure falls back to network.

[3d-map.md](3d-map.md) owns the lifecycle, protocol, validation limits, request
policy, cache/prefetch rules, failure taxonomy, and verification matrix. Earlier
provider and rendering investigations remain in [archive/](https://github.com/wilmtang/better-peakbagger/tree/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive).

## Deep dive: peak markers and non-ascent map surfaces

The 3D view mirrors Peakbagger's native peak feed without allowing the
extension-origin frame to contact Peakbagger. A MAIN-world coordinator derives
the native map context, requests the same feed in the page session, and relays a
validated all-or-nothing reply. New camera positions abort stale requests.

MapLibre's terrain-aware layer events do not reliably hit billboarded rings on
a pitched camera, so `src/terrain/terrain-frame-runtime.ts` renders terrain-positioned
Marker buttons; a bounded screen-space hit test remains only for the reduced-API
circle fallback. Peak anchors may be snapped to a nearby rendered DEM maximum
within a leash. The exact feed mapping, subject-peak preservation, interaction,
snapping rules, privacy boundary, and known limits are maintained in
[3d-peak-markers.md](3d-peak-markers.md).

### Full Screen GPS maps

`src/maps/big-map.ts` enhances Peakbagger's existing GPS layers rather than parsing a
second GPX. On group maps, it identifies genuine interactive native polylines,
preserves their color palette and popups, changes only the configured width,
and traces non-interactive casing underneath. A single-ascent map may also take
the configured route color.

The map and tracks can live in a same-origin child MasterMap frame, so the
coordinator resolves that frame before falling back to the top window. Layers
added or removed after startup receive or lose their casing accordingly. A
missing map, unfamiliar group layer, changed page global, or cross-origin frame
leaves the Full Screen map entirely native.

When 3D is enabled, the coordinator reads bounded coordinates from those
already validated native polylines, preserves per-track colors, and hands them
to the shared terrain bridge. It never replaces native hover, click, popup, or
trip-report behavior in 2D.

### Peak pages

`src/maps/peak-map.ts` supplies summit focus, subject identity, native map context,
and peak-feed replies for Peak pages. Its Dynamic Map shares the pointer/keyboard
viewport control with the analyzer in 2D and 3D, while saving its size separately
in Peakbagger page-local storage. Double-click resets the native starting size.
The compact Sun & Moon panel follows the map without overlaying it.
`src/maps/peak-links.ts` separately owns user-invoked weather, avalanche,
fire/smoke, imagery and CascadeClimbers links. They remain ordinary external
anchors, separate from the map coordinator, without fetching provider data.
Map additions beneath the native Web Map Links row recognize both the original
table pair and the pair inside BPB's resizable columns; unrelated tables and
ambiguous rows remain excluded. The peak-card and both real-extension smoke
checks require these additions alongside the general planning links.
Its ordering controller, `src/maps/peak-link-order.ts`, saves validated link IDs
as the `peakLinkOrder` extension setting through the settings worker. That order is
included in browser sync, settings file transfer, and GitHub settings backups.
See [Peak planning link order](development.md#peak-planning-link-order) for
stable IDs, future-link compatibility, and the mixed-version sync limitation.

## Deep dive: ascent filtering and in-page sorting

`src/ascent/ascent-filter.ts` runs on `PeakAscents.aspx`, personal `ClimbListC.aspx`
views, and the Buddy List at `report/report.aspx?r=b`. It resolves columns from
header text because Peakbagger serves different column sets for year, unit, and
detail variants. Rows are modeled from the page that was actually returned; the
extension never follows a backend sort link to silently change the result set.
The one exception honors the address: a `ClimbListC.aspx` link that asks for
every year (`y=9999`) lands on one year, so the filter presses the page's own All
button (`src/peakbagger/ascent-list-scope.ts`).

Filter chips compose with AND semantics, but a first visit leaves every filter
off so installing the extension never removes host rows without a choice.
Remembered boolean chip state and the page-local Trip report threshold live in
Peakbagger `localStorage`; malformed saved types fall back per field to the
all-off defaults. “Has beta” is a separate synced definition—trip report at or
above its configured word count, GPS, or external link—and the active definition
is printed beside that chip. The inline control is explicitly labelled “Trip
report filter” so activating both concepts reads as the AND operation it is.
Year separators disappear when a filtered section is empty and return with their
original rows.

Threshold input is coalesced to one animation-frame render. Rendering compares
the next row and year-section visibility to the applied state and writes only
actual changes, so a no-op value performs zero row writes instead of repainting
the full ascent table. The inline beta Settings control is a button with link
styling: only trusted keyboard/pointer activation mints its one-use navigation
capability, modifier intent is preserved, and the worker reuses the exact
registered Settings tab rather than accumulating duplicates.

The target table keeps its layout but remains unpainted during the short initial
settings/favorites reconciliation. It is revealed after remembered filters and
the optional newest-first ordering have settled, or immediately on an
initialization failure, preventing a flash of rows that are about to disappear
or move without risking a permanently hidden host table.

The full `PeakAscents.aspx` view also models the climber id from each row's
profile link. Its Favorites chip intersects those ids with either the custom
favorite list or the signed-in account's Buddy List cache. It is an ordinary
AND filter: Favorites plus Trip report means a matching climber whose row also
has a qualifying report. Compact views and personal `ClimbListC.aspx` omit the
chip because their rows do not expose the required climber identity.

Buddy mode is stale-while-revalidate. A saved cache filters immediately; only
an active Favorites chip starts a same-origin Buddy List refresh when the cache
is absent or older than seven days. Account identity scopes the cache, one page
load issues at most one refresh, and a failed refresh leaves the previous set
usable. Visiting the signed-in user's Buddy List reparses the rendered table
and updates the cache without another request. Custom-list and cache changes
propagate through `storage.onChanged`, so open ascent lists update in place.

Native header sort links become accessible buttons that reorder existing DOM
rows with type-aware stable comparisons. Exact ascending/descending date
reversal preserves Peakbagger's served ordering, including partial or unusual
dates. Non-date sorts hide year grouping; returning to date restores it. A
capture-phase guard holds an early header click until the document-start sorter
has either taken ownership or deliberately released the click back to normal
navigation. The Buddy List's GridView exposes no beta fields and not every
header has a native sort link, so all six displayed headers become frontend
sort controls while the beta bar and ascent-list newest-first preference stay
absent.

Compact views without the necessary beta columns degrade to a link to the full
all-years view. Missing headers or an unrecognized table opt out instead of
guessing column positions.

## Climber lists and ignored-report boundaries

See the maintained [climber lists guide](climber-lists.md) and
[delivery ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ignored-climbers.md). The existing favorites contract
below remains independent of ignored membership.

| Module | Boundary and responsibility |
| --- | --- |
| `src/favorites/ignored-climbers.ts` | Pure schema, exact HTTPS profile identity, bounded backup parser/serializer, visibility arithmetic and three-way merge with absence as a deletion |
| `src/background/ignored-store.ts` | Sole ignored-list writer; one mutation lane for idempotent entry operations, revision/signature-guarded replacements and atomic sync reconciliation |
| `src/favorites/ignored-client.ts` | Subscribe before read; generation/revision guards retain the latest valid local list after read errors |
| `src/favorites/favorite-source.ts` | Shared custom-or-Buddy source, positive account ownership, stale-cache use, bounded authenticated refresh, cancellation and late-response rejection |
| `src/favorites/climber-ignore.ts`, `options/ignored.ts` | Independent public-profile Ignore control and accessible manager tab, verified lookup, search/sort and entry Undo |
| `src/favorites/climber-card-state.ts`, `src/favorites/climber-hover-card.ts` | Pure link identity/membership presenter and top-level isolated name-link card; worker Favorite/Ignore operations, authenticated Buddy absence check before Ignore, and explicit inline Buddy actions |
| `src/favorites/buddy-client.ts`, `src/favorites/buddy-state.ts` | Exact owner/target/native-form validation, narrowly scoped Buddy POST, uncached confirmation and bounded intent schema; status recovery never repeats a POST |
| `src/background/buddy-store.ts` | Pending Buddy reservations in the shared climber-list lane; confirmed target cache reconciliation and configured custom-favorite updates, with partial-success recovery |
| `src/favorites/buddy-cache.ts`, `src/background/buddy-cache-store.ts` | Versioned full-report publication through the worker list lane; stale responses and rendered reports cannot overwrite later confirmed Buddy changes |
| `src/favorites/report-adapters.ts`, `src/favorites/peak-report-filter.ts` | Conservative isolated Selected Trip Reports adapter/controller; local peak preference and counted temporary reveal |
| `src/ascent/ascent-filter.ts` | One row-visibility loop for ordinary filters and ignored membership, compact views, group headers, badges, sorting and temporary full-list override |
| `src/ascent/ascent-report-visibility.ts` | Independently validated author heading and dedicated report-row boundary; retains nodes, recovers focus, suspends iframe URL/srcdoc and pauses media |
| `src/background/climber-list-sync.ts` | Device opt-in, scoped common baseline, reviewed transfer/setup/conflicts, durable proposals, restart recovery and post-upload local-edit rebase |
| `options/climber-list-backup.ts` | Settings transfer/sync UI, scoped impact/version preview and guarded whole-list Undo |

`bpbIgnoredClimbers`, `bpbPeakReportFilter`, `bpbIgnoredSyncState` and `bpbFavoritesSyncState` live in
`storage.local`. No ignored-list preference is added to the MAIN-world settings
bridge or browser-synced settings. Ignores are device-wide across Peakbagger
accounts; Buddy cache and pending Buddy intents are owner-scoped. Personal ascent
lists, Buddy reports, editors, native maps/GPX and server totals remain independent.

The name-link card loads at `document_end` on both supported HTTPS hosts with its
own stylesheet. It uses a manual nonmodal browser popover and fixed-position
fallback, preserves the original anchors, and subscribes to coherent membership
and authoritative settings. Hover is local and read-only. An explicit Ignore
addition revalidates signed-in Buddy membership through the bounded shared
request boundary; failures do not become an empty Buddy List. Favorite and Ignore
writes use the existing worker lane. Explicit Buddy actions in the card and
supported native profile controls use the same isolated-world adapter: fetch a
fresh owner/target-matching profile, validate its exact Add/Remove form, submit
only the selected Buddy control and allowed hidden fields with redirects refused,
then confirm through an uncached profile GET. Native form tokens stay in memory;
no page-world messaging capability is added.

`bpbBuddyIntents` in `storage.local` retains at most 100 minimal owner/target,
action, operation-token, tab, status and lease records. The shared climber-list
lane reserves unresolved targets against Ignore and conflicting Buddy actions
across tabs. Lease expiry and worker restart allow status-only recovery, never
another POST. Confirmation reconciles only that target without refreshing the
full Buddy cache's age; custom favorites follow the authoritative source/removal
settings. A failed local update retains a confirmed intent and reports partial
success so Retry can reconcile locally without repeating the server write.
Dismissed writes remain bound to their original climber, and BFCache restoration
refreshes lists and settings before enabling actions. See the
[hover-card delivery ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/climber-hover-card.md) for local evidence and
remaining live-server/native accessibility release checks.

The new peak and detail bundles run isolated at `document_start`. They conceal
only a positively identified region during a bounded initial read and recover
readability on failure. Reveal/full-list flags stay in page memory and reset on
reload/navigation/BFCache. Ordinary filters continue to compose; unknown author
identity does not become the signed-in account. This is presentation hiding,
not a network-blocking boundary.

Sync uses the same exclusive GitHub queue as other writers, rather than its
coalescing last-snapshot root-file path. Every ref retry reads and merges current
remote/local state again. The proposal is durable before ref advancement; list,
baseline and cleared journal are stored together in the shared climber-list mutation queue.
Auth epoch/repository/branch checks and cancellation protect both commit and
reconciliation. Browser startup and rate-limited manager opening check opted-in
sync; ordinary worker starts only recover proposals and maintain the durable
alarm, so page visits do not initiate routine GitHub checks.

## Deep dive: favorite climbers

Favorite Climbers is not one interchangeable list. It is a source selector, two
device-local datasets with different lifecycles, one page-local filter state,
four ingestion paths, and an optional explicit transfer path. Keeping those
roles separate is the central invariant: changing source must not copy or delete
data, a stale Buddy cache must not become a custom list implicitly, and browser
sync must never acquire the third-party names stored in either local dataset.

### Runtime topology and ownership

| Module or surface | Runtime boundary | Owns | Does not own |
| --- | --- | --- | --- |
| `src/favorites/favorite-climbers.ts` | Pure ES module bundled into each caller | Validation, normalization, bounds, parsers, merge/mirror semantics, native Buddy-action labels, stable signatures, effective membership, comparators, and fuzzy scoring | Applying a mutation to the stored list, DOM globals, storage, fetch, extension messaging, or UI |
| `src/ascent/ascent-filter.ts` | Isolated content script at `document_start` | Peak-ascent row identities, Favorites chip state/count, automatic Buddy revalidation, and opportunistic Buddy-page caching | Custom-list management or GitHub transfer |
| `src/favorites/climber-favorite.ts` | Separate isolated content script at `document_end` | The custom-favorite control plus native Buddy-action detection, full-navigation and in-place postback refresh, and confirmed custom-list synchronization | Arbitrary profile lookup or trusting an unconfirmed click as a successful Buddy mutation |
| `options/favorites.ts` (on `options/favorites.html`) | Standalone list page | Source selection, Buddy refresh status, custom-list provenance counts/filtering, and reversible bulk actions including the mirror confirm/undo | Direct custom-list persistence, GitHub token access, or repository writes |
| `options/climber-list-backup.ts` | Settings → Backup & sync | GitHub backup, sync status, conflict review and restore/Undo for each climber list, plus shared device-local sync control | List rendering, source selection, or Buddy fetching |
| `src/profile/profile-backup-core.ts` | Pure shared module | Signed-in owner discovery and numeric URL identity | Favorites persistence or request orchestration |
| `src/peakbagger/peakbagger-request.ts`, `src/peakbagger/peakbagger-response.ts`, and `src/peakbagger/peakbagger-error.ts` | Shared request boundary | Authenticated fetch policy, response classification, parsing failures, and actionable error copy | Favorites schema or persistence |
| `src/background/favorites-store.ts` and `src/background/background.ts` | Extension worker | Sender-gated, serialized device-local custom-list mutations; latest-value add/remove/keep/merge operations; signature-gated replacements | Buddy-cache fetching, source selection, rendering, or GitHub transfer |
| `src/background/github-routes.ts`, `src/github/github-write-queue.ts`, and `src/github/github-client.ts` | Extension worker | Shared GitHub write queue, connection/token/routes, fixed `favorite-climbers.json` path, repository validation, serialized writes, and restore reads | Interpreting or mutating the favorites schema |

`options/favorites.ts` owns list management on its own page,
`options/favorites.html`; the Settings **Climber lists** subsection comes first
under **Ascent beta filter** and keeps only a link to it, and
`options/climber-list-backup.ts` keeps the GitHub backup and restore
under **Backup & sync**. The two coordinate only through storage and the
signature-gated worker replacement, so restore confirms and undoes on the
Settings page while an open list page redraws from the resulting storage change.
It fetches authenticated Peakbagger
pages through the shared Peakbagger request boundary, then parses validated
documents with the shared pure modules. Buddy refresh goes directly to the
signed-in account's `report/report.aspx?r=b` page, deriving the owner id from
that same response so the cache remains owner-scoped without a separate
home-page probe. If browser cookie policy makes that extension-origin request
appear signed out, the options page opens an inactive extension-owned redirect
helper that navigates to the same first-party report. The existing report
content script validates the rendered owner and refreshes
the local cache; the options page accepts only that newly validated cache and
closes its tab before completing the import. Custom additions verify that the
fetched public profile id matches the requested id. Delete is an id-based
operation, merge is additive, and mirror and GitHub restore are complete
replacements with a brief local Undo snapshot. The manager's counts and tags
come from `favoriteGrouper`: a favorite in the saved Buddy List is a buddy
whatever its provenance, a `source: 'buddy'` entry outside it is a former buddy,
and the rest are manual. Without a cache, or with `fetchedAt: 0` (assembled from
single-profile confirmations, so it cannot prove absence), they fall back to
provenance. The filter composes with the name/id search without changing storage.

Removing all former buddies refreshes the report first, then sends a
signature-gated replacement built from the latest list. It refuses to confirm
when the report is empty or its owner changed, and drops an open confirmation if
the reviewed people change. **Keep** is an id-based
`keep` mutation that sets `source: 'manual'`. `otherBuddies` drops the owner's own
report row from imports and counts; the cache retains it because Buddy-mode
filtering has always included the owner's ascents.

The standalone manager subscribes through shared settings so source selection
and Buddy-removal preferences follow changes in other tabs. Revision checks
prevent delayed startup reads or write replies from replacing newer confirmed
values; failed writes roll back to that latest confirmed state.
`options/options-utils.ts` supplies keyed row/action focus restoration shared
with the report-draft manager. Refresh, sorting, and Undo expiry retain a
meaningful nearby control without redirecting focus from unrelated fields.
It also supplies `setButtonBusy` for temporary action unavailability: the button
keeps focus through `aria-disabled` and `aria-busy`, while each owning operation
must guard repeated activation. Restore confirmation only takes or returns
focus when its initiating control or closing panel still owns focus. Permanent
unavailability, such as a disconnected backup, continues to use native disabling.

Both content scripts use the default isolated extension world, not Peakbagger's
MAIN world. They can read the rendered DOM and extension storage without exposing
privileged APIs through a page global or `postMessage` bridge. The manifest
loads the ascent-filter bundle on `PeakAscents.aspx`, `ClimbListC.aspx`, and the
Buddy report endpoint; the smaller climber-favorite bundle loads only on public
`climber.aspx` pages. `scripts/build-config.mts` composes both bundles with the
single settings schema and favorite-climbers contract.

### Persisted state and schemas

There are six relevant persisted values:

| Location | Key | Shape and authority | Lifecycle |
| --- | --- | --- | --- |
| `storage.sync` | `bpbSettings.favoritesSource` | `buddies` or `custom`; validated by `settings-schema.ts`; defaults to `buddies` | Syncs as a preference through the browser account |
| `storage.sync` | `bpbSettings.removeFavoriteWhenBuddyRemoved` | Whether a confirmed native Buddy removal also removes that climber from the custom list; defaults to `false` | Syncs as an explicit destructive-behavior preference through the browser account |
| `storage.local` | `bpbFavoriteClimbers` | Authoritative custom list | Device-local until edited, restored, extension data is cleared, or the extension is removed |
| `storage.local` | `bpbBuddyCache` | Last successfully parsed Buddy List plus owner and fetch time | Device-local stale-while-revalidate cache; no expiry deletion |
| Peakbagger `localStorage` | `pbAscentBetaFilter.v1.fav` | Whether the Favorites chip is selected | Page-origin UI convenience; independent of the source and datasets |
| Peakbagger `sessionStorage` | `bpbPendingBuddyMutation` | Versioned intended action, target climber id, and capture time | Tab-scoped navigation handoff; consumed on the next supported climber-page load, ignored after five minutes, or discarded when the tab closes |

The custom list is schema-versioned:

```js
{
  schemaVersion: 1,
  entries: [
    {
      cid: 900002,
      name: "Example Climber",
      addedAt: 1784667845000,
      source: "manual" // or "buddy"
    }
  ]
}
```

The Buddy cache is intentionally narrower and is not a custom-list snapshot:

```js
{
  ownerCid: 900001,
  entries: [
    { cid: 900002, name: "Example Climber" }
  ],
  fetchedAt: 1784667845000
}
```

`source` on a custom entry records provenance, not current Buddy membership. It says whether that entry
was added manually or copied from a Buddy operation; it does not select the
effective mode, opt the entry into removal synchronization, or make it part of
the live Buddy cache. The global removal preference controls confirmed native
Buddy removals regardless of an individual favorite's provenance.

Every reader cleans data through `src/favorites/favorite-climbers.ts` before use. Climber
ids must be positive safe integers. Names replace non-breaking spaces, collapse
whitespace, trim, and retain at most 200 UTF-16 code units. Added-at values must
be finite and non-negative, and custom provenance must be exactly `manual` or
`buddy`. Lists preserve the first valid occurrence of each climber id and input
order, discard later duplicates or invalid entries, and stop after 1,500 entries.
Unknown properties do not survive cleaning.

The two envelopes fail differently by design. An absent, non-object, or unknown
custom `schemaVersion` becomes an empty version-1 custom list. An invalid Buddy
owner or fetch time invalidates the whole cache and becomes `null`; invalid
individual Buddy rows are skipped. The cache has no schema version, so a future
incompatible cache shape requires either backward-compatible structural cleaning
or a new storage key. GitHub restore is stricter than an ordinary local read: it
rejects the entire import if its schema is unknown, it exceeds 1,500 raw entries,
or cleaning would remove even one malformed or duplicate entry.

The 1,500-entry bound is a product guardrail, not a Peakbagger or browser hard
limit. Peakbagger's Buddy List is capped at 100, while the custom mode is meant
to outgrow it. The current options UI renders the entire list and every mutation
rewrites one JSON object, so an unbounded import would make storage, rendering,
and backup costs attacker- or accident-controlled. The scale gate renders and
serializes all 1,500 entries; raising the bound again requires repeating that
large-list UI and backup verification. Removing it does not create genuinely
unlimited browser storage.

### Effective membership and filtering

`favoriteSet(mode, favorites, buddyCache)` chooses exactly one source and returns
a `Set` of numeric climber ids:

```text
mode == custom  -> cleaned bpbFavoriteClimbers entries
otherwise       -> cleaned bpbBuddyCache entries
```

There is no automatic union. Switching from Buddy to custom mode leaves both
datasets untouched and merely changes which one supplies the set. This also
means the synced mode can arrive on a second browser while its device-local
custom list is empty; the user must populate it locally or explicitly restore
`favorite-climbers.json`.

On a full `PeakAscents.aspx` page, `src/ascent/ascent-filter.ts` extracts the first
`climber.aspx?cid=...` profile identity from each ascent row. Rows without a
valid climber id never match. It then marks each record by `Set.has(cid)`. The
source-specific chip reads **Climbing buddies** or **Fav climbers** and shows
the number of matching ascent rows, not the number of stored climbers. Buddy
mode omits the count until a valid owner-matching Buddy List has been loaded;
after a valid empty list is loaded, `0` is meaningful and displayed. The chip
composes with every other filter using AND semantics.

An empty effective set keeps a persisted active Favorites chip active and renders
an honest empty state with recovery controls. Unavailable data is distinguished
from zero and gets Retry; it never silently makes the active predicate ineffective.
Later coherent source updates recalculate the same saved filter. Compact Peak Ascents views deliberately retain the existing
“open the full details view” notice instead of mounting only part of the filter
bar. Personal `ClimbListC.aspx` pages omit Favorites because every row belongs
to the one listed climber and does not expose a meaningful cross-climber filter.

### Buddy acquisition and cache state machine

Peakbagger exposes no Buddy API used by this feature. Network refreshes read the
authenticated HTML report at one of these forms:

```text
options page:  /report/report.aspx?r=b
ascent filter: /report/report.aspx?r=b&cid=<signed-in-owner-cid>
```

The options page omits `cid` so Peakbagger resolves the current account and the
extension derives `ownerCid` from that same response. The shared site favorite-source resolver
requires the rendered page owner, includes that id, and requires the response owner
to match.

The shared request boundary uses authenticated, no-cache fetches with a bounded
timeout, then applies `classifyResponse(..., { kind: 'buddies' })` before parsing.
A confirmed managed challenge, failed or rate-limited response, login page, or
body without both the Buddy List marker and `RGridView` is rejected and mapped
to a typed, actionable error. Cloudflare scripts or headers on an otherwise
successful response do not override that resource validation. The parser then
examines only cell zero of each `#RGridView` row, accepts an exact
`/climber/climber.aspx?cid=...` link, and persists only the normalized id/name
pair. The fetched HTML, other Buddy columns, and ascent history are never
persisted.

The cache can be populated through four paths:

1. **Active filter revalidation.** On `PeakAscents.aspx`, the content script
   discovers the current account from rendered “My Ascents”, “Add Ascent”, or
   “My Home Page” navigation. It fetches from `location.origin` only when Buddy
   mode and the Favorites chip are active, the owner is known, and the cache is
   absent or stale. A fresh cache causes no request.
2. **Options actions.** The extension page cannot trust a Peakbagger page DOM for
   current identity, so it fetches the signed-in Buddy endpoint without `cid` and
   derives the owner from that validated response. **Refresh now**, Sync, and
   Mirror each request the current report even when the stored cache is fresh;
   simultaneous actions join the same in-flight request.
3. **Zero-network opportunistic refresh.** When the user visits a Buddy report
   whose URL `cid` equals the owner detected in that rendered page, the ascent
   content script parses the already displayed table and rewrites the cache
   after the Buddy table has passed normal sorter initialization. This happens
   regardless of the selected source and issues no extra request.
4. **Confirmed native Buddy mutation.** On another climber's public profile,
   the content script recognizes only an unambiguous native Add/Remove Buddy
   control on an unmodified primary click or form submission. It writes a
   `{version, action, cid, at}` marker to Peakbagger's tab-scoped
   `sessionStorage`; a full-page postback is handled when the next supported
   climber-page document consumes and deletes that marker, accepting it only for
   the same target within five minutes. An ASP.NET partial postback is handled
   when the existing document observes the native control change to the opposite
   action; it consumes the same marker without waiting for navigation. Either
   path then fetches the signed-in Buddy report. The response owner must match
   the current signed-in identity and the target's membership must match the
   intended action before the custom list changes. The validated report refreshes
   the Buddy cache even when an action is unconfirmed; request, identity, parse,
   or storage failure preserves both previously stored datasets.

All full-report publications share the worker lane with confirmed Buddy changes.
Readers take a persistent cache-version snapshot before fetching; publication
compares it with the current `bpbBuddyCacheEpoch` version. Confirmations and
accepted refreshes advance that device-local marker. A superseded response leaves
the cache unchanged and asks for another refresh. Rendered reports also carry
their navigation time, so a document older than the last cache update cannot
replace it. Repeated helper reads retain that report's original timestamp;
Options can acknowledge an identical already-published result without writing it
again. The version marker is not part of favorite exports or GitHub backups.

Cache states have precise behavior:

| State | Filter behavior | Refresh behavior |
| --- | --- | --- |
| Fresh, matching owner | Uses cached ids immediately | Automatic filter path skips the request; options refresh, merge, and mirror still request the current report |
| Stale, matching owner, non-empty | Uses stale ids immediately | An active Favorites chip revalidates in the background |
| Stale refresh fails | Keeps using the stale ids | A later eligible user trigger may retry |
| Matching owner, empty entries | Represents a valid empty Buddy List; an active Favorites predicate shows no matches | Options refresh, a later Buddy-page visit, or eligible revalidation after it becomes stale can replace it |
| Different detectable owner | Treats the cache as absent without deleting it | Fetches the current owner's list when eligible |
| Owner cannot be detected | No Buddy cache is used without positive owner evidence | No automatic page request; options reports sign-in state after validating the Buddy response |
| Invalid cache envelope | Treats it as absent | A successful eligible refresh replaces it |

Seven days is only the freshness boundary:

```text
fresh := now - fetchedAt <= 7 days
```

There is no deletion timer. Stale data can remain useful indefinitely until a
successful refresh replaces it or extension data is cleared. Assigning the
new cache before `storage.local.set()` also lets the current page use a parsed
result if persistence fails, but that result will be lost on reload and the old
stored value remains authoritative for other pages.

The automatic-filter and options refreshers each keep one in-flight promise, so
simultaneous triggers on that surface join the same request. That is a concurrency
coalescer, not a one-request-per-page budget: once a failed request settles, a
later eligible trigger can retry. After a successful refresh the new `fetchedAt`
normally makes further automatic triggers no-ops.

### Custom-list mutation paths

Every custom-list write is a `FAVORITES_MUTATE` request to the extension worker.
`src/background/favorites-store.ts` serializes those requests, rereads the
latest `bpbFavoriteClimbers` value for each one, and writes only the computed
result. Add, remove, and Buddy merge messages carry intent, not a UI-computed
whole-list snapshot, so independent operations from different tabs compose.
Only an absent key represents an empty list. Unsupported schemas, malformed
entries, duplicates, and over-capacity saved lists reject every mutation while
preserving the stored value.
Mirror, GitHub restore, and bulk Undo are intentionally destructive replacements:
they carry `backupSignature()` for the exact list the user reviewed. A different
current signature produces a visible stale-list error and returns the latest
list without writing.

This boundary prevents extension UI contexts from racing one another; it is not
a durability layer above browser storage. A browser/extension-process crash or
a rejected `storage.local.set()` can still lose the in-flight operation, and
the caller treats that as a failure instead of announcing success. A raw
DevTools write or obsolete extension build can bypass the worker queue, though
the next queued operation still rereads it and a reviewed replacement still
fails its signature check.

Within that boundary, the options manager supports these distinct operations:

- **Search and total** always report the complete custom-list size, or the
  matching and total sizes while filtering. Search is accent-insensitive and
  ranks exact, prefix, substring, initials, ordered-subsequence, and bounded
  typo matches across name tokens. Numeric name/id tokens stay strict so a
  neighboring climber id never appears as a typo match. Relevance uses the
  selected name/newest ordering as its stable tie-breaker and never rewrites
  storage order.

- **Add by id or link** accepts a positive id or an exact Peakbagger
  `climber.aspx?cid=...` URL. It fetches the canonical public profile, rejects
  challenge/login/wrong-content responses, requires a `ClimbListC.aspx` identity
  link whose id equals the requested id, and derives the stored name from the
  page heading. This prevents a redirect or unrelated HTML page from assigning
  the wrong identity.
- **Sync buddies** fetches the current report and merges it. A failed or empty
  report, or one for a different account than the saved cache, changes nothing;
  pressing again accepts the new account. The merge is additive. It preserves
  every existing custom entry and its name, timestamp, order, and provenance;
  only missing Buddy ids are appended with one current timestamp and
  `source: 'buddy'`, stopping at the 1,500-entry bound. Ignored climbers, and ids
  reserved by a pending ignored sync, are left out and counted rather than
  failing the merge. Existing names are not refreshed from the Buddy page. The
  worker returns the added ids, so the six-second Undo removes only those
  entries from the latest list. The row's status line shows progress, an
  actionable failure, or the result with **Review** for favorites who are no
  longer buddies; once the list changes it returns to the saved report's size
  and age.
- **Mirror buddy list** first fetches the current report, then shows an explicit
  confirmation naming both how many buddies will be added and how many custom
  favorites will be removed. Cancel or Escape leaves storage untouched; only
  the destructive confirmation replaces the list. While that write is pending,
  the dialog remains visible and busy, source changes and cancellation are
  blocked, and deliberate focus stays inside the confirmation. Success alone
  dismisses it; failure restores the reviewed payload and confirmation focus so
  the same operation can be retried without refetching. Every resulting entry
  receives the current timestamp and Buddy provenance, followed by a six-second
  in-memory Undo. Mirror leaves a persistent summary with the added count,
  removed count, and resulting custom-list size.
- **Delete** persists removal immediately but leaves a six-second inline Undo
  row. Undo reinserts the exact prior entry. Sorting by name or added date only
  changes rendered order; it does not rewrite storage order.
- **GitHub restore** is another complete replacement with the same bulk Undo
  mechanism. Closing or reloading the options page discards the Undo snapshot,
  not the already persisted replacement.
- **Native Buddy changes** always refresh the owner-scoped Buddy cache after
  Peakbagger completes the profile-page action. In custom mode, a confirmed add
  prepends a missing `source: 'buddy'` favorite without rewriting existing
  metadata. A confirmed removal preserves the custom favorite by default; the
  **Keep Buddy removals in sync** setting opts into removal. Full lists and
  unconfirmed/failed actions fail non-destructively.

On public climber pages, `src/favorites/climber-favorite.ts` mounts a compact outlined or
filled star beside the page title only when custom mode is active, the page
exposes a valid id/name, and the page id is not the detected owner id. Its full
add/remove action remains in the accessible label and tooltip. Add creates a
manual entry from the already rendered, identity-bound page; remove deletes the
matching id. The control is disabled while its worker mutation is pending and
when the last observed list is already at the bound. The worker applies that
add/remove intent to the latest stored list; its limit check is authoritative,
so a concurrent addition cannot truncate an existing tail entry.

Custom profile names are snapshots, not a synchronized directory. They change
only when an operation writes a new entry; merge deliberately preserves the
existing entry for a duplicate id. Removing and re-adding, or mirroring from a
new Buddy fetch, is what records a newer displayed name.

### Live convergence and source changes

Open ascent lists and climber pages subscribe to `storage.onChanged`. A local
custom-list or Buddy-cache write is cleaned again, the effective set and row
counts are recomputed, and the current DOM is rerendered without navigation.
They separately subscribe to the validated settings module so a source change
switches the effective set and mounts or unmounts the climber-page control live.
The options page debounces its own local-storage change refresh to avoid
rerendering between closely related writes.

The manager and profile actions send mutations to the worker. Both list stores
and sync use the same queue, so each update checks the latest membership before
it changes local storage. Reviewed replacements additionally check their saved
signature and, for ignored climbers, the list revision.

### GitHub transfer and privacy boundary

Custom favorites stay in local storage. The manager now provides bounded,
kind-checked JSON export/import through `src/favorites/climber-files.ts` and
`options/climber-files.ts`; ignored climbers have a separate file. Imports
preview replacement counts, then use the existing worker signature/revision
checks and list membership policy. Concurrent local changes require a new
review. No file operation changes Peakbagger Buddy membership.

Climber-list sync reads and writes the two fixed repository files through the
shared GitHub queue. Both lists use `src/background/climber-list-sync.ts` for
scoped baselines, three-way merge, conflict review and interrupted uploads.
Manual backup and restore remain available with sync off. An upgrade preserves
each list's existing automatic transfer choice. See [Climber lists](climber-lists.md)
and [GitHub recovery](github-ascent-backup.md).

Exports exclude Buddy cache owner/fetch metadata, native Buddy membership,
filter state and settings. The selected source and Buddy-removal behavior are
portable settings; entry membership and source provenance travel only with the
list's own JSON/GitHub transfer. Peakbagger HTML and authenticated cookies remain
within the Peakbagger/browser boundary.

### Failure semantics and troubleshooting

| Symptom or failure | Expected behavior | First evidence to inspect |
| --- | --- | --- |
| Favorites chip is disabled with no cache | No rows are hidden; signed-out pages cannot start a Buddy request | Whether owner navigation exposes a numeric `cid`, then `bpbBuddyCache` |
| A different account signs in | Old cache remains stored but is ignored when the new owner is detectable | Current DOM owner id versus cached `ownerCid` |
| Buddy request receives login, Cloudflare, rate-limit, or unexpected HTML | Response is rejected; stale cache survives; an absent cache shows an actionable error | Network status/body classification and the chip/options status |
| Buddy refresh appears successful only until reload | The parsed in-memory result may have been usable while `storage.local.set()` failed | Extension storage errors and persisted `fetchedAt` |
| Custom add reports no climber | No write occurs when the requested id, returned identity link, and heading cannot be proven consistent | Canonical profile response and `ClimbListC.aspx?cid=` identity link |
| Switching source appears to lose people | No data was deleted; the other dataset became effective | `favoritesSource`, then both local storage keys |
| Restore reports a newer/invalid format | Existing custom list is untouched and no Undo state is created | Raw `favorite-climbers.json`, version, duplicates, entry count, and required fields |
| A mirror, restore, or bulk Undo says favorites changed in another tab | The replacement is rejected; the current list is returned and remains untouched so the user can review it again | Reviewed `backupSignature`, current `bpbFavoriteClimbers`, and the `FAVORITES_MUTATE` response |
| An add/remove/merge reports storage unavailable | The mutation is not claimed as saved; the worker queue remains usable for a later retry | Extension storage errors and whether `bpbFavoriteClimbers` changed |

From an extension-page DevTools console, the authoritative diagnostic reads are:

```js
await chrome.storage.sync.get('bpbSettings')
await chrome.storage.local.get(['bpbFavoriteClimbers', 'bpbBuddyCache'])
```

Do not infer a networking problem from an old `fetchedAt` alone: automatic
revalidation is intentionally gated by Buddy mode, an active Favorites chip, a
detectable owner, staleness, and the absence of another in-flight refresh.

The response classifier and parser form two separate defenses. The classifier
prevents a login or challenge page from poisoning the cache. It cannot, however,
distinguish a genuinely empty Buddy List from a future markup change that leaves
the “Buddy List” and `RGridView` shell intact but moves profile links out of the
first column. In that case the current parser can persist an empty cache. This is
a known live-markup risk, not something fixture tests can prove away.

### Verification coverage and blind spots

The focused automated evidence is deliberately split by boundary:

- `test/favorites/favorite-climbers.browser.mts` covers schema cleaning, deduplication, name
  normalization, TTL edge behavior, URL/input parsing, synthetic Buddy parsing,
  merge/mirror and Buddy-mutation semantics, effective source selection,
  comparators, and fuzzy scoring.
- `test/favorites/favorites-store.test.mts` covers serialized concurrent
  operations, stale-signature replacement rejection, bounds, and queue recovery
  after a failed storage write.
- `test/profile/profile-backup-core.browser.mts` covers Buddy/climber response acceptance
  and rejection of wrong or challenged content.
- `test/peakbagger/peakbagger-request.test.mts` and `test/peakbagger/peakbagger-request.browser.mts` cover origin and fetch policy, timeouts,
  response classification, typed failures, and document parsing.
- `test/ascent/ascent-filter.browser.mts` covers custom AND-filtering, persisted chip state,
  live storage updates, owner-scoped cache use, stale-while-revalidate fetch,
  and zero-network Buddy-page caching.
- `test/options/options-favorites.browser.mts` covers source switching, provenance counts/filtering,
  identity-checked add, live totals and fuzzy search, reversible delete/mirror/restore,
  Buddy refresh, merge, the former-buddy review, and the default-off removal preference.
- `test/options/options-ui.browser.mts` covers distance-aware sidebar navigation;
  `test/options/options-github.browser.mts` covers the explicit GitHub messages.
- `test/favorites/climber-favorite.browser.mts` covers manual add/remove, self exclusion,
  Buddy-mode absence, live source/list changes, native action detection, owner
  validation, and both Buddy-removal policies.
- `test/scale/favorites/favorite-climbers.scale.browser.mts` renders the full 1,500-entry options
  list, searches it, and serializes all entries through the explicit GitHub
  backup action.
- `test/github/github-client.test.mts` and `test/github/github-backup-integration.test.mts`
  cover fixed-root-file Git mechanics, conflicts, feature gates, extension-only
  messaging, missing restore files, and token confinement.
- `test/settings/settings-schema.test.mts`, `test/project/manifest-capture.test.mts`, and the
  fixture-privacy guard pin the default/allowlist, isolated-world routes and
  bundle composition, and synthetic third-party fixture data.

Those tests use browser fixture pages, stubbed fetch/storage, and a reduced synthetic Buddy
fixture. They do not prove the current live Peakbagger markup, an authenticated
cookie flow, Cloudflare behavior, real browser interpretation of the manifest,
simultaneous multi-tab conflict behavior, or the empty-list-versus-markup-drift
ambiguity. The hidden Chrome and Firefox verifiers load the real manifests and
exercise a 1,500-row total/search/long-navigation path plus confirmed native
Buddy add/remove flows under both removal policies. They still use synthetic
HTML and storage, so an authenticated, minimal, read-only browser check is
required before a release that changes Buddy parsing, owner detection, request
classification, or the live options/climber UI.

## Deep dive: GitHub ascent and TR backup

GitHub backup is opt-in. Worker-owned device flow and repository selection keep
credentials in device-local storage. Content scripts read authenticated
Peakbagger forms and published GPX; the worker validates messages and serializes
atomic, non-forced GitHub writes. Provider GPX is never backup input.

Manual backup requires a complete persisted owner form. Automatic backup also
requires a fresh matching Save snapshot; revisiting an ascent cannot trigger a
commit. Deletion mirroring has separate consent and requires the authenticated
owner list to prove the ascent absent before removing only extension-owned
files. Unrelated repository paths and user files survive writes and renames.

Full-profile production runs in the owner tab with bounded buffering and one
GitHub consumer. Failed batches remain retryable; committed repository folders
are the resume checkpoint. Settings, climber lists, and photo metadata use the
same worker write boundary with their own schemas and confirmation rules.

[github-ascent-backup.md](github-ascent-backup.md) owns source completeness,
Save correlation, repository schemas, credential transfer, batching,
backpressure, conflict handling, recovery, and verification limits.

## Deep dive: site-wide theme startup

Dark mode requires dark pixels before first paint, then the complete stylesheet
and `data-bpb-theme="dark"` on `<html>` for the final page. A tiny
`content/theme-early.js` bundle runs first at `document_start`: it reads the
page-local `system`/`light`/`dark` mirror and paints a temporary neutral-dark
fallback without importing the settings schema or storage adapter. The full
`content/theme.js` bundle then injects the reviewed site stylesheet, starts the
dynamic inline foreground/background color watcher, reasserts the marker, and
removes the fallback.

`chrome.storage.sync` remains authoritative. Its asynchronous initial read and
change subscription reconcile the mirror and update open pages. Every apply
reasserts the sheet before the attribute, making the stylesheet-before-theme
invariant idempotent if a node was removed or an unpacked extension reloaded.
If accessing the page storage property or reading the mirror throws, both
bundles use the system theme until the extension settings arrive.

The inline transformer preserves source declarations in extension-owned custom
properties, watches later DOM/style mutations, and excludes the light
photographic header plus extension-owned components. It is intentionally not a
general CSS/image/SVG dark-mode engine. The focused rationale, Dark Reader
comparison, first-visit compromises, and lockstep invariant are in
[dark-mode-flash.md](dark-mode-flash.md).

## Deep dive: storage and lifecycle

| Store | Owned data | Lifecycle rule |
| --- | --- | --- |
| `storage.sync` | Portable preferences and feature gates, excluding automatic-transfer consent | Validated by the single settings schema; no secrets |
| `storage.local` | Device settings and transfer consent, GitHub token/repository, ImgBB API key, custom favorites, ignored climbers, Buddy List cache, report drafts, terrain-cache index, automatic-backup state | Device-local and never browser-synced; credentials leave it only for their explicit manual settings-file export, favorites are bounded, Buddy cache is owner-scoped, report drafts expire |
| `storage.session` | Capture-job metadata and generation-scoped reduced GPX payloads, prepared drafts, Peakbagger helper leases and validated rate-limit cooldown, pending report-save intents, save-time backup snapshots, ascent-deletion intents/tombstones, pending device auth | Short-lived and identity-bound; capture/report-save/backup/delete records expire after 30 minutes, helper leases expire, and cooldown is discarded at its validated retry time |
| IndexedDB `betterPeakbaggerPhotos` | Photo catalog, annotation projects, original/thumbnail blobs, upload journal, ImgBB delete URLs, tombstones | Authoritative device-local photo library; deleted assets are eligible for pruning after 30 days, tombstones remain |
| CacheStorage | Successful Mapterhorn DEM responses | Best effort, bounded by the local LRU index |
| Peakbagger `localStorage` | Filter UI state and early theme mirror | Page-local convenience state, never authoritative extension credentials |
| Peakbagger `sessionStorage` | Pending native Buddy action marker | Tab-scoped navigation handoff; consumed on the next supported climber page, ignored after five minutes, and never treated as proof of success |

Freshness checks reject expired jobs, drafts, snapshots, and authorization
records on read. A five-minute alarm performs physical cleanup, but correctness
never depends on the alarm firing before an expired read.

Cancelling capture deletes its job immediately and invalidates the transaction
identity, so late provider or lookup results cannot recreate it. A new capture
or local-file process supersedes older work for the same scoped tab.

Full-profile backup intentionally has no local checkpoint. Each repository
commit is atomic and the next run diffs the current ascent list against stable
root folder identities. Terrain cache entries are also non-authoritative:
missing bytes are a cache miss, not corrupt product state.

## Deep dive: verification boundaries

No single green command proves the extension works:

- `npm test` builds `dist/` and runs pure modules, privacy gates and worker
  state in Node. `npm run verify -- dom` evaluates the shipped IIFE bundles in
  hidden Chromium and Firefox fixture pages for DOM behavior. Neither lets a
  browser interpret the real manifest.
- `npm run test:scale` separately exercises the 4,145-row ascent fixture, a
  synthetic 100,000-point provider GPX, and the complete 1,500-entry favorite
  manager/search/backup path so the default local loop can stay fast without
  losing large-input coverage.
- `npm run lint` catches JavaScript errors without rewriting source, then checks
  the built extension package and accepts only the seven owner-annotated
  manifest/dependency warnings, counted per `(code, file)`; a
  new warning, an extra or missing occurrence in an owned file, an error, or a
  notice fails. Generated line and column numbers are not pinned, because every
  vendored warning's position is a byte offset into a bundle. Both lint stages
  run in CI and in release CI. Neither establishes runtime behavior.
- `npm run audit:ci` requires zero advisories in shipped code and reports tooling advisories without failing. The development-only
  `web-ext` 10.7.0 / `addons-linter` 10.13.0 path uses patched `image-size` 2.0.4;
  the former time-limited exception has been removed. The older
  `brace-expansion` acceptance is gone: `package.json` keeps the dev-only
  `minimatch@^3` path on patched 1.1.21 through a scoped override.
  Forge now resolves patched 1.4.2. The unpatched deepmerge advisory stays in tooling only.
- `npm run verify -- browsers` loads the real unpacked Chrome and derived Firefox
  manifests in hidden isolated profiles. It exercises runtime origins,
  execution worlds, storage, worker/background startup, manifest surfaces,
  native file assignment, draft identity, exactly-once Preview, the no-Save
  boundary, 1,500-row favorite search and settings navigation, native Buddy
  synchronization under both removal policies, and the packaged photo page's
  image decode, IndexedDB autosave, and layout boundaries.
- `npm run verify -- packages CHROME.zip FIREFOX.zip` runs those gates against
  the exact minified store archives.
- Ordinary Test CI runs the snow and independent peak-card matrices per browser
  alongside generic layout checks. Its separate hardware snow-map matrix is
  also required by the aggregate. Surface checks compare actual browser versions
  with setup's exact contracts and retain bounded fixture failure evidence before
  teardown; their provider responses remain intercepted.
- `npm run verify -- terrain` and `npm run verify -- terrain firefox` render packaged
  MapLibre on a reported hardware GPU with synthetic route, peak, basemap, and
  DEM fixtures. They use stubbed extension storage APIs through the production settings
  bridge and do not contact the live terrain service. Both serve the showcase over HTTPS on a
  Peakbagger hostname, because `src/peakbagger/peakbagger-request.ts` refuses
  any other origin and the analyzer fetches its GPX through that guard.

Hidden browser checks establish DOM and runtime behavior, not native focus,
window placement, permission-prompt presentation, toolbar popup sizing, or tab
group chrome. Live Garmin, Strava, Peakbagger, ImgBB upload, GitHub device-flow
and repository writes, saved-GPX timing, and Cloudflare behavior remain
minimal, rate-limited manual release checks. The exact matrix and cleanup
requirements live in
[development.md](development.md) and [releasing.md](releasing.md).

The completed cross-browser verification rollout is retained in
[archive/cross-browser-verification.md](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/cross-browser-verification.md).

## Private custom-layer requests

`custom-overlay-source.js` owns pure URL hints and bounded TileJSON/GeoJSON
source-field interpretation, shared by the CORS client and Settings-only private
check. The editor starts with name/URL, keeps overrides and appearance in
collapsed Advanced, and reads source documents only on Check/Save. Save resolves
new JSON sources before committing. Edits abort detection and stale results
cannot fill or save a different draft. Inferred vector source layers are accepted
only when unique; multiple layers require a user choice. Existing definitions
and manual field/style overrides remain authoritative. There is no metadata
endpoint search or tile-coverage crawl.

`custom-private-store.js` owns extension-origin IndexedDB private definitions,
query values and durable provider budgets. `custom-overlay-private.ts` projects
opaque public descriptors. The registry and ordinary/GitHub snapshots remain public;
the exact Settings editor inside a verified options tab receives an
`editSource` and private values. The exact-options-page manual file route requests
a private snapshot and exports definitions and query parameters by default in
schema version 7. Imports validate their public-descriptor correspondence,
stage private revisions before the public registry write and preserve private
values during rollback. No host permission, map approval or budget is imported.
Versioned private writes precede public CAS
writes so a failed configuration commit preserves the previous private source.
Save/Delete acknowledgement follows the public commit. A bounded local
`bpbCustomOverlayCleanup` list stores only source IDs alongside that commit;
failed private-record cleanup is retried by the serialized store against the
current registry, including after worker restart. Retries preserve the current
private revision and never replay the public mutation or touch provider budgets.

`custom-layer-relay.js` accepts saved layer/revision, resource kind and bounded
integer tile coordinates. It constructs GET URLs, validates approved origins,
attaches values only to the original input origin and rejects redirects. It
never accepts a page URL, header list or query override. Metadata endpoints and
signed tile URLs stay private. Page responses include only bounded bytes or
redacted errors and explicitly selected status codes. Public sources retain
the direct CORS renderer. `custom-private-client.js` handles the private byte
transport in 2D and extension 3D; parent-owned BigMap requests use the executing
owner window, separately from the child window owning the canvas and Leaflet.

Private Reload uses a separate one-use trusted-action capability observed by
the isolated click owner. A synchronous control lease suppresses duplicate
pointer/keyboard activation; replies bind map, source revision, request and
selection intent. The worker invalidates only that source revision's bytes and
resolved metadata, aborts its older reads and advances a generation without
resetting grants, budgets or cooldowns. Refresh is source-wide across approved
tabs; sibling reads of unrelated layers remain cached. Cache/flight generations
reject stale completion after refresh/revocation. No caller URL or cache-bypass
flag is accepted through page messages.

Renderers retain the saved definition separately from resolved TileJSON and
re-read metadata on explicit refresh, preserving manual overrides. Client caches
are source/revision-scoped even when two definitions share a URL. Paint generations
guard decoded results and feedback; changed rendering parameters stage new
owners while retaining usable prior output until native layer load or accepted
MapLibre source data followed by render confirms usable replacement output.
Viewports with no eligible tiles release redundant owners; returning to coverage clears
the empty-area feedback without requiring another Reload.
Leaflet groups and their dedicated canvas renderers share cleanup ownership.
Terrain replays current custom status on a newer otherwise equivalent snapshot
so early errors cannot leave the parent menu indefinitely pending.

The isolated bridge requires a trusted activation to open a full extension
approval page. One-use pending approval is bound to the actual approval tab;
it is not web-accessible. Approval grants one source revision in the original
active map tab 20,000 network attempts for 8 hours. Top navigation/closure,
permission removal and source changes cancel authority/transports; worker
restart loses grants, while durable hourly/day budgets remain. Native MasterMap
child frames and authenticated terrain frames in the same tab are supported.
Shared provider-host budgets are 25,000 attempts per fixed one-hour window and
100,000 per fixed 24-hour window, beginning with the first counted attempt.
Cross-tab concurrency and provider budgets, 429 cooldowns, response limits,
bounded caching and shared-flight cancellation constrain an approved hostile
page; they do not make an authorized map incapable of spending its allowance.
No page-world settings bridge allowlist is expanded.
