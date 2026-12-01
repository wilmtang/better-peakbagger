# Outdoor place search

The standalone map ships bundled summit search and coordinate entry. The
GeoNames index builder, loopback service and consent-gated client are
implemented for local verification. The default extension build leaves online
search unconfigured. Maps on Peakbagger pages keep the coordinate-only control.

## Find and choose a place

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
  activation, say **Sends typed names, and the map area when you search
  this area, to Better Peakbagger while this page is open**. Activation
  sends the current name at once, whatever its length. Consent lives in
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

### What a selection opens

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

### Keyboard, focus and feedback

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

## Data and service boundary

Start with the packaged Wikidata-linked summits and a project-owned
worldwide GeoNames search index. Use the downloadable extracts and
alternate-name records so the index can be tested, versioned and rolled
back with its source date. GeoNames publishes hundreds of thousands of
lake records and nearly a million ordinary stream records. Build the
worldwide index on the server and keep the base extension download
small. Optional regional offline downloads can follow once generated
sizes and coverage are measured. [GeoNames extract format and CC BY 4.0](https://download.geonames.org/export/dump/readme.txt) · [GeoNames feature counts](https://www.geonames.org/statistics/total.html)

| Search family | Initial GeoNames classes |
| --- | --- |
| Mountain and summit | Mountain and peak, including `T.MT` and `T.PK` |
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

### Index and ranking

On the server, use exact normalized keys and a SQLite FTS5 prefix index
for name candidates. Normalize Unicode, case, punctuation, common abbreviations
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

### Requests, rollout and privacy

The single versioned read-only search endpoint lives in the
[independent server repository](../server-repository.md). POST a bounded
JSON body with the typed name and optional typed qualifiers, sent as
`text/plain` so the query stays out of URLs and no CORS preflight adds a
round trip. Add bounds only after **Search this area**. Results use the
source’s preferred names, so no display language is sent. Perform
default view ranking locally among the returned candidates. When the server reports a
truncated match set, offer **Search this area** and a typed locality
rather than presenting the partial set as complete.

The map page fetches one fixed HTTPS endpoint itself, with `credentials:
'omit'` and `referrerPolicy: 'no-referrer'`. No service-worker route is
needed: the request carries no Peakbagger session, and a worker hop adds
wake-up latency to every hint. The endpoint answers CORS for any origin
without credentials, so the extension gains no host permission. A new
required host permission would disable the extension in Chrome until the
user approves the update. Validate version,
IDs, type, coordinate ranges and text lengths, accept only defined data
fields, and build source links from validated IDs. Render returned
labels as plain text. Keep a short, size-bounded, per-tab search cache
keyed by normalized query, qualifiers, exact frozen bounds when scoped,
and dataset version. Clear it when online search is turned off. Disable
logging of raw queries, bounds and the `Origin` header at the application
and edge; Firefox sends a per-install `moz-extension://` origin that
would otherwise identify a user across requests. Typing and
highlighting need only search. Selecting a place can move the map and
cause the usual already-authorized viewport requests.

Debounce remote queries by about 250 ms, keep one active request,
and cap each query at 96 characters, 12 results, 32 KiB of response,
and a two-second request deadline. Autocomplete starts at three
normalized characters; shorter names go online only on Enter. Link and
coordinate attempts never go online. A later response cannot replace a
newer query or selection. Honor `Retry-After` in a cooldown that map tabs
share through `storage.session`, and leave the local options available.
An unsupported response version or HTTP 410 clears consent and turns
online search off for the page with **Online search unavailable**, so
the service can retire an endpoint without a release. Publish completed data snapshots atomically
and retain the previous snapshot if coverage checks fail.

Hosting, service quotas, and coverage measurements are release gates.
The server requires an API key at the HTTPS edge for every public route.
The search client omits credentials. The owner must agree on an admission
mechanism before enabling a public endpoint. Public activation also needs
verified edge log handling, confirmation of actual service costs and quotas,
and updated privacy and store disclosures for names and selected map bounds.
The project privacy guide describes the default build and local HTTPS tests.
A cold local summit search and coordinate paste work while the service is
being deployed or unavailable. Keep public community endpoints outside
the autocomplete path. The public Nominatim service excludes client-side
autocomplete in its usage policy. [OpenStreetMap Foundation usage policy](https://operations.osmfoundation.org/policies/nominatim/)

### Serverless delivery (measured 2026-11-30)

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

**Static shards.** Each name and alias is listed under the first three
characters of each of its words.

- Very common words are skipped, so they never get shards of their own. That
  covers 35 words used more than 15,000 times, such as **lake**, **creek**,
  **rio** and **ozero**. A name made only of such words still falls back to its
  first word.
- The result is 65,364 files totalling 68 MB. Each place appears in about 1.5
  files.
- Compressed file sizes: median 46 bytes, p95 2.5 KB, p99 22 KB, largest
  447 KB.
- The few prefixes over a size cap, such as 64 KB, split again on their
  fourth character.
- A query fetches the shard of its most distinctive typed word, so it costs
  one small request. Responses are cached under immutable, dataset-versioned
  URLs.
- Typo tolerance needs a separate trigram shard set, not yet measured.

**Proposed delivery.** This replaces the query service; the owner must decide.

- **Bundled.** Keep today's Wikidata summit search. At most, add glaciers and
  waterfalls (0.3 MB).
- **Online.** After **Search online**, fetch prefix shards from the static
  host. The consent copy, typed-name limits, cooldowns and retirement rules
  above still apply.
  - The host sees the client address, the extension origin and the shard
    prefix: two or three characters of one word, not the query.
  - Area search filters the fetched shard locally, so bounds never leave the
    device.
  - The API key, edge log handling and per-query service cost go away.
  - The publishing pipeline must still be atomic, with rollback.
- **Offline.** An optional user-started download of the full packed tiers
  (about 34 MB worldwide, less per region), kept in extension storage, so
  search works with no network.
- **Builder.** The map-server builder writes shards and packed tiers instead of
  the SQLite snapshot. Ranking stays in the client model shared with bundled
  summits (`src/maps/standalone/place-search-model.ts`).

## Component handoff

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

## Acceptance before shipping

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

## Verify the local implementation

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

## Audit closure ledger

| Status | Evidence |
| --- | --- |
| Fixed and verified | Closed-tab marker recovery, compass cancellation and Wikidata provenance. The bundled search covers catalog aliases, postal qualifiers, coordinates and wrapped bounds. Focused client and service tests cover consent, response order, bounded reads, duplicate names, cutoff order, typed results and snapshot rollback. Hidden hardware browser fixtures cover cold search, persistent selection, retry layout and consent at 1280×800 and 390×790, including 200% text on the narrow layout. |
| Intentionally not changed | Public hostname and existing API-key gate, native Peakbagger-page search, trailhead and park expansion, and verified feature geometry. |
| Changed but not fully proven | The implementation and fixture data do not establish worldwide coverage, production ranking or latency, live deployment cost, public edge privacy, store disclosures, native IME or screen-reader behavior. Full-index size is measured (2026-11-30, above); shard transfer latency from a real host is not. |
