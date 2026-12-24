# Faster USGS slope shading

**Completed · December 24, 2026.** The native Leaflet grid reached 90%
coverage roughly 215 ms earlier in replay. Both renderers now retain USGS
rate limits across tile changes. See the
[results and closure ledger](#results-and-closure-ledger).

## Evidence and limits

The [previous experiment](local-slope-shading.md#qualification-results)
rejected both local elevation sources on accuracy. At the
[linked Cascades view](https://cascadeclimbers.com/forum/fawiki/explorer/#48.1494,-120.6329,12,162)
one successful USGS Leaflet run took 7.48 s to activate, 6.68 s after a
six-tile jump east and 1.05 s to return. An earlier run failed. The
[harness](../../test/helpers/slope-lab.ts) counted fetch calls and timed
active tiles plus a frame. It spaced live starts by 100 ms, adding a floor
of 800 ms for nine calls even with a warm browser cache. Neither actual
network misses nor time to visible coverage can be inferred from that run.

The [3DEP service](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer)
renders dynamic exports. On December 24 a direct 512 × 512
[export](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/)
covering z12 x674–675, y1420–1421 returned HTTP 504 in 10.29 s. A second
attempt reached the probe's 20 s timeout. The ordinary 256 × 256 center
tile (675,1421) also returned 504 in 10.13 s. No image pair was available.
This shows a failure outside BPB and leaves the effect of batching unknown.

## Accuracy contract

- Freeze the [production request](../../src/maps/map-overlay-providers.ts)
  byte for byte, including wrapped bounds, EPSG:3857, 256 × 256 PNG32,
  nearest-neighbor interpolation and the Slope Degrees → Remap → Colormap
  rule. Keep native z8–15, existing overzoom, coverage and engine sampling.
  No lower-resolution preview, substitute DEM or stale fallback.
- For identical inputs require **zero changed RGBA pixels** on each decoded
  output before map compositing, including seams, corners and transparent
  pixels. Freeze expected fixtures independently of the candidate builder.
  Compare the rendered overlay at the same camera, opacity and device scale
  against the baseline in each engine. Separate legitimate clear pixels
  below 20° and no-data from missing requests using successful tile identity.
- Keep the [legend](../map-layers.md), credits and
  [right-click query](../../src/maps/map-layer-inspection.ts) unchanged.
  Preserve the separate USGS identify request, approximate degrees, valid
  zero, unavailable state, cancellation and cooldowns. A band cannot recover
  the point angle. Parity establishes continuity with today's data product.
  It cannot establish ground truth.
- Respect the [privacy contract](../../PRIVACY.md). Request only demanded
  tiles with slope enabled and visible. Keep omitted credentials, blocked
  redirects and no referrer. No background warming, new hosts, permissions,
  persistent extension cache or production location logs.

## 1. Find the delay in the production path

Extend the [development runner](../../scripts/verify-local-slope.mts) with
a USGS-only replay using the actual [Leaflet adapter](../../src/maps/map-overlay-leaflet.ts)
and [MapLibre protocol](../../src/terrain/terrain-overlays.ts). The current
lab uses its own adapters. Keep instrumentation out of release bundles.

1. Reproduce both z12 centers (48.1494, −120.6329 and 48.2106, −120.7212)
   at 459 × 545 within 1280 × 720. Measure activation, the six-tile jump,
   return, a continuous drag, rapid reversal, zoom and full-screen handoff.
   Include standalone and embedded maps, flat and 40° terrain, slope alone
   and with competing layers. Record actual visible tiles per camera.
2. Use a disposable HTTPS Peakbagger fixture with stable URLs and real HTTP
   cache headers. Replay fast, slow, mixed, expired, failed and cached
   responses. Fix delays and errors by canonical URL and attempt number
   so a new request order cannot relocate a slow tile. Count server hits
   separately from loader calls and engine reuse. Avoid browser routing
   that disables caching. Isolate cold runs
   and prime warm runs identically within each browser context. Keep live
   sampling optional, fixed to public sites, paced and capped at one view
   per variant. Stop on rate limiting. Label upstream cache state unknown
   unless independently observed.
3. Time engine admission, BPB queue wait, fetch to headers, body, retry
   delay, decode, canvas copy, PNG encode and presentation. MapLibre queues
   images before the protocol and decodes returned PNG bytes again. Measure
   that second decode and upload separately.
4. Freeze the destination camera and projected visible mask per case.
   Measure the first two consecutive correct frames for the central 64 × 64
   CSS pixels, 90% of the visible area and 100% at target detail. Time
   from input and also from pan end. Use distinct tile patterns and known
   clear masks, checked against screenshots. Exclude old views, parents and
   failed tiles. Report incomplete views, retries, cancellations, bytes,
   active jobs and peak memory alongside latency.

## 2. Protect the USGS cooldown first

The [loader](../../src/maps/map-overlay-tiles.ts) records a 429 only while
the draw still owns its activity entry. A Node probe held one slope fetch,
pruned its tile with `retain`, then returned 429 with a 120 s Retry-After.
The very next draw reached the fetch stub. The first draw rejected with
429, but the layer error callback received only the second draw's 404.
This reproduces the race with synthetic responses. Its contribution to
the live delays is unknown.

Before changing scheduling, turn that probe into a failing regression.
Record an observed provider deadline independently of visible tile status.
A late 404 must stay silent and a late 429 must block new slope requests
without marking a different tile failed. Forward slope cooldowns to the
loader in both adapters as they do for snow. Test pruned and replaced
draws, concurrent deadlines, queued work, backoff, mounted layers and
full-screen transitions. Keep the longest valid deadline, stop slope work
during it, allow other providers through and verify recovery after expiry.
Deliver this fix separately from performance experiments.

## 3. Test one change at a time

Use the traces to select applicable changes. Compare each to its immediate
baseline and the original. Skip any change whose measured cause is absent.

**First visit.** Nine distinct equally slow exports require three waves
with four slots. At the linked camera, the center and its north, west and
east neighbors cover about 67.4% of the map. The southeast corner covers
only 3.3%. Verify actual dispatch order first. If the engine starts small
fragments early, test center first, then largest visible area among already
demanded slope tiles. Preserve ties and dispatch immediately without waiting
for a batch. Use projected areas on pitched views or leave their order alone.
Target 90% coverage and protect center and completion times. Compare equal
delays and several placements of slow tiles. Ordering cannot shorten every
three-wave load. Retain the engine's order if it already performs as well.

| When the trace shows | Experiment | Expected benefit |
| --- | --- | --- |
| Queued work for the old view blocks current tiles | Remove obsolete waiters and move current visible slope ahead of buffered slope. Keep other layers' queue positions. Check the engine's existing center order before adding priorities. | Faster center after rapid movement |
| Temporary failures occupy slots during backoff | For slope only, acquire per attempt and release before the 350 ms wait. Rejoin fairly after one delay. | Other tiles fill while one recovers |
| Leaflet waits for drag end | Compare its current `updateWhenIdle` behavior with throttled visible updates during motion. Keep the one-tile buffer. Reject extra traffic or lost tiles on reversal. | Overlap work with a slow pan |
| Multiple live draws ask for one URL | Join identical in-flight slope requests within one renderer before queue admission. Leave completed-response freshness with the browser. | Fewer duplicate transfers and decodes |
| MapLibre PNG encoding delays display | Pass the original bytes through only after PNG format, full decode and exact 256 × 256 size checks. Preserve the existing path for other valid cases. | Faster cached draws and less CPU |

Keep the following invariants in each experiment.

- The [shared loader](../../src/maps/map-overlay-tiles.ts) has four active
  permits and 128 ordinary waiters per renderer. Preserve those bounds and
  the separate derived-input allowance. Bound delayed retries too. Ensure
  a retry can rejoin a saturated queue without displacing accepted work,
  holding a permit while waiting, or starving another provider. Preserve
  the 15 s attempt deadline, streaming byte and image limits, validation
  and one [transient retry](../../src/net/retry-transient.ts).
- Check cancellation and cooldown before each dispatch. Preserve successful
  pixels and retryable holes. Require identical alpha, color profile handling
  and final texture colors for PNG passthrough. Give each consumer its own
  transferable buffer. Defer handing bitmaps to MapLibre until ownership
  and deterministic cleanup through upload and abort can be demonstrated.
- Keep separate consumer lifetimes for wrapped copies and overlapping
  draws. Today activity is keyed by canonical tile and Leaflet forgets it
  on unload. Detach one consumer without erasing another's result. Abort
  on last release and close shared images exactly once after final use.
  Buffered Leaflet canvases must resume if they become visible again.
  Fence late results across retry, reload, disable, source changes and
  disposal, including asynchronous encoding and transferable buffers.
  Keep MapLibre retention aligned with actual tiles at fractional zoom.

## 4. Decide what ships

Add deterministic regressions beside the [loader tests](../../test/maps/map-overlay-tiles.test.mts)
and [request tests](../../test/maps/map-overlay-providers.test.mts). First
show the baseline failure or delay with held responses. Cover queue saturation,
overlapping consumers, one transient failure, timeout, 429, corrupt images,
cancel during decode, partial retry and successful reload. Exercise all bands
around 20°, 30°, 35°, 40° and 45°, coverage edges, antimeridian wrap,
fractional zoom and overzoom. Check that disabled and out-of-range layers
remain silent and that inspection still distinguishes zero from unavailable.

Run ten paired replays per target scenario and browser, alternating order.
Fail unexpected incomplete views. Score deliberate outages separately by
correct partial coverage, requests and time to recovery. Use a virtual clock
for long timeout sequences. The existing 45 s lab cutoff can miss three
waves of two 15 s attempts each. Apply these proposed performance gates
per surface and browser for each optimization. The cooldown fix has its
own correctness checks in [step 2](#2-protect-the-usgs-cooldown-first).

- Improve the preselected median center or 90% coverage time by at least
  20% and 100 ms. Report full coverage too. Limit regressions in other
  median and worst observed times to the larger of 5% or one display frame.
- Require exact pixel parity, no additional failures, requests or transferred
  bytes for the same gestures, no provider starvation and no retained work
  after disposal. Report peak memory deltas. Reject unexplained growth.
- Run the repository [checks](../development.md#local-check-discipline),
  including map-layers, standalone-map, terrain and installed-extension
  verification. Run the [inspection fixture](../../scripts/verify-layer-inspection.mts)
  separately in Chrome and Firefox. Use guarded hidden browsers with
  hardware WebGL, verify cleanup, and record versions, renderer, viewports
  and which inputs were simulated. Separate replay gains from live evidence.

If fresh requests dominate, record the remaining server wait explicitly.
Keep 2 × 2 exports research-only. A future probe must compare all four
unscaled crops against contemporaneous successful single exports across
zooms, source boundaries and no-data, with repeat controls for service drift.
Any mismatch, missing proof, extra offscreen area, slower center or larger
failure impact rules it out. Do not raise concurrency to mask timeouts.
Ship qualifying changes independently and revert the offending change on
any parity, traffic, recovery or latency regression.

## Results and closure ledger

### Fixed and verified

- The [USGS replay](../../test/helpers/usgs-replay.ts) exercises the production
  Leaflet and MapLibre adapters. The HTTPS fixture distinguishes loader calls
  from server requests. Its PNGs include all five slope bands, a coordinate
  marker and transparent edge pixels. The reader hashes decoded RGBA by
  tile identity, including the bytes the real MapLibre protocol returns.
- [The tile loader](../../src/maps/map-overlay-tiles.ts) now honors a 429 at
  header receipt. Five regressions failed before their respective fixes.
  They caught lost limits after pruning, replacement, concurrent waits and
  a fifth request slipping out as another slot became free. The longest wait
  survives a late Full Screen handoff. Tests cover mounted layers, expiration,
  interrupted retry, unrelated services, point inspection and valid zero.
  A separate virtual-clock check held nine exports until both attempts
  timed out. It recorded 18 aborts, four simultaneous requests at peak
  and zero remaining requests after 91,050 ms of simulated time.
- [Slope styling](../../src/maps/map-layers.css) skips Leaflet's per-tile
  fade when only one zoom level is present. All nine canvases had computed
  opacity zero at tile load in the original build. They had opacity one
  with the new rule. The grid still applies the user's opacity. Separate
  screenshots checked the 60% blend and distinct colors across zoom levels.
- Independent review caught a zoom race in the first styling experiment.
  Starting an animated zoom dropped a visible canvas to 12.5% opacity.
  [Leaflet now marks each canvas once](../../src/maps/map-overlay-leaflet.ts)
  when it first draws without an overlapping zoom level. Retained pixels
  stay visible. Tiles arriving during zoom keep Leaflet's normal fade.
  The rapid-zoom regression observed 22 overlapping frames in each
  browser while the earlier tiles still had an unfinished inline fade.
  Previously visible canvases stayed at full strength throughout.

### Timing evidence

The [runner](../../scripts/verify-local-slope.mts) used hidden Chromium
159.0.8154.6 and Firefox 159.0 on Apple M3 Pro Metal, a 1280 × 720 viewport
and a 459 × 545 map at the linked z12 center. Each row represents ten
alternating pairs against commit `1cd3d0a6`. Times are median milliseconds
before → after. The center is a 64 × 64 CSS pixel patch. A tile counts
when connected, loaded, visible and at final opacity on consecutive frames.
Screenshots confirm the settled result separately. These timings estimate
readiness, excluding display scanout and real network variability.

| Browser and fixture | Center | 90% area | Full area |
| --- | ---: | ---: | ---: |
| Chromium, equal delays | 300 → 86 | 364 → 146 | 418 → 206 |
| Firefox, equal delays | 309 → 85 | 361 → 147 | 427 → 208 |
| Chromium, retry | 645 → 429 | 806 → 591 | 968 → 752 |
| Firefox, retry | 644 → 429 | 812 → 598 | 975 → 761 |

All four comparisons cleared both thresholds for 90% readiness. The
worst observed time also improved for every metric. Each equal-delay
view had nine 55 ms exports. In recovery, the same four coordinates first
returned 503 and then succeeded, each response delayed 20 ms, while five
other tiles took 155 ms each. Both variants made 13 requests in that case.
Every paired view returned 9,138 PNG body bytes in total, matched all nine
expected RGBA hashes and peaked at four simultaneous fetches to headers.

After a build, run the following outside macOS Seatbelt in the guarded
browser environment, one command at a time. The fixture obtains pinned
Leaflet from unpkg. USGS responses are synthetic. Paired runs require the
baseline commit locally.

```sh
node scripts/verify-local-slope.mts chrome --usgs
node scripts/verify-local-slope.mts firefox --usgs
node scripts/verify-local-slope.mts chrome --usgs-fade 1cd3d0a6
node scripts/verify-local-slope.mts firefox --usgs-fade 1cd3d0a6
```

### Verification scope

The full Node suite passed 2,469 tests. The map browser suite passed
540 cases across Chromium and Firefox. After the final zoom adjustment,
all 236 map Node tests and 28 focused Leaflet browser tests passed.
The checks also covered type checking,
lint, the staged TypeScript policy and all 11 replay cases per browser.

- Hidden Chrome loaded the unpacked extension with a 1000 × 760 viewport.
  The 1000 × 700 map-layer fixture checked native, embedded and Full Screen
  maps, including a real embedded-document opacity check, held responses,
  partial shading and retry without clearing good tiles.
- Both browsers exercised point inspection at 1280 × 900 and 375 × 900,
  both themes and 100% and 200% text, plus the standalone GPU overlay
  cases at 1280 × 800. The focused terrain checks covered provider failure,
  retry and recovery at 800 and 320 pixel map widths with hardware WebGL.
  These fixtures stub provider responses. Hidden checks do not establish
  native window placement, OS focus or visible browser chrome.
- The broader DOM run stopped at the pre-map standalone search screen
  in Chromium at 390 × 790 with 200% text. With Mount Everest details
  open, Load map failed the visibility check. A separate build of the
  original `bbb83ff1` reproduced it. The focused map suites ran separately.
  The search layout belongs to the standalone map work.

### Intentionally not changed

- Both engines already requested the center and the three largest adjacent
  tiles first. The replay showed no duplicate concurrent slope transfers
  worth joining. Browser caching and MapLibre retention remain in charge.
  The MapLibre return needed zero new fetch calls and reached 90% readiness
  in 25 ms in Chromium and 13 ms in Firefox in the mixed-delay sample.
  Even removing the entire encoding step could not save 100 ms there.
- A disposable Leaflet experiment changed slope to request during a pan.
  The same six-tile pan in Chromium raised fixture traffic from 18 calls
  to 21, including activation. Keep the existing pan-end policy.
- A prototype lent permits to queued work during retry delay. It improved
  90% readiness by 164–170 ms in the fast recovery replay but failed the
  cancellation and slow-neighbor checks. A reversal at 100 ms started eight
  calls instead of four. With slow neighbors occupying those slots, zero
  retries had painted at 351 ms while the original completed all four in a
  virtual-clock test. The prototype was removed. The scheduler, service
  URLs, maximum concurrency, 350 ms delay and single retry stay unchanged.
- The 3DEP export, inspection, attribution, legend, zoom coverage, permissions
  and storage remain unchanged. No metatile, local DEM, speculative request
  or persistent cache was added.

### Changed but not fully proven

- The replay exercises both centers, a jump, return, pan, reversal, zoom,
  competing snow, expired responses and pitched terrain. The pitched case
  checks a center patch at rest. It has no projected area timing. No
  instrumented GPU upload trace, allocation peak or exact compositor
  presentation timestamp was collected. Movement cases are diagnostics.
  The paired timing gates apply only to the two Leaflet activation cases.
- This reduces display latency after data arrives. Live USGS origin and
  edge-cache latency remain unmeasured for this change. A slow or failed
  export can still dominate the wait.
