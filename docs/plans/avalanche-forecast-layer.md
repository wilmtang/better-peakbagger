# Avalanche forecasts: peak links and map layer

This is the one plan for avalanche forecasts. It has two parts:

| Part | Scope | Status |
| --- | --- | --- |
| [Map layer](#map-layer) | Canada and the US | Both countries in 2D, 3D and Full Screen implemented December 28, 2026, not yet released |
| [Peak-page links](#peak-page-links) | Worldwide | Shipped October 12, 2026 |

[Other countries](#other-countries-for-the-layer) lists candidates for the layer
after Canada and the US. Neither part is an avalanche *risk* assessment for a
mountain or route: a regional forecast, terrain exposure and a route assessment
are different products.

# Map layer

## Outcome

Turn on **Overlays → Avalanche forecasts**. Forecast zones appear in the standard
danger colors. Right-click inside a zone and choose the first item to open that
zone's forecast on the issuing center's website.

```text
┌──────────────────────────────────┐
│ Elevation            ≈ 10,700 ft │
│ 48.7768, -121.8132               │
│ Terrain estimate · Mapterhorn    │
│ ■ Avalanche forecast           ↗ │  ← focused; Enter opens it
│   West Slopes North              │
│   3 Considerable · until 6 PM    │
│   NWAC                           │
│ Forecast and archive for this …  │
└──────────────────────────────────┘
```

It works on peak and ascent maps, BigMap, 3D and Full Screen. The layer is off by
default.

## Decisions

1. **Use the two national feeds directly.** Each covers its whole country, sends
   `Access-Control-Allow-Origin: *`, and needs no key. No server, host permission
   or worker route is needed.
2. **The right-click item appears only while the layer is on.** An off layer must
   not contact a provider. Boundaries cannot be bundled instead: Canadian areas
   are regrouped between bulletins and their IDs change.
3. **Right-click only.** Left click keeps selecting peaks, routes and fires. The
   existing Menu key and Shift+F10 path opens the same item for the map center.
4. **One page-owned snapshot feeds 2D, 3D and the menu**, so the link always
   matches the color under the pointer and switching to 3D does not refetch.
5. **US zones are on by the owner's decision, December 28, 2026.** The feed needs no
   key and works from a browser. Avalanche.org's API page still says to contact it for
   permission, its API guide does not, and no permission is on record. Send the
   [request](#permission-request-to-send) and record the answer here.
6. **One provider contract.** A country adds a table entry and a field adapter.
   Everything else is shared, so both countries behave the same way.

## Sources

Checked live on December 28, 2026.

| | United States | Canada |
| --- | --- | --- |
| Request | `api.avalanche.org/v2/public/products/map-layer` | `api.avalanche.ca/forecasts/en/` `areas`, `metadata`, `products` |
| Zones | 93, with 12,221 vertices | 25, with 8,416 vertices |
| Size, compressed / raw | 112 KB / 346 KB | 93 KB / 426 KB for all three |
| Boundary | In the feature | `areas`, joined by area ID; all 25 matched |
| Rating | `danger_level` | `metadata.icons`, for the current period |
| Expiry | `end_date` | `products.report.validUntil` |
| Link | `link` | `metadata.url` |
| Terms | [Contact for permission](https://api.avalanche.org/). Displays [must be published and expired accordingly](https://github.com/NationalAvalancheCenter/Avalanche.org-Public-API-Docs) | [Free public APIs](https://avalanche.ca/data-sharing-policy). Credit and link Avalanche Canada, plus any other issuing agency |

Neither provider's pages state a rate limit. The Canadian API reference did not
load during this check, so its fields come from the live responses.

### Traps found in the data

- **US times are UTC but carry no offset.** `2026-12-29T02:00:00` for NWAC matches
  `2026-12-29T02:00:00+00:00` in its product record. `new Date()` would read the
  bare value as local time and expire forecasts hours off. Append `Z`.
- **`danger_level: -1` means no rating, not low.** 39 of 93 zones had it. Of
  those, 22 had no dates and 17 had a current unrated bulletin. A rating without
  dates also shows as **No rating**, because its validity is unknown.
- **Canada's current rating depends on the time.** Choose the `icons` entry where
  `from ≤ now < to`, then its highest elevation band. This matched the issuer's
  `highestDanger` for every rated area. Unrated areas can say `norating` or
  `earlyseason`.
- **Zones overlap.** Haines Pass (Canada) and Chilkat Pass (US) share ground. Show
  both links; never pick one.
- **Some links are not zone pages.** All 10 Colorado zones link to the CAIC home
  page. Three zones link to observation pages. Open what the issuer publishes.
- **One link is `http:`** (Seeley Lake). Its host redirects to HTTPS.
- **Names can be long.** Canadian titles reach 126 characters.

## Behavior

### Map

| Rating | Fill |
| --- | --- |
| 1 Low | `#55b64f` |
| 2 Moderate | `#f4e500` |
| 3 Considerable | `#ff9933` |
| 4 High | `#ed1c24` |
| 5 Extreme | `#231f20` |
| No rating, early season, expired | `#888888`, half strength |

Low to Considerable are the US feed's own values. High and Extreme did not appear
in that feed on the day, so they come from NWAC's website code. Both
countries use one local table, so the border does not change colors.

- Default opacity is 40%, with the usual slider. Every zone has a thin dark
  outline, so adjacent zones with the same rating stay distinct. Extreme has a white
  one and never fades, because near black disappears on a dark basemap.
- Fill fades from full strength at native zoom 8 to half of it at zoom 11. A
  regional rating should not look slope-specific, and terrain must stay readable.
- **Slope angle uses similar yellow, orange and red for a different meaning.** It
  starts at zoom 11. While it is on, avalanche zones show only their outlines from
  that zoom, also while slope tiles load or fail, because some may still be showing.
  The row says **Outline only** and its detail says the edges may be off screen.
  Extreme's outline gets a white edge.
- Place zones above Sentinel-2 and below public lands (rank 255). They take no
  pointer events, so native clicks and right-clicks keep working.

### Overlays row

A peak map often opens inside a single zone, where color alone says little. The
row therefore says **Summit** and its rating, such as **3 Considerable**, wherever the
map has been moved. A map without a summit says **Map center**. Its detail adds when the rating ends, a link to that zone's forecast for people who
cannot right-click, opacity, a six-swatch legend, both sources and this line:
**Regional rating, not for a specific slope. Right-click a zone for its full
bulletin.**

### Right-click item

| Situation at the clicked point | Item |
| --- | --- |
| One zone | Zone name, rating, expiry, issuer and link |
| Overlapping zones | One item per zone |
| Unrated | **No rating** and the link |
| Expired | **Forecast expired** and the link; no danger color |
| Feed still loading | **Loading avalanche forecast…**, replaced in the same space |
| Outside every zone, every provider that could cover the point loaded | **No avalanche forecast zone here**, no link |
| No match and such a provider failed | **Couldn't check US forecasts** or **Canadian forecasts**, linking to that country's forecast map |

- The item is a real link that opens a new tab with `noopener noreferrer`, so
  middle-click and Copy Link work.
- It comes before the weather action and gets initial focus. It joins the menu's
  arrow, Home, End and Tab order.
- Show a current rating's expiry in the user's local time, such as **until 6 PM**.
  Add the day when it is not today. Omit it for unrated and expired zones.
- Names wrap to two lines, then truncate. The accessible name keeps the full text.
- "No zone here" never says or implies that there is no avalanche danger.

### Refresh and failure

- Fetch once when the layer turns on, then every 30 minutes while visible and two
  minutes after a forecast expires, since the next bulletin usually follows. Ask a
  failed provider again after five minutes. Hidden tabs do not poll. Use `cache: 'no-cache'` so the
  browser revalidates the US ETag; an unchanged feed returned 304. Do not set the
  header by hand: the feed's CORS policy does not allow it.
- Set a timer for the next expiry or Canadian rating period. Recheck validity on
  tab return and BFCache restore, before painting.
- The countries load, fail and wait independently. If one fails, keep the other and
  say which is missing, but only where it could cover the view. Never let one hide
  the other's loaded rating or block its Retry. After a failed refresh, keep the last
  snapshot until each forecast's own expiry.
- Coverage boxes follow the border. Two US zones pass the US outline: Chilkat Pass,
  mostly in British Columbia and Yukon, and Cordova's offshore edge. Check every
  published zone against `FORECAST_COVERAGE` when boundaries change.
- Publish Canada only if `areas`, `metadata` and `products` agree on area and
  product IDs. On a mismatch, refetch the set once, then report failure.

### Freshness limits

- If a center changes or withdraws a forecast before its expiry, the map can show
  the old rating until the next refresh, about 30 minutes.
- Expiry uses the device clock. A wrong clock can expire a forecast early or late.

## Architecture

```mermaid
flowchart LR
    US[US adapter] --> S[Page-owned session]
    CA[Canada adapter] --> S
    S --> L[Leaflet zones]
    S --> E[MapLibre zones: 3D and Full Screen]
    S --> P[Point lookup]
    P --> M[Right-click menu]
```

New files:

```text
src/avalanche/forecast-providers.ts  provider table, two adapters, shared validation (pure)
src/avalanche/forecast-coverage.ts   where each provider could publish
src/avalanche/forecast-core.ts       zone model, rating at a time, point lookup (pure)
src/avalanche/forecast-reading.ts    links and text for one point
src/avalanche/forecast-session.ts    fetch, cancel, cooldown, refresh, expiry
src/avalanche/forecast-shapes.ts     levels and boundaries to draw, and the 3D message
src/avalanche/forecast-layer.ts      one map's zones, row and links
src/maps/avalanche-style.ts          colors, fade and outline rules for both renderers
src/maps/avalanche-leaflet.ts        non-interactive GeoJSON pane
src/terrain/terrain-avalanche.ts     MapLibre source, fill and outline
src/maps/map-point-actions.ts        link markup for the menu and Map location
scripts/verify-avalanche-layer.mts   real-browser checks
```

| Existing file | Change |
| --- | --- |
| `src/maps/map-layer-inspection.ts` | `AvalancheLayer`; readings may carry links; `avalanche: 'query'` decision |
| `src/maps/map-location-menu.ts` | Link items, focus order and reserved space |
| `src/maps/map-layers.ts`, `src/maps/standalone/peak-map-overlays.ts` | Own one forecast layer per page and pass its shapes to the renderer |
| `src/maps/map-layer-control.ts`, `src/maps/map-layer-protocol.ts`, `src/maps/maplibre-overlay-order.ts`, `src/settings/settings-schema.ts` | Row, bounded snapshot message, rank and `avalanche: 40` default |

```ts
interface ForecastZone {
    id: string; name: string;
    issuer: string; url: string;
    periods: { from: number; to: number; level: 0 | 1 | 2 | 3 | 4 | 5 }[]; // 0 = no rating
    expiresAt: number | null;
    polygons: [number, number][][][];
}
```

- **Different from Wildfires:** the 3D frame does not fetch. The page sends it only
  each zone's level and boundary, when one changes; the bridge and the frame each
  validate them. Names and links never enter the frame. `AvalancheLayer.rightClick()`
  reads memory and makes no request, so it does not extend `QueryLayer` or inherit its
  zoom-8 minimum.
- **Limits:** 2 MB per response, 300 zones and 60,000 vertices per country, a
  20-second deadline and closed finite rings. A failure rejects that country.
- **Links:** require HTTPS with no credentials. Upgrade `http:` only for
  `missoulaavalanche.org`; otherwise use the center's own HTTPS link, then
  `avalanche.org`. Canadian links must be under `avalanche.ca`. US hosts are not
  allowlisted: centers change, and a stale list would silently break links. Show
  the destination host in the link's tooltip.
- **Text:** feed strings are length-bounded and rendered as text. Bulletin HTML is
  discarded during parsing.

## Privacy

Requests are for whole countries, so neither provider learns the viewed area, peak
or route. They receive the IP address and ordinary network metadata. Requests omit
credentials and referrers. The extension keeps results in page memory only; the browser may
keep its normal HTTP cache. The fallback link to
Canada's map includes the clicked coordinates, or the rated place's when
opened from Overlays, as the shipped peak link already does with the summit's. Update `PRIVACY.md`, `README.md`, `docs/map-layers.md` and
`docs/map-overlay-coverage.md` with the feature.

## Delivery

1. **Canada in 2D (implemented December 28, 2026):** core, session, Leaflet zones,
   row and right-click item.
2. **3D and Full Screen (implemented December 28, 2026):** a message with levels and
   boundaries, and MapLibre zones.
3. **US zones in 2D (implemented December 28, 2026):** through the same code as
   Canada.

If Avalanche.org declines, remove the `us` entry from `FORECAST_PROVIDERS` and link US
points to `avalanche.org`. Do not copy zone boundaries from another map.

### Permission request to send

> Better Peakbagger is a free, open-source browser extension for Peakbagger.com.
> We would like to show your public map-layer zones on its maps, off by default.
> Each zone would show your danger rating, expire at your `end_date`, credit the
> issuing center and link to its forecast page. Each user's browser would request
> the feed directly, every 30 minutes while the layer is visible and once shortly
> after a forecast ends, and would ask again five minutes after a failed request. May we
> use the feed this way, and do you have attribution or rate requirements?

## Verification

- **Pure tests** on trimmed captures of both feeds: UTC parsing under a non-UTC
  zone, `-1` and null dates, period changes, expiry, ID mismatch, holes,
  MultiPolygons, shared borders, the Haines/Chilkat overlap, `http:` and malformed
  links, unknown ratings and oversized input.
- **Known points:** Baker → West Slopes North, Rainier → West Slopes South,
  Garibaldi → the Sea to Sky area, Seattle → none. Denali also had no zone.
- **Menu tests:** every row in the table above, focus order, late results after
  close, and no movement when loading settles.
- **Session tests:** no request while off or hidden, one request set across a 2D/3D
  switch, one-country failure and BFCache restore after expiry.
- **Browsers:** `scripts/verify-avalanche-layer.mts` for native maps and the
  `avalanche zones` cases of the standalone suite, in hidden Chrome and Firefox. Cover
  2D, 3D and Full Screen, light and dark, 375 and 1440 px, 100% and 200% text, and Slope angle on
  and off. Check painted pixels against an off-state control.

## Not proven

- The layer has not run on live Peakbagger. Browser checks used local fixtures with
  synthetic zones; the adapters were also run once on that day's live responses.
- Feed behavior in summer, and with High or Extreme US ratings or an active US
  warning.
- That each issuer page opens on the right zone. One link per US center and host was
  requested: 27 returned 200. Flathead, Idaho Panhandle, Mount Washington and Utah
  returned 403 to a command-line client; check those in a browser.
- Drawing cost on a slow device. With both countries' real boundaries, Leaflet 1.9.4
  in headless Chromium on a desktop Mac drew 118 zones in 3–8 ms and panned in under
  3 ms, so nothing is simplified. Draping them in 3D has not been measured.
- Whether CAIC accepts a link to a specific zone or coordinate.

## Out of scope

Point or route risk ratings, elevation-band detail, avalanche problems,
observations and past forecasts. Other countries come later, as described below.

# Other countries for the layer

Checked live on December 28, 2026. Each returned current data without a key and
allowed direct browser requests. None is scheduled.

| Order | Source | Ready | Still needed |
| --- | --- | --- | --- |
| 1 | Switzerland: [SLF](https://www.slf.ch/en/services-and-products/slf-data-service/), `aws.slf.ch/api/bulletin/caaml/en/geojson` | Boundaries, ratings and expiry in one feed; 149 shapes; CC BY 4.0 with credit | Confirm direct browser delivery; choose a link target |
| 2 | Norway and Svalbard: [Varsom / NVE](https://api.nve.no/doc/snoeskredvarsel/), `api01.nve.no` | Boundaries for 46 regions, ratings and validity; NLOD | Times have no offset; coordinates are latitude first |
| 3 | 16 country codes: `static.avalanche.report/eaws_bulletins/` ratings | One small ratings file by region | No boundaries; expiry and links not found in the part checked; rights vary by issuer |
| 4 | Tyrol, South Tyrol and Trentino: [avalanche.report](https://github.com/albina-euregio/albina-website) | Full CAAML bulletins with expiry | EAWS boundaries; confirm feed terms |

[EAWS regions](https://gitlab.com/eaws/eaws-regions) supplies European boundaries
under CC0. New Zealand, Japan, Iceland, Australia and India stay links only until
a feed and its terms are confirmed.

- Qualify one provider at a time, with its own tests and commit.
- Keep each provider's scale, labels and colors. Equal numbers do not prove equal
  categories: Europe's level 5 is Very High, not Extreme.
- Keep elevation, aspect and morning/afternoon differences. Never take the first
  rating as the overall one; state the rule used for any overview.
- Unknown, missing, zero or negative ratings never become Low. Future, withdrawn
  and expired forecasts are never shown as current.
- Preserve holes and MultiPolygons, split boundaries at the date line, and return
  every overlapping zone.
- A failed or partial download is not "no coverage". The EAWS map's own fetcher
  returns empty results for several failures; do not copy that.

# Peak-page links

The peak page's planning links include **Avalanche forecasts**, chosen from the
peak's country and coordinates. They need no permission, setting or background
request.

## Sources by location

Here, “official” means the published product of the issuing government service
or identified professional public forecast organization. Record that distinction
in the provider registry. An aggregator may help find the bulletin, but must
preserve attribution and link to the issuer. Coverage is geographic and seasonal;
country membership never proves that a forecast covers every mountain.

| Location | First-release destination | Data/layer assessment |
| --- | --- | --- |
| United States, including Alaska | [Avalanche.org](https://avalanche.org/) | [NAC documentation](https://github.com/NationalAvalancheCenter/Avalanche.org-Public-API-Docs) specifies a GeoJSON map layer with zone, issuer, danger, validity, and forecast URL. Obtain the requested permission before integrating the feed or redistributing boundaries. No map-centering URL was established in this research. |
| Canada | [Avalanche Canada map](https://avalanche.ca/map) | [Public API documentation](https://docs.avalanche.ca/) separates current forecast areas, metadata, and full products. Join current areas to current metadata/product IDs; do not pin a changing forecast to an old region slug. Review the [data-sharing policy](https://avalanche.ca/data-sharing-policy). |
| European forecast areas | [EAWS](https://www.avalanches.org/) and its linked bulletin map | [EAWS members](https://www.avalanches.org/about/) supplies issuing-service links. [EAWS regions](https://gitlab.com/eaws/eaws-regions) provides geometry and source metadata; its LICENSE is CC0. Bulletin rights and delivery terms remain provider-specific. Some member services or dates have no machine-readable bulletin. |
| Switzerland | [White Risk](https://whiterisk.ch/en/conditions), or the EAWS map near the summit | [SLF data service](https://www.slf.ch/en/services-and-products/slf-data-service/) publishes CAAML and region geometry under CC BY 4.0, requires visible source attribution, and states infrastructure restrictions. Confirm the intended client-delivery arrangement before a layer rollout. |
| Norway / Svalbard forecast areas | [Varsom avalanche warnings](https://www.varsom.no/en/avalanches/avalanche-warnings/) | [NVE API documentation](https://api.nve.no/doc/snoeskredvarsel/) documents version 6.3.2, JSON/XML, and NLOD licensing. A strong later adapter candidate. Regobs observations are a different product. |
| Scotland | [SAIS](https://www.sais.gov.uk/) | Six forecast areas; use region lookup only with verified boundaries. Do not present SAIS as coverage for all UK mountains. |
| Iceland | [Icelandic Met Office avalanche pages](https://gottvedur.is/snjoflod/en/) | The [old official portal](https://en.vedur.is/avalanches/forecast/) points to this replacement. Keep a direct national link even if the European aggregator is unavailable. API contract not established here. |
| New Zealand | [NZ Avalanche Advisory](https://www.avalanche.net.nz/) | The [issuing service](https://www.avalanche.net.nz/about-us/what-is-the-avalanche-advisory) identifies 13 public forecast regions. Exact region URL patterns exist, but stable coordinate resolution and a supported redistribution/API contract remain to be verified. Link first. |
| Japan | [Japan Avalanche Network bulletins](https://data.nadare.jp/avalanche_informations/?locale=ja) | The issuing site lists specific forecast areas, not all of Japan. Retain the issuer's language and validity; API and polygon contract not established here. Link first. |
| Australian Alps in Victoria / NSW | [Mountain Safety Collective reports](https://mountainsafetycollective.org/backcountry-conditions-reports) | Professional public reports include several alpine hazards. [MSC's integration announcement](https://mountainsafetycollective.org/blog/msc-skida-backcountry-app) confirms an API is available to integrators; schema and usage arrangement were not established here. Label as backcountry conditions, not an avalanche-only government forecast. |
| Indian Himalayan forecast districts | [DGRE avalanche bulletin directory](https://drdo.gov.in/drdo/en/documents/avalanche-warning-bulletin?page=0) | [Government bulletins](https://drdo.gov.in/drdo/sites/default/files/avalanche_warning_bulletin/DGRE_AWB_14-Mar-2026.pdf) exist with district and altitude applicability. Configure the directory gateway even when it lists no current entries, as requested by the owner; available bulletins remain the issuer's responsibility. Do not substitute a dated PDF or imply peak coverage. Preserve DGRE's terminology rather than assuming its numbers equal NAADS/EAWS categories. |
| Other locations | No source-specific link until a verified issuer is added | This investigation is a worldwide architecture and initial source set, not an exhaustive world inventory. Additional services, including South America and other Asian ranges, need issuer, destination, coverage, and usage verification. “Source not configured” must not imply “no avalanche danger.” |

For the European link registry, source-review country aliases for Andorra,
Austria, Czech Republic, Finland, France, Germany, Iceland, Italy, Norway,
Poland, Romania, Slovakia, Slovenia, Spain, Sweden, Switzerland, Ukraine, and
the UK/Scotland distinction. Validate national destinations against the member
directory; do not assume the aggregator supports every member and date.

## Link formats

- Canada: a [published issuing-site URL](https://avalanche.ca/map?lat=54.676769&lng=-121.451121)
  uses `lat` and `lng`; for the
  existing Garibaldi fixture the candidate is
  [this centered map URL](https://avalanche.ca/map?lat=49.850562&lng=-123.004672).
  This is parameter evidence, not a browser-verified center or selected zone.
- Europe: inspected [route.ts](https://github.com/simon04/eaws-bulletin-map/blob/master/src/route.ts)
  and [main.ts](https://github.com/simon04/eaws-bulletin-map/blob/master/src/main.ts)
  accept `bbox=west,south,east,north` in longitude/latitude degrees and fit the
  view to it. Example: `?bbox=9.5,46.2,10.1,46.8`. This centers an area; it does
  not pin the summit or prove zone coverage. Leave the date to the provider;
  never silently substitute an old ascent date.
- Other services: use the verified gateway URL until coordinate or region
  parameters are documented and exercised. Do not invent query strings.
- A bbox is navigation context only. Clamp latitude, handle wrapped longitude,
  and fall back to the gateway if a destination cannot represent a wrapped box.
  Never use these navigation rectangles as forecast coverage polygons.

## Behavior and boundaries

Add one quiet entry using [peak-links.css](../../src/maps/peak-links.css):

```text
Better Peakbagger links
    Avalanche forecasts — Avalanche Canada ↗
    Find the regional bulletin for this peak.
    Windy summit forecast
    ...
```

The label names the destination. The detail says “Find” when the target is a
gateway or centered map. Only a verified polygon match may use “Regional
forecast for this peak.” On border summits, show both relevant issuing sources
when known; deduplicate a shared aggregator. Keep the entry visible year-round,
since season dates and summer snow differ across regions. No danger badge is
shown in this phase, and no weather-based snow or latitude gate decides safety.

Resolve locally; ordinary third-party navigation occurs only when the user
opens the link. Do not prefetch, embed a remote iframe, request geolocation, or
send a peak ID, climber identity, ascent date, or GPX. Coordinates included in a
link become visible to its destination when opened. Retain the existing anchor
privacy behavior and update [PRIVACY.md](../../PRIVACY.md) during implementation.
No new host permissions or settings are needed for ordinary links.

The first implementation is confined to the existing peak-links entry and a
pure, locally maintained source registry. Implemented files:

```text
src/avalanche/avalanche-links.ts       provider registry and safe URL builders
src/avalanche/avalanche-location.ts    strict Nation parsing, if needed
test/avalanche/avalanche-links.test.mts
test/dom/avalanche/avalanche-links.dom.mts
```

Keep the coordinate/Links anchoring invariants. Parse only the peak-details
table's own Nation row, require uniqueness, and recognize multiple countries
from independently delimited native values. Reject ambiguous values rather than
substring matching. Add synthetic border and malformed fixtures before relying
on an unobserved live markup variant. Preserve existing AirNow coverage and
existing links; this task does not justify unrelated parser refactoring.

Unknown source handling should be concise: “No forecast source configured for
this location.” That describes extension coverage, not the snow conditions.
Do not silently link every unsupported mountain to a US or European service.
For arbitrary map points, a later offline coverage lookup is required because
there is no reliable Nation row for the clicked coordinate.

## Implementation ledger, October 12, 2026

This records the first release. Its "not changed" items predate the map layer.

#### Fixed and verified

- Added the quiet peak planning entry with a packaged registry. US and Canada,
  the listed European nations, NZ, Japan, India, and Australia resolve locally. Border
  values separated by native line breaks, commas, semicolons, or slashes retain
  all known sources in native order; shared aggregators are deduplicated.
- Nation rows must be unique and belong directly to the coordinate row's table.
  Missing, duplicate, nested, malformed, and unknown values report extension
  coverage explicitly. Existing Windy, Copernicus, native map links, and AirNow
  coverage remain; AirNow additionally handles recognized border countries.
- Canada uses the published `lat`/`lng` navigation parameters; supported EAWS
  map countries use its documented `bbox`. Wrapped or polar boxes fall back to
  the EAWS gateway. No zone selection, ascent date, or coverage polygon is
  inferred. Duplicate decimal-coordinate values fail closed.
- Rechecked destination pages and the EAWS member directory and map source.
  Norway, Switzerland, and Iceland retain direct national gateways. Romania
  uses the EAWS issuing-service directory because it is absent from the map's
  default region list. SAIS explicitly names Scotland; MSC names backcountry
  conditions and limits its detail to Victoria and New South Wales.
- India now links to the DGRE directory regardless of current entries, following
  the owner's first-release correction. Its detail says “Find avalanche warning
  bulletins for Indian Himalayan districts”; no dated bulletin or peak-specific
  coverage is inferred. Registry and shipped-bundle regressions cover this
  gateway and mixed India/unsupported-country borders.
  DGRE follow-up verification: rebuilt `dist/`, 43 focused link/manifest/document
  tests passed, changed-file ESLint and `git diff --check` passed. The real
  extension's India entry rendered in hidden Chrome 153.0.8010.12 and Firefox
  157.0.1 at 390 × 900 and 1280 × 900, light/dark, normal and doubled text;
  screenshots showed no clipping and hover/press/focus geometry stayed stable.
  No forecast WebGL layer or native window/focus behavior was exercised.
- Links retain HTTPS and `noopener noreferrer`; the shipped-bundle tests reject
  automatic fetches, privileged messaging, or geolocation. No new permissions
  or settings were added. README and PRIVACY.md describe routing and URL data.
- Built `dist/`; focused avalanche, existing link, and manifest tests passed
  **39/39**. The complete rebuilt suite initially passed 2716/2717 while an
  unrelated concurrent npm-script/documentation change was incomplete; after
  that change settled, the full suite rerun passed **2717/2717**. Focused ESLint
  (including both modified browser verifiers), `git diff --check`, documentation
  tests (3/3), and web-ext lint passed; web-ext retained six existing owned
  warnings and added none.
- Real unpacked-extension verifiers passed in **hidden Chrome for Testing
  153.0.8010.12** and **hidden Firefox 157.0.1**, each at **1000 × 760**. HTTPS
  masked peak fixtures were separately rendered in both browsers at exact
  **390 × 900** and **1280 × 900**, light/dark, for Canada, US/Canada borders,
  shared European sources, Australia, and unknown locations. Screenshots were
  inspected, text had no internal overflow, keyboard outlines were visible, and
  panel/link geometry stayed within 1 CSS pixel across hover, pressed, and
  keyboard focus states. Border and Australian entries also passed at doubled
  panel text size (26px) at 390 × 900 in both themes and browsers. These are
  native HTML/CSS surfaces, with no forecast
  WebGL layer. Disposable profiles, servers, and certificates were removed;
  exact owned process paths were checked after teardown.

#### Intentionally not changed

- Unconfigured countries get a coverage message, including the unsupported side
  of mixed borders. A directory's lack of current entries does not disable a
  configured gateway, and no old PDF substitutes for a current directory.
- No exact-zone resolver, danger badge, feed integration, regional map layer,
  permission request, setting, provider contact, or runtime third-party request.
  These remain separate later releases with the contracts described above.

#### Changed but not fully proven

- Live Canada and EAWS navigation opened their map controls and retained the
  parameters. The basemap captures remained blank, so a browser-visible center
  or selected zone was **not** established. Canada reported hardware ANGLE Metal
  on Apple M3 Pro; this does not prove the destination finished rendering. URL
  construction is covered by tests and published parameter/source evidence.
- Exact native border markup beyond the masked single-country pages remains
  unobserved; multiple-country and malformed variants are synthetic regression
  fixtures. Undelimited or annotated country prose deliberately remains unknown.
- No exhaustive worldwide inventory, seasonal bulletin correctness, native
  window/focus placement, screen-reader speech, or native browser-zoom proof is
  claimed. Hidden protocol focus and screenshots establish only the checked
  page behavior and layouts. Links have no pending/success/error transaction.

# Related projects

These are projects and products inspected during this investigation, not
endorsements of their safety or independent verification of their forecasts.

| Project | What already exists | Relevance to Better Peakbagger |
| --- | --- | --- |
| [CalTopo](https://training.caltopo.com/all_users/overlays/overlay-desc) | US/Canada regional forecast overlay with validity and links to full forecasts; the overlay fades away when zooming in | Closest mature UX precedent: preserve regional scale instead of implying slope precision. Existing CalTopo GPX handoff can complement this feature; it does not establish a documented URL to enable the avalanche layer. |
| [Gaia GPS](https://www.gaiagps.com/maps/source/avalanche-forecast/) | Forecast overlay from US and Canadian organizations, including zone details and expiry | Confirms the source-data model is practical. Its commercial layer is a product reference, not permission to reuse its tiles. |
| [EAWS bulletin map](https://github.com/simon04/eaws-bulletin-map) | Open-source European bulletin map, also embedded on the [official EAWS homepage](https://www.avalanches.org/); GPL-3.0-or-later | Best immediate European link target and JavaScript reference. Its source supports a geographic `bbox` query parameter. Uses OpenLayers, not the extension's renderers. |
| [ALBINA / Avalanche.report](https://github.com/albina-euregio/albina-website) | Open-source issuing-service website for Tyrol, South Tyrol, and Trentino, with neighboring bulletins; AGPL-3.0 | Reference for CAAML, time and elevation presentation. Its website is not a worldwide forecast feed. |
| [pyAvaCore](https://github.com/fridlmue/pyAvaCore) | Python parser used by ALBINA and the EAWS map to normalize multiple European services; GPL-3.0 | Useful provider inventory and format reference. A Python service would add infrastructure that the link feature does not need. |
| [Varsom](https://www.varsom.no/en/about/regobs/) | Norwegian warnings, observations, and separate terrain layers | Good precedent for distinguishing observations, terrain, and forecasts. Relevant national source and possible later API adapter. |
| [onX ATES](https://www.onxmaps.com/backcountry/app/features/avalanche-terrain-exposure-scale) | Terrain exposure mapping using more than slope angle | Demonstrates why a homemade slope mask should not be labelled an official forecast or route assessment. |
| [Skitourenguru](https://info.skitourenguru.ch/download/intro/Intro_EN.pdf) | Route assessment combining bulletin and terrain data | A separate, considerably larger modelling product; not an algorithm to recreate from a summit coordinate. |
| [WHUMPF](https://github.com/Londopy/whumpf) | MIT-licensed project projecting bulletin parameters onto 3D terrain | Especially close to the proposed 3D idea, but its current README says real DEM attribute output and browser exercise of the ported layers remain unproven. Study its adapter design; do not treat it as a validated terrain engine. |
| [Open Avalanche Project](https://github.com/scottcha/OpenAvalancheProject) | Open-source forecasting research and a [2019 global region experiment](https://blog.openavalancheproject.org/posts/20190620_a-global-avalanche-region-map/) that explicitly mentions using Peakbagger range names | A direct Peakbagger connection already exists in related research. The global experiment identifies potential avalanche regions; it is not a current worldwide official danger feed. |

Live GitHub metadata was also read: EAWS map last push June 25, 2026; ALBINA
October 12; pyAvaCore October 7; WHUMPF October 1. These dates establish recent
repository activity, not production readiness. No inspected project was run or
independently audited. The scoped search did not establish an existing
Peakbagger browser extension implementing this feature; that is not proof none
exists.
