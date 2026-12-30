# Acknowledgements

Better Peakbagger is licensed under the
[GNU Affero General Public License v3.0 or later](LICENSE). This document records
the license notice for software distributed with the extension, credits external
data services, and acknowledges projects that inspired its design.

The packaged `THIRD_PARTY_NOTICES.txt` is generated from the complete shipped
npm dependency graph and retains each package's full license and notice text.
It is the authoritative notice inventory; the summaries below provide human
context for the extension's principal dependencies and inspirations.

## Third-party software

### Chart.js

Better Peakbagger distributes the locked Chart.js UMD build as
`vendor/chart.umd.min.js`.

- Project: [Chart.js](https://www.chartjs.org/)
- Source: [Chart.js](https://github.com/chartjs/Chart.js)
- License: MIT
- Packaged license text: `vendor/chart-LICENSE.txt` (copied from the npm package at build time)

### CodeMirror

Better Peakbagger bundles CodeMirror 6, including its Lezer parser
dependencies, into `content/ascent-editor.js` to provide the Markdown source
editor.

- Project: [CodeMirror](https://codemirror.net/)
- Source: [CodeMirror repositories](https://github.com/codemirror)
- License: MIT
- Packaged license text: `THIRD_PARTY_NOTICES.txt`

### BetaCreator

Better Peakbagger's X-shaped Bolt, plus the Piton, Rappel, and Belay photo-topo
SVG paths, adapt canvas stamp geometry from BetaCreator, the editor used by
Mountain Project. The coordinates were normalized and translated to SVG; the
Better Peakbagger-only Anchor symbol is not derived from BetaCreator.

- Project: [BetaCreator](https://github.com/nemophrost/betacreator)
- Source: [BetaCreator stamp views](https://github.com/nemophrost/betacreator/tree/2a3b7898f009fbf4cf116673e121cf16202a5498/js/betacreator/views/stamps)
- Copyright: 2012 Alma Madsen
- License: Apache License 2.0
- Packaged license text: `vendor/betacreator-LICENSE.txt`

### MapLibre GL JS

Better Peakbagger loads the locked MapLibre GL JS ESM distribution directly from
the extension-owned terrain frame. Its main module, module worker, shared module,
and stylesheet are copied unmodified under `vendor/`.

- Project: [MapLibre GL JS](https://maplibre.org/projects/gl-js/)
- Source: [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js)
- License: BSD 3-Clause
- Packaged license text: `vendor/maplibre-LICENSE.txt` (copied from the npm package at build time)

### Vector tile codecs

Custom overlays bundle `@mapbox/vector-tile` and `pbf` (BSD 3-Clause), and
`@maplibre/vt-pbf` (MIT) into the packaged parser worker. They decode MVT geometry
and re-encode cropped parent tiles for the shared 2D/3D rendering contract.
Their complete license notices are included in `THIRD_PARTY_NOTICES.txt`.

- Sources: [vector-tile-js](https://github.com/mapbox/vector-tile-js),
  [pbf](https://github.com/mapbox/pbf), [vt-pbf](https://github.com/maplibre/vt-pbf)

### Marked

Better Peakbagger distributes the locked, unmodified Marked UMD browser build
as `vendor/marked.umd.js`. The trip-report converter consumes its Markdown
token stream and does not use its HTML renderer.

- Project: [Marked](https://marked.js.org/)
- Source: [Marked](https://github.com/markedjs/marked)
- License: MIT
- Packaged license text: `vendor/marked-LICENSE.txt` (copied from the npm package at build time)

### TipTap

Better Peakbagger bundles the locked TipTap core with its TipTap extension and
ProseMirror dependencies into `content/ascent-editor.js` to provide the
rich-text editor.

- Project: [TipTap](https://tiptap.dev/)
- Source: [TipTap](https://github.com/ueberdosis/tiptap)
- License: MIT
- Packaged license text: `THIRD_PARTY_NOTICES.txt`

### tz-lookup

Better Peakbagger bundles PhotoStructure's maintained copy of Dark Sky's
`tz-lookup`, unchanged, into the scripts that show a mountain's local time. It
turns a coordinate into an IANA time zone entirely offline.

- Project: [@photostructure/tz-lookup](https://github.com/photostructure/tz-lookup)
- Source: [@photostructure/tz-lookup](https://www.npmjs.com/package/@photostructure/tz-lookup)
- License: CC0-1.0 (public-domain dedication)
- Data: simplified from
  [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder),
  © OpenStreetMap contributors, available under the
  [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/)
- Packaged license text: `vendor/tz-lookup-LICENSE.txt` (copied from the npm package at build time)

### US–Canada border

Better Peakbagger packages a simplified US–Canada border so mountain clocks use
the right country's time zone. It is derived from the US Census Bureau's 2025
TIGER/Line state boundaries.

- Source: [TIGER/Line Shapefiles](https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html)
- License: public domain (US government work)

### SunCalc

Better Peakbagger bundles the locked SunCalc ESM distribution into the Peak-page
and GPX-analyzer calculators. It computes apparent Sun position and rise/set
events locally in the browser without a network service.

- Project: [SunCalc](https://github.com/mourner/suncalc)
- Source: [SunCalc](https://www.npmjs.com/package/suncalc)
- License: BSD 2-Clause
- Packaged license text: `THIRD_PARTY_NOTICES.txt`

### Svelte

Better Peakbagger precompiles UI components with Svelte and bundles only its
client runtime helpers (`esm-env` and `clsx`) into `dist/options/options.js` for the
Units settings panel and `dist/content/summit-cloud.js` for the Summit Cloud Cover controls.

- Project: [Svelte](https://svelte.dev/)
- Source: [Svelte](https://github.com/sveltejs/svelte)
- License: MIT
- Packaged license text: `THIRD_PARTY_NOTICES.txt`

### USGS 3DEP

Slope shading can instead come from the [USGS 3D Elevation Program](https://www.usgs.gov/3d-elevation-program)
image service. Right-click slope readings always do. USGS data is in the public domain.

### Terrain Tiles on AWS

By default, the optional slope overlay uses [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/),
maintained by Mapzen. See the [source credits and terms](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
USGS supplied 3DEP, GMTED2010 and SRTM. NOAA supplied ETOPO1. Mexican
elevation data comes from INEGI’s 2016 continental relief. Canadian data
includes information under the [Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada).
ArcticDEM uses DigitalGlobe imagery with NSF support under awards 1043681,
1559691 and 1542736. [Cascade Climbers](https://cascadeclimbers.com/forum/fawiki/explorer/)
inspired the single-tile approach.

### Mapterhorn

The optional 3D view requests elevation tiles from
[Mapterhorn](https://mapterhorn.com/). Mapterhorn is an external open-data
service, not bundled software or executable code. Its terrain-source
attributions are available on the
[Mapterhorn attribution page](https://mapterhorn.com/attribution/) and are also
shown in the rendered map.

### Open-Meteo

Summit forecasts, recent weather, and historical ascent weather are powered by
[Open-Meteo](https://open-meteo.com/), an open-source weather project that makes
these data available without an API key. Better Peakbagger uses its hosted APIs;
the server software is not bundled with the extension. Both weather cards show
a linked **Powered by Open-Meteo** attribution.

- Source: [Open-Meteo server](https://github.com/open-meteo/open-meteo)
- Server license: GNU Affero General Public License v3.0 or later
- API data license: [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://open-meteo.com/en/licence); underlying datasets retain their provider licences.
- Hosted API access: free for non-commercial use, subject to [Open-Meteo's terms and usage limits](https://open-meteo.com/en/terms).

### Standalone peak catalog

The extension packages a worldwide subset of Wikidata items with a
Peakbagger mountain ID, Earth coordinates, and an English label. Elevation,
prominence and country come from Wikidata when their values are unambiguous.
The catalog carries its import date and each Wikidata item ID.
[Wikidata licensing (CC0)](https://www.wikidata.org/wiki/Wikidata:Licensing) ·
[Peakbagger mountain ID property](https://www.wikidata.org/wiki/Property:P3109)

### Offline place search

Place data © [GeoNames](https://www.geonames.org/) under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Better Peakbagger
filters the [worldwide extracts](https://download.geonames.org/export/dump/)
to outdoor features, normalizes names and aliases, adds locality and nearby
town labels, quantizes coordinates and compresses the result for offline
search. The 2026-12-22 snapshot includes summit links derived from
[Wikidata](https://www.wikidata.org/wiki/Wikidata:Licensing) under CC0.

## Inspiration

### Peakbagger GPX Ascent Logger

Better Peakbagger's activity-to-ascent draft workflow was inspired by Nelson
Wolf's
[Peakbagger GPX Ascent Logger](https://github.com/npwolf/peakbagger_gpx_ascent_logger),
which demonstrated how a GPX track could be used to discover nearby summits and
prepare Peakbagger ascent pages for review.

Copyright (c) 2025 Nelson Wolf. The upstream project is available under the
[MIT License](https://github.com/npwolf/peakbagger_gpx_ascent_logger/blob/main/LICENSE).
It is credited here as design inspiration and is not distributed as a runtime
dependency of Better Peakbagger.

### peakbagger-cli

The Cloudflare bypass strategy documented in the project's development
guidelines — using Patchright with an isolated persistent Chrome profile,
waiting for challenge clearance, and reusing only the minted cookies — follows
the approach demonstrated in
[peakbagger-cli](https://github.com/dreamiurg/peakbagger-cli)'s
[browser transport](https://github.com/dreamiurg/peakbagger-cli/blob/main/peakbagger/browser_transport.py).
The runtime managed-challenge signature follows its
[HTTP client](https://github.com/dreamiurg/peakbagger-cli/blob/main/peakbagger/client.py):
status 403 plus either the `cf-mitigated: challenge` header or `Just a moment`
near the start of the response body.
The project's rate-limit spacing for Peakbagger page fetches also used
peakbagger-cli's default as a reference point.

Copyright (c) 2025 PeakBagger CLI Contributors. The upstream project is available under the
[MIT License](https://github.com/dreamiurg/peakbagger-cli/blob/main/LICENSE).
It is credited here as design inspiration and is not distributed as a runtime
dependency of Better Peakbagger.
