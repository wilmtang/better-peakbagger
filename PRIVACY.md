# Privacy and data handling

Better Peakbagger has:

- no Better Peakbagger account;
- no analytics, telemetry, or advertising; and
- no developer-operated data server in the default extension build.

The extension uses data only for the features described here. It does not sell
data or use or transfer it for unrelated purposes or credit decisions.

Data leaves the browser only when a feature requires it:

- **Peakbagger** receives summit lookups and user-approved GPS Preview data.
- **Better Peakbagger outdoor search**, when configured in a development
  build, receives typed place names only after **Search online** is enabled.
  **Search this area** also sends the selected map bounds.
- **Open-Meteo** receives summit coordinates, elevation when available, and an
  ascent-day window or sixteen past days plus up to sixteen forecast days
  automatically when an enabled weather card approaches the viewport. If the
  user saves their own Open-Meteo API key, the same requests also carry that key
  to Open-Meteo's customer servers.
- **USDA NRCS** receives public station IDs and relative date ranges when an
  enabled nearby-snow card approaches the viewport. Station matching is local;
  no summit coordinates or GPX are sent to NRCS.
- **NOAA NOHRSC** receives viewed-area tile bounds for an enabled Snow depth
  overlay, plus credential-free reads of its public analysis time and legend.
  An explicit map right-click also sends that point when Snow depth is visible.
- **AWS Terrain Tiles** receives viewed elevation tile coordinates when slope
  shading is enabled and AWS is the slope angle source, which is the default.
  BPB computes slope in the browser. No GPX, account credentials or referrers
  accompany the requests.
- **USGS** receives viewed-area tile bounds for enabled US public lands, and for
  slope shading when you choose USGS 3DEP as the slope angle source.
  These requests omit GPX, account credentials and referrers. An explicit map
  right-click sends the selected point for applicable visible slope/land readings.
- **The US Forest Service's map tiles, hosted by Esri ArcGIS Online,** receive
  viewed tile coordinates for each selected carrier while Cell coverage is on.
  An explicit map right-click requests the tile containing that point, not its
  coordinates. No GPX, account credentials or referrers accompany the requests.
- **3D map providers** receive tile requests for the viewed area only after the
  user enables 3D.
- **Microsoft Planetary Computer** receives viewed-area bounds, a capture search
  date range, and satellite tile requests when Sentinel-2 is selected in 2D or 3D.
- **GitHub** receives only the data types the user explicitly or automatically
  backs up or opts to synchronize to their selected repository.
- **ImgBB** receives a flattened image only when the user uploads it. Copy image
  and Export image in Photo Topos send nothing to a network service.
- **AllTrails, CalTopo, Gaia GPS, and onX Backcountry** receive the saved
  Peakbagger GPX for preview or parsing only when the user clicks the matching
  **Send** button. Final Upload, Import, and Save actions remain manual.
- **Media hosts** receive ordinary browser requests when remote report media is
  displayed.
- **Custom overlay providers** receive direct metadata, tile or GeoJSON requests
  only after the user enables a source or explicitly checks its metadata. Tile coordinates reveal
  the viewed area. Requests omit cookies and referrers and use ordinary
  browser CORS for public sources. Private request parameters use BPB’s
  constrained background relay after optional provider access and bounded map
  approval. Public URL keys remain visible to the page; private values do not.

The Sun and Moon calculator is not a data-transfer feature. Its coordinate,
date, time, map bearing, and astronomical results remain in the Peakbagger tab.

## Browser permissions

| Permission | Purpose and limits |
| --- | --- |
| `storage` | Stores preferences, credentials, caches, drafts, and other extension data as detailed below. |
| `activeTab` | Temporarily accesses only the Garmin Connect or Strava activity tab where the user clicks the toolbar button. This toolbar path has no persistent provider website access; the separate Garmin API connection is optional. |
| `scripting` | Injects packaged adapters into the clicked provider tab to verify ownership and request its same-origin GPX export, into a Peakbagger tab for login and summit requests, and into Gaia, onX, AllTrails, or CalTopo after the matching **Send** click. Optional Instagram access additionally registers the confined display helper described below. It never downloads or executes remote code. |
| `tabGroups` | Groups newly opened ascent drafts under **Peak Drafts** without inspecting or reorganizing unrelated groups. |
| `alarms` | Removes expired session records every five minutes and schedules automatic backups and the 30-second trailing / 15-minute periodic climber-list sync checks when enabled. |
| `declarativeNetRequestWithHostAccess` (Chrome) or `webRequest` and `webRequestBlocking` (Firefox) | Adds the response policy that stops scripts and embedded players in saved trip reports. It acts only on Peakbagger pages and does not read page contents or record browsing. See [Trip-report reader protection](#trip-report-reader-protection). |
| Peakbagger host access | Supports GPX analysis, offline Sun and Moon planning, filters, theme, login and summit checks, draft filling, and climber-list management on Peakbagger. |
| Optional GitHub host access | Access to `github.com` and `api.github.com` is requested only when the user connects GitHub. It supports device-flow sign-in and the one repository the user grants. |
| Optional ImgBB host access | Access to `api.imgbb.com` is requested only from the photo editor when the user uploads or from Settings when the user saves an API key. It does not inspect unrelated browsing. |
| Optional custom-map provider access | `https://*/*` is declared optional to support user-selected providers. BPB requests only configured HTTPS hostnames when saving/checking a private source or approving its map access. It does not automatically gain access to all sites. The worker uses saved endpoints only and does not inject scripts or inspect provider tabs. |
| Optional Strava map tile access | Access to `content-a.strava.com` is requested only when the user clicks **Allow** for the Strava heatmap overlay. It loads heatmap images and nothing else. It gives no access to `www.strava.com`, activities or cookies, and activity capture does not use it. |
| Optional Instagram host access | Requested only by **Match Instagram posts to BPB’s theme** in Settings → Capture & reports → Trip report viewing. The browser grants `www.instagram.com`; BPB registers packaged code only for captioned post/Reel embeds, and activates it only inside BPB's own authenticated wrapper. It styles player chrome; it does not extract captions, media URLs, cookies or browsing history. Ordinary post loading does not require this permission. |
| Optional Gaia GPS host access | Access to `www.gaiagps.com` is requested only when the user clicks **Send to Gaia**. It lets the extension open Gaia's map and supply the saved GPX to Gaia's visible import preview; the extension does not click Gaia's **Save** control. |
| Optional onX host access | Access to `backcountry.onxmaps.com` is requested only when the user clicks **Send to onX**. It lets the extension open onX Backcountry's import page and supply the saved GPX to its visible preview; the extension does not click onX's **Import** control and has no access to `identity.onxmaps.com`. |
| Optional CalTopo host access | Access to `caltopo.com` is requested only when the user clicks **Send to CalTopo**. File selection sends the saved GPX to CalTopo for parsing and object review; the extension does not confirm **Import** or **Save**. |
| Optional AllTrails host access | Access to `www.alltrails.com` is requested only when the user clicks **Send to AllTrails**. It lets the extension open the custom route builder and supply the saved GPX to its visible upload preview; the extension does not click AllTrails' **Upload** control. |

Firefox's `locationInfo` declaration is a data-handling disclosure, not
permission to read device location. It covers:

- activity coordinates sent to Peakbagger for summit lookup and GPS Preview;
- summit coordinates sent to Open-Meteo for historical weather and forecasts
  when an enabled weather card approaches the viewport;
- nearby public SNOTEL station IDs sent to USDA NRCS when an enabled snow card
  approaches the viewport, with summit proximity computed locally;
- viewed-area tile coordinates sent to Mapterhorn, Maptoolkit, or a selected
  compatible map provider when 3D is used;
- the standalone map's starting view, sent to the selected map provider and
  Peakbagger after **Load map**, or as the map opens when you have already
  allowed location, and the view after **Go to my location**; a view that uses
  location centres on the device's position snapped to a cell about 11 km
  across;
- clicked-area tile coordinates sent to Mapterhorn after an explicit map
  right-click for the approximate elevation readout, plus that selected point
  sent to applicable visible snow/slope/land providers for their readings;
- a Peakbagger-stored GPS track written to the user's GitHub repository when
  the user backs up an ascent; and
- a Peakbagger-stored GPS track sent to Gaia, onX, AllTrails, or CalTopo when the user clicks that destination's **Send** button.

### Where browser data is stored

| Storage | Contents | Retention and sync |
| --- | --- | --- |
| `storage.sync` | Theme, units, chart, route/map appearance, weather models/metric/card placement, capture, editor, beta-filter, favorite-source and photo-tool appearance preferences | May sync through the browser account; included in settings files and optional GitHub settings backup. No coordinates, weather results or annotation contents. |
| `storage.local` | Device settings (map dimensions, terrain cache budget, GitHub transfer consent, experimental feature switches and whether the extension is a development install), DEM cache index, custom favorites, ignored climbers, Buddy cache/intents, GitHub token/repository, ImgBB and Open-Meteo API keys (each with a key-saved flag; Open-Meteo also the last declined-request reason), report drafts and backup/sync state | Device-local; never browser-synced. |
| `storage.sync` map overlay preferences | Raster opacity percentages, and selected public-land type and cell carrier IDs | Included in settings sync, exports and backups. Enabled layers remain in page memory. |
| `storage.local.bpbCustomMapOverlaysV1` and `bpbCustomMapOverlayPreferencesV1` | User-entered overlay definitions, public URLs/keys, attribution, appearance, saved order and opacity | Included in manual settings files and opted-in GitHub settings backups; excluded from browser sync. Manage in Settings → Map layers. Custom enablement, parsed geometry, tile bytes and probe locations are not persisted by the extension. |
| `storage.local` public snow catalog | Public SNOTEL station metadata only, with a fetch timestamp | Refreshed after seven days when next used; expired metadata can remain until replaced or extension data is cleared. No peak/location query or observations; excluded from settings exports, sync and backups. |
| `storage.session` | Capture-job metadata, generation-scoped reduced GPX payloads, prepared drafts, temporary Peakbagger helper leases, validated rate-limit cooldown, save-time backup snapshots, ascent-deletion intents/tombstones, pending GitHub device authorization, and bounded Full Screen overlay handoffs | Map handoffs expire after 30 seconds and are removed on consumption. Capture, draft, snapshot, and deletion records expire after 30 minutes. Helper leases expire; cooldown is removed at its validated retry time. Authorization is removed when it completes, fails, or expires. |
| `storage.session` (onX) | At most 64 saved-ascent source/tab/document identities, attempt cutoffs and delivery outcomes; no GPX or credentials | Automatic authority lasts at most ten seconds after permission approval. Metadata is replaced as capacity is reached or removed when the browser session ends; missing metadata never authorizes a resend. |
| CacheStorage | Bounded DEM response cache | Browser-managed and subject to eviction. |
| IndexedDB | Photo catalog, projects, original and thumbnail image blobs, upload journal, ImgBB delete URLs, and deletion tombstones | Device-local; never browser-synced. |
| IndexedDB `bpb-peak-map-live-v1` | Map bounds viewed on the standalone map, when each was checked, and the public peak IDs, names, positions and prominence Peakbagger listed there; no climber identity or climbed status | Device-local; excluded from browser sync, settings files and backups. Used for seven days; expired bounds are deleted the next time the map opens or saves a reply. Not written from a private window. Clearing extension data or uninstalling removes it. |
| IndexedDB `bpb-private-map-sources-v1` | Private map definitions/query parameters, shared request counters and 429 cooldowns | Extension-origin, device-local; never in content-script-accessible storage, sync or GitHub backups. Manual settings files include private definitions and query parameters in plain text, but never counters, cooldowns or approvals. Successfully deleting a layer deletes its private definition; budget records remain to prevent resetting quotas by deletion. Uninstalling clears the store. |
| Peakbagger `localStorage` | Page-specific filter state and the early theme mirror | Remains with the Peakbagger site data. |

## Garmin API activity inbox

Connecting Garmin requests optional access only to
`https://personal.connectapi.garmin.com/*`. Your personal API key stays in
extension-origin IndexedDB on this device. It is excluded from browser sync,
automatic backups, diagnostics and URLs. A manual settings export includes it
only when **Include saved credentials** is checked; that file is not encrypted.
Access tokens stay in worker memory and are never exported.

The popup and toolbar icon can show how many activities are waiting for peak
checks. That number is computed on this device and is never sent anywhere. Only
the **Activity count on toolbar icon** choice travels with your portable settings.

The General **Automatically detect Garmin activities** switch defaults on.
Turning it off hides the activity inbox and stops imports and queued peak checks,
preserving the key, drafts and import history. Settings keeps the Garmin
connection visible so you can **Disconnect** even while imports are off.
Disconnect removes the saved key and stops imports, keeping local drafts and
history. It also attempts to remove optional Garmin host access. Deleting local
Garmin data is a separate confirmed action. Turning imports on does not grant
Garmin access or create a connection.

Connecting or importing a validated Garmin key enables drafts on this device,
including for previously connected keys. The first peak check records your
verified Peakbagger account before downloading or processing routes; later
checks must use the same account. Checks run while the browser is running,
every four hours by default; frequency, recent
lookback (30 days by default) and full history dates are configurable. Manual
only disables automatic scans. Full history checks look for older uploads;
discovery uses activity dates and IDs, not an upload-time watermark. If Peakbagger
is unavailable or requires verification, activities remain queued locally.
Returning to a loaded, active Peakbagger tab resumes queued peak checks using
that tab's session, including in Manual only mode, subject to rate limits.
The extension does not open a tab or solve an interactive challenge automatically.

Garmin sends complete activity summaries and recordings, which can contain
health and device data. The extension immediately projects summaries to ID,
owner, activity title, activity type and dates, and decodes only route fields
from FIT. The title (up to 120 characters) names the activity in the inbox on
this device. It can contain place names or your own text; it is not sent to
Peakbagger or included in draft forms. Raw
recordings and unwanted fields remain transient in extension memory. Route
processing waits for a suitable existing Peakbagger session. Summit lookup sends
small route-corridor boxes to Peakbagger; every lookup must succeed before
matches appear. Automatic checks do not open or focus provider or Peakbagger tabs.

Pending drafts retain derived ascent values and a privacy-reduced route (up to
3,000 points) in extension-origin IndexedDB until completed or explicitly removed.
They have no automatic expiry. No raw FIT/ZIP, arbitrary source XML or fitness
measurements are persisted. Preparation is limited to 200 activities and 20 MiB;
capacity errors preserve existing items. Minimal source-ID, dismissal and
verified-save receipts remain locally to prevent duplicate proposals. They are
excluded from settings files and sync. Clearing extension data removes the inbox.

**Open selected drafts** creates a fresh 30-minute session handoff. Current
privacy settings are applied again, and Peakbagger receives newly serialized
Preview GPX. Save remains manual. An unverified previous handoff blocks automatic
replacement forms. **Disconnect** deletes the key and requests removal of optional permission while
keeping drafts and history. **Delete local Garmin data** also removes those local
records; neither action deletes Garmin activities or Peakbagger ascents.

## Activity capture

Activity capture is a short-lived, user-started transaction:

1. **Supported tab and settings:** an unsupported page is rejected without
   reading capture settings. On a recognized activity, capture stops before
   provider injection if the authoritative settings read fails. UI defaults
   never authorize capture or become an exported or remote settings backup.
2. **Ownership check:** capture stops before reading coordinates unless the
   activity page unambiguously proves that the signed-in Garmin or Strava user
   owns the activity. Profile and author identifiers are compared on the page;
   only the verdict, provider, and activity id reach the extension.
3. **Peakbagger session check:** a Peakbagger tab verifies the signed-in
   account before the provider page is asked for coordinates. The extension
   does not request cookie-reading permission or copy cookie values; the site
   handles its own signed-in session. A page freshly opened or loaded for
   capture may satisfy the check from a small allowlist of Peakbagger's global
   account-navigation links and their consistent climber ID; ambiguous evidence
   and already-loaded tabs use the live account-page check. No arbitrary page
   text or form data is copied.
4. **Provider export and local analysis:** the response is classified before
   parsing so sign-out, challenge, rate limit, changed response, invalid GPX,
   and no recorded route remain distinct. Raw provider GPX is parsed on the
   activity page. It is
   never persisted, sent to the developer, or forwarded as source XML.
5. **Summit lookup:** the Peakbagger tab makes small bounding-box requests
   derived from the track corridor. At most four Peakbagger requests are active
   across captures. A challenge or rate limit stops sibling traffic; a valid
   retry time may remain in session storage. Every required lookup must succeed
   before results appear.
6. **Prepared drafts:** derived ascent fields and a generation-scoped reduced
   track stay separately in `storage.session`, are bound to the expected tabs,
   and expire after 30 minutes.
7. **GPS Preview:** after the user selects **Open drafts**, Peakbagger receives a
   newly serialized GPX. Trackpoints and waypoints share a 3,000-point limit.
8. **Review and Save:** the extension may prepare GPS Preview, but it never
   clicks a Peakbagger Save control. Publication remains with the user.

The reduced GPX can contain:

- trackpoint latitude, longitude, optional elevation and timestamp, and segment
  boundaries;
- waypoint latitude, longitude, and name, when enabled; and
- an activity or track name only when enabled for multi-peak Trip Info.

It excludes heart rate, cadence, power, temperature, device fields,
descriptions, routes, waypoint elevation/time/symbols, and extension elements.
The Options-only **Remove GPX timestamps** preference removes recorded times
from GPX sent to Peakbagger. Turning it on also retires a capture made while it
was off: that capture is not reused, its drafts are not filled until the
activity is captured again, and a GPX file already chosen on an ascent form is
prepared again without times. A draft that was already filled before the switch
keeps the GPX it was given. Capture results offer **Include timestamps for this
capture** before opening drafts; the choice applies to all selected summits
and locks when opening starts. The next capture uses the default again.
Allowlisted timed and timeless reduced tracks remain in private session storage
under the same 30-minute expiry so this exception needs no provider re-export.
The preference syncs and transfers with settings; exceptions and GPX do not.

Derived form values such as date, ascent times, distance, gain, per-day
statistics, and nights out remain only in the prepared draft until it expires
or is discarded.

There is no capture telemetry. A disabled-by-default developer/test diagnostic
switch can print one local console record containing only allowlisted durations
and aggregate counts. It accepts and persists no provider identity, URL,
coordinates, GPX, page text, response body, cookies, or headers.

## Processing a GPX file you upload

**Attach GPX** uses Peakbagger's native Preview on the current ascent. It sends
the chosen file to Peakbagger without summit processing or the extension's
full capture privacy reduction. If track points and waypoints together exceed
Peakbagger's 3,000-point limit, the extension simplifies the track locally.
It preserves waypoints, track segment boundaries, and fields on retained
points. When **Remove GPX timestamps** is enabled,
metadata, waypoint, route, and track `<time>` elements are removed on the page
before the file can be attached or saved. **Include timestamps for this file**
restores the original timestamps for that file only; selecting another file
resets the choice. The original disk file is never modified. Other fields and
extensions in an attached file remain included. Existing-ascent edits offer
this attachment path only. Review and Save remain manual.

The optional **Process** action beside Peakbagger's GPS Track field follows the
same rules as activity capture:

- The file is parsed on the Peakbagger page. Raw XML never leaves the page, the
  original file is not changed, and Peakbagger does not receive that source file
  through the extension.
- Only allowed analysis fields reach the background worker: trackpoint
  latitude, longitude, elevation, and timestamp; waypoint coordinates and
  names; and the track name when capture settings allow it.
- Timezone lookup runs offline from the track's starting coordinate using
  packaged time zone borders.
- Peakbagger receives the same post-login summit-corridor lookups.
- Applying the result replaces the upload field with the privacy-reduced GPX
  and uses the same 30-minute expiry, exactly-once GPS Preview, and manual-Save
  rules as capture.

For multiple summits, the reduced GPX stays in private session storage until
all selected ascents are saved and checked, or the existing expiry/cleanup
rules remove it. After each manual Save, the extension reads the saved ascent,
its Trip selection when needed, and its stored GPX from Peakbagger. It checks
the complete track before preparing the next summit with the same trip ID.

The extension may also fill an empty Ascent Date on a fresh form with today's
date. That happens entirely locally.

## Peakbagger page features

### GPX Analyzer and preferences

- The GPX Analyzer fetches only the GPX linked from the current Peakbagger
  ascent and processes it locally.
- Portable preferences use `storage.sync`; map dimensions and terrain cache
  budget stay in the device settings record. Page-specific filter state and
  the early theme mirror use Peakbagger's `localStorage`.

### Send to CalTopo

- A trusted **Send to CalTopo** click on a saved ascent requests optional access
  to `https://caltopo.com/*` and sends the exact saved GPX through the worker
  to a fresh CalTopo map's file importer. This includes any locations, track
  names, waypoints, timestamps, or other metadata already in that saved file.
- Selecting the file invokes CalTopo's server-side parser. The adapter waits
  for a populated **Import Data** review; confirming **Import** and saving the
  map remain manual. It does not read credentials or unrelated CalTopo tabs.
- The GPX remains in memory and is never retained in extension storage.
  An uncertain transfer requires inspecting the destination; an explicit
  repeat opens a fresh tab rather than sending the file twice to one importer.

onX automatic work has a single ten-second cutoff after optional permission
approval. Silent authentication can finish within that attempt. Manual sign-in
uses an explicit **Continue export** action that rereads the source GPX. **Open
onX** and **Check onX** only focus the recorded destination. The extension keeps
bounded attempt metadata in private session storage so a worker restart or lost
acknowledgement cannot silently replay a possible delivery.

### Send to Gaia GPS

- The button appears only beside a valid saved-track download on a saved
  Peakbagger ascent. A trusted click requests optional Gaia host access, reads
  that exact Peakbagger GPX in the page's signed-in session, and passes it
  through the background worker to a newly opened or validated Gaia map tab.
- Gaia receives the original saved GPX, including any track, route, waypoint,
  elevation, time, and name data Peakbagger's export contains. Better
  Peakbagger does not persist that GPX, inspect Gaia credentials, or send raw
  Garmin or Strava capture GPX through this feature.
- The packaged Gaia adapter uses the visible file importer and waits for a
  non-empty import preview. It never clicks Gaia's **Save** control. If the file
  may have been supplied but the result is uncertain, the extension directs
  the user to inspect Gaia and does not offer a blind retry.

### Sun and Moon calculator

- Peak pages calculate from the already validated summit coordinate. GPX pages
  calculate from the selected route point, its valid timestamp when present,
  and otherwise only a complete saved ascent date plus an ephemeral preview
  time. A saved ascent without a GPS track calculates at its summit on the
  complete ascent date, also with an ephemeral preview time.
- Timezone lookup and astronomy run locally with packaged time zone borders and
  SunCalc code. The displayed Moon position, phase, and illuminated percentage
  use the same selected instant as the Sun position. The calculator adds no
  permission or storage key and does not persist its coordinate, date, time,
  bearing, or result. Its only request is on a saved ascent without a GPS
  track: once the extension confirms **Sun & Moon** is on, it reads the
  matching Peakbagger peak page for the summit coordinates, without a
  referrer. It reads again only after an abandoned or failed read. Nothing
  leaves Peakbagger.
- Opening or moving the calculator cannot start 3D or another provider request.
  If 3D is already open, the calculator receives only the accepted map bearing
  so its decorative compass follows the view.
- Sunrise and sunset are astronomical level-horizon events. The result does not
  model terrain obstruction, shadows, weather, smoke, or actual direct light.

### Favorites and Buddy List

- **Buddy List mode:** the extension fetches the signed-in user's own Buddy List
  when its owner-scoped cache is absent or stale, after a requested refresh or
  import, or after a native Add/Remove Buddy action. Visiting the Buddy List can
  refresh the cache from the rendered page without another request.
- The cache stores the owner's id and fetch time plus third-party climber ids
  and displayed names. Its ordinary refresh interval is seven days. A stale
  cache may remain usable after a failed refresh.
- To verify a native Buddy action after navigation, that tab briefly stores the
  target id, intended action, and timestamp in Peakbagger `sessionStorage`.
  The marker is consumed on the next supported page, ignored after five
  minutes, and never copied to extension storage, browser sync, or GitHub. The
  extension verifies the resulting Buddy List before changing custom favorites.
- **Custom mode:** up to 1,500 climber ids, names, added-at timestamps, and
  manual/Buddy provenance stay in `storage.local`. Adding an id or link in the
  list manager fetches the public climber page to verify it. Name-link cards use
  the displayed name and validated profile-link id already on the page; hovering
  performs no network request and stores no browsing history. The list is not
  browser-synced.
- A confirmed Buddy addition can add that climber to custom favorites. A Buddy
  removal changes custom favorites only when **Keep Buddy removals in sync** is
  enabled; only that preference, not the list, uses browser sync.
- Explicit Add/Remove actions in name-link cards and supported native profile
  controls fetch the authenticated profile, submit only the selected Buddy
  control with fresh form state, and read the profile again to verify the saved
  relationship. Native form state stays in memory and is never logged or stored.
  Pending intents retain only owner/target IDs, displayed name, intended action,
  operation token, tab ID and coordination status in local extension storage.
  Confirmed reconciliation removes them; uncertain writes stay protected until
  an explicit status check. A status check never repeats the server write.

### Ignored climbers and report visibility

- An explicit Ignore addition from a name-link card fetches the signed-in
  account's own Buddy List to check for conflicting membership, in either
  favorite-source mode. It updates the existing owner-scoped cache; a failed or
  mismatched response leaves the ignored list unchanged. Unignore needs no
  Buddy request. Buddy changes use Peakbagger's native profile form contract.
- Up to 1,500 climber IDs, displayed names and added dates stay in `storage.local`.
  They are a device preference across Peakbagger accounts. Adding a link or ID
  fetches the public profile to verify it; ignoring on a profile needs no extra
  lookup. Reasons, report content and browsing history are not stored in this list.
- Peak favorite filtering is a separate device-local preference. Temporary reveal
  and full-list overrides live only in the page. The feature conceals selected
  report/ascent presentations; it does not block network requests. Native pages
  and remote media may load before the local preference is applied. Concealed
  players are suspended, and iframe players can restart on reveal.
- **Sync climber lists from this device** enables two-way GitHub transfer for
  custom favorites (including imported buddies) and ignored climbers. The
  extension reads and writes `favorite-climbers.json` and `ignored-climbers.json`
  in the selected repository. New devices start with sync off. On upgrade,
  each list keeps its previous local automatic transfer choice. If only one
  list syncs, the shared switch shows a mixed state until you change it.
  Browser startup, rate-limited manager checks, local edits and periodic
  alarms can trigger sync. Manual backup and restore remain available.
- The ignored file contains its kind, schema version, export date, climber IDs,
  names and added dates. Favorites also include manual/Buddy provenance. Revisions, credentials, Buddy cache, filter/reveal state and
  account-navigation identity are excluded. Baselines, reviewed snapshots and
  interrupted-upload journals remain in local extension storage for reconciliation.
- Public repositories can expose the list. Unignore propagates to the current file
  after successful sync, but older Git commits can retain the previous entry.
  Disabling sync or disconnecting preserves local membership and pending edits;
  it does not delete the remote file or its Git history.

### Trip-report drafts and remote media

- Rich and Markdown report drafts are device-local. They are keyed to the
  climber and ascent or peak, become eligible for cleanup after 14 days, and are
  pruned toward 30 drafts during maintenance. Plain mode does not store drafts.
- A differing local draft is offered for explicit restoration; it never
  silently replaces server text. See the [trip-report editor design](docs/trip-report-editor.md#device-local-trip-report-draft-lifecycle).
- Displaying a user-provided remote image, direct video, or YouTube embed sends
  an ordinary request to that host, including the browser's IP address. Local
  image and direct-video requests use no referrer. YouTube receives only
  Peakbagger's origin as the required embedding-client identifier, not the
  ascent path or query string. Published remote media is also requested by
  readers' browsers.

## Photo topo editor and ImgBB upload (optional)

The photo editor stores the selected image, thumbnail, source metadata,
annotation project, title, caption, and retained alt text in device-local IndexedDB. Pasting into a
Rich text TR stores metadata-free pixels and a local report image reference.
Double-clicking opens a separate editable copy; **Save and return** keeps it local.
Double-clicking a published image opens that image too. The editor reuses its
local source when available; otherwise it reads the HTTPS image URL without
credentials or a referrer, subject to the host's CORS policy and bounded size
and time limits. The host receives the ordinary image request and IP address.
**Upload and replace** replaces the clicked image with the edited upload; it
does not alter the original published image.
Saving the TR uploads its remaining local images before submitting the report. Source image
bytes can contain camera metadata; they stay local and are never uploaded by
Better Peakbagger.

Remembered tool color, opacity and allowlisted appearance defaults are portable
settings included in browser sync, settings files and GitHub settings backup.
These defaults contain no annotation text, pitch content, coordinates or image
data. Canvas dimensions remain local.

Before upload, the editor creates a new JPEG or PNG containing only flattened
pixels. It excludes EXIF and other source metadata, the source file name,
project JSON, local/report identity, API key, and delete URL.

| Topic | Policy |
| --- | --- |
| Local limits | TR pasted images and flattened local report snapshots: at most 16 MiB each. Decodable images: at most 64 megapixels and 16,384 pixels per side. Source processing/storage: at most 128 MiB. Editable bundles: at most 40 MiB. The original file is never changed. |
| Copy and export | **Copy image** writes the flattened PNG to the system clipboard and **Export image** saves it through the browser's download. Neither sends anything to a network service. |
| Upload | After **Upload to ImgBB** or **Upload and insert** in the photo editor, or after the user saves a TR containing pasted local photos, ImgBB receives the flattened image, chosen upload name, the user's API key, IP address, and ordinary request metadata. ImgBB applies its own upload-byte limit. |
| API key | The saved key remains in device-local extension storage. The background worker uses it directly for user-initiated TR photo uploads and gives it only to Better Peakbagger's exact packaged photo page for a direct ImgBB upload; it is never exposed to Peakbagger, another website, GitHub, browser sync, or status UI. Settings → Report photos → Disconnect removes the saved key even with the report editor off. Earlier uploads and local projects stay; an upload already submitted may finish. |
| Catalog | Stores public URLs, source/export metadata and hashes, upload/reachability state, lineage, report references, and local asset availability because ImgBB's v1 API has no account-gallery listing operation. |
| Delete URL | Stored separately in device-local IndexedDB. It is never placed in a report or GitHub backup. Removing a local entry or report reference does not delete the remote ImgBB image. |
| Recently Deleted | Removed items can be restored locally. After 30 days their image and project assets become eligible for pruning; tombstones remain to prevent older backups from resurrecting them. |

The public image URL may be inserted into a report, where Peakbagger and report
readers request it as remote media. ImgBB governs remote retention. Because an
interrupted upload can have an unknown provider outcome, the extension does not
automatically retry and risk a duplicate upload. Clearing extension data or
uninstalling can remove the local library without deleting uploaded images.

The API key can leave local storage only through an upload to ImgBB or an
explicit manual settings export that includes saved credentials, as described
below. Uploads use the user's own key; Better Peakbagger has no ImgBB relay or
developer account.

## Summit weather

### Experimental summit cloud estimates

The **Summit Cloud Cover** switch in **Settings → General → Experimental** controls
this peak-page card.
Existing weather opt-outs carry over until the user changes this setting. When
the expanded card approaches the viewport, Open-Meteo receives public summit
coordinates and four nearby sample coordinates, the selected local day's UTC
hour window, pressure-level weather fields and one or two explicit model IDs.
Requests use model terrain elevation, omit credentials and referrers, and send
no account information, page URL, tracks or ascent details. Provider-wide model
update metadata is requested separately. Ordinary request metadata includes IP
address. Model selection is saved in extension settings; profiles stay in page
memory (six entries, five-minute freshness). Date/model changes, Refresh and
returning to an expired visible card can request data again. Collapse, disabling
the feature or page suspension cancels pending work. See
[method and limitations](docs/weather.md#summit-cloud-cover).

### Nearby snow observations

The independent **Settings → General → SNOTEL snow observations** preference controls the
Nearby snow card on recognized western-US and Alaska peak pages and the
viewport station layer on ascent, peak and Full Screen maps. Existing weather opt-outs are retained for older settings until
SNOTEL is explicitly enabled. When an enabled card approaches the viewport, the
extension obtains the public NRCS station catalog and matches up to three
stations locally within 50 km. Public catalog metadata is cached on this device
and reused for seven days. NRCS receives no summit coordinates, peak identity,
page URL, ascent/climber ID, report, GPX, or account information.

The selected station's requests contain its public station triplet, snow-depth
and snow-water-equivalent element codes, relative hourly/daily date ranges,
period convention and quality-filter options. NRCS also receives ordinary
request metadata, including the user's IP address. Requests omit credentials
and referrers. Observations and station selections stay in page memory, with
up to three station results cached for 30 minutes; they never enter sync,
exports or backups. Refresh, station changes and returning to an expired visible
card may request observations again. Disabling SNOTEL cancels pending snow
work and prevents new requests. The source link navigates to the selected
station's public NRCS report. See [Nearby snow](docs/nearby-snow.md).

### Air-quality forecast

The **Air quality** tab in Summit weather requests a five-day regional forecast
from `air-quality-api.open-meteo.com` only after that tab is selected and the
browser document is visible. Opening the page or using the weather forecast/past
tabs makes no air-quality request. Requests contain latitude/longitude, the
US AQI and PM2.5 fields, and a fixed UTC forecast window, with no credentials,
referrer, summit elevation, route, account or activity data. The provider also
receives IP address and ordinary network metadata. Switching away, hiding the
browser document, disabling weather, or leaving the page cancels pending AQI
work. A selected tab can revalidate on return; there is no background polling.
Results remain in bounded page memory for reuse for five minutes, are cleared on
location changes, and are never written to browser storage. Failed refreshes
retain the labelled loaded forecast for at most 30 minutes before revalidation.
CAMS/Open-Meteo provide regional surface model estimates, not summit observations.

### Forecast and historical weather

**Settings → General → Weather forecast and archive** controls both historical ascent
weather and peak-page forecasts. It is on by default, and the preference may
sync through the browser account and travel with settings exports or optional
GitHub settings backup. Turning it off hides both cards on open pages, cancels
pending requests, and prevents new weather requests and the archive's
Peakbagger summit lookup until enabled again. Weather requests wait for the
current setting to be read successfully.

On saved ascents, **Weather archive** waits until it is expanded and near the
viewport before reading the matching Peakbagger peak page and requesting model
estimates from Open-Meteo. Collapsing it cancels pending reads. The card starts
expanded and remembers your choice separately from the peak weather card.
This works without a GPX and for other climbers’ viewable ascents. Invalid or
incomplete dates make no weather request.
The ascent weather card remembers the last explicitly selected archive model
as a portable preference, separately from peak-page forecast/history choices.
Only a packaged model identifier is saved, not an ascent ID, date, coordinates or
weather data. An unsupported model uses Best Match for that visit without
erasing the saved preference. The card can also move between the report and
summary columns. The collapse preference, model identifier, column and placement
slot use `storage.sync` and are included in settings exports and GitHub settings
backups.
Moving the card reuses the loaded weather and sends no new request.

On peak pages, **Summit weather** reads summit coordinates and elevation
directly from the current Peakbagger page. One forecast-API request covers sixteen
completed summit-local days and up to sixteen forecast days (today plus fifteen
days), with UTC padding capped at the API's forecast horizon, when the card
approaches the viewport. Switching periods or hourly graphs makes no additional
request. Each period offers a named-model dropdown, initially GFS. The last
choice for each period and the hourly metric tab are portable settings; only
model/metric identifiers are persisted and included in settings files and backups.
Changing models or using **Refresh** makes another request unless that exact selection is cached. Returning to a visible
card after five minutes refreshes expired data unless the previous request failed.

On peak pages, right-clicking the map and choosing **Forecast and archive for
this location** requests weather for that selected latitude/longitude instead.
Opening the menu alone makes no weather request. The selected point uses its
own local date window and the provider's terrain elevation; the summit elevation
is not sent for it. Selected coordinates and weather stay only in page memory,
never settings, sync or backups. **Reset to summit** restores the loaded summit
weather, and a page reload starts at the summit again.

Open-Meteo receives the summit latitude/longitude, summit elevation when
available, date window and weather fields, IP address, and ordinary request
metadata. Ascent weather uses a three-UTC-day window covering the local ascent
date and Open-Meteo's archive Best Match by default, or an explicitly selected
model. Peak weather uses a padded UTC window covering the
sixteen completed local days and today plus fifteen forecast days, capped at the
API's available horizon, with one or two named models selected by our
GFS default or the user's per-period dropdown choices. Both periods
share one request; model IDs are sent to Open-Meteo. Opening the summit card's
**Models & source details** additionally requests public model-update metadata
from Open-Meteo. Those requests send model identifiers, IP address and ordinary
request metadata, with no coordinates, date range or page URL; results stay in
the short-lived per-page memory cache. Weather
requests omit credentials and referrers. No ascent or climber ID, summit name,
report, GPX, track times, account credentials, or page URL is sent to Open-Meteo.

**Your own Open-Meteo API key (optional).** Weather needs no key. A user with
an Open-Meteo API plan can paste its key in **Settings → General → Weather
data**. Save sends one minimal forecast request (latitude 0, longitude 0, one
variable, one day) to `customer-api.open-meteo.com` with the key to check it,
and stores the key only if Open-Meteo accepts it. The key stays in
device-local extension storage; it is never browser-synced or included in a
GitHub backup, and leaves the device in a settings file only through the
explicit **Include saved credentials** choice. While a key is saved, the
background worker — never the Peakbagger page — sends the weather, ascent
archive and air-quality requests described above to Open-Meteo's matching
`customer-` host with the key added, then hands the response to the weather
card. Coordinates, dates and fields are unchanged, and model-update metadata
keeps using the free host without the key. If Open-Meteo refuses a keyed
request, that request is repeated once on the free service. When the refusal
is about the key or plan, the worker stops using the key for that API for 30
minutes, and Settings shows which API, when, and Open-Meteo's reason (with the
key removed from it). **Remove key** deletes the key and that note.
An hourly graph cursor can follow GPX hover or selection using only timestamps
passed locally between the page's extension scripts. Cursor movement makes no
additional network request and persists no track data.
Changing models or clicking Retry makes another request. The ascent archive's
Best Match is one request and does not try other models on failure. Rate limits and network failures do
not trigger automatic retries. Results remain only in a small, short-lived
per-tab memory cache, never browser sync, backups, or persistent ascent history.

Open-Meteo supplies model estimates rather than summit observations. Its
[privacy policy](https://open-meteo.com/en/terms) governs provider logs and
retention, including API logs that may contain coordinates and are deleted
after 90 days. Free hosted API access is for non-commercial use. The card
credits Open-Meteo; underlying datasets retain their provider licences.

## Standalone peak map

This map is experimental and off by default in store installs. The **Standalone Peak Map** switch
in **Settings → General → Experimental** adds it. While it is off, the map page
only says so: it loads no map code, reads no location and contacts no provider.
Turning it off reloads any open map tab, which ends its requests.

With it on, the popup's **Open peak map** button opens or reuses an extension tab. The
bundled Wikidata catalog supplies peak locations, public metadata and links
to Peakbagger. The extension also includes a compressed worldwide GeoNames
index of outdoor places. Names, aliases, region filters and **Search this
area** bounds are matched on-device. Searching needs no connection, stores
no search history and sends no query to the data providers. Closing search
releases the index. The current query and results remain in the map tab for
**Back to results**. Coordinate and link parsing stays on-device.
Once the map loads, a settled
view at zoom 11 or higher sends the visible bounds to Peakbagger to check for
additional summit markers. The browser may attach its existing Peakbagger
session. If a direct request is challenged, the worker can use an existing
Peakbagger tab in the same window and cookie store for the same request.
The worker handles logged-in responses within the browser and uses public
marker fields. Opening Peakbagger for verification is a user action.
The bounds of those views and the public peak names, positions and prominence
Peakbagger listed in them are saved on this device and used for seven days, so
viewing the same area again needs no new request. Older entries are deleted the
next time the map opens or saves a reply. Your climbed status is not kept.
A private window saves nothing. Following a source link is ordinary browser
navigation.

The default build has no online outdoor search endpoint. In a build
configured for local service testing, **Search online** sends place names and
typed qualifiers to that build's fixed HTTPS endpoint. It sends map bounds
only after **Search this area**. Requests omit cookies, referrers and
Peakbagger identity. The browser may include its extension origin on CORS
requests. The local service does not log the origin, query or bounds.
Consent and the short result cache live in page memory and clear when
online search is turned off or the page is left. Only an online
rate-limit deadline can be shared with other map tabs for the browser session.

**Load map** starts the named starting basemap, usually Esri Topographic.
Other choices are Esri Satellite, OpenTopoMap and the
Maptoolkit Hiking map. The selected provider
receives tile coordinates for the visible area, with no cookies or referrer.
Because the request comes from the extension page, the provider also sees its
`Origin`: a fixed `chrome-extension://` ID in Chrome, or a per-install
`moz-extension://` ID in Firefox. Maptoolkit Hiking also uses Mapterhorn
for relief.
3D requires the existing **3D maps** setting and an explicit switch to 3D.
After activation, Mapterhorn receives DEM tile requests for the visible area.
The existing device cache limit applies. Both views require WebGL 2. If it is
unavailable, the bundled peak list and planning cards can still be used.

Choosing an overlay or inspecting a point uses the same public tile and point
providers as the native maps. Public lands uses USGS and Alberta coverage.
BC parcels require the same optional host access and use the bounded tile
broker. Custom layers use the existing library and per-tab approval for
private sources. Weather, Summit Cloud Cover and Nearby snow start reads when
their enabled cards are expanded and visible. Choosing location weather
uses the selected coordinates and provider-model elevation. Sun & Moon
calculates locally. Existing weather key and SNOTEL catalog policies apply.

Map center, zoom, coordinate input, selection, disclosure and results live in
the tab. Overlay opacity, land types, cell carriers and Strava sports use their existing settings. With
**Remember map layer** on, the standalone map shares your last compatible
basemap with Peakbagger’s 2D maps. If you choose a Peakbagger-only layer, the previous
compatible choice stays in this browser profile for the standalone map.
The standalone map still waits for **Load map** before loading imagery, unless
you have already allowed location (see below).
A side-panel width you choose stays in this
device's local settings record and is never synced or exported.
Before you choose a place, the map may start near a summit picked from your
device's time zone, and otherwise starts at Mount Rainier. The browser reports
the time zone locally; it is looked up in a table bundled with the extension and
is not stored or sent.

The map reads the device location when you click **Use my location** on the
start card or **Go to my location** on the loaded map, once per click, and only
to choose where the map starts or to centre it. Your browser asks for permission
unless you have already allowed it. Once you have allowed it, opening the map
also reads the location once and loads the map there without waiting for **Load
map**. If no position is found, the map loads at its usual start instead. A
background tab waits until you show it. The browser determines the position
itself, which may involve its own location service. The page immediately snaps the position to the
centre of a cell about 11 km across and discards everything else (accuracy,
altitude, heading, speed and time). The cell is not stored, shown or sent on its
own. Once the map loads, the starting view, whichever start it came from, reaches
the tile provider and Peakbagger like any other view; a location start places
you only within that cell. **Go to my location** centres the loaded map on the
cell, with no marker, and the view it shows reaches the tile provider and
Peakbagger the same way. A position that arrives after **Load map** (for the
start card or an opening map), after you choose another start, place or summit, after you move or
inspect the map, or after the map closes or you leave the page is discarded. To make the map wait for **Load map** again, revoke the permission in your browser's
location permissions. Chrome lists the extension by name under Settings →
Privacy and security → Site settings → Location. In Firefox, open the
permissions icon in the map tab's address bar and remove **Access your
location**, or use Settings → Privacy and security → Permissions → Location,
which lists the extension by its `moz-extension://` address.

## Optional map overlays and 3D terrain

Public custom raster, MVT and GeoJSON overlays use the user's public HTTPS endpoints
directly from the active 2D page or packaged 3D frame. Metadata can discover tile
hosts, but an additional host requires explicit review in the editor. The source
must allow the actual renderer's origin through CORS. **Check source** in Settings
reads metadata without a map location. Tile coverage is checked only by enabling
the source on a map. Missing tiles may request up to two coarser parents.
Downloaded bytes and validated geometry remain in bounded memory caches, cleared
on renderer teardown. Browser HTTP caching remains subject to provider headers.
Adding/editing sources happens in Settings; the map menu link opens that fixed
section only after trusted user activation. Full Screen handoffs carry typed
source IDs/revisions and opacity only, alongside the existing overlay state;
they contain no custom source URLs, URL keys or feature data.

Right-clicking a native or 3D map opens a location readout with coordinates and
an approximate elevation. That explicit gesture requests public Mapterhorn DEM
tiles for the clicked area, even with weather and 3D disabled. Requests contain
only tile coordinates, IP address and ordinary network metadata, omit credentials
and referrers, and have an eight-second total deadline. Missing detail levels
may request up to five tiles. Four decoded tiles and a bounded set of absent
tile keys remain in page memory only; there is no extension-managed persistent
cache for these lookups. Closing the menu, selecting another point or leaving
the page cancels the lookup. Browser HTTP caching may retain tile responses.
The separate forecast action, when the peak weather card is enabled, retains
the Open-Meteo behavior described above; opening the location menu itself makes
no weather request.

On peak pages, **Go to coordinates** reads the typed coordinate or pasted map
link on the page itself; the text is never sent, logged or stored. Pressing Go
moves the map and may open the same location readout for that point, which then
makes the same Mapterhorn elevation and applicable layer requests as a
right-click there, under the same limits. The pin lasts only while the page is
open.

The compact Layers menu offers independent overlays in native and supported 3D
maps. Opening it or reading the slope accuracy notes makes no provider request.
Enabling slope sends the viewed area to the one source chosen in Settings, at
supported zooms: tile coordinates to AWS Terrain Tiles, or tile bounds to USGS
3DEP. The source not chosen receives nothing for shading. Changing the source
updates open maps. For AWS, BPB computes shading locally without a separate
server or persistent tile store. The choice stays on this device: it is not
synced, exported or backed up.
The US public lands layer sends tile bounds to USGS PAD-US. All omit credentials and referrers.
The public-land overlay also uses ParcelMap BC and a regional Alberta government
parcel service when the viewed tiles intersect their coverage. BC requires the
optional `maps.gov.bc.ca` permission, requested only through the explicit
**Allow** action. Its images pass through a bounded extension-worker broker;
if the browser requires activation from extension UI, Allow opens a packaged
permission page whose second explicit click requests access. That page carries
only the source tab ID, transiently, so a grant can refresh the same map.
Page messages contain tile coordinates and allowlisted land-type IDs, never an arbitrary URL. Alberta requests
include tile bounds and only parcel geometry, object IDs and ownership classes,
never owner names or addresses. Neither service receives account credentials,
GPX or route data. Canadian coverage is partial; clear areas mean unknown.
These requests contain no GPX, route, Peakbagger identity or account data.

The **Strava heatmap** overlay is different: it uses your Strava sign-in. It is
experimental and off by default in store installs. After you turn on **Strava
Heatmap** in **Settings → General → Experimental** and the overlay on a map, it
still sends nothing until you allow access to `content-a.strava.com`. While it is
visible, the extension worker requests heatmap tiles for the area you view and
the sports you picked, and the browser attaches your Strava cookies. Strava can therefore link that area and your IP address to your Strava
account. The extension never reads, copies or stores those cookies, and sends no
referrer, GPX, route or Peakbagger identity. Page messages carry tile
coordinates and a listed sport, never an address. Loaded images stay in the
page's memory until it closes; the extension does not save them. If Strava asks it to slow down, the time it may resume
is kept until the browser closes. The overlay is refused in private windows, so
it cannot tie private browsing to your account. To stop it, turn the overlay off.
Turning the experimental switch off also gives the permission back.

Opacity, public-land type, cell carrier and Strava sport preferences use browser sync and are included in
settings files and GitHub settings backups; they contain no map location.
Enabled selections remain in page memory, except an explicit native Full Screen
action: a one-use, destination- and tab-bound session handoff lasts 30 seconds
and contains only validated layer state and a Sentinel pass identity.

The **Snow depth** overlay sends the viewed tile bounds to NOAA's public
`mapservices.weather.noaa.gov` snow-analysis service only when enabled and
zoomed into its coverage. It also reads the public analysis valid time and
legend without sending a viewport for those metadata requests. Requests use
HTTPS, omit credentials and referrers, and reject redirects. No GPX, route,
Peakbagger identity or account credentials are sent. Metadata and decoded
images remain in page memory; browser-managed HTTP caching may retain public
images. Turning it off cancels pending requests. Opacity follows the existing
synced overlay preferences; enablement is temporary map state. See
[Snow depth](docs/map-layers.md#snow-depth) for coverage and freshness limits.

The **Cell coverage** overlay requests map tiles for the viewed area from
`tiles.arcgis.com`, one set for each selected carrier, only when enabled and zoomed
into its coverage. The requests reveal the viewed area and which carriers are
selected. They omit credentials and referrers, reject redirects, and carry no GPX,
route or Peakbagger identity; the browser's `Origin` is visible. A map right-click
requests the one tile containing the point for each selected carrier, never the
point itself. Decoded coverage stays in page memory; browser-managed HTTP caching
may retain public tiles. Turning the overlay off cancels pending requests. Turning
off **Cell Coverage** in Settings → General → Experimental stops these requests on
every map.

An explicit map right-click additionally sends the selected latitude/longitude
only to the services for applicable visible overlays: NOAA for modeled snow
depth, USGS for slope or US fee ownership, and the regional Alberta service for
ownership class. BC parcel point inspection is unavailable. These bounded,
credential-free queries request no parcel owner names or addresses. Their
readings and cooldowns stay in page memory; dismissal and changed layer settings
cancel pending requests. Opening the location menu makes no weather request.

The SNOTEL layer filters the public national catalog locally for the active
viewport. NRCS receives no viewport bounds. More than 50 visible stations asks
the user to zoom in. Only bounded public metadata reaches the renderer; nearby
card actions retain their existing 50 km membership checks.


The **Sentinel-2** layer is also available in the native 2D map.
Selecting it requests the visible map bounds and the last 30 days of capture
metadata from Microsoft Planetary Computer, then natural-color Sentinel-2 tiles
for a selected satellite pass. Map movements repeat that bounded search. The
capture picker can select another pass within that window. No route, GPX,
Peakbagger identity, or account credentials are sent. Catalog results remain in
memory; the extension does not persist satellite imagery or capture metadata.
Browser-managed HTTP caching may retain tiles. Turning the overlay off cancels catalog
requests and removes the extension-owned imagery. Map coverage estimates how
much of the visible map falls within the satellite images. Clouds or gaps may
still obscure covered areas. Cloud cover describes the full satellite images
and can differ from the area shown.

For the vector basemap, deselection or 3D finishing loading removes provider
sources and aborts in-flight requests. Initialized renderer/worker setup and its validated style
may stay in memory for up to 60 seconds per provider for faster reselection;
reactivation requires a fresh one-use capability. Unloading or navigating away
discards that setup. Parked renderers cannot initiate provider requests.
In 2D, rendered cartography is transferred in memory from the extension frame
to the page with its camera coordinates so zoom animations stay aligned.
These pixel buffers contain no native routes, markers, GPX or account data;
they are not persisted or sent elsewhere. Opening 3D lends a copy to the terrain
frame, which shows it until its own tiles arrive and then discards it. The last
displayed buffer stays in memory, hidden, while 3D is open so returning to 2D is
immediate, and is cleared on deselection or when the camera moved off it. At most one image capture is in flight.

**Maptoolkit Hiking** is an optional basemap in both 2D and 3D.
If **Remember map layer** is on when you choose Maptoolkit on a Peakbagger 2D
map or the standalone peak map, the extension remembers a successful choice in this browser profile.
Opening or refreshing a compatible Peakbagger map then loads Maptoolkit automatically,
including on peak pages, ascents and Full Screen maps. This includes
Maptoolkit choices made in earlier versions. The extension keeps the time
of the latest basemap choice or memory toggle in private browser session
storage so delayed loads cannot override a newer choice.
This preference stays out of sync and settings backups. Select a native
basemap or turn off **Remember map layer** to stop automatic loading.

Selecting or restoring Maptoolkit sends
direct style, vector/raster tile, glyph and sprite requests to
`styles.maptoolkit.org`, `tiles.maptoolkit.org`, `fonts.maptoolkit.org` and
`icons.maptoolkit.org`. Its elevation shading also requests tiles from
`tiles.mapterhorn.com`, even in 2D. Those services receive the viewed area, IP
address and normal request metadata, with cookies and referrers omitted.
Routes, GPX and Peakbagger identity are not sent to Maptoolkit. The logo is
packaged locally. Normal browser caching applies; the extension keeps no
offline Maptoolkit archive or durable tile cache. See the provider's
[privacy policy](https://www.maptoolkit.org/privacy) and
[Community Terms](https://www.maptoolkit.org/tos).

3D is off by default. The first click shows a provider and privacy confirmation;
declining keeps it off.

After confirmation:

- Mapterhorn receives DEM tile requests for the route, summit area, and later
  map movements.
- Hovering or focusing the enabled 3D button may pre-request Mapterhorn tiles
  for that view. This requires that interaction and never happens merely because
  the page loaded.
- In 3D, Maptoolkit receives requests only when Maptoolkit Hiking is selected.
- A compatible selected Peakbagger map layer may request raster tiles from its
  existing provider for the 3D camera's view. Layers the extension knows
  (Esri, OpenTopoMap, CalTopo, USFS, MyTopo and OpenStreetMap) are fetched
  without cookies or a referrer; each provider still sees the extension's
  `Origin`. An uncatalogued national layer uses the browser's normal image
  request.

Tile requests reveal the viewed area and the user's IP address to the provider.
Page messages alone cannot start them: extension code must observe a real
pointer or keyboard action and obtain a short-lived, one-use authorization.
Missing, expired, reused, mismatched, or disabled authorizations start no
renderer or prefetch.

The renderer receives coordinate segments or a summit focus and a bounded map
layer descriptor. It does not receive source GPX, track timestamps, elevation samples,
activity metadata, or Peakbagger identity. DEM responses may be reused from a
bounded local cache. Returning to 2D stops tile activity; the renderer may stay
parked and idle for a few minutes before release, and the cache is not cleared.

### Avalanche forecast overlay

**Avalanche forecasts** is off by default. Turning it on requests every current
forecast zone directly from Avalanche Canada at `api.avalanche.ca` and
Avalanche.org at `api.avalanche.org`. The same four requests are made wherever the
map is, so they do not reveal the viewed area, peak or route. Both receive the IP
address and ordinary network metadata; requests omit credentials and referrers.
Enabled, visible maps refresh every 30 minutes, shortly after a forecast ends, and five
minutes after a failed request. If Canada's three replies disagree, they are requested
once more.
Switching between 2D and 3D requests nothing. Turning the layer off or leaving the
page cancels unfinished requests. Results stay in page memory, apart from the
browser's normal HTTP cache.

Right-clicking the map reads those results and sends nothing. Opening a forecast
link visits that website. If Canadian forecasts could not be loaded, the fallback
link to Avalanche Canada's map includes the clicked coordinates. From **Overlays**, it
includes the summit's, or the map center's on a map without one.

The layer rates the mountain itself. A Peak page already states its coordinates. On an
ascent page or a native Full Screen map, turning the layer on reads the matching
Peakbagger peak page once, or again after a failed or interrupted read, without a
referrer. A single-ascent map first reads that ascent's page to find the peak. The
summit's position is not sent anywhere unless you open that link.

### Reported wildfire overlay

**Wildfires** is off in unrelated map sessions. Turning it on requests current
US incident locations and available perimeters directly from NIFC/WFIGS at
`services3.arcgis.com`. Opening Overlays alone makes no fire request. Requests
contain the viewed geographic bounds, fixed wildfire-only filters, selected public
fields and pagination parameters. The provider receives IP address and ordinary
network metadata; requests omit credentials and referrers and send no GPX, route,
account, ascent date or activity data. The active renderer owns its requests;
turning the layer off, switching renderers, hiding the document or leaving the
page cancels work. Settled pans debounce for 300 ms. Visible enabled maps refresh
approximately every five minutes, with bounded pages, response bytes, vertices
and deadlines. Rate limits are retained across renderer switches and Full Screen.
Results stay in page memory only. Each complete component can display independently;
failed refreshes retain dated complete components for at most 30 minutes. An empty
successful response is different from unavailable or incomplete reports. Incident
updates, perimeter observations and perimeter edits keep separate source dates.
Full Screen handoffs carry selection and cooldown only; they refetch fire data.
This is current reporting even on old ascent pages, and does not establish closures,
evacuation boundaries or route access. Canada, smoke and satellite hotspots are not
part of this overlay. US state/DC outlines determine eligibility, with source
completeness and mapping delays still applying within them.

## GitHub connection and backup (optional)

GitHub is disconnected by default. Connecting requires the user to grant host
access, authorize the extension, and select one repository. Ascent and TR backup
is off by default; enabling it also enables backup after each save. Automatic
settings and photo backups and two-way climber-list sync start off on new devices.
Each requires device-local opt-in; upgrading an existing local connection
preserves its previous choices. Settings imports cannot enable transfers. Backup
never blocks or changes Peakbagger Save.

### What a backup contains

| Backup | Included | Excluded |
| --- | --- | --- |
| Ascent and TR | User-entered ascent fields, Markdown trip report, and Peakbagger's stored, user-approved GPS track | Raw Garmin or Strava GPX |
| `settings.json` | Validated portable settings, custom map sources/opacity (including public URL keys), export time, schema version, and extension version | Saved ImgBB/Open-Meteo/Garmin/GitHub credentials, repository choice, favorites, drafts, caches, ascents, activity, and GPS data |
| `favorite-climbers.json` | Custom climber ids, displayed names, added-at timestamps, provenance, and export time | Buddy cache and credentials |
| `ignored-climbers.json` | Ignored climber IDs, names, added dates, and file kind/schema/export date | Buddy cache, filter state and credentials |
| `photo-library.json` | Catalog metadata, public URLs, sanitized source file name, hashes/dimensions, title/caption/alt state, lineage, report references, annotation projects, tombstones, and version/export metadata | Image bytes, ImgBB key and delete URLs, upload journal, transient editor state, and GitHub credentials |

### When a backup happens

- **Ascents and TRs:** after **Back up ascent and TR**, **Back up all ascents and TRs**, or a
  confirmed **Refresh all**; or after each save when ascent and TR backup is
  enabled. Profile runs read each owned ascent from Peakbagger and send one at a
  time. Existing repository folders act as resume checkpoints.
- **Settings** can be backed up explicitly or automatically after a change.
- **Climber lists** can be backed up explicitly. Enabling sync also downloads
  remote additions and removals and merges them with local edits. Only Buddies
  saved to custom favorites are included. The native Buddy List stays on Peakbagger.
- **Photo metadata:** after an explicit backup, or after a catalog change when
  its separate device-local automatic toggle is enabled (off on new devices).
- **Recovery checks:** periodic worker alarms retry pending settings, climber lists,
  and photo metadata, including changes missed while a page or worker was closed.
- **Restore:** always requires an explicit Settings action and confirmation.
  Photo restore previews changes/conflicts and restores metadata and annotations
  only, not pixels, thumbnails, or ImgBB deletion capability.

Backups go only to the selected repository. Ascents use named mountain folders
plus a small repository marker; other data uses the fixed root files above. A
populated repository is inspected and requires confirmation before selection,
and unrelated files are preserved. Settings backups and manual climber list
backups require review before replacing a first-seen or changed remote file.
Approval applies only to the reviewed snapshots and connection. Invalid
remote files are never replaced.
Automatic ascent and TR backup never changes these root recovery files.

### Deletion, ownership, and authorization

- If **Remove ascent and TR backup files after I delete an ascent** is separately enabled,
  the extension first verifies the ascent is absent from the authenticated,
  complete My Ascents list. It then removes only Better Peakbagger's
  `report.md`, `ascent.json`, and `track.gpx` from the current branch. User files
  and Git history remain. Failed or unconfirmed deletion does not change GitHub.
- Ascent and TR backup appears only for ascents owned by the signed-in climber.
  Full-profile actions also verify the user's My Ascents identity and edit
  access for every parsed row, failing closed otherwise.
- GitHub sign-in uses device flow with a public client id and no client secret.
  Repository scope is selected on GitHub. The token is kept in
  `storage.local`, held by the background worker, never browser-synced, and
  never exposed to a web page. Disconnecting removes the local connection;
  uninstalling the Better Peakbagger GitHub app revokes its GitHub-side access.

## Manual settings files

The user can export and import settings without GitHub:

- **Export settings** downloads an unencrypted JSON file only after a click. By
  default it contains validated portable settings and custom map sources, with
  public URLs, private provider definitions and private request parameters,
  including map API keys. Saved ImgBB/Open-Meteo/Garmin/GitHub
  credentials remain opt-in. Device
  dimensions, cache budget and automatic-transfer consent are excluded.
- **Include saved credentials** adds the saved ImgBB, Open-Meteo and Garmin API keys and,
  when connected, the GitHub token and selected repository in plain text.
  The Settings page warns the user to keep the file private and resets the checkbox after each export.
- Import validates the file and requires confirmation before replacing
  portable settings, included custom sources, included API keys, or an included GitHub connection.
  Device settings remain unchanged even when importing an older settings file.
  Private map definitions are restored to extension-origin IndexedDB, not
  content-script-accessible storage. Restored layers stay off and need provider
  permission plus fresh map approval. Request budgets and approvals never travel
  in a file; existing destination provider counters remain in force.
- Before accepting imported GitHub credentials, the extension requests host
  access if needed and verifies the token, account, repository grant,
  writability, branch, and backup-path safety with GitHub.
- A file without credential fields leaves those destination credentials
  unchanged. Explicit null API keys remove those keys. A Garmin key requires
  Garmin host access and validation, and enables drafts on the destination
  device. It does not copy the source device's Peakbagger account binding.
  Access tokens and inbox data are excluded. The extension never uploads the
  settings file.

## Manual climber-list files

Climber lists offers separate JSON export/import for custom favorites and ignored
climbers. Files contain only the list kind/schema/export date and climber IDs,
names, added dates and favorite source where applicable. Import requires a
replacement preview and confirmation, preserves membership rules, and requires
renewed review after concurrent local edits. It does not change Peakbagger Buddy
membership. No GitHub connection is needed; already-enabled automatic list
backup or sync may later transfer the imported change.

## Third-party services

| Service | When it receives data |
| --- | --- |
| Peakbagger | Summit-corridor lookup and user-approved GPS Preview; normal operation of Peakbagger page features. |
| Better Peakbagger outdoor search | In builds configured for local service testing, the fixed search endpoint receives typed names and qualifiers after **Search online** and viewport bounds only after **Search this area**. No cookies or referrer. GeoNames data is served from an index, without sending queries to GeoNames. |
| Open-Meteo | Summit coordinates, elevation when available, weather fields and an ascent-day window or sixteen past days plus up to sixteen forecast days when an enabled card approaches the viewport; selecting a map location requests that point without summit elevation. Model selection, Retry, Refresh or an automatic expired-data refresh may request data again. No cookies or referrer; the user's own API key only when one is saved. |
| USDA NRCS | Public SNOTEL station catalog, then selected public station IDs, relative date ranges, snow fields, period convention and quality-filter options when the enabled snow card approaches the viewport, changes stations, refreshes or returns with expired data. Local proximity matching sends no summit coordinates; no credentials or referrer. |
| Mapterhorn | DEM tiles after 3D activation, including an interaction-triggered pre-request when 3D is enabled; elevation shading when Maptoolkit Hiking is selected in 2D; or a bounded elevation lookup after an explicit map right-click, independently of 3D/weather settings. No credentials or referrer. |
| Selected map provider | Selected compatible raster-provider tiles in 3D. |
| OpenTopoMap | Viewed-area tiles only while OpenTopoMap is selected on the standalone map or in 3D. No cookies or referrer; the extension's `Origin` is visible. |
| Maptoolkit | Style, vector/raster tile, glyph and sprite requests when Maptoolkit Hiking is selected or restored in 2D or 3D. No cookies, referrers, source GPX or Peakbagger identity. |
| NOAA NOHRSC | Viewed-area snow tiles when enabled, public analysis time and legend; an explicitly right-clicked point for visible snow-depth readings. No credentials or referrers. |
| AWS Terrain Tiles | Viewed-area elevation tile coordinates when slope shading is enabled with AWS as its source (the default). No credentials or referrers. |
| US Forest Service cell coverage tiles (Esri ArcGIS Online) | Viewed-area tile coordinates for each selected carrier while Cell coverage is enabled; also the tile containing an explicitly right-clicked point. No credentials or referrers; `Origin` is visible. |
| USGS 3DEP / PAD-US | Viewed-area tile bounds for enabled US public lands, and for slope shading when USGS 3DEP is its chosen source; also an explicitly right-clicked point for visible slope/land readings. No credentials or referrers. |
| ParcelMap BC / Alberta Environment and Protected Areas | Viewed-area tile bounds when public lands is enabled in supported Canadian areas. BC images require explicit optional host access and pass transiently through the extension worker. Alberta returns only geometry, object IDs and ownership classes; explicit right-click point queries request ownership class only. No credentials or referrers; no extension-managed persistent parcel cache. |
| Strava | Viewed-area heatmap tile coordinates and picked sports while Strava heatmap is on and the user has allowed access. The browser includes the user's Strava cookies, so Strava can link the area to the account. No referrer; not used in private windows. Activity capture is separate and runs on the Strava page. |
| Microsoft Planetary Computer | Viewed-area bounds and date range for capture search, and satellite tiles, only while Sentinel-2 is selected in 2D or 3D. |
| ImgBB | A user-initiated flattened image upload and later requests for its public URL. |
| AllTrails, CalTopo, Gaia GPS, and onX Backcountry | The saved Peakbagger GPX after the matching **Send** click, including CalTopo's server-side parsing; review and final Upload, Import, and Save actions remain manual. |
| YouTube or a user-provided media host | Remote report media requested by the editor, preview, published report, or report reader. |
| Instagram | One post after **Load post**, or visible posts after this device opts into automatic loading. BPB makes no metadata, thumbnail, caption or player request before activation. Images, video or stylesheets a report loads directly from Instagram are requested when the report opens. The isolated provider page may use Instagram cookies subject to browser restrictions; its privacy policy applies. |
| GitHub | User-triggered backups, automatic ascent backups when enabled, and device-opted-in settings/photo metadata backups and two-way climber-list sync, all to the selected repository; validation reads for an imported connection; explicit restores. |
| Windy, Copernicus Browser, and AirNow | Only when the user follows the corresponding summit link. |
| CascadeClimbers | Only when the user follows its search link on a peak page. The link includes the peak's name, or its parent mountain's for a subpeak. |
| Avalanche forecast and backcountry conditions sites | Only when the user opens a planning link. Canada links include the summit coordinates; EAWS map links include a small area around the summit. Other configured destinations are gateways without coordinates. |

Avalanche links are resolved from the peak's displayed coordinates and Nation
row using a packaged source registry. The extension does not fetch forecasts,
prefetch these destinations, embed their pages, or request geolocation. Links
use `noopener noreferrer` and send no peak ID, climber identity, ascent date, or
GPX. Opening a link reveals its URL parameters to the destination; that site's
own data handling applies to subsequent browsing. Country routing helps find
regional bulletins and does not establish forecast coverage or avalanche danger
at the summit or on a route.

All extension code and libraries are packaged locally. YouTube and Instagram
players are remote page content in separate frames; neither is loaded as
extension code or given extension privileges.


## Trip-report reader protection

On saved-ascent pages, BPB adds a restrictive response policy
and rebuilds recognized report cells from safe markup. Chrome uses static network
rules; Firefox uses a response-header listener scoped to Peakbagger documents.
The listener inspects URL/type and response headers only, never response bodies
or cookies. Website policies remain in effect. Cloudflare challenge responses are
excluded so ordinary site validation can run. Known native map frames remain
available. This client-side protection does not change stored reports or protect
people who do not run BPB. Instagram players and scripts embedded in a saved
ascent's report are blocked by the same policy. An image, video or stylesheet
that a report loads directly from Instagram's servers is not blocked: like any
other image host, Instagram can then receive your IP address and ordinary browser
request details when you open the report, along with its own cookies if your
browser allows third-party cookies. BPB does not block Instagram content on other
Peakbagger pages.

Instagram authoring stores a canonical ordinary post link. Pasting Instagram's
embed code extracts only that link; supplied HTML and scripts are discarded.
**Load Instagram posts automatically** defaults off and stays in this device's
local settings, outside browser sync and settings backups. Turning it off
unloads existing players. A manual load applies to one post instance for the
current visit; leaving or hiding the surface unloads it.

A one-use loading grant contains the canonical post URL and source tab/document
identity in extension session storage. It expires after 60 seconds; unused,
expired records are removed on the next grant/claim or tab cleanup, and all
session records disappear when the browser session ends. It is consumed by the
packaged wrapper, invalidated on navigation/tab closure, and never sent to
Instagram. The provider receives its post URL through a no-referrer sandbox
that permits scripts and retains only Instagram's own origin, so its video
loader can make same-origin requests. It remains cross-origin from the packaged
wrapper and Peakbagger, without access to the Peakbagger document,
extension APIs, forms or top-level navigation. Links you click inside the
player open in an ordinary new tab. BPB performs no oEmbed API
lookup, proxying or provider-content scraping. Loading a post never unlocks
Instagram players or scripts embedded in the report itself. Protection does not
cover readers without BPB or a pre-existing hostile service worker synthesizing
documents outside the network stack.

After loading, Instagram's captioned player displays the author's caption inside
the sandbox. BPB does not read, extract or store that text. A bounded numeric
height measurement crosses from the actual provider frame to the packaged
wrapper, then to the report surface; it determines one initial layout expansion.
The optional display helper additionally sends a content-free readiness signal
to the wrapper.
Provider markup, styles and later resize messages are not applied to the report.

**Instagram theme** is a separate optional browser permission, not
automatic-loading consent. After granting it, reload an open post to apply the
helper. It matches the post's chrome to BPB's theme without filtering photos or
video. Carousel navigation is left entirely to Instagram.
The isolated helper remains inactive on standalone Instagram pages and embeds
outside BPB's own packaged parent. Only an authenticated light/dark/enabled
configuration and a readiness signal cross that boundary; provider content is
not sent to the worker or report. Removing access unregisters the helper and
restores native presentation in open BPB embeds. Permission state is owned by
the browser and is not copied into settings backups or browser sync.

## Private map request boundary

The overlay editor recognizes URL hints locally. It contacts a source document
only after Check source or an automatic Save; typing/pasting does not send a
request. Discovery reads the supplied URL without searching for other endpoints
or crawling tiles. The same bounded source-field reader serves public CORS
checks and Settings-only private checks. Private metadata, parameters and signed
URLs remain inside extension surfaces during detection. Additional tile hosts
still require review; detection cannot approve a map's private request allowance.

Adding private query parameters moves that source’s GET requests into BPB’s
background worker. The full definition and values stay in extension-origin
IndexedDB. Public records and MAIN-world messages contain only opaque
layer/revision/resource descriptors; they contain no actual provider URL or key.
Settings-only editor replies can edit private values; an editor embedded by
Peakbagger cannot. Values are masked in the form, not encrypted against someone
controlling the browser/device. Manual settings exports include these values
and private URLs by default in an unencrypted JSON file. Automatic GitHub backups
exclude them; restoring those descriptors or older files requires reconnecting
locally. Current manual files restore validated definitions without copying any
approval, cooldown or request budget.

Map requests need explicit approval in a full BPB page, bound to a tab, layer
revision and navigation lifetime: 20,000 attempts for 8 hours. Native MasterMap
children and the authenticated 3D frame in that tab share it. Navigation/reload,
tab closure, definition changes, permission removal and worker restart end
approval. Only the active tab can request new data. Shared durable limits are
four jobs, 25,000 attempts per hour and 100,000 per day per configured provider
hostname. Failures count; clock rollback cannot reset counters. An authorized
hostile page can consume its approved allowance: this bounds spending, not
all quota risk. No generic URL/header/method fetch endpoint exists.

The worker constructs URLs from saved definitions and validated resource kinds
and integer tile coordinates. It rejects redirects, omits cookies/referrers,
and attaches query values only to the original input origin. Other TileJSON
hosts require review/permission and never inherit those parameters. Metadata
responses expose validated source fields only; signed tile URLs stay private.
Per-format byte limits remain; a 16 MiB worker cache and shared duplicate GETs
reduce spending. Cancelling all consumers or revoking access aborts transports.
HTTP 429 applies a shared cooldown. No automatic network retry is added.

The configured provider receives the key, network metadata and viewed tile
coordinates. Its returned map content and access policy must be trusted. No
localhost server or remote proxy service is installed. Browser permission
warnings cover a hostname; BPB further confines each GET to saved HTTPS origins
and resource paths. See [map layers](docs/map-layers.md#private-request-parameters).

Removing parameter rows does not declassify an existing private layer or its
signed metadata URLs. A public version must be added as a separate public
definition after reviewing the URL; deleted private definitions are removed
from the private store on successful deletion.
