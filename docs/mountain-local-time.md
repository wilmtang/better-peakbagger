# Mountain-local time and civil-time conversion

## Goal

The GPX Analyzer's clock times ("Start / Summit / Back to car"), its `Day N`
boundaries, and camping-spot detection originally used the *viewer's*
timezone. GPX timestamps are UTC, so anyone reading an ascent recorded in
another timezone saw shifted times, and day boundaries could even move
camping spots. All of these now use the **climb's local time**, and the stats
bar discloses it: *"Times in the mountain's local time (PDT)"*.

The same resolver and formatter now own the offline
[Sun and Moon position calculator](sun-position.md). Peak pages use the
validated summit coordinate; GPX analysis continues to use the trailhead. No
surface derives a mountain clock from the viewer's machine timezone.
The shared Sentinel-2 capture selector in the 2D and 3D maps uses the current
viewport center. Its compact date and 24-hour clock follow that zone's rules at
each capture instant, while selection and catalog queries keep UTC timestamps.

## Where the timezone comes from

The track's **starting coordinate** is resolved to an IANA time zone entirely
offline, from exact borders packaged with the extension.
`src/time/time-zone-at.ts` looks the zone up, and `src/time/mountain-time.ts` is
the only authored owner of formatting, local-day comparison, and editable
civil-time conversion.

- **Where do the borders come from?** [`geo-tz`](https://github.com/evansiroky/node-geo-tz),
  which packages timezone-boundary-builder's OpenStreetMap borders. It holds about
  30 MB and needs Node file access, so a content script cannot use it directly.
- **How do they fit?** Each build makes `vendor/time-zones.js`, about 1.2 MB, from
  the installed `geo-tz`; see [Keeping the zones current](#keeping-the-zones-current).
- **Why not a small lookup table?** The extension used `tz-lookup`, whose cells are
  up to about 50 km tall and spill across borders. Mount Shuksan read
  `America/Vancouver`. That was harmless until British Columbia, Alberta and
  Manitoba stopped changing their clocks, which put US peaks an hour out in winter.
- **Why not a web lookup service?** Sending coordinates off the page would
  violate the extension's privacy model. The lookup never touches the network.
- **Why the start point and not the summit?** The trailhead decides which
  side of a zone border (or of a border peak) the trip's civil time belongs
  to: an Everest climb approached from Nepal should read in Nepal time even
  though the summit is on the border with `Asia/Shanghai`.

Given the zone, `Intl.DateTimeFormat` renders wall-clock times with the
zone's real political offset and DST for the trip's date, while respecting
the viewer's 12/24-hour locale preference. Day boundaries come from the
zone's `YYYY-MM-DD` (`en-CA`) date of each timestamp.

### Keeping the zones current

`geo-tz` is a normal npm dependency, so Dependabot proposes each new release.
`scripts/time-zone-borders.mts` then compacts it during the build:

1. `geo-tz` cuts every zone into tiles. The script keeps only lines with a
   different zone on each side and joins them across tiles.
2. It simplifies each border to 100 m and stores it once, with the zone on either
   side. Where two zones claim the same land, the smaller claim wins; the only
   large case is Xinjiang, which reads `Asia/Urumqi`.
3. The build fails if any border has a loose end, because a gap could give a
   distant place's zone.

This takes about 25 seconds. The result is cached in `node_modules/.cache` until
`geo-tz` or the script changes. `test/time/time-zone-at.test.mts` compares every
summit in the bundled catalog with `geo-tz` itself, so an update that breaks the
lookup cannot merge.

The packaged file holds borders only. Clock rules and daylight saving come from
the browser. A zone newer than the browser's own data, such as `America/Coyhaique`
in Chrome 128, uses the labelled longitude estimate described below.

### How a lookup works

`timeZoneAt` finds the nearest border directly east of the point; the zone on that
border's west side is the answer. It reads the borders straight from their compact
text and takes about 0.2 ms. The open sea gives a nautical zone such as
`Etc/GMT+10`. A summit within about 100 m of a border, such as the Matterhorn, can
get either side's zone.

## Converting an editable mountain clock to an instant

Peak Sun/Moon planning and untimed GPX previews start with a civil `YYYY-MM-DD`
and minute of day rather than a recorded UTC timestamp. `mountain-time.js`
resolves the UTC instant whose formatted date and clock match that civil value
in the resolved zone:

- an ordinary local minute resolves exactly;
- a spring-forward gap snaps to the first valid minute after the gap, and the
  visible control reflects the resolved minute; and
- a repeated fall-back minute chooses the earlier occurrence.

The same conversion handles half-hour and quarter-hour zones and dates on both
sides of the international date line. If the zone is the labelled longitude
fallback, conversion uses that fixed offset directly. No `new Date(year,
month, day, ...)` local constructor is used, because that would silently apply
the viewer's timezone.

Formatter instances are cached in a bounded module-local LRU keyed by
constructor, locale, zone, and options. A missing civil time uses a bounded
offset-transition search to find the first valid minute instead of testing up
to 1,440 separately formatted minutes. The cache is page-local only: it adds no
extension storage and cannot make the answer depend on the viewer timezone.

## When a saved GPX has no usable time

GPX permits trackpoints without timestamps, and stored tracks can pass through
devices, mapping tools, format conversions, and Peakbagger's saved-track export
before the analyzer reads them. That process can leave time absent or invalid.
It can also produce syntactically valid but meaningless data: a confirmed live
case had the same generated timestamp copied onto every point, several days
after the ascent date.

The analyzer therefore treats time as a capability, not as a consequence of a
`<time>` element existing. At least two valid timestamps must advance. When
every coordinate-valid point has one, timing is complete. When some timestamps
are missing or malformed but the valid subset still advances, timed chart runs
remain available with visible breaks and coverage; the elapsed value is
labelled **Known time span** rather than complete duration. Start/back,
summit-duration, and camping inference remain limited to complete timing.

Map geometry stays in GPX document order. When every segment has complete,
internally chronological timing and the segment ranges do not overlap, metrics
and charts may safely sequence those whole segments chronologically. Partial,
malformed, internally reversed, or overlapping timing preserves source order;
individual points are never reordered. Time views still use a stable timestamp
sort, so equal timestamps retain their relative source order. An all-equal
series cannot be repaired by sorting, so its time-derived output is omitted.
The full continuity and chart fallback matrix is maintained in
[gpx-data-quality.md](gpx-data-quality.md#resulting-chart).

This validation happens before timezone resolution. A displayed mountain time
therefore always comes from a usable UTC sequence; timezone conversion cannot
repair incorrect source chronology.

Partial timing never changes the geographic owner. The timezone anchor is the
first coordinate-valid route point even when that point has no timestamp; the
first later timed point supplies timing evidence only and cannot silently move
a cross-border trailhead into another civil zone.

## When a saved GPX stores local time as UTC

Some tools write the local wall clock with a `Z` suffix. Ascent
[1650074](https://www.peakbagger.com/climber/ascent.aspx?aid=1650074) stores
`2021-02-20T08:18:00Z` for a start that Strava shows at 8:17:30 AM, so a
correct conversion displays 12:18 AM. Peakbagger's export keeps no marker for
this, and its whole-minute timestamps are normal for correct files too. A real
midnight start is indistinguishable, so the analyzer never corrects the times
by itself.

`src/gpx/gpx-local-clock.ts` compares both readings with the Sun at the
trailhead. When timing is complete, at least 55% of the recorded reading is
darker than civil twilight, and at most 10% of the local reading is, the panel
shows a notice below the chart that names the uploaded file as the source and
offers the start time **As recorded** or **As local time**. Ordinary alpine
starts are up to about half dark and stay below the first bound; a short night
climb can still show the notice. The bounds prefer misses to false alarms,
because the notice questions someone's file. They miss mislabelled summer days
with little darkness in the recorded reading, winter days that finish by
headlamp, and zones close to UTC.

Choosing the local reading applies one shift, taken from the start, to the
whole track, so durations stay as recorded even across a daylight-saving
change. Metrics and chart positions keep the recorded instants. Clock text,
day boundaries, camping, Sun & Moon and the weather cursor use the shifted
ones. The choice lasts for the page view, including segment-view switches.
**As recorded** restores the recorded reading, and the GPX file is never
changed.

## Why an offline whole-earth lookup can still fail

Every point on earth has a zone, but two failure paths are real, and both of
them must degrade instead of breaking the analysis panel:

1. **Out-of-range coordinates.** `timeZoneAt` throws
   `RangeError: invalid coordinates` for anything outside |lat| ≤ 90 /
   |lon| ≤ 180. The analyzer excludes these before timezone resolution and
   reports the coordinate-quality loss instead of passing malformed data into
   the lookup.
2. **tzdata skew.** The borders name zones as of the `geo-tz` release in the
   build; the browser's ICU has its own list. After a rename or a new zone,
   `new Intl.DateTimeFormat({ timeZone })` can throw on an id the browser does
   not know. ICU keeps aliases, so this is rare.

**Fallback:** on either failure, times use solar time rounded to the whole hour
from the start longitude (`Math.round(lon / 15)`), and the hint honestly
changes to *"(UTC−8, estimated from longitude)"*. The chart never dies on an
uncaught timezone exception. The same fallback applies if `vendor/time-zones.js`
is missing; `test/project/manifest-capture.test.mts` checks that it loads ahead of
every script that reads it.

## Performance

The camping-spot scan asks for the local day of every track point, and
full-resolution ascent-page tracks can exceed 50,000 points — an
`Intl.DateTimeFormat.format` call per point costs seconds. Day lookups are
memoized per **UTC minute**: modern IANA offsets are whole minutes, so a
UTC-minute bucket can never straddle the climb zone's local midnight.

## Testing

`test/gpx/gpx-local-clock.test.mts` pins when the local-time notice appears.
`test/gpx/gpx-analyzer.browser.mts` covers switching between the readings, and
`npm run verify -- gpx-header` checks that neither
choice moves the panel. When a false overnight disappears, its camping line goes
too; the panel holds that height until the next redraw so the buttons stay put.

`test/time/mountain-time.test.mts` pins ordinary conversion, DST gaps and folds,
Apia's skipped civil date, unusual offsets, date-line dates, bounded formatter
construction/work, formatter failure, and longitude fallback.
`test/gpx/gpx-analyzer.browser.mts` uses an overnight fixture that crosses the
*mountain's* local midnight but **not** UTC midnight, so its `Day 2` and
camping assertions hold regardless of the timezone of the machine running the
tests. One test asserts the IANA path (PDT hint), a second asserts the
labelled longitude fallback when the browser rejects the resolved timezone.
