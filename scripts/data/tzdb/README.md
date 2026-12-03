# Time zone data for the standalone map's start

These files are from the IANA time zone database (tzdb), version 2026e. They
are public domain. [build-peak-start-zones.mts](../../build-peak-start-zones.mts)
reads them to give each time zone a nearby start summit.

- `zone.tab` is the tzdb file, unchanged. It lists each zone with its
  principal city's coordinates, and keeps per-country entries such as
  `Europe/Oslo` that newer files fold into links.
- `links.tab` lists every tzdb link as `<target> TAB <link>`. It comes from
  the `L` lines of the same release's `tzdata.zi`. Browsers can report a
  legacy link name such as `Asia/Calcutta`.

To update both files, take them from one tzdb release, record its version in
`links.tab`'s header and here, and run `node scripts/build-peak-start-zones.mts`.
Review the printed table and the JSON diff.
