# Peakbagger peak dots on the 3D terrain view

The native 2D map draws small ring markers for the peaks in view — green for
climbed, pink for unclimbed, orange when nobody is signed in — and reloads
them from a server feed on every pan/zoom settle. The 3D terrain view now
mirrors that behavior end to end: the same feed, the same request parameters,
the same zoom cutoff, the same ring colors, and the same click-for-name-link
popup, on ascent pages, Full Screen BigMaps, and Peak pages. Peak pages also
pass their subject explicitly because the native `t=P` feed asks the server to
exclude that same peak; feed refreshes must never make the summit disappear.

## The native mechanism (discovered from MasterMap.aspx)

Peakbagger's own map page (`/map/MasterMap.aspx`) fetches its dot markers
from an async endpoint on every `load dragend zoomend`:

```
GET /Async/PLLBB.aspx?miny=&maxy=&minx=&maxx=&t=<mapType>[&pid=<peakId>][&cid=<climberId>]
```

```xml
<?xml version='1.0' encoding='UTF-8'?>
<ts>
  <t i="58603" n="Iron Mountain" a="43.858591" o="-103.433511" c="1" r="246"/>
  <t i="-114297" n="Peak 5000 (Prov)" a="43.893161" o="-103.410337" c="2" r="0"/>
</ts>
```

- `i` peak id (negative for provisional peaks), `n` name, `a` lat, `o` lon,
  `c` climbed flag, `r` prominence.
- Markers render only at Leaflet zoom ≥ 12 and are cleared below it ("the
  map covers too big an area").
- Rows with prominence below the page's `hj` URL parameter are dropped
  client-side; a missing prominence never passes (`parseInt` semantics).
- A box 1° wide or 0.45° tall, or larger, returns a valid but empty `<ts>`, at
  every latitude tried. Smaller boxes were complete: 385 to 418 rows matched
  the same ground read in quarters (signed in, `t=A`, 2026-12-29).
- Only map types `P/A/K/W/I/E/U/J/S` load peaks; group maps (`G`) never do.
  These are the peak-feed subset of the full native map-type table in
  [peakbagger-map-types.md](peakbagger-map-types.md), not every value accepted
  by `MasterMap.aspx`.
- `pid` (the page's subject peak, excluded server-side) is passed for
  `P/K/I/U/E`; `cid` personalizes the climbed flag: `c="1"` climbed (green
  `GreenCircle16.gif`), `c="2"` unknown/anonymous (orange
  `SmallOrangeCircle.gif`), anything else unclimbed (pink
  `PinkCircle16.gif`). All three gifs are 16×16 hollow rings; the exact ring
  colors are `#00ff00`, `#ffcc33`, and `#ff6699`.
- Each marker's popup is a link to `peak.aspx?pid=<id>` opening in a new tab.

Verified against the live page source (Wayback capture of MasterMap.aspx,
December 2025 — the Leaflet, Google, and Bing renderers in it implement
identical semantics) and an archived real `PLLBB.aspx` response.

## How the 3D view mirrors it

Data flows through the existing analyzer → bridge → frame message channel;
the extension-origin frame never contacts peakbagger.com itself:

1. **Frame runtime** (`src/terrain/terrain-frame-runtime.ts`): on every camera settle (debounced
   `moveend`) it posts a `peaksRequest` with the visible bounds. No request
   below MapLibre zoom 11 — the same ground area as Leaflet 12 (512px vs
   256px tiles) — and the dots are cleared instead. A pitched camera's raw
   bounds stretch to the horizon, so the request is clamped to a multiple of
   the straight-down viewport around the camera center, and never exceeds
   0.99° by 0.44° (`PEAK_FEED_SPAN`), just under the feed's size limit.
2. **Bridge** (`src/terrain/terrain-map.ts`): forwards `peaksRequest` to the page and
   the `peaks` reply back — nothing else.
3. **Coordinators** (`src/gpx/gpx-analyzer.ts`, `src/maps/big-map.ts`,
   `src/maps/peak-map.ts`): answer via the
   shared `src/maps/peak-markers.ts` client, which reads `t`/`d`/`c`/`hj` from the
   same-origin MasterMap iframe URL and issues the *identical* request the
   native 2D map would make (single-flight: a newer camera position aborts
   the in-flight fetch). Surfaces without a native peak feed — group maps, a
   missing iframe — answer `unavailable` once and the frame stops asking.
   The decoded XML stops at 512 KiB, and the flat feed stops at 2,000 source
   rows/tags before `DOMParser`; declarations that could define or expand
   entities are rejected. The separate 400-marker display cap still keeps the
   most prominent validated rows.
4. **Frame render**: replies are re-validated all-or-nothing (like the route)
   and drawn as terrain-positioned MapLibre Marker buttons in the native
   colors above the route, with a click popup carrying the peak name as a link
   built from the validated integer id only. The button owns pointer, click,
   and keyboard activation; MapLibre's layer-scoped events are never used.
   A refresh keeps unchanged dots and closes a popup only if its own dot changed.
   The validated Peak-page subject is merged back after each replace-style
   feed reply; everything else fails closed to "no dots" — the terrain view
   never breaks because of markers.

### Clicking a dot on a pitched camera

The normal MapLibre 6 path renders each ring as a fixed 17px button through
`Marker`. MapLibre positions that DOM element with its terrain-aware transform,
while the button supplies an exact pointer and focus target. The retained
circle-layer fallback uses the frame's bounded `peakFeatureAt()` screen-space
scan only if a reduced MapLibre-compatible API has no `Marker` constructor.

MapLibre's layer-scoped `click`/`mouseenter` events cannot be used here: with
terrain enabled, the library resolves the clicked pixel to a map location by
reading the *terrain surface* under the cursor (its coords framebuffer), then
queries features near that ground point. The rings, though, are billboards
drawn in screen pixels around a terrain-elevated anchor. Straight down the
two coincide, but as the camera pitches toward horizontal, the ray through a
ring's pixels grazes the summit and strikes ground far behind it — or the
sky. The resolved ground point then lands tiles away from the peak, the
peak's tile is never queried, and the click and pointer cursor go dead — the
effective click area shrank with tilt until the dots were unclickable
near-horizontal.

The DOM ring and fallback circle both derive size and color from
`PEAK_MARKERS`. The normal marker remains a constant-size billboard like the
native 16×16 gif; the fallback sets `circle-pitch-scale: 'viewport'` and derives
its hit radius from the same `radius + strokeWidth` plus `hitSlopPx`.

### Privacy

No new origin and no new request shape: the extension only queries the same
same-origin Peakbagger endpoint the native 2D map queries, with the same
parameters the page itself supplies (including the climber id that the map
URL already carries). Requests happen only while the 3D view is open and only
for the area being looked at — which is the request the 2D map would have
made for the same view. Nothing is persisted.

### Why it does not share the standalone map's cache

The standalone map keeps Peakbagger's replies for a week
([cached areas](standalone-peak-markers.md#cached-areas)). The 3D view asks
again after each camera move instead, because the two kinds of reply differ:

- These dots show climbed status. The cache does not store it, and a week-old
  copy would show a peak as unclimbed after its ascent was logged.
- With `pid`, the server leaves out the page's subject peak. Stored as a
  complete area, that reply would say the peak does not exist.

Reading the cache is not the obstacle. A content script's own IndexedDB belongs
to peakbagger.com, but it can ask the background worker, and the 3D frame is
itself an extension page.

### Changing how the markers look

All knobs live in the `PEAK_MARKERS` spec at the top of
`src/terrain/terrain-frame-runtime.ts` — zoom cutoff, debounce, count cap, bounds clamp,
per-state colors, ring geometry, and hit slop. `replacePeakMarkers()` builds
the normal terrain-aware buttons; `buildPeakLayers()` produces the API-reduced
circle fallback with the same data-driven colors. Recoloring or resizing must
keep those two representations and the fallback hit radius derived from that
single spec; requesting, validation, and popup wiring remain unaffected.

## Known limitations

A convenient real-world test case for items 0 and 1 is
[Silver Tooth, WA](https://www.peakbagger.com/peak.aspx?pid=36344): a
serrated ridge of tightly clustered spires whose knife-edge relief makes
DEM zoom levels disagree hard about every apex. Its Peak-page 3D view is
where the marker-motion reports came from that led to the held-verdict
behavior and the rise leash below.

0. **A dot's height is never computed here — and its position is snapped to
   the rendered summit.** The feed's features carry only lat/lon; MapLibre's
   Marker transform projects each ring against the same Mapterhorn terrain
   the mountains use, with exaggeration 1. But three
   "summits" can disagree: the database coordinate, the DEM's rendered high
   point (finite DEM resolution smooths and shifts sharp peaks), and the
   true summit where a GPS track converges. A database coordinate a few
   dozen meters off lands the ring visibly downslope at high zoom and pitch
   (the 2D map draws the identical data — flat tiles just cannot betray
   the offset). So `src/terrain/summit-snap.ts`, shared with the standalone
   map, walks each dot uphill on the
   rendered terrain (`map.queryTerrainElevation`, shrinking compass
   strides) to the local DEM maximum, within two leashes.
   Everything fails closed to the feed's coordinates: an unreadable start
   (MapLibre reports 0 for an unloaded DEM tile, indistinguishable from the
   sea) never climbs, and a resting point that the ground keeps rising past
   is a neighboring, bigger mountain's flank — not this dot's summit — so
   it is rejected. The leash is two-dimensional: horizontal
   (`LEASH_M`, 100 m from the feed coordinate) and vertical
   (`RISE_M`, 100 m of gain above the feed point's own terrain — the
   feed carries no peak elevation, so that is the only vertical reference
   there is). The vertical leash closes the case the keeps-rising guard
   cannot see: a taller neighboring spire whose own genuine apex sits
   *inside* the horizontal leash. The monotone-uphill walk can never cross
   a col, but a feed coordinate landing on such a neighbor's flank would
   legitimately summit it — and no plausible coordinate error times any
   plausible smoothed-DEM slope gains 100 m, so that climb (or a DEM
   spike) is rejected to the feed coordinates instead. Two dots within
   one leash of the same apex can still stack at similar heights;
   the nearest-center hit test still separates their clicks. The popup
   anchors at the snapped point; the link and name are untouched data.
   Verdicts are cached per peak (bounded, least-recently-used, cleared with
   the map): `queryTerrainElevation` reads whatever terrain tiles are
   loaded, and tilting the camera can change their resolution — on a
   knife-edge ridge the coarser DEM's apex sits somewhere else entirely,
   so an uncached dot wandered with every tilt. A verdict is re-opened only
   after crossing into a higher integer zoom level, where a finer terrain
   sample may be available. When that crossing outruns the DEM stream and
   the re-climb starts unreadable, the previous verdict keeps rendering
   (at its old zoom, so the next batch retries) — it used to fall back to
   the raw feed coordinates, hopping the dot off the summit and back
   across two settles on every zoom-in. That caching also makes every
   settle after a readable verdict free of climbing; an unreadable start
   with no prior verdict is missing data, not a verdict, and retries on
   the next batch.
1. **A dot can still slide on screen during a tilt or zoom — its height is
   the terrain's.** The snap cache pins a dot's geographic anchor: panning
   and tilting never change its lat/lon, and only a higher integer zoom may
   refine it (one deliberate hop onto the finer DEM's apex, delivered with
   the next feed batch). What cannot be pinned is the anchor's *rendered
   elevation*: MapLibre reprojects the Marker from whatever DEM tiles are
   currently loaded, and the terrain source runs its own LOD
   setting — `(6, 1.5)`, looser than the drape's `(4, 3)`, because the DEM
   source sizes the render-to-texture grid (see the LOD constants in
   `src/terrain/terrain-frame-runtime.ts`). A small tilt or a zoom can therefore swap the
   DEM under a peak a whole level; the mountain reshapes, the ring is
   re-elevated with it, and on a pitched camera that height change projects
   as a slide across the screen — most visible on knife-edge ridges, where
   DEM resolutions disagree the most. The ring and the terrain move
   together (a ring can never float), but relative to the previous frame's
   summit it can appear to jump. Eliminating this would mean pinning the
   terrain source's LOD, multiplying DEM fetch and meshing cost for every
   view; it is a known, accepted artifact of streamed terrain.
2. **The clamped far field.** At high pitch, dots load for roughly 3× the
   straight-down viewport around the camera center, not all the way to the
   horizon (where they would be sub-pixel anyway). A large window near zoom 11
   reaches the feed's size limit first, so dots stop at a box 0.99° by 0.44°
   around the camera center and the far edges have none. Panning re-requests,
   so the near field is always populated.
3. **Covered dots fade; they do not disappear.** A dot whose summit is behind
   terrain drops to 0.2 opacity and stays clickable, here and on the standalone
   map. MapLibre tests the anchor against the loaded elevation data and ignores
   terrain within the last 1% of the camera distance, so a summit snapped as
   above rarely fades itself. A dot that keeps its database point, because the
   snap found no summit within its leashes, can still fade when you zoom in on
   a summit that is in plain view. The standalone map snaps when the map comes
   to rest with every tile loaded, so a slow layer delays it; its 2D view keeps
   the database points. A keyboard-focused dot stays opaque to keep its focus ring
   readable. The circle fallback has no such state: terrain can hide its rings.
4. **A capped feed keeps the most prominent peaks.** The native map renders
   everything the feed returns; the 3D view caps at 400 markers (prominence
   priority) as a defensive budget, same spirit as the route point budget.
5. **Group BigMaps show no dots** — deliberate native parity, not a gap.
6. The billboarded peak-name **labels** PoC (vendored glyphs, symbol layer)
   lives on `feat/3d-peak-labels-poc` and is complementary: dots + popup here
   use DOM markers (with a circle fallback) and need no glyphs.

## Verified

- Unit coverage pins the shared client's URL, context, and XML semantics; frame
  validation and stale-reply rejection; zoom cutoff and popup safety;
  screen-space hit testing; summit snapping and held-verdict behavior; bridge
  forwarding; and coordinator behavior for ascent and group maps. The current
  suite result belongs in CI, not this design note.
- Hidden real-browser check (`scripts/verify-terrain-visual.mts`, headless
  Chrome on the real GPU — the renderer is asserted and a software fallback
  refused — synthetic Peakbagger + synthetic PLLBB feed): feed queried with
  native parameters only after entering 3D, climbed ring found on the
  composited page output by pixel color, click on the found ring opens the
  correct popup, then a right-drag pitches the camera past the 80° clamp and
  the re-settled ring, now behind the synthetic mountain, must fade to 0.2,
  show the pointer cursor on hover and open the
  correct popup from a click on its upper half — the pixels whose
  behind-the-billboard terrain is farthest away, where layer-scoped events
  failed hardest. Zooming out clears dots and popup, and a group BigMap
  never queries the feed.
- `npm run verify -- browsers` covers both real manifests and content-script loads;
  `npm run verify -- terrain firefox` adds Firefox GPU interaction coverage. See
  [development.md](development.md) for what each check can establish.
