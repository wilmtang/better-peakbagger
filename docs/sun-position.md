# Sun and Moon position calculator

Better Peakbagger adds an offline astronomical Sun and Moon calculator to
validated Peak Dynamic Maps, saved-ascent GPX analysis, and saved ascents
without a GPS track. It reports apparent
Sun and Moon azimuth and elevation, level-horizon sunrise and sunset, Moon phase
and illuminated percentage, and a compass that stays aligned with the visible
2D or 3D map.

**Settings → General → Sun & Moon** hides the section on every supported
surface and updates open pages. It is on by default, saved in `storage.sync`,
and included in settings export/import and GitHub settings backup.

It does **not** predict whether nearby terrain blocks either object, cast
shadows, clouds, smoke, or actual direct light on a slope. Its Moon visibility
band uses astronomical, level-horizon moonrise and moonset. GPX elevation is
deliberately not used as an observer-height or terrain-horizon correction.

## Supported surfaces and subjects

The **Sun & Moon** disclosure is collapsed by default and never overlays a map.

- On a Peak page, `src/maps/peak-map.ts` creates it directly below the Dynamic
  Map only after the page id, Full Screen Peak-map id, bounded focus coordinate,
  and subject name agree. The validated summit coordinate is its subject. An
  ambiguous or unsupported page gets no calculator.
- In the GPX Analyzer, `src/gpx/gpx-analyzer.ts` places it after the chart so
  opening or updating the calculator cannot move the chart point under the
  pointer. Its collapsed card shows level-horizon sunrise and sunset. Before
  selection, the first valid route coordinate supplies a clearly labelled trailhead context,
  using its recorded date/time or the complete saved ascent date with a noon
  preview. This does not select a chart point or enable copying coordinates.
  Chart hover previews the Sun and Moon at the hovered route point, then
  restores the deliberate selection (or trailhead context) when the pointer
  leaves. While the card is collapsed, the hovered reading takes the place of
  the sunrise and sunset on the same header row; open, it updates the panel.
  Neither changes the card's height. The selected point itself is never shown
  as a preview, and lifting a finger returns the header row. Click, touch, or keyboard selection fixes
  the route point. Replacing the native map keeps a still-valid chart selection,
  while loading, failure, or route invalidation clears the old subject.
- On a saved ascent without a GPS track, `src/sun/ascent-summit-sun.ts`
  shows the same collapsed ascent card at the summit. The GPX Analyzer calls
  it only when it finds no track link, so a page has exactly one owner. The
  strict saved-ascent reader shared with the weather archive must find one
  summit and a complete ascent date, or no card is shown. Nothing is shown or
  read until the settings bridge confirms the preference; defaults never
  stand in for it. The summit coordinates come from the native peak page,
  read only while the setting is on. A failure leaves the cause openable in
  the card with **Try again**, which keeps its place and focus while it
  retries. Hiding the card or leaving through the back/forward cache abandons
  a pending read; a resolved summit is kept. The weather archive reads the
  same peak page separately, because the two cards run in different worlds.
  The card is appended to the summary column of the ascent table split,
  following the split if it appears later. Without a split it sits once after
  the native tables and is never re-anchored there, so it cannot chase the
  weather card, which re-places itself in that spot. The date is fixed and the
  time is a labelled preview, initially noon, as for an untimed GPX point.
- Full Screen maps, activity capture, editors, lists, the popup, and Settings do
  not get a calculator.

Peak pages have a native date input and default to the current date and clock
time in the summit's timezone. Changing the date preserves the clock time. GPX
pages have no date input:

1. A selected point with a strictly valid timestamp uses that instant's date
   and time in the Analyzer's trailhead-owned timezone.
2. An untimed point uses a complete saved ascent date and a clearly labelled
   preview time, initially noon. A later untimed selection retains that preview.
3. Without a valid point timestamp or complete ascent date, the calculator says
   that no track or ascent date is available. It does not use today's date or
   turn a year-only ascent date into January 1.

All-equal generated GPX timestamps are not treated as recorded time. Moving the
time slider changes only the calculation for the selected route point; it
cannot move the chart selection, map marker, native map, or 3D highlight.

## Timezone and daylight-saving behavior

`src/time/mountain-time.ts` is the shared clock policy for the GPX chart and the
calculator. It resolves coordinates through the packaged `tz-lookup` raster,
[corrected near the US–Canada border](mountain-local-time.md#near-the-uscanada-border), and
uses the browser's `Intl` timezone data. The Peak surface resolves the summit;
the GPX surface continues to use the route's starting coordinate even if the
track crosses a political timezone boundary.

If lookup or formatting fails, both surfaces use the existing labelled,
whole-hour longitude estimate. The card's note names the zone of its sunrise and
sunset. A selected time in another offset, which happens only on a clock-change
day, carries its own abbreviation beside the clock. Adjacent-day
events say `previous day` or `next day` instead of flattening the solar cycle
onto one date. For editable civil times, a DST gap snaps forward to the first
valid minute and a repeated hour chooses the earlier occurrence. The viewer's
machine timezone never supplies calculation state.

See [mountain-local-time.md](mountain-local-time.md) for the shared resolver,
fallback, and GPX timing-quality contract.

## Astronomy, Moon phase, and compass orientation

`src/sun/sun-position.ts` is a narrow pure wrapper around the locally bundled
`suncalc` package. It validates coordinates, instants, and package output,
then returns apparent Sun and Moon azimuth clockwise from true north, apparent
elevation, 16-point compass labels, Sun rise/set or polar-day/polar-night state,
and Moon illumination for the same instant. The Moon phase name snaps
SunCalc's continuous phase value to the nearest eighth: New Moon, Waxing
Crescent, First Quarter, Waxing Gibbous, Full Moon, Waning Gibbous, Last
Quarter, or Waning Crescent. The separate percentage is the illuminated
fraction rounded to a whole percent; it is not derived from the phase name.

Rise/set uses observer height zero. A bounded nearby-anchor search selects the
cycle whose solar noon belongs to the requested local civil date, including
near the international date line. That cycle may legitimately rise on the
previous date or set on the next date. Missing or malformed daily events leave
the finite instantaneous Sun and Moon positions visible with a bounded
rise/set-unavailable message. Moon position and illumination are independent:
missing or malformed data for either leaves the Sun and the other lunar reading
visible while labelling only the failed value unavailable.

Absolute azimuth and elevation do not change when the map rotates. The graphic
is map-relative: for either object's azimuth `A` and accepted map bearing `B`,
its marker is drawn at `A - B`; cardinal labels use the same inverse bearing.
Native Peakbagger maps are north-up. While 3D is active,
`src/terrain/terrain-coordinator.ts` forwards only its already authenticated,
finite, normalized view bearing. Stop, failure, replacement, or return to 2D
resets the compass to bearing zero. The standalone map passes its own
renderer's bearing to the card and resets it to zero when the map turns flat or
graphics stop. Pitch is intentionally ignored.

On ordinary days, an arc inside the compass runs from the level-horizon sunrise
azimuth to the sunset azimuth through the solar-noon side of the sky. It is
omitted when daily event directions are unavailable and rotates with the same
accepted map bearing as the Sun, Moon, and cardinal labels. A second arc on a
smaller radius runs from level-horizon moonrise to moonset. Daily Moon events
retain every above-horizon interval that overlaps the requested mountain-local
date, including a rise on the previous date or a set on the next date. The
selected instant owns the arc when the Moon is up; while it is down, the arc
shows the next interval that day, or the earlier interval after the final
moonset. The card gives no moonrise or moonset clock. Polar always-up and
always-down dates draw no arc. A hollow marker means the object is below the
astronomical horizon.

Compass animation is coalesced to animation frames. Sun movement, Moon movement,
and map-bearing changes use the shortest arc across north. Bearing-only updates
affect only the decorative, `aria-hidden` compass; the absolute direction and
elevation remain text, and the bearing stream is not announced to assistive
technology. Reduced-motion preferences remove the CSS transition.

Daily events are cached by validated subject, civil date, and zone. Slider
input updates the thumb and requested wall clock immediately, then calculates
and publishes only the final minute supplied in each animation frame. Changing
the date or subject invalidates the daily-event cache; changing only map bearing
never calls the astronomy package.

The range exposes its resolved mountain clock and short zone label through
`aria-valuetext`, not the internal 0–1439 minute index. Its input/focus box is
44 CSS pixels high while the visual track remains compact. A below-horizon Sun
or Moon uses a hollow marker, the Moon row reports direction, elevation, phase,
and illuminated percentage, and the disclosure chevron follows expansion.

## Layout

`src/sun/sun-calculator.css` sizes the card by its own width with one container
query root, so Peak pages, the standalone map rail, and ascent pages share it
without host rules. From 750px the compass, day line and readings share one
band; from 480px the readings sit beside the compass above a full-width day
line; below that they stack, and below 344px the sunrise and sunset labels move
above their times.

One horizontal line covers the mountain-local day. Its thick segment is
daylight, ticks mark sunrise and sunset under their times, and the time slider's
thumb sits on it with the selected clock below. When a date's sunset falls after
midnight, `src/sun/sun-state.ts` also reads the previous evening's sunset (or
the following sunrise, for a rise on the previous date), so both lit parts of
the date are drawn. Polar dates replace the times with a sentence.

Lines keep reserved heights. Date, time, hover, retry, and recoverable failures
therefore leave the card and everything after it in place. Only a track on which
no point has a usable date gets a shorter message.

## Privacy, packaging, and failure boundaries

Coordinates, dates, times, and results remain ephemeral in the Peakbagger tab.
The calculator adds no permission, setting, storage key, provider request,
telemetry, or developer service. SunCalc, its BSD license, `tz-lookup`, and the
shared calculator stylesheet are packaged with the extension; no CDN or runtime
code download is used.

Only the MAIN-world GPX Analyzer and Peak-map bundles contain the astronomy
modules, and only those manifest entries load `css/sun-calculator.css`. The
pure state owner, `src/sun/sun-state.ts`, keeps route selection one-way and
clears stale subjects. A valid subject with a date/time or formatting failure
keeps its controls open and usable so another selection can recover. A missing
subject or zone is terminal and may disable or omit the calculator. Neither
path exposes caught exception text or interrupts the native map, chart, or
terrain lifecycle.

Unit tests cover Sun and Moon reference positions, eight-phase classification,
local-solar-noon cycle selection, adjacent-day events, polar states, DST gaps
and folds, daylight-direction arcs, bounded formatter work, route provenance,
coalesced hover/slider interaction, accessibility, responsive layout, theme,
recovery, and cleanup. Hidden
packaged-browser checks load the real manifest in Chrome and Firefox and
exercise keyboard focus, slider semantics, Moon position and phase presentation,
Peak/GPX responsive geometry, and light/dark rendering in isolated profiles.
Hardware-GPU checks rotate both supported surfaces and prove that absolute text
stays fixed and the visual compass resets in 2D. Those hidden checks do not
establish live Peakbagger markup, actual screen-reader speech, physical touch
ergonomics, native browser chrome, or window placement.
