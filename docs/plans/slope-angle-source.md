# Choose a slope angle source

**Implemented:** the [source choice](../map-layers.md#slope-source) and [Stats for nerds](../map-layers.md#stats-for-nerds).

BPB shades [AWS Terrain Tiles locally](../map-layers.md#slope-accuracy) by default.
People can choose USGS 3DEP shading instead. Where the U.S. has 1 m lidar,
USGS is more accurate at zoom 14 and closer. AWS serves elevation tiles
built in 2017 and loads new areas faster.
See [what the lidar comparison shows](#why-usgs-is-more-accurate-up-close).
Keep one Slope angle overlay and one source preference for this browser profile.
To relate the comparison to the open map, [right-click to see its zoom](#stats-for-nerds)
or keep the zoom visible while moving around.

## Settings mockup

In **Settings → Map & GPX chart → Map controls**, insert a full-width group
directly below **Remember map layer**. Show the group even when 3D, remembering
the basemap and the overlay itself are off. Use the existing Settings card,
typography, dividers and accent color. No new sidebar item.

<img src="evidence/slope-angle-source/settings.png" width="650" alt="Settings says USGS is more accurate up close where the U.S. has 1 m lidar and AWS loads faster, then offers AWS Terrain Tiles as the default and USGS 3DEP. Compare accuracy is collapsed.">

Answer the accuracy question above the choices. Keep the answer
visible with the comparison closed and follow it with the privacy notice.

> Where the U.S. has 1 m lidar, USGS is more accurate up close. AWS loads new areas faster.

> Changing this updates open maps on this device. When shading is on, the provider receives the area you’re viewing.

| Radio choice | Description always visible below the name |
| --- | --- |
| **AWS Terrain Tiles** · Default | Older elevation data, usually with 10 m detail in the U.S. |
| **USGS 3DEP** | Newer U.S. elevation data, with 1 m lidar where available. New areas can take several seconds. |

> Both sources can miss steep slopes. Right-click slope readings come from USGS.

**[Compare accuracy](#accuracy-comparison-mockup)** opens inline below the
choices without making a network request. It works before enabling the layer.
Default identifies the existing provider and does not mean more accurate.
State the tradeoff in words. Do not add badges, scores or safety ratings.

**Why AWS stays the default.** The overlay already ships with AWS, which
filled new views in under a second while USGS took 4–6 seconds in the
[recorded runs](../map-layers.md#slope-accuracy). Some USGS requests in the
lidar comparison needed retries after 502 and 504 responses. The owner may
prefer accuracy over speed. Changing the default is a one-value change here
and would send viewed areas to USGS instead of AWS for everyone who enables
the layer, so update the privacy text and release notes with it.

Use a native fieldset and legend with two stacked, fully clickable labels.
Give each radio its provider name and associate its description and the
privacy text programmatically. Keep the disclosure outside the labels.
Tab enters the selected radio, arrows change it and Space selects it.
Let text wrap at 320 px and 200% text size. Keep visible focus and at least
44 px touch targets. A checked circle identifies the choice in either theme.

## Map overlay mockup

In **Overlays**, open the arrow beside **Slope angle**. Put the provider
immediately under the heading, above opacity and the legend, on both the
shared control and the standalone map. The two examples show AWS in light
mode and USGS in dark mode. Either provider works with either theme.

<img src="evidence/slope-angle-source/map.png" width="552" alt="Two proposed Slope angle panels. Each shows Accuracy beside the heading and Change source beside the provider name. Both retain 60% opacity and the same five slope bands.">

**Change source** opens the existing **Map controls** section in Settings.
Leave the map open at its current position. Use the existing
`#map-chart-map` landing behavior and keep the group easy to reach on small
screens. Support keyboard and modified link activation. If navigation fails,
show the manual Settings path in the existing feedback area. Keep the actual
choice in Settings alone. On narrow layouts wrap actions below their labels.
Do not duplicate the provider in the legend caption.

## Stats for nerds

**Right-click the map to see the current zoom immediately.** Add a final
button to **Map location** with **Stats for nerds** on the left and
**Zoom 16.25** on the right. The number is visible before opening Stats,
even while elevation loads. Keep the button available with weather disabled,
all overlays off or a point lookup unavailable.

<img src="evidence/slope-angle-source/stats.png" width="628" alt="Mockup showing a right-click row labelled Stats for nerds with Zoom 16.25. Selecting it opens a live panel with map zoom, renderer, camera zoom, pitch, bearing, map size and slope details.">

*Illustrative values. The left panel describes the selected point. The
right panel follows the map and replaces the point panel on activation.*

Select **Stats for nerds** to leave a small nonmodal panel on this map.
Pan, tilt or zoom normally. Collapse it with the chevron to keep just the
zoom and controls. Expand it again to inspect the renderer or slope layer.
**×** closes it. Reopening **Map location** shows the same button pressed
while Stats is open. Selecting it again turns Stats off.

<img src="evidence/slope-angle-source/compact.png" width="320" alt="Compact dark panel showing Map zoom 12.00 with Expand stats and Close stats buttons.">

### What the numbers mean

| Label | Example | Meaning |
| --- | --- | --- |
| **Map zoom** | **16.25** | Current zoom on BPB’s 256 px scale. Use this number when reading the accuracy comparison. |
| Renderer | MapLibre · 3D | Engine and mode. A flat standalone map can also use MapLibre. **Leaflet + MapLibre** is a vector basemap shown in Peakbagger’s 2D map. |
| Camera zoom | 15.25 | Raw MapLibre zoom. Hide this row on Leaflet, where it would duplicate map zoom. |
| Pitch / bearing | 45° / 315° | Tilt from overhead and heading clockwise from north. Omit on maps without these controls. |
| Map size | 1,024 × 768 px | Map viewport in CSS pixels, independent of the display’s pixel density. |
| Slope source | AWS Terrain Tiles | Confirmed shading provider. The independent USGS point reading belongs to Map location. |
| Slope status | Active · 60% | Current layer state and opacity. Active means enabled and eligible, without a reported loading or error state. It does not certify tile coverage. |
| Slope tiles | Up to zoom 15 | Highest slope tile zoom BPB requests. This is not the detail of the elevation data. AWS tiles at zooms 14 and 15 usually enlarge 10 m data in the U.S. |

At zoom 16.25, explain **“Zooming past 15 enlarges the shading without
adding terrain detail.”** Show this only for eligible, visible slope shading
above the cap. A tilted view may use several tile levels. Never claim that
the camera zoom is the level of a loaded tile or a measurement of resolution.
Do not show an accuracy estimate for the current view.

Use the same zoom in the map’s **Accuracy** dialog, immediately above the
sample results. Settings can be open with multiple maps or none, so it shows
only the test zooms. No permanent zoom badge or preference is needed.

### Placement and keyboard behavior

- Anchor to the first free map corner, preferring the upper right. Avoid
  navigation, search, Overlays, attribution, scale and other open panels.
  Keep the anchor stable as values change. Never pan or resize the map to fit.
  Include Stats in the existing search and station placement checks.
- On small maps, start compact if the expanded panel would cover controls
  or leave no usable map area. Allow deliberate expansion with a bounded,
  scrollable body and a visible header. A newly opened point panel takes
  priority over Stats on overlap. Restore Stats when the point panel closes.
- Use tabular digits, reserve the zoom width, and let long values wrap.
  Keep the header controls anchored through loading, error and recovery.
  Preserve 44 px touch targets and visible keyboard focus in both themes.
- Support right-click, the context-menu key and Shift+F10 on the focused
  map. Standalone **Inspect point** also exposes the action by touch.
  Preserve existing exclusions for controls, markers with their own actions,
  and browser context menus outside the map.
- Keep Map location a dialog with real buttons. Tab and Shift+Tab must reach
  Stats and any available forecast action. Leave the dialog at its boundaries.
  Existing arrow, Home and End navigation must also account for Stats.
  Weather availability changes must never pull focus off Stats.
- Give the button a stable name, a separate accessible zoom description and
  `aria-pressed`. Label the nonmodal region **Stats for nerds**. Use
  **Collapse stats**, **Expand stats** and **Close stats** for icon names.
  Focus the disclosure on keyboard activation. Keep the map keyboard-reachable
  and return focus to the original map or search invoker on dismissal.
  Do not announce every zoom tick.
- Respect the nearest dialog, picker or editor first. With focus on this map
  or Stats, Escape closes Stats before a separate press can exit 3D. Coordinate
  the host and frame so a single keypress never does both.

### Data and lifetime

- Use the same map binding for the point action and Stats. Read native
  Web Mercator Leaflet zoom directly. Convert raw MapLibre camera zoom once
  by adding one. [Standalone layer zoom](../../src/maps/standalone/peak-map-overlays.ts)
  and [terrain layerView](../../src/terrain/terrain-frame-runtime.ts) already
  include this offset. Format to two decimals only for display. Use the
  [existing eligibility check](../../src/maps/map-layer-control.ts) on the
  unformatted value and the renderer’s slope limits.
- Reflect existing states such as Off, Hidden at 0%, Zoom in, Outside coverage,
  Loading, Partial, Service busy and Unavailable. Use the active overlay’s
  status, never the point query’s result. On incompatible basemaps report
  **Native zoom** only if reliable and **Slope unavailable on this map**.
  Omit a 256 px comparison or detail inference there. Show an em dash for
  unknown readings. Never substitute zero or another map’s last value.
- Extend the [native point menu](../../src/maps/map-location-menu.ts) and
  [standalone point readout](../../src/maps/standalone/PointReadout.svelte)
  with the same interaction. Keep Stats separate from point requests and the
  standalone peak chooser. Closing the point inspection cancels its pending
  work without closing Stats. Scope IDs, subscriptions and state per map.
- Read once on opening, coalesce movement updates at most once per animation
  frame, skip unchanged text and refresh on settle. Use direct map events
  where available. For embedded 3D, use a validated numeric snapshot on
  opening and an opt-in update through the [terrain host](../../src/terrain/terrain-map.ts).
  Preserve frame identity, generation and bounds checks. Never drive
  [layerView](../../src/maps/map-layers.ts) on every frame. It triggers
  overlay work and station lookups. Stats rendering must never do so.
- Pause updates while hidden. Rebind on a same-map 2D/3D switch and clear
  old values until the new renderer responds. Ignore late updates and dispose
  listeners on close, replacement or navigation. No persistence or handoff.
- Opening Map location still runs its normal eligible point queries. Stats
  adds zero requests, permissions, storage, telemetry or clipboard writes.
  Use finite numeric fields and fixed labels only. Exclude coordinates,
  routes, custom layer names, URLs, credentials and raw error strings.

## Accuracy comparison mockup

With **Compare accuracy** open, give both columns equal visual weight.
Label the table with a visible caption and use row and column headers.
Group the rows under the two questions so neither error is hidden.

<img src="evidence/slope-angle-source/comparison.png" width="430" alt="Dark Settings with USGS selected. Compare accuracy shows the share of steep terrain each source missed and the share of gentler terrain it shaded as steep, by map zoom, compared with lidar.">

**Shading compared with lidar in U.S. mountains. Lower is better.**

| Map zoom | AWS | USGS |
| --- | ---: | ---: |
| *Steep terrain missed* | | |
| 14 and closer | 7–30% | 0–3% |
| 13 | 12–21% | 1–17% |
| 12 | 11–17% | 6–10% |
| *Gentler terrain shaded as steep* | | |
| 14 and closer | 3–55% | 0–6% |
| 13 | 11–18% | 5–21% |
| 12 | 13–15% | 18–21% |

> Steep means 30° or more. Up close means zoom 14 or closer. Ranges span the places we sampled in December 2026: six up close and two each at zooms 13 and 12.

> Up close, the lidar is usually the same survey USGS shows, which favors USGS. Against a separate survey at Mount Washington, USGS missed 3% of steep terrain and AWS missed 23%.

> Results were mixed at zooms 12 and 13. We haven’t tested places without 1 m lidar or outside the U.S.

Rows use the map zoom rounded to the nearest whole number, as the slope
layer does. Zoom 13.60 belongs to **14 and closer**. In the map dialog,
mark the current row with text as well as color. Mark none below zoom 11.5.

### Map accuracy dialog

Keep **Accuracy** in the map panel, with Done, Escape and focus return.
Show the sentence from Settings, the current map zoom, the same table and
its notes. Use the same content whichever source is selected. End with
“Zooming past 15 adds no detail. Neither source predicts avalanches.”

This replaces the current dialog’s [AWS and USGS angle differences](../map-layers.md#slope-accuracy).
Those compare two estimates. The lidar table answers which one to choose.

Use one legend note for both sources. Remove the claim about 20° differences
from the current legend.

> Clear areas may be below 20°, missing data or still loading. Neither source predicts avalanches.

Credit the selected provider in attribution. Keep **USGS slope** for point
inspection and use “USGS point estimate. May differ from map shading.”

### Why USGS is more accurate up close

The two sources start from different elevation data.

| | AWS Terrain Tiles | USGS 3DEP |
| --- | --- | --- |
| Updates | [Version 1.1 was built in 2017. No regular updates are planned.](https://github.com/tilezen/joerd/blob/master/docs/data-sources.md) | [Service metadata](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer) listed data published through December 21, 2026. |
| U.S. detail | Usually 1/3 arc-second, about 10 m. Some areas have 3 m. Every sampled tile names a 1/3 arc-second source in its `x-amz-meta-x-imagery-sources` header. | At zooms 14 and 15, 1 m lidar where available. At 13, usually 1/3 arc-second. At 12 and below, 1 arc-second, about 30 m. |
| Canada and Mexico | Canada’s own elevation model in the Rockies, SRTM at Pico de Orizaba. | 1 arc-second data at the points checked in the Canadian Rockies and at Pico de Orizaba. |

USGS chooses a raster by the requested pixel size. Its advantage is therefore
greatest up close. At zoom 12 its data is coarser than AWS and its shading
runs steeper, so missing less steep terrain there does not show better accuracy.
Even in the U.S., places without 1 m lidar fall back to older or coarser
data. Never tell people that USGS always has 1 m detail or is always more accurate.

[Run the lidar probe](../../scripts/measure-slope-lidar.mts) with
`node scripts/measure-slope-lidar.mts --live`. It compares the shipped AWS
calculation and the [corrected USGS colors](#correct-the-usgs-color-breaks)
with 1 m lidar averaged to each map pixel. See the [results by site](../map-layers.md#which-source-is-more-accurate).

- At zooms 14 and 15, USGS shading and the reference usually come from the
  same lidar survey. Those rows test how faithfully each source shows the
  best available survey. The Mount Washington sample instead uses a flight
  from a different survey. USGS missed 3.2% of its steep terrain and AWS
  missed 22.9%.
- Lidar can also be wrong, especially under dense forest, on cliffs and on
  changing snow or ice. No slope was measured on the ground.
- A site with little gentle terrain can have a high percentage in the second
  group from few pixels. Show both groups and keep the ranges.
- The earlier comparison used USGS elevations as its reference at two
  Cascades sites. It could not show which source was more accurate, and
  the share of terrain each source shades cannot either.

Keep [loading and data usage](../map-layers.md#slope-accuracy) qualified
as test observations because the runs had different cache and network states.

#### Correct the USGS color breaks

The earlier `SLOPE_RULE` left the output type unset. The service then
rounds slopes to whole degrees before choosing a color, so every band started
0.5° early and 29.5° appeared as 30–35°. Checks at zooms 12 and 15 found
this on every break. Add `outputPixelType: 'F32'` to the inner
`Slope Degrees` function. The same checks then changed color at exactly
20, 30, 35, 40 and 45°. Test the request rule and a live sample of the breaks.
The change also affects the USGS benchmark modes and gives USGS tiles
new URLs, so earlier cached timings and pixel counts no longer describe them.
Time the corrected request before shipping the loading-speed copy.

## How a change behaves

| Event | Expected behavior |
| --- | --- |
| First use or upgrade | A successful read with no saved choice selects AWS. The overlay stays off until enabled. Opening Settings makes no tile requests. |
| Choose a radio | Use normal Settings autosave. Show the selection immediately and announce saving. Maps follow only the confirmed value. Focus stays in the group. |
| Save succeeds | Announce “Slope source saved.” Preserve each map’s enabled state, opacity, position, zoom and other overlays. Refresh enabled slope layers with positive opacity, supported basemap, zoom and coverage, even if the previous provider failed. Inactive maps use the new choice on resume. |
| Read or save fails | On initial read failure hold slope requests and offer Retry. On save failure restore the last confirmed choice, leave maps unchanged and announce “Couldn’t save the slope source. Try again.” Never infer a provider from a failed read. |
| New tiles load | Clear the old shading and switch attribution together. Show “Loading USGS 3DEP…” or “Loading AWS Terrain Tiles…” in the existing map status. Never show old colors under a new name. |
| Partial load, outage or rate limit | Show available tiles from the selected source only. Name that source in the existing map error and honor its Retry deadline. Keep the preference and Change source accessible. Never silently switch providers. |

Use the existing save queue. Coalesce unsent choices, ignore stale completions
and keep the latest confirmed value for rollback. A brief selection may
already have saved and started requests. Tell users about live changes before
the controls. Keep the radio rows, status area and following section stable
during saves. Only explicit disclosure expansion should move later content.

## Implementation boundaries

- Add a separate validated `slopeSource` enum (`aws` or `usgs`) in
  [the shared schema](../../src/settings/settings-schema.ts). Default to
  `aws`. Add it to `LOCAL_ONLY_KEYS`, since it is a device choice about where
  requests go. This excludes it from sync, import, export and backups.
  It does not stop [settings reads](../../src/settings/settings.ts) from
  inheriting a synced value when this device has no record. Take the value
  only from the device record, beside the existing `developmentInstall`
  override. Test a planted synced value with and without GitHub connected.
- Only extension Settings can write it, through [the existing save flow](../../options/options.ts).
  `SETTINGS_PATCH` in the [worker](../../src/background/background.ts)
  accepts most keys from Peakbagger content scripts, so reject `slopeSource`
  there unless the sender is the Settings page. Keep it out of the page
  bridge and standalone map allowlists.
- Name the type differently from the existing `SlopeSource` in
  [slope-grid.ts](../../src/maps/slope-grid.ts), which means AWS or Mapterhorn.
- Send the confirmed source through the [map bridge](../../src/maps/map-layer-bridge.ts)
  and terrain configuration. Read it independently of the local opacity
  and land-type edits guarded by `!touched`. Revalidate at every boundary.
  Resolve endpoints from fixed constants. Reject preference writes from
  pages, URLs and handoffs. A page can forge a valid enum in a MAIN-world
  message. Extension-owned surfaces must read the authoritative setting
  independently. Resolve the current choice on restore, including back/forward.
- Treat Settings navigation as a trusted action with a fixed destination.
  The [extension routes](../../src/background/options-tab-routes.ts) currently
  open only the beta and custom-layer sections. Add one action for
  `map-chart-map` that accepts Peakbagger and standalone map senders.
  Standalone maps also need it in `CUSTOM_MAP_ACTIONS` in
  [trusted-actions.ts](../../src/background/trusted-actions.ts) and in the
  sender check in `openBetaSettings`, which names only the custom-layer action.
  Keep privileged navigation out of the page world. Do not accept an arbitrary
  fragment or URL from a page message.
- The former `referenceSlope` flag was a benchmark constructor option.
  `slopeSource` replaces it as the production contract for [tile loading](../../src/maps/map-overlay-tiles.ts),
  [Leaflet](../../src/maps/map-overlay-leaflet.ts) and
  [MapLibre](../../src/terrain/terrain-overlays.ts). Reuse the fixed
  [USGS export rule](../../src/maps/map-overlay-providers.ts), with its
  [breaks corrected](#correct-the-usgs-color-breaks), and the local AWS
  calculation. Keep the same coverage, bands, native tile zooms 11–15 and
  higher-zoom enlargement. No private tile server or prefetching both sources.
- Replace only the slope layer on change. Cancel old work and isolate source
  and generation in cache keys, callbacks, retries, status and attribution.
  Retain provider cooldowns through AWS → USGS → AWS. Keep USGS point
  inspection independent of AWS outages and respect applicable USGS backoff.
  Update provider credits, privacy disclosures and readiness probes for both.
  The [release probe](../../scripts/release-readiness.mts) now checks only
  AWS for slope, allows only that URL and `edits.nationalmap.gov`, and
  expects exactly five results. Update all three. Retry USGS gateway errors a bounded number of times and
  report a lasting outage. Never count a failed USGS probe as a pass.
- The source choice shipped first. Stats for nerds does not depend on it and
  is a separate change with its own checks.

## Review and acceptance

The first review found a hidden comparison, provider changes on other
devices and stale shading after switching. The second found that the design
declined to say which source was more accurate although lidar could answer
that. A third found USGS colors starting 0.5° early, an accuracy claim that
reached past the lidar sites and settings paths that could bypass the
device-only choice. The design now covers each of these.

Before shipping, verify the following in Chrome and Firefox.

- Check the right-click zoom with and without weather, blocked basemaps,
  disabled overlays, delayed point readings and a failed lookup. Verify
  keyboard and standalone touch access, focus return, and one Escape per
  surface, including from inside the terrain frame.
- Match Leaflet 12.00 with MapLibre camera 11.00, then camera 15.25 with
  map 16.25 and max slope detail 15. Exercise fractional zoom near the
  visibility threshold, mixed levels under tilt and rapid source changes.
  Confirm displayed values follow the owning map without stale frames.
- Put two maps at different zooms on one page. Open Stats on both, then
  zoom, collapse, close or replace one map. The other map must keep its
  own values, panel state and keyboard behavior.
- Run identical movements with Stats closed, expanded and compact. Compare
  requests against the same inspection baseline. Verify no additional tile,
  station or point requests, no camera movement on open, and no listeners
  after teardown. Check a 450 × 450 embed, a 320 px standalone view and
  full-screen maps in both themes at normal and enlarged text sizes.
- Open Settings via the sidebar and from the map. Exercise light and dark,
  keyboard, touch targets, 320 px and desktop widths, enlarged text, slow writes,
  failure and retry. Check selection, announcements, focus and control positions.
- With the overlay off, verify zero slope tile requests. With it on, switch
  sources on a panned map after editing opacity, in 2D, 3D and standalone.
  At enlarged text sizes, check that provider names can wrap without
  moving **Change source** when switching providers.
  Verify only the selected provider receives new tile requests. Verify
  independent right-click labeling, attribution and the accuracy dialog.
- Exercise rapid switching, late tiles, an outage, a rate limit, restoring
  a tab, a map handoff, another settings tab and a restart. Check that old
  imagery never reappears and no unconfirmed choice drives a map.
- Rerun the lidar probe before shipping the copy. Every sample must finish.
  Update the table if a rounded range changes and remeasure if either
  renderer changes. Check that the speed and accuracy tradeoff is visible
  before selection. Check that the copy limits the accuracy claim to close
  zoom where the U.S. has 1 m lidar, and that no text calls either source safe.
