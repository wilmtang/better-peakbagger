# Faster slope shading from elevation tiles

**Proposed · December 19, 2026. Reviewed December 20.** Implementation has
not started.

Compute slope in the browser from pre-generated elevation tiles. Keep the
existing **Slope angle** overlay, colors and right-click reading. Choose one
elevation source after measuring speed **and** detail. Until those checks pass,
keep shipping the current USGS path.

## Why change the data path

[CascadeClimbers Peak Explorer](https://cascadeclimbers.com/forum/fawiki/explorer/#48.1494,-120.6329,12,162)
loaded nine 256 px [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/).
Its [slope script](https://cascadeclimbers.com/forum/uploads/cc_slope.js?v=1795643287)
decodes Terrarium heights and computes a 3×3 gradient in each Leaflet canvas.
BPB asks the [USGS 3DEP dynamic service](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer)
to compute, classify and color each image through
[exportImage](../../src/maps/map-overlay-providers.ts). A cached response can
be fast. A new view can leave the [four shared jobs](../../src/maps/map-overlay-tiles.ts)
waiting on slow exports and a retry. Leaflet also waits for a pan to end
before updating. The first experiment measured a stationary view only.

| One zoom 12 run | First canvas ready | Last successful canvas | Successful tiles |
| --- | ---: | ---: | ---: |
| BPB with USGS | 7.70 s | 23.21 s | 6/9 |
| BPB loader with AWS heights and local math | 0.57 s | 0.80 s | 9/9 |

The comparison used the nine tiles observed after Explorer centered Martin
Peak (x 673–675, y 1419–1421), four jobs, a 459×545 map and hidden Chrome 159
at 1280×720 on Apple M3 Pro Metal. It timed the loader and canvas work in an
HTTPS fixture. The prototype used BPB bands and repeated edge pixels.
It excluded real map presentation, worker setup, cross-tile samples and
Firefox. No claim of equivalent accuracy or sustained speed follows from it.
One USGS repeat was a CloudFront hit in 82 ms. Three tiles failed after retry
in the browser. Their precise failure causes remain unconfirmed.

## 1. Prove feasibility and compare sources

Build a small development-only TypeScript benchmark with deterministic replay
and a separate, opt-in, rate-limited live mode. Capture a baseline before
changing production. Use the same output grid and four-request budget across
all runs. Keep the harness outside the shipping bundles. Run these two
feasibility checks before choosing a source.

### Can every map inspect the shaded cell?

Start with synthetic tiles that encode different known angles in parent and
child tiles. Sample by geographic coordinate. The popup position can be
offset from a [native search pin](../../src/maps/map-search-target.ts) or
[terrain pin](../../src/terrain/terrain-search-pin.ts). On Leaflet track the
live tile record. For MapLibre, `coveringTiles()` describes requested coverage.
Prototype a small compatibility adapter for the slope source's renderable
tiles, following [the existing tile manager boundary](../../src/maps/vector-map-availability.ts).
Validate it against the painted pixels after terrain textures settle.

Require positive, correct readings on flat and pitched maps, including a
rendered parent, overzoom, wrap, pan away and back, cache eviction, retry,
renderer switch and graphics recovery. Pin the angle field while its raster
can draw or restore both together. Fail this phase if valid visible cells
lose readings, including when a cached raster returns without a new request.
Brief ambiguity during a transition may resolve to **Unavailable**.

### Which source preserves useful terrain detail?

| Candidate | Mapping for a 256 px output tile at zoom z | Decision |
| --- | --- | --- |
| [Mapterhorn](https://mapterhorn.com/data-access/) | One 512 px lossless Terrarium WebP at z−1 covers four output tiles. Choose the quadrant from x/y parity. | Prefer if it passes. BPB already decodes these heights and uses this provider for terrain. Check [regional coverage](https://mapterhorn.com/coverage/) above source zoom 12 and [credits](https://mapterhorn.com/attribution/). |
| [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) | One 256 px Terrarium PNG at z per output tile. | Measured reference and second choice if it passes and Mapterhorn fails. Verify [source credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md), vintage, coverage, access and privacy disclosures before selecting it. |

- Count all neighbors needed for the one-pixel border. Nine adjacent 256 px
  tiles can require **25** source PNGs. The same grid above needs nine 512 px
  WebPs including the border. Measure actual bytes, cache reuse, decoded
  memory, request count and first useful paint. Equal pixel spacing does not
  establish equal source resolution. Check direct, credential-free CORS from
  both the page and extension in Chrome and Firefox.
- Keep BPB's geographic envelope, zoom 8 minimum and 15 native maximum.
  Compare z8, 10, 11, 12, 13, 14, 15 and overzoom. Output z13 maps to
  Mapterhorn z12, the upper limit of its global archive. Test higher zooms
  for actual availability. Freeze small public samples of the Cascades,
  low relief, a high-latitude ridge, a coverage edge and the date line.
- Before ranking providers, record the reference DEM, date, projection,
  valid mask and resampling method for each accuracy sample. Align a
  higher-detail DEM to the same pixel centers and ground spacing, then
  independently compute reference slopes. Report median and 95th percentile
  absolute error, changes by band, and missing area per site and zoom.
  Compare current USGS colors on the same valid cells. A failed USGS
  request gives no baseline, and a clear pixel alone cannot prove flatness.
- Proposed screening limits per accuracy sample are median error ≤2°,
  95th percentile ≤5°, and at most a five percentage point loss versus
  USGS in the fraction of reference slopes ≥30° that still read ≥30°.
  Report sample sizes and mark missing comparisons unproven. Inspect ridges
  and gullies for systematic smoothing and false steep edges even on a pass.
  These are engineering targets for review, never a terrain safety guarantee.
- Shortlist a source here. Confirm it with the full border, worker and
  rendering costs in step 5 before release. Document any loss of coverage,
  zoom range or detail, or any new permission requirement for an explicit
  product decision before switching. If neither qualifies, retain USGS.
  Do not silently mix sources or fall back to a different service.

## 2. Implement the slope calculation once

Keep a pure TypeScript module under `src/maps/` shared by both renderers.
Extract only the needed Terrarium decoding from
[map-elevation.ts](../../src/maps/map-elevation.ts). Its separate point
elevation lookup has a fixed zoom and parent search that must remain intact.

- Decode exact RGB samples with color conversion and premultiplication
  disabled. Validate dimensions before allocating large buffers, reject
  malformed images and model provider-specific missing values explicitly.
  Zero and negative heights can be valid. Test known encoded values through
  both browsers' real decoders, including any transparency.
- Use [Horn's 3×3 method](https://gdal.org/en/stable/programs/gdal_raster_slope.html)
  on unexaggerated heights in metres. For each axis take the difference of
  opposite 1–2–1 weighted edges divided by eight times the ground spacing.
  Use Web Mercator spacing at the sample row's latitude and actual source
  grid size. Convert the gradient magnitude to degrees with arctangent.
- Sample actual adjacent rows, columns and diagonal corners at the same
  resolution. Wrap x, bound y and treat an incomplete neighborhood as
  unavailable. Never clamp the edge, substitute zero or blend resolutions.
  A missing neighbor affects only pixels that need it. Preserve valid
  interiors and surface partial failures. A failed tile and documented
  no-data pixels have distinct outcomes.
- Generate the angle field and colors from one calculation. Use
  `SLOPE_BANDS` with inclusive lower bounds at 20°, 30°, 35°, 40° and 45°.
  Apply the user's opacity once in the renderer. A valid flat reading is
  0°. Clear pixels below 20° still have a reading. No-data pixels do not.
  Classify before formatting. For example, show **<30°** when rounding
  29.99° to tenths would place the reading in the next band. Test both
  sides of every break and reserve space in the menu and
  [standalone readout](../../src/maps/standalone/PointReadout.svelte).
- Test analytic planes in both axes and diagonally, a constant plane,
  negative elevations, band boundaries and non-finite inputs. Require
  ≤0.01° error on unquantized synthetic planes and identical output to a
  single stitched grid at every shared edge and corner. Test encoding
  quantization separately and compare the same grid to an independent
  implementation with matching units, kernel, border and no-data rules.

## 3. Bound the work and prove the execution path

Use [the existing compositor](../../src/maps/map-overlay-tiles.ts) for
activity, cancellation and retry. Add a slope-specific source reader and a
compute adapter. Leave the other overlay sources unchanged.

- Deduplicate source fetches and decodes by provider, version and canonical
  z/x/y. Check coverage for every neighbor before admission. Skip source
  tiles wholly outside the approved region. Prioritize central visible
  tiles. Enter the shared queue once per unique source request, bypassing
  the outer `draw()` slot for slope. Holding that slot while waiting for
  neighbors could deadlock all four jobs. Admit more work as space opens
  in the 128-entry queue. Keep demand bounded by live output records,
  leave room for other layers and abort when the last consumer leaves.
- Track which outputs use each source. Extend partial-result handling,
  currently specific to land, so a failed border fetch affects every
  dependent output. Retry once per source, then expose manual recovery.
  Recompute affected outputs when the missing data arrives. Preserve good
  canvases on Leaflet and reuse successful inputs across MapLibre source
  reloads. Publish the corrected angle field and matching raster together.
- Use a dedicated memory-only reader per active renderer. Set byte limits
  from measured peak use on full-screen views, counting heights, visible
  angle fields, temporary buffers and in-flight work. Evict unused data
  first. Measure ordinary browser HTTP reuse separately. The existing
  [terrain reader](../../src/terrain/terrain-cache.ts) can follow redirects
  and persist misses, so never call its loader for slope. Reuse pure
  validation helpers where applicable. Defer cross-renderer sharing until
  read-only reuse can be proven without new requests or writes. No 3D
  activation, speculative warming or cross-world transfer of cached data.
- Start compute lazily. Prototype a packaged dedicated worker with
  transferable buffers for extension frames and standalone maps. Prove
  startup, cancellation and teardown in installed Chrome and Firefox first.
  Leaflet runs in MAIN and cannot call extension APIs. Test a cooperative,
  time-sliced version of the same kernel there. Require the interaction
  budget below before adopting it. If it fails, prove a packaged worker
  transport before proceeding. No remote code, broader page privileges
  or reliance on a page permitting blob workers.
- Construct fixed URLs locally. Omit credentials and referrer, reject
  redirects, cap streamed bytes, validate headers and decoded dimensions.
  Keep the 15 s per-attempt fetch, body and decode deadline and bound
  compute separately. Honor 429 and the longest provider cooldown across
  consumers, renderer changes, recovery and Full Screen. Only transient
  failures qualify for the automatic retry. Discard stale work on pan, disable, zero
  opacity, suspension, map replacement or disposal. Close bitmaps and
  terminate workers even on errors.

## 4. Switch rendering and inspection together

Keep the new path inactive until all consumers and disclosures agree. Ship
the switch as one coherent change. Revert that change to restore the prior
provider, reading and credits if the release gates fail.

| Owner | Required behavior |
| --- | --- |
| [Leaflet](../../src/maps/map-overlay-leaflet.ts) and [page coordinator](../../src/maps/map-layers.ts) | Keep existing panes, native layers, opacity, basemap holds and per-tile cancellation. Retain good canvases during recovery. Measure pan latency before changing `updateWhenIdle`. |
| [MapLibre overlays](../../src/terrain/terrain-overlays.ts) and [standalone map](../../src/maps/standalone/peak-map-overlays.ts) | Use the same 256 px output and canonical tile coordinates. Account for MapLibre's zoom offset, variable detail under pitch, overzoom, wrapped copies and GPU recovery. Avoid blending categorical colors. Include encoding and upload in the timing. |
| [SlopeLayer](../../src/maps/map-layer-inspection.ts) and [point readings](../../src/maps/map-point-readings.ts) | Keep `InspectableMapLayer.rightClick()`, its factory and `POINT_INSPECTION_DECISIONS`. Replace USGS identify with the angle for the displayed cell. Respect the active map, coverage, zoom, opacity, cancellation and cooldown. Preserve independent elevation and other readings. |
| [Layer control](../../src/maps/map-layer-control.ts), [standalone controls](../../src/maps/standalone/MapControls.svelte) and [legend](../../src/maps/standalone/MapOverlayControls.svelte) | Share the selected provider, source date where known, resolution caveat, swatches and credits. Make drawing, attribution and inspection agree at fractional zoom boundaries. Keep 60% default opacity, existing controls, loading, partial, busy, Retry and Reload states. Retain the warning that shading is no avalanche forecast. |

Extend the document-local `LayerInspectionContext` with a renderer-bound
reader supplied by the page or standalone overlay owner. Keep the control
presentation-only. `SlopeLayer.rightClick()` should read the displayed sample
or join already-pending work. Give this path an explicit eight-second
deadline since the old timeout lives in `QueryLayer.json()`. Return
**Unavailable** for missing samples and **Service busy** for a blocked
lookup. Never start a new slope request from a click.

For embedded 3D, sample inside the [frame](../../src/terrain/terrain-frame-runtime.ts).
Send a bounded result with the existing `locationContext` event or correlate
a later completion with that event's unique inspection ID. Extend the
[terrain relay](../../src/terrain/terrain-map.ts) and
[protocol](../../src/maps/map-layer-protocol.ts) only for bounded inspection
results. Check frame, origin, generation, layer revision, point identity,
finite 0–90° angle or explicit absence. Reject stale replies on navigation,
new clicks, dismissal and resume. Validate both relay hops. Pass the result
to the [menu](../../src/maps/map-location-menu.ts) separately from its
coordinate-only point parser. Never send pixels, URLs or a fetch command.
Test keyboard and search-pin inspection as well as pointer activation and
[standalone resume](../../src/maps/standalone/peak-map-page.ts).

Remove obsolete USGS slope requests and update
[privacy](../../PRIVACY.md), [map behavior](../map-layers.md),
[coverage](../map-overlay-coverage.md) and [credits](../../ACKNOWLEDGEMENTS.md)
in the switch. Disclose enabled-layer tile and border requests, cache scope
and any changed point disclosure. Keep unrelated USGS services unchanged.
Review [bundle entries](../../scripts/build-config.mts) and the
[manifest](../../manifest.json) for the minimum packaged worker assets.

## 5. Acceptance and handoff

- **Speed.** For the nine-tile view, fix a replay network profile from
  recorded responses before comparing builds. From activation to actual
  pixels, target first visible shading within 1 s and all expected valid
  pixels including borders within 2 s on a fresh browser cache. Target
  300 ms to complete on a warm pan back. Require at least nine of ten
  paired replays per browser on the reference device to meet all three
  times and all ten to finish without holes. Record separate live samples,
  failures, bytes and time waiting, decoding, computing and painting. Track
  continuous pan, zoom and toggle with simultaneous overlays. Target ≤4 ms
  per main-thread compute slice and no slope-attributable task over 50 ms.
- **Correctness.** Use encoded fixtures with known angles, seams, delayed
  neighbors, corrupt bytes, missing tiles, 429s, cancellation, rapid retry
  and stale replies. Match clicked cells to the rendered bands across
  renderers. Hold a shared border request and verify one retry repairs
  every dependent output without refetching good inputs. Exercise more
  than 128 distinct source tiles in a synthetic view with four active jobs,
  other overlays, rapid cancellation and no starvation or false holes. Assert
  no slope traffic while disabled, transparent, blocked or out of range.
  Replace USGS-specific stubs and assertions with equivalent behavior checks.
  Demonstrate a slow or incomplete visible result on the old path before
  measuring the candidate. Reject empty runs and unknown selections.
- **Interaction.** Confirm fixture access first. Use guarded, hidden Chrome
  and Firefox on HTTPS Peakbagger fixtures with hardware WebGL verified.
  Inspect desktop and narrow maps, light/dark themes and enlarged text.
  Exercise loading, success, partial failure, cooldown and keyboard retry.
  Compare action, heading, popup, following content, scroll and focus through
  each transition within 1 CSS px of rounding. Wait for visible results.
  Check Full Screen, 2D/3D switching, multiple maps and standalone recovery.
- **Checks.** Extend [tile tests](../../test/maps/map-overlay-tiles.test.mts),
  [inspection tests](../../test/maps/map-layer-inspection.browser.mts) and
  [browser fixtures](../../scripts/verify-map-layers.mts). Follow
  [local check discipline](../development.md#local-check-discipline).
  Run `npm test`, `npm run typecheck`, `npm run lint`, then the relevant
  `npm run verify --` targets individually (`dom`, `map-layers`, `map-location`,
  `map-handoffs`, `standalone-map`, `terrain chrome`, `terrain firefox`,
  `browsers` and `terrain cache-owners` if cache ownership changes).
  Run `node scripts/verify-layer-inspection.mts` separately with `chrome`
  and `firefox`. Fill any missing Firefox rendering cases. Check staged
  paths with `npm run check:typescript-policy` before each focused commit.
  Record browser, renderer, viewport, fixture limits and teardown.

## Evidence ledger

The independent plan review confirmed the zoom mapping and tile counts.
It led to the memory-only reader, early 3D cell test, shared border recovery
and checks for rounding at color thresholds. Runtime verification is pending.

- **Fixed and verified** — No runtime fixes yet. The initial measurement
  establishes the performance problem on one public view.
- **Intentionally not changed** — Other overlays, ordinary elevation lookup,
  saved preferences, terrain consent, native map controls and avalanche
  forecasts remain independent.
- **Changed but not fully proven** — The in-memory prototype is evidence
  only. Provider selection, fidelity, actual visible latency, worker support,
  point agreement, browser coverage and privacy review remain open.
