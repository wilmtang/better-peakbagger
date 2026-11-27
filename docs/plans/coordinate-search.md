# Coordinate search on the peak map

Status: implemented (slices 1–6). The "Implementation notes" section records where the build departs from the design below.

## Goal

On a Peak page, let the user type or paste a coordinate, move the embedded map
there, mark it with a temporary pin, and show what the extension already knows
about that point through the existing map location menu (elevation,
coordinates, applicable layer readings, forecast action). It works on the
native 2D map and on 3D terrain, and the pin survives switching between them.

Scope is `Peak.aspx` only, and only when its embedded map passes the same `t=P`
validation that `src/maps/peak-map.ts` applies: the map type is P and the `pid`
matches. Ascent, BigMap, MasterMap and list maps get no control.

### Non-goals

- Place-name or address geocoding. That would send the query to a third party
  and needs its own provider, consent and rate-limit design. Coordinates are
  parsed locally, and searching sends nothing anywhere.
- UTM, MGRS or other grid references in v1. See the open questions.
- Search history, saved pins and URL parameters. The pin lives only on the page
  and is gone after navigation.
- Moving, replacing or restyling Peakbagger's native peak marker.

## User experience

### Entry point

The entry point is a square icon button with a magnifier glyph, accessible
name **Go to coordinates**. It sits in the same row as the Overlays trigger, to
its right with an 8 px gap. It is not stacked below it: the Overlays panel
opens at `top: 38px` and is 232 px wide, and on coarse pointers the trigger is
44 px tall, so any fixed slot below it is covered or overlapped. The button
takes its height from the trigger's metrics: 32 px, 44 px on coarse pointers,
and growing with text size. It inherits the Overlays root's visibility, which
means it is hidden until preferences arrive and hidden on maps smaller than
120 × 80 px. It follows that root's placement over the 2D frame and the 3D
frame. Because it renders inside `.bpb-map-layers`, it also inherits that
root's light/dark tokens and its exclusion from the site-wide dark-mode control
overrides in `site-dark-css.ts`.

While a pin is placed, a small filled dot on the glyph shows it, and the
accessible name becomes "Go to coordinates, pin placed".

### Panel

The trigger is a disclosure button with `aria-expanded` and `aria-controls`. The
panel is a labelled, non-modal `role="group"` region, so focus is not trapped.
Tab moves through the input, Go, then Clear pin when it is shown, and leaves the
panel the normal way. The panel uses the Overlays panel's paper, border, radius
and width rule (`min(232px, viewport − 16px)`). Opening either panel closes the
other.

```
┌ Go to coordinates ───────────────────────┐
│ [ e.g. 46.8529, -121.7604         ] [Go] │
│ 46.85290° N, 121.76040° W                │  ← interpretation line
│ 2.1 km NE of the summit       Clear pin  │  ← result line
└──────────────────────────────────────────┘
```

- **Input:** one text input labelled **Coordinates**. Its placeholder is the
  peak's own coordinate, with "e.g." in front. It is autofocused when the panel
  opens. On coarse pointers its font is 16 px so mobile browsers do not zoom.
- **Interpretation line:** derived synchronously from the input as the user
  types. It shows either the normalized reading in hemisphere form or one
  actionable error, such as "Enter latitude and longitude", "Latitude must be
  between −90 and 90" or "Outside map coverage" (for |lat| > 85.0511°). The
  input points to it with `aria-describedby` and sets `aria-invalid` when it
  holds an error. It is not a live region, so it does not speak on every
  keystroke. This line shows the user how the parser read the input before
  anything moves.
- **Go:** an ordinary enabled `type="button"`. Enter in the input triggers it,
  and its handler calls `preventDefault()`. The map's iframe sits inside
  Peakbagger's ASP.NET `<form id="Form1" method="post">`, so a bare Enter or an
  untyped button would post the page. An invalid submit leaves the map alone,
  focuses the input and announces the error once through a single polite live
  region.
- **The panel stays open after Go.** The result line then shows the distance
  and compass bearing from the summit, for example "2.1 km NE of the summit",
  computed offline with haversine in the user's distance units, plus a
  **Clear pin** text button. Before the first Go the line is reserved but
  empty, so nothing jumps.
- **Closing:** Escape returns focus to the trigger. The panel also closes on a
  pointerdown outside it in the outer document, on a pointerdown on the 2D
  map, and on a pointerdown or wheel inside the 3D frame (which surfaces as
  `locationDismiss`). It stays open while a search's own location menu is
  shown, so Clear pin remains reachable.
- **Retained query:** the input keeps its text while the page lives.

The two feedback lines reserve their height in every state: idle, valid,
invalid, pinned and cleared. Errors may wrap into a reserved two-line block on
narrow panels. The input, Go and the trigger never move.

### Accepted input

The default order is latitude, longitude, which is the ISO 6709 and Google
Maps/Peakbagger convention. The parser:

1. Strips surrounding whitespace and parentheses.
2. Normalizes Unicode minus, `′ ″ º`, typographic quotes and non-breaking
   spaces.
3. Tries the forms below in order.

| Form | Examples | Rule |
| --- | --- | --- |
| Map URLs | Google `…!3d46.85!4d-121.76…` beats `@46.85,-121.76,14z` and `?q=` / `?ll=`. OSM `#map=z/lat/lon` and `?mlat=&mlon=`. Peakbagger `cy=&cx=`. `geo:46.85,-121.76` | Parsed locally. A URL's zoom is ignored. |
| Hemisphere-marked | `46.8529N 121.7604W` · `N46.8529 W121.7604` · `121.7604W 46.8529N` | The letters decide which value is which, so longitude-first works. A sign that contradicts its letter (`-46 N`) is rejected, and so are two latitude letters. |
| DMS / DDM | `46°51'10.4"N 121°45'37.4"W` · `46° 51.174' N, 121° 45.624' W` · `46 51 10.4 N 121 45 37.4 W` | Groups of 2 or 3 numbers are read as DMS/DDM only when hemisphere letters or `° ' "` are present. Minutes and seconds must be below 60, and only the last component of each group may be fractional. |
| Signed decimal | `46.8529, -121.7604` · `46.8529 -121.7604` · `46.8529;-121.7604` | Exactly two numbers. |
| Decimal comma | `46,8529; -121,7604` · `46,8529 -121,7604` | Accepted only when the pair separator is `;` or whitespace and each token has exactly one comma. `46,8529,-121,7604` is rejected as ambiguous. |

The parser also rejects: a single number, three or more bare numbers without
markers (`46 51 121 45`), longitude outside ±180, and anything else, each with
the most specific of the messages above.

**Swapped order:** when there are no hemisphere letters, the first value is
outside ±90 and the second is inside it, the values are read as longitude,
latitude. The interpretation line says so: "Read as 46.85290° N, 121.76040° W
(longitude was first)". Nothing is swapped without being shown, and nothing
moves until Go.

### Result on the map

When the user presses Go:

1. **Auto-zoom to keep the point in view.** The map moves as little as possible
   while guaranteeing the point is visible and not covered by extension
   chrome. When the point is near the peak, the view also frames the summit, so
   the pin and the distance line can be read together.
   - **Visible area:** the map rect inset by 24 px on every side, and inset
     further by the footprint of the open search panel and the Overlays row
     (measured from their rects, not constants). A point under the panel
     counts as out of view.
   - **Already in view:** if the point is inside the visible area at the
     current view, the map does not move. Only the pin is placed.
   - **Near the peak:** otherwise, take the bounds of the point and the summit,
     and ask the renderer for the zoom that fits them in the visible area
     (Leaflet `getBoundsZoom(bounds, false, padding)`). If that fit zoom is 9 or
     more, fly to those bounds at `min(fitZoom, max(currentZoom, 13), 16)`.
     This:
     - zooms out from a close view only as far as both points need;
     - zooms in from a distant view to at least 13 when both still fit;
     - caps the close-up at 16.
   - **Far from the peak:** if the fit zoom is below 9 (roughly more than
     60–100 km apart at typical map sizes), framing both would show nothing
     useful. Center on the point alone at `max(currentZoom, 13)`. The distance
     line still says how far the summit is.
   - **Re-check after the move:** once the move ends (`moveend`), re-test the
     point against the visible area. This covers fractional zoom snapping and a
     panel that wrapped. If it is still clipped, pan it in without zooming.
   - **3D:** the same rule, using MapLibre `cameraForBounds` with the same
     padding. Pitch and bearing are kept. Zooms are one level lower because
     MapLibre uses 512 px tiles, as in `peak-map.ts`: thresholds are 8, 12 and
     15. With pitch, "in view" is tested on the projected point within the
     padded canvas, not on geographic bounds.
   - **Reduced motion:** under `prefers-reduced-motion`, jump instead of
     animating.
   - **User control wins.** The map is not re-fitted later when the map is
     resized, the panel is opened again, or 2D and 3D are switched. After Go,
     the user owns the view. On a 2D ↔ 3D switch the pin stays at its
     coordinate, and the camera follows the coordinator's hand-off.
2. **Place the pin.** The pin is a ring with a centered dot in the accent
   color, with a white halo so it stays visible on imagery. It replaces any
   earlier pin. In 2D it lives in an extension-created pane above `markerPane`,
   because a pin placed on the summit must not be hidden by the native marker.
   That pane is `pointer-events: none` except on the pin itself. The marker is
   `keyboard: false`, so it adds no tab stop.
3. **Maybe open the location menu.** The menu opens only if the move this
   search started ends without the user interrupting it (a `movestart` the
   search did not cause cancels it) and the pin's projected point is inside
   both the map rect and the viewport. Otherwise the pin alone is the result.
   When the menu opens it behaves as if opened from the keyboard: focus enters
   the menu, and Escape returns focus to the **Go to coordinates** trigger.

Clicking the pin reopens the location menu. The pin is removed by Clear pin, by
a new search (which replaces it), or when the page goes away.

## Architecture

The review changed the ownership. The view runs in the **isolated world**. The
map side, meaning the Leaflet pin, projection, menu and 3D relay, runs in the
existing **MAIN-world map owner**, `map-layers.ts`. No Svelte enters a MAIN-world
bundle.

Why:

- The Svelte runtime writes cache fields onto `Element.prototype` and
  `Text.prototype` (`svelte/.../dom/operations.js`) and adds delegated
  listeners to `document`. In the MAIN world those land on the page's own
  prototypes. In the isolated world they land on the extension's wrappers.
- Both existing islands, Summit Cloud and the options Units panel, run outside
  the MAIN world. This design follows that proven path.
- The isolated world can read `chrome.storage` directly, so the units
  preference needs no new page-world bridge field.
- `content/map-layers.js` runs in every frame of every Peakbagger page, so it
  must stay Svelte-free. The view instead ships in a Peak-only bundle.
- `map-layers.ts` already owns everything on the map side that the feature
  needs:
  - the bound Leaflet map, frame and owner `L`;
  - 2D versus 3D frame mode;
  - the location menu and its `__bpbMapLocation` channel;
  - the Overlays row's placement;
  - the `__bpbTerrain` lifecycle messages (`init`, `loaded`, `destroyed`,
    `layerResume`).

### Modules

| Module | World / bundle | Responsibility |
| --- | --- | --- |
| `src/maps/coordinate-parse.ts` | Pure TS, isolated bundle | `parseCoordinates(text): ParseResult` implementing the rules above. Also a `summitOffset(from, to)` distance/bearing helper that reuses the haversine in `gpx-metrics.ts`. |
| `src/peakbagger/peak-map-context.ts` | Pure TS, shared | The `t=P` and `pid` validation and the peak lat/lon, extracted from `peak-map.ts`'s early checks (no behavior change), so that `peak-map.ts`, the view bundle and `map-layers.ts` gate on one definition. |
| `src/maps/CoordinateSearch.svelte` | Isolated, `content/coordinate-search.js` | The complete view: the trigger, the panel, the input, both feedback lines, Go, Clear pin, focus and keyboard behavior, and outside-close in the outer document. It has no `<style>` block. |
| `src/maps/coordinate-search.ts` | Isolated, `content/coordinate-search.js` | The controller. It gates on the peak context, waits for the slot, reads units and theme, holds `query` and `pin`, mounts the island, and talks to MAIN over the protocol below. |
| `src/maps/map-search-target.ts` | MAIN, inside `content/map-layers.js` | It is created by `installMapLayers` only for the peak context. It renders the empty slot, validates commands, moves the map, owns the Leaflet pin and its pane, projects the point, opens the menu, relays the 3D pin and reports state. It contains no Svelte. |
| `src/maps/coordinate-search.css` | Manifest `css` for the new entry, plus a copy entry in `build-config.mts` | Styles for the view. |
| Pin styles | `src/maps/map-layers.css` | `map-layers.css` already loads in every frame, including the MasterMap document where the marker lives. Styles listed on a Peak-only entry would never reach that iframe. |

The view is a full Svelte component: it renders every element of the control
and owns its own focus and keyboard handling. The controller passes plain
props, receives callbacks, and never touches the component's DOM.

```ts
interface Props {
    readonly query: string;
    readonly placeholder: string;            // "e.g. 46.8529, -121.7604"
    readonly pinned: boolean;
    readonly summary: string | null;         // "2.1 km NE of the summit"
    readonly mapReady: boolean;              // false while the map is loading or replaced
    readonly onQuery: (text: string) => void;
    readonly onSubmit: (point: { lat: number; lon: number }) => void;
    readonly onClear: () => void;
}
```

The view keeps panel open/closed as local `$state`. Panel exclusivity is a DOM
`CustomEvent('bpb-map-panel-open', { detail: 'search' | 'overlays' })` on the
document. The detail is a string, so it crosses worlds safely.
`map-layer-control.ts` listens for the `search` value and closes its panel,
and the view closes when it hears `overlays` or `map`. The Overlays control has no
outside-close today. This design does not add one, to keep it from growing.

### Slot

`map-layer-control.ts` gains an optional, empty, extension-owned
`<div class="bpb-map-tools" data-bpb-slot="coordinate-search">`, placed after
its trigger in the same flex row. `map-search-target.ts` asks for it only in
the peak context. The isolated controller mounts the island into it with
`mountIsland()`. This is the plan's "embedded map control" coexistence rule:
mount into a dedicated empty child, with one positioning owner, and never
mount into or measure another control. The slot root carries `data-bpb-slot`
so that:

- `revealOcclusions()` in `map-layers.ts` adds it to the chrome rects the SNOTEL
  reveal avoids;
- the outside-close handling for the location menu treats it as outside.

### Protocol (`__bpbMapSearch`, same-window `postMessage`)

Isolated → MAIN:

```ts
{ __bpbMapSearch: true, dir: 'toPage', type: 'go', latitude, longitude, requestId }
{ __bpbMapSearch: true, dir: 'toPage', type: 'clear' }
```

MAIN → isolated:

```ts
{ __bpbMapSearch: true, dir: 'toCS', type: 'state', mapReady, pinned, requestId?, outcome?: 'shown' | 'moved' | 'loading' }
```

- **Spoofing.** Page scripts can post the same messages. `map-search-target.ts`
  therefore accepts `go` only while `navigator.userActivation.isActive` is true
  (Chrome 72+, Firefox 120+; the floors are 128 and 142). User activation
  belongs to the window, not to a world, so the click or Enter in the isolated
  view counts. Coordinates are re-validated through the parser's range check.
  A spoofed `state` message can only change what the view shows, and the view
  validates it.
- **No screen coordinates cross the boundary.** The MAIN side projects the
  point with its own bound map: `latLngToContainerPoint`, plus the map
  container's offset in the frame, plus the frame rect and border. This mirrors
  `peak-weather-map.ts`. In 3D the frame projects the point and replies through
  the existing `locationContext` relay. The relay rebuilds that message from a
  fixed field list, so the frame marks the reply `source: 'search'` and the
  relay adds that field to its list.
- **Return focus.** `map-location-menu.ts` `show()` gains an optional
  `returnFocus` element parameter, which defaults to the target as it does
  today. `map-search-target.ts` passes the trigger it resolves from its own
  slot. No element id is taken from a message.

### 3D

`terrain-map.ts` relays a new `searchPin` frame message,
`{ coordinates: [lon, lat] | null, focus: boolean }`. The relay validates it in
the same way as `locationContext`, which `highlight` does not do today. The
frame draws the pin as its own GeoJSON layer above terrain and route. When
`focus` is set, it eases the camera and then posts `locationContext` with
`source: 'search'`, under the same interruption and viewport rule as 2D.

`map-search-target.ts` re-sends the current pin, or `null`, on `loaded` and on
`layerResume`. That covers a parked frame that resumes after the pin was
cleared in 2D, and it avoids touching `buildInitPayload`'s field allowlist.
When the map returns to 2D (`destroyed`), the target re-adds the Leaflet marker
on the next successful bind.

### Lifecycle

- **Frame replaced or reloaded:** the marker dies with the old map. It is
  re-added from state in `bind()`, which already polls until the new map
  resolves, rather than on iframe `load`.
- **Persisted `pagehide`:** the panel closes, the island is suspended, and pin
  state is kept. `pageshow` re-binds and re-adds the pin.
- **Map not ready:** `mapReady: false` disables nothing. Go shows "Map is
  loading. Try again in a moment." in the interpretation line.
- **Dispose:** remove the marker and pane, clear the 3D pin, unmount the
  island, and remove the slot.

### Privacy

Parsing is local. Searching moves the map and may open the location menu. The
menu's elevation and layer lookups are the same requests a right-click already
makes for that point, under the same cooldowns and permissions, and they are
now behind the same user-gesture requirement. Query text is never sent, logged
or stored. Mention the feature in `PRIVACY.md` beside the location menu. There
is no new data flow.

### Point inspection

The pin is not a schema overlay and has no data of its own, so it stays out of
`POINT_INSPECTION_DECISIONS`. Clicking it opens the shared menu, which runs the
inspections that apply.

## Verification

- **Unit tests** (`test/maps/coordinate-parse.test.mts`):
  - every accepted form and every rejection message;
  - URL precedence (`!3d/!4d` over `@`);
  - the decimal-comma token rules;
  - the swap rule and longitude-first input with letters;
  - the boundaries: ±90, ±85.0511, ±180, 59.999′, 60′.
  - It also checks `summitOffset` against known pairs, and
    `peak-map-context.ts` against the existing peak fixtures.
- **Component DOM test** (`test/dom/coordinate-search.dom.mts`, on the existing
  island harness; built as part of the combined fixture below):
  - open and close, and Escape returning focus;
  - Enter submitting without posting an enclosing `<form>`, with the fixture
    wrapping the slot in a form;
  - an invalid submit focusing the input and announcing once;
  - the retained query, props while suspended, and the panel-exclusivity
    events.
- **Combined fixture browser test:** load `map-layers.js` and
  `coordinate-search.js` on the `peak-rainier` fixture (which includes
  `Form1`), with a Leaflet stub that has `L`, panes, projection and
  `movestart`/`moveend`. It covers:
  - the slot appearing only on a valid peak map, and not on Ascent pages or on
    a mismatched `pid`;
  - spoofed `go` without user activation being ignored;
  - the auto-zoom branches:
    - a point already in view does not move the map;
    - a point under the open panel counts as out of view;
    - a near pair zooms out from 17 only as far as needed;
    - a near pair zooms in from 10 to at least 13;
    - the near-pair zoom is capped at 16;
    - a far point centers alone;
    - the re-check after `moveend` pans a clipped point back in;
    - checked at the default and the minimum map size;
  - the pin being replaced, cleared and re-added after a frame swap;
  - the menu opening at the projected point;
  - an interrupting drag suppressing the menu;
  - a scrolled page with the pin off-screen suppressing the menu.
  `peak-map.browser.mts` alone cannot see any of this.
- **Layout stability** (`scripts/verify-layout-stability.mts`): the trigger,
  input and Go rects are identical across idle → invalid → valid → pinned →
  cleared. Check at the default and minimum map size, on fine and coarse
  pointers, in light and dark, and at 200% zoom.
- **3D** (`npm run verify -- terrain`): the pin is drawn and the camera eased,
  the context point is inside the frame, a pin cleared in 2D does not return
  after resume, and the pin survives 2D → 3D → 2D.
- **Real extension** (`npm run verify -- chrome`, then Firefox through
  `verify -- browsers`): the new entry's manifest order, isolated-to-MAIN
  messaging, and user activation across worlds in both browsers.
- **Bundle guard (new):** `test/project/svelte-bundles.test.mts` asserts that
  the Svelte runtime ships only in an allowlist of isolated or extension-page
  outputs (the options page, Summit Cloud and coordinate search), and in no
  MAIN-world entry. Record the new bundle's raw and gzip size. Fix the stale
  note in `modern-stack-adoption.md` that names options as the only Svelte
  bundle.
- **Visual:** check the pin and the native summit marker together, the pin on
  imagery basemaps, and the panel over 2D and 3D, in both themes.

## Delivery slices

1. `coordinate-parse.ts` and `peak-map-context.ts`, with tests. The extraction
   in `peak-map.ts` is behavior-neutral.
2. `CoordinateSearch.svelte`, its CSS and component tests, not yet wired up.
3. MAIN side: `map-search-target.ts`, the control slot and `close()`, the
   `returnFocus` parameter, occlusion registration and the pin CSS in
   `map-layers.css`.
4. Isolated entry: `coordinate-search.ts`, the manifest and build-config entry,
   the combined fixture test, and the Svelte bundle guard.
5. 3D: the `searchPin` relay and frame layer, `source: 'search'` on
   `locationContext`, and the resend on `loaded`/`layerResume`.
6. A README feature line, a CHANGELOG entry and the `PRIVACY.md` mention.

## Decisions

- **No keyboard shortcut.** The trigger is reached by Tab like the rest of the
  map chrome.
- **UTM/MGRS: yes, as a follow-up after v1.** Keep the parser's `ParseResult`
  open to a `grid` form so it can be added without changing the view. That
  version must settle zone and band ambiguity (a bare easting/northing without
  a zone is rejected), WGS84-only datum wording, and precision display.
- **Keep the distance-from-summit line.** It is the straight-line
  (great-circle) distance and eight-point compass direction from this page's
  peak to the searched point, in the user's distance units, for example
  "2.1 km NE of the summit". Within 30 m it reads "At the summit". It is
  neither trail distance nor elevation. It earns its line for two reasons:
  - It exposes input mistakes at once. A dropped minus sign shows as
    "8,950 km W of the summit".
  - It answers the one thing the location menu cannot: where the point is
    relative to the peak being read about.

## Review ledger

| Finding | Resolution |
| --- | --- |
| A slot below Overlays collides with its panel and coarse trigger | Moved into the Overlays row through an owner-provided slot |
| Enter or Go submits `Form1` | `type="button"`, `preventDefault`, and a form in the fixtures |
| Pin CSS cannot reach the iframe | Pin styles moved to `map-layers.css` |
| A `postMessage` could bypass the user gesture, and the x/y offsets were wrong | `userActivation` gate; MAIN projects the point itself |
| `returnFocus` not supported; 3D relay drops fields | `show()` parameter; `source` added to the relay's field list |
| 3D init allowlist and resume would drop or revive the pin | Resend on `loaded`/`layerResume` |
| Svelte in the MAIN world touches page prototypes; no bundle guard | View moved to the isolated world; new metafile guard |
| Site dark CSS overrides the controls | Inherited from the `.bpb-map-layers` exclusion |
| Outside-close misses clicks inside the frames | Frame pointerdown, `locationDismiss` and window `blur` |
| Clear pin never visible; menu misplaced when the pin is off-screen | Panel stays open; menu only after an uninterrupted move with the pin in view |
| Live-region chatter, unnecessary `aria-disabled`, unspecified semantics | `aria-describedby`/`aria-invalid`, Go enabled, disclosure semantics spelled out |
| Units fields, parser gaps, URL forms | Units read in the isolated world; parser table rewritten |
| Tests could not see the claims | Combined two-bundle fixture with a Leaflet stub |
| SNOTEL reveal occlusion; pin under the summit marker | Slot registered as an occlusion; pane above `markerPane` |
| Implementation: a page script's `go` passed the `userActivation` gate within seconds of any real click on the page (found by the combined DOM test) | `go` also requires a trusted click or Enter inside the search control within 1 s, consumed once; the DOM test proves the activation-only gate fails it |

## Implementation notes

What shipped, where it differs from the design above, and what remains
unverified.

- **Gate.** `map-search-target.ts` accepts `go` only when window user
  activation is live *and* a trusted (`isTrusted`) click on Go or Enter in the
  input (both marked `data-bpb-search-submit`) happened in the last second,
  consumed once. Activation alone was forgeable by any page script for several
  seconds after an unrelated click. Residual risk: a page script that posts
  within a second of the user's own Go can race it; the user's submit is then
  dropped and they press Go again. The 3D relay accepts a non-null pin only
  with live activation, so a pin cannot be planted there directly, and Clear
  always sends `null` through it.
- **State.** `state` replies carry the map side's current pin coordinates, and
  the view mirrors them rather than remembering what it asked for.
- **Camera.** Each Go calls the renderer's `stop()` before measuring, so an
  earlier search's flight cannot finish after a new one starts or be
  mistaken for it. In 3D, the center comes from a second `cameraForBounds` at
  the chosen zoom.
- **Props.** The view gained `notice: string | null` for the map side's
  "Map is loading" reply; the rest of the interface is as designed.
- **Pin click.** Clicking the pin opens the menu like a right-click there:
  no forced focus, and Escape returns to the map.
- **Parser.** A Google Maps directions link is rejected (its `@` is a view
  between stops), and a bare `46,85` is rejected as ambiguous between a pair
  and a decimal-comma latitude.
- **Closing.** The panel closes on Escape (focus to the trigger), on a
  pointerdown outside it in the outer document, on a pointerdown on the 2D map
  or in 3D (`bpb-map-panel-open` with detail `map`, from the map container and
  from `locationDismiss`), and when Overlays opens. It does **not** close on
  window `blur`: that would close it whenever the user switches apps to copy a
  coordinate. A persisted `pagehide` closes it.
- **3D replay.** The terrain relay (`terrain-map.ts`) stores the latest pin
  and replays it without focus on the frame's `loaded` and `layerResume`. The
  map side does not see `layerResume`, so the relay owns the replay. The
  `searchPin` message carries the summit so the frame can frame both points.
  Pin drawing, the keep-in-view rule and the click-to-reopen hit test live in
  `src/terrain/terrain-search-pin.ts`.
- **Pin color.** A blue ring (`#1d5fd6`) with a white halo rather than the
  Overlays accent green, so it stays distinct from Peakbagger's green
  climbed-peak markers.
- **Bundle.** `content/coordinate-search.js` is 201,126 bytes raw and 48,744
  gzip in the development build. `map-layers.js` gained the MAIN side only and
  carries no Svelte.

### Verification run

- `node --test test/maps/coordinate-parse.test.mts`: every form, rejection and
  boundary, plus the summit offset and its rounding edges.
- `node --test test/terrain/terrain-search-pin.test.mts`: the relay/frame
  `searchPin` validation.
- `npm run verify -- dom --suite peak-map-context`: the shared gate against
  the Rainier, Garibaldi and Provisional captures, a mismatched pid and an
  Ascent page.
- `npm run verify -- dom --suite map-search-target`: 12 cases in hidden
  Chromium and Firefox against a Leaflet stub with real Mercator projection
  whose `stop()` ends a flight with a synchronous `moveend`, as Leaflet's
  does. They cover each auto-zoom branch, the re-check pan, a second Go
  mid-flight (shown to fail without `stop()`), interruption, the off-screen
  suppression, the refused gate, pin replace/clear/re-add and click, the 3D
  relay payload, and the slot appearing only on this peak's map.
- `npm run verify -- dom --suite coordinate-search`: both shipped bundles on
  the Rainier fixture with `Form1`, in hidden Chromium and Firefox. It covers
  row placement, panel exclusivity, invalid Enter not posting the form, the
  live region, the forged `go`, framing both points, the menu and Escape back
  to the trigger, Clear pin, and identical trigger/input/Go/panel rects and
  scroll across idle → invalid → valid → pinned → cleared at 1280 × 900.
- `npm run verify -- dom --suite map|terrain|peak|summit-cloud|svelte`, the
  maps layout-stability surface, and `npm run verify -- chrome` on the real
  unpacked extension.

### Not yet verified

- The relay's activation check and replay on `loaded`/`layerResume` (the
  relay is an untested IIFE; only its validator is unit-tested).
- A wheel zoom in 3D closes the panel (it arrives as `locationDismiss`) while
  one in 2D does not.

- The 3D pin, camera rule and `source: 'search'` context in the real MapLibre
  frame (`npm run verify -- terrain` has no search case yet), and the pin
  surviving 2D → 3D → 2D in a real browser.
- Real isolated → MAIN messaging and trusted-gesture timing in the real
  extension (the DOM tier runs both bundles in one world; `verify -- chrome`
  loads the extension but does not drive the search).
- Layout at the minimum map size, on coarse pointers, and at 200% zoom.
- A visual pass with the native summit marker and imagery basemaps.
| Second review (implementation): overlapping camera moves; `@` of a directions link read as a place; gate armed by any click in the control; relay could be planted; 3D center at the wrong zoom; rounding edges; stale row width; pin click forced keyboard focus | `stop()` before each Go; directions links rejected; gate armed only by Go/Enter; relay requires activation for a non-null pin and Clear always sends null; second `cameraForBounds` at the chosen zoom; round-then-unit; slot `ResizeObserver` and `flex: none` trigger; pin click opens like a right-click |
