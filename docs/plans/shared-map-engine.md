# Shared map engine and raster basemap catalog

Status: design reviewed 2026-11-30 (approve with changes, all incorporated); not yet implemented.

## Goal

The four map surfaces should share one definition of each basemap and one
MapLibre implementation of each map behavior:

- the ascent GPX Analyzer map;
- the Peak page Dynamic Map;
- the Full Screen BigMap;
- the standalone peak map.

The first new consumers of that sharing are two raster basemaps on the
standalone map:

- **OpenTopoMap**, the `L_OT` layer that Peakbagger's native picker already
  lists;
- a free global satellite layer.

Effort is not a constraint. Maintainability, clear module boundaries and one
owner per concept are.

## What exists today

| Concern | Native 2D (Leaflet, MAIN world) | 3D frame (MapLibre, extension iframe) | Standalone (MapLibre, extension page) |
| --- | --- | --- | --- |
| Basemap definitions | Peakbagger's `#selmap` | `TERRAIN_DRAPE_LAYERS` in `src/terrain/terrain-basemap.ts` (HTML attribution strings, LOD flag) | `PEAK_BASEMAPS` in `standalone/peak-map-basemaps.ts` (own names, own provider strings) |
| Vector basemap | `vector-map*.ts` adapter (iframe paint) | `swapBasemap`/`addVectorBasemap` in `terrain-frame-runtime.ts` | `createPeakBasemaps` vector branch |
| Raster basemap swap | native | remove old, add new; on failure show "Terrain only" | staged: keep old until new has usable coverage, cooldowns, Retry |
| Request policy | native | `validateRemoteUrl` (any public HTTPS host) | `peakMapRequest`: hand-written Esri regex |
| DEM terrain | n/a | `createTerrain` plus tuned tile LOD (`setSourceTileLodParams`, documented measurements) | `peak-map-terrain.ts`: untuned, so it has the blink and texel-step artifacts the frame fixed |
| Overlays | `map-overlay-leaflet.ts` | `src/terrain/terrain-overlays.ts` | the same `terrain-overlays.ts` via `peak-map-overlays.ts` |
| Search pin | n/a | `src/terrain/terrain-search-pin.ts` | the same |
| Picker discovery | each surface: `big-map.ts`, `peak-map.ts` and `gpx/map-overlay.ts` find `#selmap` and call `terrainBasemap.active/enumerate` | receives `{ basemap, basemaps }` with tile URLs | n/a |

Overlays and the search pin are already shared. Basemaps, terrain, LOD tuning
and request policy are duplicated, and the duplicates have drifted. The most
visible example: the standalone 3D view lacks the frame's LOD tuning.

`terrain-frame-runtime.ts` is a single 2,700-line closure. It mixes:

- protocol validation;
- picker UI;
- basemap state;
- DEM;
- routes, peaks and popups.

## Target architecture

Three layers, each with a single direction of dependency:

```text
catalog (pure data + derivations, any world)
   ▲                         ▲
MapLibre engine (extension-origin documents only)   Leaflet adapters (MAIN world)
   ▲                         ▲                                ▲
3D frame surface        standalone surface          native page surfaces
```

### 1. Catalog: new src/maps/catalog/basemaps.ts (pure)

One frozen `BASEMAPS` registry is the single source of truth. It is bundled
into every world, the same way `src/settings/settings-schema.ts` is.

**IDs.** Each entry has one canonical `id`:

- the Peakbagger `#selmap` code where one exists (`L_OT`, `L_AG`);
- otherwise a `BPB_*` code (`BPB_S2C`, `BPB_MAPTOOLKIT`).

An alias map resolves legacy IDs, such as the vector map's `maptoolkit`, so
cooldowns, relay validation and settings all key on one ID. `terrain` (the
empty choice) and `live` (the page's uncatalogued active layer) are reserved.

**Raster entries** carry:

- `name` and `provider`;
- one fixed tile template;
- `tileSize`, `minzoom` and `scheme`;
- `maxzoom` per surface: `{ standalone, drape }`, because the 3D drape ceiling
  is a measured load and LOD decision (`docs/3d-map.md`);
- `lod: 'standard' | 'thrifty'`;
- `remember: 'native' | 'none'`. Only entries with a real `#selmap` code can
  become `mapLastLayer`, because the ascent page overwrites a remembered layer
  its picker lacks (`src/gpx/map-overlay.ts`).

**Vector entries** keep today's `VectorBasemap` fields.

**Every entry** also carries:

- `credits`: structured `{ text, href }[]`, rendered as DOM or escaped HTML;
- `license`: a label and a URL, plus a `nonCommercial` flag;
- `surfaces`:
  - `standalone`: listed in the standalone picker;
  - `drape`: offered in the 3D picker when `#selmap` lists it;
  - `extension-drape`: always offered in 3D, appended by the frame itself.
- `inspection: 'not-applicable'` with its reason. Imagery and topo basemaps
  carry no point readings, which records the `AGENTS.md` decision.

**Derivations:**

- `basemapById`;
- `standaloneBasemaps`;
- `drapeFromCode`;
- `catalogMatch(url)`: maps a live tile URL to its catalog entry;
- `isCatalogTileUrl`;
- `VECTOR_BASEMAPS`;
- `rememberableLayers()`, which replaces the hand-written `MAP_LAYERS`
  allowlist in the settings schema;
- the relay's selection validator.

**Credits are a shared model**, not only for basemaps. The overlay and DEM
credits and legends that `map-layers.ts`, `peak-map-overlays.ts` and
`MapControls.svelte` each spell out move into the same structured form. The
standalone footer's hard-coded "© Esri" becomes data-driven.

Layers whose terms are a partner key or unclear (MyTopo's Peakbagger hash,
CalTopo's S3 buckets, OSM's standard tiles) stay `drape`-only.

### 2. MapLibre engine: new src/maps/engine/ (extension-origin documents only)

Five MapLibre documents use the engine:

- the 3D frame;
- the standalone map;
- the 2D vector paint frame (`src/maps/vector-map-frame.ts`).

**Construction and failure: `create-map.ts`.** One `createEngineMap` owns:

- the worker URL;
- constructor defaults: `trackResize`, `maxTileCacheZoomLevels`,
  `zoomLevelsToOverscale` and `fadeDuration`, which have drifted apart;
- GPU initialization error classification;
- the visible startup deadline;
- context loss reporting.

Each surface keeps its own failure policy.

**Protocols: `protocols.ts`.** `maplibre.addProtocol` is global per document.
One registry owns registration and removal, so no two modules add or remove
the same scheme. Two protocols are new:

- **`bpb-raster://`, a catalog raster provider.** It fetches the real URL with
  `credentials: 'omit'`, `referrerPolicy: 'no-referrer'` and
  `redirect: 'error'`. It re-checks `response.url`, bounds the body, and turns
  429 and `Retry-After` into typed rate-limit errors. MapLibre's built-in image
  fetch drops those headers, which matters for OpenTopoMap's volunteer servers.
- **The existing vector protocol**, moved here.

**Request policy: `request-policy.ts`.** Decisions are made per URL, never per
mode. A staged raster must not be rejected because a vector map is active,
which the frame's current `transformRequest` would do. The policy admits:

- catalog rasters, through `bpb-raster://`;
- the one live template the frame validated for this lifetime;
- vector provider origins;
- the extension's own overlay, custom and DEM protocols.

Everything else is rejected.

**LOD: `tile-lod.ts`.**

- It holds the drape, thrifty-drape and DEM constants and their measurement
  notes, plus `maxTileCacheZoomLevels`.
- `applyLod(map, sourceId, policy)` applies them.
- The policy for a source comes from the catalog. A non-catalog live URL is
  always `thrifty`; the page never chooses.

**DEM: `dem.ts`.** It exports only the shared pieces:

- the source spec;
- the cache binding behind the `bpb-dem` protocol;
- `applyLod`;
- the coverage probe.

Activation, readiness and failure stay with each surface. The frame builds the
DEM into its style and tears down on failure. The standalone map adds the DEM
on demand, treats the first real tile as ready, and flattens the map on
failure.

**Basemaps: `basemap-controller.ts`.** A staged swap, generalized:

- *Placement.*
  - `place(layer) → beforeId` per layer, plus a reorder on commit.
  - The frame maps vector ground layers below `terrain-hillshade`, vector
    labels below `bpb-highlight`, and rasters below the hillshade.
- *Staging paint.* Rasters stage at opacity 0 and get their surface paint
  (the frame's 0.78) on commit, so an old 0.78 drape never shows a half-loaded
  new one. A characterization test must confirm MapLibre still fetches tiles
  at opacity 0; otherwise staging stacks below the active entry.
- *Choices.*
  - `terrain` is a first-class empty choice.
  - An adopted initial entry represents the frame's lent 2D drape. It has its
    own retirement rule (source loaded) and a fade-out.
- *Failure.*
  - A staged failure keeps the active entry and offers Retry.
  - An active entry's authorization (401/403) or rate-limit failure removes it,
    leaves the remaining choice (terrain, or nothing on the standalone map) and
    shows the provider message. This is today's frame behavior, kept.
- *Also owned:* cooldowns keyed by canonical ID, abort, the deadline, vector
  resources (glyphs and sprites), and credits.
- *Provider attribution.* The controller strips source and TileJSON
  attribution and shows catalog credits only, so no provider HTML reaches
  MapLibre's attribution control.

**Peak dots: `peak-dots.ts`.** Marker reconciliation and the screen-space
hit test (12 px for mouse, 22 px for touch). Each surface keeps its own data,
popups and selection.

**Moved without change:** `overlays.ts` and `search-pin.ts`.

**Overlay session.** The overlay state machine (statuses, legends, coverage
reset, land cooldowns) is duplicated between `map-layers.ts` (MAIN world) and
`peak-map-overlays.ts`. It becomes a pure module bundled into both worlds.
Rendering stays per engine.

**Kept separate on purpose:**

- the compass, which is page-world DOM;
- the frame's route layers;
- frame activation and authorization;
- frame payload validation;
- DEM lifecycle policy.

### 3. Surfaces

**3D frame** (`src/terrain/`).

- First, a pure extraction with no behavior change. `terrain-frame-runtime.ts`
  becomes a composition root plus `frame-protocol.ts` (validation),
  `frame-picker.ts`, `frame-routes.ts` and `frame-peaks.ts`.
- Then it adopts the engine.
- The frame appends `extension-drape` entries itself.
- The MAIN-world payload carries `#selmap` codes and, only for an uncatalogued
  active layer, one live URL.
- A live URL that matches a catalog template is canonicalized to that entry.
  Otherwise it gets `thrifty` LOD and credits converted to structured text at
  the boundary.
- The isolated relay's selection validator in `src/terrain/terrain-map.ts`
  and `layerBasemaps` derive from the catalog, so catalog IDs are not
  silently dropped.

**Standalone** (`src/maps/standalone/`).

- The renderer composes the engine.
- `peak-map-basemaps.ts` keeps only the picker list and the
  remembered-layer rule, `remember === 'native'`.

**Native pages.**

- A new src/maps/native-basemaps.ts helper replaces the three copies of the
  `#selmap` lookup.
- Adding the satellite layer to the 2D Leaflet picker is a follow-up. It
  needs a raster variant of the vector picker interception.

## New raster basemaps

| ID | Name | Zoom | LOD | Credits and license | Surfaces | Remember |
| --- | --- | --- | --- | --- | --- | --- |
| `L_OT` | OpenTopoMap | standalone 0–17; drape 0–15 (unchanged) | thrifty | "Map data © OpenStreetMap contributors, SRTM · Map style © OpenTopoMap (CC-BY-SA)" | standalone, drape | native |
| `BPB_S2C` | Satellite (EOX, cloud-free) | 0–14 on both surfaces | thrifty | "Sentinel-2 cloudless – https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2024)", with a link to the CC BY-NC-SA 4.0 licence | standalone, extension-drape | none |

Tile templates:

- **OpenTopoMap:** `https://a.tile.opentopomap.org/{z}/{x}/{y}.png`. CORS is
  `*`, verified. Tiles were checked through z17 on 2026-11-30.
- **EOX:** `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg`.
  CORS reflects the request origin, verified. The data is about 10 m and the
  service upsamples above z14, so MapLibre overzooms instead.

**Choice and naming.** EOX is the only keyless, global, openly licensed
mosaic with CORS.

- Esri World Imagery is already offered. It is sharper (up to z19), but under
  Esri's terms.
- USGS Imagery Only is public domain but covers the US only.
- NASA GIBS is coarse.

The owner should know two things:

- The standalone map already has Esri Satellite and the dated Sentinel-2
  overlay. "Satellite (EOX, cloud-free)" avoids confusion with "Sentinel-2
  (experimental)".
- At typical peak zooms (14–16), EOX is visibly upsampled.

**License terms.** EOX's NC licence restricts *users'* use: non-commercial
use only. The docs must say that, and the owner must accept it. The EOX tile
*service* terms must be checked separately from the data licence before
release.

**Privacy and permissions.**

- What the providers receive:
  - Raster fetches through `bpb-raster://` omit cookies and the referrer.
  - They still carry the `Origin` header: `chrome-extension://<id>`, or a
    per-install `moz-extension://<uuid>` in Firefox. That must be disclosed,
    as it already is for online search.
- What must be updated:
  - `PRIVACY.md`: the standalone section, the 3D section (EOX is also a 3D
    drape on Peakbagger pages) and the third-party services table;
  - `docs/map-layers.md`;
  - `docs/3d-map.md`. Its LOD paragraph currently says OpenTopoMap and live
    layers use stock LOD, which contradicts the code; fix it in the same
    change.
- No manifest change is needed. There is no CSP key, so the MV3 default
  leaves `connect-src`/`img-src` open, and tiles rely on CORS rather than host
  permissions.

## Migration order

Each step is a focused commit with tests, and each keeps its verifiers green.

0. **Characterization tests.**
   - Unit tests for the standalone controller's staging, cooldowns and
     supersession, and for `peakMapRequest`.
   - Frame tests for drape swap, failure and vector↔raster layer order.
   - A `style.tileManagers` fake in `test/terrain/terrain-map.browser.mts`.
   - A probe confirming MapLibre fetches raster tiles at opacity 0.
1. **Pure moves.** Overlays and the search pin go into `engine/`.
2. **Pure frame extraction.** Extract `frame-protocol`, `frame-picker`,
   `frame-routes` and `frame-peaks`, with no behavior change.
3. **Catalog, IDs and relay together.**
   - The catalog with today's values exactly, including OpenTopoMap at 15.
   - The alias map.
   - `rememberableLayers()` feeding the settings schema.
   - The relay validator.
   - Structured credits.
4. **Engine construction and protocols.** `create-map`, the protocol
   registry, `bpb-raster://` and the per-URL request policy, adopted by all
   three documents.
5. **LOD and DEM.**
   - The standalone map gains LOD.
   - A standalone LOD probe is added to `verify-terrain-lod`, or its absence is
     recorded as a proof gap.
6. **Controller adoption.** The standalone map moves to the engine controller,
   then the frame does.
7. **Peak dots, the overlay session and native discovery.**
8. **New layers.** OpenTopoMap and EOX, with docs, privacy and attribution.
9. **Vector frame on `create-map`**, if it was not done in step 4.

## Verification

**Unit tests:**

- catalog invariants: unique canonical IDs, reserved IDs, HTTPS templates,
  `{z}{x}{y}` present, `catalogMatch` round-trips, rememberable layers equal to
  `MAP_LAYERS`;
- request policy: accepts its sources; rejects look-alike hosts, other paths,
  credentials and redirects;
- `bpb-raster` header handling and rate-limit errors;
- LOD policy, including thrifty for non-catalog URLs;
- controller staging, supersession, terrain choice and active failure.

**Browser checks** (hidden, HTTPS fixtures, hardware WebGL):

- `verify-standalone-map`;
- `npm run verify -- terrain`, plus `terrain:lod` before and after steps 5–6;
- `verify-vector-map`;
- the map layer suites;
- `verify -- chrome` and the Firefox equivalent.

**New cases:**

- each new layer selected, painted, credited and, for `L_OT`, remembered;
- `BPB_S2C` not remembered;
- a superseded mid-stage selection;
- 3D vector↔raster staging with layer-order assertions;
- choosing Terrain only;
- the 2D↔3D handoff when an extension drape is absent from `#selmap`;
- the remembered layer interacting with the ascent page.

**Real extension origin.** The DOM tier serves the page from a fixture origin,
so it cannot see real request headers. Two additions:

- a real-extension case in Chrome and Firefox that asserts the request
  headers (`Origin`, no `Referer` or `Cookie`);
- one rate-limited live CORS spot check of EOX and OpenTopoMap.

## Risks

- **The frame split** touches the riskiest file. Steps 0 and 2 come first so
  behavior changes land only on extracted, tested modules.
- **Staging at opacity 0** depends on MapLibre fetching invisible tiles. The
  step 0 probe decides between that and the stack-below fallback.
- **The EOX NC licence** limits users to non-commercial use. This is an owner
  decision.

## Closure ledger

To be filled when implemented:

- fixed and verified;
- intentionally not changed;
- changed but not fully proven.
