# Choose a slope angle source

**Reviewed proposal.** BPB currently shades [AWS Terrain Tiles locally](../map-layers.md#slope-accuracy).
Help people decide which source to use for identifying steep terrain.
In our two Cascades samples, USGS detected more terrain at or above 30°
at both zoom levels. AWS made fewer classification errors overall at zoom 12.
Keep one Slope angle overlay and one source preference for this browser profile.

## Settings mockup

In **Settings → Map & GPX chart → Map controls**, insert a full-width group
directly below **Remember map layer**. Show the group even when 3D, remembering
the basemap and the overlay itself are off. Use the existing Settings card,
typography, dividers and accent color. No new sidebar item.

<img src="evidence/slope-angle-source/settings.png" width="650" alt="Proposed Map controls group. The privacy notice sits above the selected AWS Terrain Tiles default and the USGS 3DEP option. Compare accuracy is collapsed below both choices.">

Above the options, explain that changing the source updates open maps on
this device and shares the viewed area with the selected provider when
shading is on. Below them, keep the reminder that USGS supplies right-click
readings and both sources can miss steep slopes.

Give the comparison context above the choices, even when the details are closed.

> At two Cascades sites, we checked which areas each source marked as 30° or steeper. Our reference used USGS elevations.

| Radio choice | Description always visible below the name |
| --- | --- |
| **AWS Terrain Tiles** · Default | Matched the reference more often at zoom 12 and loaded faster. At zoom 15, AWS missed 17–30% of steep terrain. |
| **USGS 3DEP** | Better at spotting steep terrain at both zooms. USGS was more accurate overall at zoom 15, but flagged too much terrain as steep at zoom 12. |

**[Compare accuracy](#accuracy-comparison-mockup)** opens a short inline disclosure below the choices.
Make it available before selection or activation, with no network requests.
Keep the detection tradeoff visible when collapsed. The default indicates
the existing provider. Avoid a blanket “most accurate” label because results
depend on zoom and whether missed steep terrain or false alarms matter more.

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

## Accuracy comparison mockup

With **Compare accuracy** open, show both sources side by side first.
Keep the angle differences for AWS in a separate section underneath.

<img src="evidence/slope-angle-source/comparison.png" width="430" alt="Narrow dark Settings mockup with USGS 3DEP selected and the inline comparison expanded to show the zoom 12 and 15 measurements and their limits.">

**Accuracy** still opens the map dialog, with Done, Escape and focus return.
Use the same comparison content as Settings, regardless of selected source.
Lead with the percentage of all pixels classified on the same side of 30°
as the reference. Include both steep and gentler ground.

> How often did each source agree with the reference on whether a slope reached 30°?

| Tile zoom | AWS | USGS |
| --- | ---: | ---: |
| 12 | **96.1%** | 92.6% |
| 15 | 73.5% | **97.9%** |

> We tested the same sites on different days in December 2026. USGS also supplied the reference elevations. Neither source was checked against field measurements.

**AWS angle differences** shows [absolute differences](../map-layers.md#slope-accuracy)
from the reference for AWS alone. The USGS image provides color bands,
so it cannot establish a comparable error in degrees.

| Tile zoom | Median difference | 95th percentile |
| --- | ---: | ---: |
| 12 | 0.45–0.61° | 1.87–6.12° |
| 15 | 4.40–6.28° | 14.85–24.40° |

> Each range spans the two sites. About 5% of pixels at each site differed
> by more than its 95th percentile. Differences elsewhere can be larger.
> Zooming past 15 adds no detail. Neither source predicts avalanches.

Keep the warning that differences can exceed 20° visible on the AWS legend.
For both sources explain that clear areas may mean below 20°, missing data
or unloaded tiles. Show the actual provider in attribution and the comparison
date only with the measurements. Keep **USGS slope** for point inspection
and use “USGS point estimate. May differ from map shading.”

### How to verify the copy

Use the [December 25 single-tile AWS counts](../map-layers.md#slope-accuracy)
and the [December 21 USGS colored exports](local-slope-shading.md#terrain-accuracy)
for the same two tiles at each zoom. Both used the same reference calculation.
The reference and USGS export share a data source, which may favor USGS.
The figures describe a 30° threshold test. They cannot establish which source
is closer to the true slope angle at an arbitrary location.

For each zoom, subtract misses and false alarms from 131,072 pixels, then
divide by 131,072. A miss means the shading failed to mark a reference
pixel of 30° or more as steep. A false alarm means it marked a lower-angle
pixel as steep. The [scorer](../../test/helpers/slope-score.ts) counts
transparent pixels as unmarked, which can include missing data.

| Tile zoom | AWS misses | AWS false alarms | USGS misses | USGS false alarms |
| --- | ---: | ---: | ---: | ---: |
| 12 | 2,596 | 2,476 | 0 | 9,750 |
| 15 | 26,108 | 8,614 | 0 | 2,691 |

The 17–30% range uses only reference steep pixels at each site at zoom 15.
AWS missed 10,320 of 59,844 in the linked view and 15,788 of 51,814 at
Martin Peak. The USGS samples had zero misses, which does not guarantee
complete detection elsewhere. Keep the [timing comparison](../map-layers.md#slope-accuracy)
secondary because network conditions differed.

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
  `aws`. Treat it like a device choice about where requests go. Exclude it
  from sync, legacy inheritance even with GitHub connected, import, export
  and backups. Only extension Settings can write it. Use
  [the existing save flow](../../options/options.ts).
- Send the confirmed source through the [map bridge](../../src/maps/map-layer-bridge.ts)
  and terrain configuration. Read it independently of the local opacity
  and land-type edits guarded by `!touched`. Revalidate at every boundary.
  Resolve endpoints from fixed constants. Reject preference writes from
  pages, URLs and handoffs. A page can forge a valid enum in a MAIN-world
  message. Extension-owned surfaces must read the authoritative setting
  independently. Resolve the current choice on restore, including back/forward.
- Treat Settings navigation as a trusted action with a fixed destination
  using [the extension routes](../../src/background/options-tab-routes.ts).
  Keep privileged navigation out of the page world. Do not accept an arbitrary
  fragment or URL from a page message.
- The existing `referenceSlope` flag is a benchmark constructor option.
  Define a production source contract for [tile loading](../../src/maps/map-overlay-tiles.ts),
  [Leaflet](../../src/maps/map-overlay-leaflet.ts) and
  [MapLibre](../../src/terrain/terrain-overlays.ts). Reuse the fixed
  [USGS export rule](../../src/maps/map-overlay-providers.ts) and local AWS
  calculation. Keep the same coverage, bands, native tile zooms 11–15 and
  higher-zoom enlargement. No private tile server or prefetching both sources.
- Replace only the slope layer on change. Cancel old work and isolate source
  and generation in cache keys, callbacks, retries, status and attribution.
  Retain provider cooldowns through AWS → USGS → AWS. Keep USGS point
  inspection independent of AWS outages and respect applicable USGS backoff.
  Update provider credits, privacy disclosures and readiness probes for both.

## Review and acceptance

The design review identified a hidden comparison, provider changes on other
devices, stale shading after switching and misleading accuracy claims as the
main risks. The design puts the comparison in Settings, keeps the choice local,
clears old tiles on change and describes what was measured.

Before shipping, verify the following in Chrome and Firefox.

- Open Settings via the sidebar and from the map. Exercise light and dark,
  keyboard, touch targets, 320 px and desktop widths, enlarged text, slow writes,
  failure and retry. Check selection, announcements, focus and control positions.
- With the overlay off, verify zero slope tile requests. With it on, switch
  sources on a panned map after editing opacity, in 2D, 3D and standalone.
  Verify only the selected provider receives new tile requests. Verify
  independent right-click labeling, attribution and the accuracy dialog.
- Exercise rapid switching, late tiles, an outage, a rate limit, restoring
  a tab, a map handoff, another settings tab and a restart. Check that old
  imagery never reappears and no unconfirmed choice drives a map.
- Recheck both sources against the same reference grid in one run for all
  four tiles before shipping the copy. Verify availability, legend thresholds,
  transparent pixels, and the displayed rates. If a result changes, update
  the option text, comparison and dialog together.
