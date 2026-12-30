# 3D map architecture and runtime contract

This is the maintained design for Better Peakbagger's opt-in 3D terrain map.
It describes the shipped runtime, its trust boundaries, and the invariants a
change must preserve. Historical investigations and completed audits in the
[archived records](plans/README.md#archived-records) explain how individual decisions were reached, but they are
not runtime specifications.

The shared [Layers menu](map-layers.md) at the upper-left owns independent
Sentinel, slope, public-land and SNOTEL overlays across native and 3D maps.
`src/maps/map-layers.ts` owns the outer session; `sentinel-session.js` owns each
active renderer's capture catalog and status. The frame's basemap picker stays
at the upper-right, matching the native map's separate basemap selector.
Both engines use `src/maps/sentinel-core.ts` for bounded capture validation.
Microsoft Planetary Computer serves natural-color imagery directly over CORS;
no account, proxy, new host permission, or persistent imagery cache is needed.
Only a selected layer starts requests. Searches cover the last 30 days, split
at the dateline, time out after 15 seconds including body reads, and refuse
truncated or oversized catalogs. Up to eight scenes from the same satellite
pass cover the view; selecting a dated capture keeps that pass through pans.
Opening 3D from a dated Leaflet capture preserves that choice using a validated
pass identity; it never forwards page-owned tile URLs or catalog responses.
The latest choice prioritizes a pass covering the viewport center, then time.
Capture dates and clocks use the map center's mountain-local timezone, resolved
offline through `src/time/mountain-time.ts`, with DST at the capture instant and
a labelled longitude estimate if timezone lookup fails. Pass identities retain
their original UTC timestamps.
Capture choices include a compact cloud percentage from the same catalog data;
unknown cloud cover appears as `☁ ?`. Full timestamps, timezone labels, and cloud
descriptions remain in option tooltips and accessible labels without widening
the selector. The latest choice omits the year in its visible date only.
The layer's 11-by-11 footprint sample reports estimated geographic coverage of
the scenes actually rendered. Scene-wide cloud metadata is averaged separately
and never presented as viewport cloud cover or clear-pixel coverage. Tiles are
limited to native zoom 14, with overzoom allowed; Sentinel-2 visible bands have
10-metre resolution. Switching away, suspension, and teardown cancel searches
and remove only extension-owned imagery. The Leaflet layer leaves the native
basemap underneath and never changes the selected native basemap.

The short mental model is:

> A Peakbagger page owns the subject and native 2D map, an isolated extension
> bridge owns consent and the iframe, and an extension-origin MapLibre frame
> owns rendering. Every boundary validates again, and native 2D remains the
> fail-safe.

## Non-negotiable invariants

An implementation or review should start with these, not with MapLibre API
details:

1. **3D is opt-in.** The extension does not contact a terrain or basemap
   provider until the user has enabled 3D. After enablement, hovering or
   focusing an idle 3D toggle may prefetch a bounded DEM tile set because that
   is an explicit intent signal.
2. **Native 2D is the fail-safe.** The native map stays visible through boot.
   It is hidden only after the frame reports `loaded`, and every fatal boot or
   renderer failure restores it.
3. **Elevation is required; imagery is optional.** Mapterhorn DEM tiles build
   the surface. A raster drape or vector basemap can fail without taking down
   valid terrain. Elevation the provider does not have is not the same as
   elevation that failed: an absent tile costs resolution and nothing else,
   while a view with no elevation at all returns to 2D rather than paint a flat
   plane where a mountain is.
4. **No raw GPX enters the renderer.** Route views receive bounded
   coordinate-only segments and validated display metadata. They do not
   receive GPX XML, timestamps, GPX elevations, activity metadata, or device
   fields.
5. **The three page surfaces share one terrain lifecycle.**
   `src/terrain/terrain-coordinator.ts` owns state transitions, timeouts,
   camera handoff, terrain-compass updates, optional accepted-view notification,
   and failure recovery. The analyzer and Full
   Screen Map also share `src/gpx/map-frame-lifecycle.ts` for native MasterMap
   identity: late insertion, reload, replacement, and removal must rebind every
   Leaflet consumer rather than expire on a polling budget. Surface modules
   still own subject identity, geometry collection, consent-pending state, and
   native-map DOM.
6. **Every `postMessage` boundary is untrusted.** Tags and direction fields are
   necessary routing hints, not authorization. Receivers also check the event
   source and origin and validate the bounded payload. Opening/resuming terrain
   and warming its cache additionally require a short-lived, one-use capability
   minted by the worker for a trusted toggle action observed in the isolated
   world.
7. **Page JavaScript never receives extension privileges.** MAIN-world code
   cannot access storage or runtime messaging. It asks the isolated bridge to
   perform the small extension-owned operations it needs.
8. **The extension-origin frame never fetches authenticated Peakbagger data.**
   Peak dots are requested by the page-world coordinator with the page's
   existing same-origin session, then relayed as validated records.
9. **Returning to 2D is bounded.** An active stop asks the frame for its latest
   center and zoom, but a missing reply cannot trap the user; the coordinator
   falls back after one second.
10. **No change is verified by one green command.** Browser fixture pages, a real unpacked
    extension, and a hardware-GPU terrain run cover different failure classes.

## Runtime topology

```mermaid
flowchart LR
    subgraph peakbagger["Peakbagger tab"]
        native["Native 2D Leaflet map"]
        page["MAIN-world surface coordinator"]
        bridge["Isolated terrain bridge"]
        mount["Shared map viewport"]
    end

    subgraph extension["Extension origin"]
        frame["terrain/terrain.html"]
        maplibre["Packaged MapLibre 6 + module worker"]
        cache["DEM CacheStorage + local LRU index"]
        worker["Background worker prefetch"]
    end

    page -->|"validated subject + init payload"| bridge
    bridge -->|"trusted action + create / resume iframe"| mount
    mount --> frame
    frame --> maplibre
    maplibre --> cache
    page <-->|"same-origin native map state"| native
    frame -->|"bounded peak request"| bridge
    bridge --> page
    page -->|"same-origin PLLBB request"| peakbaggerFeed["Peakbagger peak feed"]
    bridge -->|"one-use capability + bounded prefetch hint"| worker
    worker --> cache
    cache --> dem["Mapterhorn DEM"]
    maplibre --> imagery["Selected raster provider or Maptoolkit"]
```

The renderer is not placed in the page's MAIN world. MapLibre needs a stable
origin, packaged module worker, WebGL2 context, and extension-origin
CacheStorage. Its ESM main module is imported directly by the native terrain
frame. A guarded build patch makes MapLibre 6.13.0's terrain texture grid use
the same LOD callback as its DEM downloads; the worker and shared module stay
as local, unmodified package artifacts. The extension-owned iframe provides those
consistently in Chrome and Firefox without giving the host page extension APIs.

## Which module owns what?

| Module | World | Owns | Must not own |
| --- | --- | --- | --- |
| `src/gpx/gpx-analyzer.ts` | MAIN | Ascent GPX coordinate extraction, chart highlight, selected-point Sun/Moon state, native MasterMap integration, Analyzer-specific messages | Storage, frame creation, generic terrain lifecycle |
| `src/gpx/map-frame-lifecycle.ts` | MAIN helper | Condition-based MasterMap insertion/reload/replacement/removal identity events shared by Analyzer and BigMap | Leaflet overlays, terrain state, or subject validation |
| `src/maps/big-map.ts` | MAIN | Full Screen route/peak identity, native layer detection, group colors and ascent links, native map DOM | Storage, renderer internals, duplicate lifecycle logic |
| `src/maps/peak-map.ts` | MAIN | Peak-page identity agreement, summit focus, embedded map context, page-local map size, summit Sun/Moon state | Extension storage, renderer internals, duplicate lifecycle logic |
| `src/terrain/terrain-coordinator.ts` | MAIN | `idle`/`loading`/`active` lifecycle, toggle UI, timeouts, camera round trip, terrain compass, accepted bearing callback, recovery | Subject discovery, solar calculation, privileged APIs, provider requests |
| `src/terrain/terrain-lifecycle.ts` | pure | Parked-frame keep-alive shared by runtime teardown and generated reviewer metadata | DOM, settings, provider requests |
| `src/terrain/terrain-map.ts` | isolated | Feature gate, trusted consent UI, trusted toggle-event activation, frame creation/parking, page↔frame relay, prefetch relay | Page-owned Leaflet globals, rendering |
| `src/terrain/terrain-frame.ts` | extension iframe entry | Independent settings recheck and MapLibre/runtime composition | Payload handling, authenticated Peakbagger fetches, settings writes |
| `src/terrain/terrain-frame-runtime.ts` | extension iframe runtime | Capability consumption, MapLibre composition, DEM protocol, in-view tilt tile warming, route/highlight layers, terrain-positioned peak markers, drape choices, WebGL failure detection | Authenticated Peakbagger fetches, settings reads or writes |
| `src/terrain/frame-protocol.ts` | extension iframe helper | Validation of every page→frame payload: routes, focus, route style, tile URLs, drapes, attribution and peaks | Frame state beyond the parent origin |
| `src/maps/engine/*` | extension-origin helper | Shared MapLibre construction and defaults (`create-map.ts`), measured tile LOD (`tile-lod.ts`), the credential-free catalog raster protocol (`raster-protocol.ts`) and protocol ownership (`protocols.ts`) | Surface UI or provider choice |
| `src/maps/catalog/basemaps.ts` | pure, every world | The basemap catalog: templates, zoom ceilings, LOD policy, credits, surfaces and the remember rule | DOM or extension APIs |
| `src/terrain/terrain-basemap.ts` | MAIN/pure helper | Convert compatible Leaflet raster layers and known menu choices to bounded drape specs | Fetching or assuming a layer is CORS-compatible |
| `src/terrain/terrain-camera.ts` | pure helper | Validate and convert Leaflet↔MapLibre center/zoom | Bearing or pitch persistence |
| `src/terrain/terrain-compass.ts` | page UI helper | Continuous shortest-arc bearing display and reset affordance | Camera state |
| `src/terrain/summit-snap.ts` | extension-origin helper | Peak dot placement on the drawn summit, shared by the 3D frame and the standalone map | Peak data, marker elements |
| `src/terrain/terrain-cache.ts` | extension contexts | Custom DEM protocol, best-effort CacheStorage LRU | Raster/vector basemap caching policy |
| `src/terrain/terrain-tiles.ts` | pure helper | Bounded DEM tile enumeration: the first-paint set for prefetch, and the coarse-rung set the frame warms while a live camera rests | Network or browser APIs |
| `src/maps/peak-markers.ts` | MAIN | Same-origin Peakbagger feed context, request validation, single-flight fetch | Frame rendering or persistence |
| `src/background/background.ts` | extension worker coordinator | Shared sender predicate, concurrency helper, and `TERRAIN_PREFETCH` dispatch | Map UI, tile selection, or long-lived terrain state |
| `src/background/terrain-activation.ts` | extension worker domain | Short-lived, one-use capabilities bound to action and tab, plus issuing frame/document identity for prefetch | UI events, map payloads, or provider requests |
| `src/background/terrain-prefetch.ts` | extension worker domain | Settings revalidation, tile selection, cache warming, per-tab throttling, and recent-tile deduplication | Map UI or provider consent ownership |

The separation is deliberate. For example, putting subject discovery into the
shared coordinator would make it easier for a generic lifecycle change to
weaken a Peak-page identity check. Putting the lifecycle back into each
surface would reintroduce the drift that previously left some surfaces silent
on failure.

## Supported page surfaces

### GPX Analyzer on an ascent page

The Analyzer fetches the ascent's GPX through the page's signed-in context,
parses it on the page, and reduces it to route segments. Only `[lat, lon]`
coordinates and the validated route style enter the terrain payload.

The Analyzer additionally owns two interactions that are not generic terrain
lifecycle concerns:

- chart hover and keyboard selection post a bounded `highlight` coordinate while 3D is active;
- the inline analyzer status area displays renderer errors and drape notices.

Its selected-point Sun and Moon calculator is also surface-owned. The coordinator may
deliver a bearing only after the ordinary active-state, current-frame, finite,
and normalization gates accept a `view` message. That changes only the
decorative solar compass: absolute Sun azimuth/elevation and route selection do
not move. Stop, failure, frame replacement, and 2D reset deliver north-up.

### Full Screen Map

`src/maps/big-map.ts` does not download and reparse a second GPX. It locates genuine
native Leaflet route layers and flattens their coordinates only when the user
asks to open or prefetch 3D. This preserves native hover, click, popup, and
group-map semantics in 2D.

The Full Screen surface waits on frame identity, not a fixed ten-second polling
budget. When Peakbagger inserts, reloads, or replaces MasterMap, BigMap restores
old route styles, removes stale extension casings and handlers, invalidates the
old peak client, discards stale terrain camera state, and rebuilds against the
new Leaflet realm. The analyzer applies the same identity event to its viewport,
overlay, hover marker, peak client, and terrain visibility. The isolated
MasterMap bridge restores the remembered 2D basemap on each new map document
where that layer is available.

Single-ascent maps may use the configured route color. Group maps preserve
each native route color. A group route may carry one validated ascent id and a
plain-text label so the frame can reconstruct a Peakbagger ascent link; native
popup HTML is never forwarded.

Group segments also carry the index of the native Leaflet layer they were cut
from. Peakbagger's own 2D group map paints the hovered track black and thickens
it, and 3D reproduces that cue — but a native track can flatten into several
segments, so without a shared identity a hover would highlight part of a
climber's route. Only Full Screen group maps send these indices; a lone route
has no sibling to be told apart from, so the analyzer, single-ascent maps, and
Peak pages send none and never highlight.

A route-free Full Screen peak map is eligible only when URL parameters, the
page's subject link, and the exact `MainPeak*Circle.gif` marker at the requested
coordinate agree. An ambiguous or changed page fails closed to native 2D.

### Peak page Dynamic Map

`src/maps/peak-map.ts` requires agreement among the Peak page id, the linked Full
Screen `t=P` map id, valid focus coordinates, and a subject name. It passes a
summit focus rather than an invented route. The subject peak is supplied
separately because Peakbagger's nearby-peak feed may intentionally exclude the
page's own summit.

The Dynamic Map uses the shared drag and keyboard resize handle in both 2D
and 3D. Arrow keys resize in 10px steps; Shift uses 50px steps, and a double
click restores the native size. The completed size is stored on the Peakbagger
origin as `pbPeakMapViewport.v1`, separately from the GPX Analyzer's synced
size. It is restored before mounting to avoid a later settings-driven jump.
Blocked page storage leaves resizing available. The resize rail stays below
both renderers and outside their attribution and zoom controls.

The same validated summit coordinate owns the Peak Sun and Moon calculator below the
map. It consumes accepted 3D bearing through the optional coordinator callback;
Full Screen BigMap passes no callback and has no calculator.

## Lifecycle state machine

The shared coordinator owns lifecycle mechanics; surface callbacks retain
subject identity and native-map interpretation. It has three stored states
plus one active-stop flag:

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> loading: "start with valid subject"
    loading --> idle: "user cancels"
    loading --> idle: "error or 17 s page timeout"
    loading --> active: "validated loaded message"
    active --> active: "2D requested; stopPending=true"
    active --> idle: "matching camera reply"
    active --> idle: "1 s camera timeout"
    active --> idle: "fatal renderer error"
```

`stopPending` is not a fourth durable renderer state. It is a bounded
sub-state of `active` while the latest camera is requested.

| Lifecycle | Toggle | Native map | Frame behavior |
| --- | --- | --- | --- |
| `idle` with no subject | Disabled `3D` | Visible | No frame required |
| `idle` with subject | Enabled `3D` | Visible | May have a parked frame |
| `loading` | Enabled `3D` spinner; title says cancel | Visible | Booting or resuming |
| `active` | Enabled `2D` | Hidden and `aria-hidden` | Interactive |
| `active + stopPending` | Disabled `2D`; returning label | Still hidden briefly | Answering one camera request |

Why is loading cancelable? The bridge already knows how to hard-destroy a
frame whose boot raced a stop. Disabling the button would add no safety and
would trap the user behind slow DEM or browser startup.

### Start sequence

1. The surface rechecks that it has a route or validated summit.
2. If 3D is disabled, the surface asks the isolated bridge to show consent.
3. A trusted pointer or keyboard action on the 3D control makes the isolated
   bridge ask the worker for a one-use `init` capability, alive for 25 seconds. Synthetic
   `.click()` and forged page messages cannot mint one.
4. The bridge waits for its initial settings read. A newer storage push wins
   over a stale initial read through a revision counter.
5. Consent is accepted only from a trusted click (`event.isTrusted`) inside
   the isolated world. The bridge writes `enable3dMap` through the settings
   module and reports the result to the page.
6. The coordinator builds a surface-specific payload, captures the current
   native Leaflet center/zoom, enters `loading`, and posts `init`.
7. The bridge consumes its local activation and either resumes a parked loaded frame or creates
   `terrain/terrain.html` in the surface-owned `#bpb-map-viewport`.
8. The frame independently reads the authoritative `enable3dMap` setting and
   otherwise installs no renderer listener. It posts `ready`; the bridge sends
   the pending `init` plus its opaque capability over the private frame channel. This
   handshake avoids the Chromium race where iframe `load` can happen before
   the parent listener is ready.
9. The frame asks the worker to consume the capability. The worker rejects a
   missing, expired, reused, wrong-action, or wrong-tab token. Only then does
   the frame validate route/focus, style, camera, basemaps, cache budget, and
   optional peak/link metadata before constructing MapLibre.
10. MapLibre boots with a DEM-only style. Route and peak sources are added on
   `load`; the selected drape is attached afterward.
11. The frame posts `loaded` with bounded camera and control-stack metrics.
12. Only then does the coordinator hide native 2D and enter `active`.

There are two intentionally staggered startup timeouts. The frame owns a
15-second MapLibre load timeout and can report a specific renderer reason. The
page coordinator owns a 17-second backstop in case the frame or relay dies
without reporting anything. The more specific inner failure should normally
win.

### Return-to-2D sequence

Escape is the second way out, and it is the same stop: it cancels a loading
view or leaves an active one. The coordinator listens on the surface's own
document, but the renderer is a cross-origin iframe, so a key pressed while the
map holds focus is visible only inside the frame — the frame handles that press
itself and relays it as `exit`. Inside the frame an open popup is the nearer
layer and is dismissed first; a modified Escape is left to the browser, and an
Escape with 3D closed is left to the page.
The shared Layers disclosure remains expanded through map interaction and
renderer changes; only its button toggles it. Escape retains the map's existing
popup/3D behavior without collapsing Layers. Editable controls in the frame
keep their ordinary browser interactions.
Modified Escape remains available
to the browser in both the page coordinator and the renderer frame.

When 3D is active, a `2D` click does not immediately discard the user's map
position:

1. the coordinator sets `stopPending`, allocates an integer request id, and
   posts `cameraRequest`;
2. the frame serializes validated MapLibre center/zoom and echoes that id;
3. only a matching reply completes the stop;
4. the coordinator applies center/zoom to Leaflet without animation, restores
   native DOM visibility, and posts `destroy`;
5. if the reply never arrives, the same stop completes after one second using
   the last valid camera seen from the frame.

The bridge parks a loaded frame instead of immediately deleting it. It sends
`suspend`, sets opacity to zero and pointer events to none, and retains the
MapLibre instance for five minutes. The frame cancels peak debounce, popup,
pointer, and compass-stream work. A re-entry sends fresh route/focus, camera,
theme, style, and drape context through `resume`. After the TTL—or immediately
when boot never completed or 3D is disabled—the frame and WebGL context are
destroyed.

## Camera and compass contract

The transferable camera contains only:

```js
{ center: [latitude, longitude], zoom: number }
```

Latitude is limited to Web Mercator, longitude to `[-180, 180]`, and terrain
zoom to `[0, 18]`. Leaflet uses 256-pixel tiles while MapLibre's camera uses
512-pixel tiles, so equivalent ground coverage is `terrainZoom = leafletZoom
- 1`. The inverse adds one when restoring Leaflet.

Bearing and pitch are intentionally not carried back to 2D. A fresh or resumed
3D entry takes the live 2D center/zoom but starts at pitch 60 and bearing 0.
This makes 2D the canonical navigational handoff and avoids pretending Leaflet
can represent a 3D camera.

The authenticated `view` stream also exposes the normalized bearing to an
optional surface callback. Peak and GPX use it to draw their solar compass at
`absolute azimuth - map bearing`; BigMap does not. Pitch is deliberately not
pseudo-projected into that flat planning compass. The absolute astronomy text
never changes with camera orientation, and every inactive path resets bearing
to zero. See [sun-position.md](sun-position.md).

MapLibre's ground-following zoom is left at its default. It re-derives zoom from
the terrain elevation under the screen center when a drag ends, which is a real
and measurable scale step after a valley-to-ridge pan — but driven side by side
against the alternative in the live map, the difference was judged too small to
be worth owning a deviation from the library default. See the
[comparison note](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/pan-jolt-comparison.md) for the measurement and the
call.

The frame streams bearing and pitch at most once per animation frame. The page
compass normalizes pitch to `[0, 85]` and unwraps bearing into a cumulative
shortest-arc rotation. Without unwrapping, a north crossing such as 359°→1°
would make CSS interpolate almost a full revolution. Reset-to-north asks the
frame to ease to bearing 0 and pitch 0 over 600 ms, or instantly when the user
prefers reduced motion.

## Renderer construction and layer order

### Why the initial style is terrain-only

MapLibre's `load` waits for the constructor style to finish loading. If a
throttled raster drape is part of that style, pending imagery tiles can block
the whole map even though the DEM surface is ready. Full Screen maps amplify
the problem because a pitched, full-viewport camera sees many horizon tiles.

The constructor therefore receives only:

- a themed background and relief/hillshade presentation;
- the `bpb-dem://{z}/{x}/{y}.webp` raster-dem source;
- terrain with exaggeration exactly 1.

After `load`, the frame adds route casing, route, peak rings, chart highlight,
and then the selected imagery. Terrain can become interactive while raster
tiles stream progressively. The frame's basemap picker can queue a choice
during boot and applies it once the renderer's base style is ready.

### Drape sources

`src/terrain/terrain-basemap.ts` exposes only Leaflet sources MapLibre can sample as a
single raster `{z}/{x}/{y}` template. It omits WMS, dynamic image exports,
unsupported projections, Google/Bing integrations, non-zero zoom offsets, and
other shapes that do not map safely to a raster source.

The upper-right 3D basemap selector contains:

- compatible known choices from Peakbagger's current layer menu;
- the active live Leaflet layer when it can be converted safely;
- under **Added by Better Peakbagger**, Maptoolkit Hiking with its contours,
  labels, relief and named icon sheets, and **Terrain only**, relief with no
  imagery.

The vector style is also available in the native 2D basemap picker. Entering
3D with it carries that provider into the terrain view unless the
user has already made an explicit in-3D choice. Each mode retains its own choice
when returning. The 2D renderer pauses
while 3D owns the map; see [2D vector basemap](map-layers.md#vector-basemap-in-2d).

Entering 3D from Maptoolkit Hiking keeps the 2D map on screen until the frame
has loaded, so native tiles are neither shown nor requested in between. The 2D
paint is lent to the frame and draped on the terrain as a temporary source until
the vector tiles load, then fades out. The paint stays in place, hidden, for the
return to 2D, and native tiles replace it only if 3D moved the camera off it.

Resources 2D already fetched come from the browser's HTTP cache, since both
renderers share an origin and Maptoolkit serves tiles as immutable. A pitched
camera still needs tiles 2D never drew: one measured live viewport reused all 11
metadata and sprite requests, 5 of 7 glyph ranges and 6 of 23 tiles.

Maptoolkit's style is grafted into the existing terrain graph; it does not
replace the elevation mesh, route or overlays.
The provider's hillshade passes are omitted in 3D because the existing terrain
mesh already supplies hillshade; unused provider DEM sources are not loaded.
Its official logo and copyright links remain visible, including narrow layouts
and enlarged text. The shared
overlay menu reserves their area. The vector provider omits cookies/referrers
and retains its rate-limit deadline for the frame lifetime.
Cooldown expiry re-enables the picker option without replaying a request.

Sentinel, slope, public lands and SNOTEL remain separate overlay rows.

The frame validates each drape again. Remote URLs must be bounded, credential-
free, fragment-free HTTPS URLs on public hosts, except that the current
Peakbagger origin may supply its own same-origin URL. Tile templates must
contain only `{z}`, `{x}`, and `{y}`. Attribution is parsed and reconstructed
from plain text and safe links; scripts, styles, and arbitrary markup do not
survive.

Raster source errors are not automatically fatal. At the first post-load
`idle`, the frame removes a drape only when it saw errors and did not load even
one tile—evidence of a wholly unusable/CORS-blocked source. Partial tile gaps
remain visible rather than collapsing the layer. Source/tile errors after load
also remain fail-open because a network hole is not a dead renderer.

Most known drapes use a sharper pitch-aware LOD to avoid blurry imagery at
high tilt. OpenTopoMap and unknown live Leaflet providers take the cheaper
thrifty setting instead, because their traffic policies are volunteer, donated
or unknown. The elevation source takes its own measured setting. All three
settings live in `src/maps/engine/tile-lod.ts`, which the standalone map's 3D
view now shares; see [the detail ladder](#the-detail-ladder) for the
measurements.

Drape definitions come from the shared catalog in
`src/maps/catalog/basemaps.ts`. A Peakbagger page offers the drapes its
`#selmap` lists, in the page's order.

If a user chooses a drape inside 3D, resume preserves that choice. Otherwise,
resume re-resolves the page's current 2D layer so a change made while in 2D is
reflected on the next entry.

## Input validation and data minimization

### Route payload

Route parsing is all-or-nothing in the frame:

- 1 to 1,500 segments;
- at least 2 points per segment;
- at most 3,000 total points;
- every point is exactly `[lat, lon]` with finite Web Mercator latitude and
  longitude in `[-180, 180]`;
- total longitude span must be less than 180°, so antimeridian ambiguity fails
  closed;
- optional per-segment color must be six-digit hexadecimal;
- optional ascent link must have a positive integer id at most `1e9` and a
  control-character-free label of at most 200 characters;
- optional per-segment track index must be an integer in `[0, 1500)`. Hover
  highlighting turns on only when *every* segment carries one, because a partly
  attributed route would highlight half a track and read as a rendering fault.

The frame converts coordinates to GeoJSON `[lon, lat]` only after the complete
route passes. It does not partially draw a malformed route.
Antimeridian routes require a shared wrap model for bounds, camera fitting,
prefetch, and segment interpretation. Guessing could create continent-wide
views and tile bursts, so the current contract rejects them.

### Focus and peaks

A summit focus is exactly one bounded `[lat, lon]` and a zoom in `[0, 18]`
(default 13 when the supplied zoom is unusable). A focus-peak marker is kept
only when its validated coordinate agrees with the focus within `1e-6` degrees
on both axes.

Peak feed replies are independently bounded and validated. The page-side
client accepts only the native map types that show dots, clamps request bounds,
rejects spans over 6 degrees, times out after 10 seconds, filters prominence as
the native page does, caps output at 400, and aborts a stale request when the
camera moves again. The frame validates the reply again before rendering.

The marker renderer, terrain summit snapping, hit testing, and accepted visual
artifacts are specified in [3d-peak-markers.md](3d-peak-markers.md).

### Settings and live updates

Route style, theme, viewport dimensions, cache budget, and feature state are
cleaned through `src/settings/settings-schema.ts`; readers do not carry local copies of
bounds or defaults. While 3D is open, route-style and theme changes are applied
without rebuilding the frame. Feature disablement tears down an open or parked
view and returns to native 2D.

## Consent, privacy, and network requests

The first-use dialog is extension-owned and identifies the providers that may
receive tile coordinates: Mapterhorn for elevation, Maptoolkit
when its vector style is selected, and the provider behind a selected
compatible 2D layer.
Choosing “Not now” leaves the feature disabled. Page script cannot synthesize
the trusted acceptance click. The user may alternatively enable the same gate
in Better Peakbagger Settings, where the provider and viewed-area disclosure is
shown beside the checkbox.

| Request | When it can happen | Credentials/referrer | Persistence |
| --- | --- | --- | --- |
| Mapterhorn DEM render | Enabled 3D is opened | `credentials: omit`, `no-referrer` through custom protocol | Optional bounded DEM cache |
| Mapterhorn DEM prefetch | 3D enabled plus idle-toggle hover/focus | Same cache loader | Optional bounded DEM cache |
| Mapterhorn DEM tilt warming | 3D open, non-zero cache budget, camera at rest | Same cache loader, from the frame | Optional bounded DEM cache |
| Selected raster drape | That drape is active in an open 3D frame | Browser/MapLibre public tile behavior | Provider/browser policy only |
| Maptoolkit Hiking | User selects Hiking in an open frame | Public style/tile/glyph/sprite requests, no cookies/referrers | Browser caching only |
| Peakbagger PLLBB feed | 3D open and camera settles above marker zoom cutoff | Page's same-origin session | Never persisted |

There is no analytics or extension-developer map service. Route coordinates
remain inside the Peakbagger tab plus the extension frame embedded in that tab.
The public privacy contract remains [PRIVACY.md](../PRIVACY.md); this document
explains mechanics rather than replacing that disclosure.

Frame replies are accepted only from the current iframe window **and** the
packaged extension origin, with the expected request/generation identity.
Same-window messages carrying a forged or opaque origin are ignored before
they can complete readiness, settings, peak, DEM, or camera work.

## DEM cache and prefetch

MapLibre reads DEM through the custom `bpb-dem` protocol. The protocol accepts
only bounded `bpb-dem://z/x/y.webp` coordinates through zoom 18 and maps them to
`https://tiles.mapterhorn.com/z/x/y.webp`.

`src/terrain/terrain-cache.ts` uses CacheStorage name `bpb-mapterhorn-dem-v1` plus a
best-effort `storage.local` LRU index. An open standalone map that has used
terrain drains pending cache writes before applying a new budget, even
after returning to the flat view.

- the shared settings schema determines the megabyte budget;
- budget zero deletes the owned cache and index;
- extension frames and the worker serialize cache mutation through one
  storage-bucket-scoped Web Lock, then reconcile the real CacheStorage contents
  and persisted index before enforcing the shared budget;
- if Web Locks are unavailable in a production extension context, terrain stays
  network-backed instead of enabling an uncoordinated cache that could exceed
  the advertised limit;
- reads reconcile the index with actual CacheStorage entries;
- missing or independently evicted entries become ordinary cache misses;
- a missing index can be reconstructed from metadata stored on cached
  responses;
- every network and cached body must be `image/webp`, remain at or below the
  measured 1 MiB per-tile ceiling, and pass RIFF/WebP envelope validation;
- network bodies are streamed under the whole-request deadline, so absent or
  dishonest `Content-Length` cannot bypass the ceiling and an honest oversized
  response is rejected before its body is read;
- concurrent consumers of one uncached tile share one fetch and validation
  owner, but receive independent response buffers; one subscriber may cancel
  without aborting the others, and the final cancellation aborts transport;
- writes are serialized, validated tiles larger than the selected total cache
  budget are not stored, and oldest entries are trimmed first;
- byte totals and LRU order update incrementally, while dirty index generations
  are coalesced into bounded checkpoints; `close()` waits for active reads and
  reports whether the final dirty generation persisted;
- quota pressure, index-write failure, or browser eviction never makes terrain
  fail if the network tile itself is usable;
- only DEM bytes use this cache. Raster and vector imagery follow normal
  browser/provider caching.

The background prefetcher owns at most one cache instance. A cache-limit change
or feature disable first closes and flushes the prior owner, then creates its
replacement or leaves caching disabled; a late operation cannot silently keep
the retired budget alive.

### Why prefetch goes through the worker

CacheStorage is origin-keyed. MAIN-world Peakbagger code cannot populate the
extension origin's cache, so it can only send a hint. The isolated bridge waits
for its initial settings read before relaying that hint; this prevents a first
hover from racing the temporary default `terrainEnabled = false`.

Before relaying, the isolated bridge must also have observed a trusted hover or
focus on the idle 3D control and obtained a one-use `prefetch` capability. The
worker consumes that capability against the issuing tab, frame, and document
before it evaluates the public page payload. A known message tag, a synthetic
event, or a second use of the same token therefore cannot warm any tile.

The background worker then revalidates everything:

- sender must be a Peakbagger tab with an integer tab id;
- the short-lived `prefetch` capability must match that exact issuing page and
  is consumed even by a later-invalid request;
- 3D must still be enabled and cache budget must be non-zero;
- viewport width and height must each be between 100 and 8,192;
- the hint must contain either route bounds or peak center plus zoom;
- tile enumeration is capped at 32, including the target level and its parent;
- one accepted hint per tab per 15 seconds;
- up to 4 tile fetches run concurrently;
- a successfully warmed tile is deduplicated for 10 minutes;
- failed tiles are removed from the dedupe set so a later intent can retry;
- per-tab throttle state is deleted when that tab closes.

`src/terrain/terrain-tiles.ts` mirrors the frame's 512-pixel tile, 46-pixel fit
padding, and maximum fit zoom 15.5. If a view would exceed the cap, it lowers
the target level until target plus parent fit. Prefetch is an optimization:
failure is ignored by the surface and a normal renderer cache miss goes to the
network.

### Warming the tiles a tilt will ask for

The hover prefetch above stops when 3D opens. Tilting the camera then asks for
elevation levels that were never downloaded, and the wait for that download is
what reads as a blink rather than as loading. So while 3D is open the frame
warms those levels itself, through the same cache loader MapLibre reads through,
which makes anything warmed a cache hit for the renderer later. This runs in the
frame rather than the worker because the frame is already on the extension
origin, so no hint has to cross a trust boundary.

What it warms, and why those levels: MapLibre paints the drape into
render-to-texture tiles twice the elevation tile size, and backs each with an
elevation tile one level coarser again, so the finest elevation level a terrain
frame ever draws is two below the camera's zoom. The frame warms the five rungs
below that, each over a rectangle twice the size of the rung above it — a
coarser level is used further from the camera, and MapLibre inflates the terrain
frustum by the elevation range, so a high skyline pulls tiles from well past the
flat-plane horizon `getBounds()` reports.

The bounds it respects:

- 3D must be open and the elevation cache budget non-zero, since warming that
  is not stored is pure waste;
- the camera must have been at rest for 350 ms, and warming stops immediately if
  a gesture starts, so it never competes with the tiles the user is waiting for;
- at most 32 tiles per pass, at most one pass per 800 ms, at most 2 concurrent
  fetches;
- an already-warmed tile is never re-fetched, and the memory of what was warmed
  is bounded to 1,000 keys;
- a failed warm is forgotten, so a later rest can retry it.

What warming can and cannot do is worth stating, because it bounds the whole
approach. When MapLibre lacks the elevation tile a band wants, it draws that
band from an ancestor it has already loaded. Warming the HTTP cache shortens the
wait for the tile that *was* requested; nothing outside MapLibre can hand it an
ancestor it never requested. So how *deep* a momentary fallback goes belongs to
the detail ladder below, and how *long* it lasts belongs to warming.
`npm run verify -- terrain lod` measures both. A fallback deeper than one level
must clear within 120 ms on screen and 250 ms on tiles a nearer ridge hides.
Hidden tiles stay bounded because the ridge can move, but nobody sees that wait
until it does. [`terrain-lod-criteria.mts`](../scripts/terrain-lod-criteria.mts)
owns both budgets.

### Why a small tilt can change resolution a lot

The artifact is a resolution *step*: tilt two or three degrees and a band of the
map — usually the far half — visibly drops to coarser imagery, then snaps back
when the tilt is undone. Five things compound to produce it, and each one also
bounds how well it can be fixed.

**1. The pyramid is discrete.** Tile zoom levels are integers, and adjacent
levels differ by 2× in linear resolution and 4× in area. The sampling rate a
camera *wants* for a patch of ground is continuous. Any continuous input that
crosses a rounding boundary flips a whole level, so the smallest possible
resolution change is 2×. There is no gentle version of this event: a 1° tilt
that crosses a boundary and a 20° tilt that crosses one produce the same step.

**2. Pitch stretches the frame's depth range non-linearly.** Unpitched, every
pixel looks at ground roughly the same distance away, and one level serves the
frame. Pitched, the bottom edge is a few hundred metres out while the top edge
approaches the horizon, and the distance under that top edge grows without bound
as pitch approaches 90°. The number of levels a frame wants therefore grows with
pitch, and grows *faster* the more pitched it already is. Measured on the stock
drape, the far band sits at level 12 at both 60° and 62°, level 11 at 66°, and
level 8 at 70° — one level lost over the first six degrees, three over the last
four. The same gesture is nearly free low down and expensive high up.

**3. The level budget forces something to give.** `setSourceTileLodParams` caps
how many levels may coexist on screen. When a frame wants more depth than the
budget allows, MapLibre coarsens the far band to fit. The budget is what converts
"gradually more depth" into "the horizon drops a level" — and by (1) it can only
drop by a whole one.

**4. Terrain adds a second ladder that slides against the first.** MapLibre never
paints the drape to the screen. It paints it into render-to-texture tiles and
drapes those over the mesh, and that RTT grid is sized from the *DEM* source's
LOD function, not the drape's. Two discrete ladders therefore move independently
under one camera change, with a ceiling between them: an RTT tile at level Z,
rendered into a 2048-pixel target from 256-pixel tiles, carries at most level
Z+3. A step in either ladder is visible on screen, and tuning only the drape
raises traffic without raising the ceiling that traffic is painted into.

**5. Fallback lands on whatever was already loaded.** When the chosen tile is not
ready, MapLibre draws the nearest *loaded* ancestor — not the next level down,
the nearest one it happens to hold. If the ladder skipped rungs, the fall is
deep. Measured on MapLibre's stock elevation setting: level 13 under the camera,
level 8 at the horizon, 9 through 12 never requested, so a fallback dropped five
levels at once and read as a blink rather than as loading.

#### Why it resists a clean fix

- **The step size is not ours to choose.** 2× is the floor, set by the pyramid.
  Every lever below changes *when* a step happens, never how big it is.
- **Smoothing is paid in tiles, superlinearly.** Widening the budget is the only
  lever on step frequency, and it costs roughly 5× the drape traffic at `(4, 3)`
  against the stock heuristic. On donated or unknown hosts that is not ours to
  spend, which is the whole reason two settings exist rather than one.
- **Prefetching cannot change fallback depth, only its duration.** By (5),
  MapLibre falls back to a tile it already holds; nothing outside the source can
  supply a level the source never requested. Warming shortens the wait and
  cannot make the fall shallower.
- **Part of the wait is not network at all.** In the MapLibre 6.2 rehearsal,
  the 67°→70° step fetched **zero** tiles, settled in 235 ms, and ended its
  visible shortfall after 65 ms. That residual is cache read, image decode,
  DEM parse, and render work on the critical path — no prefetch or LOD setting
  touches it.
- **Provider ceilings bound the near band independently.** OpenTopoMap stops at
  `maxzoom: 15` regardless of anything we choose.
- **The obvious fix — hysteresis — does not compose with MapLibre's hook.**
  Holding a band at its current level until the camera settles would remove the
  flip-flop outright, and `calculateTileZoom` is a public per-source extension
  point, so a custom LOD function is genuinely available rather than a fork. But
  its signature is `(requestedCenterZoom, distanceToTile2D, distanceToTileZ,
  distanceToCenter3D, cameraVerticalFOV) => number`. It identifies a candidate by
  geometry rather than by tile, returns a single level, and is told nothing about
  the previous frame. "Keep this band where it was" therefore has to be
  reconstructed from distance buckets held in a closure — exactly the kind of
  state that misbehaves when the camera moves in a way the buckets did not
  anticipate. Not impossible; not attempted.

The settings below are the tractable part of this: keep the ladder gapless so a
fall is short, keep the drape on the ceiling the pipeline can actually carry, and
retain enough cache that undoing a tilt is a hit rather than a refetch.

### The detail ladder

Both the elevation source and a tuned drape get MapLibre's
`setSourceTileLodParams`. The elevation setting matters twice over: it closes
gaps in the ladder — measured, MapLibre's stock setting put level 13 under the
camera and level 8 at the horizon with 9 through 12 never used, leaving a
fallback nowhere gradual to land — and it sizes the render-to-texture grid the
drape is painted into, which the drape's own setting cannot reach. The frame
also keeps 8 screenfuls of off-screen tiles per source instead of MapLibre's 5,
so reversing a tilt stays a cache hit.

The drape's own `(4, 3)` is measured rather than assumed. Its tiles are painted
into 2048-pixel render targets, so a band at level Z can carry a drape at Z+3,
and a pitched frame holds several bands at once. At `(4, 3)` the drape sits on
that ceiling across the whole frame; MapLibre's stock setting leaves the horizon
band 2–3 levels below it and `(6, 1.5)` leaves it 1–2 below. The extra traffic
buys detail the pipeline carries, not detail it discards.

Layers on unknown or donated terms — every live Leaflet layer, and OpenTopoMap —
are marked `thriftyLod` and take `(6, 1.5)` instead. They are not left on
MapLibre's stock heuristic, which is not a neutral default: measured on
OpenTopoMap, it dropped the drape to level 8 at pitch 70 where the render targets
were carrying level 11, and stepped the far band three levels across a
four-degree tilt — an 8× change in texel size, spanning seven zoom levels in one
frame. That is the visible tilt artifact that survives a fixed elevation ladder.
`(6, 1.5)` brings the far band to 1 level under the ceiling and the worst frame
to five levels, for roughly 140–180 drape tiles over the sweep against about 110
on the stock heuristic and about 590 at `(4, 3)`. Courtesy to the host still
outranks our sharpness; ~1.5× buys back most of it and ~5× does not buy
proportionally more. The per-pitch census counts are stable run to run and the
sweep totals are not, so the ratio is the finding, not the totals. Reproduce
either setting with `BPB_LOD_DRAPE=L_OS` or `BPB_LOD_DRAPE=L_OT`.

OpenTopoMap additionally caps at `maxzoom: 15`, so its near band sits one level
under the render-target ceiling whatever LOD it is given. That is the provider's
limit, not ours.

The final MapLibre 6.2 hidden hardware-GPU rehearsal used a 1098×698 frame and
140 ms synthetic DEM latency. It loaded 22 DEM tiles at boot, 55 across the
cold tilt sweep (77 total), and 597 drape tiles; the peak RTT count was 15
(30 pooled), with 96 off-screen elevation tiles retained. All four maintained
LOD acceptance criteria passed. These fixture measurements do not establish
live-provider latency.

## Peak dots and route interaction

The frame cannot contact Peakbagger with the page's authenticated context. On
camera settle it posts bounded visible bounds to the coordinator. The shared
page-side client reconstructs the same `/Async/PLLBB.aspx` request the native
map would issue from the MasterMap iframe URL, including map type, subject peak
id where native semantics require it, climber id, and prominence cutoff.

New camera requests abort older ones. A map type with no native peak feed, such
as a group map, answers `unavailable` once so the frame stops asking. No result
is persisted.

Peak rings use screen-space hit testing rather than MapLibre layer-scoped
events. A pitched terrain ray can strike ground behind a billboarded ring, so
ground-query hit testing becomes unreliable near the horizon. The frame
projects validated anchors to pixels and chooses the nearest ring inside the
shared visual radius plus touch slop.

Route links are different: only validated group-map segments carry link
metadata, and the frame reconstructs a same-origin ascent URL from the integer
id. It never renders forwarded native popup HTML.

Route hover uses the same rendered-layer query. One pointer pass per animation
frame resolves the peak rings, the ascent-link cursor, and the hovered track
together, and a `case` expression on the track index repaints only that track's
features. A settled camera re-runs the pass under a resting pointer, because a
scroll-zoom can move a different track under the cursor without a mouse event.

## Failure policy

| Reason | Typical source | Fatal? | User result |
| --- | --- | --- | --- |
| `frame` | Iframe resource could not start | Yes | Native 2D restored; visible shared failure |
| `unavailable` | Invalid/unsupported route or focus, missing required runtime, feature disabled | Yes | “Unavailable for this map”; native 2D unchanged |
| `coverage` | Every elevation tile the opening view asked for was absent | Yes | “No 3D elevation data for this area”; native 2D restored |
| `elevation` | Elevation source error before activation (host down, throttled, refused, tile deadline) | Yes | Native 2D restored; names the data, not the browser |
| `maplibre` | Startup/style construction failure before activation | Yes | Native 2D restored; visible render failure |
| `renderer` | WebGL context loss or source-less post-load renderer/style error | Yes | Native 2D restored; visible render failure |
| `timeout` | 15 s frame load timeout or 17 s page backstop | Yes | Native 2D restored; visible timeout failure |
| Absent elevation tile (404) | Region or level outside the provider's archive | No | MapLibre draws the parent level; no error is raised at all |
| Basemap source/tile error | CORS, throttling, missing imagery tile | No | Terrain stays interactive; wholly unusable drape falls back |
| Peak feed error | Same-origin feed/network/parser failure | No | Dots clear until a later camera settle |
| Cache/index error | Eviction, quota, storage failure | No | Network fallback; terrain remains usable |

### Elevation coverage gaps

Mapterhorn's archives stop at different levels in different regions: most of
the world is served to roughly zoom 11-13, and only a few areas go deeper. A
summit view therefore asks for tiles that do not exist as a matter of course,
and that must cost nothing but resolution.

MapLibre already knows how to do this — an absent tile keeps its parent/child
fallback running and raises no map-level error — but it tells the two cases
apart by `error.status`, so `src/terrain/terrain-cache.ts` must carry the tile
host's HTTP status on the error it throws. A status-less error is read as a
broken source instead of an absent tile, and because elevation is the only
source in the boot style, that lands before MapLibre's own `load` and takes the
whole view down. A missing tile is also a settled answer, so the prefetch and
the tilt warmer remember it rather than re-asking a donated server for ground
it has already said it does not have.

The frame counts elevation outcomes at the protocol, because that is the only
place that sees them: MapLibre reports elevation 0 where it has no DEM, so a
view over ground the provider does not cover at any level renders as a
convincing flat plane rather than as a failure. If the first settle after
`load` finds that no tile ever produced data and at least one was absent, the
view is `coverage` and returns to 2D. The check runs once per boot and is not
repeated on resume, where MapLibre's in-memory tiles would make the same
counters mean something else.

WebGL context loss calls `preventDefault()` because the product is abandoning
that renderer and restoring 2D rather than competing with MapLibre's context
restoration. Teardown clears the map identity before `map.remove()` so a final
MapLibre error emitted by removal cannot recurse through failure handling.

Full Screen and Peak surfaces use an accessible, themed, auto-hiding
`role=status` note near the toggle. The Analyzer uses its existing inline
status panel. The human-readable reason mapping is shared by
`src/terrain/terrain-failure.ts`; `unavailable` deliberately describes the map rather
than incorrectly blaming the browser.

## Page↔bridge↔frame protocol

### Page to isolated bridge

| Message | Purpose |
| --- | --- |
| `requestConsent` | Ask extension-owned UI to enable 3D |
| `init` | Start or resume with fresh bounded surface payload |
| `destroy` | Return to 2D; park or destroy frame depending on load state |
| `cameraRequest` | Ask for latest center/zoom before returning to 2D |
| `highlight` | Analyzer chart-interaction coordinate or clear |
| `resetNorth` | Compass reset action |
| `prefetch` | Bounded route/peak intent hint |
| `peaks` | Validated page-side peak feed reply |
| `update` | Live route style and theme |

### Frame to page, relayed by the bridge

| Message | Purpose |
| --- | --- |
| `loaded` | Safe to hide native 2D; includes camera and control metric |
| `camera` | Validated center/zoom, optionally matching a request id |
| `metrics` | Cross-origin bottom control-stack height for toggle placement |
| `view` | Bearing/pitch stream for the page compass |
| `peaksRequest` | Ask page context for native Peakbagger dots |
| `exit` | Escape was pressed inside the frame; ask the page to return to 2D |
| `error` | Bounded fatal reason |

The bridge also uses frame-only `ready`, `resume`, `suspend`, and `destroyed`
messages. Unknown failure strings are collapsed to `renderer` before they reach
the page — checked against the reason set `src/terrain/terrain-failure.ts`
exports, never a second copy of that list in the bridge. A hand-maintained copy
is how `coverage` once reached the user as “Your browser could not render 3D
terrain”: the frame reported the right thing and the relay quietly overwrote it,
in a build where every check was green.

Why is `postToFrame` sent with target origin `*`? The iframe has a
browser-specific extension origin distinct from the Peakbagger parent. Authority
comes from holding the exact `frame.contentWindow`; the frame independently
requires `event.source === window.parent`, a Peakbagger parent origin, the
frame tag, and the `toFrame` direction. Replies are accepted only from the
current iframe window. The wildcard is transport compatibility, not a skipped
receiver check.

## Verification matrix

| Check | Proves | Does not prove |
| --- | --- | --- |
| `npm test` | Builds shipped IIFEs; pure algorithms, protocol/state tests, worker logic | DOM behavior (the DOM tier's browser fixtures cover it), real manifest interpretation, actual WebGL, browser worker lifecycle |
| `npm run lint` | Source JavaScript and built extension/package lint | User interaction or renderer output |
| `npm run verify -- chrome` | Real unpacked `dist/` in hidden Chrome for Testing: manifest order/worlds, content injection, worker and bridge boot | Firefox behavior, visual WebGL correctness, native focus/window placement |
| `npm run verify -- browsers` | Real unpacked Chrome and Firefox profiles | Live provider behavior and GPU terrain visuals |
| `npm run verify -- terrain` | Real packaged MapLibre frame in hidden Chrome on asserted hardware GPU; route, drape, elevation coverage gap, pending-drape boot, compass placement, context-loss fallback | Real storage/settings bridge, live Mapterhorn or Peakbagger services, native focus |
| `npm run verify -- terrain firefox` | Focused Firefox hardware-WebGL terrain and interaction | Full extension workflow or live services |
| `npm run verify -- terrain lod` | Painted DEM provenance, terrain detail ladder and 20 fixed-angle zoom cases centered on Rainier; run both `BPB_LOD_DRAPE=L_OS` and `L_OT` | Live Rainier elevation or imagery, frame-rate benchmarks, native focus |

The terrain showcase intentionally stubs storage and bridge protocol, but it is
served over HTTPS on `www.peakbagger.com` rather than `http://localhost`,
because `src/peakbagger/peakbagger-request.ts` refuses any other origin and the
analyzer fetches its GPX through that guard. Over plain HTTP the route never
loads and every terrain check times out; see *A plain-HTTP fixture breaks these
checks* in [`development.md`](development.md).

A green GPU run cannot establish that the manifest loaded the real isolated
bridge.
Conversely, a green real-extension run can establish injection and handshakes
without exercising the true MapLibre GPU path. Both are required after changes
to shared terrain bundle composition or load order.

All browser verification must use an isolated hidden/headless profile unless
the behavior under test is inherently native UI. Hardware terrain checks must
fail closed on a software renderer; SwiftShader output is not product evidence.

## Troubleshooting by symptom

| Symptom | First evidence to inspect | Likely boundary |
| --- | --- | --- |
| Toggle never enables | Surface fixture subject checks; native Leaflet globals/layers | Surface eligibility, not MapLibre |
| Consent appears but 3D never starts | Settings result and `consentResult`; real bridge injection | Isolated settings/bridge |
| Spinner can be canceled, then 2D returns with error | Failure reason and frame startup logs | Payload, MapLibre, DEM, or WebGL |
| Terrain appears but selected layer is missing | Drape notice, basemap source errors, CORS | Optional imagery only |
| Terrain waits on a pending raster | Constructor style or pending-drape GPU assertion | Regression: drape incorrectly gates boot |
| Black/frozen canvas after working | `webglcontextlost` or source-less MapLibre error | Fatal renderer recovery |
| 2D returns to an old location | Camera request id and one-second stop path | Coordinator/frame camera handoff |
| Compass spins near north | Applied cumulative rotation sequence | Angle unwrap regression |
| Sun direction text changes while rotating | Accepted bearing callback and solar render path | Map-relative bearing leaked into absolute astronomy |
| Sun compass stays rotated after 2D | Coordinator stop/failure/reset callback | Surface failed to apply north-up reset |
| First hover does not warm cache | Initial settings promise and worker reply | Bridge startup race or gate |
| Peak dots disappear on pan | Request supersession, feed context, zoom cutoff | Peak relay; terrain should remain healthy |
| GPU verification burns CPU | Reported WebGL renderer | Software fallback or wrong launch flags |
| Small tilt visibly coarsens the map | `npm run verify -- terrain lod`, both `BPB_LOD_DRAPE` values; which band stepped and whether tiles were fetched | Expected in part — see [Why a small tilt can change resolution a lot](#why-a-small-tilt-can-change-resolution-a-lot). Check the layer first: `thriftyLod` layers step more, and OpenTopoMap caps at zoom 15 |

## Change checklist

When changing 3D behavior:

1. Decide which owner in the module table is responsible; do not grow a second
   lifecycle or settings schema.
2. Preserve the native-map commit point: hide only after `loaded`, restore on
   cancel and every fatal error.
3. Revalidate any new field at each trust boundary and define a concrete cap.
4. Keep imagery failures independent from required DEM/renderer failures.
5. If a new network request is introduced, update consent copy, privacy docs,
   sender/origin checks, rate/cap behavior, and this request table.
6. If bundle composition or execution worlds change, update
   `scripts/build-config.mts`, its pinned tests, and run a real unpacked
   extension check.
7. Add a focused state/protocol regression test beside the affected owner.
8. Run the hardware-GPU terrain harness for frame, drape, canvas, compass, or
   control-layout changes and state the renderer/browser/viewport used.
9. Confirm no isolated test browser, temporary profile, or debugging server is
   left running.
10. If accepted view bearing changes, rotate both Peak and GPX in the hidden GPU
    harnesses; absolute Sun text must remain fixed and the solar compass must
    reset in 2D. BigMap must remain unchanged.
