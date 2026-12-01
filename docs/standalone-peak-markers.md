# Summit dots on the standalone map

The popup opens the extension’s map tab. Choose **Load map** to start the
basemap and load the peak snapshot. At MapLibre zoom 11 and higher, the map
draws bundled peaks for the visible area first. It then asks Peakbagger for
additional peaks when the camera settles. Peakbagger’s native 256-pixel map
uses zoom 12 for approximately the same scale.

## Live peaks

The request uses Peakbagger’s native `/Async/PLLBB.aspx` map endpoint with the
four edges of the current viewport and `t=A`. A view crossing the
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

The merge adds only IDs absent from the full bundled snapshot, so bundled
names and positions win. Bundled dots fill the view first, up to 400 by
prominence. The feed’s prominence determines which live-only results take
any remaining space. Their names are alphabetized after the bundled rows. The count includes
every distinct live-only result, even one that is not drawn. Live-only dots
keep only Peakbagger’s name, position and link. The summit rail omits the
elevation and Wikidata lines for them, and cards that need an elevation or
country stay hidden: Summit Cloud Cover needs an elevation and the snow card
needs a known US location. The feed’s per-account climbed flag is ignored.

The viewport and live results stay in memory. Changing the view keeps the
previous reply’s live-only dots that remain in view until the new view’s
reply replaces them, so a pan, resize or rail toggle does not blink them
off. Carried dots expire ten minutes after their reply, when the view
zooms below the dot threshold, and when Peakbagger asks for verification;
a reply older than ten minutes is also fetched again for its own view, for
example after returning to a cached page. An open summit detail remains
available. A rate-limited, empty, or invalid reply leaves the bundled dots
and any carried live dots in place.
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
