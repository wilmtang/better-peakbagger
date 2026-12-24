# Faster first visits with USGS slope shading

**Local investigation completed · December 24, 2026.** Keep the existing
USGS 3DEP single-tile requests. The repeatable probe found no duplicate
network transfers to eliminate. Slow uncached responses remain open with
the provider investigation pending. See the
[results and closure ledger](#results-and-closure-ledger).

## Where the time went

Measured the [Cascades view](https://cascadeclimbers.com/forum/fawiki/explorer/#48.1494,-120.6329,12,162)
on `c3388e14` at 08:22–08:24 UTC. Each row is **one observation**.
All 36 tile loads succeeded without retries. The east jump moves six tile
widths at the same latitude. The last row uses another empty browser
profile about 108 seconds after the first activation.

| View at z12 | Center 64 × 64 | 90% area | Full area | Source of nine tiles | PNG bytes over network |
| --- | ---: | ---: | ---: | --- | ---: |
| Activate | 250 ms | 4,266 ms | 4,366 ms | 9 CloudFront misses | 219,385 |
| Jump east | 230 ms | 6,130 ms | 6,247 ms | 9 CloudFront misses | 144,133 |
| Return | 33 ms | 49 ms | 49 ms | 9 browser disk hits | 0 |
| Activate again | 93 ms | 161 ms | 177 ms | 9 CloudFront hits | 219,385 |

The dominant wait was **after sending the request and before receiving
headers**. All 18 initial exports used one HTTP/2 connection to SEA900-P2.
Connection setup took about 49 ms. Chrome recorded eight send-to-first-header
intervals of 137–192 ms and ten of 2,367–4,184 ms. All reported a CloudFront
miss, even the fast ones. The median was 2,383 ms. These intervals include
network and upstream work. They cannot separate USGS rendering, internal
caches, origin queueing and transit. Body reads took at most 5.4 ms per
tile and bitmap decoding summed to 14.7 ms and 12.4 ms across the two views.

- **Activation.** 55.4% of the map was ready by 400 ms. Tile (676,1421)
  started at 7 ms, took 4,234 ms to headers and lifted coverage from
  86.6% to 96.1% at 4,266 ms. Queue priority could barely advance its start.
- **Jump.** Tile (682,1420) waited until 2,550 ms for dispatch while all
  four slots were occupied. Its own fetch then took 3,555 ms to headers.
  Reading, decoding and reaching two ready frames took another 25 ms.
  It lifted coverage from 88.7% to 96.1%. The four-slot limit amplifies
  slow responses when several arrive in succession.
- **Reuse.** Responses carried `max-age=43200` and ETags. Chrome reported
  disk hits and zero transferred bytes on return, despite the cached
  response carrying its old miss header. The fresh profile received nine
  network 200s with CloudFront hits and Age 104–108 s. All nine decoded
  canvas hashes matched activation in both repeats. A second persistent
  cache would do little for the observed first visit.

### Measurement method

A disposable TypeScript probe used the [HTTPS fixture](../../scripts/verify-snow-map-fixture.mts),
Leaflet 1.9.4 and the actual [Leaflet adapter](../../src/maps/map-overlay-leaflet.ts),
[loader](../../src/maps/map-overlay-tiles.ts) and built CSS. Hidden Chrome
for Testing 159.0.8154.6 ran on Apple M3 Pro Metal at 1280 × 720 with a
459 × 545 map, slope alone at 100% opacity and no basemap traffic. Only
the USGS exports were live map data. No forced fetch spacing, request
routing, cache bypass or extra concurrency. The existing `--views` mode
uses a different adapter and adds spacing.

Timing started at layer activation or Leaflet `setView`. Each tile counted
after two consecutive animation frames with a connected, loaded, visible,
full-opacity canvas. The probe weighted each tile by its intersection with
the flat viewport as in [the replay](../../test/helpers/usgs-replay.ts).
Valid transparent pixels counted. The probe hashed canvases after timing.
These are readiness estimates.
They do not measure display scanout, OS focus, the full extension startup,
Firefox, MapLibre, other regions or typical tail latency.

### Timing inputs for replay

Milliseconds in dispatch order. Each miss column gives the start offset
from the action and the subsequent fetch duration to response headers.
The last column gives just that duration for the fresh profile with warm
CloudFront responses. These browser fetch intervals include connection
and browser overhead. Replay by relative tile position, letting the loader
determine start times. Use the observed offsets to check the baseline.

| Relative to center | Activate start / wait | Jump start / wait | Edge hit wait |
| --- | ---: | ---: | ---: |
| Center | 5 / 206 | 2 / 194 | 66 |
| North | 6 / 3,525 | 2 / 169 | 86 |
| West | 7 / 209 | 2 / 3,676 | 74 |
| East | 7 / 4,234 | 2 / 3,819 | 86 |
| South | 220 / 148 | 174 / 2,372 | 31 |
| Northwest | 223 / 141 | 199 / 2,402 | 22 |
| Northeast | 369 / 3,438 | 2,550 / 3,555 | 34 |
| Southwest | 371 / 3,970 | 2,603 / 3,610 | 35 |
| Southeast | 3,535 / 142 | 3,681 / 159 | 34 |

## What can move the result

A four-slot simulation used the unrounded fetch-to-header durations above
as fixed service times. Each free slot took the next tile immediately.
It counted the same visible area at header receipt, omitting bodies,
decode and frames. The results describe only these two traces.

| Modeled time to 90% | Activation | Jump |
| --- | ---: | ---: |
| Current order | 4,234 ms | 6,096 ms |
| Best order with future response times known | 3,970 ms | 5,927 ms |
| Current order with upstream waits capped at 1 s | 1,351 ms | 2,000 ms |

Enumerating all 40,320 center-first orders with full coverage constrained
to within 5% of baseline saved at most 6.2% and 2.8%. Raising concurrency
would move load to the provider. Keep four slots. The modeled one-second
cap assumes successful delivery of the exact same bytes. **Do not shorten
the timeout.** In a separate test, replacing just one of the six slow jump
waits with 200 ms brought 90% to 3.75–3.95 s for all six choices. Replacing
any one of the four slow activation waits was insufficient for a 20% gain.

## One live check of grouping

The [ArcGIS exportImage](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/)
probe changed only the bounding box and image dimensions to cover the exact
union of demanded tiles at the original pixel spacing. Serial Node requests
to the same service returned the following CloudFront misses. Times are to
headers. Each pair is a separate 512 × 256 or 256 × 512 image.

| Tiles in the initial grid | Header wait | PNG bytes | Matching 256 px crops |
| --- | ---: | ---: | ---: |
| North, (674,1420) and (675,1420) | 380 ms | 44,942 | 2/2 |
| East, (676,1420) and (676,1421) | 2,959 ms | 44,684 | 2/2 |
| South, (675,1422) and (676,1422) | 3,274 ms | 52,400 | 2/2 |
| West, (674,1421) and (674,1422) | 1,012 ms | 46,062 | 2/2 |

All eight hashes matched the original browser canvases even before normalizing
RGB under zero alpha. The four pairs plus the unchanged center would use
five exports and 218,014 PNG bytes, only 0.6% fewer bytes. Each pair covers
more than 10% here, so **every pair must arrive to reach 90%**. The south
pair alone took over three seconds despite both singles taking under 150 ms
to headers. These separate samples cannot establish a paired-view speedup.

A 512 × 512 northwest block took 1,812 ms and matched four raw RGBA
single exports byte for byte. A repeated single was identical. That block
includes the center, which was ready in 250 ms in the original view.
Leave it out. The [earlier probe](https://github.com/wilmtang/better-peakbagger/blob/e1a9dfe12b46571f5ea5484f730acc6170d6380c/docs/plans/usgs-slope-performance.md#evidence-and-limits)
also saw a 504 and timeout on that block. Neither one successful block nor
one set of pairs guarantees identical source selection at other extents.

**Independent review found two blockers.** A return that has all singles
cached but no pair URLs could now transfer 188,088 bytes instead of zero.
A renderer's history cannot predict a fresh profile's edge hits. Each pair
covers 12.46–29.23% of this map. One failed pair always misses 90%, even
when a single failed corner would still allow 90%. A split retry cannot
recover the lost interval. There is no live pair trace for the eastern view.

## Plan and stop conditions

1. **Make the trace repeatable.** Add an explicit live USGS-only option
   to the [development runner](../../scripts/verify-local-slope.mts).
   Reuse the production adapters and camera sequence above. Trace demand,
   permit, dispatch, headers, last read, decode, tile ready and visible
   coverage. In Chrome use passive DevTools Network events, disk/cache
   flags, wire status, encoded bytes, Age and X-Cache. Treat missing
   evidence as unknown. Record actual tile IDs, failures and incomplete
   views. Keep live runs manual, one bounded sequence per variant at fixed
   public sites, stop on 429 and avoid cache busting. Use local replay for
   repetitions. Never ship the probe or log user locations.

2. **Protect reuse of the existing exports.** Freeze exact reference URLs
   from the [provider](../../src/maps/map-overlay-providers.ts) for both
   grids. Trace identical z/x/y requests across Leaflet, embedded maps,
   Full Screen and MapLibre with the same layer state. Check query order,
   wrapped coordinates, default HTTP caching, cancellations and cache
   partition boundaries. Compare network hits separately from loader
   calls. Fix only demonstrated URL divergence, duplicate transfers or
   unnecessary revalidation. Respect browser partitions and freshness.
   The first run showed no duplicates and no such fix would accelerate
   nine genuinely new exports.

3. **Target the slow upstream path.** Prepare a reproducible report using
   only these public test tiles, request times, response headers and
   dimensions. Get owner approval before sending anything. Ask USGS whether
   the same export can reuse completed results across edge locations and
   coalesce simultaneous identical misses, and whether internal timing
   distinguishes rendering from waiting for capacity. For genuinely new
   bounds, request a provider-side benchmark of the unchanged render rule
   with hot source rasters and available render capacity. Aim first for
   successful miss responses within one second in these two grids.
   Confirm with fresh observations after natural expiry. A higher hit
   rate helps repeats only. Do not present cache warming as a cold fix.

   If USGS offers a compatible cached route or improves the current one,
   compare on the same host using single-tile keys. Keep the exact extent,
   source revision, rendering rule, dimensions and interpolation in the
   identity. Honor origin freshness and validators, including elapsed
   Age. Never extend the observed 12 hours or cache errors as clear tiles.
   A separate BPB tile service would change who receives viewed locations
   and cannot make a first-ever miss disappear. It is outside this plan.

4. **Keep grouping behind a feasibility check.** Before any more live crop
   work, replay a browser with warm singles and cold pairs, a fresh profile
   with warm singles at the edge, and a single failed corner. Reject any
   lost reuse, newly missing coverage or slower recovery. The design above
   already fails these cases. Reopen only if a specific solution avoids
   both blockers without probing the cache or adding traffic. If reopened,
   protect the center as a single and restrict groups to same-zoom neighbors
   already demanded together. Use independent cancellation and per-tile
   activity. Release the pair permit before admitting any split requests,
   recheck demand and cooldown at dispatch and stay inside the original
   retry budget. Never claim a benefit from fewer URLs alone.

5. **Qualify accuracy independently.** Keep EPSG:3857, PNG32, nearest
   neighbor and the complete Slope Degrees, Remap and Colormap rule.
   Compare against contemporaneous singles bracketed by repeat controls.
   Check all raw RGBA bytes including transparent pixels, seams, corners
   and color profiles, then the actual canvas and MapLibre texture. For any
   grouped candidate crop at integer offsets without resampling and test
   both orientations. Exercise z8–15, overzoom, wrapped bounds, both
   Cascades centers, steep and flat ground, resolution transitions, partial
   coverage, no-data and the 20°, 30°, 35°, 40° and 45° thresholds.
   Unstable references are inconclusive. Any changed pixel or missing
   qualification blocks shipping.

6. **Decide from paired views.** Run ten alternating baseline/candidate
   pairs per browser and scenario in hidden Chrome and Firefox. Replay
   the observed per-URL timings, then rotate slow tiles, include mixed
   cache states, warm singles with cold pairs, the reverse, pan, reversal,
   zoom, handoff, competing snow, timeout, corrupt PNG and cooldown.
   Use independent candidate measurements for any changed URLs. Never
   assign a pair its faster member’s latency. Check native and embedded
   Leaflet, standalone and terrain, including unchanged fallback paths.
   Collect fresh matched live evidence before claiming a real gain.
   Separate cache hits from misses and report incomplete views separately.

   Require median time to 90% to improve by **at least 20% and 100 ms**
   on the cold jump for an upstream improvement. For a reuse fix, apply
   the same gate to the affected handoff or repeat instead. Protect center,
   activation, full coverage, returns and worst observed times within
   the larger of one frame or 5% in each scenario. Require zero pixel
   differences, no extra requests, bytes,
   failures, retained work or starvation. Measure peak allocation and
   reject unexplained growth. Preserve four permits, 128 waiters, the
   15 s attempt deadline, byte and image limits, one 350 ms transient
   retry and immediate shared 429 cooldown handling.
   Run the loader, provider, inspection and
   [browser checks](../development.md#local-check-discipline) before release.

Keep the [legend and point query](../map-layers.md) unchanged, including
valid zero and no-data. Never infer a point angle from a color. Preserve
the [privacy contract](../../PRIVACY.md), visible demand only, omitted
credentials, blocked redirects and no referrer. No new host, storage,
speculation, lower zoom preview or [substitute DEM](local-slope-shading.md#terrain-accuracy).
If no candidate qualifies, keep the existing loader and record the remaining
provider wait. No external report has been sent.

## Results and closure ledger

### Fixed and verified

- The [development trace](../map-layers.md#usgs-slope-timing) now runs
  the two fixed cameras through the production loader. A digest pins all
  18 serialized URLs. The live probe rejects a changed destination, cache
  mode, credentials or referrer policy and caps attempts per visible tile.
  Only the test build has timing marks. An unreadable live fetch stops
  the probe because CORS can hide a rate limit.
- At 08:37 UTC, hidden Chrome in a new profile reached 90% in **189 ms**
  on activation, **99 ms** on the east jump and **33 ms** on return.
  All 18 network fetches were CloudFront hits with Age 873–883 s. The
  return drew nine matching canvases from disk with zero wire bytes.
  These are warm measurements. Compare with the initial misses above
  only to understand the role of cache state.
- Replaying the initial miss durations produced 90% times of 4,290 and
  6,149 ms in Chrome and 4,274 and 6,147 ms in Firefox. Each browser
  made 18 requests to the HTTPS tile fixture. The embedded map, new tab
  and MapLibre then made zero additional server requests in the same
  cache partition. MapLibre retained the first grid on return without
  another loader call. Fixture RGBA hashes matched for all drawn tiles.
- The [installed extension check](../../scripts/verify-map-layers.mts)
  found 15 shared export URLs across the embedded and Full Screen maps.
  It verifies the actual handoff with routed responses. The independent
  cache fixture preserves HTTP caching. Neither establishes cache reuse
  across different browser partitions.
- Independent review exposed premature partial reporting. On a failed
  corner the first probe counted only four ready canvases while hashing
  eight. Both browsers now reach 90%, record eight ready tiles and
  identify only the missing southeast corner. A held-sibling 429 test
  stopped at four initial dispatches. Negative tests reject a wrong
  return camera, missing hashes, duplicates and out-of-order timings.
  The subagent rechecked these fixes and found no remaining blockers.

### Intentionally not changed

- No runtime change qualified. There was no duplicate transfer or cache
  key drift to fix in the measured views. Preserve four permits, deadlines,
  USGS single exports, opacity, coverage, legends and separate point
  inspection. No new cache, prefetch, permissions or third-party host.
- Grouping still couples failures and replaces warm keys. The southeast
  single failure leaves 96.7% available. Losing its pair would leave
  87.5%. No further live group requests or concurrency experiments.
- The [provider report](../usgs-slope-report.md) is prepared locally.
  Nothing was sent. External contact requires owner approval.

### Changed but not fully proven

- The new live runner has one Chrome sample on a warm edge. The original
  cold observations used a disposable probe. No post-expiry sample, origin
  diagnostics, live Firefox attribution or provider change is available.
  There is no measured cold-load improvement. Reopen steps 5–6 only with
  an eligible candidate. The release parity matrix and ten-pair
  comparison remain conditional on that decision.
- The trace uses a flat 459 × 545 map in a 1280 × 720 fixture. The installed
  Chrome fixture uses 1000 × 700. Browsers ran hidden on Apple M3 Pro
  ANGLE Metal with Chromium 159.0.8154.6 and Firefox 159.0. Readiness
  estimates do not establish GPU presentation time, OS focus or native
  window placement. The live sample used real USGS responses and a
  synthetic map host. All other map provider responses were fixtures.
- All 240 map tests passed. The full Node run passed 2,471 of 2,473.
  Both failures identified the missing script inventory entry. After it
  was added, all 18 tests in the affected suites and documentation checks
  passed. Typecheck, lint with ten owned warnings, staged policy, both
  six-case traces, both existing 11-case USGS replays and installed
  Chrome integration passed.
