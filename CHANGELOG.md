# Changelog

## Unreleased

- **A plainer look that belongs on Peakbagger.** Settings, the popup, Photo Topos,
  cards, maps and the filter bar now use Peakbagger's maroon titles, navy links,
  ruled rows and page font. Each checkbox in Settings sits beside its own name.
- **A smaller, clearer Sun & Moon card.** Sunrise and sunset stand out on one line
  that also shows daylight and the time you pick. The card takes about half the
  height, fits itself to narrow columns, and no longer lists the next moonrise.
- **More room in Photo Topos.** The editor fills the window. Title, caption and
  file options sit beside the photo, and undo and the finish buttons stay in the
  header. Choose **Fit** from the zoom menu or press `0`.
- **Copy a climber's name.** Hover over a climber and select the copy button beside
  their name. "Longlastname, Morgan" copies as "Morgan Longlastname". Pressing on
  the name keeps the card open so you can select it by hand. A card no longer stays
  open after a quick move from the name onto it and away.
- **See which favorites are still buddies.** In **Climber lists**, **Buddies** now
  counts the people in your Buddy List today. **Not buddies now** lists favorites
  you added from it who have since left; keep or remove them one at a time, or
  remove them all with Undo. **Sync buddies** loads your Buddy List on demand and
  adds anyone missing. Adding or mirroring buddies no longer adds you to
  your own favorites, so with a custom list, add yourself to see your ascents
  under Favorites.
- **Find and arrange map overlays.** Search the **Overlays** menu by name or by
  what a layer shows, such as "BLM". Choose **Edit** to drag layers, or move them
  with the keyboard; higher layers draw on top in 2D, 3D and on the standalone
  map, and your order is kept. Custom layers can now sit among the built-in ones.
  Turning a layer on no longer opens its settings; use the arrow beside it.
- **See avalanche forecast zones on the map.** Turn on **Overlays → Avalanche
  forecasts** in Canada or the US. Zones use the standard danger colors in 2D, 3D
  and on the standalone map, and right-clicking inside one links straight to its
  forecast.
- **See cell coverage on the map (experimental).** Turn on **Overlays → Cell coverage** in the US to
  see where AT&T, T-Mobile and Verizon reported 4G LTE in 2021. Show one carrier or
  several; stripes mark places more than one covers. Right-click for each carrier's
  answer at a point. These are carrier estimates for outdoors, so real signal may differ.
  To hide the layer, turn off **Cell Coverage** in **Settings → General → Experimental**.
- **See where people hike, run, ride and ski (experimental).** Turn on **Strava
  Heatmap** in **Settings → General → Experimental**, then **Overlays → Strava
  heatmap** on a map. Choose **Allow**, then **Open Strava** if it asks for
  Strava's own heatmap page. Tick whole groups or single sports, up to six at
  once, each group in its own colors. It uses your own Strava sign-in, so Strava
  can see the areas you view. Strava doesn't offer this map to other apps, so it
  could stop working or affect your Strava account. Unavailable in private
  windows.
- **See which features are experimental.** The peak map, its button in the popup,
  Summit Cloud Cover, the Strava access page and experimental map layers now carry
  a flask. Hover over it for a reminder that the feature may change or be removed.
  Search **Overlays** for "experimental" to list those layers.
- **Open a summit's page from its name on the map.** On the standalone map, the
  name above the selected summit now links to its Peakbagger page.
- **Peak dots sit on their summits.** The standalone map now places each peak
  where Peakbagger does once it has checked the area. Areas you have already
  viewed appear right away for a week. Choose **Refresh** to check them sooner.
- **Sun & Moon turns with the 3D peak map.** On the standalone map, the card's
  compass now follows the map as you rotate it, as it does on peak and ascent pages.
- **Choose where slope shading comes from.** **Settings → Map & GPX chart → Map
  controls** now offers USGS 3DEP beside the default AWS Terrain Tiles. Where the
  U.S. has 1 m lidar, USGS is more accurate up close. AWS loads new areas faster.
  Open maps switch as soon as you choose, and **Accuracy** in the overlay shows
  how both compare with lidar at your zoom.
- **Peak dots stay when you zoom out in 3D.** In a large window, a zoomed-out 3D
  map lost every peak dot except the page's own peak. Dots now stay around the
  middle of the view, and the far edges fill in as you move or zoom in.
- **See which peaks are behind a mountain in 3D.** Peak dots hidden by terrain are
  now faint instead of looking the same as the ones in view. You can still select
  them. This also applies to the standalone map, where 3D dots now sit on the
  mountain's drawn summit so its own top doesn't hide them.
- **3D keeps showing the Sentinel-2 date you picked.** The menu no longer says
  **Latest capture** while 3D loads.
- **See the map's zoom.** Right-click a map with overlays and the last row shows
  its current zoom. Select **Stats for nerds** there to keep the zoom, tilt,
  slope source and slope status on screen while you move. It works in 2D, 3D and
  on the standalone map, where **Inspect point** opens it by touch.
- **Look a peak up on CascadeClimbers.** Peak pages in Washington, Oregon and
  British Columbia now have a CascadeClimbers link under **Better Peakbagger
  links**. It searches for the peak's name. Mount Rainier and Lane Peak open their
  own page.
- **Jump from someone's peak list to yours.** A peak list showing another
  climber's ascent dates now has a **Show my ascent dates** button when you are
  signed in. It opens the same list with your dates, where Peakbagger lets you
  update the list's priority and add ascents.
- **One fewer permission warning.** The extension no longer asks to **Block
  content on any page**. Scripts and Instagram players embedded in trip reports
  stay blocked. Opening a report that loads an image or video directly from
  Instagram now contacts Instagram.
- **Finished Garmin drafts no longer block a new capture.** After you saved or
  closed an activity's drafts, capturing it again could still say they were open
  in another tab. Only a draft form that is really open does that now.
- **Capture a finished Garmin activity again.** If you deleted its ascent, open
  the activity in Garmin Connect and choose **Capture again** in the popup.
  Before, the drafts would not open. If the activity is still in your inbox,
  choose **Mark activity done** there first.
- **A reloaded draft form no longer says its GPX is ready.** A form that loaded
  again after GPS Preview offered Save although the track was gone. While the
  draft is connected (30 minutes), Save now stays blocked until a preview
  succeeds. **Retry GPS Preview** appears if the track is still held; otherwise
  attach a GPX and preview it, or start over.
- **See when an uploaded GPX has the wrong time zone.** Some tools save a track's
  local time labeled as UTC, so an 8 AM start shows as midnight. When most of a
  trip would have been in the dark, a note below the GPX chart now says the
  uploaded file may be wrong and lets you choose the start time **As recorded** or
  **As local time**. It never changes times by itself.
- **Right local time near borders.** Winter times on peaks such as Mount Shuksan
  and Mount Baker were an hour late, because the extension used Canada's clock for
  them. Sun & Moon, weather and GPX times now follow exact time zone borders
  worldwide, to about 100 m, including state lines such as Idaho and Montana.
- **Maptoolkit's credits are complete and visible in 2D.** The scale bar no longer
  covers the Maptoolkit logo, an open **Overlays** menu stops above it, and
  Mapterhorn is credited for the hill shading.
- **A hidden chart line stays hidden.** On the GPX chart, changing units or theme
  no longer brings back a series you turned off in the legend.
- **Two installed copies no longer freeze pages.** With both the store version
  and a development build enabled, an ascent with a GPS track, or the profile of
  a climber you ignore, could stop responding.

## 4.2.1 — 2026-12-26

- **Everything in 4.2.0, now in the browser stores.** A release problem kept
  4.2.0 from being submitted. This version has the same features and fixes.

## 4.2.0 — 2026-12-26

- **Sorting and filters are back on your own ascent list.** Peakbagger changed
  that page's column headers, which hid the filter bar, instant column sorting
  and **Newest ascents first**. They work again.
- **All years load again.** The same Peakbagger change limited **Back up all
  ascents and TRs**, GitHub cleanup after deleting an ascent, and **All
  ascents** on the climber card to one year. Each covers every year again.
- **British Columbia land maps load as soon as you allow them.** Allowing access
  while the map was still loading could leave the layer asking again. If you
  decline, **BC access not granted.** now stays until you try again.
- **Filter ascents by month.** Choose one month or a three-month range across
  years on ascent lists. **Reset filters** beside it clears the current list's
  filters in one click.
- **Your base map follows you.** With **Remember map layer** on, Peakbagger's
  maps on peaks, ascents and groups open on the last compatible layer you chose.
- **Slope shading is now drawn in your browser.** It uses open elevation tiles
  instead of waiting for USGS to render each one. Shading can differ slightly
  from before, depending on zoom. Clicking a point still reads its slope from
  USGS.
- **Try the standalone peak map.** Search and browse summits on a full-page map
  opened from the toolbar popup. It is experimental and off until you turn on
  **Standalone Peak Map** in **Settings → General → Experimental**. Once you
  allow location, it opens near you.
- **Retry stays put on ascent lists.** The button no longer jumps sideways when
  climbing buddies load after an error.
- **3D maps, Sentinel-2 and Maptoolkit Hiking are no longer experimental.** 3D
  maps stay off until you turn them on, because they request map tiles from other
  services.
- **See which base maps the extension adds.** Peakbagger's map menu and the 3D
  map menu list Maptoolkit Hiking under **Added by Better Peakbagger**, below
  Peakbagger's own maps. In 3D, **Terrain only** is there too.
- **Choose which experimental features to use.** **Settings → General →
  Experimental** has switches for Summit Cloud Cover and the standalone peak map.
  Summit Cloud Cover stays on unless you turn it off, and an earlier choice is
  kept. These switches stay on this device: browser sync and GitHub backup never
  include them, but **Export settings** does.
- **Sync climber lists across devices.** One switch in **Backup & sync** keeps
  custom favorites, including imported climbing buddies, and ignored climbers in
  sync through GitHub. Independent edits merge, and conflicting edits open a
  review. Upgrading preserves each list’s previous automatic transfer choice.

- **Sun & Moon on every saved ascent.** An ascent without a GPS track now shows
  sunrise, sunset and the Sun and Moon at its summit on the ascent date, below
  the summary. Move the time slider to explore the day, as on a GPX ascent.
- **Instagram links work in loaded posts.** Clicking the author's profile,
  **View more on Instagram** or another link inside a loaded post now opens
  it in a new tab instead of doing nothing. The report stays where it
  was.
- **Go to coordinates on a peak map.** The magnifier beside **Overlays** takes
  a latitude and longitude in decimal, degrees-minutes-seconds or hemisphere
  form, or a pasted Google Maps, OpenStreetMap, Peakbagger or `geo:` link. It
  shows how it read the input before anything moves, then brings the point
  into view (framing the summit too when it is near), pins it in 2D and 3D, and
  says how far and which way it is from the summit. The point's elevation and
  coordinates open in the same readout as a right-click. Searching happens on
  the page; nothing is sent anywhere.
- **Use your own Open-Meteo API key.** Weather still works without one. If you
  subscribe to an Open-Meteo API plan, paste its key in **Settings → General →
  Weather data** to use your plan's higher limits and support the project. The
  key is checked when you save it and stays on this device; it moves to another
  browser only in a settings file exported with **Include saved credentials**.
  If Open-Meteo declines a request, that request uses the free service instead
  and Settings explains why.
- **A tidier Garmin activity inbox.** Activities are listed newest first, under
  their Garmin titles, in compact rows. Dismiss any activity straight from the
  list, even before its peak check, with a one-minute Undo. While activities
  wait, an info button beside **Open Peakbagger to resume** explains why.
- **Use peak cards on Provisional Peaks.** Weather, Summit Cloud Cover, Nearby
  snow and the extra planning and map links now also appear on user-submitted
  Provisional Peak pages. They use that page's own summit coordinates,
  elevation and country. Saved ascents of these peaks also get the weather
  archive.

## 4.1.0 — 2026-11-08

- **Prepare drafts from the Garmin activity inbox.** Connect with your Garmin
  API key to discover mountain activities on a configurable schedule, including
  older activities through full-history checks. Reduced routes and import history
  stay on this device. Peak matching waits for a signed-in Peakbagger tab; review
  Strong and Probable matches before opening drafts. No tabs open automatically,
  and every ascent still needs your review and manual Save.

- **Check nearby snow observations.** The new Nearby snow card shows western US
  and Alaska SNOTEL snow depth, water equivalent and an interactive seven-day
  trend. Enable station markers in 2D or supported 3D, open their observations,
  or reveal nearby stations when none are visible. Show SNOTEL has its own setting;
  station readings describe their location, not conditions on your route.

- **Add slope, land and snow overlays.** Shared 2D and 3D controls offer slope
  angle, public-land categories and NOAA modeled snow depth. Public lands includes
  US ownership and partial BC and southwestern Alberta coverage, with category
  filters. Ownership does not establish access; missing coverage stays unknown.
  Snow-depth legends show the source's modeled bands and analysis date.

- **Load US public lands with all categories selected.** Correct the federal
  category request that the provider rejected, leaving maps blank. Individual
  categories and right-click readings retain their selected-type filtering.

- **Recover embedded-map slope tiles after a network failure.** Temporary
  failures now receive the same bounded retry as other maps, while available
  shading stays visible and persistent failures remain recoverable with Retry.

- **Read a more compact slope legend.** Small color swatches sit beside each
  angle range, matching the public-land legend without changing the shading.

- **See reported US wildfires.** Optional incident markers and mapped perimeters
  show separately dated NIFC/WFIGS source details, reported acreage and containment
  where available. These are reported fire records, not live safety boundaries.

- **Bring your own map layers.** Add raster tiles, MVT/PBF, TileJSON and small GeoJSON
  sources in Settings, reorder them, and enable up to three on a map in 2D or 3D.
  Source order travels in settings backups. Private parameters use an explicit
  provider-access and map-approval flow; settings-file export includes them only
  when you choose Include saved credentials. GitHub backups exclude credentials.

- **Inspect a point on the map.** Right-click for elevation, coordinates and
  readings from applicable enabled snow-depth, slope and public-land overlays.
  Queries respect selected land categories and coverage; missing readings remain
  distinct from zero. Station and wildfire markers retain their own popups.

- **Arrange your planning cards.** Resize the page's column divider, move peak
  cards between columns, reorder or collapse them, and retain those choices.
  Saved-ascent weather can also move within either column. Pointer and keyboard
  controls are available.

- **Read more hourly weather detail.** Summit weather adds cloud cover,
  snowfall depth and freezing level. Compact Conditions and Air quality strips
  support hourly inspection; Air quality loads regional US AQI and PM2.5 only
  when requested, with estimates distinguished from summit measurements.

- **Estimate summit cloud cover.** A new experimental card compares atmospheric
  profiles to estimate cloud at summit height and nearby view obstruction. Browse
  a mountain-local hourly timeline with explicit dates, confidence and supporting
  evidence. These are model estimates with uncalibrated thresholds.
  Saturated air in the cold at high summits no
  longer reads as clear on HRRR, HRDPS, ICON and GEM. The card now says **Uncertain**
  far less often: models that broadly agree show the cloud state both support, one missing
  forecast leaves the other's reading at low confidence, and Colorado's highest peaks
  have HRRR data. Tomorrow's late hours on Automatic are now forecast too.

- **Smoother Maptoolkit 3D.** Switching from 2D to 3D no longer flashes white or
  reloads the native map behind the scenes. The 2D map stays visible and drapes
  over the terrain until the 3D tiles arrive, and returning to 2D is immediate.
  The base map menu also looks the same in 2D and 3D.

- **Keep maps responsive through changes.** Hidden tabs can finish loading maps,
  3D can restart after an expired activation, and existing overlays remain visible
  while replacements load. Resizing settles after the drag, idle 3D work is reduced,
  and elevation-cache hits avoid scanning the full cache.

- **Read Instagram posts in trip reports.** Standalone post and Reel links become
  compact placeholders that open captioned players on demand. No Instagram content
  loads until you choose Load post or enable automatic loading. Optional theme
  matching follows BPB after browser permission; availability depends on Instagram.

- **Block executable code in saved reports.** Saved-ascent pages block scripts
  before parsing and rebuild report content through an allowlist. A collapsed
  scripts-blocked disclosure shows captured original source as inert text, with
  inspection limits labelled. Native search, maps and supported video players
  retain their supported paths.

- **Edit climber biographies with the report tools.** Rich text, Markdown and
  Plain modes now work on the profile form too. Profile elevation and prominence
  tables also follow your BPB elevation-unit preference.

- **Use Photo Topos without an ImgBB key.** Copy image and Export image get a
  finished topo out with no account, key or connection. Upload stays one click
  away and asks for a key only then, saving it once ImgBB has received it
  unless ImgBB says the key is wrong. Open
  Photo Topos from Markdown and Plain too, start a new photo or pick up a draft
  from the empty editor, and export any saved topo from the Library.

- **Save an ImgBB key from Settings in Firefox.** Saving the first key there no
  longer fails because Firefox refused the access prompt.

- **Format painter for trip reports.** Copy the formatting from one selection and
  apply it to the next with the new roller button. Double-click it to keep painting,
  press Esc to stop, or use Ctrl/Cmd+Alt+C and Ctrl/Cmd+Alt+V from the keyboard. It
  works in image captions too.

- **Format image captions.** Bold, italic, links, color and the other inline tools
  now work on selected caption text, and the formatting carries through Markdown,
  Plain, preview and save. Photo Topos' Caption field stays plain text, and leaves
  a formatted caption alone unless you change its words.

- **Open the photo editor from the toolbar.** The popup's new Photo editor button,
  beside Settings, opens Photo Topos without starting from a report, and returns
  to an editor tab you already have open. Tabs editing a report's photo keep their place.

- **Count only what is waiting.** The popup's Activity inbox number now shows
  activities waiting for peak checks, so reviewed activities such as “No matching
  summits” no longer keep it lit.

- **See waiting activities from the toolbar.** The extension icon shows the same
  waiting count. Turn it off in Settings → General; the choice syncs, exports and
  backs up with your other settings.

- **Keep the next climber's card closed.** When a climber row disappears from an
  open card, keyboard focus still moves to the next person, without opening their
  card uninvited.

- **Stable 2D vector zooms.** Maptoolkit keeps cartography aligned
  with native peaks and routes through animated zooms and delayed rendering.
  Late images after a camera reversal cannot replace better current coverage.

- **Maptoolkit Hiking in 2D and 3D.** Both basemap pickers offer a keyless hiking
  map with contours, labels and relief, labelled as a BPB experiment. Native routes and
  markers remain interactive, provider limits retain their own cooldowns, and
  the required logo and copyright links remain visible. The 3D view retains
  its terrain, route and overlays while displaying the Hiking cartography.
  Vector maps show usable tiles sooner and reuse initialized renderers on
  reselection. The native picker stays inside its surround, and outgoing 3D
  requests cannot discard a newly selected layer.

- **Keep 2D vector maps aligned.** World zooms and polar views preserve the
  native map's camera so basemap features stay under the correct routes and peaks.
  Returning from 3D preserves a resumed vector map when an older load fails.
  A complete tile outage restores the native map and offers Retry while valid
  empty tiles and usable partial output remain available.
  Provider rate limits retain their cooldown when the renderer restarts, with
  native imagery available and Retry enabled again after the deadline.

- **Disconnect saved services from Settings.** Garmin and ImgBB key removal stays
  available with their features off, and GitHub can disconnect without restored
  host access. Drafts, uploaded photos and remote backups stay in place. Garmin
  cancels older key verification so it cannot undo a later disconnect.
  Deletion waits for a known draft count, delayed GitHub setup cannot restart
  after Disconnect, and connection status reflects a later reconnection.

- **Keep keyboard help visible.** Custom-map explanations preserve focused
  controls at enlarged zoom and let the keyboard read overflowing text without
  moving the editor actions.
- **Refresh custom maps safely.** Retry recovers missing 3D sources. Reload
  revalidates public data and refreshes saved metadata and private tiles without
  resetting allowances. Refresh preserves usable maps during loading and failure;
  panning back into coverage restores accurate feedback.
- **Confirm saved map changes accurately.** Completed map-layer saves and
  deletions stay successful when obsolete private-record cleanup needs retry.
- **Preserve newer settings and credentials.** Imports capture their expected
  state before validating accounts, so slower imports preserve newer edits,
  disconnects and photo-key removals.
- **Recover activity imports safely.** Explicit Garmin inbox runs finish in Manual
  mode, Undo resumes preparation, account ownership survives empty responses, and
  failed draft setup can recover without duplicating uncertain handoffs. FIT
  imports validate activity identity and preserve cancellation.
- **Keep drafts and photo edits recoverable.** Plain-mode report drafts retain
  hosted photos after upload. Photo replacements verify their parent at the write
  boundary, preserve the return context, and support clearing text with Undo.
- **Keep review actions stable.** Inbox and list confirmations retain focus and
  availability, imported credentials refresh Settings, concurrent settings imports
  preserve newer edits, and report filters keep their action and reading position.
- **Correct weather and map transitions.** Summit resets refresh stale weather,
  selected-location clocks and distant Moon dates are labelled correctly, GPX
  processing offers a fresh retry, and terrain resumes check the current region.

- **Keep shared backups safe.** Settings and favorites require review before
  replacing a different first-seen or externally changed GitHub file. Approval
  applies only to the reviewed snapshots and connection, including retries.
- **Carry personal preferences between browsers.** Weather choices, overlay
  appearance and photo-tool defaults now travel with settings. Map dimensions,
  cache budget and automatic GitHub transfer choices stay on each device.
  Automatic transfers start off on new devices; existing connections retain
  their choices. Settings files use schema v5 and exclude device settings.
- **Move climber lists without GitHub.** Custom favorites and ignored climbers
  have separate JSON export/import with replacement previews, concurrent-edit
  protection and the existing membership rules.

- **Make signed-out account recovery clear.** Buddy filters offer sign-in or
  custom favorites, transient Retry keeps keyboard focus, and cached Buddy
  protection identifies its saved account. Account readers share strict identity
  validation in both browsers. Open My Ascents verifies the Peakbagger page
  session and distinguishes sign-out from an unavailable account check.

- **Restore peak map links.** Gaia GPS, AllTrails and onX Backcountry remain
  available when the resizable peak columns initialize before the link feature.

- **Recover onX GPX exports.** A cold onX session can authenticate before import;
  oversized or invalid exports fail clearly and cancellation remains available.

- **Keep keyboard actions steady.** Capture, map access, GPX transfers, Settings
  and photo backup retain focus through progress, failures and retries. Repeated
  activation cannot start duplicate work, and completion respects focus moved
  elsewhere. Capture choices lock immediately while opening or deleting, and
  failed deletion preserves the current selection.

- **Keep Photo Topos navigation readable.** The sticky header now has an opaque
  theme background so scrolled content cannot show through its title.

- **Respect Peakbagger request limits across captures.** When a rate-limit
  response has no usable reset time, captures wait five minutes before trying
  again. The wait applies across tabs, worker restarts and forced retries.

- **Keep summit weather interactions steady.** Refresh and the model selector
  retain keyboard focus during requests and cooldowns. Model update times
  reserve their wrapping before replies arrive, and hourly hover avoids
  repainting an unchanged reading.

- **Recover overlays without losing preferences.** Retry restores layers that
  started during a service cooldown, saved opacity waits for storage, and
  concurrent refusals retain the longest provider wait. Terrain keeps style,
  theme and station-condition updates through activation and resume. Long
  feedback keeps the focused Retry action in place at enlarged text sizes.

- **Handle provider refusals consistently.** Weather, snow, map and elevation
  readers release unused responses. Missing rate-limit reset headers use a
  short local cooldown, and concurrent refusals cannot shorten a longer wait.

- **Keep readable report photos editable.** A remote image filename containing
  a literal percent or invalid text escape no longer discards its downloaded
  image.

- **Make map overlays clearer.** The shared menu is named **Overlays**. Sentinel,
  slope and public lands explain when a closer zoom is needed. SNOTEL preserves Full
  Screen selections through settings startup, follows newer opt-outs, and updates
  available conditions actions without closing an unchanged station's popup.
  Overlays outside regional coverage are disabled and stop their work; returning
  to coverage makes them available without switching them back on.
  The native basemap dropdown and its surround now follow dark mode too.
  Overlay names now provide a larger visibility toggle beside a separate settings
  chevron, using BPB's warm palette and compact controls. Opacity drags update only
  the edited overlay and reuse unchanged legends.

- **Make snow-request timeouts clear.** Nearby snow names a timed-out request
  and leaves Refresh available immediately. Retained readings, keyboard focus,
  controls and surrounding content stay in place through timeout and retry.
  After a failed station switch, Refresh reloads the station actually shown;
  restored stations outside the nearest three remain selectable.

- **Keep captured ascents protected while preparing.** Save stays blocked from
  the first readiness check. Returning to a cached waiting form rechecks its
  draft without replaying Preview or overwriting later manual edits.

- **Follow peak units consistently.** Summit weather and Nearby snow share
  Peakbagger’s primary elevation unit, including full and abbreviated names.
  Explicit measurement choices still take precedence.

- **Bound background preparation.** Concurrent snow catalog readers share one
  request with independent cancellation. Terrain planning applies its tile
  budget before allocating tiles, and rejected text downloads release their
  unfinished readers.

- **Recover draft preparation after a reload.** A reloaded ascent form can
  prepare its draft immediately; failed preparation offers a clear reload
  action while keeping Save protected until GPS Preview succeeds. Recovery
  feedback remains readable in narrow, enlarged layouts.

- **Keep capture and backup actions on their owning pages.** Validate the
  originating extension surface and the draft page's actual summit/account
  identity before returning private GPX or changing privileged state. Reject
  incomplete cached GPX during recovery and preserve summit ordering when an
  encounter distance is unavailable.

## 4.0.2 — 2026-10-18

- **Verify the release before creating its tag.** Pin a candidate to successful
  main CI, a fresh three-pass rehearsal, exact package hashes, and the required
  publication protections before tagging. Report-editor and capture checks
  wait for the state they actually exercise, and verification commands share
  one maintained entry point.

- **Choose whether uploaded GPX includes recorded times.** Enable **Remove GPX
  timestamps** in Settings to leave times out of activity-capture drafts and
  local GPX uploads. Keep calculated dates and durations, and include timestamps
  for an individual capture or file when needed. Originals remain unchanged.

- **Keep My Ascents visible.** Favorite and Buddy filters saved on a peak list
  no longer hide personal ascent rows when those controls are unavailable.
  Returning to a peak list retains the saved climber preference.

- **Simplify circular photo markers.** Anchor and Belay omit the Rotation
  control because rotating those symbols does not change their appearance.
  Directional markers retain rotation.

- **Enter photo captions without moving the report.** Adding, editing, or
  clearing a Rich-text image caption keeps the photo and surrounding content
  steady, including a final image and narrow layouts. Keyboard navigation still
  creates a following paragraph when needed.

## 4.0.1 — 2026-10-15

- **Read weather and satellite choices in local context.** Satellite captures
  show mountain-local dates and cloud cover. Weather remembers the selected
  tab, offers Best Match, shows model update intervals, and handles negative
  precipitation samples without losing the forecast.

- **Choose a weather location from the map.** Request a forecast for a nearby
  point in 2D or 3D, with the selected location distinguished from the model's
  grid point. Ascent weather can sit in either page column and remembers its
  model locally.

- **Preserve report drafts across tabs.** Leaving an untouched editor keeps
  newer recovery text; conflicting edits offer a copy instead of overwriting it.
  Ignored-report controls continue to mount beside climber actions in Firefox.

- **Keep exported tracks tied to their ascent.** Map handoffs and captured
  ascent confirmation reject responses redirected to another ascent or an
  unexpected address. Delayed settings reads preserve newer theme and 3D choices.

- **Keep your satellite capture.** Try again reloads failed imagery while
  camera updates retain healthy tiles. Explicit dated and Latest choices survive
  a return from 2D; warnings remain readable and each capture appears once.

- **Preserve photos, drafts, and keyboard position.** Pasted photos show In
  report after their hosted links are inserted, and reference retries reuse the
  accepted upload. Old draft deletion markers are compacted without reviving
  stale drafts. Removed or replaced climber rows return focus to a surviving action.

- **Cancel backup preparation.** Stop complete-list and repository preparation
  before a runner starts; the panel and its Cancel control fit narrow pages.

- **Arrange peak planning links.** Gaia GPS, AllTrails, and onX have distinct
  links. Regional avalanche forecast links follow the peak's location, and
  Settings supports dragging planning links into your preferred order.

- **Keep actions and reading position steady.** Capture, maps, weather,
  reports, photos, climber lists, and backup controls preserve their layout
  through loading, completion, failure, and recovery. Weather day expansion
  keeps page context, and compact feedback remains visible at narrow widths.
  Large ascent lists add climber actions without repeatedly laying out the table.
  Climber actions remain open for visible names after a Firefox resize.

- **Preserve confirmed climber changes.** Pending profile actions retain
  keyboard focus, unreadable saved Favorites survive edits, and Buddy refreshes
  cannot overwrite a newer confirmed membership change. Buddy List recovery
  also works on Chrome 128 when it omits the sender page URL.

- **Recover an unavailable Buddy List worker.** Missing background replies
  explain when to reload the extension and page. Failed refreshes preserve
  saved Favorites and sync times, and Refresh stays steady beside recovery text.

## 4.0.0 — 2026-10-11

- **Use the same release checks before release.** CI and release share the
  production package and capture gates, exact browser-version checks, and
  bounded scale tests. Rehearsals require consecutive passes of the same archive
  bytes with fresh profiles. Firefox verification confirms process teardown and
  reacquires Settings after moving it between windows.

- **Keep capture drafts ready for review.** Multi-peak trips use the activity's
  local start date as their trip name, and summit drafts cannot be saved before
  preparation finishes. Settings preserve normal modifier-key actions, and
  automatic ignored-list sync respects an open manual review.

- **Edit photo annotations with less friction.** New labels size automatically;
  selected annotations support copy and paste. Placement and narrow-window
  resizing preserve text focus, multiline content, and a visible editing field.

- **Report the backup that actually completed.** Settings and Favorites show
  success for the acknowledged snapshot and flag newer changes that need backup.
- **Keep Settings and open panels current.** Startup reads preserve newer
  choices, and open Favorites, Drafts, and Photos follow theme changes.
- **Keep Photo Library actions recoverable.** Removal, Undo, refresh, and paging
  preserve keyboard position; storage failures explain the problem and allow retry.

- **Give extension panels an outdoor identity.** Warm paper and forest colors,
  subtle contours, and simpler grouped results carry through Settings and Photo
  Topos. Capture results wrap long summit names and keep draft actions visible;
  optional track details sit in a disclosure. Photo URL validation, verifier
  cleanup, and panel palettes each share one maintained owner.

- **Manage climbers where you find their reports.** Hover over a climber name
  or open its adjacent actions button for Favorite, Ignore, and Buddy controls.
  Buddy changes use the native profile form and confirm the result; uncertain
  writes offer a status check. Conflicting memberships remain explicit, and
  Buddy refresh can recover after a Peakbagger human check.

- **Explore recent satellite imagery.** Experimental Sentinel-2 imagery is
  available in 2D and 3D through Microsoft Planetary Computer. Choose a capture
  from the last thirty days with its date, estimated map coverage, and full-image
  cloud cover shown; clouds and gaps may still obscure the view.

- **Preserve report and photo work.** Lists inside report table cells survive
  editing. Published photos retain their latest editable version, and photo
  status labels keep card layouts stable. Enabled GitHub backups run automatically
  after their prerequisites are met.

- **Relive summit weather on an ascent.** Saved ascents show an independent
  Weather archive with Open-Meteo Best Match coverage back to 1940 and named
  alternatives where available. Browse adjacent archive days without changing
  the saved ascent date. Hourly graphs and a horizontal Conditions table follow
  timed GPX hover and selection; missing hours and partial totals stay labelled.

- **Plan with sixteen-day summit weather.** Peak pages offer up to sixteen
  forecast days and the previous sixteen completed local days, with temperature,
  rain/snow water equivalent, wind, hourly graphs, and a Conditions table. Each
  period has its own named-model choice, initially GFS and remembered on this
  device. Source details show model horizons and update clocks. Shorter-range
  models retain their available coverage, and estimates include an accuracy warning.

- **Recover from service limits without losing work.** Weather, GitHub, photo,
  map, capture, and climber actions explain rate limits and respect retry windows.
  Previous results and edits stay available where safe, and pending or uncertain
  work is not reported as a confirmed success.

- **Fit planning tools to your page.** Resize peak Dynamic Maps by pointer or
  keyboard in 2D and 3D, retain the size locally, and double-click to reset.
  Sentinel controls and the peak Sun & Moon panel are more compact. General
  Settings can hide Sun & Moon or weather cards independently; disabling weather
  cancels its requests and restores native GPS blocks.

- **Choose units by measurement.** Keep a default unit system or independently
  choose distance, elevation, temperature, precipitation, and wind speed—for
  example, miles and feet with Celsius and millimeters. Display changes reuse
  loaded data and travel with settings exports and backups.

- **Find feedback and ratings in Settings.** About links to discussions, bug
  reports, source code, the license, and the review page for your browser's store.

## 3.9.2 — 2026-10-09

- **Recover Garmin activity capture.** Wait for the activity's session to finish
  initializing and offer Reopen activity when its session or route download
  fails. Recovery preserves the original tab and requires another toolbar
  click before exporting the route.

- **Keep capture working with sleeping tabs.** Leave sleeping Peakbagger tabs
  untouched and use a live page or temporary helper for summit lookup.

- **Patch Firefox release tooling.** Update the shell-quoting dependency used
  by the development browser runner to fix a command-injection advisory and
  restore the store-release audit gate.

## 3.9.1 — 2026-10-06

- **Keep excluded GPX selections understandable.** After switching from all
  source segments to the interpreted view, the explanation for an excluded
  selected point survives chart resizing and changes to units or theme. A new
  selection or view change clears the old explanation; coordinate copying
  remains unavailable for excluded points.

## 3.9.0 — 2026-10-06

- **Choose whose reports and ascents you see.** Manage Favorites and Ignored
  climbers together, filter selected peak reports by favorites or climbing
  buddies, and temporarily reveal ignored content without changing either list.
  Ignored reports conceal their media while preserving ascent details, GPX,
  and maps. Conflicting favorite, buddy, and ignored additions explain which
  membership to remove first. Optional GitHub backup and two-way ignored-list
  sync preview replacements and conflicts before applying them.

- **Update editor and map dependencies and strengthen release recovery.**
  Refresh the compatible libraries, patch the development source-map tool,
  and recover verified store packages across workflow attempts. Browser checks
  wait for persisted state and retain failure evidence; store releases keep
  their strict dependency and package-identity checks.

- **Analyze longer GPX recordings.** Provider capture, local uploads, and saved
  tracks now accept up to 100,000 track points and 64 MiB. Peakbagger draft
  uploads retain their combined 3,000-point track-and-waypoint limit, and the
  original saved GPX remains unchanged.

- **Keep filters, Settings, and GitHub controls predictable.** Reveal controls
  stay in place as ignored rows appear, and narrow Settings pages keep
  navigation within reach. Climber-list sync preferences default to enabled
  but wait for a GitHub connection and permission; saved opt-outs remain intact.
  Backup controls follow access changes across tabs, reject outdated status
  replies, and restore the confirmed preference when saving fails.

- **See sunrise and sunset before selecting a chart point.** Saved ascents
  initially use the route start for the Sun and Moon calculator, with
  mountain-local event times and adjacent-day labels. Chart hover returns to
  the prior route-start or selected-point view without changing the selection.

- **Preserve the latest report drafts and photo edits.** Draft cleanup and
  failed-Save recovery respect newer saves from another tab. Photo switches
  finish outgoing gestures and settle autosave before replacing the project;
  failed persistence keeps the edited photo available.

- **Keep active controls aligned with current work.** Cancelled or replaced
  captures ignore obsolete popup replies. Favorite preferences stay current
  across tabs, climber and draft lists retain meaningful keyboard focus, and
  report editing controls fit naturally narrow forms in every editing mode.

## 3.8.0 — 2026-09-30

- **Keep Firefox submissions within Mozilla's reviewer-note limit.** Release
  metadata preserves source, dependency, privacy, and terrain details and
  rejects oversized notes before submission.

- **Name backups for everything they preserve.** Settings, saved-ascent actions,
  and the My Ascents bulk flow consistently call the feature **Ascent and TR
  backup**. Backup checks resume after cached navigation and keep uncertain
  remote outcomes visible.

- **Make activity capture more reliable.** Capture checks provider ownership
  and export readiness, reports progress accurately, and offers recovery for
  the service that failed. Pending page resources no longer stall a ready
  capture, and temporary Peakbagger helper tabs wait for the expected document
  before checking account identity. Cancelling and reopening the popup preserve
  the capture's privacy and exactly-once Preview boundaries.

- **Make report photos easier to save and edit.** Pasted photos upload on Save
  with visible progress and protection against repeating an upload whose
  outcome is unknown. Image captions survive Rich editing and Undo and can be
  edited in Photo Topos. Plain mode shows natural line breaks in place of
  standalone break tags.

- **Send saved GPX files to Gaia GPS, onX Backcountry, AllTrails, or CalTopo.**
  Buttons beside the saved ascent's GPX download supply the original file to
  the destination's importer. Review, Import, and Save remain under your
  control. onX uses its current Backcountry host, and AllTrails waits for its
  file control wherever the importer places it.

- **Refine photo topos with less friction.** Fit portrait photos, zoom and pan
  inside a resizable view, draw editable freehand strokes, and directly edit
  completed route points. Text labels wrap to adjustable widths; tools share
  color and opacity while remembering their other preferences. Undo removes
  unfinished route points one at a time, and conflicting local drafts can be
  replaced explicitly.

- **Arrange the controls you use.** Drag or use the keyboard to order map
  providers and ascent filters in Settings; provider visibility and both list
  layouts travel with Settings backup. **Send GPX** lives under **Map & GPX
  chart**, and descriptions remain readable at narrow widths. Saved-ascent
  details retain their divider even without trip-report prose.

- **Understand suspect GPX segments without changing the saved file.** The
  metrics row shows source point counts. Exact duplicates with degenerate
  metadata and narrowly identified distant isolated points get an explained,
  reversible interpretation; the original download and mapping-app transfers
  remain unchanged.

- **Update dependencies and repair their verification gates.** Include the
  latest queued CodeMirror, MapLibre, Marked, ESLint, and jsdom upgrades, plus
  patched development dependencies. Browser checks await completed storage
  reads, closed-window test cleanup no longer hangs, and Settings drags survive
  in-page focus restoration. Fresh draft tabs finish their initial browser
  document before navigation, avoiding a Chromium crash during multi-summit
  capture. Dependency auditing still requires zero advisories.

## 3.7.2 — 2026-09-03

- **Measure large-chart responsiveness inside Chrome itself during release
  verification.** CI process scheduling can no longer reject a responsive packaged
  chart while interaction, selection, redraw completion, and frame cadence pass.

## 3.7.1 — 2026-09-03

- **Keep Firefox release verification within the extension's bounded 3D startup
  window.** Slower release runners now get the same maintained terrain transaction
  deadline as the shipped browser experience before a package is rejected.

## 3.7.0 — 2026-09-03

- **Plan Peak and GPX outings around the Sun and Moon without sending a coordinate
  anywhere.** Validated Peak maps and selected saved-GPX points now show
  mountain-local apparent Sun and Moon direction/elevation, level-horizon
  sunrise and sunset, plus Moon phase and illuminated percentage, from
  packaged astronomy data. GPX timestamps remain authoritative, untimed tracks
  use an honest ascent-date preview, and the compass follows a rotated 3D view without
  changing absolute azimuth. The compass now traces the sunrise-to-sunset
  direction range, adds a gray inner moonrise-to-moonset visibility band without
  growing the compass, and hovering the GPX chart previews the Sun and Moon at that route
  point without replacing the clicked or keyboard-selected point. The
  calculator does not predict terrain shadows, weather, or actual direct light.

- **Resize saved-ascent details around the work you are doing.** The trip report
  and summary now share a bounded divider that works by drag or keyboard,
  remembers its ratio only after a completed interaction, and returns to a
  readable stacked layout on narrow screens.

- **Keep long-running work attached to the current page, account, and action.**
  Queued GitHub writes recheck authorization before they run; report and photo
  navigation is document-bound; capture cancellation reaches provider and
  summit work; and back/forward restoration keeps one live analyzer, map, and
  upload surface. Large charts, resize controls, and terrain metadata also stay
  bounded without weakening review-before-Save or raw-GPX privacy boundaries.

- **Drop a local GPX anywhere on an ascent form and keep its result through the
  draft handoff.** A restrained page-wide cue accepts the file, then login and
  summit lookup use the signed-in Peakbagger page so managed human checks do not
  strand worker requests. Oversized, late, or replaced replies fail closed,
  while opened draft results survive the source page's expected reload.

## 3.6.0 — 2026-08-22

- **Trust the release bytes and the browsers that run them.** Tags must come
  from protected `main`, every prior changelog section remains immutable, and
  reviewer notes, packaged acknowledgements, compatibility floors, and store
  status are checked against the locked build instead of maintained guesses.

- **Keep drafts and GPX results bound to the work you can still see.** Report
  deletion, Undo, and autosave now serialize around the latest edit; replacing
  a local GPX invalidates its old analysis; and failed or empty GPX loads remove
  unavailable chart controls instead of leaving a blank interactive shell.

- **Make Photo Topos recovery durable at full-library scale.** Backup freshness
  follows the exact catalog generation committed remotely, reconciliation and
  expiry drain in bounded batches, and oversized recovery data is rejected
  before a remote write. Failed clipboard access exposes selectable URLs or
  Markdown, while failed editor opens and duplicate version creation roll back
  cleanly.

- **Bound remote map, image, settings, and backup data before it reaches
  memory.** Terrain styles can load resources only from reviewed origins and
  install transactionally; DEM tiles, GitHub blobs, ImgBB responses, settings
  imports, and photo sources now have explicit streaming, format, and size
  limits with actionable failure states.

- **Preserve the native ascent list until you choose a filter.** First use no
  longer hides Peakbagger rows. You can drop a GPX directly onto an ascent form,
  and the filter bar keeps its related controls together, supports accessible
  drag or keyboard reordering, follows the pointer smoothly, and remembers
  separate Peak Ascents and personal-list layouts.

- **Make activity capture recover through Peakbagger human checks.** Capture
  uses a narrowly validated signed-in Peakbagger page session without exposing
  cookies, gives a direct recovery action when a human check intervenes, and
  reuses trustworthy account evidence without weakening ambiguous-login or
  activity-identity checks.

- **Keep saved-ascent GitHub backup status truthful.** Slow and timed-out work
  is measured from the first Peakbagger read, uncertain writes reconcile the
  complete remote file before Retry, profile renames do not make unchanged GPX
  stale, and returning from a successful bulk backup refreshes the summary
  without flashing away the last known count.

- **Preserve editing intent at text and time boundaries.** Rich links stop at
  their right edge while automatic URL linking still works, text fields in
  Photo Topos retain native Undo and Redo, and mountain-local time remains
  owned by the route start even when that first point has no timestamp.

- **Require a real user action before external effects.** One-use capabilities
  bind manual ascent and profile backups, Settings navigation, prepared-draft
  application, and temporary Peakbagger helper pages to the initiating tab,
  document, action, and generation. Local GPX file metadata stays on the page,
  stale or synthetic actions fail closed, and the extension never clicks Save.

## 3.5.0 — 2026-08-09

- **Keep experimental 3D maps current and dependable.** The packaged renderer
  now uses MapLibre GL JS 6.2, falls back to the native 2D map when WebGL2 is
  unavailable, and keeps summit rings visible and clickable across terrain
  refreshes and steep views.

- **Ship the exact extension that was reviewed.** Release history can no longer
  be rewritten after a tag, packaged dependencies now carry complete generated
  notices, and Chrome and Firefox archives reject every unexpected nested file
  instead of trusting only its top-level folder.

- **Keep prepared ascents faithful to the GPX that was recorded.** Drafts and
  the analyzer now share the same source-order geometry, plausible-elevation,
  continuity, completeness, and mountain-local-time rules. Misplaced or
  extension-owned XML points are ignored, while missing or invalid values stay
  blank instead of becoming bridged, reordered, or impossible measurements.

- **Bind terrain and activity work to the click that started it.** One-use 3D
  capabilities reject forged, replayed, or directly embedded frames; Garmin
  redirect aliases compare by canonical activity identity; and capture,
  cancellation, draft opening, Preview, retries, and cleanup share one bounded
  job generation so stale work cannot mutate its replacement.

- **Keep Photo Topos and report drafts recoverable through interruptions.**
  Concurrent photo edits use revision-checked transactions, upload recovery is
  journaled atomically, and a thumbnail outage stays a temporary display error.
  A report draft is retained until Peakbagger confirms the matching Save, so a
  validation or navigation failure cannot consume the recovery copy early.

- **Ask before a report conversion can lose markup.** Reports with constructs
  Rich or Markdown mode cannot preserve remain in Plain until you choose
  **Convert anyway**. Settings-file rollback also protects newer settings,
  ImgBB keys, and GitHub connections written by another in-flight change.

- **Make the two visual workspaces usable without a pointer.** Photo Topos now
  exposes a semantic annotation list, focusable route points, and keyboard
  placement. GPX charts use tab-reachable series controls and announce the
  active trustworthy distance, elevation, grade, and mountain-local time.

- **Strengthen the checks that protect privacy and releases.** Browser and
  terrain verification now cleans up every owned process and temporary file,
  waits for visible final states, and reports exact teardown failures. The
  privacy scanner decodes compressed fixtures before checking them, while
  maintained store and dependency metadata stay tied to runtime sources.

## 3.4.0 — 2026-08-08

- **Make Photo Topos easier to discover.** The public feature tour now shows
  the real editor and its direct ImgBB workflow, while the maintained guide and
  store description explain the annotation tools, upload path, and recovery
  boundaries before you start.

- **Keep useful GPX data when an export is incomplete or out of order.** Route
  geometry, distance, elevation, and time are now admitted independently, so a
  bad timestamp or missing elevation removes only the result that depends on
  it. Combined multi-day tracks can recover chronological time views without
  changing their map path, segment breaks stay honest, and pointer or keyboard
  selections remain synchronized through 2D and 3D map changes.

- **Finish interrupted work without applying it twice.** Photo Topos saves are
  serialized before the editor closes, cancelled GitHub sign-ins cannot write
  late credentials, and activity capture stays bound to the tab and activity
  you clicked even across cancellation or login. Returning from a photo upload
  also waits for the report editor's acknowledgement and remains safely
  retryable when delivery is uncertain.

- **Start a Photo Topo from the image already in hand.** Drop or paste an image
  into an empty editor and it follows the same validated, recoverable path as
  the file picker. ImgBB setup is surfaced before the credential controls, the
  footer keeps upload choices and actions clear at wide and narrow sizes, and
  the shared canvas, guide, and exports use the corrected Mountain
  Project-style climbing symbols.

- **Sort Peak Lists without waiting for a reload.** Every Peak List column,
  including Rank, now sorts the rows already on the page with stable,
  type-aware ordering. The current list URL stays intact, ordinary modified
  clicks keep their browser behavior, and ascent-only filter settings remain
  off this surface.

- **Adapt the GPX chart to whatever the track actually recorded.** Partial
  elevation or time produces labelled gaps and coverage instead of a smoothed
  line; coordinate-only tracks show distance over time or a compact route
  scrubber; and tracks with no usable coordinates show no chart. Nearby
  recorder segment boundaries can join for charts and metrics only when their
  coordinates, timing, and elevation make the continuation plausible.

- **Strengthen dependency updates without weakening release gates.** Runtime
  and development dependency paths use reviewed patched releases where they
  exist, while two newly disclosed image-parser advisories with no upstream fix
  are accepted only on the exact development-only extension-lint path through
  August 21. Dependabot's npm groups now reach the existing verified auto-merge
  path and keep otherwise unmatched updates visible.

## 3.3.0 — 2026-08-02

- **Make 3D group maps as easy to read and leave as the native map.** Moving
  across a Full Screen group map now highlights the whole track under the
  pointer, even when Peakbagger split it into several segments. Escape returns
  both Full Screen maps and ascent-page maps to 2D whether focus is on the page
  or inside the 3D frame.

- **Create and reuse photo topos from the report editor.** One **Upload a
  photo…** action opens an extension-owned editor: draw routes, curves, bolts,
  anchors, pitons, rappel stations, belays, pitch markers, and labels, set each
  mark's opacity so it stops covering the beta underneath, then export a
  flattened metadata-free image and upload it directly to ImgBB with a
  device-local API key you can save up front in **Settings → Activity creation →
  Trip report photos**. The symbols follow climbing-guidebook convention, and
  each tool button shows the symbol it draws. The searchable local library keeps
  editable drafts, uploaded URLs, lineage, insertion references, upload recovery
  state, and Recently Deleted records, and now imports a downloaded project
  bundle back — the way an original image returns to a new browser. An
  independent, default-off GitHub recovery file can preserve catalog metadata
  and annotation projects without exposing original pixels, ImgBB credentials,
  or remote deletion capability; its controls live in **Settings → Backup &
  sync → Photo library backup**. A built-in guide explains the whole workflow,
  including what a backup can bring back and why removing a photo locally does
  not delete it from ImgBB.

- **Reduce 3D detail drops during small tilts.** The terrain renderer now uses
  a more gradual elevation-detail ladder, keeps enough recently viewed tiles
  for a reverse tilt, and warms the bounded set a resting camera is likely to
  ask for next. That removed network fetches from the measured tilt sweep and
  sharply shortened one cold transition; a brief cache-and-decode step can
  still appear at a steep pitch.

- **Dismiss the report editor's floating panels.** The link, image, video, and
  more-formats panels float over the ascent form, so they could cover the date
  calendar until you found the toolbar button that opened them. Each now has a
  close control, closes on Escape, and closes when you press anywhere outside
  the editor.

- **Let ImgBB decide the photo size limit.** Uploads are no longer refused
  against a fixed 32 MB cap the extension guessed at — a limit that belongs to
  your ImgBB account and is larger on a paid plan. A large source photo opens
  and edits, and if the export is too big ImgBB says so in its own words, with
  one sentence on what to do next. Invalid-key and unsupported-format
  rejections are just as specific.

- **A readable contents list for the photo guide.** The guide now has a sidebar
  table of contents that tracks the section you are reading, and every photo
  page — editor, library, and guide — shows the same three view tabs.

- **Give the workspaces their own pages.** Managing saved trip report drafts and
  your favorite-climbers list are workspaces, not settings, so they each open on
  their own full-width page, linked from their **Settings** section. Settings
  keeps the trip report editor and the photo API key under **Activity creation**,
  and the favorite-climbers GitHub backup under **Backup & sync**. Existing
  `#drafts` links still land on the draft manager, and the photo library is now
  reachable straight from **Settings → Activity creation → Trip report photos**.

- **Turn stalled services into actionable errors.** Peakbagger, GitHub, ImgBB,
  map-style, and elevation requests now share bounded deadlines, including
  response-body reads. GitHub outages and rate-limit windows are named, safe
  reads retry brief transient failures, and an ImgBB upload whose outcome
  cannot be known stays recoverable instead of quietly inviting a duplicate.

- **Give every extension panel one design language.** Settings, the draft and
  favorite-climber workspaces, Photo Topos, its guide, and the toolbar popup now
  share the same restrained green palette, controls, focus treatment, cards,
  and light/dark theme. The photo canvas stays neutral so route marks remain
  legible, and match-confidence states keep their semantic colors.

- **Choose how wide a topo photo appears in the trip report.** Small, Medium,
  Large, and Original change only the width displayed in Peakbagger; the editor
  still exports and uploads the full-resolution image, never upscales a small
  source, and previews the selected width before insertion.

- **Make site dark mode dynamic and own the first frame.** Peakbagger's literal
  inline text/background colors now remap by hue and lightness instead of
  relying on a growing list of named-color selectors, so black captions such as
  **(Updated every 24 hours)** stay readable while the light photographic
  header remains intentionally dark. A tiny first content-script bundle paints
  a temporary neutral-dark fallback before the full settings/theme bundle is
  parsed, then hands off only after the complete sheet and mutation watcher are
  ready—matching the startup stage the earlier Dark Reader investigation had
  missed.

- **Choose the photo topo upload format before publishing.** Keep a JPEG or PNG
  source in its original format, re-encode as lossless PNG, or choose JPEG and
  adjust its quality for a smaller file. The editor estimates the actual
  flattened full-resolution upload locally, includes annotations in that
  estimate, and—when Ascent backup is enabled—warns when an image is over 5 MB
  and may not appear in GitHub's rendered backed-up report.

- **Keep photo work recoverable at full-library scale.** Publishing freezes one
  saved project snapshot, preserves a committed ImgBB upload through later
  insertion failures, and resumes without uploading twice. Decoded images and
  portable project bundles have explicit resource bounds, while the library
  pages and searches large catalogs instead of rendering every thumbnail at
  once.

- **Make activity capture safer across cancellation, redirects, and ambiguous
  peaks.** Cancel aborts the matching provider read and frees Retry immediately;
  overlapping starts share one job; Garmin's redirected activity URL works;
  and chained nearby peaks can no longer escape the ambiguity cap because of
  response order. Selectable fallback peaks keep the GPX trip name, an
  intentionally below-threshold draft says **Off track** instead of
  **Probable**, and provider profile identifiers never leave the activity page.

- **Transfer complete settings files.** Manual settings export and import move
  every schema-backed preference, and one **Include saved credentials** tickbox
  adds your ImgBB API key and GitHub connection to the file when you want them.
  Leave it unticked and the download is credential-free, which is what you want
  when sharing a settings file for troubleshooting; tick it and Settings warns
  that the file is unencrypted and should be kept private. GitHub settings
  backup remains credential-free either way.

- **Open 3D on peaks outside the elevation provider's deepest coverage.** The
  open-data elevation service covers most of the world to a limited zoom and
  only some regions in finer detail, so summits from Rainier to Everest asked
  for tiles it does not publish. Those views used to stop with “Your browser
  could not render 3D terrain” — about a browser that was working perfectly.
  3D now draws the finest elevation the area actually has, and only the
  resolution changes. When an area has no elevation data at all, the map
  returns to 2D and says so, instead of presenting a flat plane where a
  mountain should be, and a service that cannot be reached during startup no
  longer reads as a broken browser. Elevation tiles the service reports as
  absent are also no longer re-requested on every hover.

- **Keep newest-first lists and ordinary browser gestures working together.**
  With **Newest ascents first** on, Peakbagger's **All** and per-year links now
  stay newest-first instead of quietly restoring the site's default order. A
  genuinely different sort still wins, and Ctrl- or Cmd-clicking a column
  heading while the instant sorter loads opens the sorted list in a new tab
  instead of swallowing the click.

- **Clear map highlights when the chart pointer leaves.** The GPX Analyzer's
  native-map marker and 3D route highlight now disappear with Chart.js's own
  point and tooltip, rather than staying frozen at the last hovered location.

- **Strengthen the gates behind every release.** Source lint, a zero-advisory
  dependency audit, archive contents, packaged Chrome and Firefox execution,
  documentation links, and privacy boundaries are all checked before store
  submission. Dependabot updates are grouped by runtime ownership and can merge
  automatically only from the trusted Dependabot identity after the full Test
  workflow succeeds.

## 3.2.0 — 2026-07-27

- **Preserve report formatting and draft recovery.** Safe HTML spans no longer
  break adjacent Markdown emphasis, and report color swatches keep their
  semantic colors in dark mode. Existing-ascent drafts retain their mountain
  identity, successful Save submissions cannot be undone by a late autosave,
  and failed draft-manager Undo attempts remain retryable.

- **Make saved-ascent GitHub sync truthful and complete.** Post-save navigation
  now requires the success panel and URL to agree on the new ascent identity.
  Automatic backup says **Checking GitHub** until a fresh save is proven, and a
  separate default-off setting can remove Better Peakbagger-owned ascent files
  from GitHub only after Peakbagger confirms the matching deletion.

- **Clarify which settings controls are interactive.** Read-only rows no longer
  show a pointer cursor, and both route-color surfaces call the secondary route
  stroke **Outline** instead of the cartographic term “Casing.”

- **Keep concurrent settings and favorites edits from overwriting each other.**
  A single worker-owned queue now applies settings and custom-favorite changes
  against current storage, rejects stale destructive replacements, and reports
  read or write failures instead of silently substituting defaults. GitHub
  credential failures remain retryable, and the ascent-deletion mirroring
  choice survives Settings reloads.

- **Offer Auto units where the analyzer is open.** The GPX Analyzer’s inline
  selector now includes **Auto (match page)** and shows the saved preference,
  while one shared formatter owns automatic, metric, and imperial conversion
  across capture, drafts, and analysis.

- **Harden development, packaging, and release gates.** The packaging toolchain
  is current, compatible vulnerable transitive dependencies are overridden,
  and the one remaining development-only advisory has an exact expiring CI
  acceptance. Browser fixtures now use guarded HTTPS Peakbagger origins;
  options tests close every page; extension lint warnings have an exact
  owner-aware baseline; and Firefox Android declares its separate supported
  version floor.

- **Put every GitHub backup in one place.** Favorite-climber backup now lives
  with Settings and Ascent backup under **Backup & sync**, while the repository
  link stays visible in the connected GitHub panel. Settings and favorite
  root-file writes that arrive together share one atomic GitHub commit without
  reordering ascent backups or deletions.

- **Keep the capture popup accurate through retries and draft opening.** Draft
  selection locks as soon as tabs open, grouping failures use plain status
  copy, and transient worker wake-up failures retry before offering a
  non-destructive **Check again** action. Distance, elevation, and deviation
  now follow the Units setting instead of always displaying metres.

- **Make Settings feedback visible, persistent, and reversible.** Success and
  error messages stay on screen in separate accessible regions; analyzer
  controls explain failed-write rollbacks; and bulk draft deletion uses an
  in-page confirmation with Escape, focus return, and Undo. GitHub links report
  opening failures, and focus changes trigger a network recheck only after a
  real GitHub round trip.

- **Polish ascent filters in dark mode.** The beta-filter bar now owns one
  complete light/dark palette, so every sort control uses the intended styling
  and keyboard focus rings meet non-text contrast requirements.

- **Keep the GPX Analyzer attached to slow and changing maps.** Condition-based
  discovery replaces fixed-attempt polling, and the analyzer’s viewport, route
  overlay, map-layer sync, and theme now have focused owners. The analyzer and
  Full Screen Map follow late, reloaded, or replaced MasterMap frames, while
  settings controls roll back after a missing acknowledgement instead of
  remaining optimistically saved forever.

- **Keep internal failures out of product copy.** Runtime boundaries expose
  only typed, curated recovery messages while retaining unexpected browser,
  storage, parser, and tab exceptions in diagnostic logs.

- **Fail closed around capture and backups.** Activity capture and local GPX
  processing now stop when current privacy settings cannot be read, while local
  export and GitHub settings backup leave existing artifacts untouched instead
  of substituting defaults. Multi-draft opening is transactional and restores
  prior tab/draft state after partial failure.

- **Make recovery and coordinate copy actionable.** Favorite-list replacements
  remain visibly busy and retryable; report-draft and profile-backup failures
  retain clear retry paths; chart points can be selected by pointer or keyboard
  and copied through an explicit action with a manual fallback when clipboard
  access is blocked. Disabled 3D controls now use complete map-specific copy.

## 3.1.0 — 2026-07-23

- **Move settings safely and keep small personal data backed up.** Settings can
  now be exported to or restored from a validated JSON file, with confirmation
  before replacement. A connected GitHub repository can likewise store the
  same settings as `settings.json`, manually or through a separate default-off
  automatic toggle. Favorite climbers gain their own default-off automatic
  backup, updating `favorite-climbers.json` after list changes while preserving
  explicit, confirmed restores. Both automatic paths debounce changes, skip
  identical content, retry briefly, and share the existing atomic write queue.

- **Find and keep up with favorite climbers.** Custom favorites now show a live
  Buddy/manual breakdown, filter by source, and support typo-tolerant name
  search plus strict ID search. Native Peakbagger Buddy controls retain clear
  hover feedback, and confirmed additions or removals refresh the saved Buddy
  List immediately even when Peakbagger updates the page in place; additions
  also join a selected custom list, while removals preserve the favorite unless
  **Keep Buddy removals in sync** is enabled.

- **Organize source and tests by ownership.** Runtime modules now live in named
  domain directories under `src/`, with matching test directories under
  `test/`; build configuration, imports, safety scans, and maintained
  documentation follow the same structure. Shipped `dist/` paths and extension
  behavior are unchanged.

- **Keep settings navigation responsive with large favorite lists.** Sidebar
  links still animate nearby moves, but jumps beyond two viewports or 1,200 px
  now land immediately instead of scrolling through hundreds or thousands of
  climber rows. Initial deep links also land without an animated tour.

- **See when an individual ascent is already backed up.** On an owned saved
  ascent, the GitHub control now checks the connected repository in the
  background and shows **Backed up ✓** when the structured ascent, report, and
  stored GPX still match. A changed or absent copy keeps the normal backup
  action, and the check never runs when ascent backup is disabled or GitHub is
  not connected.

- **Filter ascent beta by favorite climbers.** The full Peak Ascents view now
  has a Favorites chip that combines with Trip report, GPS track, Link, and Has
  beta. It works immediately from the signed-in user's Buddy List, keeps an
  owner-scoped local cache fresh without blocking the table, and can instead use
  a device-local custom list of up to 1,500 climbers. Settings makes that local
  storage boundary explicit and can add, sort, merge, mirror, remove, and Undo
  custom favorites; public climber pages get a compact add/remove control only
  in custom mode. A shared GitHub connection can explicitly write
  or restore the custom list as `favorite-climbers.json` even when ascent backup is off,
  with a link to the successful backup commit; automatic ascent backup never
  touches it.
  
## 3.0.0 — 2026-07-20

- **Manage every trip-report draft in one place.** A new **TR drafts**
  section in Settings lists the reports autosaved on this device, newest first,
  with their ascent, save time, format, expiry, and a short preview. You can open
  the matching Peakbagger form, copy the report as Markdown, or delete one or all
  drafts with a brief Undo window. Quiet **Manage TR drafts** links beside the
  report editor and in its draft-recovery banner open the manager directly,
  landing on the section without scrolling through unrelated settings first.
  Existing drafts without ascent labels remain available under an ID-based
  fallback name.

- **Warm 3D terrain before you open it.** With 3D enabled, hovering or focusing
  the 3D button now quietly pre-requests the elevation tiles for the view, so
  the map opens from cache instead of waiting on the network. The pre-request is
  bounded, rate-limited, and only ever fires from that deliberate interaction —
  never merely because a map page loaded — and only while 3D is on.

- **Make returning to 3D near-instant.** Leaving a 3D map now parks its renderer
  in the background for a few minutes instead of tearing it down, so switching
  2D→3D→2D→3D resumes in a frame rather than rebuilding MapLibre and its terrain
  worker each time. The renderer is fully released after five minutes of not
  being used, or immediately if you turn 3D maps off. Switching between 2D and
  3D also preserves the live map center and zoom instead of reframing the route.

- **Add a compass to 3D maps.** A Google-Maps-style compass now floats just
  above the 3D button whenever a 3D terrain view is open. It tilts and rotates
  with the camera, and clicking it snaps the view back to north-up looking
  straight down. It respects reduced-motion and is not shown on the 2D map.

- **Reorganize the settings page into two-level sections.** The options page
  now groups related settings under always-visible sub-sections — Activity
  creation splits into *GPX capture* and *Trip report editor*; Map & GPX chart
  into *GPX chart* and *Map* — with a matching two-level sidebar. Units stay
  with the chart they govern, and the trip-report controls move beside the rest
  of activity creation. Existing deep links (#general, #capture, #map-chart,
  #beta, #github) still work.

- **Open ascent lists newest-first (optional).** A new **Newest ascents first**
  toggle in Ascent beta filters (off by default) flips a default oldest-first
  ascent list to descending as soon as it loads, using the same instant reorder
  a header click does. An explicit sort in the URL, or a column you click,
  always wins.

- **Carry the captured activity link into the trip-report field.** When you
  capture a Garmin or Strava activity, its link now lands in Peakbagger's "URL
  Link to External Trip Report" field on the draft — only when that field is
  empty, so a link you typed is never overwritten. The link is rebuilt from the
  activity id, never a stored raw tab URL. A new **External trip report link**
  toggle in Activity capture (on by default) controls it.

- **Make activity capture easier to control and more complete.** You can cancel
  an in-progress Garmin or Strava capture and immediately discard its temporary
  job, even if provider or summit requests finish later. Multi-day captures can
  now fill Peakbagger's per-day distance, gain, loss, high point, and camp rows,
  controlled by a new default-on **Ascent details** setting. Track analysis also
  preserves missing elevations as unknown instead of inventing zero-height
  points, and recognizes camping on summit-first tracks.

- **Link straight to a freshly saved ascent.** After Peakbagger confirms an
  ascent was added or saved, the success page now offers a **View the New
  Ascent** link next to "Go Back to Referring Page" — previously the new ascent
  was reachable only by hunting through the photo link's id.

- **Pipeline full-profile backups into atomic GitHub batches.** The My Ascents
  reader now continues while GitHub commits the previous group, batching up to
  ten ascents into one tree, commit, and branch update. A bounded 30-ascent /
  32 MiB in-tab buffer applies backpressure during slow uploads, ordinary files
  ride directly in the tree request, and every extension-owned GitHub writer is
  serialized before it reads the branch. Failed batches stay ready for Resume
  without another Peakbagger fetch. See the
  [pipeline deep dive](docs/profile-backup-pipeline.md).

- **Initialize empty GitHub backup repositories correctly.** The first backup
  now creates the repository marker and default branch through GitHub's
  supported Contents API before committing the ascent atomically. Brand-new
  repositories no longer retry an unsupported ref creation for every ascent.

- **Pause profile backups on GitHub errors.** A full-profile run shows the
  actionable error immediately and retains the rejected batch for Resume
  instead of counting it as a series of ascent failures. Brief repository
  conflicts get bounded, delayed retries first so GitHub propagation windows
  do not require manual intervention.

- **Keep profile backup folder names descriptive.** The verified My Ascents
  list now supplies the peak name and any omitted full date when Peakbagger's
  fetched edit form leaves those display fields empty, avoiding generic
  `undated-peak-a…` folders when better metadata is available.

- **Process an uploaded GPX on the ascent form.** Peakbagger's own Add Ascent
  page now understands a plain GPX file: a fresh form gets today's date filled
  in, and choosing a `.gpx` in the native GPS Track field swaps Preview for a
  one-click **✦ Process** button. Processing parses the file on the page (the
  raw XML never leaves it), resolves the climb's timezone offline from the
  track's start, finds summits along the corridor in Peakbagger's database,
  and fills the form with the same derived values activity capture computes —
  attaching a privacy-reduced ≤3,000-point copy of the track (large files stop
  hitting Peakbagger's point limit) and running GPS Preview exactly once.
  Multi-peak traverses get a summit picker that can open the other ascents as
  prepared draft tabs with capture's date-suffix and Trip Info coordination; a
  bound peak the track only brushes is offered as an explicit
  closest-approach "use anyway" choice. Review and Save stay manual.

- **Back up ascents to GitHub.** An opt-in feature that saves each ascent to a
  GitHub repository you control. Turn it on in Settings and connect once via
  GitHub's device flow (only the app's public client id ships — no secret, no
  token to paste), then pick a single repository on GitHub's own installation
  page. After you save an ascent, a **Back up to GitHub** button on the ascent
  page commits one folder per ascent — the trip report as real Markdown, every
  entered field as versioned `ascent.json`, and Peakbagger's stored GPS track —
  as a single atomic Git Data commit; re-saving re-syncs the same folder even
  if the date or peak changed. An optional "back up automatically after each
  save" mode does the same without the click. The backup is strictly read-only
  toward Peakbagger and never clicks a Save control; the access token lives only
  in local extension storage, never synced, and never reaches a web page. The
  optional `github.com` / `api.github.com` host permissions are requested only
  when the feature is enabled. See
  [github-ascent-backup.md](docs/github-ascent-backup.md).

- **Trip-report editor rebuilt on established editors.** Rich text mode now
  runs on TipTap (ProseMirror) with a schema locked to the supported
  Peakbagger tags: live toolbar states, undo/redo, markdown-style typing
  shortcuts (`**bold**`, `# `, `1. `), table insertion with contextual
  row/column controls, an image popover, and a "more formats" panel for
  inline code, highlight, sub/superscript, small, inline quote, and text
  color. Markdown mode is now a CodeMirror source pane with GFM syntax
  highlighting beside a live preview — no more Write/Preview tabs — with
  synced scrolling, stacking vertically on narrow windows. Everything still
  converts through the same allowlisted model to Peakbagger's square-bracket
  format, and the preview remains the extension's own rendering of exactly
  what will be saved.

- **Expand trip-report media without weakening the editor boundary.** Rich
  reports can resize images and direct videos, understand Obsidian-style image
  dimensions, and embed trusted YouTube links. The conversion path preserves
  playable media, hex colors, table-cell line breaks, and portable HTML in
  Markdown reports while continuing to reject unsafe or unsupported markup.
  An optional setting can add a small Better Peakbagger credit to reports.

- **Polish the extension's first-use and settings surfaces.** The toolbar popup
  now shows a useful welcome state when no capture has started, and Settings has
  an About section with the installed version and project/support links.

- **ES-module build and development workflow.** Runtime source now uses ES
  imports and esbuild produces the unpacked `dist/` extension; browser vendor
  libraries come from locked npm dependencies instead of committed copies.
  Tests exercise built bundles and release archives package `dist/`. The
  Chromium and Firefox development commands now rebuild continuously and reload
  the extension only after every bundle and copied asset succeeds; Firefox
  mirrors that complete build into its inline-Preferences source first. The new
  [development guide](docs/development.md) documents the browser loop, page
  refresh boundary, verification, dependency, and release workflows.

## 2.2.0 — 2026-07-17

- **3D terrain on peak pages.** The 3D terrain toggle is now available on individual peak maps (`Peak.aspx`), joining ascent maps and Full Screen maps.
- **Activity capture enhancements.** GPX drafts now preserve elevation and timestamps. Added support for coordinate-only and trackless captures, improved handling of Peakbagger preview failures, and added a cached capture reset action.
- **First-use consent for 3D maps.** Added an explicit first-use consent flow before the 3D map feature fetches external elevation and map tile data.
- **Firefox fixes.** Fixed the initialization of isolated settings consumers and normalized the Control-drag gesture for 3D terrain tilt.
- **Fixed 3D time-series chaser color.**
- **Trip report editor.** The ascent form's trip report box is now a rich
  text editor with a GitHub-flavored Markdown mode and structural preview.
  Headings, quotes, emphasis/strike, links, real nested lists, tables, inline
  and preformatted code, rules, HTTPS images, and the useful Peakbagger inline
  tags all convert through one allowlisted model to the site's square-bracket
  format. Legacy line-based lists still import; `[p]`/`[div]`/`[br]` normalize
  to Peakbagger's newline convention. Unsupported embeds and unsafe HTML become
  visible text after an edit, while untouched server values and Plain mode stay
  verbatim. Reports autosave as local drafts on your device (offered back after
  a lost save, cleared on Save Ascent, expired after two weeks). Can be turned
  off in settings.

- **OSM Vector (beta) 3D map layer.** Added a new GPU-rendered vector basemap option for the 3D terrain view. Labels stay crisp and upright when the camera is tilted, sitting above the route so text remains readable.
- **Peak dots on the 3D map.** Peakbagger's native peak dots now render directly on the 3D terrain view, reusing the same data feed as the 2D map.
- **3D peak dots stay clickable at any tilt.** Tilting the 3D terrain camera
  no longer shrinks the dots' click area — near-horizontal views used to make
  them all but unclickable, because clicks were resolved through the terrain
  surface behind each dot rather than the dot itself. Clicks and the pointer
  cursor now follow exactly where each ring is drawn, at every pitch, and the
  rings keep a constant screen size like the 2D map's markers instead of
  shrinking into the distance.
- **Crisper 3D drapes.** The draped map texture no longer drops in resolution and blurs during small camera tilts.
- **3D peak dots sit on the summit.** Peakbagger's coordinates for a peak
  are often a few dozen meters off the mountain's rendered apex — invisible
  on the flat 2D map, but glaring downslope once the 3D camera tilts. Each
  dot now walks uphill on the rendered terrain to the nearby local summit,
  and stays exactly at Peakbagger's coordinates whenever no genuine summit
  is within reach — the walk is leashed both horizontally and vertically,
  so a dot never migrates onto a neighboring, bigger mountain, not even
  one whose own summit is close enough to reach. A dot's position is remembered between camera settles:
  tilting or panning never moves it (it used to wander on sharp ridges as
  the terrain detail level changed with the view), and crossing into a
  higher zoom level is the only time a finer terrain sample may refine it —
  in one hop, even when the zoom outruns the terrain download (the dot
  used to hop back to the raw database coordinate and off the summit for
  a beat whenever the finer terrain had not streamed in yet).
- **No more flicker when resizing the 3D map.** Dragging the map's resize
  handle while the 3D view is open used to blink on every step — each size
  change cleared the canvas and the repaint waited for the next frame. The
  view now repaints in the same instant it is resized.
- **Fixed 3D toggle on Full Screen maps.** Restored the 3D toggle button on Full Screen GPS maps, which was failing to appear in Chrome due to a script-injection order issue.
- **Fixed 3D toggle visibility.** The 3D toggle is now correctly hidden when the experimental 3D terrain feature is turned off in settings.
- **Fixed peak popups.** An open peak popup is now safely closed when the map's peak dots refresh.

## 2.1.0 — 2026-07-15

- **The 3D map is a one-tap toggle on the map.** The 3D/2D control now floats in
  the bottom-right corner, stacked just above the zoom controls — the way map
  apps like Gaia place it — and flips the view in place instead of sitting in the
  panel below. It lines up precisely above the zoom in both 2D and 3D (the toggle
  measures the map's zoom stack rather than guessing), and the 3D zoom is a
  two-button control matching the native 2D zoom. In 3D, the layer picker stays
  in the top-right corner so no control jumps corners when you toggle. The
  redundant "Not live conditions" caption is gone (the map still shows terrain
  shape, not live conditions — noted where it matters).
- **3D terrain on Full Screen maps.** The same floating **3D** toggle is now on
  Full Screen maps (`BigMap.aspx`), not just ascent pages. It lifts the route off
  the native 2D map onto MapLibre terrain, draping the layer you had selected, and
  restores the 2D map when you toggle back. Single-ascent maps (`t=A`) show one
  route in your preferred color; group maps (`t=G`) keep each track's own color
  so climbers stay distinguishable in 3D just like the 2D map, both with a
  matching casing. Off by default with the rest of the experimental 3D map;
  markers and peaks stay 2D-only.
- **Scroll zooms the 3D map directly.** The 3D terrain view now zooms on plain
  scroll, exactly like the native 2D map it replaces — no more ⌘/Ctrl modifier —
  on ascent pages and both Full Screen map types. An always-visible hint —
  *"Drag to pan · scroll to zoom · right-drag to tilt"* — keeps the remaining
  gestures discoverable. MapLibre's momentary full-surface overlay is suppressed
  in favor of the persistent hint. Consistent in Chrome and Firefox.
- **Steadier 3D shading.** The 3D hillshade is now anchored to the map instead of
  the camera, so a small tilt or rotate no longer swings the light across the
  terrain and flips the shading — the viewpoint moves, but the lit slopes stay put.
- **Switch the 3D drape from inside the view.** The 3D terrain view now has an
  on-map layer picker mirroring the 2D basemap menu — CalTopo, MyTopo, CalTopo
  USFS, ArcGIS World Topo / Imagery / Gray Canvas, OpenTopoMap, and OpenStreetMap
  — so you can change the draped texture without dropping back to 2D. (Peakbagger
  builds each basemap on demand with no reusable handle, so the picker offers the
  well-known layers that render as CORS-clean tiles MapLibre can sample; WMS,
  contour, and Google/Bing layers stay 2D-only, and your currently selected
  national basemap still drapes when supported.) A layer the tile provider blocks
  by CORS is detected, disabled in the picker with a short explanation, and the
  view falls back to terrain-only. The redundant "Loading 3D terrain…" banner is
  also gone — the button's own loading state is the single cue.
- **Faster 3D terrain loads.** Opening the 3D view now frames the camera on your
  route as the map is created, instead of starting on a wide placeholder view and
  re-framing only after loading — which previously fetched a throwaway tileset
  and built the terrain mesh twice for a view you never saw. The bulk of the
  load-time cost is gone; opening 3D is noticeably quicker, most visibly on
  repeat views whose DEM tiles are already cached.
- **Full Screen maps get the route casing.** Full Screen GPS maps
  (`BigMap.aspx`) now draw the configured white casing behind each native
  track and apply the configured width, matching the embedded ascent map.
  Single-ascent maps (`t=A`) also take the configured route color; group maps
  (`t=G`) keep Peakbagger's per-climber track colors. The casing is a
  non-interactive underlay, so native hover, clicks, and trip-report popups are
  untouched.
- **Snow and wildfire planning links.** Peak pages now add a NOAA NOHRSC
  modeled snow-depth map framed on the summit, and an AirNow Fire and Smoke
  Map centered nearby. Each link appears only where the service covers the
  peak's nation — snow depth in the contiguous U.S. and Alaska, fire and smoke
  across the United States, Canada, and Mexico — read from Peakbagger's own
  "Nation" row and omitted otherwise.
- **Chart times in the climb's local timezone.** The GPX analyzer's clock
  times, `Day N` boundaries, and camping-spot days now use the mountain's
  local time instead of the viewer's. The track's starting coordinate is
  resolved to an IANA timezone by a bundled offline lookup — no coordinates
  leave the page — and the stats bar names the zone: *"Times in the
  mountain's local time (PDT)"*. If the lookup fails, times fall back to a
  labelled solar-time estimate from the start longitude. See
  [docs/mountain-local-time.md](docs/mountain-local-time.md).
- **Capture follows the tab.** Starting a capture right after navigating the
  same tab to a different Garmin or Strava activity no longer returns the
  previous activity's results while the earlier capture is still finishing.
- **Keyboard map resizing can no longer exhaust settings sync.** Arrow-key
  resizing applies immediately but saves once, shortly after the last
  keystroke, instead of writing to synchronized storage on every key repeat.
- **Sort clicks are never lost.** If the ascent-list enhancement fails to
  initialize, header sort clicks fall back to Peakbagger's native navigation
  instead of being silently swallowed.
- **Clearer GPX download failures.** An ascent page whose GPS-track download
  returns an HTTP error now reports that status instead of the misleading
  "No track points found."
- **One-click 3D terrain.** The redundant per-map privacy confirmation is gone:
  after the experimental feature is enabled, choosing **3D terrain** loads the
  view immediately. The General setting now carries the complete Mapterhorn,
  selected-provider, viewed-area, and request-metadata disclosure.
- **Tighter page-world settings bridge.** Page scripts can write only the six
  GPX-analyzer-owned settings keys; feature gates, capture privacy options,
  and the theme remain writable solely from extension-owned surfaces.
- **Internals.** The pure GPX metrics pipeline moved to `src/gpx-metrics.js`
  and is shared with the background capture core, so drafted and displayed
  distance/gain math cannot diverge; analyzer UI text is built with DOM nodes
  instead of dynamic `innerHTML`.

## 2.0.0 — 2026-07-14

- **Experimental 3D terrain maps.** An off-by-default General setting adds an
  explicit 3D terrain choice to ascent maps. The route is rendered in an
  extension-owned MapLibre frame, with a compatible selected Peakbagger map
  draped over the terrain when its provider supports cross-origin WebGL tiles.
  Loading 3D sends elevation-tile coordinates for the viewed area to
  Mapterhorn, a third-party DEM service, and may send map-tile requests to the
  selected map provider; no 3D request occurs until the user enables the
  experiment and chooses **Load 3D terrain**.
- **Bounded terrain caching.** Successful Mapterhorn DEM tiles use a dedicated,
  best-effort on-device cache with a 512 MB default and a configurable
  0–2,048 MB limit. Settings shows the current cache size and hides the cache
  controls while experimental 3D maps are disabled. Browser eviction, quota
  pressure, and corrupt entries safely fall back to the network.
- **Peak planning links.** Peak pages now provide restrained shortcuts to Windy
  weather and Copernicus satellite imagery for the displayed coordinates,
  while malformed or ambiguous coordinates fail closed.
- **Native Full Screen GPS tracks preserved.** Full Screen Maps keep
  Peakbagger's original route colors, hover highlights, click details, and
  multi-track behavior while applying the configured route width.
- **No flash on dark Settings pages.** The options page now applies its cached
  theme synchronously before its stylesheet loads, then reconciles with the
  authoritative synchronized setting.
- **Capture details, under user control.** New Activity capture settings can
  retain GPX waypoint coordinates and names (on by default), create and
  sequence Peakbagger Trip Info for multiple selected summits, and fill
  wilderness nights for an overnight single-ascent capture. Waypoints share
  Peakbagger's 3,000-point limit with the reduced track; all other waypoint
  fields remain excluded.
- **Clearer Settings organization.** Preferences are now grouped into General,
  Activity capture, Map & GPX chart, and Ascent beta filters so each control is
  discoverable by the surface it affects.
- **Map-first GPX layout.** The elevation chart now sits directly below the
  ascent map and its waypoint legend, before Peakbagger's full-screen map link,
  GPS-track warning, and GPX download link.
- **Optional map-layer memory.** A new off-by-default setting remembers the
  last layer chosen in Peakbagger's native map control and restores it on later
  ascent maps. Unknown or unavailable layer IDs fail closed to the site default,
  and disabling the preference forgets the saved layer.
- **Resizable GPX maps.** Ascent maps preserve Peakbagger's original 450 × 450
  px size by default and can be resized from a keyboard-accessible lower-right
  grip up to the full parent width. Width and height are bounded, saved across
  ascent pages, editable in Settings, and resettable to the original size.
  Leaflet is notified after each resize so tiles and overlays reflow correctly.
- **More visible GPX routes.** The ascent-page analyzer now draws a configurable
  route and wider casing, defaulting to 5 px red over 9 px white. Colors are
  available beside the chart and all four appearance values are in Settings.
  The non-interactive, extension-owned layers preserve GPX segment breaks,
  remain behind Peakbagger's native route and markers, and are recreated after
  map-iframe reloads. Unsupported or pathological tracks leave the native map
  unchanged.
- **Correct same-day ascent suffixes.** Draft filling no longer writes encounter
  time into Peakbagger's suffix field. Only selected summits sharing an ascent
  date receive `a`, `b`, … in track-encounter order; singleton dates remain
  blank, and suffixes stay stable even though draft tabs open by confidence.

## 1.4.0 — 2026-07-13

- **Garmin/Strava activity capture.** Clicking the toolbar icon on an owned
  activity verifies the signed-in viewer against the activity author and an
  owner-only edit control before the GPX export is accessed.
- **Confidence-ranked Peakbagger drafts.** Full-resolution, segment-aware
  analysis detects Strong and Probable summit encounters; Possible and Weak
  candidates stay hidden. Strong matches start selected and Probable matches
  remain opt-in.
- **Private GPX Preview workflow.** Draft tabs are grouped as “Peak Drafts,”
  prefilled, and sent through Peakbagger's Preview step without ever clicking
  Save. The uploaded GPX contains only reduced latitude/longitude trackpoints,
  with health, device, time, elevation, waypoint, route, and extension data
  removed.

## 1.3.0 — 2026-07-10

- **Test fixtures: real (masked) captures replace the Wayback ones.** The
  `pid=2296` Mount Rainier PeakAscents fixtures and the home page are now saved
  from the live site instead of the Wayback Machine, and four new whole-page
  fixtures were added (two peak pages, a climber home page, a climber ascent
  list). Every capture came from a signed-in session, so all of the account
  holder's identity is masked: real name → a pseudonym, real climber/ascent ids
  → fakes, and external social links (Strava/Instagram/etc.) → placeholders,
  with the personal pages fully genericized (peaks, dates, ranges). New
  `test/project/fixtures-privacy.test.mjs` fails the build if a raw identifier reappears
  (the banned identifiers are stored only as salted hashes, so the guard itself
  discloses nothing). Golden chip counts updated for the larger (~4,145-row)
  Rainier capture; the smaller peak fixtures (21500/8241/1039) stay as Wayback
  captures.
- **Test fixtures are self-contained.** Every fixture's `pb.css` stylesheet
  `<link>` is replaced with an inline `<style>` block (from a Wayback `id_`
  capture of `pb.css`), and dead MHTML `cid:` stylesheet links are dropped, so
  fixtures render and test without referencing the live site.
- **GPX chart: default-series setting.** New options-page control chooses which
  elevation curve the ascent-page chart shows on load — both, distance only, or
  time only (`chartDefaultSeries`, default both). Only the *initial* visibility
  is bound to the setting: the chart legend still toggles either series for the
  current view, and that peek no longer persists, so it can't quietly change the
  preference. Applies live to open ascent tabs.
- **Dark mode: self-healing stylesheet injection.** `data-bpb-theme` was set
  unconditionally, but the dark stylesheet was injected once and gated on
  `window.BPBDarkCSS` — so any timing where that one-shot was skipped left the
  attribute set with no sheet, which renders the self-themed GPX chart dark on
  an otherwise-light page (the reported "dark only in the chart on Chrome";
  reproducible when an unpacked build is reloaded with Peakbagger tabs open).
  `src/theme/theme.js` now injects the sheet through an idempotent `ensureSheet()`
  tied to every `apply()`, so the authoritative settings read and every live
  toggle re-assert the sheet — the attribute can no longer exist without it. New
  `test/theme/theme-inject.test.mjs` locks in the invariant.
- **Instant date sort: both directions clickable, and no premature reload.**
  The active-direction header link is no longer made inert — both "Ascent Date"
  and "[sort desc]" stay live, clickable links at all times (the active one is
  marked with the ▲/▼ arrow and bold, not disabled), so either order is always
  one click away. Separately, the sorter now wires up synchronously *before* the
  awaited settings read, and a capture-phase click guard installed at
  `document_start` holds any header sort-link click made during page load — on a
  ~4,000-row list the header is clickable long before the filter bar appears —
  and replays it in the DOM instead of letting it fire a full server reload. The
  guard keys on the row set, so year-jump / metric-toggle links (different
  `y=`/`u=`) are left to navigate normally. The ascent-list content script now
  runs at `document_start` (deferring its DOM work to `DOMContentLoaded`).
- **Removed the "Default minimum trip-report words" setting** from the options
  page. It duplicated the ascent list's inline `≥ N words` control while adding
  a second place to keep in sync, for little benefit. The Trip report chip's
  threshold now persists on its own in the page's `localStorage` (alongside the
  chip on/off states), so it is still remembered across visits — just edited in
  one place. The `defaultMinTrWords` field is gone from `chrome.storage`; the
  configurable "Has beta" definition (with its own `betaTrMinWords`) is
  unchanged.

## 1.2.1 — 2026-07-10

Dark mode polish: kill the flash for good, fix the washed-out header, and guard
contrast with a test.

- **Dark mode flash, finished.** 1.2.0 made the `data-bpb-theme` attribute
  land synchronously, but the dark stylesheet itself was still injected through
  the manifest `content_scripts.css` array — a separate renderer channel that
  doesn't reliably apply before first paint (Brave, cache-served loads), so the
  flash persisted. `src/theme/theme.js` now injects the sheet from JS as a `<style>`
  in `<html>` at `document_start`, in the same synchronous tick that sets the
  attribute — the approach Dark Reader uses. The rules moved from
  `src/site-dark.css` (removed) to `src/theme/site-dark-css.js` as `window.BPBDarkCSS`;
  the manifest no longer uses a `css` entry. Details in
  `docs/dark-mode-flash.md`.
- **Legible header banner.** The site header sits on the (light) `header.jpg`
  photo with its title + nav links set to inline `color:black`. The theme's
  global `a { color: … }` was overriding that black with the light-on-dark link
  color, washing the links out over the photo. `.mainbanner a` / `.mainmenu a`
  are now re-darkened to `#000`.
- **WCAG AA contrast guard.** New `test/theme/dark-contrast.test.mjs` parses the
  shipped dark stylesheet and asserts every text/background pair meets WCAG 2.1
  AA (4.5:1 normal, 3:1 large), grounded against the captured fixtures. Fixing
  the pre-existing failures nudged a few muted colors lighter (placeholder,
  filter label/count) — no visible change, now compliant. Added a home-page
  capture (`test/fixtures/pages/home-default.html`) so the header is covered.

## 1.2.0 — 2026-07-10

Instant date sorting, a user-defined "has beta", and a dark mode fix.

- **Instant Ascent Date sort** on the ascent list: the header's
  `Ascent Date` / `[sort desc]` links now reorder the table in the DOM
  (milliseconds, no page reload). Implemented as a reversal of the served
  order — sections and rows within sections — so `Unknown`/malformed dates
  keep their backend ordering. The URL is rewritten via
  `history.replaceState` so reload/share reproduce the view, and a ▲/▼
  arrow now marks the active sort direction (the site never showed one).
  Views where the links would change the row set (non-date sorts, the
  default "Most Recent Year" page) still navigate normally.
- **Configurable "Has beta"**: new options-page group choosing which
  signals the chip counts — trip report with **≥ N words** (its own
  threshold, separate from the Trip report chip's), GPS track, external
  link. Defaults match the old hardcoded rule; at least one signal must
  stay checked. Changes apply live to open tabs (count and tooltip
  included).
- **Test infrastructure**: raw `PeakAscents.aspx` fixtures captured from
  the Wayback Machine (`test/fixtures/peakascents/`, provenance in its
  README) and a jsdom harness (`npm test`) running the real content
  scripts against them — no live-site access needed for development.
- **Fixed the flash of the light page on load with dark mode enabled**
  (most visible in Brave). `src/theme/theme.js` now mirrors the theme preference
  into page `localStorage` and applies it synchronously at `document_start`,
  before first paint, instead of waiting for the async `chrome.storage` read
  (which stays authoritative and reconciles afterwards). Details in
  `docs/dark-mode-flash.md`.

## 1.1.0 — 2026-07-09

Site-wide dark mode and a centralized settings page.

- **Options page** (`options/`) backed by `chrome.storage.sync`: units
  (auto / imperial / metric), theme (follow system / light / dark), and the
  ascent filter's default minimum trip-report words. Changes apply live to open
  Peakbagger tabs.
- **Dark mode** across all of Peakbagger via `src/theme/theme.js` (sets
  `data-bpb-theme` on `<html>`) and `src/site-dark.css` (dark rules scoped under
  that attribute, injected but inert until enabled). The GPX chart and filter
  bar theme themselves to match.
- **Settings bridge** (`src/settings/bridge.js`): the MAIN-world GPX analyzer can't read
  `chrome.storage`, so it exchanges settings with the isolated world over
  `window.postMessage`. Units and theme now come from the shared settings; the
  in-chart unit dropdown and the filter's word input write back to the same
  store instead of page `localStorage`.
- The in-chart unit dropdown and the filter word threshold are now centralized
  (chip on/off states still persist per-visit in `localStorage`).
- Expanded the README into an architecture deep-dive (content-script worlds, the
  bridge, GPX metrics, the Leaflet map-hover injection, dark mode).

## 1.0.0 — 2026-07-09

Initial release as a standalone Chrome + Firefox extension (Manifest V3).

Migrated from two Tampermonkey userscripts, previously maintained in
`wilmtang/tampermonkey-scripts`:

- **Peakbagger GPX Analyzer** (was v13.13) → `src/gpx/gpx-analyzer.js`, running in
  the page's main world with Chart.js 4.5.1 now vendored locally instead of
  pulled from a CDN.
- **Peakbagger Ascent Beta Filter** (was v0.1.0) → `src/ascent/ascent-filter.js`,
  running as an isolated content script.

Feature behavior is unchanged from the userscripts. Because both features read
and write the same page-origin `localStorage` keys (`pb_gpx_unit_pref`,
`pbAscentBetaFilter.v1`), existing preferences carry over seamlessly for anyone
switching from the userscripts to the extension.
