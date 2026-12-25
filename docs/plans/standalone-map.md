# Standalone map plan

The standalone peak map's open work, in one place:

- **Part 1:** outdoor place search, covering the user experience, the data and
  ranking;
- **Part 2:** serving the place data as static files on GitHub Pages;
- **Part 3:** the shared map engine and raster basemaps;
- **Part 4:** where the map starts, from the user's time zone or location.

Completed audits are indexed by permalink in [the plans index](README.md). The
[repository follow-up ledger](follow-ups.md) holds proof gaps from completed
work; feature follow-ups stay in this plan.

## Contents

- [Decisions](#decisions)
- [Part 1: Outdoor place search](#part-1-outdoor-place-search)
  - [Find and choose a place](#find-and-choose-a-place)
  - [Data and service boundary](#data-and-service-boundary)
  - [Component handoff](#component-handoff)
  - [Acceptance before shipping](#acceptance-before-shipping)
  - [Verify the local implementation](#verify-the-local-implementation)
  - [Place search closure ledger](#place-search-closure-ledger)
- [Part 2: Static place data on GitHub Pages](#part-2-static-place-data-on-github-pages)
  - [Static delivery goal](#static-delivery-goal)
  - [Hosting facts (verified 2026-11-30)](#hosting-facts-verified-2026-11-30)
  - [Static delivery overview](#static-delivery-overview)
  - [Repository and hosting](#repository-and-hosting)
  - [Build pipeline](#build-pipeline)
  - [Normalization spec (one source of truth)](#normalization-spec-one-source-of-truth)
  - [Search keys and buckets](#search-keys-and-buckets)
  - [Integrity and signing](#integrity-and-signing)
  - [Extension client](#extension-client)
  - [Privacy and store disclosures](#privacy-and-store-disclosures)
  - [Abuse, availability and bandwidth](#abuse-availability-and-bandwidth)
  - [Static delivery phases](#static-delivery-phases)
  - [Phase 0 results (2026-11-30)](#phase-0-results-2026-11-30)
  - [Phase 2 results (2026-12-03)](#phase-2-results-2026-12-03)
  - [Static delivery verification](#static-delivery-verification)
  - [Static delivery follow-ups](#static-delivery-follow-ups)
  - [Static delivery owner decisions](#static-delivery-owner-decisions)
- [Part 3: Shared map engine and raster basemaps](#part-3-shared-map-engine-and-raster-basemaps)
  - [Engine goal](#engine-goal)
  - [Map code today](#map-code-today)
  - [Engine architecture](#engine-architecture)
  - [New raster basemaps](#new-raster-basemaps)
  - [Engine migration order](#engine-migration-order)
  - [Engine verification](#engine-verification)
  - [Engine risks](#engine-risks)
  - [Engine closure ledger](#engine-closure-ledger)
- [Part 4: Starting location](#part-4-starting-location)
  - [Starting location goal](#starting-location-goal)
  - [Starting location facts (checked 2026-12-01)](#starting-location-facts-checked-2026-12-01)
  - [Start precedence](#start-precedence)
  - [Without location: time-zone start](#without-location-time-zone-start)
  - [With location: your area](#with-location-your-area)
  - [Modules](#modules)
  - [Privacy and disclosures](#privacy-and-disclosures)
  - [Starting location phases](#starting-location-phases)
  - [Phase 0 results (2026-12-02)](#phase-0-results-2026-12-02)
  - [Starting location Phase 1 results](#starting-location-phase-1-results)
  - [Starting location Phase 2 results](#starting-location-phase-2-results)
  - [Starting location Locate results](#starting-location-locate-results)
  - [Starting location Mount Fuji results](#starting-location-mount-fuji-results)
  - [Starting location verification](#starting-location-verification)
  - [Starting location owner decisions](#starting-location-owner-decisions)

## Decisions

The owner made these on 2026-11-30.

| Topic | Decision |
| --- | --- |
| Place data delivery | Static files on GitHub Pages ([Part 2](#part-2-static-place-data-on-github-pages)), replacing the query service in Part 1 |
| Organization and repository | A free `better-peakbagger` organization, created from the owner's existing GitHub account with no new account, holding a public `places` repository served at `https://better-peakbagger.github.io/places/` |
| Integrity | Ed25519-signed manifests verified with WebCrypto. `minimum_chrome_version` rises from 128 to 137 in the phase 3 change that adds verification, so the floor rises only when it buys something |
| Privacy boundary | Accepted: GitHub sees IP addresses, the extension origin (per install in Firefox) and the start of typed words |
| Mirror | No Cloudflare mirror at launch. Revisit only if traffic or abuse appears |
| Reduced capability | Name-free area search and online typo tolerance are [follow-ups](#static-delivery-follow-ups), not launch requirements |
| New basemaps | OpenTopoMap on the standalone map ([Part 3](#part-3-shared-map-engine-and-raster-basemaps)). An EOX cloud-free satellite layer was added and then withdrawn on 2026-12-01; the owner is removing it in a separate change. Esri Satellite stays the satellite basemap |

## Part 1: Outdoor place search

The bundled-search feature branch packages the [worldwide outdoor index](../standalone-peak-markers.md#offline-place-search)
with the extension. It supersedes the delivery and consent design below on
this branch. The loopback service remains a test harness. Part 2 records
the earlier static-hosting alternative and measurements. Maps on Peakbagger
pages retain their coordinate-only control.

### Find and choose a place

The magnifier opens **Search places or coordinates** in the same toolbar
position. Type a summit name, paste coordinates, or enter a place and
region such as **Lake Serene, WA**. The panel opens before **Load map**,
so a person can choose where to start. Opening it reads the packaged summit
data in the browser. Browsing suggestions leaves the map in place. Selecting a result
moves the camera and names the selection.

- **Search as you type.** Show bundled summit matches immediately from
  the entire catalog. A summit at a distant location can rank at the top
  even when the map is zoomed out. Accept full coordinate formats through
  the existing parser, including its supported map links. A valid point
  gets a **Go to coordinates** result.
- **Keep coordinate attempts on-device.** Classify with the existing
  parser. A point, or any parser message other than **Enter latitude and
  longitude**, marks a coordinate or link attempt. So does text with two
  or more decimal numbers, grid words such as **UTM**, **MGRS** or
  **easting**, or a number of five or more digits unless it is the only
  long whole number beside a word in the name (so **Peak 13762** stays a
  name while **595000 5195000 WA** does not), or text of
  only digits, signs, marks, N/S/E/W, brackets and separators. A
  coordinate attempt shows the parser’s guidance and still matches local
  summit names, so **7110** or **13,762** can find a summit, but it never
  goes online. Everything else is a name, including **K2** and **Peak
  7110**. The generic **Enter latitude and longitude** reading never
  appears for a name.
- **Search more outdoor places.** Offer **Search online** in the results
  panel when the user enters a name and online search is off. Before
  activation, show the consent copy in [Part 2](#privacy-and-store-disclosures).
  Activation looks up the current name at once if it has a usable key
  ([Part 2](#extension-client)); otherwise it shows **Keep typing**. Consent lives in
  page memory, so a reload, a duplicated tab or a restored session asks
  again. Online hints then appear as the user types, with **Turn off** in
  the results panel. Turning it off clears online hints while the chosen
  place stays on the map. **Load map** starts the map. The search panel
  has its own activation.
- **Show why each match is different.** Use a name and a second line of
  type and locality. The locality is the smallest division the source
  verifies, then the US state’s postal abbreviation or else the country:
  **Lake · Pierce County, WA**, **Waterway · Arkansas, United States**,
  **Glacier · Haute-Savoie, France**. A record whose name, type and
  locality match another record’s gets a **near** locality from the index
  build instead, such as **Lake · near Index, WA**, so a row never
  relabels after it appears. Beyond that, show elevation, distance from
  the map center, or coordinates. Searchable aliases and local language
  names help match what the user typed.
- **Search the current area on request.** Search anywhere by default.
  **Search this area** takes a snapshot of the current bounds. Show
  the active scope, offer **Search anywhere** to clear it, and take
  new bounds only when the user explicitly updates the scoped search.
  Offer area search when the map has a usable viewport. A distant
  exact match remains reachable by name. A bare category such as
  **Lakes** can suggest the area action or a locality qualifier.

![Desktop search dropdown over the map with two Lake Serene results distinguished by locality.](evidence/outdoor-place-search/desktop.png)

At narrow widths the same controls open as one sheet. The summit rail or
point inspector yields space while the sheet is open. **Done** beside the
field dismisses the sheet and restores the previous surface and the
Search button. The clear action inside the field clears the query.
Selecting a result opens its summary. **Back to results** restores the
query, scope, highlighted option, and reading position.

![Narrow dark search sheet with White River matches in different regions and the map visible above it.](evidence/outdoor-place-search/narrow.png)

The mocks use illustrative terrain, ordering and labels. Both Lake Serene
lakes lie in Snohomish County, so the build gives them **near** labels;
the mock’s towns come from the pages below, and the Lake Serene acceptance
case checks what the build actually produces. The White River rows show
the county and state form, and the state and country form for a record
without a county.
[Washington DNR near Index](https://wa100.dnr.wa.gov/north-cascades/mount-index) ·
[Snohomish County near Lynnwood](https://snohomishcountywa.gov/5388/Serene)

#### What a selection opens

| Result | Map action and content |
| --- | --- |
| Bundled summit or confirmed Peakbagger ID | Center the summit at the dot threshold (MapLibre zoom 11) or closer, select its ring, and use the summit rail and applicable planning cards. |
| Mountain or pass | Center a named point and open a place summary. A mountain with an exact validated Peakbagger link can use the summit experience. Otherwise the camera opens at the dot threshold, and once the dots settle the summary can offer the summit card of the one summit dot, bundled or live, with the same normalized name within 250 m. Reserve that row’s space while dots load. Several matches, none, or a failed live lookup leave a place summary. |
| Lake, reservoir, or glacier | Center the representative point and show the name, type, and region. Label the point **Mapped location**. Fit the feature only when verified bounds are available. |
| River or creek | Center the mapped point. A known mouth, crossing, or reach can be named when the source identifies it. A waterway whose indexed point lies outside the selected area can be absent from **Search this area**, even if its course crosses the viewport. |
| Coordinates | Use the existing pin and point readout. |

For an ordinary place, the summary uses the name, category, location,
source and, where enabled, **Forecast here**. Users can right-click or
inspect a point for existing layer readings. A named result selects a
place with a dedicated map action, preserving the prior 2D or 3D mode.
Choosing a named place can set the starting location before WebGL loads.
When graphics are unavailable, the search results, coordinates and
applicable details remain accessible. Points beyond the Web Mercator
latitude limit keep a details-only result with coordinates and a clear
coverage message. Search owns the selected place marker by stable ID. It
stays drawn when a fresh viewport or the 400-dot cap drops that ID from
ordinary dots, and when the view zooms out below the dot threshold. A
summit opened from **Peaks in view** keeps the same ring and label.

Represent a feature’s actual extent only from a later verified geometry
source matched by a stable identifier. Representative coordinates can
be far from an expected trailhead, shoreline or upstream reach. For
example, GNIS uses the mouth as the primary coordinate for streams it
records. [GNIS feature coordinates](https://www.usgs.gov/us-board-on-geographic-names/what-geographic-names-information-system-gnis)

#### Keyboard, focus and feedback

Use an editable combobox with manual selection, a listbox and stable
option IDs. Keep focus in the field while Arrow keys change the active
option. Enter selects that option. With no active option, Enter opens a
valid coordinate, or selects the first result when it is the only exact
name match among the rows shown. Otherwise it makes the first result
active without moving the map, so a second Enter confirms. With online search on, Enter also
sends a one- or two-character name that autocomplete skips. Enter never
starts online search; **Search online** is its only activation. The
first Escape closes the list and keeps focus in the field. The second
closes the panel and returns focus to the magnifier.
Preserve native editing keys
and wait for input method composition to finish before querying.
Touch targets are at least 44 CSS pixels high. The list can scroll at
enlarged text sizes. [WAI combobox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/)

Keep the field and scope action anchored when pending, empty, or
unavailable. Use one status announcement such as **Searching for more
places…**, **No matches in this area**, or **Online search unavailable**.
Only a completed query with zero applicable results reports no matches.
When online search is not offered, a name that matches no bundled summit shows
**No matching summits. Coordinates also work.**
A remote error or retry preserves local suggestions and any current map
selection. Once keyboard navigation begins, remote results append
without moving the active result or its preceding rows. Clearing or
changing the query, switching scope, turning off online search, or
closing the panel cancels the previous request and invalidates its reply.

### Data and service boundary

Start with the packaged Wikidata-linked summits and a project-owned
worldwide GeoNames search index. Use the downloadable extracts and
alternate-name records so the index can be tested, versioned and rolled
back with its source date. GeoNames publishes hundreds of thousands of
lake records and nearly a million ordinary stream records. Build the
worldwide index in the data pipeline ([Part 2](#build-pipeline)) and keep the
base extension download small. Optional regional offline downloads are
measured below and designed in Part 2. [GeoNames extract format and CC BY 4.0](https://download.geonames.org/export/dump/readme.txt) · [GeoNames feature counts](https://www.geonames.org/statistics/total.html)

| Search family | Initial GeoNames classes |
| --- | --- |
| Mountain and summit | Mountain, peak and volcano, including `T.MT`, `T.PK` and `T.VLC`. Volcano is required: GeoNames files Mount Fuji as `T.VLC`, and phase 0 missed 富士山 without it |
| Mountain pass | Pass, gap and saddle, including `T.PASS`, `T.GAP` and `T.SDL` |
| Lake and reservoir | Lake, named lake group and reservoir, including `H.LK`, `H.LKS` and `H.RSV` |
| Glacier | `H.GLCR` |
| River and creek | Named stream and intermittent stream, including `H.STM` and `H.STMI` |
| Other outdoor places | Add waterfalls (`H.FLLS`) first. Verify demand and coverage before expanding to trailheads and parks. |

Keep official feature names intact. GeoNames groups rivers and creeks
under stream codes. Present the full name and use **Waterway** when
the record supplies no narrower type. Match both river and creek
qualifiers against that family. Show a more specific type when the
source supports it. Words that are part of a name, such as **Glacier**
in **Glacier Peak**, remain in the name match. [GeoNames feature codes](https://www.geonames.org/export/codes.html)

The index records source ID, display name, aliases, category, country,
administrative locality, representative point, source date, and verified
geometry references when available. When two records share a normalized
name, type and locality, the build gives each a **near** locality: the
nearest current populated place (`P.PPL`, `PPLA`–`PPLA4`, `PPLC` or
`PPLL`) within 10 km in the same smallest division, with its parent, as
in **near Index, WA**. Historic, abandoned and section codes never qualify.
Use current preferred names for display. Historic names can match as
aliases with the current label shown. Render attributions with place
details and identify the snapshot used.

The Wikidata build also produces English and localized summit aliases and
region metadata. Package them as a separate, size-capped search file that
loads when search opens and carries the same snapshot date as the marker
catalog. The catalog then stays small for dot painting; it is 669 KB
today, under its 2 MB read cap.

A GeoNames mountain can use a Peakbagger summit card when a verified
crosswalk supplies the ID. The same Wikidata item can carry the
GeoNames ID and the Peakbagger mountain ID. Validate one-to-one and
type-consistent mappings during the build. Treat all other search
results as their own source identities. [GeoNames ID on Wikidata](https://www.wikidata.org/wiki/Property:P1566) · [Peakbagger ID on Wikidata](https://www.wikidata.org/wiki/Property:P3109)

#### Index and ranking

The loopback harness uses exact normalized keys and a SQLite FTS5 prefix
index for name candidates. The static design replaces these with prefix
buckets and the shared normalization spec in [Part 2](#normalization-spec-one-source-of-truth).
Normalize Unicode, case, punctuation, common abbreviations
such as **Mt** / **Mount**, and an accent-folded match key while retaining
the original spelling. Use an indexed trigram lookup for likely typos on longer tokens, then
rerank a bounded candidate set by edit distance. That candidate lookup makes a typo such as **Rainer** reachable
even when the prefix index finds nothing. The local summit index uses the
same normalization. Canonical summit names become searchable as soon as
the catalog loads; aliases and localities replace that index when their
separate file arrives, and a failed read retries the next time search
opens. Build it on the page’s main thread; the catalog holds
9,361 summits and is capped at 20,000. Move it to a Web Worker only if the
cold build of catalog and aliases blocks input for more than 50 ms, or
hints miss their 50 ms target. [SQLite FTS5](https://www.sqlite.org/fts5.html)

Apply a confidently parsed locality or explicit type/scope before
capping candidates. Rank exact canonical and exact alias matches first,
then ordered prefix matches of the canonical name, then alias-only
prefixes and plausible typos. Use the current
view as a soft preference for comparable matches after typed locality,
name and type. The starting Rainier view carries no preference until
the user moves or chooses a place. Higher summits, then stable source
IDs, break score ties.
The client preserves the highlighted option when new results arrive.
Across the date line, use wrapped longitudes for bounds, distance and
camera travel.

#### Requests, rollout and privacy

[Part 2](#extension-client) defines transport, integrity, caching, privacy and
failure handling for the static files. These client rules still apply:

- **Timing.** Debounce online lookups by about 250 ms, keep one active lookup,
  and let a later response never replace a newer query or selection.
- **Results.** Cap a query at 96 characters and 12 shown results.
- **What never goes online.** Link and coordinate attempts.
- **Ranking.** Default view ranking happens locally.
- **Truncation.** When a lookup is truncated, offer **Search this area** and a
  typed locality instead of presenting the partial set as complete.
- **Rendering.** Validate every field, render labels as plain text and build
  source links from validated IDs.
- **Map requests.** Selecting a place can move the map and cause the usual,
  already-authorized viewport requests.
- **Release gate.** Public activation needs the owner's sign-off, the privacy
  and store disclosures in Part 2, and the measured costs and quotas.
- **Offline fallback.** A cold local summit search and coordinate paste keep
  working when online data is unavailable.
- **Public geocoders.** Keep them out of the autocomplete path: the public
  Nominatim service excludes client-side autocomplete in its usage policy.
  [OpenStreetMap Foundation usage policy](https://operations.osmfoundation.org/policies/nominatim/)

The current loopback client POSTs to a fixed `/v1/place-search` path. It
remains only as the local verification harness described below until Part 2's
phase 3 replaces it.

#### Serverless delivery (measured 2026-11-30)

The same index can be delivered without a query service. A static build of
files is enough, served from any HTTPS host that sends
`Access-Control-Allow-Origin: *` and long-lived cache headers.

**Measurement method.**

- Source: the 2026-11-30 GeoNames extracts. `allCountries.zip` is 423 MB and
  `alternateNamesV2.zip` is 205 MB.
- Records: the feature classes above with hills excluded, which gives
  2,213,713 places.
- Aliases: 975,738 distinct alias names. Link, postal and code pseudo-languages
  are excluded, as is any alias that normalizes to its place's own name.
- Encoding: each tier is sorted by normalized name and compressed with Brotli
  (quality 11). Display names are front-coded. Coordinates are 24-bit fixed
  point. The type is one byte. The locality is an index into a shared table of
  27,743 country/admin1/admin2 entries, which is 163 KB.
- Not measured: **near** labels, typo candidates, and transfer latency from a
  real host.

| Tier | Records | Packed, without aliases | Packed, with aliases | JSON lines + Brotli |
| --- | --- | --- | --- | --- |
| Summits and passes | 531,805 | 7.7 MB | 9.9 MB | 9.3 MB |
| Glaciers and waterfalls | 16,332 | 0.23 MB | 0.28 MB | 0.28 MB |
| Lakes and reservoirs | 411,768 | 4.8 MB | 5.6 MB | 6.1 MB |
| Streams | 1,253,808 | 14.8 MB | 17.9 MB | 18.4 MB |
| All | 2,213,713 | 27.5 MB | 33.8 MB | 34.1 MB |

What the measurements show:

- **About 12–15 bytes per place is the realistic floor.** Coordinates
  dominate. Summits, passes, glaciers and waterfalls, with names and
  coordinates only, take 1.7 MB of names and 2.8 MB of coordinates at about
  11 m precision.
- **The custom binary layout barely beats Brotli-compressed JSON.**
- **Sorting by a Hilbert curve does not help.** Delta-coded coordinates drop to
  1.5 MB, but names grow to 2.3 MB and the name-order index adds 1.2 MB.
- **Deflate is about 12% larger than Brotli.** That applies to anything
  bundled in the extension ZIP.
- **Context:** the whole extension package is 12.7 MB zipped today. Bundling
  the summit tier would add 60–80%, and all tiers would roughly triple it.

**First shard measurement (superseded).** On the same date, a first layout
listed every word under its first three characters as its own file: 65,364
files, 68 MB. Part 2 replaces it with capped buckets, split keys and compound
continuations, measured in [Phase 0](#phase-0-results-2026-11-30).

**Accepted delivery.** The owner accepted static delivery on 2026-11-30.
[Part 2](#part-2-static-place-data-on-github-pages) is the design, and it
supersedes any shard, privacy, builder or offline-size detail stated here.

### Component handoff

The reusable Svelte `PlaceSearch` combobox owns the input, result list,
scope controls, and status. It replaces `CoordinateSearch` on the
standalone page; Peakbagger-page maps keep `CoordinateSearch`. Reuse the
toolbar placement and the existing coordinate parser. The data
controller owns input classification, normalized queries, online
consent, cancelable requests, merges and ranking. It loads the packaged
summit data on first open, separately from **Load map**. The standalone
map has a separate catalog-ID action for named results, independent of
membership in the settled viewport. Selection can set the starting point
before the renderer is ready, and
opens a named place without starting point inspection or auto-fetching
additional cards. [Place search](../../src/maps/standalone/PlaceSearch.svelte) ·
[Standalone page controller](../../src/maps/standalone/peak-map-page.ts)

### Acceptance before shipping

- Check landmark, obscure, duplicate, and distant exact queries for
  summits, passes, lakes and reservoirs, glaciers, rivers and creeks,
  and waterfalls. Include regions and scripts from
  Africa, North and South America, Europe, Asia and Oceania. Include **Chinook
  Pass**, **Emmons Glacier**, **Carbon River**, **Fryingpan Creek**, **Lake
  Serene**, **K2**, and results that share an identical name inside one
  county. Confirm data and spelling from the source when curating fixtures.
- Test locale-sensitive aliases, accents, first-character and internal
  misspellings, region qualifiers, area searches across the date line,
  and cold search without WebGL. Confirm a selection moves to the
  intended record, with the map and card appropriate to its type.
- Measure ranking on a curated corpus. Initial targets are at least
  95% of supported unambiguous names in the top five, local hints within
  50 ms at p95 after indexing, and online hints within 600 ms at p95
  including debounce on a defined representative connection. Record
  coverage misses separately from ranking misses and measure the
  generated index and deployed request cost.
- Verify keyboard, IME, touch, screen-reader announcements and browser
  zoom in Chrome and Firefox. Run slow, offline, zero-result, rate-limit,
  and out-of-order response cases. Compare the field, active option,
  action and scroll position through each transition. Verify the exact
  outbound request after consent, after scope changes, and after consent
  is turned off. Confirm that nothing is sent before **Search online**,
  that links and coordinate attempts never leave the device, and that
  the built manifest gains no permission.

### Verify the local implementation

Run the [standalone map verifier](../development.md) with no endpoint to
exercise packaged search and the masked network cases. The sibling server's
`serving/PLACE-SEARCH.md` describes how to build a fixture index and start
its loopback service with a disposable TLS certificate. Set
`BPB_PLACE_SEARCH_FIXTURE_URL` to that service's printed HTTPS URL and run
the following from the extension repo to test the complete request path.

~~~sh
node scripts/verify-standalone-map.mts --case 'outdoor search queries the GeoNames loopback service'
~~~

The verifier configures only its served fixture page and grants loopback
access in a disposable browser context. The packaged map's endpoint meta tag
stays empty. The HTTPS fixture returned both Lake Serene entries, Chinook
Pass, Emmons Glacier, Carbon River, and Fryingpan Creek in hidden Chrome
and Firefox at 1280×800.

### Place search closure ledger

| Status | Evidence |
| --- | --- |
| Fixed and verified | Closed-tab marker recovery, compass cancellation and Wikidata provenance. The bundled search covers catalog aliases, postal qualifiers, coordinates and wrapped bounds. Focused client and service tests cover consent, response order, bounded reads, duplicate names, cutoff order, typed results and snapshot rollback. Hidden hardware browser fixtures cover cold search, persistent selection, retry layout and consent at 1280×800 and 390×790, including 200% text on the narrow layout. |
| Intentionally not changed | Native Peakbagger-page search, trailhead and park expansion, and verified feature geometry. The public hostname, API-key gate and edge-log items are superseded by Part 2's static delivery. |
| Changed but not fully proven | The implementation and fixture data do not establish worldwide coverage, production ranking or latency, live deployment cost, public edge privacy, store disclosures, native IME or screen-reader behavior. Full-index size is measured (2026-11-30, above). Transfer latency from GitHub Pages is a Part 2 phase 0 item. |

## Part 2: Static place data on GitHub Pages

Status: design reviewed 2026-11-30 (approve with changes; incorporated) and
accepted by the owner (see [Decisions](#decisions)). Phase 0 measurements gate
the file format. This replaces the query service described in
[Part 1](#requests-rollout-and-privacy). Sizes come from the
[serverless delivery measurements](#serverless-delivery-measured-2026-11-30).

### Static delivery goal

The standalone map searches about 2.2 million GeoNames outdoor places
worldwide:

- no server process and no API key;
- no per-query cost, and no billing exposure for the owner;
- the extension package stays close to its current size.

### Hosting facts (verified 2026-11-30)

**GitHub Pages responses.**

- Responses send `Access-Control-Allow-Origin: *`, including 404s. They send no
  `Access-Control-Expose-Headers`, so `Retry-After` cannot be read
  cross-origin.
- Whether a Pages 429 carries the CORS header at all is unverified. The client
  must treat an opaque network failure as a possible 429.
- Successful responses carry a fixed `Cache-Control: max-age=600`, which the
  owner cannot change. Text types are gzipped on the wire.
- A pre-gzipped `.bin.gz` is expected to arrive without `Content-Encoding`;
  verify in phase 0. The client then decodes it with
  `DecompressionStream('gzip')`, which both browsers' minimum versions support.

**Limits.**

- A 1 GB published site, a soft 100 GB/month of bandwidth and a 10-minute
  deploy timeout, with 429 on rate limiting
  ([Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)).
- Serving public data is allowed. GitHub's Acceptable Use Policy lets it
  throttle file hosting or suspend the account for excessive bandwidth.
- The Pages artifact must be a tar under 10 GB, with 1 GB recommended and no
  symlinks
  ([upload-pages-artifact](https://github.com/actions/upload-pages-artifact)).
- No file-count limit is documented.

**Release assets.** Each asset must be under 2 GiB, with up to 1,000 per
release and no total size or bandwidth cap
([releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)).
Release downloads send no CORS header.

**Deferred mirror: Cloudflare Pages on `*.pages.dev`.** It needs a free
account with no card. It allows 20,000 files and 25 MiB per file, and a
`_headers` file can set `immutable` and expose headers
([limits](https://developers.cloudflare.com/pages/platform/limits/)). It is not
used at launch.

### Static delivery overview

```text
GeoNames + Wikidata ──(monthly Action, data repo in a separate free GitHub org)──► builder
   builder ──► Release places-<version>.tar  (archive, rollback, offline packs)
   deploy  ──► GitHub Pages: manifest.json + manifest.sig + v/<version>/…   (search files)
extension ── Search online ──► manifest (+sig) → dir → bucket   (verified, ranked locally)
          ── Download place data ──► Release pack (optional host permission)
```

### Repository and hosting

**The data repository.**

- The public repository `better-peakbagger/places`, in a separate free GitHub
  organization. The intent is that an Acceptable Use Policy bandwidth action on
  the organization leaves `wilmtang` untouched, since that account hosts the
  extension and the Firefox gecko ID domain. That is unverified: the
  organization is created from the owner's account.
- It holds the builder, the normalization spec and its golden vectors, the
  coverage policy, the workflows and the attribution README.
- No data lives in Git history.
- The builder moves out of `map-server/serving/`, so one owner owns one
  artifact. `map-server` keeps its tile work.

**Releases are the archive.** Each build publishes:

- the search files;
- the offline packs (each under 2 GiB);
- the checksums;
- the unsigned manifest.

**Pages serves search files only:**

- the current version;
- the previous version, for clients still holding an older manifest;
- `manifest.json` and `manifest.sig`.

Packs are not on Pages. A few thousand pack downloads would otherwise use up
the soft 100 GB bandwidth limit.

**Mirror.** None at launch. If one is ever added, it serves the same bytes,
and the signature makes it safe to trust.

### Build pipeline

1. **Fetch.** Download the dated GeoNames files and record their SHA-256
   hashes. Export the Wikidata crosswalk.
2. **Normalize.** Use the shared spec described below. Builder and client run
   the same golden vectors, so they cannot drift.
3. **Write the outputs:**
   - **Name buckets** with Merkle proofs, the directory, and the generic-word
     list;
   - **Offline packs** per region and tier.
4. **Gate.** Every client size limit, with a 20% margin: manifest, directory,
   bucket and decompressed size. Also the population self-retrieval rate
   (below), coverage minimums, required IDs, and the curated acceptance
   queries must pass. The queries run through a **shared decoder contract**:
   the TypeScript decoder itself, run with Node in CI, so the gate tests the
   code that ships.
5. **Publish** a Release with the unsigned manifest.
6. **Sign.** The owner signs offline:
   `bpb-places sign manifest.json --key <path>` writes `manifest.sig`.
7. **Deploy.** Upload `manifest.sig` to the Release, run the deploy workflow,
   and Pages serves the signed pair.

A **rollback** is a new manifest with a higher `serial` that points at an
older version. It needs a signature like any other publish.

### Normalization spec (one source of truth)

Phase 0 checks found that today's Python and TypeScript normalizers already
differ:

- Devanagari and Thai vowel signs split one word in two;
- ß becomes `ss` on one side only;
- astral Han characters slice differently in UTF-16;
- Persian ی/ي and ک/ك are not folded on either side.

The shared spec fixes all of these:

- **One data file.** `src/maps/place-normalization.json` (version 2) holds
  every rule below. The extension (`src/maps/place-normalize.ts`) and the
  builder (`place_normalize.py`, beside a copy of the file) both read it.
- **Steps, in this order:**
  1. **Raw text:**
     - delete thousands separators (`,` `.` `٬`, the no-break spaces) between
       two digits;
     - delete the apostrophe-like letters and marks: ' ‘ ’ ʻ ʼ ` ´, the
       transliteration ʿ ʾ ʹ ʺ, the Hebrew geresh, and the Arabic tatweel;
     - fold Persian ۀ to ه.
  2. NFKD.
  3. Remove combining marks whose base is Latin, Greek or Cyrillic (including
     the extended ranges), and all Arabic and Hebrew vowel and hamza marks.
     Other marks stay with their letter.
  4. Lowercase, then apply the fold tables:
     - **Latin:** ß→ss, ø→o, ł→l, æ→ae, œ→oe, ð→d, þ→th, ı→i, đ→d, ħ→h, ŧ→t;
     - **Greek:** ς→σ, so uppercase prefixes match;
     - **Arabic:** ي/ى→ی, ك→ک, ة→ه, ٱ→ا, ہ→ه.
  5. NFC, so Hangul syllables and kana voicing recompose.
  6. **Per code point:**
     - delete the step 1 letters again;
     - delete format characters (zero-width joiner, BOM, soft hyphen), except
       the Persian zero-width non-joiner, which splits;
     - split on Unicode categories Z, P, S and Cc;
     - fold decimal digits in every script to ASCII.
  7. **Abbreviations, by mode:**
     - `name` (data side) expands `mt`→`mount`, `mtn`→`mountain`,
       `mte`→`monte`, `st`→`saint` and `ste`→`sainte`;
     - `query` expands every word except the last one while it is still being
       typed, so "Cr" is not yet "creek";
     - `locality` expands nothing, so ", MT" stays Montana.

  `pk`, `lk`, `cr` and `ft` are query synonyms only. A client may try them
  beside the literal word, but normalization never replaces it; in GeoNames
  they are mostly romanizations and feet.
- **Deliberate choices:**
  - Cyrillic diacritics fold (й→и, ё→е, ї→і, ў→у), which favors recall when
    people type on another layout.
  - Hebrew final forms and the Devanagari nukta are kept.
- **Unspaced scripts:** `unspacedRanges` in the spec (Thai, Lao, Myanmar,
  Khmer, kana, Han) get position keys. These keys start only at characters
  that are not combining marks.
- **Index identity:** a builder snapshot records the spec's SHA-256. The query
  service refuses an index built under other rules, so it is rebuilt rather
  than silently missing queries. The signed manifest will carry the same hash
  (phase 3).
- **Client typing rules, for phase 3:**
  - drop a trailing incomplete Hangul syllable or jamo before a lookup;
  - consider a script-aware online threshold, because three Han or Hangul code
    points carry two to three times the information of three Latin letters.
- **Builder runtime:** Python 3.14 or later (Unicode 16). Unicode version skew
  between Python and browsers affects only code points newer than any GeoNames
  name today. A per-code-point digest check remains a follow-up.
- **Keys:** the first three **code points** of a word, or the whole word if it
  is shorter. Keys sort by **UTF-8 bytes** everywhere.
- **Golden vectors:** `test/fixtures/place-search/normalization-vectors.json`
  holds 315 cases, checked into both repositories:
  - 75 hand-written cases, covering each rule, mode and script choice;
  - 240 corpus names from GeoNames outdoor features and their alternate names,
    stratified by script and country;
  - position keys for unspaced words.

  The vectors record the spec's SHA-256, so a stale copy of either file fails
  both test suites. The builder's tool `serving/normalization_vectors.py`
  regenerates them. It refuses to write a file whose hand-written expectations
  disagree. The corpus expectations come from the implementation, so they guard
  against drift, not correctness. The extension tests also pin the search
  model's use of the shared rules and the ", MT" and half-typed "Cr"/"St"
  regressions.

### Search keys and buckets

**Index keys** (build side):

- Every word of every searchable name and alias produces a key, unless the
  word is generic. Two-code-point words (`si`, `k2`, `黄山`) produce
  exact-word keys, which never split. An oversized two-code-point key keeps
  its top-ranked rows and is flagged truncated in the directory.
- **Unspaced scripts** (Han, Kana, Thai): each name also keys at every
  code-point position. Unspaced names have no word boundaries, so this is how
  a later run of characters can be found. In phase 0's first pass this raised
  duplication from 1.48 to 1.63 references per searchable name.
- **Generic words** are frequency-derived per build, such as "lake", "creek",
  "rio", "san" and "کوه". The list ships in the versioned directory. A name
  made only of generic words keys by its first word.

**Buckets.**

- Adjacent keys merge into buckets of at most 32 KB gzipped.
- A key over the cap splits recursively on further characters (such as
  `san` → `sant` → `santa`, …). A row follows **every** string that
  produced the key: each distinctive word starting with it, or each unspaced
  position where it occurs.
- **Compound continuation.** When a split key equals a whole word (such as
  `bear` or `peak`), rows whose word ends there continue as that word, a
  space, and each other word of the name, generic words included: `bear l…`,
  `bear la…`. These continuations split like any key.
- **Locality continuation.** A full name that still overflows continues with
  the place's country and admin1 code (`green lake|us.wa`). This also applies
  to a single-word name with no other word. The client maps a typed qualifier
  (", WA", ", Brazil") to codes using a bundled 32 KB table. It applies the
  qualifier only after every typed word is used, so **Bear Lake, UT** and
  **Rio Negro, Brazil** reach their own buckets.
- **Heads.** A head previews the most important rows of a split key for a
  query that stops there. It is capped and flagged truncated.
- Each split key also gets a **head bucket** with the names that end exactly
  there. It is capped by **importance**:
  1. more GeoNames alternate names, a notability proxy that applies to every
     class;
  2. canonical name before alias;
  3. higher summit elevation;
  4. source ID.

  The same order ranks exact matches in results. Phase 0 showed that
  canonical-first ranking buried Italy's Lake Como under US ponds of the same
  name.

  A capped head is flagged truncated.

**Directory** (`dir.bin.gz`, one per version):

- the generic-word list;
- each bucket's first key, byte size and truncated flag;
- the set of split keys, so the client knows when to descend.

A key absent from the split set resolves to the bucket whose range holds it.
That bucket is complete, so finding no rows there means no online match.

Phase 0 measured the binary, front-coded directory, with the split set and
truncated flags, at 31.5 KB gzipped for 6,446 buckets. The phase 2 builder
stores each bucket's size and truncated flag in one byte, which brings it to
about 24 KB for 7,249 buckets, under the 32 KB gate. The client limit is 40 KB.

**Bucket file** (`b/<n>.bin.gz`), columnar, per row:

- the searchable name;
- the canonical display name inline (aliases need it);
- type;
- coordinates (24-bit fixed point);
- summit elevation;
- the GeoNames ID and any validated Peakbagger ID;
- the **near** label;
- **per-bucket locality strings**: country name and code, admin1 with its US
  postal code, and admin2. These are deduplicated within the bucket, which
  removes the global 163 KB+ locality table from the cold path.

Each bucket ends with its **Merkle proof**: about 13 sibling hashes, roughly
420 bytes.

### Integrity and signing

**Signature.**

- `manifest.sig` is a detached Ed25519 signature over the **exact bytes** of
  `manifest.json`, so no canonicalization is involved.
- The extension pins **two public keys**, a primary and an offline backup, and
  the manifest names its signer with `keyId`.
- Verification uses WebCrypto Ed25519, which shipped in Chrome 137 and
  Firefox 129.
  - The phase 3 change that adds verification raises
    `minimum_chrome_version` from 128 to 137. Every place that pins 128
    moves together:
    - `manifest.json` and `test/project/manifest-capture.test.mts`;
    - the `chrome128` build target in `scripts/vite-build.mts`;
    - `scripts/browser-tests.mts`;
    - the Chrome 128 smoke job in `.github/workflows/test.yml`;
    - `.github/workflows/release.yml`;
    - `test/project/release.test.mts` and
      `test/project/release-rehearsal.test.mts`;
    - `scripts/release-preflight.mts`;
    - `docs/development.md` and `docs/releasing.md`.

    Users on Chrome 128–136 stop receiving updates at that release.
  - Firefox's existing minimum already qualifies.
  - No verifier library is bundled.

**Manifest fields** (the data repository's `FORMAT.md` is the exact
specification):

- `format`, `version`, `serial` (monotonic);
- `keyId`, `created`, `notAfter` (365 days after `created`), `source`;
- `normalization`, the spec's SHA-256;
- the bucket path, count, Merkle depth and `merkleRoot`;
- the directory's path, size and SHA-256;
- the path, size and SHA-256 of `packs.json`, the offline pack listing. The
  listing is a separate file because 21 pack entries would not fit the 2 KB
  manifest limit;
- `retired`;
- attribution.

**Anti-replay.** The extension stores the highest accepted `serial` in
`storage.local` and rejects lower ones. A rollback is a new serial.

**Verification failures.**

- A signature, hash or proof mismatch, or an expired `notAfter`, makes the
  dataset **unavailable**: online search is off for the page and the backoff
  applies. Bundled search continues.
- A missed signing cannot silently break search sooner than about 12 months.

**Defense in depth.** Decoders bound every count, length, coordinate and the
decompressed size. They use a bounded **binary** reader, which the repo needs
alongside `readBoundedResponseText`. Names render only as text.

**Why sign at all.** Signing protects installed versions if the `github.io`
origin changes hands: an account rename, deletion or takeover. A simpler
alternative needs no crypto: pin the data root in each extension build, so
data refreshes follow releases, and let the unsigned manifest only switch
search *off*. The owner chose signing (see [Decisions](#decisions)).

### Extension client

**Configuration.** The base origin, `https://better-peakbagger.github.io/places/`,
and the pinned keys are build-time constants. They replace `validSearchEndpoint`'s
fixed `/v1/place-search` path with a base-origin validator. Empty origins mean
online search is off.

**Activation and prefetch.**

- **Search online** is still the only activation.
- The click immediately fetches `manifest.json` + `manifest.sig`, verifies
  them, then fetches the directory, then the bucket. That is three serial
  round trips plus verification, and the 600 ms p95 target must cover the
  whole chain.
- The manifest is fetched once per activation, not on a timer, so no periodic
  request reveals that a map tab is open.

**Choosing a key** for the current query:

1. Normalize the query and split it into words.
2. Ignore the word under the cursor if it is a prefix of a generic word
   (`lak`, `cre`) and another usable word exists.
3. Candidates are:
   - complete words of two or more code points, as exact-word keys;
   - words of three or more code points, as prefix keys.

   If the query is generic-only, key by its first word, matching the build.
4. **Resolve** each candidate to its deepest directory key. Follow split keys
   with the word's further characters.
   - A word that ends at a split key gets that key's head bucket, which is
     truncated.
   - A word that ends at a split key continues with each other typed word as a
     compound key. Once every typed word is used, a typed locality
     continues it. Otherwise it uses the head bucket, which may be truncated.
   - A key outside the split set uses the bucket whose range holds it. That
     bucket is complete, so finding no rows means no online match.
5. Prefer candidates that resolve to a **complete** bucket, and pick the
   smallest of those. A truncated head bucket is used only when no complete
   one exists. Phase 0 showed that a plain "smallest bucket" rule picks
   truncated heads of common words, such as **Pea**k or **Fal**ls, and misses
   the place.
6. If no candidate exists, show **Keep typing to search online places** and
   offer **Search this area** where it applies. Online autocomplete starts
   when a usable key exists; a fixed character count no longer applies. A
   truncated bucket with no matching row also shows **Keep typing**, not
   **More matches found**. Enter can look up a complete one- or two-character name with an
   exact-word key.

**Fetching and ranking.**

- Fetch the bucket and verify its proof.
- Decode, then filter locally by every typed word, a locality qualifier
  (country name or code, US postal code, admin names), type, and frozen area
  bounds.
- Rank with `rankPlaces` and merge with bundled summits by Peakbagger ID,
  keeping the frozen active option.
- More than 12 matching rows, or a `truncated` head bucket, sets
  **More matches found**.

**Request profile.**

- Steady state: no requests while typing within one key, about one per new
  distinctive word.
- Cold start: manifest → directory → bucket. Phase 0 measures this against the
  600 ms p95 target.

**Caching and privacy.**

- Decoded buckets live only in page memory, bounded at 32 entries and 4 MB,
  alongside the browser's ten-minute HTTP cache. Both clear on **Turn off**
  and when the page closes, matching the current privacy contract.
- Requests use `credentials: 'omit'` and `referrerPolicy: 'no-referrer'`, and
  drop today's `cache: 'no-store'`.

**Failures and backoff.**

- These all count as failures:
  - 429, 5xx and network or CORS errors;
  - a 404 manifest;
  - verification failures.
- Each one advances the shared `storage.session` backoff across map tabs
  (`createPlaceSearchQuota`): 60 s, then 5 min, then 30 min, reset by a
  success. `Retry-After` is never read.
- A 404 manifest means unavailable, never retired.
- `retired: true` or an unknown `format` turns online search off for the
  page. Pages cannot send 410, so the manifest flag replaces it.

**Limits.**

- Size: 2 KB for the manifest and its signature; 40 KB compressed for the
  directory; 40 KB compressed per bucket; 512 KB decompressed for any file.
- Time: a 3-second total deadline per lookup.
- Concurrency: at most two requests in flight.

**Code changes.**

- `requestPlaces` changes from POST to a GET of files.
- `isCatalogDate` gives way to a version format `YYYY-MM-DD.N`.
- `schedule()` waits for key availability instead of a whole-query
  three-character threshold.
- The 120 s, 24-entry cache becomes the bucket cache.
- The consent string in `PlaceSearch.svelte` changes.
- The HTTP 410 branch in `place-search-online.ts` is removed. `retired` keeps
  today's behavior of clearing consent, from `place-search.ts`.
- The `PRIVACY.md` sections are rewritten.

**Offline packs.**

- **Download place data** lists regions, tiers and sizes from the manifest.
  Packs are gzip, so about 12% larger than the Brotli measurements; about
  38 MB worldwide.
- Downloading requests an optional host permission for the data repository's
  Release URLs (`github.com/<org>/<repo>/releases/download/*` and its asset
  redirect host), then fetches and verifies against the signed manifest.
- Packs are stored in IndexedDB, with `navigator.storage.persist()` requested.
  `unlimitedStorage` is not needed.
- Once installed, search reads packs first and contacts no host for those
  regions.
- A newer serial offers an update; nothing updates silently. **Remove place
  data** deletes the packs.

### Privacy and store disclosures

**Consent copy:** "Looks up places on GitHub. GitHub sees your IP address and
the start of words you type."

**GitHub receives:**

- the IP address;
- the extension origin. Firefox's per-install `moz-extension://<uuid>` lets
  GitHub link one installation's requests over time. The owner cannot disable
  GitHub's logging, so the query-service design's promise not to log Origin
  no longer holds. `PRIVACY.md` must say so and cite GitHub's privacy
  statement;
- the bucket path. It reveals a key range, and more for short names, unspaced
  names, split keys and multi-word queries; for those, the whole query can
  effectively be visible.

GitHub never receives map bounds, cookies or a referrer.

**Store declarations.**

- **Firefox:** add `searchTerms` to `data_collection_permissions` as an
  optional permission requested at **Search online**. Today the manifest
  declares only `locationInfo`, and the manifest test pins that.
- **Chrome Web Store:** update the data disclosures.
- Part 1's release gate still applies: owner sign-off,
  privacy and store text, cost and quota confirmation.

**Permissions.** No CSP change and no required host permission. Search relies
on CORS; packs use only an optional permission.

### Abuse, availability and bandwidth

**Bandwidth.**

- Measured transfer sizes:
  - a cold start costs about 55 KB: the manifest, the 31.5 KB directory and a
    median bucket of 21.6 KB;
  - each later lookup fetches one bucket of about 22 KB;
  - typing usually crosses two or three lookups per word, from a short key's
    head to a deeper key. That is not yet simulated per session.
- A user who searches a few times a month uses about 0.3–0.5 MB per dataset
  version. The soft 100 GB/month therefore covers about 200–350 thousand
  monthly users, not millions.
- Packs are off Pages, so they cannot exhaust it.

**Attacks.**

- Anyone can still download search files to burn bandwidth. GitHub may then
  throttle or suspend the site.
- The client then backs off, and bundled search keeps working.
- The separate organization is meant to limit the blast radius; see the unverified isolation note above.
- There is no mirror at launch. If GitHub ever suspends the site, online
  search is down until it is restored or a mirror is added.
- A custom domain is not required.

### Static delivery phases

0. **Measure before freezing the format.** The local build and the GitHub
   Pages measurements are done; see
   [Phase 0 results](#phase-0-results-2026-11-30). Open items are listed
   there.
   - Build real buckets with every column: gzip, display names, near labels,
     Peakbagger IDs, per-bucket localities, and unspaced-script keys.
   - Record:
     - the bucket count and size distribution;
     - the oversized-key list;
     - the directory size;
     - the proof size;
     - total storage per version.
   - Deploy synthetic files to a throwaway Pages site. From several regions,
     in Chrome and Firefox, time the cold chain and the steady state against
     the 50 ms local and 600 ms online p95 targets.
   - Count requests per query over the acceptance corpus.
   - Probe Pages 429 behavior and CORS.
   - Capture the real Origin header in both browsers.
   - Check Firefox private-window storage.
1. **Normalization spec** with golden vectors in both repositories; adapt
   `place-search-model.ts`.
2. **Builder and repository.** Built locally and reviewed 2026-12-03; the
   repository is not yet on GitHub. See
   [Phase 2 results](#phase-2-results-2026-12-03). Buckets, proofs, the
   directory and packs; the gate through the TypeScript decoder; the data
   repository with its Release and deploy workflows and offline signing.
3. **Client.**
   - Verification (WebCrypto Ed25519 with the Chrome 137 minimum, Merkle
     proofs, serial).
   - Keys, the bucket cache and backoff.
   - An HTTPS fixture serving the same files; it replaces the loopback
     service in `verify-standalone-map`.
   - The copy, `PRIVACY.md`, the Firefox data-collection permission and store
     disclosures.
4. **Offline packs:** UI, optional permission and storage.

Two capabilities are [follow-ups](#static-delivery-follow-ups), not phases.
Until then, those queries show guidance to add a name or check the spelling.

- **Spatial files** for name-free **Search this area** and type-plus-locality
  searches ("Lakes, WA").
- **Trigram typo files** for misspellings, including first-character ones.

### Phase 0 results (2026-11-30)

A local measurement build ran on the real 2026-11-30 GeoNames extracts. It
implements this plan's rules:

- normalization;
- keys from every producing word;
- splits, compound and locality continuation, and notability-ranked heads;
- the binary directory;
- the client's key resolution, using only what the directory tells it.

The builder will reimplement these rules.

| Measure | Result |
| --- | --- |
| Places in scope (with volcanoes) | 2,214,506 |
| Searchable names (with 969,760 aliases) | 3,184,266 |
| Same-name duplicates with a **near** label | 298,672 of 357,001 (83.7%) |
| Keys | 119,017; generic words 35 |
| Splits; compound continuations; locality continuations | 1,704 split keys; 932,389 compound rows; 135,453 locality rows |
| Bucket files | 6,446; 133.2 MB gzipped per version |
| Bucket size | median 21.6 KB, p95 29.2 KB, cap 32 KB |
| Truncated buckets | 234 (208 capped heads and 26 capped two-letter keys) |
| Directory (binary, front-coded, with split set and truncated flags) | 31.5 KB gzipped |
| Qualifier table (country, admin1 and US postal names to codes) | 32.2 KB gzipped; bundled with the extension, not fetched |
| Merkle proof per bucket (depth only) | 13 × 32 = 416 B |
| Curated acceptance (59 queries, by expected ID, in the 12 shown) | 59 of 59 |
| Sample of 40,000 places: expected place in the fetched bucket | 99.7% |
| Same sample: shown in the top 12 by name alone | 87.7% |
| Same sample: shown with its state or country typed (", WA") | 93.5% |
| Typing 4,000 names keystroke by keystroke: place shown at some point | 88.6%; median first at 67% of the name |

**How acceptance is judged.** Each corpus query names its expected GeoNames
IDs, pinned by ID where GeoNames uses another name (for example "Fujiyama" or
"Lago di Como"). A query passes only if the expected place is among the 12
results shown after local filtering and ranking. The corpus mixes:

- famous summits, passes, glaciers, lakes, rivers and waterfalls;
- crowded US names with a state (**Bear Lake, UT**, **Green Lake, WA**,
  **Twin Lakes, CO**, **Mill Creek, WA**, **Fish Lake, UT**);
- Cyrillic, Persian, Korean, Chinese, Thai and Polish names.

Typing is simulated keystroke by keystroke, with a half-typed generic word at
the cursor ignored.

**What earlier passes taught.** The first pass reported 50 of 50, but its test
only checked that *some* name in the fetched bucket matched, and only for
fully typed names. A review showed that was self-confirming. The measures now
used, and the design changes that followed:

- **Splits:** resolve split keys, and prefer complete buckets over truncated
  heads.
- **Coverage:** include volcanoes (`T.VLC`).
- **Routing:** route rows by every producing word.
- **Compound continuation:** continue exhausted common words with the next
  word of the name (`bear l…`). Without it, about 80,000 places could not be
  found by their full name.
- **Locality continuation:** continue exhausted full names with country and
  admin1, so a typed **, WA** or **, Brazil** reaches the right bucket.
- **Ranking:** rank by notability (alternate-name count) before
  canonical-versus-alias, so Italy's Lake Como outranks a US pond of the same
  name.
- **Normalization:** recompose with NFC and fold Arabic, Hebrew and
  non-decomposing Latin letters.

**GitHub Pages measurements (2026-12-01).** These ran against a temporary
public site, `better-peakbagger/places-phase0`, serving the real directory,
46 of the largest real buckets (about 32 KB each), a placeholder manifest and
GeoNames attribution.

- **Headers.**
  - `.bin.gz` files arrive as `application/gzip` with no `Content-Encoding`,
    so the bytes keep the gzip magic and `DecompressionStream('gzip')` decodes
    them.
  - Every response, including a 404, sends `Access-Control-Allow-Origin: *`.
  - Successful responses carry `Cache-Control: max-age=600`; the 404 carries
    no `Cache-Control`.
  - GitHub's Fastly edge served from Seattle (BFI).

The timings come from hidden browsers on one Mac in the Seattle area: 12 fresh
browser launches per engine, each with a cold cache and a new connection.

| Measure | Chrome | Firefox |
| --- | --- | --- |
| Cold chain: manifest, then directory, then one 32 KB bucket | p50 107 ms, p95 133 ms | p50 204 ms, p95 258 ms |
| Of which the first request (DNS, TLS, manifest) | p50 66 ms | p50 70 ms |
| Warm lookup: one more 32 KB bucket, fetched and decoded | p50 21 ms, p95 117 ms | p50 19 ms, p95 117 ms |
| Decoding a 32 KB bucket with `DecompressionStream` | 0.8 ms | 0.25 ms |

Both engines meet the 600 ms online target from here, with a large margin.
The cold chain excludes signature verification and bucket parsing. Warm p95
values include edge cache misses on first requests.

**Still open in phase 0:**

- latency from other regions and slower links (only one location was
  measured);
- 429 behavior, deliberately not probed so that GitHub is not loaded on
  purpose. The client already treats any failure as a backoff trigger;
- the `Origin` header sent from the real extension pages. Probes from
  `about:blank` show nothing about it, so it must be captured in phase 3's
  real-extension case;
- Firefox private-window storage;
- bucket parse time and requests per typing session (measured in phase 2);
- the Peakbagger ID crosswalk column (built in phase 2);
- a real Merkle tree; only its depth is computed (built in phase 2).

The temporary repository and its Pages site were deleted on 2026-12-01, after these results were recorded.

### Phase 2 results (2026-12-03)

The builder lives in a local repository, `~/Dev/places`, meant for
`better-peakbagger/places`; it is not pushed yet. Its `FORMAT.md` specifies
the files. The extension's decoder is `src/maps/places-data/`, which phase 3
wires into search. The worldwide build ran on the 2026-11-30 extracts and the
Wikidata crosswalk:

| Measure | Result |
| --- | --- |
| Places; aliases | 2,214,506; 977,058 |
| Near labels for same-name duplicates | 323,155 of 355,220 (91.0%) |
| Peakbagger IDs linked through Wikidata | 6,696 |
| Buckets; split keys; truncated buckets | 7,473; 2,006; 445 |
| Search files per version | 152.9 MB; median bucket 21.8 KB, p95 30.0 KB, max 32.2 KB with proof |
| Directory | 24.3 KB gzipped (gate 32.5 KB) |
| Manifest | 737 bytes |
| Offline packs (7 continents × 3 tiers) | 48.5 MB in all; largest 6.8 MB |
| Qualifier table | 36.1 KB gzipped |
| Build time and memory (Apple-silicon Mac) | 8.6 minutes, 3.7 GB |

The gate ran through `src/maps/places-data/`:

| Measure | Result |
| --- | --- |
| Curated queries shown in the top 12 | 59 of 59 |
| Sample of 40,000: in the fetched bucket | 99.7% |
| Shown by name | 87.4% |
| Shown with state or country | 93.7% |
| Typing 4,000 names: place reached | 87.3%; median at 67% of the name |
| Buckets fetched while typing one name | median 2, max 9 |
| Bucket decode time in Node, with proof check | 3.2 ms |

**Changes from the design, all reflected above:**

- **Near labels** prefer the nearest town in the same county within 10 km,
  then the nearest in the same state within 30 km. The label stores only the
  town; the client adds the locality.
- **Heads** keep names that equal the key first, so **Bear** is not crowded
  out of its head by more notable **Bear Lake** rows. A locality key's head
  previews every row under it, so **Bear Lake, US** shows several states.
- **Qualifiers** that name several places ("Georgia", a shared admin1 name)
  read one bucket per place, up to four. Rows also match a qualifier by
  locality code, so ISO alpha-3 codes such as **USA** work.
- **Unspaced scripts:** a typed word matches anywhere inside an unspaced
  word, which is what the position keys exist for.
- **Signing** uses the OpenSSL command line (3.0 or later) on the owner's
  machine, so the builder has no Python dependency. The extension verifies
  with WebCrypto; a test checks a builder signature there.
- **Bucket cap:** 31 KiB of gzip per bucket payload, leaving room for the
  13-hash proof under the 32.5 KB gate.

**Review (2026-12-03).** A subagent review found three blockers: a shared
qualifier read one place's bucket only; a country qualifier read a head with
only the first states; and a name containing "constructor" broke the
TypeScript normalizer through `Object.prototype`. It also found six
should-fixes: unspaced matching, a deploy that could publish a manifest from
the tar, a build job holding a write token while running extension code,
deploy treating a failed live-manifest fetch as none, the size gate (measured
fine), and serial selection. All are fixed and covered by tests.

**Still open:**

- the data repository, its first signing key and the `PLACES_KEY_ID`
  variable, and a first run of the build and deploy workflows on GitHub;
- whether GitHub's runner finishes the build within its limits (16 GB;
  measured locally only);
- the client limits, `notAfter` and serial checks, and the pinned key all
  belong to phase 3, along with the Chrome 137 minimum;
- `map-server` still holds its copy of the normalizer and its loopback
  service until phase 3 replaces the loopback harness.

### Static delivery verification

**Unit tests:**

- the golden vectors (both repositories);
- key choice: generic prefixes, generic-only queries, two-code-point exact
  keys, unspaced scripts, smallest bucket;
- split keys and head buckets;
- directory search with UTF-8 byte order;
- decoder bounds and adversarial input;
- signature, key ID, serial replay, `notAfter`, proof mismatch;
- the backoff sequence;
- `retired` versus a 404.

**Builder tests:**

- deterministic output;
- gate failures;
- acceptance queries through the TypeScript decoder.

**Browser checks** (hidden, HTTPS fixture, Chrome and Firefox):

- nothing is requested before consent; then the exact files;
- coordinates and links make no request;
- a 429 with and without CORS, a 404 manifest, a bad signature, an expired
  manifest and a split key all keep local results;
- turning online search off clears the cache and stops requests;
- the offline pack install, then an offline search;
- the captured Origin header matches the privacy text.

### Static delivery follow-ups

Deferred by the owner on 2026-11-30:

- **Name-free area search.** **Search this area** without a name, and
  type-plus-locality queries such as "Lakes, WA". These need spatial files
  grouped by map tile.
- **Online typo tolerance.** Misspellings, including first-character ones,
  need trigram files.

Until then, those queries show guidance to add a name or check the spelling.

### Static delivery owner decisions

Recorded in [Decisions](#decisions).

## Part 3: Shared map engine and raster basemaps

Status: design reviewed 2026-11-30 (approve with changes, all incorporated); partly implemented and code-reviewed 2026-12-01. See the [Engine closure ledger](#engine-closure-ledger) for what is done, what deviates and what remains.

### Engine goal

The four map surfaces should share one definition of each basemap and one
MapLibre implementation of each map behavior:

- the ascent GPX Analyzer map;
- the Peak page Dynamic Map;
- the Full Screen BigMap;
- the standalone peak map.

The first new consumer of that sharing is **OpenTopoMap**, the `L_OT` layer
that Peakbagger's native picker already lists, on the standalone map. A free
global satellite layer (EOX Sentinel-2 cloudless) was planned and briefly
added, then withdrawn by the owner on 2026-12-01.

Effort is not a constraint. Maintainability, clear module boundaries and one
owner per concept are.

### Map code today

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

### Engine architecture

Three layers, each with a single direction of dependency:

```text
catalog (pure data + derivations, any world)
   ▲                         ▲
MapLibre engine (extension-origin documents only)   Leaflet adapters (MAIN world)
   ▲                         ▲                                ▲
3D frame surface        standalone surface          native page surfaces
```

#### 1. Catalog: new src/maps/catalog/basemaps.ts (pure)

One frozen `BASEMAPS` registry is the single source of truth. It is bundled
into every world, the same way `src/settings/settings-schema.ts` is.

**IDs.** Each entry has one canonical `id`:

- the Peakbagger `#selmap` code where one exists (`L_OT`, `L_AG`);
- otherwise a `BPB_*` code (`BPB_MAPTOOLKIT`).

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
- `license`: a label and a URL;
- `surfaces`:
  - `standalone`: listed in the standalone picker;
  - `drape`: offered in the 3D picker when `#selmap` lists it. The
    `extension-drape` surface, which the frame appended itself, was removed
    with EOX, its only user.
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

#### 2. MapLibre engine: new src/maps/engine/ (extension-origin documents only)

Three MapLibre documents use the engine:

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

#### 3. Surfaces

**3D frame** (`src/terrain/`).

- First, a pure extraction with no behavior change. `terrain-frame-runtime.ts`
  becomes a composition root plus `frame-protocol.ts` (validation),
  `frame-picker.ts`, `frame-routes.ts` and `frame-peaks.ts`.
- Then it adopts the engine.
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

### New raster basemaps

| ID | Name | Zoom | LOD | Credits and license | Surfaces | Remember |
| --- | --- | --- | --- | --- | --- | --- |
| `L_OT` | OpenTopoMap | standalone 0–17; drape 0–15 (unchanged) | thrifty | "Map data © OpenStreetMap contributors, SRTM · Map style © OpenTopoMap (CC-BY-SA)" | standalone, drape | native |

Tile templates:

- **OpenTopoMap:** `https://a.tile.opentopomap.org/{z}/{x}/{y}.png`. CORS is
  `*`, verified. Tiles were checked through z17 on 2026-11-30.

**Withdrawn: EOX satellite.** Satellite (EOX, cloud-free) was the free
satellite choice: keyless, global, CC BY-NC-SA 4.0, about 10 m. It landed in
`2fe7b0e3`, and the owner withdrew it on 2026-12-01. Its non-commercial licence
and the EOX tile-service terms were never cleared for release. A follow-up
change removed it from the catalog, the 3D frame, tests, `PRIVACY.md` and the
map docs. Esri Satellite, the sharper existing choice, stays.

**Privacy and permissions.**

- What the providers receive:
  - Raster fetches through `bpb-raster://` omit cookies and the referrer.
  - They still carry the `Origin` header: `chrome-extension://<id>`, or a
    per-install `moz-extension://<uuid>` in Firefox. That must be disclosed,
    as it already is for online search.
- What must be updated:
  - `PRIVACY.md`: the standalone section, the 3D section and the third-party
    services table;
  - `docs/map-layers.md`;
  - `docs/3d-map.md`. Its LOD paragraph currently says OpenTopoMap and live
    layers use stock LOD, which contradicts the code; fix it in the same
    change.
- No manifest change is needed. There is no CSP key, so the MV3 default
  leaves `connect-src`/`img-src` open, and tiles rely on CORS rather than host
  permissions.

### Engine migration order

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
8. **New layers.** OpenTopoMap, with docs, privacy and attribution.
9. **Vector frame on `create-map`**, if it was not done in step 4.

### Engine verification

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
- a superseded mid-stage selection;
- 3D vector↔raster staging with layer-order assertions;
- choosing Terrain only;
- the 2D↔3D handoff when an extension drape is absent from `#selmap`;
- the remembered layer interacting with the ascent page.

**Real extension origin.** The DOM tier serves the page from a fixture origin,
so it cannot see real request headers. Two additions:

- a real-extension case in Chrome and Firefox that asserts the request
  headers (`Origin`, no `Referer` or `Cookie`);
- one rate-limited live CORS spot check of OpenTopoMap.

### Engine risks

- **The frame split** touches the riskiest file. Steps 0 and 2 come first so
  behavior changes land only on extracted, tested modules.
- **Staging at opacity 0** depends on MapLibre fetching invisible tiles. The
  step 0 probe decides between that and the stack-below fallback.

### Engine closure ledger

Status as of 2026-12-01. The commits are on `main` and not pushed:
`60dc36d0`, `2fe7b0e3`, `db7e4b6e`, `1cb16941`, `0aab09e9` and the review
fixes that follow them.

**Fixed and verified:**

- **Catalog.** `src/maps/catalog/basemaps.ts` holds the canonical IDs, the
  Maptoolkit alias, structured credits, per-surface zoom ceilings, LOD policy,
  offer surfaces and the remember rule.
  - The drape specs, the standalone picker and the remembered-layer rule
    derive from it.
  - Existing drape attribution was byte-identical when the catalog first
    landed.
- **Engine modules:**
  - the `bpb-raster` protocol: no cookies, referrer or redirects; a deadline,
    cancellation and a size cap checked before reading;
  - the protocol registry, which now registers a protocol before recording
    its hold;
  - `tile-lod.ts`;
  - `create-map.ts`.
- **The standalone map** uses all four engine modules.
  - Its 3D view gets the measured drape and DEM tuning.
  - Direct catalog URLs are refused, so tiles only travel through the
    protocol.
  - A failed renderer construction cannot leak a protocol hold.
- **The 3D frame on Peakbagger pages:**
  - it fetches catalog drapes through `bpb-raster` too;
  - its constructor shares the engine defaults;
  - its payload validators moved unchanged to `src/terrain/frame-protocol.ts`.
- **Native pages** read `#selmap` through one helper,
  `terrainBasemap.fromWindow`.
- **New layer.** OpenTopoMap (2D z17, drape z15, thrifty), with credits.
  `PRIVACY.md`, `docs/map-layers.md` and `docs/3d-map.md` are updated.
- **EOX withdrawn.** Satellite (EOX, cloud-free) landed in `2fe7b0e3` with
  credits, a never-remembered rule and a 3D extension drape. The owner
  withdrew it on 2026-12-01. A follow-up change removed the catalog entry,
  the `extension-drape` surface and the frame's append path, its tests, and
  its `PRIVACY.md` and map-doc text. The 3D raster-protocol case now uses a
  page-offered Esri Satellite drape.
- **Checks run:** unit tests for the catalog, raster protocol and frame
  protocol, including exact zoom ceilings, the attribution snapshot, the
  600-character credit limit, a 429 without a readable `Retry-After`, and the
  size cap. Browser cases cover:
  - both new layers painting and crediting;
  - a rate-limited provider cooling down;
  - the 3D picker's appended entry.

  The full DOM tier, the terrain verifiers and the vector-map verifier ran in
  Chrome and Firefox, plus `verify -- chrome`.

**Intentionally not changed yet** (remaining Part 3 work):

- **The frame's basemap swap.** It still uses its own remove-then-add swap, not
  the shared staged `basemap-controller.ts`; that needs the step 0
  characterization tests and the opacity-0 probe first.
- **Frame split.** `frame-protocol.ts` and `frame-picker.ts` are extracted;
  `frame-routes` and `frame-peaks` are not.
- **The page→frame boundary:**
  - catalog IDs do not cross it;
  - the relay validator is not derived from the catalog;
  - live URLs are not canonicalized;
  - the frame still accepts the page's `thriftyLod` and attribution HTML.

  With EOX and the `extension-drape` surface removed, the frame appends no
  drapes, so the index-shift risk the review found has no trigger. It returns
  if an appended drape is reintroduced before catalog IDs cross the boundary.
- **Missing modules and fields:**
  - `request-policy.ts` and `dem.ts`;
  - shared peak dots and the shared overlay session;
  - structured credits for overlays and the DEM;
  - the `inspection` field;
  - `rememberableLayers()` feeding the settings schema; a test pins the
    subset relation instead.
- **Partial adoption.** The registry is not used by the frame's own DEM,
  vector and overlay protocols, nor by custom overlays. `create-map` does not
  own `trackResize`, the startup deadline or context loss.
- **Migration order.** The new layers landed before steps 0, 2, 6 and 7.

**Changed but not fully proven:**

- **OpenTopoMap in the standalone 3D view** asks for up to z17 under pitch,
  while the measured drape ceiling is z15. No `terrain:lod` probe exists for
  the standalone map.
- **`Retry-After`** is unreadable from real providers unless they expose it.
  The fallback is a five-minute cooldown.
- **Standalone memory.** The standalone map and the vector frame now keep 8x
  tile retention and v5 overscaling; memory was not measured there.
- **Not exercised:**
  - the real-extension `Origin`, `Referer` and `Cookie` header case;
  - a live CORS spot check of OpenTopoMap;
  - narrow-layout visuals for the longer credits and the wider 3D picker.

## Part 4: Starting location

Status: designed and reviewed 2026-12-01 (approve with changes, all
incorporated below). Phase 0's probes ran 2026-12-02 (Chrome) and 2026-12-03
(Firefox): both browsers show their ordinary location prompt to the
extension's tab page without a manifest permission. Phase 1 (time-zone start)
and Phase 2 (location start) are implemented and reviewed (2026-12-03); see
their results below. Of the Phase 3 follow-ups, the **Locate** control is
done, and so is Mount Fuji; a remembered last view remains.

### Starting location goal

Today every first open starts at Mount Rainier (`INITIAL_POINT` in
`peak-map-page.ts`, the static heading in `MapViewport.svelte`). A user in the
Alps or Japan has to search before the map is useful. The map should start
near the user:

- **with location permission:** at the user's approximate area, after one
  click the first time and with no click once permission is granted;
- **without it:** at a well-known summit in the user's region, inferred on the
  device with no request and no prompt;
- **never:** by reading location before the user has allowed it (narrowed
  2026-12-24 from never reading automatically), prompting on page load,
  sending the IP address to a lookup service, or adding a required manifest
  permission.

### Starting location facts (checked 2026-12-01)

| Question | Answer | Source |
| --- | --- | --- |
| Can Chrome's `geolocation` permission be optional? | No. It is in Chrome's list of permissions that cannot be optional. | [Chrome permissions API](https://developer.chrome.com/docs/extensions/reference/api/permissions) |
| Chrome extension page without the manifest permission | Popups and side panels fail at once, as if the user had refused. A page in a tab gets the ordinary site prompt, named after the extension; [Phase 0 results](#phase-0-results-2026-12-02) has the measurement. | [Chrome geolocation guide](https://developer.chrome.com/docs/extensions/how-to/web-platform/geolocation), [Chromium source](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/geolocation/geolocation_permission_context_extensions.cc) |
| Cost of a required `geolocation` permission | An install warning to detect the user's physical location. Adding a warning in an update disables the extension until the user re-approves. | Chrome permission warnings |
| Firefox extension page in a tab | Shows the ordinary site prompt, named after the extension; [Phase 0 results](#phase-0-results-2026-12-02) has the measurement. `geolocation` can also be an optional permission in Firefox, unlike Chrome. | [Bug 1203233](https://bugzilla.mozilla.org/show_bug.cgi?id=1203233), [optional_permissions](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/optional_permissions) |
| On-device region signal | `Intl.DateTimeFormat().resolvedOptions().timeZone` returns an IANA zone with no prompt. Firefox's fingerprinting resistance reports `UTC`. Browsers also return legacy link names such as `Asia/Calcutta`. | ECMA-402, tzdb `backward` |
| Country zones that are links | Since tzdb 2022b, many country zones are links: `Europe/Oslo` and `Europe/Stockholm` link to `Europe/Berlin`, `Europe/Ljubljana` to `Europe/Belgrade`, and `Atlantic/Reykjavik` to `Africa/Abidjan`. `zone.tab` still lists each with its own city. | tzdb `backward`, `zone.tab` |

### Start precedence

The start is resolved before **Load map**, highest first:

1. **Graphics recovery:** the camera saved from a lost renderer (existing).
2. **The latest choice on this page:** a search result or coordinate
   (`startSource: 'custom'`, formerly `customStart`) or a fix from **Use my
   location** (`'location'`), whichever the user chose last before **Load
   map**. A read still pending when the user chooses something else is
   dropped.
3. **Time zone:** the zone's start summit.
4. **Global default:** Mount Rainier.

**Load map** freezes the start. **Load map**, or location already allowed
([2026-12-24](#starting-location-opening-near-the-user)), is the consent point
for tile and Peakbagger requests. A fix still pending when the user presses it is abandoned,
and the map never moves on its own after it appears. That avoids races with
inspection, choices, weather points, the starting and error renderer states,
and the `userCamera` flag. Nothing about the start is stored, and the map
center still lives only in the tab.

### Without location: time-zone start

**Source data.** [`scripts/data/tzdb`](../../scripts/data/tzdb/README.md)
holds tzdb 2026e's `zone.tab` verbatim and `links.tab`, every link from the
release's `tzdata.zi` (its `L` lines, a superset of `backward`), with the
version in the header. Both are public domain and small. Regeneration stays
offline and deterministic. The catalog refresh still makes only its Wikidata
request.

**Generation.** [`scripts/build-peak-start-zones.mts`](../../scripts/build-peak-start-zones.mts)
writes [`peak-start-zones.json`](../../src/maps/standalone/peak-start-zones.json).
`scripts/refresh-peak-catalog.mts` builds the table from a new catalog before
writing anything, then rewrites it, so a start summit always exists in the
bundled catalog.

- Keys are `zone.tab` names with `zone.tab` coordinates, so Ljubljana,
  Sarajevo, Skopje and Reykjavik use their own cities rather than their link
  targets. `links.tab` resolves only names `zone.tab` lacks, such as
  `Asia/Katmandu` or `US/Mountain`, and only when the target has a summit.
  Browsers report ICU's legacy names, so a link is dropped when its name has no
  `/` (offsets such as `MST` or `EET`) or when its target absorbed another
  `zone.tab` zone: since 2022 `Africa/Asmera` links to Nairobi and
  `Pacific/Truk` to Port Moresby, which would start Eritrea or Chuuk in another
  country.
- The pick is the bundled summit with the highest prominence (ties:
  elevation), within 200 km of the zone's city, with at least 1,000 m of
  prominence. A zone with no such summit gets no entry and falls through to
  the global default.
  - The review measured the first draft's rule (150 km, 300 m): 106 of 312
    `zone1970` zones got a pick, and many picks sat right at the cutoff.
  - Phase 1 measured the final rule; see
    [Phase 1 results](#starting-location-phase-1-results).
- Each entry carries `[catalogId, name, lat, lon]`, so the start card names the
  summit without loading the catalog.
- The table bundles into the page script, so the start is known before the
  first render and the heading never changes from Mount Rainier to something
  else.
- The generator prints a review table: zone, city, summit, distance and
  prominence. The committed JSON makes every pick change visible in review.
- A short curated override list in the generator can replace a poor pick, or
  keep Mount Rainier for a zone (`null`). Each override needs a comment giving
  the reason. The generator rejects an override for an unknown zone or a
  catalog ID that is not bundled.

**Runtime.** `UTC`, `Etc/*`, an unknown zone, a missing entry or a throwing
`Intl` resolve to the global default. Nothing is requested, stored or sent.
After **Load map**, the first view's bounds reach Peakbagger and the tile
provider, as any start does today.

**Copy.** The start card reads exactly as it does for Mount Rainier: the summit
name and the existing provider text. It does not mention the time zone. A wide
zone such as America/Los_Angeles, which covers Washington to California, is a
coarse guess. Naming a summit instead of "near you" keeps that guess honest.

**Alternative considered.** `tz-lookup` is already a dependency. Picking the
highest summit *inside* each zone's raster area gave more coverage in the
review's measurement (213 zones), and it keeps Mount Rainier for Los Angeles.
It was set aside because of its coarse borders (Kebnekaise lands in
`Europe/Oslo`) and its picks in remote or disputed areas (Kolkata → Namcha
Barwa). Mount Fuji was missing from the bundled catalog, so Tokyo got Mount
Kita; see [Mount Fuji results](#starting-location-mount-fuji-results).

### With location: your area

**Asking.** As first built, the page never read location on its own, even when
permission was already `granted`. The owner reversed this on 2026-12-24: users
who had allowed location still met the start card on every open. See
[opening near the user](#starting-location-opening-near-the-user).

| State | Start card |
| --- | --- |
| `navigator.geolocation` present | A secondary **Use my location** button below **Load map**, rendered from the first frame. With permission granted it returns a fix with no prompt. Otherwise the browser prompts, after the user's gesture. |
| `navigator.permissions.query` reports `denied`, now or through its `change` event | The button is replaced by the reserved status line **Location is blocked for this page**. |
| No `navigator.geolocation` | No button. The status row stays reserved and empty. |

**Use my location** only changes the start. **Load map** stays the one primary
action.

**Request.** One `getCurrentPosition` call with `enableHighAccuracy: false`,
`maximumAge` of 30 minutes and a 10 s timeout. There is no `watchPosition`.
A load token and a lifecycle check drop a fix that arrives in any of these
cases:

- after **Load map**;
- after another start choice;
- while the page is suspended in the back/forward cache;
- after disposal.

`onDispose` removes the `PermissionStatus` listener.

**Coarsening.** The fix is snapped at once to the center of a cell about 11 km
on each side:

- latitude in 0.1° steps;
- longitude in steps of `0.1° / cos(cell latitude)`, capped at 1°, so the cell
  does not shrink at high latitudes.

`accuracy`, altitude, heading, speed and timestamp are discarded. The snapped
point is the only value the page keeps. It has no marker and is never shown
as coordinates, because the start is an area, not a "you are here" dot.

After **Load map**, the first view's bounds go to Peakbagger with the user's
session. Those bounds should place the user in a cell, not at their house. At
zoom 11 on a 1280-pixel-wide panel the view spans about 30 km, so the user
stays inside the first view. The narrow layout's view is smaller; that
trade-off is accepted.

**Zoom.** The start opens at the dot threshold (`PEAK_MAP_ZOOM`, 11), like
every other start. A flat home area may show few bundled dots. The live
Peakbagger supplement and **Peaks in view** carry that case.

**Layout and focus.** Today `.map-start` centers the card vertically
(`peak-map.css`, `place-items: center`), so any change in its height moves
**Load map**.

- The card becomes top-anchored, and everything that can change sits below
  **Load map**:
  - the **Use my location** row;
  - one reserved status line.
- The heading changes only when a fix has actually arrived, and then only
  once, to **Near your location**. A timeout or error never changes it.
- **Use my location** keeps its size while pending: `aria-disabled`, the
  existing inline busy treatment, and guards on pointer and keyboard
  activation.
- **On success:** the button row becomes the non-interactive status
  **Starting near your location**, and focus moves to **Load map**.
- **On failure:** the status line reads **Couldn’t get your location**, and the
  button stays for a retry.
- Errors never block **Load map**.

**Search.** Place-search bias is a local ranking input only
(`place-search.ts`). It stays null until the user moves the camera, so a
location start does not change search results.

### Modules

- [`peak-map-start.ts`](../../src/maps/standalone/peak-map-start.ts) (pure,
  unit-tested):
  - `zoneStart(timeZone, table)` and `initialStart(timeZone, table)`, which
    returns `{ point, source: 'zone' | 'default', name }` (Phase 1);
  - `coarsenFix(lat, lon)` and `locationStart(lat, lon)`, which adds the
    source `location` (Phase 2).
  - No `resolveStart`: Phase 2 enforces the precedence where starts change
    instead (see [Phase 2 results](#starting-location-phase-2-results)). Recovery
    needs no source: the saved camera already wins.
- [`peak-map-location.ts`](../../src/maps/standalone/peak-map-location.ts) is
  the only code that touches `navigator.permissions` and
  `navigator.geolocation`.
  - It returns typed states: `unsupported`, `idle`, `denied`, `locating`,
    `located` and `failed`.
  - It owns the timeout, the load token and the lifecycle drops, and it
    coarsens before returning.
- `PeakMapState`: `customStart` becomes `startSource` (the union above), and
  `location` holds the card state. `MapViewport.svelte` derives the heading
  from `startSource` instead of the hard-coded name.
- `INITIAL_POINT` moves to `peak-map-start.ts` as `DEFAULT_START`.

### Privacy and disclosures

- **`PRIVACY.md` → Standalone peak map.** Replace "The map does not request
  the device location" with text saying:
  - the time-zone start is computed on the device;
  - the device location is read only when the user clicks **Use my
    location**, and only to choose the start;
  - the fix is snapped to a cell about 11 km across and is never stored;
  - after **Load map**, the cell reaches Peakbagger and the tile provider only
    as the first view's bounds;
  - the browser's own location service determines the fix.
- **Firefox `locationInfo` list:** add the coarsened start area that reaches
  Peakbagger and tile providers as view bounds.
- **Chrome Web Store:** before release, recheck the privacy-practices location
  answer against that text.
- **Manifest:** no change. If Phase 0 finds that Firefox needs
  `optional_permissions: ["geolocation"]`, that is a separate, owner-approved
  manifest change, and its `permissions.request` must come from the **Use my
  location** click.

### Starting location phases

0. **Measure (blocks Phase 2).** Use a hidden-profile Chrome for Testing and
   Firefox with the real unpacked build. Measure:
   - whether the `peak-map.html` tab without the manifest permission prompts,
     fails or succeeds;
   - what `permissions.query` reports in each state;
   - whether a grant persists across tabs and restarts for the extension
     origin, and where the user revokes it;
   - whether Chrome's `Browser.grantPermissions` with
     `Emulation.setGeolocationOverride` can drive a `chrome-extension://`
     origin, and whether Firefox's `geo.prompt.testing` and `geo.provider.*`
     launch prefs can drive a `moz-extension://` origin.

   Firefox's launch prefs fit the existing Selenium and BiDi verifiers
   (`verify-firefox-extension.mts`, `verify-ascent-weather.mts`). The results
   for both browsers, including grant persistence, are recorded
   [below](#phase-0-results-2026-12-02).
1. **Time-zone start.** This phase covers:
   - the vendored tzdb files;
   - the generator and table;
   - `peak-map-start.ts` and `startSource`;
   - the top-anchored card;
   - the card heading.

   It ships on its own. Its only privacy-text change is the on-device note.
   **Done 2026-12-03**; see [Phase 1 results](#starting-location-phase-1-results).
2. **Location start.** This phase covers `peak-map-location.ts`, the card
   states and `PRIVACY.md`. Both browsers prompt from the tab page, so one web
   permission path serves both, with no manifest change. **Done 2026-12-03**;
   see [Phase 2 results](#starting-location-phase-2-results).
3. **Follow-ups:**
   - a **Locate** control in `MapControls.svelte` for use after load, which
     moves the camera only on request and keeps the same coarsening unless the
     owner chooses precise location. **Done 2026-12-03** as **Go to my
     location**; see [Locate results](#starting-location-locate-results);
   - a remembered last view (see the owner decisions below);
   - adding Mount Fuji to the catalog. **Done 2026-12-03**; see
     [Mount Fuji results](#starting-location-mount-fuji-results).

### Phase 0 results (2026-12-02)

#### Chrome

Chrome for Testing 159.0.8154.6 on macOS ran a throwaway MV3 probe in three
variants. Each opened a page in a tab at `chrome-extension://<id>/page.html`:
one with no `geolocation` permission, one with it in `optional_permissions`,
and one with it in `permissions`. The headless runs used a disposable profile.
The headed run used `open -g`, so the window was never activated, and a
capture of that window only. Each profile was deleted afterwards, and no probe
process was left running.

| Probe | Result |
| --- | --- |
| **No permission, headed** | `permissions.query` reports `prompt`. `getCurrentPosition` stays pending, and Chrome shows its ordinary location bubble: "BPB geo probe none wants to know your location", with **Allow while visiting the site**, **Allow this time** and **Never allow**. The address bar shows the location chip for the `chrome-extension://` origin. This is the path the design relies on. |
| **No permission, headless** | Denied after 3 ms. A plain `http://localhost` page is denied the same way, so this is headless declining prompts, not an extension rule. Headless runs cannot test the prompt. |
| `optional_permissions: ["geolocation"]` | Behaves exactly like no permission. `chrome.permissions.request`, with or without a click, rejects with "Only permissions specified in the manifest may be requested." `contains` is `false`. Chrome does not support optional geolocation, so that route is closed. |
| `permissions: ["geolocation"]` | Allowed with no prompt; `contains` is `true`. In headless with no emulated fix it times out waiting for a position. The required permission works, but it brings the install-warning cost described above. |
| CDP `Browser.grantPermissions` for the `chrome-extension://` origin, plus `Emulation.setGeolocationOverride` | Works for every variant. `query` becomes `granted` and the emulated fix arrives in 0–1 ms. After `Browser.resetPermissions`, `query` reports `denied` in headless. Hidden fixtures can drive the granted path this way. |

The Chromium source matches these results. For an extension without the API
permission, `geolocation_permission_context_extensions.cc` denies only views
other than tabs. For a tab, it returns no decision, and the normal permission
flow and prompt follow. In the no-permission variants, the console suggests
"Is the 'geolocation' permission appropriate?". That is a hint, not a denial.

#### Firefox (2026-12-03)

Release Firefox 161.0 on macOS ran the same three variants, as MV3 add-ons
installed temporarily over WebDriver BiDi (`webExtension.install`). Prefs
fixed each extension's UUID and served the position from a fixed `data:`
network provider with CoreLocation off, so no real location was read. The
probe opened its page with `tabs.create`, because BiDi refuses to navigate a
tab to `moz-extension://`. Script access to the page needed
`MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`. A headed run (`open -g`, never activated)
and a headless run gave the same results. The probe profile was deleted
afterwards; the user's own Firefox was not touched.

| Probe | Result |
| --- | --- |
| **No permission** | `permissions.query` reports `prompt` and `getCurrentPosition` stays pending. Firefox's own notification list holds the ordinary `geolocation` doorhanger, "Allow «extension name» to access your location?". It offers **Allow** and **Block**, with a **Remember this decision** checkbox that is unchecked by default. Accepting it returns the fix and `query` reports `granted`. This is the path the design relies on. |
| `optional_permissions: ["geolocation"]` | Works, unlike Chrome. Without a click, `permissions.request` rejects: "may only be called from a user input handler". A trusted click opens the add-on doorhanger, "«extension name» requests additional settings", with **Allow** and **Deny**. Accepting it grants the permission, and later reads need no prompt. Not needed for the design. |
| `permissions: ["geolocation"]` | Granted from the start with no prompt (`query` reports `granted`). |
| BiDi `permissions.setPermission` for the `moz-extension://` origin | Works, so hidden fixtures can drive the granted path. Unlike Chrome, headless Firefox queues the prompt instead of declining it. |

What the capture could not show: Firefox opens a doorhanger only in the active
window, and the panel is its own OS window. A window capture of the background
probe therefore shows neither, and the prompt's presence and wording come from
Firefox's notification list (`PopupNotifications`), read from the browser
chrome.

**Copy consequence.** In Firefox, an unchecked **Remember this decision** makes
a one-off grant, so the card will ask again on a later visit. That is the
browser's choice, and the design adds nothing to work around it. **Use my
location** stays a click every time, whatever the grant.

#### Grant persistence (2026-12-03)

**Chrome 159 (Chrome for Testing).** The background window showed the real
prompt, and the user clicked **Allow while visiting the site**. The script
held an emulated fix throughout.

- Chrome stored a persistent allow for the origin in the profile's
  `Preferences` (`content_settings.exceptions.geolocation`, `setting: 1`).
- A new tab read location with no prompt, and `query` reported `granted`.
- After a full browser restart on the same profile, the page read location
  with no prompt.
- `chrome://settings/content/location` lists the extension by its name and
  ID. That is where the user sees and revokes the grant.
- **Same-tab rerun.** In the first run, the tab where the prompt was
  answered still reported `prompt`, and it seemed to ask again after a reload.
  An instrumented rerun the same day, with the same click and the same flow,
  did not reproduce it:
  - `query` reported `granted` immediately after the click, and a
    `PermissionStatus` `change` event fired;
  - a second read without a reload, a read after a reload, and a read after
    navigating away and back all returned in 0–1 ms;
  - the CDP target stayed the same throughout.

  The first observation is treated as a one-off artifact of that run, not as
  Chrome behavior.
- **Allow this time** was not exercised.

**Firefox.** The prompt was accepted through its own **Allow** handler (the
callback the button calls), with **Remember this decision** set as stated
below:

| Case | Result |
| --- | --- |
| **Remember** ticked | Firefox stores a permanent allow for the origin (`Services.perms`, `geo`, never expires). A reload and a new tab read with no prompt. |
| **Remember** not ticked | Nothing is stored. A reload in that tab still reads without asking, but a new tab asks again. |
| Restart with a remembered grant, permanent install (Nightly 154 with signing off) | The allow survives. Once the tab is active, a read returns with no prompt. |
| Restart, temporary install (release 161) | The allow is gone. Firefox uninstalls temporary add-ons at shutdown and clears their origin's permissions, so this is a test artifact. It also means that uninstalling the extension in Firefox clears the grant. |

Firefox holds a location request from a background tab: neither a read nor a
prompt happens until the tab is active. A user clicking **Use my location** is
always in the active tab.

#### Still open

- Revoking in Firefox: **checked 2026-12-03** (Firefox 161, headless,
  the Phase 0 probe add-on with a remembered **Allow**):
  - In the extension's tab, the address bar shows the permissions icon. Its
    panel, titled with the extension's name, lists **Access your location:
    Allowed** with a remove button.
  - Settings → Privacy and security → Permissions → **Location** opens
    "Settings - Location Permissions", which lists the grant as
    `moz-extension://<uuid>` (the address, not the extension's name) with
    **Allow**. **Remove website** then **Save changes** deletes the stored
    permission, and the page's `permissions.query` reports `prompt` again.
  - `PRIVACY.md` names both paths.
- How each prompt looks in an active, focused window. Chrome's was captured
  in the background window; Firefox's was not.
- macOS Location Services. A real fix needs the browser itself to be allowed
  under System Settings → Privacy & Security → Location Services. Every probe
  used an emulated or fixed position, so none touched that setting or read a
  real location.

### Starting location Phase 1 results

The rule (200 km, at least 1,000 m of prominence, highest prominence, then
elevation, then the lower catalog ID) gives:

- **Coverage:** 141 of 418 `zone.tab` zones get a summit; 27 link names
  resolve to them. The table is about 10 KB. A unit test checks that the name
  the runtime's Intl reports for every `zone.tab` zone starts where the zone
  does.
- **Near the cutoff:** 32 picks lie beyond 85% of the radius, so a small rule
  change moves them.
- **Override:** `Europe/Ljubljana` → Triglav. Wikidata gives Tre Cime di
  Lavaredo (181 km away) a prominence equal to its 2,999 m height, so the rule
  picked it over Triglav, 64 km away.
- **No pick:** New York, London, Paris, Berlin, Oslo, Reykjavik, Shanghai,
  Kolkata and Sydney all fall through to Mount Rainier.
- **Owner review (2026-12-03): accepted as generated.**
  - America/Los_Angeles → San Jacinto Peak. Mount Rainier makes no sense as a
    start for Los Angeles.
  - The picks across a border or sea stand: Dublin → Snowdon, Skopje →
    Musala, Monaco → Monte Cinto.

The page starts from `initialStart(deviceTimeZone(), table)`; a search result
or coordinate opened before **Load map** still sets `startSource: 'custom'`.
The start card is top-anchored, with a gap sized in container units so the
card clears the search button but gives way when a search shrinks the narrow
map area. A DOM case keeps **Load map** inside that area at 390×790, and within
reach by scrolling the overlay at 200% text. The standalone DOM suites pin
`timezoneId: 'UTC'`, so their Mount Rainier assertions hold on any host, and
zone cases launch with `America/Denver`, `Europe/Ljubljana` and
`Asia/Kathmandu`. Firefox's automation refuses link names as a time-zone
override, so links are covered by unit tests and by Chrome, whose Intl reports
ICU's legacy `Asia/Katmandu` for Kathmandu.

### Starting location: opening near the user

**Decided 2026-12-24, replacing "never read on its own".** When the first
permission query reports `granted`, the page makes the same single coarse read
and then loads the map, with no click. A grant made while the page is open
does not do this: the start card still ends with **Load map**.

- The read waits for a real settings snapshot, which names the provider, and
  for a visible tab. A failed settings read leaves the ordinary card.
- Meanwhile the card says **Opening near you** and keeps **Load
  map** usable. **Load map** or a search choice drops the read.
- With no fix, the map loads at the device's starting summit and shows the
  reason. A block the browser reports before the read fails leaves the
  ordinary card.
- The map takes keyboard focus only if **Load map** held it.
- On platforms that locate by Wi-Fi, each open can now query the browser's
  location service, which may answer with a position up to 30 minutes old.

### Starting location Phase 2 results

**Behavior as built** (2026-12-03, before
[opening near the user](#starting-location-opening-near-the-user)).

- The page creates one `createStartLocation` controller. It queries the
  permission once at load and listens for its `change` event, but reads
  location only from a trusted **Use my location** click, one
  `getCurrentPosition` per click with the planned options.
- **Precedence.** A token drops a read when **Load map** is pressed, when the
  page is suspended or disposed, when the permission turns `denied`, and when
  the user chooses a search result or coordinate. A click on **Use my
  location** is itself the latest choice, so it can replace an earlier search
  start; only a read already pending when another choice is made is dropped.
  Choosing another start after a fix offers the button again. A fix replaces
  a searched place or coordinate entirely (pin, place details and selection)
  and, like every start, leaves the search bias null until the user moves the
  camera.
- **Errors.** A timeout or unavailable position shows **Couldn’t get your
  location**; a refusal the browser does not remember (Firefox's unticked
  **Block**, for example) shows **Location wasn’t allowed** (state `refused`).
  Both keep the button for a retry. A remembered block arrives as the
  permission's `change` event and shows **Location is blocked for this page**;
  unblocking in browser settings brings the button back. Revoking after a fix
  keeps the start already chosen and shows the blocked text.
- **Card.** Under **Load map**, an area reserved for the button and one
  status line, so no location change resizes the card. The status line is one
  persistent `role="status"` region holding every message (**Finding your
  location…**, the result, the failure or the block), so each change is
  announced; it is empty while idle because a live region must exist before
  its text changes. The button goes away on a fix or a block, and when it held
  focus (or nothing did), focus moves to **Load map**. Without
  `navigator.geolocation`, and after **Load map**, the area is not rendered:
  nothing below **Load map** can move it either way. The heading becomes
  **Near your location** only on a fix.
- **Cells.** Each 0.1° row is split into whole columns, so the column just
  west of 180° is as wide as the rest; a test checks every row's first and
  last column.
- **Enlarged text.** At 200% text on 390×790, **Near your location** wraps to
  two lines where **Mount Rainier** fits on one, so the fix moves **Load map**
  down 57 px; focus moves with it. At default sizes **Load map** never moves.
- The fix never appears as coordinates, and no marker shows it.

**Checks.**

- Unit tests: cell edges (46.8 opens a row; 46.79999 does not), every point
  within 9 km of its cell centre, the widened step at 70°, the 1° cap and the
  clamp to `MAP_MAX_LATITUDE`, the antimeridian, rejected inputs, the read
  options, a granted permission never reading on its own, drops after cancel,
  clear and dispose, block and unblock, and missing or throwing APIs.
- DOM tier, Chrome and Firefox (hidden):
  - the real browser API, granted through Playwright, with a position near
    Mount Elbert: the heading, the status, focus on **Load map**, an unchanged
    **Load map** rectangle, no request before **Load map**, and Mount Elbert
    among the peaks near the start;
  - a stub of `navigator.geolocation` and the permission (not of
    `peak-map-location.ts`, which runs as shipped): a forced second click
    while locating, timeout then retry, a fix replacing a searched summit, a
    pending read dropped by a coordinate choice and a fix after **Load map**
    left unused, block and unblock with focus handed to **Load map**, and no
    geolocation.
- Screenshots (Chrome, hidden) of every card state at 1280×800 and 390×790,
  in light and dark theme and at 200% text.
- A subagent review found the antimeridian strip, the lost focus on a block,
  the unannounced results, the searched place left behind a fix, and copy for
  a one-off refusal; all are fixed above.
- Real build in Chrome for Testing 159, in a background window with an
  emulated position: the permission read `prompt` at open and the click left
  the request pending with **Finding your location…** (headless would have
  declined at once), so the browser's prompt was up. A CDP grant then made the
  next click produce **Near your location** with focus on **Load map** and no
  outside request. The window captures came out blank, so the prompt's look
  rests on the Phase 0 captures.

**Still open.**

- Before release, recheck the Chrome Web Store privacy-practices location
  answer against the new `PRIVACY.md` text.

### Starting location Locate results

**Go to my location** (2026-12-03), the Phase 3 **Locate** control:

- **Where.** A 44 px button in the map's navigation column, between **3D** and
  **Zoom in**, with a navigation-arrow icon (the crosshair already means
  **Inspect point**). It is hidden without `navigator.geolocation`, and
  `aria-disabled` while locating or blocked.
- **Read.** The same `createStartLocation` controller as the start card: one
  coarse read per click, coarsened to the same ~11 km cell. Precise location
  was not added.
- **Move.** On a fix, the camera jumps to the cell centre (the shorter way
  round the antimeridian) at no less than the dot threshold. No marker is
  drawn. Nothing else moves the camera: any user move of the map, a search
  choice, a summit pick, an inspected point, lost graphics or suspension drops
  a pending read and clears the result. A fix that lands during **Reset
  north**'s ease also levels the map, since a jump stops the ease.
- **Feedback.** One persistent `role="status"` notice in the map's feedback
  area: **Finding your location…**, **Map centred near your location**, or the
  same refusal, failure and block texts as the card. It clears on the next
  map move. Empty, it is visually hidden but stays in the accessibility tree.
  Focus stays on the button.
- **Layout.** With four controls, the column needs about 285 px beside the top
  bar and credits, so the container query that lays them out in one row now
  triggers below 295 px instead of 245 px. Measured at a 296 px map, the
  column clears the top bar by 26 px with one line of credits: a second
  credit line still fits, a third would touch it. Narrow widths stack the
  page and keep the one-row layout.

**Checks.** DOM tier, Chrome and Firefox: the fixture renderer with a stubbed
`navigator.geolocation` (no read on **Load map**, a forced click while
locating, the fix moving the map to the Mount Elbert cell, a move clearing the
result, a pending read dropped by a move or a summit pick, failure, a block
disabling the control, no control without geolocation) and the hardware
renderer with the real API granted through Playwright (the Mount Elbert dot
appears, Mount Rainier's leaves; a fix landing during **Reset north**'s ease
finishes the levelling instead of freezing the map partway round, which a
plain jump did).
Screenshots on the hardware renderer at 1280×800, 390×790 dark, 900×330 and
900×290.

### Starting location Mount Fuji results

**Why it was missing** (checked 2026-12-03). Wikidata gives Peakbagger ID
10882 to two items: Mount Fuji (Q39231) and its summit, Kengamine Peak
(Q11397889, 15 m away). `refresh-peak-catalog.mts` drops an ID that more than
one item claims, so neither reached the catalog.

**Change:**

- **Catalog builder.** `SHARED_ID_ITEMS` pins a shared ID to one item, with a
  reason per entry; other shared IDs are still dropped. 10882 keeps Mount Fuji
  (Q39231), which carries the name and the search aliases.
- **Bundled data.** Mount Fuji's catalog row and search row (Fujiyama, 富士山,
  Fuji-san and 21 more aliases) were built by the refresh scripts' own
  builders from a 2026-12-03 query of that one item and inserted in ID order.
  The rest of both files stays at the 2026-11-29 snapshot; the next full
  refresh produces the same row from the pin.
- **Start table.** Wikidata records no prominence for Q39231, so the 1,000 m
  rule cannot see it. A reviewed override, `Asia/Tokyo` → 10882, replaces
  Mount Kita (136 km from Tokyo's zone.tab point) with Mount Fuji (98 km). No
  other zone changed.

**Data notes.** Q39231's height is 3,777.24 m in Wikidata; the surveyed
figure is 3,776.24 m, and the summit item says 3,776 m. The catalog keeps
Wikidata's value; correcting it upstream fixes the next refresh.

**Shared IDs elsewhere.** On 2026-12-03, 58 Peakbagger IDs had more than one
Wikidata item with coordinates. Most are a mountain and its highest summit, and
some are well known: Kilimanjaro and Uhuru Peak, Mount Kenya and Batian,
Marmolada and Punta Penia, Stromboli, and Jade Dragon Snow Mountain. All are
still dropped. Each pin needs a review of which item's name, coordinates and
height to keep.

**Checks.** Unit tests: the builder keeps a pinned shared ID and drops an
unpinned one; the checked-in catalog maps 10882 to Q39231; the shipped search
finds Mount Fuji by "Mount Fuji", 富士山 and Fujiyama; `Asia/Tokyo` starts at
Mount Fuji; the committed start table is a fresh build. DOM tier, Chrome and
Firefox: the `Asia/Tokyo` time zone opens the start card and the map at Mount
Fuji.

### Starting location verification

- **Unit tests:**
  - zone resolution: the `zone.tab` names Ljubljana, Denver and Oslo (no
    pick), the link names `Asia/Katmandu` and `US/Mountain`, `UTC`, unknown
    zones, absent entries and damaged tables (Phase 1);
  - coarsening: cell edges, high latitudes, the clamp to
    `MAP_MAX_LATITUDE`, and the antimeridian;
  - every precedence pairing, including a fix dropped after **Load map**,
    after another start choice, while suspended and after disposal (Phase 2:
    controller tests plus DOM cases; suspension is covered by `cancel`).
- **Generator:**
  - the table is deterministic;
  - every entry's ID is in the bundled catalog;
  - the tzdb version is recorded;
  - the size budget is under 16 KB.
- **Browser fixtures.** Run hidden, on the hardware renderer, in Chrome and
  Firefox, at 1280×800 and 390×790, with 200% text on the narrow layout.
  - Set the zone at launch so it applies before page script runs: Playwright's
    `timezoneId` in the DOM tier (Phase 1), or the `TZ` environment variable
    for the hidden real-browser verifiers. The first frame shows the zone
    summit.
  - Cover the location paths: click with permission granted, click → allow,
    deny, revoke while the page is open, and timeout. Check the focus move to
    **Load map** in both browsers.
  - Timing cases, such as a fix arriving after **Load map**, stub
    `navigator.geolocation` and the permission instead, so
    `peak-map-location.ts` runs as shipped; what is left unexercised is the
    browser's own geolocation service.
  - Compare **Load map**'s rectangle before, during and after each
    transition. No page request leaves before **Load map**.
- **Not provable hidden:** the browser's own permission prompt and its
  placement, and the browser's request to its location service. Check the
  prompt visibly, under the non-interruption rule.

### Starting location owner decisions

| Topic | Recommendation |
| --- | --- |
| Permission route | Use the ordinary web prompt from the tab page in both browsers; Phase 0 confirmed it. Do not add the required `geolocation` permission: its install warning, and the update that disables the extension until users re-approve it, cost more than the start is worth. Do not use Firefox's optional permission either: Chrome cannot match it, and it adds a second prompt. |
| Coarsening | A cell about 11 km across. Precise location adds nothing for a start view and lets Peakbagger infer more. |
| Remember the last view | Not now. It would persist a map location that the privacy text says stays in the tab. Revisit it as an opt-in, device-local setting if users ask. |
| Pick rule | **Decided 2026-12-03:** 200 km and 1,000 m of prominence, plus reviewed overrides. Phase 1 measured 141 of 418 zones; the owner accepted the Los Angeles pick and the borderline picks in the [Phase 1 results](#starting-location-phase-1-results) as generated. |
