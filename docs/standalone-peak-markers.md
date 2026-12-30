# Summit dots on the standalone map

The map is an [experimental feature](settings-storage-and-sync.md#experimental-features),
off by default in store installs. Once it is on, the popup opens the extension’s map tab. Choose **Load map** to start the
basemap and load the peak snapshot. Once you have allowed location, the map
opens near you by itself. At MapLibre zoom 11 and higher, the map
draws bundled peaks for the visible area first. It then asks Peakbagger for
additional peaks when the camera settles. Peakbagger’s native 256-pixel map
uses zoom 12 for approximately the same scale.

## Live peaks

The request uses Peakbagger’s native `/Async/PLLBB.aspx` map endpoint with the
four edges of the current viewport and `t=A`. Peakbagger answers a box 1° wide
or 0.45° tall, or larger, with a valid empty list, so a lookup covers at most
0.99° by 0.44° around the camera center. The worker refuses anything larger.
In a very large window or a tilted view, ground outside that box keeps its
bundled and saved peaks until the camera moves closer. A view crossing the
antimeridian uses two narrow boxes. Lookups run only while the WebGL map is
ready, and each waits briefly after the bundled dots paint so they always
appear first. One viewport lookup runs at a time across all map tabs, with at
least a second between starts, through the request scheduler shared with
activity capture. The shared Peakbagger cooldown applies to either request
path. Below zoom 11 no lookup runs. Moving the camera, hiding the tab,
leaving the page, or losing WebGL cancels obsolete work. A superseded reply
cannot replace the current dots.

The worker accepts the request only from the packaged map page. In an
ordinary window it fetches each box directly with the browser’s Peakbagger
cookies. After a login refusal or Cloudflare challenge, it retries the same
box through an already-loaded Peakbagger tab in the same window, privacy mode
and cookie store, never a tab that activity capture opened. Either path reads
with an 8-second deadline, a 512 KiB response cap and no redirects, and the
whole lookup stops after 20 seconds. After a tab read succeeds or a lookup
needs verification, later lookups try a matching Peakbagger tab first and
read directly when none is eligible. A successful direct read restores
direct-first lookup. A private window or Firefox container
has no eligible extension session, so it reads only through a matching tab.
The extension never completes a challenge itself.

When no matching tab exists or the challenge persists, the status reads
**Verify on Peakbagger, then refresh** and automatic lookups pause. The
**Peakbagger** link beside it opens the site in a new tab. Complete the check
there and choose **Refresh** in the map. That action can also resume the
shared activity-capture queue after a challenge. Activity capture has its
own retry action. A rate limit shows **Peakbagger is busy** and disables
**Refresh** until the shared cooldown ends, then checks the current view
again once. If the map is briefly moving or resizing, that check waits for
it to settle; a repeat limit for the same view waits for a pan or Refresh.

Peakbagger's position wins for every peak it lists. The bundled Wikidata
coordinates can be tens of meters off, or more. A bundled peak keeps its name,
elevation and Wikidata link, and stays at its bundled position until a reply
lists it. A reply more than 5 km away means Wikidata links the wrong peak, so
the bundled peak stays put and Peakbagger's is listed separately under its own
name. An open summit moves with its dot, while its open cards keep the position
they started with. Bundled dots fill the view first,
up to 400 by prominence. The feed’s prominence determines which live-only
results take any remaining space. Their names are alphabetized after the
bundled rows. The count includes every distinct live-only result, even one
that is not drawn. Live-only dots keep only Peakbagger’s name, position and
link. The summit rail omits the elevation and Wikidata lines for them, and
cards that need an elevation or country stay hidden: Summit Cloud Cover needs
an elevation and the snow card needs a known US location. The feed’s
per-account climbed flag is ignored.

In 3D a dot, and the name on it, moves up to 100 m to the summit the terrain
draws, as on the Peakbagger page map, so its own crest does not cover it
([how it is found](3d-peak-markers.md#known-limitations)). The rail, links and
cards keep the database point, and so does the dot in 2D.

### Cached areas

A request asks for a box, so the [cache](../src/maps/standalone/peak-map-live-cache.ts)
stores boxes: each reply is kept as the area it covered and every peak listed
inside it. A lookup is the view, capped at 0.99° by 0.44° around the camera
center. When stored areas together cover it, no request is made, so zooming in
or panning back is answered at once.

A lookup that is only partly covered is requested again in full, not just its
missing parts. One request is kinder to Peakbagger's rate limit than several
small ones, and it also refreshes the ground already stored.

A new reply replaces the ground it covers, so stored areas never overlap and a
peak missing from a newer reply disappears. Areas stay rectangles: what is left
of an older one is split into up to four, a full-height strip on the west and
east and the parts south and north of the cut. Each part keeps its original age
and the peaks inside it. The coverage check splits a lookup the same way.

Areas last seven days in extension-origin
[IndexedDB](../src/maps/standalone/peak-map-live-store.ts), across map tabs and
browser restarts. Expired areas are deleted the next time the map opens or
saves a reply. A private window keeps areas only in the page. The cache holds
up to 3,000 areas and 30,000 peaks and drops the oldest first. **Refresh** always asks again. Verification requests, rate limits and
failed or invalid replies leave stored areas in place, so a pan, resize or rail
toggle does not blink dots off. While a verification or cooldown is pending, the
status says so even over stored ground, because the next new area needs it. An open summit detail remains available.
The renderer draws both sources through the same marker, list and selection
paths. Live dots are not a point-inspection layer: the feed lists summits in
a box and has no reading for a clicked point, so right-click keeps the
existing point inspector. [Map overlays and point inspection](map-layers.md)

Peakbagger runs the live endpoint and controls session availability and
request limits. The bundled snapshot provides coverage when the live source
is unavailable. [Peakbagger terms](https://www.peakbagger.com/help/TermsOfService.aspx)

## Update the Wikidata mapping

The snapshot starts with Wikidata items that have a
[Peakbagger mountain ID](https://www.wikidata.org/wiki/Property:P3109) and a
[coordinate location](https://www.wikidata.org/wiki/Property:P625).
For example, [Mount Rainier](https://www.wikidata.org/wiki/Q194057#P3109) maps
to Peakbagger ID `2296`. The generator uses the explicit identifier and
Wikidata’s English label and coordinates. It includes elevation, prominence,
and a US coverage flag when supported by the record. It drops conflicting
identifiers and coordinates. Negative Peakbagger IDs represent provisional
peaks and are accepted.

1. Check the intended summit on Wikidata and Peakbagger. Correct the
   upstream Wikidata ID or coordinates when the mapping is wrong.
2. After Wikidata Query Service reflects the correction, run the refresh
   from the repository root.

   ```sh
   node scripts/refresh-peak-catalog.mts
   ```

   The same script accepts a saved TSV export from its SPARQL query. Pass the
   export date if it was captured on a different day.

   ```sh
   node scripts/refresh-peak-catalog.mts /path/to/export.tsv YYYY-MM-DD
   ```

3. Review the diff in
   [the generated catalog](../src/maps/standalone/peak-catalog.json) and
   verify any corrected IDs. The generator preserves the previous snapshot
   when counts are unexpectedly low or the Mount Rainier reference is
   missing. Run the catalog checks and commit the generated file.

   ```sh
   node --test test/maps/standalone-peak-catalog.test.mts
   ```

4. Refresh the separate summit search metadata after regenerating the catalog.
   The companion file adds Wikidata aliases and locality labels for accepted
   catalog IDs. It takes the catalog's date. Search can still use canonical
   summit names if this companion file is missing or from a different snapshot.

   ~~~sh
   node scripts/refresh-peak-search.mts
   ~~~

   The script also accepts a saved TSV from its search-metadata query. Commit
   both generated files together. The extension build packages them for the
   next update.

[Catalog generator and SPARQL query](../scripts/refresh-peak-catalog.mts) ·
[Search metadata generator](../scripts/refresh-peak-search.mts)

## Offline place search

The standalone map includes the full outdoor snapshot, separate from the
Wikidata summit catalog and live dots. Search works before **Load map**.
It includes mountains and volcanoes, passes, lakes, reservoirs, glaciers,
waterways and waterfalls. Try **Emmons Glacier**, **Lake Serene, WA** or
**pass: Chinook**. Within a selected area or region a category alone works,
including **lakes, WA**. Press Enter for a one-character query. Selecting
a result still leaves loading imagery and requesting weather up to the user.

The 2026-12-22 snapshot contains 2,214,572 places, 977,104 distinct alternate
spellings and 6,712 validated Peakbagger links in 46,229,708 compressed bytes.
The first name or category lookup starts a dedicated worker. It verifies each
packaged file against the built-in length and SHA-256 before bounded inflation.
The four tables expand to about 107 MB plus lookup offsets and decoded
localities. Closing the panel releases the worker. The tab keeps the current
results for navigation. A failed read leaves catalog and coordinate search
available and never falls back to an online lookup.

The [builder](../scripts/build-bundled-places.py) indexes every normalized
word and unspaced position under a three-code-point prefix. Each list holds
delta-coded row numbers. The worker picks the smallest candidate list,
checks all words against one spelling, applies type, locality and bounds,
and keeps up to 12 matches. Category-only searches filter compact columns
directly. No continent filter or popular-key cutoff removes source records.

### Refresh the worldwide snapshot

Ordinary builds and tests use the checked-in files. Refreshes require Python
3.14 or later and the sibling `places` builder (revision
`4610ff6a0c0cd68f1608d13de52769b9074f58ee` for this snapshot). Its reader,
coverage thresholds and Wikidata query define the supported data. Keep raw
sources outside the extension. From the extension repository, set `DATA` to
an empty scratch directory and `SNAPSHOT` to the GeoNames extract date in UTC.

```sh
for file in allCountries.zip alternateNamesV2.zip countryInfo.txt admin1CodesASCII.txt admin2Codes.txt
do
    curl -fsSL --remote-time "https://download.geonames.org/export/dump/$file" -o "$DATA/$file" || exit 1
done
curl -fsSL -G https://query.wikidata.org/sparql \
    -H 'Accept: text/tab-separated-values' \
    -H 'User-Agent: better-peakbagger-places-builder (https://github.com/better-peakbagger/places)' \
    --data-urlencode query@../places/crosswalk.sparql -o "$DATA/crosswalk.tsv"
PYTHONPATH=../places python3 scripts/build-bundled-places.py "$DATA" "$DATA/built" --date "$SNAPSHOT"
```

Check the source hashes, counts and byte totals in `dataset.json`. Replace
all five files in `src/maps/places-data/bundled/` together, update the date
in the acknowledgements and record the new sizes here. Run the bundled
place tests against a fresh build, then the standalone map outdoor search
cases and real extension checks. The corpus in
`test/fixtures/place-search/worldwide.json` comes from the sibling builder's
`acceptance/queries.json`.
