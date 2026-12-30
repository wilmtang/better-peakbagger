# Map overlays

## Standalone peak map

This map is an [experimental feature](settings-storage-and-sync.md#experimental-features),
off by default in store installs. Once **Standalone Peak Map** is on,
**Open peak map** beside Photo Topos opens the extension's map tab. The map
requires WebGL 2 in 2D and 3D. **Load map** starts the selected basemap.
Choose Esri Topographic, Esri Satellite, OpenTopoMap or Maptoolkit
Hiking at the upper right. Zoom to 11 to see bundled peaks and any additional live
summits from Peakbagger. [Summit sources and catalog updates](standalone-peak-markers.md)

With **Remember map layer** on, the standalone map and Peakbagger’s 2D maps
share the last compatible basemap. All four standalone choices count once
the map draws, including after a successful retry. If you choose a layer
only available on Peakbagger, the standalone map keeps your previous choice on this
device. **Load map** shows the provider before any map requests begin; once you have
allowed location, the map opens near you without it.
Returning to the page or
rebuilding graphics restores the tab's imagery without changing the default.
If the provider is busy, **Retry map** waits for its cooldown.

You can search for bundled summits and coordinates before loading the map.
Choosing a place makes the map ignore any pending location result. In a short,
narrow window, search can use the space below the header and keep the map extent for
**Search this area**. **Back to results** returns to the selected suggestion.

The 3D control uses the existing 3D setting and consent. The compass resets
north and tilt. Switch between 2D and 3D without changing the selected summit
or overlay settings. Right-click a point in either mode, or choose **Inspect
point** and tap. The point readout uses the active layers and their coverage.

Drag the divider between the map and **Peaks and planning** to resize the
panel, or focus it and use the arrow keys, Home and End. Click it for wider-map,
wider-panel and **Automatic width** choices. The width is kept on this device,
and the map always keeps at least 320 pixels.

**Retry map** reopens the map after a graphics failure. **Go to coordinates**,
nearby peaks and their planning cards also work while graphics are unavailable.
The [standalone map privacy section](../PRIVACY.md#standalone-peak-map) describes
provider activation, permissions and retained preferences.

## Vector basemap in 2D

With **Remember map layer** on, choosing Maptoolkit Hiking on a Peakbagger
2D map or the standalone peak map saves it on this device once the map draws.
Opening or refreshing a compatible Peakbagger map then loads Maptoolkit and
Mapterhorn for that map area, including for choices saved in earlier versions.
A failed first load leaves the previous choice in place. A successful **Retry** saves the choice.
Choose another shared basemap to switch both back, or turn off the setting
to forget all saved choices. Other open maps keep their current view.
Peak pages, ascents, Full Screen maps and direct map links restore a saved
native layer only when Peakbagger offers it. Otherwise the site’s default
stays in place and the saved choice is kept. A switch to a Leaflet basemap
is saved when the new layer displays a tile. Google and Bing are saved
when Peakbagger activates their map. Gray Canvas remains excluded.

**Maptoolkit Hiking** is available in the native basemap picker, under **Added by
Better Peakbagger** so it does not read as one of Peakbagger's maps. The 3D picker
uses the same heading. The standalone peak map has no heading because the
extension supplies that whole menu. Maptoolkit Hiking uses Maptoolkit's keyless Hiking style, including
its contour lines, relief, labels and icons. Maptoolkit requests go directly to
its style, tile, font and icon hosts; the style's elevation shading also uses
Mapterhorn. Cookies and referrers are omitted. Selecting it does not require
enabling 3D, and it preserves native routes, markers and interactions.
It is also offered by the 3D basemap picker. Entering 3D from this 2D choice
honors the provider; the existing terrain mesh and route stay in place. See
the [3D map guide](3d-map.md) for mode-specific behavior.

The official Maptoolkit logo and clickable copyright links stay visible while
that basemap is displayed, with a Mapterhorn credit for its elevation shading.
The logo is packaged locally; no remote branding script is loaded. The
Community Service is proprietary and subject to its
[eligibility, attribution and usage terms](https://www.maptoolkit.org/tos).
It is used for interactive maps, with normal browser caching and no offline
tile archives or extension-managed tile storage.

No 3D setting, terrain tiles, API key or extra host permission
is needed. Native routes, markers, popups, zoom and overlays keep their Leaflet
owners above the vector basemap.

Hiking uses one detailed elevation hillshade in 2D, omitting its three soft
shading passes to reduce downloads and rendering work. In 3D it uses the
existing terrain hillshade. Contours, water colors, labels and icons are kept.

The current native basemap remains visible while the vector map loads. Once
usable cartography is painted, its raster layers are removed while remaining
vector tiles continue loading; switching back restores them. Failure restores
the previous native selection and offers
**Retry**. Selecting another basemap cancels a pending load. On other
embedded maps, the vector choice lasts only for the current map. Back/forward-cache
suspension clears the active renderer without automatically restarting it. Deselection
clears provider sources and aborts requests. Up to one initialized renderer per
provider may remain parked for 60 seconds, retaining only renderer/worker setup
and the accepted style for faster reselection. A fresh capability is required
to reactivate it; page messages cannot revive a deselected provider. Unload,
navigation and back/forward-cache suspension discard it. A 3D switch carries the
vector choice into 3D and pauses the 2D renderer once 3D is ready; returning
resumes the 2D layer from its last paint, or from native tiles if the camera moved
off it.
An entirely failed viewport restores the native map even after a successful
load. Valid empty tiles and usable partial/cached output remain visible. The
availability adapter is tied to the packaged MapLibre 6 tile-manager API;
hardware browser coverage checks that compatibility boundary.

Provider rate limits restore the native map and keep **Retry** unavailable
until the provider's deadline. Missing, unreadable or invalid `Retry-After`
uses five minutes; accepted deadlines are bounded to one day. The isolated
document retains that cooldown across renderer replacement, re-selection and
2D/3D suspension, and stops its other vector renderers too. Expiry enables
Retry without fetching automatically. Separate documents/tabs do not share
this in-memory cooldown. Each provider has its own cooldown; a limited provider
does not prevent selecting the other vector basemap.

MapLibre and its module worker remain packaged in an extension-origin frame.
The MAIN-world Leaflet adapter owns camera/pane placement; the isolated bridge
requires a trusted picker choice, Retry or an enabled, locally remembered
ascent choice before authorizing provider work.
The frame transfers rendered cartography as an in-memory image paired with
its camera. Leaflet replaces that image and its transform together, keeping
the previous view geographically aligned during animated zooms and delayed
renders. Native routes and markers are drawn separately and never enter these
images. Only one image capture can be in flight; suspension and deselection
clear the displayed pixel buffer. The rendering frame stays in the viewport,
and its redraw requests follow the parent page's paint clock so browser
throttling of a visually hidden frame cannot stall camera updates.
The worker issues a separate tab-bound, short-lived, one-use vector capability,
which the frame consumes before fetching its style. Native basemap handlers
never receive the extension's private layer code.

## Custom sources

Choose **Overlays → Add custom layer…** on any interactive Peakbagger map to
open **Settings → Map & GPX chart → Custom map layers**. This subsection sits
after **Map** and before **Send GPX**, and contains the saved list, Add, Edit,
Delete and Move up/down controls. Opacity is adjusted only on the map. It follows the selected light/dark theme, including an
open source editor. The old standalone editor URL also opens this subsection.
Saved sources are available
on peak, ascent, BigMap, recent/different-route, list, climber and other native
Leaflet maps. Each map starts with custom sources off; enable up to three at a
time. Selection survives supported 2D/3D switches and the one-use Full Screen
handoff. Separate maps have separate selections.

The saved list also determines display order: the first row is the topmost
custom overlay. New layers draw above every built-in area overlay until you
[arrange them](#finding-and-arranging-overlays) in the map menu. Moving a layer
in Settings swaps it with its neighbor and leaves the built-in overlays where
they are. Reordering updates both renderers while retaining sources and
selection. The order travels in settings-file and GitHub backups. Native routes
and markers remain above custom layers. The map menu ends with a link to
Settings, where sources are added and edited.

To add an overlay, enter its **Name** and **URL**, then **Save**. BPB recognizes
common tile-template suffixes locally and reads JSON source details when you
choose **Check source** or **Save**. Typing or pasting a URL makes no provider
request. **Advanced** contains type/format overrides, zoom, bounds and appearance;
the labelled **Advanced settings** disclosure lists these controls and starts collapsed for a new layer. Editing a saved layer opens it immediately.

Supported formats are raster PNG/JPEG/WebP XYZ tiles, MVT/PBF vector tiles and
small GeoJSON FeatureCollections. Tiled sources accept a `{z}/{x}/{y}` template
or TileJSON 2/3 metadata. **Advanced** offers reversed Y (TMS), raster tile size,
native zoom range and optional bounds. Attribution text/link inputs are omitted;
editing a saved or imported source preserves its existing credits, and new
sources start with no custom credit. Metadata supplies the range
where declared; raw templates start at 0–18, marked unchecked. Manual zoom limits
survive subsequent metadata reads; **Use source values** restores discovery.
The effective maximum is 22, while declared metadata values are retained.
Zooming beyond the maximum enlarges/clips the last available detail; below the
minimum the layer requests no tiles and says **Zoom in**.

Automatic detection recognizes PNG/JPEG/WebP and MVT/PBF templates, `.geojson`
files and JSON endpoints containing TileJSON 2/3 or a GeoJSON FeatureCollection.
TileJSON can fill tile URLs, zoom limits, coordinate scheme, bounds, and a declared
256/512-pixel `tileSize`. Vector metadata supplies source-layer suggestions;
a sole source layer is filled automatically. GeoJSON gets matching geometry
styles, while a single vector source layer gets point, line and polygon defaults.
For multiple vector layers, choose one under **Advanced**; the choice fills the
remaining empty default rules. Plain vector templates need a source-layer name
or a TileJSON URL. Unknown tile types require an explicit choice rather than a
guess. Manual zoom, scheme, bounds, tile size and style overrides are preserved, including when the map rereads metadata. Saved coordinate/bounds/tile-size overrides are validated with the source definition and included in backups.
If a provider cannot be checked from Settings, choose the type and URL format
explicitly in Advanced to save manually; **Check source** remains optional for
that path. A `.geojson` source can use the existing 5 MiB data limit; an unknown
JSON endpoint is initially inspected under the 256 KiB metadata limit. Larger
GeoJSON JSON files therefore need the explicit GeoJSON type.

BPB reads only the supplied source document; it does not search for a metadata
endpoint or discover the complete zoom coverage of a raw template. A 512-pixel
image alone does not establish logical tile size because it may be a sharper
256-pixel tile. **Use source values** restores metadata-derived fields and is
available for TileJSON only. Bounds describe the
coverage rectangle in west, south, east, north degrees. Circled information
buttons explain these fields
on hover, focus or click; Escape dismisses the explanation. Status messages are
dismissible above the actions and do not reserve an empty block in the form.

Vector sources need point, line or polygon rules. MVT rules also name the vector
source layer; TileJSON layer IDs are offered as suggestions. Both renderers use
the same color, CSS-pixel line width/radius and fill opacity. Provider feature
properties are discarded, overlays are noninteractive, and native routes,
markers and interactions stay above them. Full MapLibre styles, labels, icons,
cookie-based authentication, offline archives and custom basemaps are not supported.

**Check source** reads source details in Settings; it does not claim that tiles exist
at a particular location. Save a source, then explicitly enable it on a map to
see its loading/CORS status. Closing an unsaved edit makes no map changes.
A valid empty tile stays empty. HTTP 404/410 may fall back to at most two parent
levels during rendering, with a plain-language explanation in the expanded layer settings. The collapsed row keeps its normal opacity value; overzoom is not shown as an error.

Public provider requests use direct HTTPS with CORS, omit cookies/referrers and
reject redirects. Additional hosts discovered in metadata require review.
**Check URL / CORS** guidance explains configuration failures without claiming
every failed fetch proves CORS. A working image link alone does not establish
canvas/WebGL access. Use a public CORS-compatible endpoint, or the private
parameter path below with explicit provider access. HTTP access errors and rate limits keep their
own feedback. Custom rows share built-in overlay typography, checkboxes, opacity and disclosure styling. Expanded rows place Reload/Retry and Edit above feedback so loading or error text cannot move the actions. Reload refreshes a loaded source; Retry retries a failed load.
Retry retains painted tiles or last good GeoJSON; opacity changes
do not fetch the source again. Hidden/removed renderers cancel their work.
Reload also reads saved TileJSON metadata again, including changed or renewed
signed tile URLs, while preserving manual overrides and usable old output on
failure. Public Reload conditionally revalidates HTTP-cached metadata, data and
current viewport tiles; ordinary pan/zoom and re-enabling retain cache reuse.
Changed tile geometry keeps the previous output until the replacement is
accepted by the map and rendered. Cancellation alone cannot complete it;
out-of-coverage replacements deliberately clear the old output. Off/disposal
releases both owners and their listeners.
Private Reload requires a real action in the map and clears only that
saved layer revision's response/metadata caches. It preserves approval expiry,
remaining requests, provider budgets and cooldowns; it does not grant more quota.
Approved tabs sharing that source may have their older in-flight reads cancelled
and can retry. Other layers keep their caches.

Keep keys in public source URLs public: Peakbagger page scripts can see that configuration.
These fields are map settings, not a secret store. A key in a source URL can be
copied by scripts on Peakbagger or anyone who receives a backup containing it.
Use only provider-issued public/browser map keys with the permissions needed
to read maps; do not enter secret, server or administrative tokens.
Definitions and opacity stay in separate local records and are included in
settings exports and GitHub settings backups. They do not use browser sync.
Restoring a library turns off existing selections. Public URLs and any public
keys in them travel with the backup. The extension does not persist
custom geometry, tile data or probe locations. See [privacy](../PRIVACY.md).

Implementation verification: `node scripts/verify-custom-overlays.mts` (Chrome)
and the same command with `--firefox`, after `npm run build`. They use the real
unpacked extension, HTTPS fixtures, actual CORS enforcement, packaged parser
workers and hardware-rendered 3D. Fixture map types exercise the shared adapter;
they are not a fresh survey of every live Peakbagger host layout.

## Cell coverage

**Experimental, on by default.** Turn it off in **Settings → General →
Experimental → Cell Coverage**. Every map then leaves it out of the menu and
point readings and requests nothing for it. The chosen carriers and opacity are kept.

Choose **Overlays → Cell coverage** to see where AT&T, T-Mobile and Verizon
reported 4G LTE to the FCC in 2021. Each carrier has a checkbox and an **Only**
button. All three start on, and your choice is saved. With none selected the overlay
stays on, draws nothing and makes no requests.

A solid color means one selected carrier reported coverage there. Where several
did, equal stripes show each one in its menu color. Stripes touch, so covered
ground never has clear gaps. A clear area has no reported LTE from the selected
carriers.

The map shows what carriers filed, not what a phone will do. The filings model
outdoor, stationary service at 5 Mbps down and 1 Mbps up. Terrain, the phone and
network load all change real signal. **Do not plan on it for emergencies.**

- **Date:** the data is from 2021 and is not updated. 5G and later changes are missing.
- **Area:** the 50 states, Washington, DC, Puerto Rico and the US Virgin Islands.
  Guam, the Northern Mariana Islands and American Samoa are not in the data. In
  these filings T-Mobile reports nothing in Alaska, and only T-Mobile reports in
  Puerto Rico.
- **Detail:** the sharpest data is zoom 13. Closer views enlarge it. Some areas
  have blocky gaps in the published data itself.

If one carrier fails, the others stay on the map, the row says **Partly loaded** and
the panel names what is missing. Retry requests only the missing carrier.

### Source and rendering

The [FCC filings](https://www.fcc.gov/BroadbandData/MobileMaps/mobile-map) are
published as one tile set per carrier by the US Forest Service and the National
Interagency Fire Center: [AT&T](https://www.arcgis.com/home/item.html?id=bcb0d12154e44d5e912034781a923391),
[T-Mobile](https://www.arcgis.com/home/item.html?id=61ff363cff634dfb9e9c1a442e34736b) and
[Verizon](https://www.arcgis.com/home/item.html?id=d466f8548aee4b9ab59783978e63081c).
Their terms, read December 29, 2026, are a warranty disclaimer. They set no usage limits.

Each source tile is one color, a little lighter along soft edges, and its alpha is the
coverage mask.
[src/maps/cell-coverage.ts](../src/maps/cell-coverage.ts) reads the masks and draws
its own colors, chosen to stay apart from water, Forest Service land and each
other. It refuses a tile in any other color: a browser that blocks canvas reading
returns white, which would otherwise claim signal everywhere.

The services answer 404 for tiles outside a carrier's published extent, and every
tile inside it exists (checked at zooms 8, 10, 12 and 13 on December 29, 2026). The
extension keeps those extents, so it asks for nothing beyond them and treats a 404
inside one as a failure. Stripe position follows the whole map, so stripes meet at
tile edges. Tiles are drawn to zoom 18 from the zoom-13 masks, keeping stripes one
size on screen: 6 pixels along each axis, or 8 from zoom 12.

The three colors are dark blue, pink and yellow because thin stripes blend unless
they differ in lightness, and because that difference survives color blindness. The
cost is that Verizon's yellow matches the 20–30° slope band, so turn one of those
layers off to read the other.

## Snow depth

Choose **Overlays → Snow depth** to put NOAA's modeled snow depth over your
current topographic or satellite basemap in native 2D and supported 3D maps.
It starts off, with 60% opacity when enabled. Its opacity slider leaves the
basemap, native routes and markers in place. **Refresh** revalidates current
viewport images and checks the analysis details; **Retry** recovers failed tiles
without removing successful tiles. Turning it off cancels its pending work.

![Live NOAA snow-depth shading over a topographic basemap in 2D and draped over Mount Rainier in 3D](images/snow-depth-2d-3d.png)

*Live Mount Rainier feasibility capture, October 30, 2026: Leaflet on the left,
MapLibre terrain on the right, at 60% opacity. The picture uses a temporary
comparison layout; the extension uses its existing Overlays menu. Basemap:
Esri; terrain: Mapterhorn; snow: NOAA NOHRSC. The red demonstration route is
synthetic.*

The expanded settings show the provider's depth legend in **inches**, plus
**Latest NOAA analysis** in labelled UTC. This uses the raster catalogue's
valid time, never the download or ingestion time. A failed details refresh
retains a labelled **Last known** analysis and its legend; unavailable details
are stated explicitly. The timestamp describes NOAA's latest catalogue entry,
not a pinned historical raster. Images are revalidated through HTTP caching;
NOAA can publish a new analysis while a view is loading. Details are checked
on activation and eligible map updates at most once per five minutes, or on an
explicit Refresh. Opening Overlays alone makes no NOAA request.

NOAA describes this analysis primarily for the contiguous United States. Its
service envelope also includes neighboring parts of Canada and Mexico; this
is not country-wide coverage. Alaska, Hawaii and areas outside the envelope
show **No coverage**. Blank pixels can mean no snow or no data. At roughly
1 km resolution, the shading cannot resolve a trail, cornice or individual
slope, and it is not an avalanche forecast. Zoom levels below 8 say **Zoom in**;
tiles stop gaining detail at level 11 and enlarge beyond that. The overlay is
independent of the SNOTEL station observations and the native snow basemap.

Sources: [NOAA service](https://mapservices.weather.noaa.gov/raster/rest/services/snow/NOHRSC_Snow_Analysis/MapServer),
[NOHRSC model and coverage](https://www.nohrsc.noaa.gov/help/),
[NOAA depth units](https://www.weather.gov/media/owp/operations/nwps_user_guide.pdf).

`npm run verify -- snow-depth` loads the real extension in hidden Chrome and
Firefox with HTTPS Peakbagger fixtures. Only the NOAA origin is redirected in
a disposable build to controlled HTTPS image/catalogue replies; terrain uses
a synthetic non-flat DEM. The check exercises pending/error/keyboard Retry,
focus and geometry, themes, 1440/375-pixel layouts, 200% text, 2D/3D switching and painted
on/off/opacity changes on hardware WebGL. Set
`BPB_VERIFY_SNOW_DEPTH_SCREENSHOT_DIR` to keep screenshots. These fixture
checks do not establish current live provider availability, native browser
prompts, physical focus/window placement or the accuracy of modeled depth.
The separate live feasibility capture above established transparent NOAA
images, actual Mapterhorn terrain draping and CORS in hidden Chrome 156 and
Firefox 157 on Apple M3 Pro Metal at 1440×900 and 375×900.

## Built-in overlays

The **Overlays** button at the upper-left of ascent, peak, Full Screen and
standalone native maps opens one compact overlay menu. The basemap selector
stays at the upper-right in both 2D and 3D. Enable any combination of overlays;
closing the menu leaves them visible. The layer name and checkbox form one
large visibility toggle, and turning a layer on leaves its settings closed. The
chevron opens settings directly under the row without changing visibility, and
several can be open at once. A trouble word such as **Couldn’t load** opens them
too. Checkbox Space activation uses the same path as clicking the name. The menu uses BPB's warm panel palette, green
accents and 8px controls, with immediate hover/pressed feedback and no reflow
animation.
Raster percentages are explicitly labelled **Opacity**. The slider runs from
**Clear** (see the base map) to **Solid** (show the overlay at full strength).
Turning a layer off leaves its open settings in place, disabled. Provider
updates do not open or close settings or move keyboard focus.
Each row that is on has a compact status: opacity or station count when ready,
**Loading** with a small spinner during work, **Couldn’t load** on failure, or
**Needs access** when BC parcels or Strava need permission. **Needs Strava**
means [its heatmap page has to be opened first](#strava-heatmap). Detailed explanations and **Retry**/**Allow**
stay in that layer's settings. Turning a layer off hides stale loading/errors.
Spinner motion stops when reduced motion is requested.
The [regional coverage table](map-overlay-coverage.md) lists which overlays are
offered in each region. Unsupported rows stay in place with disabled toggles and
**No coverage**. Moving out of coverage turns an active overlay off and cancels
its work. Moving back makes it available without automatically enabling it.
Opacity preferences remain intact; partial coverage, zoom requirements,
permissions and temporary service failures keep their distinct feedback.
Below their zoom limits, Sentinel, snow depth, slope, public lands, cell coverage and Strava say **Zoom in** instead
of showing stale loading/errors or an ineffective Retry. Sentinel uses its
existing capture-search limit. Slope starts at native tile zoom 11; land, cell coverage and Strava start at 8. Zooming
back in restores provider feedback. Both renderers use equivalent tile zoom.

Raster tiles get one automatic retry for a temporary network failure, timeout or
HTTP 408/500/502/503/504. Other errors and provider rate limits need explicit
recovery; rate-limit deadlines still apply. Partial slope, land, cell coverage and Sentinel
failures say **Partly loaded** and keep available content visible. Native Retry
requests only missing tiles; 3D refreshes its existing source while retaining
painted tiles. Leaving a failed tile behind removes its warning when the native tile
unloads or the terrain viewport changes. No-data areas remain clear, rather
than being treated as a transport failure or evidence of gentle ground.
Land providers are independent within each tile: a BC permission or service
failure cannot erase validated US/Alberta coverage. Each Alberta provider pass
still requires complete, validated pagination before any of its polygons are
published. Provider-specific cooldowns survive renderer changes and Full Screen
handoffs; these contain only named service deadlines, never request URLs.
Concurrent failures and renderer updates retain the longest deadline for each
provider. A shorter or missing Retry-After cannot reopen that provider early.

Retry remains anchored and rejects repeated activation while work is pending.
After success, a focused Retry becomes a working **Reload** action until focus
leaves it; it does not disappear under the pointer or become a fake success
button. Long error feedback reserves its current height during focused recovery,
so a scrollable menu cannot shrink and move Retry; leaving the action releases
that temporary reservation. Tile feedback follows complete tile/body/decode work, including queued
requests; late cancelled work cannot clear newer loading. Capture search and
imagery loading are tracked separately so Sentinel's dated picker is usable
while tiles load. Other layers, opacity and the Overlays disclosure remain usable.
The caret points down when collapsed and up when expanded. Only activating the
**Overlays** button toggles the menu, including Enter or Space while it has focus.
Map/page clicks and basemap changes leave it expanded, as does Escape on the map.
Escape inside the menu undoes one thing at a time: a row being dragged, the Move
menu, the search, Edit, and then the menu itself, which returns focus to
**Overlays**. Switching between 2D and 3D also preserves the open menu and
settings.

### Finding and arranging overlays

**Search overlays** filters the one list as you type. It matches names anywhere
and contents from the start of a word, so `blm` finds Public lands and shows why
it matched. Land types, carriers and sports that are off say so. While you
search, the footer counts the overlays that are on, including hidden rows. Each
opening starts with the whole list.

**Edit** swaps each checkbox row's chevron for a grip. Drag it with a mouse or
finger, or focus it and use the arrow keys, Home and End. A tap, click or Enter
on the grip offers **Move up**, **Move down**, **Move to top** and **Move to
bottom**. A higher row draws above the rows under it in 2D, 3D and on the
standalone map. SNOTEL stations and Wildfires are points that must stay
readable, so they stay **On top** and have no grip. **Reset order** puts the
built-in overlays back and custom layers above them, in their saved order.

The default order is Strava heatmap, slope angle, snow depth, cell coverage,
public lands, avalanche forecasts and Sentinel-2. Sentinel-2 is last because its
imagery covers whatever is below it. When it is fully solid and working, active
overlays below it say **Hidden**.

`src/maps/map-overlay-order.ts` owns the order. It is saved with the custom
layer library, only when it differs from the default, and applies to every map.
The map changes at once; the page sends the whole list to the isolated bridge,
which validates it before the background saves it. One save runs at a time and
the latest order wins. A failed save keeps the order on the open map and shows
**Order not saved** with **Retry**. The bridge accepts an order only within 15
seconds of real pointer or keyboard input in the menu, so page scripts cannot
rearrange overlays by themselves, and they cannot change definitions this way.

Experimental layers carry a flask after their names and are found by searching
"experimental". They rearrange like the others.
[`experimentalLayersOff`](../src/settings/experimental-features.ts) tells every
menu which are switched off in Settings. Until it answers, none of them draws.
A switched-off layer is left out of the list, its counts and its moves. It keeps its place in the saved
order and returns there when it is switched on. A new overlay needs an entry in
`DEFAULT_OVERLAY_ORDER`, or every order that names it is refused.

| Overlay | Default opacity | Coverage and meaning |
| --- | --- | --- |
| Sentinel-2 | 100% | Natural-color imagery from a selected satellite pass in the past 30 days. Clouds and gaps can obscure terrain. |
| Slope angle | 60% | [Estimated slope](#slope-accuracy) from the [chosen source](#slope-source), AWS Terrain Tiles or USGS 3DEP. Yellow 20–30°, orange 30–35°, red 35–40°, purple 40–45°, dark purple ≥45°. Below 20° and missing data are clear. Resolution varies; this is not an avalanche forecast. |
| Public lands | 25% | USGS PAD-US 4.1 fee ownership, ParcelMap BC ownership records and southwestern Alberta regional parcels. BLM and Canadian provincial Crown land are gold; USFS is deep blue; other recorded ownership uses muted colors. Canadian coverage is partial. Uncolored areas remain unknown. Ownership does not grant public access or camping permission; this is not a private-parcel map. |
| Cell coverage (experimental) | 50% | [4G LTE coverage reported to the FCC in 2021](#cell-coverage) by AT&T, T-Mobile and Verizon. US only. Modeled for outdoors; real signal may differ. |
| Strava heatmap (experimental) | 60% | [Where people hike, run, ride, ski, climb and paddle](#strava-heatmap), from public Strava activities in the past year. Off in Settings by default. Needs the user's permission, a Strava sign-in and a visit to Strava's own heatmap page. |
| SNOTEL stations | Fully opaque markers | Active NRCS stations in the visible map. If activation finds none, frame the nearest station within 50 km once. Unobscured visible stations keep the camera unchanged; more than 50 visible stations asks the user to zoom in. |

The slope legend lists each angle range beside a compact square swatch, using
the same colors as the renderer. Its source and no-data caveats remain below.

Public-land settings have individual checkboxes for the types available in the
visible region. **All types** controls the visible categories, with a mixed state
when some are selected; selections for other regions stay saved. **Only** beside
a type selects just that type. US local and district land share one checkbox.
All types are selected by default. Clearing every type clears the land overlay
and makes no tile requests. Filtering applies to provider queries in both 2D and
3D; unchecked BLM/USFS parcels cannot reappear as Other federal. A filter change
cancels old requests and removes deselected pixels immediately, while ordinary
pans retain loaded tiles. Selections survive renderer switches, Full Screen and
page reloads. **Sources** expands the provider notes; **Check camping rules**
opens official regional guidance without adding another map preset.

Opacity updates immediately and changes only the edited raster; station markers
and unrelated overlays stay untouched. Unchanged legends are reused, and
regional land metadata is recalculated only when the viewport changes.
Opacity, public-land type and cell carrier preferences are saved with your portable settings. Startup waits for both saved
opacity and settings before announcing them, and a
late startup read cannot replace a newer save.
Unrelated map sessions start with overlays off. A native Full Screen link carries
the current selection once, for 30 seconds, to its matching destination tab.
The destination starts with the menu collapsed. The handoff contains no GPX,
route, scene catalog or account
data. Reloading the destination starts a new session with overlays off.

The same menu controls supported 3D maps. Existing 3D consent and subject gates
still apply. Switching between 2D and 3D preserves enabled layers, opacity and
the pinned Sentinel pass. The active renderer owns its provider work; a hidden
renderer cancels requests and removes its overlay resources.
Style, theme and condition membership changed during frame authorization are
replayed after loading, including resume. Unknown station membership offers no
weather-card action.

Sentinel captures show mountain-local time and scene-wide cloud percentages.
Every capture choice keeps its cloud percentage (or `?` when unknown), and the
selected picker's tooltip and accessible option label retain the full date,
timezone and cloud value, matching the original Sentinel control.
Coverage estimates geographic footprints, not cloud-free pixels. Missing pinned
captures remain unavailable instead of silently switching to Latest. Temporary
catalog errors retain already rendered imagery with explicit feedback. Choosing
a different capture replaces its tiles; failed tiles show a retryable error.
Image recovery keeps the selected capture and reuses the valid catalog rather
than starting another search. Search errors have their own **Search failed**
summary; imagery errors do not disable ready capture choices or change dates.

SNOTEL shares the snow card's isolated metadata client and seven-day public
catalog cache. Viewport filtering happens locally; NRCS receives no map bounds
or summit coordinates. Catalog requests use one bounded transient retry; invalid
data, permanent failures and rate limits are not automatically replayed. Snow
observation requests keep their existing behavior. A failed refresh preserves
loaded markers, says **Refresh failed** with **Showing loaded locations**, and
recounts only known locations still in view. This is distinct from a confirmed
empty result. An overflow says **Zoom in**, rather than claiming zero stations.
Explicit activation reveals the nearest station within 50 km when none are
usable in the visible map. The camera frames that station and the previous map
center, never zooms in, and avoids the expanded overlay menu, basemap picker and
zoom controls. Further stations do not widen this discovery view; they appear
when the resulting viewport includes them. A station already clear of controls
keeps the camera unchanged. A fully covered or tiny map does not start an
unusable camera move.
The reveal uses one brief transition, or no animation with reduced motion.
Later pans, retries after a completed reveal, and renderer changes do not repeat
it. Navigation start cancels pending discovery before a late response can move
the camera; toggling SNOTEL during an ongoing gesture does not schedule a reveal.
Alaska uses the nearest wrapped longitude copy. The catalog and 50 km search
remain local and use the existing device cache.
**Show conditions** appears only for stations authorized
by the current peak's Nearby snow card, within its existing 50 km membership.
Other stations have an official NRCS link. **Settings → General → SNOTEL snow
observations** controls the card and every station layer independently of weather.
Startup waits for the stored setting before reporting availability, preserving
an enabled Full Screen handoff while the read is pending. A later settings change
takes precedence over that startup read. Delayed Nearby snow availability updates
the conditions actions immediately without requiring a pan. When the station
list is unchanged, membership updates preserve open popups and focused NRCS
links; removing a focused **Show conditions** action returns focus to that link.

Public lands puts BLM (gold, `#e69f00`) and USFS (blue, `#0072b2`) first in the
legend. Other federal land is gray, state land purple, local/district land rose,
and tribal land green, all muted so the two agency colors stand out.
Both agencies require the fee polygon's federal ownership and matching
`Mang_Name = BLM` or `USFS`, rather than proclamation/designation boundaries or
ownership alone. The detail includes [BLM camping rules](https://www.blm.gov/programs/recreation/camping).
Most BLM land allows dispersed camping, with local closures, access rules and
fire restrictions still applying. This overlay does not contain current camping
permissions, closures, campsite locations or road-access rules. Check the local
BLM office and posted restrictions before choosing a site.

The same **Public lands** row and opacity slider cover BC and Alberta; the
legend and official rule links follow the visible area. BC shows explicitly
recorded Crown provincial, federal, Crown agency, local government and First
Nations ownership. It excludes private, mixed, unclassified and untitled records.
The [LTSA definitions](https://help.ltsa.ca/parcelmap-bc/owner-type) describe
untitled parcels as lacking an active title, which alone does not establish
public ownership. ParcelMap BC is a parcel fabric, not a complete map of
unsurveyed Crown backcountry. Use **Allow** in the land detail to grant optional
access to BC maps; denial leaves an explicit retry action and makes no BC
provider request. Firefox requires a second **Allow access** click in a small
extension setup tab; it refreshes the original map after a grant. **Return to map**
closes that setup tab. Repeating setup reuses its existing tab.

Alberta shows explicit provincial and municipal classifications from
[the government's regional ownership service](https://geospatial.alberta.ca/arcgis/rest/services/Hosted/Land_use_owndership_NN_project/FeatureServer/10).
Its published extent is southwestern Alberta (roughly 49.14–53.65° N,
117.85–113.58° W); it excludes Calgary and does not cover the whole province.
Private and unknown classifications stay clear. Other Canadian provinces and
territories currently have no coverage. The detail links to
[BC Crown land rules](https://www2.gov.bc.ca/gov/content/industry/crown-land-water/crown-land/crown-land-uses)
and [Alberta camping rules](https://www.alberta.ca/camping-on-public-land).
These ownership records do not establish whether dispersed camping is allowed.

## Avalanche forecasts

**Avalanche forecasts** draws the regional forecast zones of Avalanche Canada and
Avalanche.org in the standard danger colors. It is off by default and works on
native 2D maps, in 3D and on the standalone map.

- **Right-click inside a zone** and the first item opens that zone's forecast on the
  issuer's site. It shows the zone, danger rating, when the rating ends and the
  issuing center. Overlapping zones each get an item. **No avalanche forecast zone
  here** means only that no zone covers the point, never that there is no danger.
- **The row names the rating at the summit** on peak and ascent pages, the Full
  Screen maps opened from them, and the standalone map while a peak is selected. Panning does
  not change it. Any other map rates its center. The settings lead with when the rating ends and a link to that zone's
  forecast, which touch and keyboard users can reach. If that forecast could not load,
  the link opens the provider's own map.
- **Canada's color is the highest of three elevation bands** for the current period;
  the US feed supplies one rating. **No rating** and expired forecasts are gray,
  never Low.
- **Fill fades to half between zooms 8 and 11**, since a regional rating says nothing
  about one slope. Extreme keeps its full fill and a white edge, because near black
  disappears on dark maps. Where **Slope angle** draws, zones become colored outlines
  so the two color scales never mix, and the row says **Outline only**. A white edge
  keeps an Extreme outline visible on dark maps.

In 3D and on the standalone map the zones lie on the terrain below public lands and
slope shading. A tilted view names the rating at its own center. On the standalone map
the same links appear in **Map location**, which **Inspect point** opens by touch.

Each map loads every zone from both providers once, then again every 30 minutes while
visible and two minutes after a bulletin ends. Ratings change and expire on time
without a request, a failed provider is asked again after five minutes, and switching between 2D and 3D requests nothing: the page sends
the terrain frame only each zone's level and boundary, when one changes. A failed
refresh keeps loaded forecasts until their own expiry. An incomplete response is reported as a
failure, not drawn with zones missing.

The providers load, fail and wait separately, and trouble with one never hides the
other's rating. The row and the menu mention trouble only with a provider that could
cover the view or the clicked point, and link to that provider's own map. Retry shows
its progress; automatic retries stay quiet. Rate-limit deadlines travel separately to Full Screen.

`FORECAST_PROVIDERS` in
[forecast-providers.ts](../src/avalanche/forecast-providers.ts) holds one table entry
and one field adapter for each country, and
[forecast-coverage.ts](../src/avalanche/forecast-coverage.ts) says where each could
publish. Nothing else is country-specific.
[forecast-layer.ts](../src/avalanche/forecast-layer.ts) is the one owner of a map's
zones, row and links, and [avalanche-style.ts](../src/maps/avalanche-style.ts) the one
style; the Leaflet and MapLibre renderers only translate it.

Focused browser coverage: `node scripts/verify-ascent-weather.mts --avalanche`
and the same command with `--firefox` for native 2D and 3D, and
`node scripts/verify-standalone-map.mts chrome --case 'avalanche zones'` for Full Screen. `BPB_VERIFY_AVALANCHE_SCREENSHOT_DIR` sets
the screenshot folder. Provider replies are controlled fixtures. Sources, terms and
remaining work: [avalanche plan](plans/avalanche-forecast-layer.md).

## Wildfires

**Wildfires** shows current NIFC/WFIGS US wildfire incident locations and mapped
perimeters. It is off by default and starts no request merely from opening the
menu. Enablement follows the active renderer and one-use Full Screen handoff;
there is no persistent fire-data cache. It operates independently of weather and
SNOTEL settings. Native zoom 7 (with the existing 3D conversion) is the initial
request threshold. US state/DC outlines determine eligibility; Canada and US
territories are not enabled in this first version.

Fixed translucent polygons and distinct incident points sit below native routes
and markers. The row shows a reported-fire count instead of opacity. The detail
contains a paginated, keyboard-operable list of every loaded fire, including
perimeter-only records. Open a name or click a mapped feature for source dates,
optional reported acreage/containment and an official NIFC link. Perimeter
observation and edit dates remain separate from the incident update. An incident
may have no mapped perimeter; a perimeter may have no matching incident point.
Only validated official UUIDs associate the two sources, never names or proximity.

Queries are bounded, cancellable viewport transactions. They follow all pages,
reject inconsistent results and never publish a truncated component. Complete
locations and perimeters can publish separately. **Partly loaded**, **Refresh
failed**, **Service busy** and **Zoom in** distinguish failures from **No reported
fires in this view**. Failed refreshes can retain complete components for at most
30 minutes, with explicit feedback and original source dates. Large source
perimeters can exceed the budget even at closer zooms; the source link remains
available. A successful download does not imply a recently observed boundary.
These are current reports even when viewing an older ascent.

The active visible renderer refreshes approximately every five minutes; hidden
pages do not poll. Changing the viewport, disabling the overlay, suspending the
page or replacing the renderer cancels obsolete work. Fire styling never changes
the native basemap, camera, routes or peak markers.

Focused browser coverage: `node scripts/verify-ascent-weather.mts --wildfire`
and the same command with `--firefox`; `BPB_VERIFY_FIRE_SCREENSHOT_DIR` retains
screenshots. These load the real unpacked extension, Leaflet and hardware
MapLibre over HTTPS Peakbagger fixtures. Controlled provider replies exercise
loading, partial/empty results, refresh recovery, keyboard details and geometry.

## Implementation boundaries

`src/maps/map-layers.ts` owns the page session and outer control. Embedded
MasterMap documents defer to a recognized parent, so one map has one menu.
The native basemap selector retains its existing options and handler. The
2D vector adapter adds one private option and intercepts only that choice. The
terrain frame owns its separate upper-right basemap picker. The overlay control
aligns 10 pixels inside the visible map's left edge in either renderer.
Its document anchor scrolls with the page without waiting for JavaScript;
scroll callbacks update dropdown viewport limits and visibility. Document
coordinates survive asynchronous status paints and the dark theme's positioned body.
The overlay bootstrap does not depend on GPX readiness or 3D eligibility.

The presentation lives in `src/maps/map-layer-control.ts`. State and opacity
validation use `src/settings/settings-schema.ts`; opacity and land-type choices
use portable settings through a separate narrow bridge, never the analyzer
settings-write allowlist. They travel through browser sync, settings files and
GitHub settings backup; enabled overlays and selected scenes remain page state. The terrain bridge
revalidates typed snapshots, bounded status and basemap choices, source, origin,
frame generation and revision. No arbitrary tile URL or scene catalog crosses
that boundary. Full Screen handoffs use bounded `storage.session` records,
a SHA-256 destination fingerprint, source/opener tab, window, expiry and
one-use removal. Raw Full Screen URLs and their view/identity parameters are
not retained in session storage.

Native panes follow the [saved order](#finding-and-arranging-overlays) below native vectors. MapLibre
owns equivalent raster sources without resetting its terrain style. Imagery
scenes are composited at full alpha into one transparent 256-pixel tile; opacity
is applied once by the renderer, so overlaps do not become darker. A tile is
published only after all intersecting scenes finish successfully. Engines own
tile reuse and request coalescing; unchanged scene sets retain their sources.
When a pan changes the scene mosaic, native maps repaint their existing canvases
and terrain reloads its existing raster source. Already painted imagery remains
visible while replacement tiles load. Native tile refreshes do not restart
Leaflet's fade animation; this also applies to slope and public-land retries.
When only one zoom level is present, a newly loaded slope canvas appears
immediately at the selected grid opacity and stays there through a zoom.
Tiles loaded while two zoom levels overlap keep Leaflet's usual fade.
This removes about 200 ms of fading after the local calculation.
MapLibre uses zero raster fade and nearest sampling for slope colors.

The slope loader honors a provider's 429 as soon as it reads the headers, even
if a pan has retired that tile. Concurrent responses and incoming Full Screen
state can extend the wait. A shorter deadline cannot erase a longer one.
The wait covers active and queued slope tiles and automatic retries.
Each slope provider keeps its own wait, which survives switching away and back.
Other overlays keep their independent service limits.

The compositor limits work to four concurrent tiles, a 128-entry waiting queue,
eight scenes per capture, 4 MiB per encoded image, 1024-pixel decoded dimensions
and 15-second transport/body/decode deadlines. Decoded bitmaps are closed after
drawing, and cancellation propagates through queued work and fetches. There is
no extension-managed persistent satellite or analytical tile cache.
The single raster retry waits 350 ms and uses the same concurrency budget; each
attempt retains the 15-second deadline. Turning the layer off also cancels this
wait. Raster success/failure feedback tracks retained tile coordinates, instead
of preserving the first error for the renderer's entire lifetime. Browser HTTP
caching remains responsible for reusing successful provider responses.
Network failures raised by an embedded map window are recognized across
JavaScript realms, so an iframe's native `TypeError` receives that same single
retry. Cancellation and rate-limit errors still stop before another attempt.

The local slope renderer and legend share one color definition. Lower limits
are inclusive and upper limits exclusive. PAD-US uses an explicit `Own_Type`
renderer on the fee layer, with an invisible default symbol. Filtered BLM and
USFS passes draw on top in the same service export. Other federal land uses a
separate manager renderer: its default is gray, with invisible BLM/USFS symbols,
so unknown and null managers remain classified without restoring an unchecked
agency. The remaining owner pass omits federal parcels. Both map engines apply
opacity once to that single image. This avoids the compound federal-exclusion
expression that the live service rejected with HTTP 403. Sources:
[USGS 3DEP service](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer),
[Esri raster function contract](https://developers.arcgis.com/rest/services-reference/enterprise/raster-function-objects/),
[PAD-US fee service](https://edits.nationalmap.gov/arcgis/rest/services/PAD-US/PAD_US_4_1/MapServer/0),
[Esri dynamic-layer export contract](https://developers.arcgis.com/rest/services-reference/enterprise/export-map/).

BC uses a transparent, explicitly classified export from the
[provincial parcel service](https://maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_cadastre/MapServer/0).
Its CORS policy requires optional extension host access in both renderers. The
worker accepts only validated BC tile coordinates and allowlisted land-type IDs from Peakbagger content
scripts or the packaged terrain frame embedded in a Peakbagger tab. It builds
the fixed provider URL, checks permission, bounds PNGs to 1 MiB and 256 square
pixels, limits concurrent jobs to 16, and cancels on owner/tab teardown. No
general URL proxy or privileged account route is exposed. The trusted Allow
click requests permission synchronously. Browsers that reject web-page
activation open the packaged `bc-land/access.html` setup page, where permission
is requested by another explicit user click. Only that exact extension page can
acknowledge a grant to the map; its source-tab integer is not persisted.

Alberta's CORS-enabled query service returns class-only polygons. Each tile
allows four ordered pages of 500 features, 4 MiB per page, 50,000 vertices and a
single 15-second deadline. Incomplete, malformed or repeated pages fail without
publishing a partial tile. Even-odd filling preserves polygon holes. Both
Canadian sources compose into the same opaque working tile before the map
applies opacity once. Coarse, packaged public-domain Natural Earth province
outlines select providers only; parcel records determine every colored area.

## Strava heatmap

**Experimental and off by default.** Turn it on in **Settings → General →
Experimental → Strava Heatmap**. Until then no map lists it and the worker
refuses its tiles. Turning it off removes the heatmap from open maps, cancels
requests in flight and gives the Strava permission back. The chosen sports and
opacity are kept. Development installs always have it on. While it is off, a
private custom layer cannot use `content-a.strava.com` either: the permission is
the same one, and it is given back each time.

The overlay colors Strava's Global Heatmap by sport. Dark lines are quiet, bright
ones busy. Heat is relative within each sport, so the same brightness can mean
different counts in different places or sports. A clear area does not mean nobody
goes there, and heat does not mean a path is open or safe.

| Group | Colors | Single sports |
| --- | --- | --- |
| Foot (starts on) | Violet, pink, yellow | Hike, trail run, run, walk |
| Winter | Teal to pale mint | Backcountry ski, Nordic ski, snowshoe, alpine ski, snowboard |
| Rock climbing | Black to white | None; Strava has one set |
| Cycling | Navy to sky blue | Mountain bike, gravel, ride |
| Water | Olive to pale lime | Kayak, canoe, paddleboard |

Ticking a group shows all of its sports, including ones not listed, such as
swimming. Its arrow opens the single sports; picking one replaces the group, and
ticking the group replaces them. **Only** shows that group alone. Sports in one
group share its colors. Each pick is one more tile for every tile in view, so at
most six can be on. The list and its rules are in `src/maps/strava-sports.ts`.

Sports are drawn into one layer, the widest networks first: cycling, foot, water,
winter, climbing. Up to 1,600 loaded tiles stay in the page's memory, so ticking
another sport requests only that sport. If one fails, the others stay and its row
says **Didn’t load**; **Retry** asks only for what is missing. A rate limit or
missing access stops the remaining sports, while loaded ones stay up. Turning the
whole overlay off and on during a limit shows nothing until the limit ends.

It needs two things from the user, and says which is missing:

- **Allow** grants the optional `content-a.strava.com` origin. Nothing reaches
  Strava before that. Refusing keeps Allow in place.
- A visit to Strava's own heatmap page, signed in, in the same browser. Being
  signed in to Strava is not enough: it lets the tiles through only after that
  page has been opened, and that access runs out again. The row says **Needs
  Strava** and the action is **Open Strava**. The overlay reloads by itself when
  the user comes back to the map from another tab or window. Nothing polls while
  they are away. If the page was opened without leaving the map, as in a
  background tab, turn the overlay off and on.

It is unavailable in private windows. Strava receives the viewed area together
with the user's session; see [Privacy](../PRIVACY.md#browser-permissions).
Strava does not offer these tiles to other apps, so they can stop working
without notice. The [plan](plans/strava-heatmap.md) records that risk and what
still needs a check with a real account.

BC parcels and Strava share one bounded worker broker (`src/background/tile-broker.ts`,
`src/maps/tile-broker-client.ts`). The page sends integer tile coordinates; the
worker builds the address, checks the permission, refuses redirects, limits PNGs
to 1 MiB and 512 square pixels and runs at most 16 jobs. Strava requests include
the browser's own cookies; no code reads them. A 401 or 403 pauses requests for
two seconds, so one refusal answers for the whole view. A 429 pauses them until
the time Strava gives, for up to a day, kept in session storage so a worker restart cannot retry
early. An empty reply is quiet ground; a 404 is a failure.

## Go to coordinates on peak pages

The magnifier beside **Overlays** opens **Go to coordinates** on `Peak.aspx`
when the embedded map belongs to that peak. Enter a coordinate or paste a map
link. The line below shows how it was read, and nothing moves until **Go**.
The pin works in 2D and 3D and lasts until **Clear pin**, another search or
leaving the page. The panel also shows the straight-line distance and direction
from the summit. Other Peakbagger maps have no such control. The standalone map
has [its own search](standalone-peak-markers.md#offline-place-search).

`src/maps/coordinate-parse.ts` reads the text locally:

- Decimal degrees, degrees and minutes, and degrees, minutes and seconds.
  Minutes and seconds need hemisphere letters or `° ' "` marks.
- Decimal commas, when a semicolon or space separates the two values.
- Google Maps, OpenStreetMap, Peakbagger and `geo:` links. The link's zoom is
  ignored. Google directions links are rejected because their `@` is a view
  between stops.
- Latitude comes first unless letters say otherwise. If only the second value
  can be a latitude, the values are swapped and the panel says so.

A point already in view leaves the map where it is. Otherwise the map frames
the point and the summit if both fit at zoom 9 or closer, using at least zoom 13
when that still fits and at most 16. Farther points are centered alone at zoom
13 or closer. MapLibre uses the same limits one zoom lower.

The Svelte panel runs in the isolated world. The pin, camera and location menu
belong to `src/maps/map-search-target.ts` in the MAIN world. Keep Svelte out of
MAIN-world bundles, because its runtime writes to the page's own prototypes.
`test/project/svelte-bundles.test.mts` enforces this. Page scripts can forge
the `__bpbMapSearch` messages between the two, so a move also needs live user
activation and a trusted **Go** click or Enter within the last second, used
once. The terrain relay keeps the latest pin and replays it when the 3D frame
loads or resumes.

## Location menu

Right-click a peak, ascent, BigMap or standalone native Leaflet map, or an active
3D terrain view, for elevation and decimal coordinates. Coordinates remain
selectable text. The first elevation unit follows the shared elevation preference
and, in Auto on peak pages, the native elevation heading; the second unit is
always shown. An enabled peak weather card adds its existing forecast/archive
action. Weather opt-out and weather cooldown do not disable the elevation readout.

The shared MAIN-world menu is owned by the map-layer lifecycle. Native point
projection lives in `src/maps/peak-weather-map.ts`; the terrain frame sends a
validated, generation-bound point through its existing bridge. Only the isolated
weather card performs forecast requests. Map replacement, navigation, dismissal
and a newer selection invalidate and abort the prior elevation lookup.

`src/maps/map-elevation.ts` reads credential-free Mapterhorn Terrarium tiles at
fixed zoom 14, falling back through zoom 10 only on 404. This detail policy is
independent of the viewport, 3D tile availability and terrain exaggeration.
It samples the clicked raster cell; it does not snap to a nearby peak or read
the ascent's GPX elevation. It reuses the terrain loader's bounded WebP response
validation, checks decoded 512-pixel dimensions, and shares one eight-second
deadline across downloads and decoding. Up to four decoded tiles and 64 absent
keys remain in page memory; this does not use the optional persistent 3D cache.
429 responses gate subsequent uncached lookups until Retry-After, or five minutes.
No data, polar coordinates beyond Web Mercator coverage, corrupt responses and
network errors show an unavailable reading rather than a fabricated sea level.

Elevation is a terrain estimate. [Mapterhorn's underlying source resolution](https://mapterhorn.com/)
varies geographically, and the served tile can be coarser; resolution is not a
vertical-accuracy guarantee. [Underlying sources and attribution](https://mapterhorn.com/attribution/)
remain available from the provider. Sharp summits and cliffs can differ substantially
from a survey or Peakbagger's listed summit elevation. The menu rounds to whole
units and labels the estimate instead of implying decimal precision.

### Stats for nerds

**The last row of Map location shows the current zoom, such as Zoom 16.25.**
Select it to leave a small live panel on that map. The chevron collapses the
panel to its zoom, and **×**, Escape or the same row closes it. On the
standalone map, **Inspect point** offers the row by touch.

**Map zoom** uses the 256 px scale of the [accuracy comparison](#which-source-is-more-accurate).
MapLibre counts from 512 px, so its **Camera zoom** is one lower. **Slope status**
describes the shading layer, not the USGS reading at the selected point.
**Slope tiles** gives the closest zoom BPB requests for that layer, not the detail
of the elevation data. **Renderer** reads **Leaflet + MapLibre** on Maptoolkit
Hiking in 2D: MapLibre draws the vector basemap, and Leaflet shows it and
everything above it. Unknown values show an em dash. On a Google or Bing basemap,
which hides the Leaflet map, there is no zoom to report.

[map-stats.ts](../src/maps/map-stats.ts) formats the readings and owns the panel.
It reads the map each surface already has, at most once per frame while open. In
3D the page asks the terrain frame for numbers when Stats opens and stops when it
closes. Those messages carry zoom, pitch, bearing and size, plus the positions of
the frame's own controls. They never carry coordinates or start overlay
work. Stats makes no requests and saves nothing.

The panel takes a free corner, prefers the upper right, and never moves the map.
A small map starts collapsed. An open point panel or dialog hides Stats where
they overlap. Escape closes Stats before a second press leaves 3D.

## Verification

`npm run verify -- map-location` exercises the real extensions in hidden Chrome
and Firefox with pinned Leaflet and synthetic Mapterhorn/weather responses:
all four native surfaces, light/dark, desktop/narrow, slow success, no data,
service failure/reopen, rate limits, 200% browser zoom, wrapped labels,
forecast activation/cooldown, map-frame reloads, Shift+F10, and hardware 3D without
weather. Per-frame menu geometry
and the surrounding native content are compared through the pending/success
transition; failure states use the same geometry assertion. A deliberate five-pixel
shift is a negative control. Use `BPB_VERIFY_WEATHER_SCREENSHOT_DIR` to retain
screenshots. Live provider elevations, browser context-menu chrome, OS focus and
screen-reader speech remain outside these hidden fixtures.

`npm run verify -- map-layers` runs the component checks and the real
unpacked Chrome integration with pinned Leaflet, synthetic provider responses
and hardware MapLibre. It checks all native map surfaces, independent rasters,
overlap pixels at 0/50/100%, a failing per-scene-alpha negative control, native
layer preservation, BLM/USFS classification/checklist/guidance and opacity pixels,
individual type selection, empty filters, saved preferences and Full Screen filters,
station rendering, pinned captures, 2D/3D suspend/resume
and a real one-use Full Screen handoff. Canadian checks exercise BC's
MAIN/isolated/worker relay, Allow pending/denial/retry geometry, both provincial
sources on all four native surfaces, Alberta holes/private/unsupported areas,
both sources in hardware 3D, and the packaged setup fallback and grant message.
The setup page also runs the Chrome/Firefox component matrix with stable
heading/card/action geometry, pending/denial/retry/success, guarded duplicate
activation and retained keyboard focus. Permission decisions and provider responses are
stubbed; this does not establish the browser's native optional-permission prompt
or current live parcel completeness. The historical Sentinel verifier entry
delegates to this integration check. Use `BPB_VERIFY_LAYERS_SCREENSHOT_DIR` to
retain integration screenshots.
The component checks are DOM-tier suites, so they run in both browsers here and in
CI: `npm run verify -- dom --suite layer-control` runs the menu's alone.
Both browsers also sample real wheel scrolling at 736/320 × 800, light/dark,
normal/doubled control text, and open/closed menus. Delayed position callbacks
and loading/error/success paints must preserve the map inset, button dimensions
and following native content.

`npm run verify -- snow-map` covers the real Chrome and Firefox extensions,
keyboard station popups, card selection, pending/error/retry, opt-out, renderer
handoff and narrow/zoomed layouts. Terrain and general extension verification
remain separate. Hidden fixtures do not establish live Peakbagger/provider
compatibility, native browser menus, OS focus, physical touch or screen-reader
speech. The [archived implementation ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/map-layers-and-overlays-2026-10-21.md)
retains the exact evidence and open proof gaps.
The [October 21 follow-up audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/map-overlays-audit-2026-10-21.md)
records the label, zoom feedback, settings races and popup-membership fixes.


`BPB_VERIFY_SNOW_MAP_CASE=camera npm run verify -- snow-map` selects the focused
camera audit matrix in both browsers: closest-station framing, usable-marker
visibility beside open controls, unchanged already-visible/empty cameras,
passive pan behavior, navigation-start cancellation, and stable surrounding
layout at 1440/375 × 1100 in light/dark native and hardware 3D views. Unknown
case selections and zero executed cases fail. The
[SNOTEL camera audit ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/snotel-map-camera-audit-2026-10-22.md)
records the findings and the broader popup-theme verification limitation.

### Slope source

**Settings → Map & GPX chart → Map controls → Slope angle source** chooses
[AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (the default)
or [USGS 3DEP](https://www.usgs.gov/3d-elevation-program). **Overlays → Slope
angle** names the current source and links there with **Change source**. There
is one Slope angle overlay and one choice for this browser profile. It is not
synced, exported or backed up, because it decides where this device sends the
viewed area.

[watchSlopeSource](../src/maps/slope-source.ts) reads the choice for each map
owner: the isolated bridge for native maps, the terrain frame for 3D, and the
standalone page. A page or a Full Screen handoff can carry neither a source nor
a change to it. The worker accepts one only from Settings. Until a read
succeeds, slope stays off and nothing is requested. A failed read offers
**Retry** and never falls back to a provider.

A confirmed change replaces the slope layer on open maps: old tiles, their
credit and late responses go together. Enabled state, opacity, position and
other overlays stay. An outage or rate limit never switches providers. Each
provider keeps its own wait, and a USGS wait also covers right-click readings.

USGS shading comes from the `Slope Degrees` function with
`outputPixelType: 'F32'`. Without it, the service rounds to whole degrees before
choosing a color and every band starts 0.5° early.

### Slope accuracy

Open **Overlays → Slope angle → Accuracy**, or **Compare accuracy** beside the
setting. Both show [the lidar comparison](#which-source-is-more-accurate). On a
map, the row for its current zoom is marked. The estimates can miss steep
ground or shade gentler ground as steep.
A clear area can mean a slope below 20°, missing data or unloaded coverage.
Right-click requests a separate USGS 3DEP estimate. It can disagree with
the color. Neither reading establishes the actual angle at your feet.

With AWS selected, BPB requests one [Terrain Tile](https://registry.opendata.aws/terrain-tiles/)
per output, like [Cascade Climbers](https://cascadeclimbers.com/forum/uploads/cc_slope.js?v=1795643287).
Each 256 × 256 Terrarium PNG is limited to 1 MiB. The
[local calculation](../src/maps/slope-grid.ts) decodes elevations in meters
and applies Horn’s weighted 3 × 3 gradient using ground spacing at each row.
Mapterhorn was not used for shading. In the [December 21 comparison](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/local-slope-shading.md#terrain-accuracy)
its median error at zoom 12 was 2.3–2.6°, against 0.4–0.6° for AWS, and
tiles near Denali and in the Aleutians were missing. It was closer than AWS
at zoom 15.
Repeating edge pixels avoids extra downloads but can underestimate the
across-edge gradient in the outermost row and column. BPB retains its
regional limits, colors and opacity. Native tile zooms are 11–15. At higher
zooms both engines enlarge zoom 15. More screen pixels add no terrain detail.
MapLibre uses a camera zoom one lower than the equivalent 256 px tile zoom.

**Measured absolute differences, December 25, 2026 UTC.** These four
Cascades tiles include every edge pixel. Each row pairs all 65,536 angles
with a slope computed independently from [USGS 3DEP elevations](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer).
Each site contributes one sample at each zoom. No survey dates were verified.

| Site and tile | Median | 95th percentile | Reference ≥30° shaded below 30° | Reference <30° shaded ≥30° |
| --- | ---: | ---: | ---: | ---: |
| Linked Cascades view 12/675/1421 | 0.61° | 6.12° | 1,488 of 38,129 | 1,431 |
| Martin Peak 12/674/1420 | 0.45° | 1.87° | 1,108 of 34,922 | 1,045 |
| Linked Cascades view 15/5403/11370 | 6.28° | 24.40° | 10,320 of 59,844 | 3,139 |
| Martin Peak 15/5395/11361 | 4.40° | 14.85° | 15,788 of 51,814 | 5,475 |

About 5% of pixels in each tile differed by more than its 95th percentile.
These are sample statistics.
They cannot bound the error at a particular location, establish ground
truth, or predict differences at untested zooms. The earlier 5° criterion
for equivalence failed. The AWS default accepts that tradeoff for faster
loading, and the overlay remains off by default.

To repeat the measurement, run `node scripts/measure-slope-accuracy.mts --live`.
The [probe](../scripts/measure-slope-accuracy.mts) uses the same calculation as
the map and a Node PNG decoder. It compares against aligned, bilinearly
sampled 258 × 258 floating-point grids with a one-cell border using the
[reference reader](../test/helpers/slope-reference.mts) and
[independent scorer](../test/helpers/slope-score.ts). The reference uses
nearest-rank percentiles. The measurements exclude map compositing and
USGS point queries. Earlier experiments fetched neighboring tiles and
have different edge statistics.

To time the current renderer after a build, run
`node scripts/verify-local-slope.mts chrome --slope-live` in the guarded
hidden browser environment. This live probe requests only the two fixed
3 × 3 AWS grids, returns to the first, and checks draw stages and repeat
pixel hashes. Like the historical probe, it stops on rate limits or
unreadable responses. The two paths have separate URL allowlists.

One hidden Chrome 159 run on December 25, 2026 UTC used a 459 × 545
Leaflet view in a 1280 × 720 page on Apple M3 Pro Metal. The linked view
reached 90% in 716 ms, the jump east in 332 ms, and the return in 90 ms.
All 27 tiles rendered. The first two views transferred about 2.39 MB
combined. The return used nine disk hits. The [earlier USGS run](https://github.com/wilmtang/better-peakbagger/blob/cc75842098ee7005edbef8ea0820aca52616d956/docs/plans/usgs-live-latency.md#where-the-time-went)
transferred 0.36 MB, with 4,266 ms, 6,130 ms and 49 ms to 90% respectively.
Network and cache states differed. Expect higher bandwidth use, and no
guarantee of a speedup over a warm USGS response.

### Which source is more accurate

**Where the U.S. has 1 m lidar, USGS 3DEP is more accurate at zooms 14
and 15.** AWS Terrain Tiles were [built in 2017](https://github.com/tilezen/joerd/blob/master/docs/data-sources.md),
usually from 1/3 arc-second (about 10 m) USGS elevations. The
[3DEP service](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer)
adds new surveys and uses 1 m lidar at zooms 14 and 15 where it exists.
Results are mixed at zooms 12 and 13. At zoom 12 it uses 1 arc-second
(about 30 m) data and its shading runs steeper.

This run on December 27, 2026 UTC compared both renderers with 1 m lidar.
**Missed** is the share of terrain at least 30° in the lidar that the source
shaded below 30° or left clear. **Over** is the share of gentler terrain
that it shaded as at least 30°. USGS was scored with the
color rule the map uses. Older USGS pixel counts here used an earlier rule
that rounded slopes to whole degrees, so its colors started 0.5° early.

| Tile and site | Lidar cells | AWS missed | USGS missed | AWS over | USGS over |
| --- | ---: | ---: | ---: | ---: | ---: |
| 15/5403/11370 Linked Cascades view | 65,536 | 17.2% | 0.3% | 54.5% | 2.9% |
| 15/5395/11361 Martin Peak | 65,536 | 30.5% | 0.7% | 39.7% | 2.1% |
| 15/6637/12505 Capitol Peak | 65,536 | 14.0% | 0.3% | 21.2% | 0.9% |
| 15/5616/12802 Mount Whitney | 65,536 | 17.9% | 0.6% | 8.7% | 1.1% |
| 15/6027/11897 Borah Peak | 65,536 | 6.9% | 0.2% | 55.3% | 2.9% |
| 15/9893/11880 Mount Washington, separate survey | 34,842 | 22.9% | 3.2% | 2.5% | 0.4% |
| 14/2697/5680 Martin Peak | 65,536 | 21.8% | 0.2% | 30.1% | 5.6% |
| 14/2808/6401 Mount Whitney | 65,536 | 14.5% | 0.6% | 9.2% | 2.3% |
| 13/1348/2840 Martin Peak | 65,536 | 20.7% | 16.8% | 18.2% | 20.7% |
| 13/1404/3200 Mount Whitney | 48,076 | 11.8% | 1.3% | 10.9% | 5.1% |
| 12/675/1421 Linked Cascades view | 60,607 | 10.6% | 5.6% | 13.0% | 18.3% |
| 12/674/1420 Martin Peak | 65,536 | 17.1% | 9.9% | 15.4% | 21.4% |

AWS angles differed from lidar by a median of 4.2–6.3° at zooms 14 and 15,
with 95th percentiles of 14.7–24.4°. This run did not measure
angle error for the USGS colors. Run `node scripts/measure-slope-lidar.mts --live`
to repeat this. The [probe](../scripts/measure-slope-lidar.mts) locks named
lidar rasters, averages 4 × 4 samples per pixel and uses the
[same scorer](../test/helpers/slope-score.ts) as the comparison above.

At close zoom the USGS shading usually comes from the same lidar as the
reference. That favors USGS and shows how well each source reproduces the
best survey. At Mount Washington the reference is a separate 2015 survey, scored
only where the displayed 2016–2018 survey has data. Lidar has its own errors
and no slope was measured on the ground. In the Canadian Rockies and Mexico,
USGS served 1 arc-second data at every point checked. Accuracy there is untested.
A rerun of all 12 samples with the shipped request reproduced every value above.

New USGS areas can take several seconds. On December 26, 2026 UTC, eight new
tiles requested once with the current rule and once with the earlier one took
8–11 seconds when they arrived. Three of the eight current requests and three
earlier ones passed the map's 15-second limit, and two earlier ones returned
504. The corrected rule was not slower in this small sample. The map keeps the
tiles that arrive and offers **Retry** for the rest.

### USGS slope timing

These comparison modes use USGS shading. Their timings do not measure the
default AWS layer. Results from before `outputPixelType` was added describe
other URLs.

After `npm run build`, run the [slope verifier](../scripts/verify-local-slope.mts)
in the guarded hidden browser environment outside macOS Seatbelt. Run one
command at a time. Both modes download hash-pinned Leaflet from unpkg.

```sh
node scripts/verify-local-slope.mts chrome --usgs-trace
node scripts/verify-local-slope.mts firefox --usgs-trace
```

These commands replay recorded request delays with synthetic PNGs over
local HTTPS. They check native Leaflet, a same-origin iframe, another tab
and MapLibre using the same browser cache partition. They also test an
unavailable corner and a 429. The installed map-layer check compares URL
identity through Full Screen separately. Its routed responses disable
normal HTTP caching.

For **one live sample**, run `node scripts/verify-local-slope.mts chrome --usgs-live`.
This sends ordinary 3DEP requests for two fixed public z12 grids. It
activates slope at 48.1494, −120.6329, jumps six tiles east and returns.
There are nine tiles per view and at most two attempts per tile per view.
The probe stops on a 429 or unreadable fetch. Never loop it or add cache
breakers. A fresh profile can still receive warm upstream responses.

Each JSON observation includes action-relative milliseconds for demand,
permit, fetch start, headers, last read, decode, canvas copy and two-frame
readiness. A zero coverage time means the threshold was never reached.
Inspect missing tile IDs, failed attempts and hashes alongside timings.
Chrome records passive network events in request order. Match repeated
tile IDs by occurrence. A cached response may carry an old X-Cache value.
Firefox reports unknown network attribution. Only the development bundle
includes timing hooks. The map engine and browser retain normal cache,
request and rendering behavior.

## Private request parameters

In the source editor, expand **Private request parameters**, choose **Add
parameter**, and enter its name (for example `api_key`) and private value.
Values are masked but editable. Save or Check source requests optional browser
access only to the configured provider hosts. BPB supports up to 12 query
parameters; arbitrary headers, cookies, POST bodies and server/admin keys are
not supported. Use a read-only map key with provider-side spending restrictions.

The editor's action bar stays at the bottom of the sheet while fields scroll
above it, so expanding sections does not move Check source, Save or Close.

Keys placed directly in the URL field are visible to Peakbagger page scripts
because public layers load in the page's map. “Public” here means readable by
that page, not published online by BPB. For example, move `api_key=your-key`
from a URL's query into a private parameter named `api_key` to keep its value
out of the page. The tile provider still receives the key to authorize requests.

A source with private parameters uses BPB's background worker for its HTTPS
GETs. Its real URL, any metadata-supplied signed tile URLs and parameter values
stay in extension-origin IndexedDB. The page receives only opaque local resource
descriptors and returned map bytes. BPB does not put those secrets in page
messages, `storage.local`, browser sync or GitHub backups. **Manual settings
exports include the private provider definitions and query parameters by
default**, independently of the saved-account-credentials checkbox. These JSON
files are not encrypted; anyone with the file can read its keys. Import validates
the definitions against their public descriptors and restores them into
extension-origin IndexedDB, with map selections off and no approvals or request
counters copied. Provider permission and a fresh map approval are required before
loading. Older files and GitHub backups contain only descriptors, so those
restores still require reconnecting with the original URL and parameters.
Removing parameter rows does not make a saved private layer public: provider
metadata may still contain signed URLs. To create a public version, delete the
private layer and add a new public URL without credentials.

On a map, select the protected layer, choose **Approve private access…**, review
the provider in the separate BPB page and click **Allow map requests**. Return to
the map and choose **Retry**. The browser permission allows provider access; this
separate approval limits what the map may spend. Hiding a key prevents page
scripts from reading it, but the map still asks BPB for tiles: a compromised page
could make extra tile requests and consume provider quota without knowing the
key. Approving a tab explicitly grants that ability with a finite allowance.
It permits at most **20,000 network
attempts for 8 hours**, for that layer revision and current tab. Reloading the page,
leaving/closing the tab, changing sources, removing provider permission or a
background-worker restart requires another approval. Native MasterMap child
frames and the authenticated 3D renderer in the same tab can share the approval;
an unrelated tab cannot. Only the active tab can request new data.

The worker builds every request from saved configuration and validated resource
kind/tile coordinates. Pages cannot provide destinations, headers, query values
or methods. Redirects, cookies and referrers are rejected/omitted. Parameters go
only to the original input origin; TileJSON hosts on another origin require
review and permission and do not inherit the input parameters. Signed URLs
returned by the provider remain private. Metadata/GeoJSON/MVT/raster responses
retain the existing bounded parsing and rendering paths.

Shared limits apply across tabs and source edits: **four concurrent jobs**,
**25,000 network attempts per hour** and **100,000 per day** for the configured
provider hostname. These are fixed one-hour and 24-hour windows from the first
counted attempt, rather than calendar-hour/day resets. The larger allowances
support extended planning with several layers; they count network attempts,
not provider billing units, and the provider's own quota still applies.
Failures count too. Durable counters survive worker/browser
restarts; clock rollback cannot reset them. Completed bytes use a bounded
16 MiB in-memory cache; concurrent duplicate tiles share one GET, and cancelling
one consumer does not cancel another. Cancelling all consumers or revoking
access aborts the underlying fetch. HTTP 429 imposes a shared cooldown. No new
requests are automatically retried by the relay.

This bounds abuse; an authorized hostile page can still use its approved
allowance and read the displayed map data. BPB's local protection is not an OS
keychain and cannot hide a key from someone controlling the browser/device.
The provider receives the key and viewed tile coordinates, and its response
content and access policy must be trusted. No localhost server is installed.

The private request path is checked with `npm run verify -- private-layers` in
hidden Chrome and Firefox, using synthetic keys and HTTPS fixture providers
without CORS headers. Disposable test manifests pregrant the fixture host;
these runs do not establish native permission-prompt behavior or compatibility
with every provider's billing/referrer policies.

## Right-click layer readings

The shared location popup keeps elevation and coordinates, followed by one
label/value row for each applicable enabled overlay. Only visible overlays
(nonzero opacity, sufficient zoom and provider coverage) participate. Disabled
layers make no point requests. Changing layer settings, dismissing the popup,
selecting another point or disposing its map cancels the old transaction.
Rows reserve their possible wrapping before positioning, so loading, success
and failure do not move the forecast action. Provider details are available in
the row's tooltip and accessible reading; no extra action or disclosure is added.

- **Snow depth** identifies NOAA ArcGIS layer 3 and shows its displayed depth
  band, not an unverified conversion of `Service Pixel Value`. No estimate is
  distinct from the lowest `0–0.39 in` band. No current legend means unavailable.
- **Public lands** queries US PAD-US fee ownership and management, respecting
  selected categories, or regional Alberta ownership classes. Each provider
  has its own cooldown. Point queries honor tile rate limits even when some
  tiles loaded or a suspended query resumes. The standalone map retains
  these limits through graphics recovery. Unmapped areas
  are unknown; ownership does not establish access or camping permission.
  ParcelMap BC point details remain unavailable: the existing optional image
  transport must not be repurposed into arbitrary parcel queries.
  US requests select ownership classes with a simple filter, then apply the
  selected manager categories locally. The eight-record bound and truncated-
  response rejection remain in force; incomplete results cannot become a
  misleading “No mapped parcel” reading.
- **Strava heatmap** has no point reading and makes no request on right-click.
  Strava publishes no value behind the colors.
- **Slope angle** requests the same USGS `Slope Degrees` function used by
  USGS shading, validates 0–90 degrees, and labels it an estimate. The clicked
  point must fall inside a service coverage area even if the viewport
  overlaps that area. Both representations of the date line agree.
- **Cell coverage** gives each selected carrier its own reading under
  **4G LTE, 2021**: **Reported**, **Not reported** or **Didn’t load**. It reads the
  clicked pixel of the sharpest published tile, so it can answer where a stripe is
  too coarse to show a small patch. The request names a tile, not the point. A
  point beyond the US says **No data**.
- **Avalanche forecasts** answers from the zones already loaded, at any zoom and
  without a request. Its result is links, shown before the menu's other actions.
- **Sentinel-2** has no scalar point value; its capture details stay in Overlays.
  **SNOTEL** and **Wildfires** retain their station/incident popups.

The typed `InspectableMapLayer` contract in
[src/maps/map-layer-inspection.ts](../src/maps/map-layer-inspection.ts) requires
`applicable()` and `rightClick()`. The presentation control registers only a
document-local state reader; it does no networking. The menu selects the source
whose measured map contains the click. Every schema layer must have a query
implementation or a reason in `POINT_INSPECTION_DECISIONS`; the regression test
checks both the schema and factory. Future custom imagery sources need their own
explicit point-information decision before adding a query.

Point requests use fixed public endpoints, omit credentials/referrers, reject
redirects, enforce an eight-second deadline and a 64 KiB body limit, and retain
429 cooldowns in page memory. Replies are validated; partial parcel results do
not imply complete ownership information. Nothing is written to storage.

### Why the snow legends differ

Peakbagger's native NOAA map in the reported screenshot groups trace snow
through 2 inches, then uses 2–4, 4–8 and other breaks. This overlay uses NOAA's
separate ArcGIS Snow Analysis depth renderer, whose published legend includes
0–0.39 and 0.39–2.0 inches and different higher breaks. The palette and bins must
match the actual tiles, so copying the native map's labels would misrepresent
this overlay. See the [NOAA ArcGIS legend](https://mapservices.weather.noaa.gov/raster/rest/services/snow/NOHRSC_Snow_Analysis/MapServer/legend?f=pjson)
and [depth layer metadata](https://mapservices.weather.noaa.gov/raster/rest/services/snow/NOHRSC_Snow_Analysis/MapServer/3?f=pjson).
The legend uses 18 × 18-pixel square swatches beside each complete depth range.
Two equal-width columns become one when enlarged text needs more room. The
NOAA analysis time remains above the legend.

The [layer inspection suite](../test/dom/maps/layer-inspection.dom.mts) covers
this in Chrome and Firefox, in CI and with
`npm run verify -- dom --suite layer-inspection`. It exercises pending, success,
error, keyboard retry, layer invalidation, square swatches and single-line depth
ranges at desktop and narrow widths, both themes and enlarged text, then a
Leaflet right-click through the shipped bundle. Public provider replies and
elevation are stubbed; real extension loading and rendering
are checked separately by the browser and snow-depth verifiers.

### Verification and boundaries (November 3, 2026)

- **Fixed and verified:** strict TypeScript checks, repository ESLint, web-ext
  lint with its eight existing owned warnings, and focused regression tests.
  Hidden Chrome 156.0.8078.4 and Playwright Firefox 157.0 each passed eight
  component cases at 1280×900 and 375×900, light/dark, normal/200% text, plus
  a bundled Leaflet right-click case. Geometry checks cover pending, success,
  error and retry; the original stylesheet fails the full-width swatch assertion.
  Real-extension snow checks passed eleven cases each in Chrome 156 and Firefox
  159 at 1440×1000 and 375×1000 using Apple M3 Pro Metal/ANGLE, native and 3D.
- **Intentionally not changed:** BC parcel queries, imagery point values, and
  the existing SNOTEL/incident detail popups. The seven TypeScript source-walker checks have since migrated to shared
  discovery; build-watcher/Svelte work remains tracked in the adoption plan.
- **Not fully proven:** providers are stubbed in browser fixtures; no native
  focus/window-placement behavior or minimum-supported-browser run is claimed.
  A bounded public PAD-US query confirmed the field names and ownership data;
  the live USGS slope probe timed out and correctly remains a no-data risk.
  The full test snapshot passed 3,863/3,866 with the same two unregistered
  snow-legend fixture failures and missing script-inventory entry recorded in
  the adoption plan. The broad Chrome verifier stopped at Garmin navigation;
  the older control verifiers stopped at their iframe-theme fixture wait in
  both browsers. Those gates are not reported as green.
