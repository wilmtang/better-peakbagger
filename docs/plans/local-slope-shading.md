# Faster slope shading from elevation tiles

**Historical experiment, December 21, 2026.** The later decision accepts
approximate one-tile shading with an explicit accuracy disclosure. See
[current measurements](../map-layers.md#slope-accuracy). The remainder
records the earlier experiment and its stricter equivalence criteria.

**December 21, 2026 · Provider switch blocked by measurements.**
The local renderer runs in the development benchmark. Both sources failed
the 5° error limit. Keep USGS for shading and point readings.
See [qualification results](#qualification-results).

Test whether computing **Slope angle** from static elevation tiles can fill
the visible map faster while preserving terrain detail, colors and right-click
readings. Start with a cold pan in the Cascades. Keep USGS in production
until a single replacement passes the checks below.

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
HTTPS fixture. Some canvases were outside the viewport. The prototype ran
the math after the loader released its slot, used BPB bands and repeated
edge pixels. These times exclude map presentation, worker setup, cross-tile
samples and Firefox. They cannot predict time to a complete visible map.
One USGS repeat was a CloudFront hit in 82 ms. Three tiles failed after retry
in the browser. Their precise failure causes remain unconfirmed.

## 1. Prove feasibility and compare sources

### Reproduce the slow view first

Build a development-only TypeScript benchmark with deterministic replay and
separate, opt-in, rate-limited live sampling. Keep it out of shipping bundles.
Capture current BPB first. Use the same camera, viewport, pixel ratio, four
shared jobs and overlay settings for each comparison.

- At z12 in a 459×545 map, test both the linked center (48.1494, −120.6329)
  and Explorer's recentered view (48.2106, −120.7212). The linked view
  spans x 674–676, y 1420–1422. Record the actual visible set for each
  renderer. Add a full-screen pan and a pitched view.
- Separate time waiting for pan end, queueing, requests, retries, decoding,
  computation, encoding and presentation. Compare cold and cached USGS. If
  the delay is mostly before requests start or after pixels arrive, test
  that bottleneck on the current path before building a replacement.
- Count the full border early. One output can touch nine 256 px PNGs or
  four 512 px WebPs. The nine Martin Peak outputs need **25 PNGs or nine
  WebPs** with neighbors. Record unique requests, bytes, peak decoded
  memory and reuse. A nine-PNG replay understates the cost.

### Can every map inspect the shaded cell?

Start with synthetic tiles that encode different known angles in parent and
child tiles. Sample by geographic coordinate. The popup position can be
offset from a [native search pin](../../src/maps/map-search-target.ts) or
[terrain pin](../../src/terrain/terrain-search-pin.ts). On Leaflet track the
live canvas. For MapLibre, [retention](../../src/terrain/terrain-overlays.ts)
uses `coveringTiles()` without the raster source's zoom rounding. Requested
tiles can also differ from the parents still on screen. Prototype a small
[tile manager adapter](../../src/maps/vector-map-availability.ts) that tracks
live demand for failures and Retry separately from the tiles actually drawn.
Validate it against painted pixels after terrain textures settle.

Require correct numeric readings on flat and pitched maps, including a
rendered parent, overzoom, wrap, pan away and back, cache eviction, retry,
renderer switch and graphics recovery. Pin the angle field while its raster
can draw or restore both together. Fail this phase if valid visible cells
lose readings, including when a cached raster returns without a new request.
Brief ambiguity during a transition may resolve to **Unavailable**. Reject
an implementation that guesses the zoom, reports a new child while the
parent still shows, or loses a failed child when pruning at fractional zoom.

### Which source preserves useful terrain detail?

| Candidate | Mapping for a 256 px output tile at zoom z | Decision |
| --- | --- | --- |
| [Mapterhorn](https://mapterhorn.com/data-access/) | One 512 px lossless Terrarium WebP at z−1 covers four outputs. Halve x/y, round down and use parity for the quadrant. | Check [regional coverage](https://mapterhorn.com/coverage/) above source z12 and [credits](https://mapterhorn.com/attribution/). Existing terrain use breaks a tie. |
| [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) | One 256 px Terrarium PNG at z per output. | Recheck the prototype with real borders. Verify [source credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) and vintage. |

- Verify actual tile access, terms, credits and direct credential-free CORS
  from Peakbagger and extension origins in installed Chrome and Firefox
  without optional grants. Record dataset dates separately from HTTP dates.
- Keep BPB's geographic envelope, zoom 8 minimum and 15 native maximum.
  Compare z8, 10, 11, 12, 13, 14, 15 and overzoom. Output z13 maps to
  Mapterhorn z12, the upper limit of its global archive. Test higher zooms
  for actual availability including neighbors. A missing native level
  counts as a gap even when MapLibre stretches a parent. Test the Cascades,
  low relief, a high-latitude ridge, a coverage edge and the date line.
- Freeze reference sites, minimum sample counts, digital elevation model (DEM),
  date, projection, resampling and valid 3×3 neighborhoods **before**
  scoring candidates. Use the step 2 method in the benchmark and compute
  reference slopes independently on the matching grid.
  Also inspect profiles across narrow ridges and gullies at the reference
  DEM's native detail. Resampling alone can erase the features being tested.
  At the linked latitude, z12 and z15 pixels span about 25.5 m and 3.2 m.
  Those spacings say nothing about the underlying survey resolution.
- For each site and zoom, report missing area, absolute angle errors on
  paired cells and a band confusion table including missing cells. Divide
  correctly shaded ≥30° cells by **all** reference cells ≥30°. Missing
  candidate cells count as misses. Also report false positives below 30°.
  Designate steep sites in advance. On a planned flat control with no steep
  reference cells, mark steep detection inapplicable and score false positives.
  Compare USGS visible bands on the same mask. Clear USGS pixels carry no
  positive indication of steepness and cannot distinguish flat from absent.
  Failed exports, insufficient samples or absent reference data leave the
  affected comparisons unproven.
- Proposed limits are median error ≤2° and 95th percentile ≤5° per sample.
  Flag any loss in steep-cell detection versus USGS, increased false
  positives, systematic smoothing, new gaps or permissions for an explicit
  decision before switching. No percentage of missed steep terrain is
  preapproved. These checks provide no avalanche safety assurance.
- Shortlist by detail and availability. Among qualifying candidates prefer
  faster complete views, then lower transfer cost. Confirm in step 5.
  Keep USGS if neither qualifies. Never silently switch or mix providers.

## 2. Implement the slope calculation once

Keep a pure TypeScript module under `src/maps/` shared by both renderers.
Extract only the needed Terrarium decoding from
[map-elevation.ts](../../src/maps/map-elevation.ts). Its separate point
elevation lookup has a fixed zoom and parent search that must remain intact.

- Branch before the generic compositor scales images to 256 px. Check the
  bounded PNG or lossless WebP header and dimensions before decoding and
  verify dimensions again afterward. Reject animation, malformed bytes and
  unexpected formats. Disable color conversion and premultiplication. Prove
  exact RGB through both browsers' decoders and canvas readback, including
  every WebP quadrant. Test transparency, documented missing values,
  negative elevations and valid zero separately.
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
- Apply [coverage](../../src/maps/map-overlay-providers.ts) at both levels.
  Tile intersection admits requests. Mask output by cell center and check
  the selected coordinate too. Outside cells must stay clear and unreadable
  even inside a shared WebP. Exercise both sides of the boundary and ±180°.
  Leaving coverage turns slope off. Returning restores availability only.
- Classify the same stored angle the popup reads, including after buffer
  transfer or precision conversion. Use `SLOPE_BANDS` with inclusive lower
  bounds at 20°, 30°, 35°, 40° and 45°.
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
  tiles and the neighbors that finish them. Enter the shared queue once per
  unique source request, bypassing the outer `draw()` slot for slope.
  Waiting for neighbors in that slot could deadlock all four jobs.
  Admit work as space opens in the 128-entry queue. Limit demand to live
  output records, leave room for other layers and abort when the last
  consumer leaves.
- Give each live canvas or renderer tile its own subscription. Two wrapped
  copies can share bytes and still unload independently. Releasing one
  must preserve the other's result, error state, retry and request.
  Track which outputs use each source. Extend partial-result handling,
  currently specific to land, so a failed border fetch affects every
  dependent output. Retry a transient failure once per source, then expose
  manual recovery. MapLibre can seek parents on an output 404. Handle a
  missing input inside the slope adapter, without forwarding its 404 as an
  output 404, retrying it automatically or substituting a coarser grid.
  Count any parent requests and fail the detail check on hidden fallback.
  Recompute affected outputs when the missing data arrives. Preserve good
  canvases on Leaflet and reuse successful inputs across MapLibre source
  reloads. Publish the corrected angle field and matching raster together.
- Use a dedicated memory-only reader per active renderer. Set byte limits
  from measured peak use on full-screen views, counting heights, visible
  angle fields, temporary buffers and in-flight work. Evict unused data
  first. A Float32 angle field alone costs 256 KiB per output. Cap queued
  decodes and completed results waiting to paint. Pause admission under
  pressure and evict cached raster/angle pairs together. Prove bounded use
  under repeated pans without dropping readings on visible tiles. The existing
  [terrain reader](../../src/terrain/terrain-cache.ts) can follow redirects
  and persist misses, so never call its loader for slope. Reuse pure
  validation helpers where applicable. Defer cross-renderer sharing until
  read-only reuse can be proven without new requests or writes. No 3D
  activation, speculative warming or cross-world transfer of cached data.
- Start compute lazily. Prototype a packaged dedicated worker with
  transferable buffers for extension frames and standalone maps. Prove
  startup, cancellation and teardown in installed Chrome and Firefox first.
  Leaflet runs in MAIN and cannot call extension APIs. Test a cooperative,
  time-sliced version of the same kernel there. Share a slice budget across
  tiles and yield to input and paint between slices. If it fails the
  interaction budget below, prove a packaged worker transport before
  proceeding. No remote code, broader page privileges
  or reliance on a page permitting blob workers.
- Construct fixed URLs locally. Omit credentials and referrer, reject
  redirects, cap streamed bytes, validate headers and decoded dimensions.
  Keep the 15 s per-attempt fetch, body and decode deadline and bound
  compute separately. Cancel obsolete work on pan, disable, zero opacity,
  suspension, map replacement or disposal. Close bitmaps and terminate
  workers even on errors. Never detach an input still shared by a neighbor.
- Apply the longest valid slope cooldown to the scheduler, including on
  already-mounted sources. Both adapters currently forward `tiles.cooldown`
  for snow only. A 429 stops queued requests, in-flight work and delayed
  retries across the slope consumers of that map. Test incoming deadlines
  during a pan, renderer replacement, resume and Full Screen handoff.
  Keep unrelated elevation and terrain clients independent. Verify any
  provider-wide rate policy before selecting a shared host.

## 4. Integrate rendering and inspection in a test build

Exercise the candidate with the real manifest and packaged assets before
changing the release. Keep the comparison harness and alternate provider
out of the release bundle.

| Owner | Required behavior |
| --- | --- |
| [Leaflet](../../src/maps/map-overlay-leaflet.ts) and [page coordinator](../../src/maps/map-layers.ts) | Keep existing panes, native layers, opacity, basemap holds and per-tile cancellation. Retain good canvases during recovery. Measure pan latency before changing `updateWhenIdle`. |
| [MapLibre overlays](../../src/terrain/terrain-overlays.ts) and [standalone map](../../src/maps/standalone/peak-map-overlays.ts) | Use 256 px outputs and canonical tile coordinates. Convert flat camera zoom to the 256 px convention by adding one. Account for variable detail under pitch, overzoom, wrapped copies and GPU recovery. Use nearest raster sampling and include encoding and upload in the timing. |
| [SlopeLayer](../../src/maps/map-layer-inspection.ts) and [point readings](../../src/maps/map-point-readings.ts) | Keep `InspectableMapLayer.rightClick()`, its factory and `POINT_INSPECTION_DECISIONS`. Replace USGS identify with the angle for the displayed cell. Respect the active map, coverage, zoom, opacity, cancellation and cooldown. Preserve independent elevation and other readings. |
| [Layer control](../../src/maps/map-layer-control.ts), [standalone credits](../../src/maps/standalone/MapControls.svelte) and [legend](../../src/maps/standalone/MapOverlayDetail.svelte) | Share provider, source date where known, resolution caveat, swatches and credits. Align drawing, attribution and inspection at fractional zoom boundaries. Preserve 60% default opacity, loading, partial and busy states. Keep the avalanche forecast disclaimer. |

### Bind each reading to the displayed tile

MapLibre currently uses slope revision zero on creation and reload. The
loader reports success before PNG encoding. Give source replacements and
reloads distinct generations, separate from menu snapshot revisions. Guard
worker replies, canvas writes, `toBlob()`, byte conversion and publication
against cancellation and replacement, even at identical z/x/y. Keep the
old raster and reading together until the matching replacement draws.
Surface encoding and rendering failures instead of reporting completion.
Recheck or invalidate an open slope reading when its tile changes without
moving the popup or restarting other requests.

Extend the document-local `LayerInspectionContext` with a renderer-bound
reader supplied by the page or standalone overlay owner. Keep the control
presentation-only. `SlopeLayer.rightClick()` should read the displayed sample
or join already-pending work. Give this path an explicit eight-second
deadline since the old timeout lives in `QueryLayer.json()`. Return
**Unavailable** for missing samples and **Service busy** when a cooldown
prevents a pending lookup. A known, displayed value remains readable
locally. Never start a new slope request from a click or cancel a shared
tile when dismissing its reading.

For embedded 3D, sample inside the [frame](../../src/terrain/terrain-frame-runtime.ts).
Give every `locationContext` event a unique inspection ID, even for a
ready parent tile. Use it for bounded results and later invalidations.
Extend the [terrain relay](../../src/terrain/terrain-map.ts) and
[protocol](../../src/maps/map-layer-protocol.ts) only for bounded inspection
results. Check frame, origin, generation, layer revision, point identity,
finite 0–90° angle or explicit absence. Reject stale replies on navigation,
new clicks, dismissal, layer changes and resume. Validate both relay hops.
Release listeners on dismissal or replacement. Treat page messages as
untrusted. Pass results to the [menu](../../src/maps/map-location-menu.ts)
separately from its coordinate-only point parser. Never send pixels, URLs
or a fetch command.
Test keyboard and search-pin inspection as well as pointer activation and
[standalone resume](../../src/maps/standalone/peak-map-page.ts).

### Prepare the release dependencies

Replace the [release probe](../../scripts/release-readiness.mts) and its
[tests](../../test/project/release-readiness.test.mts) alongside the slope
URL builder. It currently allows only USGS hosts and validates 256 px PNGs.
Keep the three link probes and PAD-US check. Map the fixed public slope
coordinate through the selected source builder and check one bounded
response, its exact host and path, CORS headers, no redirects and the
correct format and dimensions. Test malformed data and wrong hosts.
Update [release instructions](../releasing.md). This smoke check cannot
establish browser CORS or slope rendering.

Remove obsolete USGS slope requests. Update the [service summary](../../README.md),
[privacy](../../PRIVACY.md), [architecture](../architecture.md),
[map behavior](../map-layers.md), [coverage](../map-overlay-coverage.md)
and [credits](../../ACKNOWLEDGEMENTS.md). Disclose enabled-layer tile and
border requests, cache scope and the end of USGS slope point queries.
Keep unrelated USGS services and the separate elevation lookup intact.
Review [bundle entries](../../scripts/build-config.mts) and the
[manifest](../../manifest.json) for the minimum packaged worker assets.

## 5. Verify before switching

### Measure what the user sees

Freeze successful responses and the replay profile before comparing builds.
Use the same connection latency and bandwidth, preserving provider-specific
server waits, encoded sizes and cache headers. Verify HTTP reuse with the
fixture server's request log. Alternate run order. Separately
replay slow and failed exports against current BPB to prove the check detects
the original symptom. Keep fault injection and live results out of success
timings. Report incomplete runs explicitly.

| Scenario | Start and finish | Proposed target |
| --- | --- | --- |
| Cold activation | From toggle with fresh HTTP and renderer caches to correct shading in a predefined, visible central patch, then the entire expected viewport including borders | ≤1 s to the patch, ≤2 s to complete |
| Cold pan | Move six z12 tiles east on the same input trace. Verify new center inputs were uncached at gesture start. Time from final input through idle delay and complete paint | ≤2 s to complete |
| Warm return | Pan far enough to prove original tiles unloaded, then back in the same session. Time from final input. Log HTTP and decoded reuse separately from retained canvases | ≤300 ms to complete |

Require the candidate to meet all targets in at least nine of ten paired
replays and finish all ten without holes for each z12 flat view, browser
and renderer on the reference device. For both cold scenarios require a
negative median paired completion delta (candidate minus USGS).

Report a one-tile pan separately as a reuse test. Moving one tile east at
Martin Peak still needs exactly the same Mapterhorn columns (336–338).
Six tiles shift the entire bordered grid to new columns (339–341).
Log requests during the gesture and total time from first input as well.
Report full-screen and pitched results separately.
During continuous pan, zoom and toggles with other overlays, target ≤4 ms
per main-thread compute slice and no slope-attributable task over 50 ms.

Use distinct known bands and clear valid cells on a controlled basemap.
Check actual rendered frames against the expected visible mask, including
current tile generations. Offscreen canvases, a stale parent, an empty
queue or an all-transparent frame cannot stop the clock. Test exact ground
cell identity in the angle field. Check painted colors inside uniform bands
at known opacity and document mixed pixels at filtered edges and under
pitch. Never infer degrees from blended screen colors.

### Exercise failures and handoffs

- **Correctness.** Use encoded fixtures with known angles, seams, corrupt
  bytes, missing tiles, 429s, worker crashes, encode failures and late
  same-coordinate replies. Hold one shared border, fail it through its
  automatic retry and prove a manual retry repairs all dependent outputs
  without refetching good inputs. Test fractional zoom during failure and
  recovery. Exercise over 128 source tiles with four active jobs, other
  overlays and rapid cancellation. Require no starvation or false holes.
- **Privacy.** Opening a menu or inspecting a point starts no slope fetch.
  Assert no slope requests while disabled, transparent, blocked by basemap,
  cooling down or out of range. Trace initiators in the fixture so independent
  elevation and 3D requests to the same host cannot mask extra work.
  Keep tile data and readings out of extension storage.
  Preserve synced opacity and the [one-use handoff](../../src/background/map-layer-handoff.ts).
- **Interaction.** Confirm fixture access first. Use guarded, hidden Chrome
  and Firefox on HTTPS Peakbagger fixtures with hardware WebGL verified.
  Inspect desktop and narrow maps, light/dark themes and enlarged text.
  Exercise loading, success, partial failure, cooldown and keyboard retry.
  Keep focused Reload on native maps and return focus to the disclosure
  when standalone Retry disappears. Reject duplicate keyboard and pointer
  activation while busy.
  Compare action, heading, popup, following content, scroll and focus through
  each transition within 1 CSS px of rounding. Wait for visible results.
  Check Full Screen, 2D/3D switching, multiple maps and standalone recovery.

### Checks and release decision

- Update [tile](../../test/maps/map-overlay-tiles.test.mts),
  [provider](../../test/maps/map-overlay-providers.test.mts),
  [inspection](../../test/maps/map-layer-inspection.browser.mts) and
  [standalone](../../test/dom/maps/standalone-peak-map.dom.mts) cases.
  Replace USGS routes and identify assertions. Extend the
  [Full Screen fixture](../../scripts/verify-map-layers.mts) and add
  installed-extension slope checks in both browsers following the
  [snow depth verifier](../../scripts/verify-snow-depth.mts).
- Follow [local check discipline](../development.md#local-check-discipline).
  Run `npm test`, `npm run typecheck`, `npm run lint`, then the relevant
  `npm run verify --` targets individually (`dom`, `map-layers`, `map-location`,
  `layout-stability --surface=maps`, `standalone-map`, `terrain chrome`,
  `terrain firefox`, `browsers` and `terrain cache-owners` if ownership changes).
  Run `node scripts/verify-map-layer-control.mts --firefox`. Run
  `node scripts/verify-layer-inspection.mts` once with `chrome` and once
  with `firefox`. Check staged paths with
  `npm run check:typescript-policy` before each focused commit.
  Reject unknown selections and empty runs. Record browser, renderer,
  viewport, fixture limits and teardown.
- Attach the paired times, coverage and accuracy tables, memory peaks,
  failure cases and outstanding tradeoffs to the decision. If a required
  comparison is missing or a gate fails, keep USGS. Once verified, switch
  drawing, inspection, credits, disclosures and release checks together.
  Roll back that switch as a unit if a regression appears after release.

## Qualification results

### Reproduce the checks

After building, run the [benchmark](../../scripts/verify-local-slope.mts)
with exactly one browser and mode. Use the repository's guarded, hidden
browser environment outside macOS Seatbelt. Run the browsers separately.

```sh
node scripts/verify-local-slope.mts chrome --replay
node scripts/verify-local-slope.mts firefox --replay
```

Replay loads the hash-pinned Leaflet release from unpkg and uses synthetic
tiles from a disposable HTTPS Peakbagger fixture. Two opt-in modes contact
public services at fixed coordinates. Use `--live` for elevation and band
comparisons and `--views` for a live Leaflet run. Live tile requests use
four slots and start at least 100 ms apart in the browser. A failed
comparison or incomplete view requires investigation. The four-sample
screen exits nonzero if both sources are rejected. A passing source would
still need the rest of steps 1 and 5.

### Terrain accuracy

The [reference reader](../../test/helpers/slope-reference.mts) requested
unclassified F32 elevations from the [3DEP ImageServer](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer)
on December 21, 2026. The [export](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/)
uses bilinear interpolation, EPSG:3857 and a 258 × 258 grid including the
one-cell border. Dataset acquisition dates are unknown. The reader checks
grid alignment and excludes non-finite heights and values outside
−12,000 to 10,000 m. It assumes no additional in-range no-data sentinel.
The [independent calculation](../../test/helpers/slope-score.ts) uses
weighted convolution with row-specific spacing and nearest-rank percentiles.
This tests agreement with a USGS-derived grid. It cannot establish survey
accuracy or the fidelity of features smaller than a pixel.

Chrome and Firefox agreed on the figures below. All 65,536 cells per
tile were paired. The table shows median and 95th-percentile absolute
error, followed by how many reference cells at least 30° fell below 30°.
The thresholds are 2° median and 5° at the 95th percentile.

| Site and output tile | Mapterhorn median / p95 | AWS median / p95 | Reference ≥30° | Mapterhorn misses | AWS misses |
| --- | ---: | ---: | ---: | ---: | ---: |
| Linked center 12/675/1421 | 2.27° / 8.95° | 0.60° / 5.70° | 38,129 | 2,802 | 1,311 |
| Martin Peak 12/674/1420 | 2.62° / 8.95° | 0.44° / 1.72° | 34,922 | 4,178 | 817 |
| Linked center 15/5403/11370 | 0.71° / 4.44° | 6.24° / 24.07° | 59,844 | 613 | 9,920 |
| Martin Peak 15/5395/11361 | 0.43° / 2.08° | 4.37° / 14.62° | 51,814 | 991 | 15,451 |

The USGS colored exports indicated ≥30° for all reference steep cells
in these four samples. They also showed ≥30° on 4,168, 5,582, 840 and
1,851 lower-angle cells respectively. The corresponding counts were
3,712, 5,951, 662 and 1,138 for Mapterhorn and 1,448, 1,051, 3,176
and 5,546 for AWS. No source is ground truth. The two locations at two zooms are an
initial rejection screen. The 60,000 paired and 1,000 steep cell floors
were recorded in the runner after exploration. Neither floor affected
the outcome. Separate direct probes of Mapterhorn returned HTTP 404 for
14/1319/4464 near Denali and 14/16372/5415 in the Aleutians.

### Rendering and latency

One live Leaflet comparison in hidden Chromium 159.0.8154.6 used the
linked center, a 459 × 545 map, 1280 × 720 viewport and Apple M3 Pro.
The timing ends one frame after nine current tiles become active.
The move jumped six z12 tiles east, then back. No motion or gesture time
was simulated. The browser rate limit penalizes the 25-input AWS case.
These are diagnostic samples, with upstream cache state uncontrolled.

| Path | Activation | Move east | Return | New inputs on activation |
| --- | ---: | ---: | ---: | ---: |
| USGS | 7.48 s | 6.68 s | 1.05 s | 9 |
| Mapterhorn | 1.12 s | 1.13 s | 0.57 s | 9 |
| AWS | 2.98 s | 2.78 s | 0.58 s | 25 |

A prior attempt stopped at the first USGS error. The completed run
measured all nine outputs. Local returns needed zero new inputs but still
missed the proposed 300 ms target. The decoded caches reached 18 MiB
for Mapterhorn and 12.5 MiB for AWS across the two views. These counts
exclude live fields, pending work, browser resources and GPU textures.

The [rendering fixture](../../test/helpers/slope-lab.ts) also passed 12
cases per browser in hidden Chromium 159.0.8154.6 and Firefox 159.0,
both using ANGLE Metal on Apple M3 Pro at 1280 × 720. Each case checked
both moves and activation. Synthetic red and yellow slopes distinguish
the two areas. Screenshots checked over 95% matching pixels in the test
area after rendering. Local candidates also checked the center reading
and a 111 × 111 center patch on 40° pitched MapLibre terrain using a
separate synthetic DEM. The pitched camera moved from red to yellow.
The [worker](../../test/helpers/slope-worker.ts) ran only in the MapLibre
fixture. Synthetic delays exercise scheduling and cannot establish live
speed. Active tile times precede the screenshot assertions.

## Evidence ledger

- **Fixed and verified** — The [kernel](../../src/maps/slope-grid.ts),
  [image reader](../../src/maps/slope-image.ts) and [scheduler](../../src/maps/slope-tiles.ts)
  run in the benchmark. Review found and regression tests cover shared queue
  saturation, concurrent rate limits, stalled computation during disposal,
  corrupted PNG data and invalid angles in scoring. Both providers failed
  qualification. The extension smoke test passed in hidden Chrome.
- **Intentionally not changed** — The provider switch is withheld. Production
  still uses USGS shading, identify, controls, credits, permissions and
  release probes. The local reader and worker are absent from shipped bundles.
- **Changed but not fully proven** — The benchmark is a prototype. Wider
  geographic, zoom and native-detail sampling, installed-extension CORS and
  worker tests, parent/child and recovery transitions, end-to-end menu and
  frame inspection, memory peaks and the ten paired timing runs remain open.
  Resume those checks only with a candidate that clears the initial screen.
