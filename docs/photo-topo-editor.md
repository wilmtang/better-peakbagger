# Photo topo editor, ImgBB upload, and local library

This is the maintained design for Better Peakbagger's photo topo workflow. It
covers the extension-owned editor, direct bring-your-own-key ImgBB upload, the
device-local catalog, trip-report insertion, and the optional metadata-only
GitHub recovery document.

ImgBB's documented v1 API exposes image upload by binary file, base64 value, or
image URL. Its rejection states the size ceiling applicable to the user's key;
Better Peakbagger does not guess or replace that provider-owned limit. ImgBB
does not document an account-gallery listing endpoint, so Better Peakbagger
treats its own local catalog as the upload history and never promises that an
API upload will appear in an ImgBB profile. See the
[ImgBB API v1 documentation](https://api.imgbb.com/).

## Tool preferences and freehand drawing

All tools share the last chosen color and opacity under `bpbPhotoSharedStyle`.
Other appearance preferences stay per tool under `bpbPhotoTool:<type>`. These
validated preferences use `storage.sync.bpbSettings` and travel in settings files
and GitHub settings backups. Legacy local defaults migrate only when the synced
choice is absent; photo canvas dimensions remain device-local. New text labels
reuse the last label width, including Auto; the initial width is Auto so labels grow with their text. The project model
validates the saved style; annotation text, pitch content, and coordinates are
never stored as tool preferences.

Anchor and Belay are circular, so their tool preferences and selected-mark
inspectors omit **Rotation**. Directional markers retain that control; existing
projects keep their stored geometry.

Select (`V`) supports Cmd/Ctrl+C and Cmd/Ctrl+V for one selected annotation,
including routes, freehand strokes, symbols, and text. Paste selects a new copy
with a small position offset, preserves its style, and adds one Undo step. The
clipboard contains only a versioned annotation; paste validates it through the
project model and its geometry and point limits. Text controls retain native
copy/paste, and the editor adds no clipboard permissions.

While placing a route, Cmd/Ctrl+Z removes only its last point, including the
first point. Shift+Cmd/Ctrl+Z restores points until a new point is placed.
Finishing the route makes it one project Undo step. Undo during a held freehand
gesture cancels that stroke without touching earlier marks.

Draw (`D`) captures one pointer gesture as a `drawing` object. It shares the
route validator and renderer, including opacity, width, line style, smoothing,
and arrowheads. Its geometry uses the existing route/project point budgets;
long strokes are sampled down while preserving their start and final endpoint.
The pending stroke is transient until pointer release, when it becomes one
Undo step. Escape or pointer cancellation discards it. Completed strokes can
be selected, translated, restyled, duplicated, saved, and exported. Dense stroke
vertices are deliberately not exposed as the route-point editing list.

## Editor viewport

The view starts in Fit and keeps the image within both available dimensions.
Percentage zoom uses source pixels (100% is one image pixel per CSS pixel).
The image stage is absolutely positioned inside a clipped viewport; zoom and
pan never contribute to editor grid size, project history, or export dimensions.
Pinch/modifier-wheel zoom anchors the image coordinate beneath the pointer.
Hand, Space-drag, middle-button drag, and ordinary scrolling pan the view.

Viewport width and height are optional device-local preferences under
`bpbPhotoViewport`. Automatic width fills the available editor and automatic
height fills the window below the header, or 60% of the window (360–640px) at
900px and below. Explicit widths are capped by the
available window; container queries keep controls usable at user-chosen sizes.

The editor fills the window without scrolling the page above 900px. The page
header holds undo, redo and the finish actions; the inspector holds title,
caption, file options, annotations and the selection; the status bar holds
messages, save state and the view controls. Below 900px these stack in document
order. Editor shortcuts also work from the header actions.

When a text label is selected below 900px, its existing text field moves beneath
the photo so multiline typing keeps the composition and input visible together.
Wider windows return the same field to the inspector, preserving keyboard focus
and selection. Placement and returning to the wide inspector reveal the full
field within its scrolling parent. Appearance and width controls remain in
the inspector. Size
containment is scoped to the view toolbar, keeping the image and contextual
field outside that layout boundary.

Focused hidden packaged-browser verification: build, then run
`node scripts/verify-photo-editor.mts`. Optional screenshots are written only
when `BPB_PHOTO_SCREENSHOTS` names an output directory. This check exercises
real extension storage, zoom/pan/drawing coordinates, stable control geometry,
resizing, and desktop/narrow layouts without navigating to a live site.

## User workflow

Double-click an image in the Rich text report to open Photo Topos on that
image. Local pasted images keep the existing **Save and return** flow.
Published images reuse a matching local source/project when available, or
load the HTTPS image without credentials or a referrer. If the host refuses
that read, the editor offers **Choose image** so the downloaded source can be
opened manually. Uploading an edited published image replaces only the clicked
occurrence and preserves its report dimensions. A removed/replaced image or
an editor mode change makes the return fail closed instead of inserting an
unrelated image.

From the report editor's image popover, the user can:

- keep the existing direct-URL workflow; or
- choose **Open Photo Topos…** to open the photo tab.

Markdown and Plain have no image popover and cannot take an insertion back, so
their bar carries **Photo Topos ↗**, which opens the standalone editor.

There is deliberately one photo action rather than two. *Upload and edit…*
beside *Choose from library…* read as two different features when they are one
page with two tabs, and neither name said the library is this browser's own
record rather than an ImgBB gallery or the GitHub backup. Reuse lives on that
page's **Library** tab, which is where it belongs. The popover's direct-URL path
now also names its two requirements — a link to the image file itself, from a
host that permits embedding — because Google Photos, Drive, iCloud, and Dropbox
share links fail both and fail silently in a saved report.

`photos/guide.html` is the user-facing explanation of the whole workflow: where
an ImgBB key comes from, what the library is, what a backup holds, what the
symbols mean, why local removal is not remote deletion, and what makes a pasted
link work. It is a packaged page so it works offline and follows the extension's
theme, and it is listed in `web_accessible_resources` for Peakbagger so the
popover — a content script — can link to it. Its symbol legend is painted from
`photo-renderer`, so what it teaches cannot drift from what the export draws.

The toolbar popup's **Photo editor** header button, beside Settings, opens the
editor without a report. It stays available when the Activity inbox is off.
The worker's `PHOTO_STANDALONE_OPEN` route accepts the packaged popup, and a
Peakbagger report tab only with a fresh `photo-editor` trusted activation; neither
receives report context. It
focuses an open photo tab that has no report context, preferring one that opened
on the editor, and otherwise opens a new tab. A tab carrying `returnToken`,
`localPhotoId` or `imageUrl` belongs to its report's return flow and is never
reused, so the button cannot redirect a report's Save and return. Focused hidden
check: `npm run verify -- popup-photo-entry`. It uses the real worker and tabs, checks
state geometry with the popup loaded as a tab, then opens the real toolbar popup
to check its sizing and tab-less sender, and that reuse brings another window forward, as the browser reports it.

The extension opens `photos/photos.html` in a normal extension tab. A new
project starts when the user chooses, drags, or pastes a browser-decodable image.
The encoded source may be at most 128 MiB, while the decoded image may be no
larger than 64 megapixels or 16,384 pixels on either side. Drag and paste are
accepted only while the editor is empty, so an incidental gesture cannot replace
an open project. A
title is required — it is filled from the file name when available — and the
alt text describing the image is optional. Drafts autosave to the browser
profile.
Choosing another file or **Edit** first settles the outgoing
gesture and waits for its edits to save. A route with at least two placed
points finishes on the outgoing photo; incomplete single-point/freehand/resize
previews end there. If persistence fails, the current edits stay open and the
replacement stops. A local draft reopens in place. Editing a published image
starts one current draft with the same title and caption; later edits resume it.
The standalone photo workflow uploads only when the user chooses **Upload to ImgBB** (or **Upload and insert** from a report).
A photo pasted into a Rich text TR follows a deferred workflow: double-click opens
an editable copy here, **Save and return** updates it locally, and saving the TR
uploads it. See [TR local photos](trip-report-editor.md#photo-topo-editor-and-library-handoff).

The 128 MiB source ceiling is independent of both the upload and project-archive
limits. Source hashing uses Web Crypto's one-shot SHA-256 API, which has no
incremental browser interface and can materialize the complete encoded file;
the ceiling bounds that allocation beside the decoded bitmap. Before decoding
or hashing, the page uses the origin storage estimate when the browser provides
one and reserves the source size plus 8 MiB for its thumbnail and project. An
unavailable estimate is not treated as a failure because IndexedDB remains the
authoritative quota gate. A failed preparation or write never changes the
original file outside the extension.

## Copy, export, and the optional upload

Photo Topos works without an ImgBB key. No key form sits in the page; the top
bar holds three finish actions whose order and emphasis follow the entry
context, not the key (`src/photos/photo-output.ts`, `finishState`):

| Context | Actions, in order | Primary |
| --- | --- | --- |
| Standalone | Upload to ImgBB · Copy image · Export image | Export image |
| From a report | Copy image · Export image · Upload and insert (or replace) | Upload |
| Pasted TR photo | Copy image · Export image · Save and return | Save and return |

A missing key only adds an ellipsis to the upload label; its width is reserved
so the actions never move. Once published, a standalone session's slot becomes
**Copy link**, and a report session's shows **Inserted** only after the report
confirmed the insertion. One note line beside the canvas explains, in priority
order, an unresolved upload, a report waiting without a key, the GitHub size
warning (report sessions only) and a tab-only key with **Forget**. A summary
button there shows the file type and size and focuses **File format**.

**Copy image** writes a PNG `ClipboardItem` whose blob is the pending encode,
calling `clipboard.write()` inside the click so a long encode cannot outlast the
user activation. It is hidden where `ClipboardItem` is missing. **Export image**
downloads the flattened file in the chosen format, named
`<title>-topo.<ext>` (Unicode kept, at most 200 UTF-8 bytes, Windows-reserved
names avoided). Both read a snapshot taken in the click after gestures settle,
share one encode per revision and type with the size estimate, and change no
catalog state. The Library offers **Export image** for any record whose original
and project are retained; editing a published record is labelled **Edit as new
version** because it forks a draft.

Upload without a key opens a modal outside `#editor-view`, so editor shortcuts
and paste never see its keystrokes. Its primary button calls
`permissions.request()` before anything awaits: Firefox refuses the request
after an await. The key is then held in memory. It is saved (when remembered) or
kept for the tab only after the request reached ImgBB and was not refused for
the key itself (provider code 100), which reopens the dialog with an inline
error. A request that never left the page keeps the held key for the next try,
and a remembered key whose request was still in flight is saved if the tab
closes, unless a device key already exists,
and a key saved in Settings meanwhile wins. When the browser reports offline,
Upload stops before any journal entry and offers Export.

Without a photo the full editor is on screen: its tools, view controls, title
and finish actions are shown but unavailable, and the canvas is the drop target
with **Choose photo…**, paste, and a drop anywhere on the page. The editor
shows at once; the drop target appears after the drafts read settles or 400 ms
pass, so its **Continue** line for the newest draft never moves **Choose
photo…**. While the chooser is unavailable (a library waiting for reload, a
report-photo session) a dropped file is refused rather than opened by the
browser in place of the page. **New photo**
opens the picker from the click; it is hidden in report-photo sessions and
retired after a confirmed insertion, whose return token is spent.

On upload, Better Peakbagger:

1. flattens the original and annotations into a fresh JPEG or PNG;
2. hashes and validates the export and records its encoded size;
3. confirms the optional ImgBB API permission, which the click requested;
4. leases the device-local API key to the extension page for this request;
5. posts the exported bytes directly to ImgBB, which applies the upload limit
   for that key;
6. commits the provider response and delete URL to IndexedDB; and
7. inserts the public HTTPS URL into the originating rich-text report when a
   valid one-time return context exists.

The uploaded library record remains successful if step 7 fails. The user can
copy or insert its URL later. GitHub recovery also runs after, not inside, the
upload transaction and cannot roll the upload back.

## Runtime and trust boundaries

```mermaid
flowchart LR
    user["User"]
    report["Peakbagger report editor<br/>isolated content script"]
    editor["photos/photos.html<br/>extension origin"]
    worker["background worker<br/>credential + return gates"]
    idb["IndexedDB<br/>catalog, projects, pixels, secrets"]
    imgbb["ImgBB API<br/>public image host"]
    github["GitHub API<br/>metadata recovery only"]

    user --> report
    report -->|"open + draft identity"| worker
    worker -->|"new tab + scoped return token"| editor
    user --> editor
    editor <--> idb
    editor -->|"permission request + key lease"| worker
    editor -->|"flattened image + BYOK key"| imgbb
    imgbb -->|"public URLs + delete URL"| editor
    editor -->|"sanitized URL + one-time token"| worker
    worker -->|"same source tab and frame"| report
    worker <--> idb
    worker -->|"photo-library.json"| github
```

The boundaries are deliberate:

1. The editor is extension-owned. It does not inject an editing application or
   an API key into Peakbagger.
2. The ImgBB request goes directly from the extension page to ImgBB. Better
   Peakbagger has no relay or developer server.
3. The API key and ImgBB delete URL are device-local secrets. Neither may enter
   synchronized settings, a report, GitHub, logs, or exported project metadata.
   A manual settings-file export includes the API key with a keep-private
   warning; the delete URL remains excluded. The saved key is never exposed to
   Peakbagger, another website, or status UI.
   The background worker also uses the key internally for user-initiated TR photo
   uploads. It provides the key only to Better Peakbagger's exact packaged
   photo page immediately before that page sends a direct upload to ImgBB.
4. The report return token is random, tab- and frame-bound, single-use, and
   expires after two hours. The worker validates both the extension-page sender
   and the public insertion fields before routing them.
5. IndexedDB is authoritative. GitHub can reconstruct catalog metadata and
   annotation projects, but not original pixels, thumbnails, or deletion
   capability.

## Editor and project model

`src/photos/photo-project.ts` owns the versioned, pure project schema. A project
records source dimensions and SHA-256 identity, export format, viewport state,
and an ordered list of annotation objects. Supported objects are:

- routes made of points, with a smooth-curve intent;
- bolts, anchors, pitons, rappels, belays, and pitch markers; and
- text labels.

Every object has a stable local id, bounded geometry, style, scale, opacity, and
z-order. Opacity is bounded to 0.1–1 and defaults to fully opaque, so projects
written before it existed are unchanged; the floor exists because a mark below
it looks lost rather than translucent, and the user cannot find it again to fix
it. The cleaner caps projects at 500 objects, 2,000 points per route, and 5,000
points overall. It rejects malformed or oversized documents rather than
partially accepting them.

A route's curve is an intent on its style, not handles the page maintains. The
editor exposes no control-point UI, so storing the handles meant every point
added after the curve silently straightened the route; the cleaner now derives
clamped controls from the route's own points whenever `smooth` is set and no
handles were supplied. A project written before the field infers its intent from
the handles it already stored, and a project carrying real handles keeps them.

The page owns selection, dragging, route drawing, styling, undo/redo, keyboard
deletion and nudging, and viewport fit. History is in-memory UI state; the
current clean project is the persisted state. Placement tools stay armed until
the user leaves them — Escape steps out of the route, then the tool, then the
selection — and a new object inherits the last style chosen. The route being
drawn renders its first point and rubber-bands the next segment through a
preview group that is never part of the project and never exports.

Editor shortcuts are active only while the Editor view is visible and the
event or current focus belongs to that view. Library navigation, cards, search,
and page-level focus therefore cannot mutate a hidden annotation project or its
history. Shortcuts also yield to native editing controls: Cmd/Ctrl+Z and
Cmd/Ctrl+Shift+Z inside text inputs, textareas, selects, and contenteditable
regions remain browser Undo/Redo. Annotation deletion, undo/redo, and nudging
consume the key only when the corresponding editor action is available, and
leaving the Editor ends any coalesced gesture.

`src/photos/photo-renderer.ts` is the export boundary. It serializes a clean SVG
representation, decodes that into Canvas, and exports a newly encoded image.
Opacity rides on each object's own group, which dims a route's referenced
arrowhead marker and a label's contrast plate along with the mark;
`stroke-opacity` would have left both at full strength, which is the
beta-hiding case the control exists for.

The marker geometry follows climbing-guidebook convention. There is no single
universal legend — the UIAA publishes a recommended set and publishers extend it
— so the symbols follow shapes climbers read without a key: a circle is a bolt,
a bolted anchor is two of them slung to a master point, a piton is a bladed peg
with an eye, a rappel station is a ring with the rope running down out of it,
and a belay is the stance bar the leader stops on. (The shipped anchor was
previously a nautical anchor and the belay a circled X.) `markerSymbolSvg`
exports the same geometry as a standalone glyph, which is what the tool rail and
the guide's legend paint, so a symbol the user is taught cannot disagree with the
one the export draws.
The exported file contains flattened pixels only: no original EXIF, source file
name, delete URL, API key, catalog record, project JSON, or report identity.
The upload control resolves to effective `{ mime, quality }` settings in the
project: **Original format** keeps a JPEG or PNG source in that format,
**PNG** uses a lossless re-encode, and **JPEG** exposes a 10–100% quality
control. A browser-decodable source outside the two encoded project formats
cannot honestly follow its original format after the annotations are
flattened, so that choice is disabled and the editor selects JPEG explicitly.

The renderer produces the full-resolution encoded blob after a short debounce
and reports that blob's byte length as the upload estimate. Annotation, format,
quality, undo/redo, and geometry changes invalidate the cached blob. Upload
reuses a current cached encoding and only then computes its SHA-256, avoiding a
second full-resolution encode in the usual path. When the synced
`enableGithubBackup` ascent and TR backup gate is on, an estimate above 5 MiB warns
that GitHub may not show the external image in its rendered `report.md`. The
warning updates live with the setting and is not an upload gate; ImgBB still
decides the account's actual size limit.

The explicit **Download project** action first warns that the original file and
any metadata it contains will leave browser storage. `src/photos/photo-archive.ts`
writes the original plus `project.json` and `photo.json` as a bounded,
uncompressed ZIP32 archive. It is a small CSP-safe writer; no runtime
compression library or dynamic code-generation shim enters the extension
bundle. Project download and import share an exact 40 MiB ceiling. The writer
measures the stored archive before it reads the original bytes or allocates the
ZIP, so it cannot download a bundle the reader would reject. Editing and upload
remain available when a large original makes project download unavailable; the
remedy is to create a new topo from a smaller or cropped source.

The same module reads that bundle back, which is the library's **Import
project…** action and the only path back to an original image after a profile is
cleared. It accepts stored entries only — supporting deflate would mean bundling
a decompressor, and a bundle this extension did not write is not one it can
promise to reopen — and verifies every entry's CRC so a corrupt original cannot
import as if it were the real photo. Import validates the project and catalog
record through the same cleaners as any other write, and requires the original's
SHA-256 and decoded dimensions to match both. The project schema bounds decoded
images to 64 megapixels and 16,384 pixels per side, the store repeats the
project/catalog dimension invariant, and the renderer checks the decoded source
again before it allocates a canvas. A bundle whose local id is still free keeps
that id, which
is how a GitHub-restored record, its report references, and its public URL find
their pixels again; a bundle whose id is already present lands as a new draft,
because two records claiming one published ImgBB asset could each be removed
independently and the second removal would look like it had freed something it
had not. `photo-store.putBundle` performs that write for any catalog state and
clears any tombstone; `putDraft` is the same transaction with the editor's
stricter pre-upload gate.

Editing an uploaded image creates a new local project whose
`lineage.parentLocalId` points to the prior record. It never overwrites the
published ImgBB asset or breaks an old report URL.
The library shows the latest version of each source image, identified by its
SHA-256, rather than every editing session. Older originals, thumbnails, and
projects are reclaimed once a complete newer editable bundle exists; public
links and report associations remain as historical catalog records. Pending
report snapshots, unresolved uploads, and Recently Deleted keep their recovery
data. An older unresolved upload also stays visible until resolved. Removing
the current version does not reveal its superseded history.

## Local IndexedDB ownership

The `betterPeakbaggerPhotos` database is versioned independently from
`storage.sync` and `storage.local`. `src/photos/photo-store.ts` owns these
stores:

| Store | Contents | Backup eligibility |
| --- | --- | --- |
| `photos` | Clean catalog records, status, hashes, remote public URLs, references, lineage, asset-retention flags | Metadata fields only |
| `projects` | Versioned annotation project | Yes |
| `originals` | User-selected source image blob | Never |
| `thumbnails` | Local library preview blob | Never |
| `operations` | In-flight upload journal | Never |
| `secrets` | Per-photo ImgBB delete URL | Never |
| `tombstones` | Stable local id and deletion time | Yes |
| `metadata` | Catalog generation, last confirmed remote generation, signature, and included revisions | Recovery coordination only |

Database-open ownership is explicit. A blocked or failed open is abandoned;
if the browser later completes that request, the unreturned connection is
closed immediately. Every successfully returned connection also closes on
`versionchange`. The photo page then retires editing and storage actions and
asks the user to reload, allowing an upgrade in another tab to finish without
leaving the old page attached to an invalid store.

Creating a draft writes its catalog record, project, original, thumbnail, and
new catalog generation in one transaction. Every recovery-document mutation
advances that durable generation in the transaction that owns the mutation;
editing-pixel cleanup does not. Completing an upload writes the uploaded
catalog record, delete URL, and generation together. A confirmed GitHub write
journals the exact generation and included record revisions before decorative
per-record stamps are reconciled through sequential store-owned batches of at
most 50 records. Restore applies reconstructed records and tombstones through
one store-owned transaction.

The library can search titles, alt text, source file names, and recorded report
identities. Its filters distinguish local drafts, uploaded images, images not
yet inserted, backup-pending entries, and states needing attention. Public
image reachability is advisory; an unreachable check never destroys local
metadata. Catalog searches are debounced, and the grid reads thumbnails and
renders at most 48 cards at a time. Expired Recently Deleted assets are pruned
through a deletion-time IndexedDB cursor in bounded background batches instead
of loading or blocking the visible library. A page drains every eligible batch,
retries transient failures, and schedules the next retained deletion deadline
so a long-lived library also catches later expirations; hidden or parked pages
resume that work when they become visible again.

Bulk Remove and Restore act on the revisions shown when selected. A newer
edit in another tab stays untouched. Select All and age selection keep using
the displayed results if a thumbnail refresh fails. Six-month and one-year
cutoffs use the last day of the target month when the day does not exist.

## ImgBB credential and upload protocol

ImgBB access is bring-your-own-key. `https://api.imgbb.com/*` is an optional
host permission, requested from the editor when an upload needs it and from
Settings when the user saves a key there. The key is validated and stored under
the dedicated `bpbImgbbAuth` record in device-local `storage.local`, never
synchronized storage. A non-secret `bpbImgbbKeyed` flag beside it records only
whether a key is saved, so Settings can show that without reading the key. The saved key remains in device-local extension storage.
It is never exposed to Peakbagger, another website, GitHub, browser sync, or
status UI. An explicit manual settings-file export includes it, warns the user
to keep the file private, and can restore it on another browser. The background
worker otherwise provides it only to Better Peakbagger's exact packaged photo
page immediately before that page sends a direct upload to ImgBB. Removing the
key clears the credential but does not alter prior uploads.

Two extension-owned surfaces can configure that credential — the photo editor
and **Settings → Capture & reports → Report photos** — and the worker
gates them on the exact packaged page path, so an arbitrary extension page or
content script fails closed. That gate compares protocol, host, and pathname
outright: only special schemes are specified to produce a URL `origin`, so an
extension URL's origin is browser-defined and serializes as `"null"` in a
spec-strict parser, and comparing it alone would have admitted another
extension's identically-pathed page. `PHOTO_IMGBB_STATUS` answers only whether
a key exists; `PHOTO_IMGBB_LEASE_KEY` provides the value only to that photo
page immediately before its direct upload.

`src/photos/imgbb-client.ts` uses `POST` with `multipart/form-data`, a binary
`image` part, and the optional name. It requires:

- a nonempty valid key;
- a nonempty `image/*` blob; ImgBB states any key-specific size refusal;
- an HTTPS ImgBB response with success status;
- validated public image, display, viewer, thumbnail, optional medium, and
  delete URLs; and
- coherent provider metadata before the catalog can become `uploaded`.

The client does not retry. A clear request rejection returns the record to a
local draft. A network interruption or other case where ImgBB may have accepted
the body becomes `outcome-unknown`; automatic retry would risk creating a
duplicate public image. The user must review and decide what to do.
Response reads share the upload deadline and stop at 512 KiB of decoded data;
the parsed provider envelope also has narrow depth, node, collection, key, and
string ceilings. An over-limit response after dispatch remains
`outcome-unknown`, with the same instruction to inspect the ImgBB account before
uploading again.

## Crash consistency and failure states

An operation journal makes request boundaries explicit:

```text
request-started -> response-received -> catalog-committed -> removed
```

- If startup finds `request-started` beside an `uploading` record, it marks the
  result `outcome-unknown`.
- If it finds a validated `response-received`, it can finish the local catalog
  commit without issuing another network request.
- If the provider accepted the image but a later local operation fails, the UI
  preserves and offers the public URL when available.
- An insertion failure leaves the uploaded catalog record intact.
- GitHub failure changes only backup status.

The catalog's remote states are `draft`, `uploading`, `outcome-unknown`,
`uploaded`, and `unreachable`. Backup states are independently `off`,
`pending`, `current`, `failed`, and `restored`. Keeping those dimensions
separate prevents a recovery-service problem from masquerading as an upload
failure.

## Report-editor handoff

`src/reports/report-editor.ts` keeps direct URL insertion as the lightweight
path. The two photo-library actions are available only in Rich mode, where the
editor can insert a validated image node without rewriting unsupported native
markup.

The worker records the source tab, source frame, draft identity, editor tab,
creation time, and expiry under a random return token. A returned result is
accepted only when:

- the sender is the exact packaged photo page in the recorded editor tab;
- the token is fresh and unconsumed;
- the public URL is credential-free HTTPS;
- the local photo id is valid and the alt text — which may be empty — is within
  its bound; and
- an optional `displayWidth` is a width-only report dimension accepted by the
  shared report-markup sanitizer; and
- the original content script acknowledges insertion.

While that return context exists, Editor and Library show the same
**Size in report** control: Small (320 px), Medium (480 px), Large (640 px,
default), or Original. The shared synced `reportImageWidth` preference keeps
the choice for future report insertions; `null` represents Original. A fixed
choice is capped to the exported source width before handoff, and the report
editor validates it again before writing a width-only image node. The stage
uses the same cap for its live CSS preview, but `photo-renderer.js`, the stored
export metadata, and the ImgBB blob remain full resolution.

The worker consumes the token before delivery, so a replay cannot insert the
same result again. Closing either tab removes its pending context. The catalog
stores a bounded reference to the ascent or ascent draft only after insertion
succeeds.

## Local deletion and remote retention

Removing a library item is a local action. It does not remove the image from
ImgBB or from an already saved Peakbagger report. The item enters **Recently
Deleted** with a tombstone and can be restored locally.

Library refreshes preserve the focused action by photo ID, choosing a nearby
item or stable empty-state target when it disappears. Pagination keeps a usable
control, and Undo can return focus to the restored photo. A refresh never
reclaims focus moved to Search or another control while its reads were pending.
Card status tags occupy one fixed-height row, so changing upload, report-use, or
backup tags does not shift actions or add rows to the card. Full status text remains
in the DOM and hover title if a constrained layout shortens a label.
`node scripts/verify-photo-library-status.mts` checks the shipped extension's
card geometry and readable tags across status changes, light/dark themes, and
320–1440px hidden Chrome viewports using synthetic device-local photos.

Library storage failures preserve the durable record, clear the busy state,
and show retryable feedback; failed Undo keeps its retry action available.
If report insertion succeeds before reference bookkeeping fails, feedback
explicitly preserves that insertion outcome.

After 30 days, local original, project, and thumbnail assets are eligible for
pruning. The tombstone remains so a later recovery merge does not resurrect an
older remote record. Remote deletion is intentionally not automated: the
provider delete URL is a sensitive capability, and the shipped workflow does
not yet have enough verified provider behavior to make permanent remote
deletion a safe product action.

## GitHub metadata recovery

Photo recovery shares the existing user-selected GitHub repository and worker
write queue, but it is independent from ascent, settings, and favorites backup.
The fixed root file is `photo-library.json`, schema version 1, with an 8 MiB
size ceiling.

It contains:

- clean catalog metadata and public ImgBB URLs;
- the sanitized source file name plus source and exported dimensions, MIME
  types, byte sizes, and SHA-256 hashes;
- titles, alt text, lineage, and report references;
- retained annotation projects; and
- tombstones.

It excludes:

- the ImgBB API key and every ImgBB delete URL;
- source image and thumbnail bytes;
- upload operation journals and transient UI history;
- the selected GitHub token/repository credential; and
- any ability to delete an ImgBB asset.

**Settings → Backup & sync → Photo library backup** owns the full controls, beside
every other GitHub backup: manual backup, preview-first restore, and the
automatic option. The library page keeps only **Back up now**, which is the
action worth having while looking at photos, and links to Settings for the rest.
Status, backup, restore preview, and restore therefore accept either
extension-owned surface; announcing a catalog change stays with the photo page
or trusted worker report-photo saves and uploads.

Manual backup reads the current IndexedDB snapshot in the worker, reads the
current remote root file, semantically merges by stable `localId`, and commits
through `github-client.updateRootFile()`. A non-fast-forward ref conflict causes
the client to reread the latest branch head and rerun that semantic merge; it
does not replay stale serialized JSON.

The worker prepares one canonical UTF-8 representation for the local snapshot
before any GitHub request and reuses it for the 8 MiB capacity check, content
signature, and upload. A remote merge is prepared and bounded before its write.
An over-capacity generation stays pending with its exact measured size and a
stable cleanup action; automatic backup does not rebuild the same hopeless
generation until the catalog changes.

Automatic photo recovery is a separate device-local setting, off on new
devices; existing local connections preserve their previous choice. A local
catalog change arms a one-minute trailing-edge alarm, while a recurring 30-minute
watchdog remains installed but performs no backup while the option is disabled.
The watchdog authoritatively reads the preference and compares
the durable local and confirmed generations, so losing the page's fast runtime
notification can delay a backup but cannot suppress it indefinitely. Content
signatures skip unchanged writes, failure retries are bounded, and a semantic
conflict stops instead of guessing. “Backed up” is shown only while those
generations match; a connected repository with no confirmation says it is ready
to back up. The manual action is the visible recovery path.

Restore is always explicit and preview-first:

1. the worker rereads and validates `photo-library.json`;
2. the page shows remote record, tombstone, update, and conflict counts;
3. confirmation states that pixels and delete capability cannot be restored;
4. the worker rereads the file and requires the previewed signature; and
5. conflicts either stop or, after the user's explicit choice, keep the local
   version while nonconflicting records are restored.

Restored records are marked as metadata recovery. A project remains editable
only when its original image is still on the current device and its source hash
matches. Recovery never fabricates missing pixels or claims a remote deletion
capability it does not possess.

## Verification boundaries

Pure and DOM tests cover schema rejection, upload-format resolution, the shared
estimate/export encoding path, JPEG quality and size-estimate interactions,
rendering and export metadata,
project-archive readability,
IndexedDB transactions, upload response validation, ambiguous outcomes,
permission and sender gates, one-time report insertion, library behavior,
backup serialization/merge/tombstones, semantic GitHub conflict retry, settings
validation, and packaged bundle/manifest wiring.

The real packaged extension has been exercised in hidden Chrome for Testing and
Firefox profiles. Those checks load the actual manifest, open the photo page,
decode a PNG, autosave to IndexedDB, draw a route, and assert desktop and narrow
layout boundaries. The Firefox check additionally covers what only a browser can
answer for the drawing surface: that the route's first click renders its point,
that the smooth curve and the armed tool survive the next click, that an opacity
reaches both the painted group and the persisted project, that Gecko rasterizes
the overlay into an untainted canvas, that a project bundle imports back under
its own record, and that the guide's legend paints from the renderer. They prove packaged runtime and
DOM behavior, not the native permission prompt, browser focus/window placement,
or toolbar chrome.

`npm run verify -- photo-output` runs the packaged editor offline in hidden
Chrome for Testing: a clipboard round trip of the flattened PNG, PNG and JPEG
downloads without metadata, the key dialog, the Continue line, finish-action
geometry through every label change, and visibility at 1440×790, 1280×680, 900,
600 and 360 px and 200% zoom. `verify -- layout-stability --surface=photos`
holds the finish group still through estimate, note, Copying, Exporting and
Upload→Inserted in report order. `verify -- firefox` clicks Copy and Export in
Gecko. Not covered: Firefox clipboard contents are not read back, and "Copied"
there proves only that `write()` resolved with an `image/png` item. Under
WebDriver both browsers let this page write to the clipboard without a user
gesture, so the write-inside-the-click ordering is guarded by
`test/photos/photo-output.test.mts`, not a browser run. The OS pasteboard and pasting
into other apps remain manual checks in both browsers.

A live ImgBB upload with a real user key and a scratch GitHub repository write
remain manual release checks. Stubbed fetch and repository tests do not prove
provider retention, account-profile behavior, or a live remote merge.
