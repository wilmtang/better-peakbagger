# Outdoor place search

This proposal builds on the standalone map’s coordinate control and live
viewport markers.

## Find and choose a place

The magnifier opens **Search places or coordinates** in the same toolbar
position. Type a summit name, paste coordinates, or enter a place and
region such as **Lake Serene, WA**. The panel opens before **Load map**,
so a person can choose where to start. Browsing suggestions leaves the
map in place. Selecting a result moves the camera and names the selection.

- **Search as you type.** Show bundled summit matches immediately from
  the entire catalog. A summit at a distant location can rank at the top
  even when the map is zoomed out. Accept full coordinate formats through
  the existing parser, including its supported map links. A valid point
  gets a **Go to coordinates** result. Names containing numbers, such as
  **K2**, reach the name index. Offer local guidance for an unsupported
  link or a definite coordinate error. Links and coordinate fragments
  stay on-device through submission.
- **Search more outdoor places.** Offer **Search online** in the results
  panel when the user enters a name and online search is off. Before
  activation, say **Sends typed place names to Better Peakbagger until
  this tab closes**. Online hints then appear as the user types, with
  **Turn off** in the results panel. Turning it off clears online hints
  while the chosen place stays on the map. **Load map** starts the map.
  The search panel has its own activation.
- **Show why each match is different.** Use a name and a second line such
  as **Lake · Snohomish County, WA**. Use the smallest verified locality
  in the source. A nearest-settlement label needs a sourced lookup.
  When names and localities are identical, show elevation, distance
  from the map center, or coordinates as a further cue. Searchable
  aliases and local language names help match what the user typed.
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

The mocks use illustrative terrain and result ordering. The two Lake
Serene labels show sourced locality cues even within the same county.
[Washington DNR near Index](https://wa100.dnr.wa.gov/north-cascades/mount-index) ·
[Snohomish County near Lynnwood](https://snohomishcountywa.gov/5388/Serene)

### What a selection opens

| Result | Map action and content |
| --- | --- |
| Bundled summit or confirmed Peakbagger ID | Center the summit at the existing dot threshold or closer, select its ring, and use the summit rail and applicable planning cards. |
| Mountain or pass | Center a named point and open a place summary. A mountain with an exact validated Peakbagger link can use the summit experience. |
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
coverage message. Search owns the selected place marker by stable ID,
including when a fresh viewport removes that ID from ordinary dots.

Represent a feature’s actual extent only from a later verified geometry
source matched by a stable identifier. Representative coordinates can
be far from an expected trailhead, shoreline or upstream reach. For
example, GNIS uses the mouth as the primary coordinate for streams it
records. [GNIS feature coordinates](https://www.usgs.gov/us-board-on-geographic-names/what-geographic-names-information-system-gnis)

### Keyboard, focus and feedback

Use an editable combobox with manual selection, a listbox and stable
option IDs. Keep focus in the field while Arrow keys change the active
option. Enter selects that option. With no active option it opens a
valid coordinate, refreshes an already-enabled online query, or keeps
bundled matches available. **Search online** is the dedicated activation
when online search is off. Escape dismisses the list and returns focus.
Preserve native editing keys
and wait for input method composition to finish before querying.
Touch targets are at least 44 CSS pixels high. The list can scroll at
enlarged text sizes. [WAI combobox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/)

Keep the field and scope action anchored when pending, empty, or
unavailable. Use one status announcement such as **Searching for more
places…**, **No matches in this area**, or **Online search unavailable**.
Only a completed query with zero applicable results reports no matches.
If offline, show **Bundled summits and coordinates are available**.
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
| Other outdoor places | Add waterfalls first. Verify demand and coverage before expanding to trailheads and parks. |

Keep official feature names intact. GeoNames groups rivers and creeks
under stream codes. Present the full name and use **Waterway** when
the record supplies no narrower type. Match both river and creek
qualifiers against that family. Show a more specific type when the
source supports it. Words that are part of a name, such as **Glacier**
in **Glacier Peak**, remain in the name match. [GeoNames feature codes](https://www.geonames.org/export/codes.html)

The index records source ID, display name, aliases, category, country,
administrative locality, representative point, source date, and verified
geometry references when available. Use current preferred names for
display. Historic names can match as aliases with the current label
shown. The local summit index also gains English and localized aliases
and region metadata from its Wikidata build. Render attributions with
place details and identify the snapshot used.

A GeoNames mountain can use a Peakbagger summit card when a verified
crosswalk supplies the ID. The same Wikidata item can carry the
GeoNames ID and the Peakbagger mountain ID. Validate one-to-one and
type-consistent mappings during the build. Treat all other search
results as their own source identities. [GeoNames ID on Wikidata](https://www.wikidata.org/wiki/Property:P1566) · [Peakbagger ID on Wikidata](https://www.wikidata.org/wiki/Property:P3109)

### Index and ranking

Use exact normalized keys and a SQLite FTS5 prefix index for name
candidates. Normalize Unicode, case, punctuation, common abbreviations
such as **Mt** / **Mount**, and an accent-folded match key while retaining
the original spelling. Use an indexed trigram lookup for likely typos on longer tokens, then
rerank a bounded candidate set by edit distance. That candidate lookup makes a typo such as **Rainer** reachable
even when the prefix index finds nothing. Validate a local prefix index
in a worker for fast bundled results. [SQLite FTS5](https://www.sqlite.org/fts5.html)

Apply a confidently parsed locality or explicit type/scope before
capping candidates. Rank exact canonical and exact alias matches first,
then ordered prefix matches, then plausible typos. Use the current
view as a soft preference for comparable matches after typed locality,
name and type. The starting Rainier view carries no preference until
the user moves or chooses a place. Stable source IDs break score ties.
The client preserves the highlighted option when new results arrive.
Across the date line, use wrapped longitudes for bounds, distance and
camera travel.

### Requests, rollout and privacy

Implement a single versioned read-only search endpoint in the
[independent server repository](../server-repository.md). Use a bounded
JSON request with the typed name and optional typed qualifiers. Add
bounds only after **Search this area**. Perform default view ranking
locally among the returned candidates. When the server reports a
truncated match set, offer **Search this area** and a typed locality
rather than presenting the partial set as complete.

Scope the worker to the exact packaged map page and a fixed HTTPS read
endpoint. Use credential-free, referrer-free fetches. Validate version,
IDs, type, coordinate ranges and text lengths, accept only defined data
fields, and build source links from validated IDs. Render returned
labels as plain text. Keep a short, size-bounded, per-tab search cache
keyed by normalized query, qualifiers, display language, exact frozen
bounds when scoped, and dataset version. Clear it when online search is
turned off. Disable raw query and bounds logging at the application and
edge. Typing and highlighting need only search. Selecting a place can
move the map and cause the usual already-authorized viewport requests.

Debounce remote queries by about 250 ms, keep one active request,
and cap each query at 96 characters, 12 results, 32 KiB of response,
and a two-second request deadline. Accept
short exact searches by explicit submission, and keep generic or partial
coordinate fragments local. A later response cannot replace a newer
query or selection. Share an explicit retry cooldown for rate limits
and leave the local options available. Publish completed data snapshots
atomically and retain the previous snapshot if coverage checks fail.

Hosting, service quotas, and coverage measurements are release gates.
A cold local summit search and coordinate paste work while the service is
being deployed or unavailable. Keep public community endpoints outside
the autocomplete path. The public Nominatim service excludes client-side
autocomplete in its usage policy. [OpenStreetMap Foundation usage policy](https://operations.osmfoundation.org/policies/nominatim/)

## Component handoff

Use a reusable Svelte `PlaceSearch` combobox for the input, result list,
scope controls, and status. Reuse the toolbar placement and the existing
coordinate parser. The data controller owns normalized queries, online
consent, cancelable requests, merges and ranking. Give the standalone
map a separate catalog-ID action for named results. Its current dot and
list action depends on membership in the settled viewport. The new
action can set the starting point before the renderer is ready, and
opens a named place without starting point inspection or auto-fetching
additional cards. [Coordinate control](../../src/maps/CoordinateSearch.svelte) ·
[Standalone page controller](../../src/maps/standalone/peak-map-page.ts)

## Acceptance before shipping

- Check landmark, obscure, duplicate, and distant exact queries across
  all six requested feature types. Include regions and scripts from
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
  is turned off.
