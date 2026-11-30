# Summit dots on the standalone map

The popup opens the extension’s map tab. Choose **Load map** to start the
basemap and load the peak snapshot. At MapLibre zoom 11 and higher, the map
draws bundled peaks for the visible area first. It then asks Peakbagger for
additional peaks when the camera settles. Peakbagger’s native 256-pixel map
uses zoom 12 for approximately the same scale.

## Live peaks

The request uses Peakbagger’s native `/Async/PLLBB.aspx` map endpoint with the
four edges of the current viewport and `t=A`. A view crossing the
antimeridian uses two narrow boxes. One viewport lookup runs at a time, with
at least a second between starts. Panning, zooming away, hiding the tab, or
losing WebGL cancels obsolete work. The shared Peakbagger cooldown applies to
either request path. A superseded reply cannot replace the current dots.

The worker checks the extension page and sends a bounded read using eligible
browser-managed cookies. After a login refusal or Cloudflare challenge, it
can retry the same box through an existing, loaded Peakbagger tab in the same
window, privacy mode, and cookie store. Following a successful retry, the map
prefers that path while the tab is available. Private and Firefox container
tabs start with a matching site tab. The request uses the site’s normal
verification flow. **Peakbagger** by the live status opens the site when the
user chooses it. Complete the check there and choose **Refresh** in the map.

The merge adds only IDs absent from the full bundled snapshot. Bundled
names and positions keep their priority, and bundled rows keep their order
when new results arrive. Up to 400 dots are shown per view, with the available
space going to the most prominent additional results. Live-only dots have
the name, position, and link supplied by Peakbagger. Cards that require a
known elevation or country use those inputs only when available.

The viewport and live results are held in memory. A blocked, empty, or
invalid reply leaves the bundled dots available. The renderer draws both
sources through the same marker and selection paths. Right-click uses the
existing point inspector because the marker feed supplies a viewport list
and has no point readings. [Map overlays and point inspection](map-layers.md)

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

The build packages the committed file. Users get the new snapshot with the
extension update. The date shown in the map is the snapshot date.

[Catalog generator and SPARQL query](../scripts/refresh-peak-catalog.mts)
