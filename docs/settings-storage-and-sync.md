# Settings storage, export, and sync

Maintained report, updated **2026-11-08** for the implementation following the
storage audit (package version **4.0.2**, unreleased changes). This describes the
repository, not necessarily the extension installed in a particular browser.
The [remediation ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/settings-portability-remediation.md) records
commits, verification, intentional boundaries and remaining live checks.
The [custom-layer follow-up](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/custom-layer-settings-audit-2026-10-25.md)
records the centralized manager and version 6 backup/restore audit.
The [custom-layer private relay](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/custom-layer-private-relay-2026-10-26.md)
records the schema 7 private parameter transfer and validation audit.

## Current policy

- **71 portable preferences** live in `storage.sync.bpbSettings`, travel in
  settings JSON files, and can be backed up to GitHub's `settings.json`.
- **Thirteen device settings** live in `storage.local.bpbDeviceSettings`. Map size,
  terrain cache budget, the Maptoolkit choice, standalone basemap fallback, GitHub transfer choices and automatic Instagram loading stay on this installation.
  Settings files and GitHub restores cannot enable them on another device.
- **Experimental feature switches** share that device record. Settings files
  carry them; browser sync and GitHub backups never do.
- **Weather, overlay and photo-tool preferences now travel with settings.**
  Their legacy local values migrate only when no synced choice exists.
- **Automatic GitHub transfers start off on new installations.** Existing local
  connections preserve explicit choices. Missing legacy choices stay off, even
  when another device has already migrated. Settings backups and manual climber
  list backups require review before replacing a first-seen or externally changed file.
- **Custom favorites and ignored climbers have independent JSON files.** They
  remain separate from settings; importing them needs no GitHub connection.
- **Credentials remain local.** Manual settings files include them only with
  the unchecked-by-default **Include saved credentials (ImgBB, Open-Meteo, GitHub and Garmin)**
  option. GitHub settings backups never include credentials.
- **Custom map sources are backed up with settings.** Public definitions and
  opacity stay in a separate local registry (`storage.local`) and travel in
  settings files and GitHub settings backups. Private definitions and query
  parameters live in extension-origin IndexedDB (`bpb-private-map-sources-v1`)
  and travel by default in manual settings files (`privateCustomLayers`), but
  are excluded from GitHub backups and browser sync. Restoring a backup or an
  older file without private parameters marks those sources reconnect-only.
  Saving/restoring never enables layers on a map or grants host permissions.

## Settings links and navigation

Settings URLs retain their subsection anchors, including on refresh and browser
Back/Forward. The navigation owner explicitly aligns the scrolling content pane
after document restoration; the sidebar highlight alone is not proof of a
correct landing. A subsequent preference update preserves the reader's manual
scroll position. `npm run verify -- settings-navigation` exercises these paths
in the packaged Chrome and Firefox pages.

## Transfer matrix

“Local” means one browser profile or site origin, not every browser on the same
computer. “Settings file” means **Export settings**, not a complete profile backup.

| Data | Storage | Browser sync | Settings file | GitHub / separate file |
| --- | --- | --- | --- | --- |
| 71 portable preferences | `storage.sync.bpbSettings` | Eligible | Yes | `settings.json`: push and explicit restore |
| Thirteen device settings and the installation type | `storage.local.bpbDeviceSettings` | No | No | No |
| [Experimental feature](#experimental-features) switches | `experimentalFeatures` in the same device record | No | Yes, `experimentalFeatures` | Never in GitHub settings backup |
| Custom map sources and opacity | `storage.local.bpbCustomMapOverlaysV1`, `bpbCustomMapOverlayPreferencesV1` | No | Yes, `customLayers` | `settings.json`: push and explicit restore |
| Private map definitions and query parameters | IndexedDB `bpb-private-map-sources-v1` (`records`) | No | Yes, `privateCustomLayers` by default | Excluded from GitHub settings backup (restores require local reconnection) |
| ImgBB API key | `storage.local.bpbImgbbAuth`, with non-secret `bpbImgbbKeyed` flag | No | Credential opt-in only (flag is not transferred) | Never in GitHub settings backup |
| Open-Meteo API key | `storage.local.bpbOpenMeteoAuth`, with non-secret `bpbOpenMeteoKeyed` flag and `bpbOpenMeteoIssue` declined-request note | No | Credential opt-in only (`apiKeys.openMeteo`; flag and note are not transferred) | Never in GitHub settings backup |
| GitHub token and repository | `storage.local.bpbGithubAuth` | No | Credential opt-in and complete connection only | Never in GitHub settings backup |
| Garmin Personal API key | IndexedDB `bpb-garmin-v1` | No | Credential opt-in only | Never in GitHub settings backup |
| Garmin account binding, import consent, inbox/history | Same Garmin database | No | No | No |
| Custom favorite climbers | `storage.local.bpbFavoriteClimbers` | No | No | Standalone JSON; `favorite-climbers.json` backup/restore and optional two-way sync |
| Ignored climbers | `storage.local.bpbIgnoredClimbers` | No | No | Standalone JSON; `ignored-climbers.json` backup/restore and optional two-way sync |
| Photo catalog and annotation projects | IndexedDB `betterPeakbaggerPhotos` | No | No | Per-photo project files; `photo-library.json` metadata/project recovery |
| Original/thumbnail image bytes and ImgBB deletion URLs | Same photo database | No | No | Excluded from GitHub photo recovery; rendered image downloads are separate |
| Report drafts | Extension-local draft store | No | No | Separate draft download; saved ascent/report backup is another workflow |
| Page layout/filter state, caches, job state, bookkeeping | Local, session, IndexedDB or memory | No | No | Excluded from settings and list files |

Browser sync is the browser's extension-storage service. Chrome requires Chrome
sync; desktop Firefox requires its Mozilla account's **Add-ons** sync. They are
separate services, so Chrome-to-Firefox transfer uses files or GitHub restore.
See the [Chrome storage documentation](https://developer.chrome.com/docs/extensions/reference/api/storage#sync)
and [Mozilla storage.sync documentation](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/sync).

Device-only edits leave browser sync untouched. The extension writes portable
preferences as one storage item. Its worker
serializes local patches, but does not implement a cross-device, per-field
merge. Simultaneous edits on different devices remain subject to browser sync
conflict semantics; see [Mozilla's synchronization process](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/sync#synchronization_process).
This limitation is distinct from the guarded GitHub file replacement below.

## Complete portable-settings inventory

Every key below is browser-sync eligible, settings-file exportable, and
GitHub-settings-backup eligible. The inventory is the 71-key `PORTABLE_KEYS`
allowlist in the [single settings schema](../src/settings/settings-schema.ts).

| Group | Exact keys |
| --- | --- |
| Theme and units (7) | `theme`, `units`, `distanceUnits`, `elevationUnits`, `temperatureUnits`, `precipitationUnits`, `windUnits` |
| Peak cards (9) | `showSunMoon`, `showWeather`, `showSnotel`, `peakCardOrder`, `peakCardColumns`, `peakSunCollapsed`, `peakWeatherCollapsed`, `peakCloudCollapsed`, `peakSnowCollapsed` |
| Capture and draft filling (6) | `retainWaypoints`, `removeGpxTimestamps`, `fillAscentDetails`, `fillTripInfo`, `fillWildernessNights`, `fillExternalUrl` |
| Garmin inbox preferences (6) | `enableGarminInbox`, `showInboxToolbarCount`, `garminCheckHours`, `garminRecentDays`, `garminHistoryStart`, `garminActivityTypes` |
| GPX chart (1) | `chartDefaultSeries` |
| Report editor (4) | `enableReportEditor`, `addReportCredit`, `reportEditorMode`, `reportImageWidth` |
| Route appearance (4) | `mapRouteColor`, `mapRouteWidth`, `mapRouteCasingColor`, `mapRouteCasingWidth` |
| Terrain (1) | `enable3dMap` |
| Remembered base layer (2) | `rememberMapLayer`, `mapLastLayer` |
| Map providers and peak links (3) | `mapProviderOrder`, `mapProvidersEnabled`, `peakLinkOrder` |
| Ascent-list ordering (3) | `betaPeakFilterOrder`, `betaPersonalFilterOrder`, `betaSortDateDesc` |
| Favorites behavior (2) | `favoritesSource`, `removeFavoriteWhenBuddyRemoved` |
| Definition of “Has beta” (4) | `betaTr`, `betaTrMinWords`, `betaGps`, `betaLink` |
| Weather model, metric and layout (8) | `ascentWeatherCollapsed`, `bpbPeakWeatherModelPast`, `bpbPeakWeatherModelForecast`, `bpbSummitCloudModel`, `bpbPeakWeatherHourlyMetric`, `bpbAscentWeatherModel`, `bpbAscentWeatherColumn`, `bpbAscentWeatherSlot` |
| Overlay opacity, public-land categories, cell carriers and Strava sports (1) | `bpbMapOverlayOpacityV1` |
| Photo-tool appearance defaults (10) | `bpbPhotoSharedStyle`, `bpbPhotoTool:route`, `bpbPhotoTool:drawing`, `bpbPhotoTool:bolt`, `bpbPhotoTool:anchor`, `bpbPhotoTool:piton`, `bpbPhotoTool:rappel`, `bpbPhotoTool:belay`, `bpbPhotoTool:pitch`, `bpbPhotoTool:text` |

These preferences contain bounded identifiers, style values and choices, not
weather coordinates/results, activity data, annotations or credentials.
`showInboxToolbarCount` is a display choice with no data or consent attached, so
it travels like the other inbox preferences; the count itself stays local.
Garmin's synced feature gate does not replace its local key, Peakbagger account
binding or processing consent. Active overlays and selected weather map points
remain page state. Photo styles already applied to a project also travel with
that project's separate transfer.

## Device settings and other local preferences

The versioned device record contains these sixteen schema-owned values:

| Group | Exact keys | Policy |
| --- | --- | --- |
| Ascent map dimensions (2) | `mapViewportWidth`, `mapViewportHeight` | Retain per-device sizing |
| Terrain cache budget (1) | `terrainCacheLimitMb` | Retain per-device capacity; actual tiles stay local |
| Slope angle source (1) | `slopeSource` | `aws` or `usgs`, default `aws`. Decides which provider receives viewed areas, so only Settings on this device can write it. A synced value is ignored, and it is never transferred |
| Standalone map panel width (1) | `peakMapPanelWidth` | Retain per-device layout; `null` follows the window; never transferred |
| Ascent/report GitHub backup (3) | `enableGithubBackup`, `autoGithubBackup`, `removeGithubBackupOnDelete` | Default off; `autoGithubBackup` follows `enableGithubBackup`; disabling backup clears deletion mirroring |
| Companion automatic backup settings (3) | `autoSettingsBackup`, `autoPhotoLibraryBackup`, legacy `autoFavoritesBackup` | Settings and photo backup default off. The old favorites value seeds local sync consent once |
| Basemaps (2) | `rememberedAscentMaptoolkit`, `peakMapLayerFallback` | A successful Maptoolkit choice applies to all compatible 2D maps in this profile, including choices made in earlier versions. A synced opt-out clears both local values. The standalone map keeps its last compatible choice when a Peakbagger-only layer is saved. The native layer ID remains portable. |
| Instagram loading (1) | `loadInstagramAutomatically` | Default off; only this device may opt into provider contact without a per-post click |
| Experimental features (2) | `experimentalFeatures`, `developmentInstall` | Explicit choices for [experimental features](#experimental-features), and whether this is a development install. The installation type is never exported or imported. |

Other local state has separate owners and does not belong in a settings file:

| State | Exact key / owner | Reason |
| --- | --- | --- |
| Climber-list sync consent and baselines | `bpbFavoritesSyncState`, `bpbIgnoredSyncState` in `storage.local`; [sync controller](../src/background/climber-list-sync.ts) | Device connection, reviewed merge baseline and interrupted-transfer state; new consent defaults off |
| Photo canvas dimensions | `bpbPhotoViewport` in `storage.local`; [photo editor](../photos/photos.ts) | Device layout |
| Peak report favorites-only filter | `bpbPeakReportFilter.favoritesOnly` in `storage.local`; [ignored store](../src/background/ignored-store.ts) | Current viewing preference, separate from list membership |
| Active ascent chips, selected ascent month and Trip report chip threshold | `pbAscentBetaFilter.v1` in Peakbagger `localStorage` ([ascent filter](../src/ascent/ascent-filter.ts)) | Shared across visits on the same site. Peak and personal filter orders, including the month selector’s position, and the “Has beta” definition are portable. |
| Ascent and peak table splits | `pbAscentTableSplit.v1`, `pbPeakTableSplit.v1`; [column persistence](../src/ui/column-resize.ts) | Device layout |
| Peak-page map dimensions | `pbPeakMapViewport.v1`; [peak map](../src/maps/peak-map.ts) | Device layout |
| Basemap selection time | `bpbMapChoiceAt` in `storage.session`; [settings](../src/settings/settings.ts) | Orders overlapping choices across worker restarts until the browser session ends |
| Theme startup mirrors | `bpbThemePref` in page/panel `localStorage`; [theme](../src/theme/theme.ts), [panel theme](../src/theme/panel-theme.ts) | Mirror of portable `theme`, not a separate theme choice |
| Garmin consent and account | `connection.enabled`, `connection.cid` in [Garmin store](../src/garmin/garmin-store.ts) | Per-device authorization; key transfer does not copy it |
| Custom overlay cleanup debt | `bpbCustomOverlayCleanup` in `storage.local`; [custom overlay store](../src/background/custom-overlay-store.ts) | Pending source IDs for deferred private record cleanup on deletion |
| Provider request budgets | `budget:<host>` in IndexedDB `bpb-private-map-sources-v1`; [custom private store](../src/background/custom-private-store.ts) | Device-local hourly/daily request counters |

## Experimental features

[`src/settings/experimental-features.ts`](../src/settings/experimental-features.ts)
is the one list. Settings → General → Experimental is generated from it, and
each feature asks `experimentalFeatureEnabled(settings, id)` before it shows
anything or contacts a provider.

| Field | Effect |
| --- | --- |
| `name`, `description` | Text in Settings |
| `category` | How the interface marks the feature as experimental: `card`, `page` or `mapLayer`. See [the design language](design-language.md#experimental-features). |
| `layer` | For `mapLayer` only: the overlay's ID in `MAP_OVERLAY_IDS`. |
| `customerFacing` | `false` keeps the feature to development installs and out of Settings. `true` offers a switch in store installs. |
| `defaultOn` | Whether a customer-facing feature starts on. |

A development install is one the browser reports as `development` through
`management.getSelf()`: unpacked in Chrome, temporary in Firefox. The worker
records it at install, update and browser start, because content scripts cannot
ask. Every feature is on there, and Settings shows the switches locked. If the
browser gives no answer, the install behaves like one from a store.

Only explicit choices are stored, so changing `defaultOn` later still reaches
people who never touched the switch. The two device keys are read only from
`storage.local`; values under those names in browser sync are ignored. Neither
affects GitHub payloads or the signature which triggers automatic backup.
**Export settings** writes every customer-facing switch in a top-level
`experimentalFeatures` section, and import changes only the switches listed.
Older versions ignore that section, so the transfer schema stays at v7. The file
also repeats Summit Cloud Cover as `settings.showSummitCloud`, which they read. A
GitHub backup carries neither: restoring a new one into an older version derives
that old switch from `showWeather`.

- **Add a feature:** add an entry, gate the feature on its ID, then mark it with
  `markExperimental(host, id)`. The page must load `css/experimental-mark.css`.
  A feature with its own page must gate the page too, because a bookmark can
  open it: see [`peak-map-gate.ts`](../src/maps/standalone/peak-map-gate.ts).
  A map overlay needs only its entry: with `category: 'mapLayer'` and its `layer`,
  every Overlays menu gates it, marks it and finds it under "experimental". If
  the worker fetches its tiles, gate that route too.
- **Graduate or remove one:** delete its entry and its gate. Stored choices for
  unknown IDs are dropped.

Summit Cloud Cover was the synced `showSummitCloud` before this list. The first
migration on each device turns an old opt-out, including one inherited from
`showWeather`, into a local choice. The old synced value is left in place, unused,
so devices that update later still honor it. On a new device the choice stays
undecided until synced settings are seen, because they can arrive after installation.
The device record carries `legacyChoicesPending` until then, so switching another
feature first does not hide the old opt-out. The related
`bpbSummitCloudModel` preference remains portable.

## Migration and settings files

[Settings storage](../src/settings/settings.ts) reads the portable and device
records through the same schema. Worker-owned writes serialize the two stores,
retain device choices on replacement, and report persistence failures. Failed
authoritative reads cannot become default-filled export or preservation data.

On upgrade, existing local weather, overlay and tool defaults migrate into
portable settings only when their synced key is absent. Existing synced choices
win. Legacy chip orders migrate on a list visit when no synced order exists.
Orders that predate the month selector keep their sequence with the selector
appended. Settings exports use explicit defaults for unconfigured orders. Old local preference
keys may remain as migration inputs, but current edits use the portable store.
Fresh installation does not publish a default-filled `bpbSettings` item.

Legacy GitHub toggles are preserved only for an existing local token/repository
when creating the device record. Fresh devices cannot inherit transfer consent
from browser sync. An existing ignored-sync record retains its choice. Favorites sync starts
from the legacy device-local favorites backup choice. Legacy
map dimensions/cache budget seed the device record; later sync changes cannot
replace it. [Settings migration](../src/settings/settings.ts) and
[connection selection](../src/background/github-routes.ts) enforce this boundary.

[Settings transfer schema v7](../src/settings/settings-transfer.ts) exports
portable keys, a `customLayers` envelope, and (for manual settings file exports)
matching `privateCustomLayers`. It still reads supported v1–v6 files, stripping
their old device and transfer values. Import replaces the portable snapshot after
confirmation: missing portable keys receive cleaned defaults, unknown keys are
excluded, and destination device settings stay unchanged, except for the
[experimental switches](#experimental-features) a file lists. Applied portable
settings can subsequently propagate through browser sync.

### Custom map layer management and transfer

**Custom map layers** is a subsection of **Map & GPX chart**, after **Map** and
before **Send GPX**, with a matching nested sidebar link. The established
`#custom-map-layers` URL still opens this group. Add/Edit opens the packaged
editor in a modal; the saved list shows format, provider host, opacity, Edit/Delete and
Move up/down controls. The top saved row renders above the rows below it in both
map modes. Reordering preserves source revisions and active map selections,
rejects stale writes, and is included in backup signatures and exports.
Both the manager and an open editor follow stored light/dark/system theme
changes. The former standalone editor URL redirects to the central section.
The map's compact **Add custom layer…** link opens this section with a trusted
activation; it never opens an inline setup form. **Check source** reads TileJSON
in Options. Actual tile availability and CORS status appear when the user
enables the source on a map.

Schema 7 writes `customLayers: {schemaVersion: 1, sources, preferences}` beside
`settings`, using the [shared source schema](../src/maps/custom-overlay-schema.ts).
It includes configured URLs/public keys, bounds, native zoom/provenance,
coordinate scheme, raster size, attribution, simple style rules and saved
opacity. It excludes selections, previews, tile/feature bytes and probe locations.
Local source revisions are normalized for transfer and rebased on restore.

For manual settings file exports from Options, Schema 7 additionally writes
`privateCustomLayers: [{ source, parameters }]` by default, containing the
private provider definitions and query parameters from IndexedDB
`bpb-private-map-sources-v1`. These are unencrypted parameters; GitHub settings
backups deliberately exclude `privateCustomLayers` so remote repositories keep
their credential-free contract.

File import and GitHub restore preview the replacement layer count before
confirmation. When private layers are present in a settings file, the import
dialog explicitly notes: *"Includes private map URLs and request parameters.
Loading still requires provider access and a fresh map approval."* An included
empty library deliberately clears saved layers; v1–v5 files and other files
without `customLayers` leave the destination library alone. Restoring a v6 file
or GitHub backup removes existing private definitions for restored sources,
marking them reconnect-only. Schema 7 validates that each private entry matches
a restored public descriptor. Malformed sources reject the entire file before
writes. Registry replacement, opacity, and private definitions commit together
through the worker's serialized store; concurrent edits block replacement, and
a later credential failure attempts a conditional rollback that preserves newer
edits and restores prior private definitions. Restore increments the library
generation so open maps clear their selections and cannot silently request a
restored provider. It does not fetch providers, grant browser host permissions,
or enable layers on a map. Provider request budgets (`budget:<host>`) and
in-session map approvals never transfer.

GitHub signatures and overwrite reviews include definitions and opacity;
source-only changes schedule automatic settings backup when that device's
existing opt-in is enabled. Runtime cache/probe activity never schedules backup.
No new automatic transfer consent is enabled by adding or restoring layers.
An unreadable/corrupt registry blocks export/backup rather than exporting an
apparently empty library. Public repository contents and Git history can expose
source URLs and their public URL keys, independently of the credential checkbox.

The default settings file has no `apiKeys` or `githubConnection`. Credential
opt-in adds `apiKeys.imgbb` and `apiKeys.garmin` (including explicit null for a
missing key), and a complete GitHub connection's token and repository owner,
name and available numeric ID. These are unencrypted secrets. Account caches,
authorization epochs, access tokens, browser permission grants and Garmin
processing consent do not transfer.

On import, omitted credentials preserve the destination; an explicit null API
key removes that key. Included GitHub and non-null Garmin credentials require
host access and validation. A fresh Garmin key import leaves import consent off;
existing destination consent remains its own choice. GitHub connection imports
retain destination transfer settings. See the [manual file routes](../src/background/settings-file-routes.ts)
and [Garmin import handling](../src/garmin/garmin-imports.ts).

## Climber-list files

**Climber lists → Favorites → Custom list** and **Climber lists → Ignored** each
provide **Export JSON** and **Import JSON…**. Each file contains one complete
list, capped at 1,500 entries and 2 MiB. No GitHub connection is needed.

Import validates the kind, schema, every entry and duplicates, then previews the
replacement counts. **Replace list** uses the worker's expected signature (and
ignored-list revision). A concurrent edit requires renewed review. Favorite /
ignored / Buddy membership rules still apply. Empty files are valid intentional
replacements; a wrong-list file, even empty, is rejected. Existing GitHub favorite
files without a `kind` field remain compatible.

List files exclude Buddy cache/owner metadata, native Buddy membership, settings,
credentials, sync baselines and filter state. Import never edits Peakbagger's
Buddy List. List sync, if already enabled on this device, can transfer the resulting list change. See [file formats](../src/favorites/climber-files.ts),
[file controls](../options/climber-files.ts), and [list policy](../src/background/climber-list-policy.ts).

## GitHub behavior and overwrite protection

| File / feature | Automatic behavior after device opt-in | Restore / reconciliation |
| --- | --- | --- |
| `settings.json` | Push portable settings plus custom sources/opacity | Explicit replacement of portable settings and included custom library; no automatic pull or per-key merge |
| `favorite-climbers.json` | Two-way sync after setup | Merge independent edits and review membership conflicts or remove-versus-edit changes |
| `ignored-climbers.json` | Two-way sync after setup | Merge independent changes and review conflicting edits or membership |
| `photo-library.json` | Push/merge catalog metadata and projects | Explicit restore preview; excludes original pixels, thumbnails and deletion URLs |
| Saved ascent/report folders | Backup after saves when locally enabled | Separate archive workflow; never clicks Peakbagger Save |

Settings retains its trailing alarm and watchdog, but remote replacement
now compares the remote file with the current local signature and this device's
last acknowledged baseline. A first-seen different file or a changed remote file
pauses for explicit replacement review. Automatic work records a review-needed
state. Malformed/newer remote files cannot be overwritten as if they were empty.
Applying a settings restore acknowledges the restored text as the baseline, so
the next backup replaces it without review even when the restored local copy
cannot match it exactly. A remote change made after that read still pauses.
Adoption is refused when the repository or connection changed after restore.

List sync keeps a separate common baseline and interrupted-upload journal for
each list. The worker checks the connection and the reviewed local and remote
snapshots before applying a replacement. See [Climber lists](climber-lists.md).

For migration, connect the destination with automatic transfers off, restore the
desired settings/lists, then choose which automatic transfers to enable locally.
Changing those choices no longer changes other browser profiles. See
[root-backup guard](../src/github/root-backup-guard.ts),
[GitHub routes](../src/background/github-routes.ts), and
[GitHub client](../src/github/github-client.ts).

## Verification and remaining limits

Options uses one content scroller and a separate navigation scroller. Both stop
vertical scroll chaining and elastic overscroll; the root canvas follows the
selected theme. The custom-source editor applies the same vertical boundary
policy and paints its own root. Dark Peakbagger pages apply the policy in both
the first-paint fallback and the full theme. Wheel, keyboard and ordinary
in-range scrolling remain available; no JavaScript wheel interception is used.

The [closure ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/settings-portability-remediation.md) records unit,
full-suite and browser evidence. The overwrite regression was reproduced against
the prior worker. Deterministic tests cover remote conflicts, snapshot-bound
review, migration, old-file exclusions and guarded list imports. Hidden Chrome
and Firefox checks cover the changed Settings and list-file controls, both themes,
narrow/desktop layouts, enlarged text, keyboard focus and asynchronous geometry.
`npm run verify -- settings-navigation` and `npm run verify -- private-layers`
exercise settings deep-linking and the private settings export, import preview,
and validation flow in packaged Chrome and Firefox.

Real browser-account synchronization across physical devices, simultaneous live
GitHub writers, native file chooser appearance, and native window/focus behavior
remain unproven. No real account settings or GitHub repository were changed for
verification. The browser's whole-item sync conflict behavior remains an explicit
product limitation; local queues and tests cannot prove cross-device merging.
