# Strava Global Heatmap overlay

**Proposed.** Let a climber compare a route with paths other people use while
keeping the selected topo or satellite map. Add **Overlays → Strava Global
Heatmap** to peak and ascent maps, BigMap, Full Screen, 3D and the standalone
peak map. The first decision is whether Strava will authorize tile access.
No live tiles, logins or browser permissions were tested for this plan.

## What the reference extension establishes

The [julcnx extension](https://github.com/julcnx/strava-heatmap-extension/tree/55acbb66f9d9aa8de99fddc4d2b160111d37ab88)
supports iD and GPX Studio. Installing it does not add a Peakbagger layer.

- Its [layer definitions](https://github.com/julcnx/strava-heatmap-extension/blob/55acbb66f9d9aa8de99fddc4d2b160111d37ab88/src/clients/common/layers.js)
  distinguish all foot sports from hiking alone. Its
  [GPX Studio renderer](https://github.com/julcnx/strava-heatmap-extension/blob/55acbb66f9d9aa8de99fddc4d2b160111d37ab88/src/clients/gpx.studio/index.js)
  colors grayscale intensity locally and maps 512-pixel images to 256-pixel
  tiles. The reference caps native tile requests at zoom 15. Treat these as
  observations to verify against any approved source.
- Its [credential manager](https://github.com/julcnx/strava-heatmap-extension/blob/55acbb66f9d9aa8de99fddc4d2b160111d37ab88/src/background/credentials.js)
  reads and saves Strava cookies and can clear them after a 403. Its
  [network rules](https://github.com/julcnx/strava-heatmap-extension/blob/55acbb66f9d9aa8de99fddc4d2b160111d37ab88/src/background/rules.js)
  rewrite cookie and CORS headers. A custom XYZ template alone cannot
  reproduce this. Keep BPB's [capture permissions](../../PRIVACY.md) unchanged.
  Do not copy cookies, alter the user's session, rewrite headers or ask users
  to paste signed URLs into settings.

## 1. Resolve access before connecting a provider

[Strava's terms, section 19](https://www.strava.com/legal/terms) expressly
restrict automated access through browser extensions even when signed in.
The [public API reference](https://developers.strava.com/docs/reference/)
lists no Global Heatmap endpoint, consistent with
[Strava's developer response](https://communityhub.strava.com/developers-api-7/global-heatmap-api-2100).
An account, OAuth token or open-source license for the reference code does
not establish permission to display the tiles.

Ask Strava whether it offers a supported way for a distributed Chrome and
Firefox extension to display Global Heatmap tiles over third-party maps.
Record the answer here, including allowed surfaces, authentication, account
requirements, attribution, palette rights, zoom limits, missing-tile semantics,
request limits and caching. Confirm whether pixels may appear in a
Peakbagger-owned page. Test only with synthetic fixtures pending approval.

| Outcome | Decision |
| --- | --- |
| Authorized public tiles with CORS | Use the existing credential-free raster loader. No new host access. |
| Authorized tiles requiring a scoped credential or host access | Prove a bounded extension-side fetch in both browsers first. If it requires a bundled secret or exposes credentials to the page, stop and revisit the design. |
| No authorized tile source | Leave the overlay out of the shipped registry. Consider the separate link below. |

### Independent fallback

If distribution of a text link is permitted (section 19 describes personal
use), offer **Open this area in Strava ↗** in Overlays. Use a link with no
checkbox, opacity or enabled-layer count. On explicit activation, open
[Global Heatmap](https://www.strava.com/maps/global-heatmap) in a new tab
with only validated center, zoom and foot-sport selection. Suppress the
referrer and opener. Disclose that Strava receives the view. Never forward
the page URL, route, peak ID or activity data.

Verify the [reference link format](https://github.com/julcnx/strava-heatmap-extension/blob/55acbb66f9d9aa8de99fddc4d2b160111d37ab88/src/background/context-menu.js)
in both browsers. It uses `?sport=RunLike#zoom/latitude/longitude`.
Subtract one from raw 256-pixel Leaflet zoom for the 512-pixel world,
leave raw MapLibre zoom unchanged, and avoid converting an already normalized
value twice. Check the actual view after login. Fall back to the plain map
with a matching label if the center is invalid or deep links stop working.

## 2. Prove one useful layer with synthetic tiles

Start **off**, with **All foot sports** and **60% opacity** as proposed defaults.
This includes routes recorded as runs or walks. Compare with **Hike only** in
the same area before adding a sport selector. Defer multiple simultaneous
heatmaps, palette pickers, personal activity history, tracing and snapping.

- Use one transparent, high-contrast ramp. Label its ends **Less activity**
  and **More activity**. Generate the swatches from the same lookup table as
  the pixels. Show source and period, plus the source date when supplied.
  [Strava describes](https://support.strava.com/en-us/articles/15401880-what-are-the-global-heatmap-and-strava-metro)
  a rolling year updated monthly with privacy exclusions. A blank area
  does not establish zero use. Heat cannot establish access or trail safety.
- In `src/maps/map-layer-inspection.ts`, register `stravaHeatmap` in
  `POINT_INSPECTION_DECISIONS` as visual only. There is no documented
  calibrated point value. Keep the registry test exhaustive and assert
  that inspection makes no heatmap request. Revisit only if the approved
  service defines a meaningful point reading.
- Build a small pure TypeScript decoder alongside `map-overlay-tiles.ts`.
  Test zero, faint, saturated and transparent samples, narrow diagonal
  traces and tile seams. For grayscale tiles, color at native resolution
  before scaling to the shared canvas. Apply slider opacity once in the
  renderer. For approved precolored tiles, skip the decoder.

## 3. Integrate through the existing overlay owners

| Owner | Change and acceptance condition |
| --- | --- |
| `src/settings/settings-schema.ts` | Add the opacity default to `MAP_OVERLAY_OPACITY`, which supplies the IDs. Old settings still load with the layer off. Sync only opacity. |
| `src/maps/map-layers.ts`, `map-layer-protocol.ts`, `map-layer-bridge.ts` | Carry validated state, status and cooldown through 2D, 3D and the one-use Full Screen handoff. A snapshot never grants access. Ignore stale replies after toggles or mode changes. |
| `src/maps/map-layer-control.ts` and `src/maps/standalone/` | Share labels and zoom rules. Initialize standalone status in `peak-map-overlays.ts`. Cover both Svelte overlay controls and details. Keep loading, partial, access, busy and retry feedback beside the row. Replace snow/slope fallback copy for this ID. |
| `src/maps/map-overlay-providers.ts` and `map-overlay-tiles.ts` | Define fixed coverage, attribution and native zoom bounds from the agreement. Reuse the request queue, deadlines, cancellation and per-provider cooldown. Distinguish valid empty imagery from failed responses. |
| `src/maps/map-overlay-leaflet.ts`, `src/terrain/terrain-overlays.ts`, `src/maps/maplibre-overlay-order.ts` | Add both the Leaflet pane and MapLibre rank 275, above slope and below custom overlays, fires, routes and markers. Extend protocol matching, source creation, visible-tile retention, retry and teardown. Verify reordering after a basemap swap and toggling in either order. |

Keep heatmap pixels out of terrain elevation and hillshade calculations.
Enlarge the final native tile at closer zooms if allowed. Check alignment
against a known synthetic route at fractional zoom, across the date line
and on tilted terrain. Ensure the layer never intercepts map input.

## 4. Connect only the approved transport

No requests on startup, menu open, disabled or zero-opacity layers, unsupported
basemaps, out-of-range views or inactive renderers. Cancel outstanding work on
pan out of view, disable, teardown or revocation. Avoid prefetch, offline
archives and extension-managed persistent tile storage.

If privileged fetches are necessary, follow the bounded BC parcel request
pattern. Request only the exact approved origin from an extension-owned user
action. Existing optional HTTPS coverage in `manifest.json` is no evidence
of user consent. Bind authorization to the active map and sender. Validate
integer tile coordinates, zoom and allowed sport, construct URLs internally,
reject redirects and cap response bytes, decoded dimensions and request rate.
Return only approved image bytes and sanitized status. Treat page messages as
untrusted. Keep secrets out of page code, snapshots, logs, sync and exports.

Stop on 401/403, explain the access issue once and offer the approved recovery
action. Honor 429 and Retry-After across view changes and retries. Keep the
basemap usable on every failure. Update [map documentation](../map-layers.md),
privacy disclosures and store declarations before release, including viewed
area, IP address, any account association, retention and revocation.

## 5. Verify before release

1. Extend schema, protocol, provider, tile, ordering and inspection tests.
   Cover malformed messages, old backups, expiry, revocation, partial
   failures and late responses. Count requests and assert no credential,
   referrer, GPX or Peakbagger identity leaks. Run `npm test`, typecheck,
   lint and the staged TypeScript policy check.
2. Run the map DOM suites and real unpacked extension in hidden Chrome and
   Firefox using HTTPS Peakbagger fixtures. Run terrain checks on hardware
   WebGL in both. Include standalone 2D/3D, Full Screen, simultaneous
   overlays, basemap changes and graphics recovery.
3. Inspect light and dark at 1280×800 and 390×844, plus 200% zoom. Exercise
   keyboard and pointer activation, slow load, success, empty, denied,
   expired, rate-limited, partial and retry states. Measure row, surrounding
   content and scroll stability, check focus and compare faint tracks against
   topo and satellite maps. Record browser, renderer and any missing evidence.
4. After authorization, make a minimal live comparison with Strava at the
   same location, sport and scale in both browsers. Verify attribution,
   actual account requirements and teardown. Record what fixtures could
   not prove before enabling the layer in a release.
