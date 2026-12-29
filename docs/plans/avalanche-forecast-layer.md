# Avalanche forecast layer and right-click links

Status: proposed December 28, 2026. Nothing here is implemented. Scope: Canada
and the United States. This replaces the
[earlier layer sketch](avalanche-forecast-links-and-layer.md#later-official-regional-forecast-layer)
for these two countries. The shipped peak-page links stay as they are.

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
│   3 Considerable · NWAC          │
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
5. **US zones ship only after Avalanche.org agrees.** Its API page says to contact
   the organization for permission. Canada can ship first.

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
  those, 22 had no dates and 17 had a current unrated bulletin.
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
| 4 High | Red, from the North American danger scale |
| 5 Extreme | Black, from the same scale |
| No rating, early season, expired | `#888888`, half strength |

Low to Considerable are the US feed's own values. High and Extreme did not appear
in the US feed that day; take exact values from the published scale. Both
countries use one local table, so the border does not change colors.

- Default opacity is 40%, with the usual slider. Every zone has a thin dark
  outline, so adjacent zones with the same rating stay distinct.
- Fill fades from full strength at native zoom 8 to 30% of it at zoom 11. A
  regional rating should not look slope-specific, and terrain must stay readable.
- **Slope angle uses similar yellow, orange and red for a different meaning.** It
  starts at zoom 11. While it is on, avalanche zones show only their outlines from
  that zoom. The avalanche row says **Outlines only with Slope angle**.
- Place zones above Sentinel-2 and below public lands (rank 255). They take no
  pointer events, so native clicks and right-clicks keep working.

### Overlays row

A peak map often opens inside a single zone, where color alone says little. The
row therefore names the rating at the map center, such as **Considerable · West
Slopes North**. Its detail holds opacity, a six-swatch legend, both credits and
this line: **Regional forecast. Read the full bulletin before you go.**

### Right-click item

| Situation at the clicked point | Item |
| --- | --- |
| One zone | Zone name, rating, issuer and link |
| Overlapping zones | One item per zone |
| Unrated | **No rating** and the link |
| Expired | **Forecast expired** and the link; no danger color |
| Feed still loading | **Loading avalanche forecast…**, replaced in the same space |
| Outside every zone, both feeds loaded | **No avalanche forecast zone here**, no link |
| No match and one feed failed | **Couldn't check US forecasts** or **Canadian forecasts**, linking to that country's forecast map |
| US zones not yet enabled | **Find a US forecast**, linking to `avalanche.org`, for points in the US outline |

- The item is a real link that opens a new tab with `noopener noreferrer`, so
  middle-click and Copy Link work.
- It comes before the weather action and gets initial focus. It joins the menu's
  arrow, Home, End and Tab order.
- Names wrap to two lines, then truncate. The accessible name keeps the full text.
- "No zone here" never says or implies that there is no avalanche danger.

### Refresh and failure

- Fetch once when the layer turns on, then every 30 minutes while visible. Hidden
  tabs do not poll. Use `cache: 'no-cache'` so the
  browser revalidates the US ETag; an unchanged feed returned 304. Do not set the
  header by hand: the feed's CORS policy does not allow it.
- Set a timer for the next expiry or Canadian rating period. Recheck validity on
  tab return and BFCache restore, before painting.
- The countries load independently. If one fails, keep the other and say which is
  missing. After a failed refresh, keep the last snapshot until each forecast's
  own expiry.
- Publish Canada only if `areas`, `metadata` and `products` agree on area and
  product IDs. On a mismatch, refetch the set once, then report failure.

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
src/avalanche/forecast-core.ts       adapters, validation, rating at a time, point lookup (pure)
src/avalanche/forecast-session.ts    fetch, cancel, cooldown, refresh, expiry
src/maps/avalanche-leaflet.ts        non-interactive GeoJSON pane
src/terrain/terrain-avalanche.ts     MapLibre source, fill and outline
scripts/verify-avalanche-layer.mts   real-browser checks
```

| Existing file | Change |
| --- | --- |
| `src/maps/map-layer-inspection.ts` | `AvalancheLayer`; readings may carry links; `avalanche: 'query'` decision |
| `src/maps/map-location-menu.ts` | Link items, focus order and reserved space |
| `src/maps/map-layers.ts`, `src/maps/standalone/peak-map-overlays.ts` | Own one session per page and pass snapshots to the renderer |
| `src/maps/map-layer-control.ts`, `src/maps/map-layer-protocol.ts`, `src/maps/maplibre-overlay-order.ts`, `src/settings/settings-schema.ts` | Row, bounded snapshot message, rank and `avalanche: 40` default |

```ts
interface ForecastZone {
    id: string; country: 'us' | 'ca'; name: string;
    issuer: string; url: string;
    periods: { from: number; to: number; level: 0 | 1 | 2 | 3 | 4 | 5 }[]; // 0 = no rating
    expiresAt: number | null;
    polygons: [number, number][][][];
}
```

- **Different from Wildfires:** the 3D frame does not fetch. The page sends it the
  validated snapshot through the existing terrain coordinator, and the frame
  validates it again. `AvalancheLayer.rightClick()` reads memory and makes no
  request, so it does not extend `QueryLayer` or inherit its zoom-8 minimum.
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
Canada's map includes the clicked coordinates, as the shipped peak link already
does. Update `PRIVACY.md`, `README.md`, `docs/map-layers.md` and
`docs/map-overlay-coverage.md` with the feature.

## Delivery

1. **Canada in 2D:** core, session, Leaflet zones, row and right-click item.
2. **3D and Full Screen:** snapshot message and MapLibre zones.
3. **US zones:** build and test the adapter alongside step 1 behind one source
   constant. Enable it when permission arrives. Until then US points get the
   `avalanche.org` link.

If Avalanche.org declines, keep that link. Do not copy zone boundaries from
another map.

### Permission request to send

> Better Peakbagger is a free, open-source browser extension for Peakbagger.com.
> We would like to show your public map-layer zones on its maps, off by default.
> Each zone would show your danger rating, expire at your `end_date`, credit the
> issuing center and link to its forecast page. Each user's browser would request
> the feed directly, at most every 30 minutes while the layer is visible. May we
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
- **Browsers:** a new verifier, modeled on
  `scripts/verify-wildfires.mts`, in hidden Chrome and Firefox. Cover 2D, 3D and Full
  Screen, light and dark, 375 and 1440 px, 100% and 200% text, and Slope angle on
  and off. Check painted pixels against an off-state control.

## Not proven

- Feed behavior in summer, and with High or Extreme US ratings or an active US
  warning.
- That each issuer page opens on the right zone. One link per US center and host was
  requested: 27 returned 200. Flathead, Idaho Panhandle, Mount Washington and Utah
  returned 403 to a command-line client; check those in a browser.
- Drawing cost of about 20,600 vertices in Peakbagger's Leaflet. Measure before
  adding simplification.
- Whether CAIC accepts a link to a specific zone or coordinate.

## Out of scope

Point or route risk ratings, elevation-band detail, avalanche problems,
observations, past forecasts, and other countries.
