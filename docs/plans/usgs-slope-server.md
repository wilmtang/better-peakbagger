# Serving exact USGS slope tiles from our map server

**Deferred.** No server pilot was deployed. BPB now uses [local slope
estimates](../map-layers.md#slope-accuracy). The following proposal describes
the previous USGS image renderer.

**Feasibility plan · December 24, 2026 · No deployment.** Start with a
private test of **18 unchanged USGS PNGs** at the two measured Cascades
views. Pre-rendering moves the USGS wait out of the map interaction.
Serving a fresh copy preserves the pixels of the corresponding export.
USGS may update the source during the cache lifetime. Even direct USGS
can serve an edge hit. Neither path guarantees a new computation per view.

The useful target is an area with slow upstream misses and repeated use.
A second server can lose to an existing browser or CloudFront hit. Keep
direct USGS as the default. No new host, contract, spend, scheduled job
or extension permission is approved by this plan.

## Evidence and choice of source

The [live timing report](../usgs-slope-report.md) and
[prior audit](https://github.com/wilmtang/better-peakbagger/blob/cc75842098ee7005edbef8ea0820aca52616d956/docs/plans/usgs-live-latency.md#where-the-time-went)
record 4.27 s and 6.13 s to 90% coverage on two z12 misses, 161 ms with a
warm edge and 49 ms with a warm browser. Both clients already use the
[same exact export](../../src/maps/map-overlay-providers.ts). Hosting
helps only if fresh tiles are there before the user arrives.

| Approach | Accuracy and operational consequence | Decision |
| --- | --- | --- |
| Store each canonical 256 px USGS response unchanged | Every served byte can be checked against its source. Each distinct URL needs a fresh result. | Test a small fixed footprint first. |
| Fill on a user's first miss | Same representation if validated, but the first user pays both network hops. Risks duplicating USGS requests, leaking locations and triggering bulk work. | No upstream fetch from the serving path. |
| Generate XYZ from downloaded USGS elevations | Scales independently of the rendering service. Matching DEM names alone cannot establish identical slopes. | Separate offline research only. |
| Fetch larger extents and split, or derive parents | Can change source selection, gradient edges and classification. One failure affects multiple tiles. | Exclude even where an individual crop previously matched. |

On December 24 the [live service metadata](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer?f=pjson)
reported a multi-resolution F32 mosaic, default ByAttribute ordering on
Best, a First mosaic operator, Slope Degrees, and data published through
November 23, 2026. Neither an immutable release ID nor a survey date
can be inferred from that description. `exportTilesAllowed` was false.
This disables the
[ArcGIS cache package operation](https://developers.arcgis.com/rest/services-reference/enterprise/export-tiles-image-service/).
It does not disable individual [dynamic exports](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/).

USGS describes [National Map downloads](https://www.usgs.gov/faqs/are-there-any-costs-or-restrictions-usage-data-downloaded-national-map)
as public domain and requests credit. Include “Data available from U.S.
Geological Survey, National Geospatial Program.” Preserve USGS 3DEP,
source link, service data date when available and fetch time separately.
Confirm the permitted volume, refresh cadence and redistribution of
rendered outputs with USGS before scheduled acquisition. No documented
bulk dynamic-export allowance was established. Check partner sources and
terms before expanding beyond the US pilot. The
[bulk data channels](https://www.usgs.gov/faqs/can-national-map-data-be-downloaded-direct-links)
are the starting point for a separate DEM experiment.

### Small live probe

At 08:43–08:44 UTC a serial Node probe requested the exact production URLs at
48.1494, −120.6329. All returned 256 × 256 RGBA PNGs containing the five
expected colors and transparent black. Temporary file round trips
preserved all bytes and all 65,536 pixels per tile. This checked local
storage only. No map server or extension was in the path.

| XYZ | PNG bytes | Time to headers | CloudFront |
| --- | ---: | ---: | --- |
| 8/42/88 | 31,316 | 8,707 ms | Miss |
| 12/675/1421 | 29,926 | 94 ms | Hit |
| 15/5403/11370 | 25,646 | 7,946 ms | Miss |

All three returned ETags and `max-age=43200`. The z12 response had Age
1,290 s. An immediate conditional GET with its ETag returned 304 in 15 ms
with the same Age. At 18:12 UTC a second conditional request returned
304 in 174 ms with Age 35,431 s. Only 7,769 s remained before accounting
for transport. Refreshing early could keep returning the same expiry.
Neither hit proves validation after expiry or following a source update.

## How far can this scale?

Count each intersecting Web Mercator tile at each native zoom. For each
axis take the ceiling of the larger fractional XYZ boundary minus the
floor of the smaller. Multiply the axis counts per zoom and sum. The
rectangles include water and empty areas. The two-grid pilot instead uses
an exact list. Above z15 use BPB's existing overzoom.

| Footprint | Tiles | One copy at 20,195 B/tile | At 32 KiB/tile | Checks/s for a 12 h cycle |
| --- | ---: | ---: | ---: | ---: |
| Two public z12 grids | 18 | 0.35 MiB | 0.56 MiB | 0.00042 |
| Same 18 cells and every child through z15 | 1,530 | 29.5 MiB | 47.8 MiB | 0.035 |
| −121 to −120, 48 to 48.5, z8–15 | 8,553 | 165 MiB | 267 MiB | 0.20 |
| Washington box −124.85 to −116.91, 45.54 to 49, z8–15 | 449,804 | 8.46 GiB | 13.73 GiB | 10.41 |
| Lower 48 box −125 to −66, 24 to 50, z8–15 | 21,634,664 | 406.9 GiB | 660.2 GiB | 500.8 |

The first size uses 363,518 bytes from 18 z12 tiles. The second is a
sensitivity estimate. Individual tiles may exceed it. Measure each zoom before sizing.
Allow space for the active release, staging, rollback, indexes and reserve.
At one successful export per second the Washington box alone would take
about 125 hours. A conditional 304 still consumes a request. These rates
are arithmetic requirements, never proposed traffic. **Reject statewide
or national mirroring on this design.**

At 10,000 delivered tiles per day the first size implies about 5.64 GiB
per 30 days of response bodies plus network overhead. Price storage for
all retained copies, refresh traffic, compute, egress and any new IPv4
reachability against the actual account before expansion. No billing or
free capacity has been verified.

Budget for unused tiles too. Checking 1,530 tiles every 12 hours costs
3,060 requests per day even if no one visits. At nine uncached tiles per
view that equals 340 completely new views a day, before accounting for
existing edge hits. Evaluate saved wait against this load using public
test scenarios and aggregate counts only. Do not infer demand by logging
user locations. Stop at the pilot if there is no credible reuse case.

## Ordered implementation

### 1. Freeze the contract and footprint

BPB owns an independent golden request manifest based on
[the existing trace](../../scripts/usgs-trace.mts). Start at z12 with
x 674–676 and 680–682, y 1420–1422. Pin the full serialized URLs in JSON
and the existing digest over the ordered list. Exchange a reviewed fixture with
the independent [map-server repository](../server-repository.md).
Neither build should import the other's checkout. Check float formatting,
parameter order, escaping and wrapped x against those vectors.

Key each artifact by contract revision, native z/x/y and canonical URL
digest. Include service identity, EPSG:3857 extent and output, 256 × 256
PNG32, nearest neighbor and the complete Slope Degrees → Remap → Colormap
rule. Use the existing 20°, 30°, 35°, 40° and 45° boundaries. Retain alpha,
no-data and the entire PNG without transcoding, gutters, quantization,
resampling or parent generation. Render each native zoom independently.

The two grids cover the measured 459 × 545 views at native z12. Recompute
the actual required XYZ set on every camera change, including fractional
zoom, wrapping, pitch, overzoom and the [standalone zoom offset](../../src/maps/standalone/peak-map-overlays.ts).
Check the renderer's 256 px tile demand against a single fresh release.
If the complete set is unknown or falls outside it, the view is ineligible.
Use synthetic coverage for larger fixtures such as 1000 × 700. Keep the live
list fixed.

### 2. Build and publish in map-server

Use the server checkout (inspected at `5860ac1`). Add a dedicated slope
builder and manifest validator. Follow the verified-input and restart
patterns in `serving/public_data.py`. Keep execution, data, credentials
and receipts out of BPB. Start with local synthetic responses, then a
single approved run on fixed public coordinates, one in flight, with
explicit time, byte, request and failure caps. No macOS bulk job, browsing
history, overlapping refreshes or adaptive expansion based on user traffic.

- Allowlist the exact destination and GET parameters. Reject redirects,
  cookies, unexpected MIME, oversize or malformed streams, mismatched
  dimensions, invalid colors and service error bodies, including HTTP 200
  JSON. Verify PNG integrity and independent decode within memory limits.
  A valid all-transparent image is never synthesized for a failure.
- Record the full URL hash, tile, data and rule versions, response dates,
  ETag, Age, cache directives, fetch/expiry times, lengths and SHA-256 of
  original bytes and decoded RGBA. Hash service metadata before and after.
  Abort publication on detected drift or an incomplete pilot. Never claim
  atomic upstream provenance from matching metadata alone.
- Use [HTTP freshness and validation](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.2.3).
  Compute current age including transport and residence once. Respect shorter
  lifetimes, shared-cache restrictions and Vary. Reject unsupported cache
  semantics. Never persist no-store or private upstream responses. Reuse a
  304 only with a matching strong ETag and intact stored body. If a weak
  validator cannot establish byte identity, require a new 200. Recompute
  remaining life from validated headers, with no local TTL reset. Fail
  closed on missing proof, clock anomalies or expired coverage.
- Stage outside the checkout. Verify all keys and files, publish an atomic
  manifest pointer only if the set has a useful common freshness window.
  Replace data on a changed 200. Stop globally on 429, honor Retry-After,
  bound transient retries and pause on repeated errors. No stale-on-error.
  Measure downtime if the old set expires before a replacement is ready.
  Withdraw coverage during such gaps, even if early refresh ran on schedule.
  Test source changes, corrupt files, interrupted builds and rollback.

### 3. Serve immutable bytes behind the existing gate

Use a separate read-only loopback backend with the existing Caddy
`forward_auth`, `serving/api_auth.py` and a second backend key check.
Follow the credential and quota checks in `serving/server.py`. Reuse
the raster response conventions of `serving/quality_server.py` only.
Its coverage renderer and on-demand metatiles are unrelated.

- The current gateway accepts any map-key digest across its map prefix.
  Isolate a slope-only policy at both gateway and backend before issuing a
  pilot credential. Accept only a worker-sent Authorization bearer header,
  reject query keys, and test that keys for other services fail here and
  pilot keys fail there. Keep credentials out of the extension package.
- Proposed routes under `/maps/slope/v1/` serve authenticated coverage
  metadata and `{release}/{z}/{x}/{y}.png`. Use exact allowlisted keys
  and safe paths. Metadata lists only complete fresh coverage, contract,
  generation and expiry. No open proxy, public directory or upstream
  work on miss. Authenticate before conditional, HEAD, cached, metadata,
  readiness and error responses. Only data-free preflight is keyless.
- Verify file identity before serving. Return the original PNG or an
  explicit failure. Never use a blank image, a parent or an expired
  generation for a missing tile. Use a content digest as the downstream
  validator. The shared handler defaults to a 24 h private cache lifetime.
  Override it on **both 200 and 304**. Start diagnostics with `no-store`
  and no response reuse. Disable range requests. The example Caddy filter
  still exposes XYZ paths. Test synthetic success and error logs at every
  hop for paths, keys and coordinates before accepting traffic.
- Set separate request, byte, storage, compute and global budget ceilings
  before admission. Reserve successful response bytes before sending.
  Account for header overhead and error traffic separately. Test revoked
  keys, duplicate credentials, path validation, CORS, rate limits, expiry,
  low disk, service restarts and unaffected FCC/model routes.
- The serving runbook recorded a 30 GiB disk, a shared 1 GiB e2-micro
  and public IPv4 retirement in November. Check actual free resources,
  network reachability and billing before deployment. Local DNS returned
  IPv4 and IPv6 records for the USGS host. This proves neither VPS egress
  nor IPv4-only client reachability. Do not change networking implicitly.

### 4. Exercise the real BPB path

Start with a fixture-only private XYZ source to measure authentication
and transfer overhead. A generic custom layer cannot substitute for the
built-in. The [custom client](../../src/maps/custom-overlay-client.ts)
can fall back to parent tiles on 404/410 and keeps an in-memory cache
without upstream freshness checks. The [private relay](../../src/background/custom-layer-relay.ts)
uses fetch `no-store` but also keeps completed replies in memory without a
freshness deadline. Bypass both caches and parent substitution in the
diagnostic. Qualify a dedicated optional source for the existing slope
layer through the shared [tile owner](../../src/maps/map-overlay-tiles.ts).

- Require a separate opt-in for the new recipient of viewed tile bounds,
  optional host access, a slope-only credential and a tab grant.
  Follow [private parameter boundaries](../map-layers.md#private-request-parameters).
  The worker owns the allowlisted destination, keys, freshness and bounded
  request accounting. No secrets in page or terrain messages, public URLs,
  logs, sync or backups. Address manual export of credentials explicitly.
  Update [privacy disclosures](../../PRIVACY.md) before activation.
- Keep the mirror disabled by default. Pin one release per eligible view.
  Keep other views on ordinary USGS with consent for that route. No
  speculative parallel fetch or mixing sources within a view. On mid-view
  failure preserve still-valid tiles, explain gaps and offer retry.
  Do not bypass a cooldown, permission denial or budget by silently
  switching providers. Invalidate mirrored state on expiry, source
  changes, suspension, revocation and handoff. Cancel pending work and
  reject late results. Hide and remove Leaflet tiles and MapLibre layers
  and sources before rebuilding. [setTiles retains textures](../../src/terrain/terrain-overlays.ts).
  Recheck expiry and grants before showing a resumed tab.
- Preserve four active jobs, queue bounds, 15 s deadlines, byte limits,
  cancellation, partial recovery, single transient retry and immediate
  provider cooldowns. Test the cost of worker messaging and approvals.
  If warm return requires reuse, first change the server policy to
  `private` with max-age capped by remaining release lifetime. Keep the
  browser HTTP cache bypassed. Bound worker memory and key verified bytes
  by tab, grant, source revision, release and XYZ. Check consent, host
  permission, content identity and remaining lifetime on every read.
  Purge on invalidation and test worker restarts and credential revocation.
- Keep [SlopeLayer.rightClick](../../src/maps/map-layer-inspection.ts)
  as a separate direct USGS identify call under its existing controls.
  Disclose that the clicked point still goes to USGS. Preserve numeric
  zero, unavailable readings, cancellation and cooldowns. Never turn a
  color into an angle. Label source dates and distinguish a current
  reading from earlier imagery. Preserve legend, opacity and attribution.

### 5. Prove parity and decide

1. Compare every pilot file and authenticated HTTP body with its original
   SHA-256 and all RGBA bytes. Require zero differences. Bracket comparisons
   with repeat controls to detect source changes. Block on inconclusive
   results. Test transparent edges, seams, known threshold values, no-data,
   wrapped x, integer and fractional zoom and existing overzoom. Require the
   same checks at every additional zoom and source boundary before expansion.
2. Use the [trace protocol](../map-layers.md#usgs-slope-timing) on both
   public grids. Alternate ten baseline/candidate pairs per scenario and
   browser in local HTTPS fixtures. Include the relay and metadata lookup
   in timing. Measure center, 90%, full area, requests, bytes, memory,
   cold jump, warm return, pan, reversal, expiry, failed corner and 429.
   Verify both engines, embedded and Full Screen, standalone eligibility,
   pitched terrain, real rendered pixels and installed extension grants
   in guarded hidden Chrome and Firefox. Keep unsupported surfaces direct.
   Page traces and [window fetch replay](../../test/helpers/usgs-replay.ts)
   miss worker traffic. Reconcile redacted worker and fixture server
   counters in both browsers, including retries, cancellations and 304s.
3. Qualify live separately against an authorized server. Prefilling can warm
   the very edge used for the control. Group natural misses, mixed views,
   edge hits and browser hits by edge location, Age, X-Cache, disk evidence
   and wire bytes. Never force misses or add cache busters. Without enough
   comparable cold controls (target ten per scenario and browser within
   the approved budget), leave the speedup unproven. Require at least
   20% and 100 ms median improvement to 90% on cold activation and jump.
   Hold center, warm, full and worst times within one frame or 5%, whichever
   is larger. Require zero extra failures and no extra wire tile transfers
   for equivalent scenarios, including warm returns within a valid grant.
   Report metadata and build traffic separately. Stop on any pixel,
   privacy, reliability, cost or warm-cache regression.
4. Expand only after a successful real refresh across expiry and a changed
   source drill. Roll back by disabling the optional route and revoking
   access. Retain only verified, unexpired generations. Restore direct USGS
   under its ordinary consent rules. Never roll back to stale pixels.

For larger regions, test offline processing from pinned USGS DEM downloads
only if the provider can establish the source selection, overview,
projection, units, slope kernel, halo and no-data rules. Start with one
steep area spanning a DEM boundary. Compute with neighbor cells before
cropping, then apply the pinned classification. Compare every RGBA pixel
at each zoom against contemporaneous exports, including seams and pixels
near class boundaries. Stop on unexplained differences. A passing sample
alone cannot certify other regions. The [earlier elevation tests](local-slope-shading.md#terrain-accuracy)
rejected two other elevation products. They do not decide whether a local
3DEP pipeline could match. Without equivalence evidence, keep it a
separate experimental product.
