# Default image service and Imgur uploads

**Archived — No longer pursued · 2026-12-28**

Better Peakbagger will keep [ImgBB uploads](../photo-topo-editor.md). We closed
the Imgur proposal before implementation. The design below preserves the
default service picker, per-photo overrides, provider integration and separate
MP4 workflow for future reference.

## Why we closed the plan

- **New users cannot reliably get a Client ID.** During the December review,
  Imgur's [registration page](https://api.imgur.com/oauth2/addclient) returned
  HTTP 301 to the homepage. We saw the same redirect when signed in.
  [Account settings](https://imgur.com/account/settings/apps) listed apps used
  but offered no way to register one. An upload with an existing ID succeeded,
  but we found no supported way for a new user to obtain one.
- **Postman and RapidAPI still depend on registration.** Imgur's
  [Postman collection](https://apidocs.imgur.com/api/collections/1688173/6YsWHMa?segregateAuth=true&versionTag=latest)
  linked to the same form. Its 85 requests included token generation but no
  client registration. [Imgur's commercial API instructions](https://apidocs.imgur.com/)
  also required registering an application before subscribing through RapidAPI.
- **A shared ID would put everyone on one quota.** Revocation would interrupt
  uploads for all users. We have no authorization to distribute the Postman
  example ID with the extension.
- **Hosting permission remains unclear.** [Imgur's terms](https://imgur.com/tos)
  restrict externally linked image libraries and CDN use. A reusable library
  of photos embedded in Peakbagger reports could fall under that restriction.

Reconsider Imgur only when a new user can register their own application and
complete an upload, and Imgur's terms or written permission clearly cover
this use. We have no confirmation that registration is permanently closed.

## Original recommendation

Let users choose **ImgBB** or **Imgur** once in **Settings → Capture & reports →
Report photos → Default image service**. Start with ImgBB to preserve current
behavior. Use that preference for new Photo Topos images and pasted report
photos. Show the destination before upload and let the user override it per
image. Changing the default never moves existing work or connects a service.

Ship image support independently of MP4. Add MP4 uploads through Imgur in a
dedicated video path. Reuse the report editor's existing
direct-video node and serializers. Do not send videos through Photo Topos'
image decoder, canvas export, or pasted-photo message transport.

Each user registers their own Imgur application and supplies its **Client ID**.
Settings guides registration, supplies the exact callback to copy, and then
handles account authorization through **Connect Imgur**. This is the default
setup, not an advanced fallback. Do not bundle a maintainer-owned Client ID or
route uploads through a shared application or relay.

User-owned applications keep unrelated users from depending on one application
quota. Files still travel directly from each user's browser to Imgur. Postman
must not be a prerequisite. A cURL example can validate an existing Client ID,
upload a file, or refresh an account token; it cannot replace registration.

Before enabling Imgur for images, resolve registration availability and the
provider's external-hosting restriction, then verify real photo uploads.
Verify video separately before enabling MP4. The provider-neutral work remains
useful independently.

### Application quota decision

Imgur documents approximately **1,250 uploads per day per application**, with
additional user/IP limits. It also documents an application block for the rest
of the month after reaching its daily limit five times. Read actual allowances
and reset information from response headers or `/3/credits`; the published
figures are not a guarantee of live capacity. See
[the official API rate-limit documentation](https://apidocs.imgur.com/).

Separate user logins under one Client ID still consume that application's
shared quota. With this plan, each user's uploads consume the quota of the
application they registered. Their other tools using that same Client ID also
share it, and user/IP limits continue to apply. The extension must not rotate
Client IDs or fall back to a maintainer application when a limit is reached.

The tradeoff is a one-time application-registration step for every user. Accept
that setup cost to avoid a shared quota and application-wide outage affecting
all extension users. Successful registration is therefore a release prerequisite
for the standard setup, not merely an advanced configuration check.

## Findings in the current repository

| Boundary | Current behavior | Required change |
| --- | --- | --- |
| [Report markup](../../src/reports/report-markup.ts), [Rich editor](../../src/reports/report-rich-editor.ts), [editor UI](../../src/reports/report-editor.ts) | Direct HTTPS MP4 URLs already become native video controls and Peakbagger bracket markup. The video popover currently accepts URLs. | Add file-upload entry and typed return handling; preserve existing video semantics. |
| [ImgBB client](../../src/photos/imgbb-client.ts) | Accepts image blobs, posts to a fixed endpoint, validates ImgBB-specific response fields, distinguishes refusals from unknown outcomes. | Add a separate Imgur adapter; share only provider-independent contracts. |
| [Photo catalog](../../src/photos/photo-library.ts) | Schema version 1 accepts only image metadata and `provider: 'imgbb'`. Transitions rewrite the provider to ImgBB. | Preserve the selected provider across every transition and introduce an explicit image/video discriminator. |
| [Photo store](../../src/photos/photo-store.ts) | IndexedDB version 4; upload commit requires a valid ImgBB-style delete URL. | Version deletion capabilities and journals; an Imgur delete hash is not a browser delete URL. |
| [Standalone uploader](../../photos/photos.ts) | Owns image decoding, source/export formats, annotation projects, local recovery, direct upload, and report return. | Add host selection; branch video preparation before image-only work. Keep existing photo-format choices. |
| [Local report photos](../../src/reports/report-local-photos.ts), [worker service](../../src/background/report-photo-service.ts) | Both paste and the worker creation route require ImgBB setup. A trusted Save Ascent uploads local images sequentially. Progress always names ImgBB. | Check the selected service at paste and each stored destination at Save. Preserve local re-encoding and the 16 MiB limit. |
| [Photo routes](../../src/background/photo-routes.ts) | Exact packaged photo page can obtain an ImgBB key; report content scripts cannot. Return authority is bound to source/editor contexts. | Provider-aware status and narrowly scoped upload credentials; typed, revalidated media returns. |
| [Settings](../../options/options.html#capture-photos), [ImgBB setup](../../options/imgbb.ts), [transfer](../../src/settings/settings-transfer.ts) | Report photos has one API key row and a library link. Explicit credential export can include the device-local key. | Separate the portable default from the two local connections. |

This is more than an endpoint substitution. Merely accepting `.mp4` would fail
the image decoder, catalog validation, mandatory delete-URL commit, and report
image insertion even if Imgur accepted the bytes.

## Provider research from September 2026

Use [Imgur's current API documentation](https://apidocs.imgur.com/) and its
[published collection](https://apidocs.imgur.com/api/collections/1688173/6YsWHMa?segregateAuth=true&versionTag=latest)
as primary API evidence. The collection was read directly because the document
page is client-rendered; do not copy its example credentials or run its scripts.

- The current upload request is `POST /3/image`, multipart field `image`, with
  `type=file`; its accepted MIME types include `video/mp4`.
- Registration supplies `client_id` and `client_secret`. Client-ID authorization
  supports anonymous images; Bearer authorization associates uploads with an account.
- The current OAuth section recommends `response_type=token` and deprecates
  `code` and `pin`. Older tutorials proposing a PIN exchange are unsuitable.
- Token refresh requires `client_id`, `client_secret`, and `refresh_token`.
  Read expiry from the response; do not hard-code a month.
- The collection's upload example has competing authorization configuration.
  Verify anonymous **video** authorization and response shape live rather than
  assuming the anonymous-image statement settles it.

[Imgur's upload help](https://help.imgur.com/hc/en-us/articles/26511665959579-What-files-can-I-upload-Is-there-a-size-limit)
currently lists 200 MB and 180 seconds for video. These are website guidance,
not a verified API contract. Do not copy the deprecated API's image limit or
older 60-second video claims into a new validator. Initially propose local
ceilings of **200,000,000 bytes and 180 seconds**, explicitly identified as our
limits and subject to the API probe and browser-memory checks below. Lower them if the
verified API or supported browsers require it; use one shared definition.

The [documented registration page](https://api.imgur.com/oauth2/addclient)
redirected to the homepage in this unauthenticated research session, while
[account application settings](https://imgur.com/account/settings/apps)
redirected to sign-in. Therefore, the docs describe web-issued credentials, but
successful registration and retrieval in today's signed-in UI remain unverified.
No documented programmatic client-registration route was found. Do not invent a
POST endpoint or promise that cURL fixes an unavailable registration page.

[Imgur's terms](https://imgur.com/tos) restrict external image libraries and use
as a content delivery network. This product's reusable report-media library may
intersect that restriction; that is an inference requiring clarification before
release, not a claim that every individual report embed is prohibited. Document
the permitted use or applicable agreement before advertising Imgur as a durable
hosting option. Do not infer perpetual retention from a successful upload.

## User experience

### Choose once in Settings

Keep the current **Report photos** navigation anchor (`#capture-photos`).
Put a native radio group at the top of its card. Both choices stay visible
and can be selected before setup. Keep both connections independently
manageable below it. Example after choosing Imgur on a device with only an
ImgBB key:

```text
Report photos
Default image service     ( ) ImgBB    (•) Imgur
For new images in Photo Topos and trip reports. Existing photos keep their service.

ImgBB                     Key saved                [Disconnect]
Imgur                     Set up on this device    [Set up Imgur]
Photo library                                      [Open photo library]
```

Use a fieldset, visible legend and labelled radios with native arrow keys.
Save on change using the existing Settings feedback. Keep focus on the chosen
radio. Selection never opens a prompt, contacts an image service, changes a key
or expands a form. Setup, disconnect and permission changes leave the selection alone.
Keep the group and both connections usable when the report editor is off.

Retain ImgBB's **Save key** flow. **Set up Imgur** expands its own row with
**Register application**, the exact callback with a
**Copy** action, a **Client ID** field, and **Connect Imgur**. The primary setup
uses the user's own application and account. Keep detailed form instructions in
the guide behind **How to connect**. A small **Anonymous uploads** disclosure
offers Client-ID-only setup as an explicit alternative; it uses the same
user-owned application. Connection status identifies the account or explicitly
says **Anonymous uploads**. Saving a Client ID alone must not say **Connected**.

Show a specific next action for the selected service on this device, such as
**Allow access** or **Reconnect Imgur**. If setup is missing, preserve the
choice even when the other service works. Never switch automatically after a
denial, disconnect, quota error or failed request.

### Review the destination where the image will be sent

| Surface | Display and behavior |
| --- | --- |
| New Photo Topos image, including report insert or replace | Put **Upload to [Imgur ▾]** beside the finish action. Use **Upload**, **Upload and insert** or **Upload and replace**. Changing the select saves only this draft. Copy, Export, format and report width stay independent. |
| Unconfigured destination | Keep the selector usable. Offer the existing ImgBB key dialog or **Set up Imgur…** in Settings. Preserve the draft and require a fresh upload action after returning from Settings. No background resume. |
| Rich report editor | In the existing image popover, **New pasted photos [Default · Imgur ▾]** offers the default or an explicit service for subsequent pastes in this editor session. The choice resets on reopen. Direct links and **Open Photo Topos…** keep their own paths. |
| Paste, including keyboard paste with the popover closed | Capture one destination for all files in the event. Keep the existing setup check. On failure remove provisional previews, name the service and offer setup or choosing another service before pasting again. On success show **Saved on this device. Uploads to Imgur when you save the ascent.** |
| Edit a pending report photo in Photo Topos | Show its service read-only. **Save and return** updates the local snapshot only. Change its service from the report's review list. |
| Hosted photo or pasted URL | Reuse the URL directly. Show the recorded service in the library. Editing a hosted photo as a new version creates a separate draft with today's default and leaves the original intact. |

Keep a compact **Review photos** control alongside the mode controls while
local references exist. Show counts by destination even after the temporary
paste message disappears. Include it in Rich, Markdown and Plain, and keep
review available beside the textarea if the editor is turned off mid-edit.
Do not add these controls to the climber biography.

```text
On save    1 to ImgBB · 1 to Imgur                         [Review photos]

Photo 1    Summit ridge             Upload to [ImgBB ▾]
Photo 2    Camp                     Upload to [Imgur ▾]    [Reconnect Imgur]
```

Open the list on request. Use document order, a local thumbnail, caption or
title and numbered labels so two unnamed photos remain distinguishable. Repeated
uses of one local ID share one row and one upload. Persist changes immediately
and roll back failed changes with an inline error. Only unsent drafts are
editable. Show confirmed uploads as **Uploaded to ImgBB · waiting to insert**
and uncertain ones as **Check Imgur** with guidance, using the actual service
in each case. Exclude both from the count still to send. Closing review returns
focus to its trigger. Normal Save requires no extra confirmation when all checks pass.

If a connection changed since paste, show **Imgur connection changed** with
**Check in Settings** and **Use current Imgur connection**. Keep account
details in Settings. Identify anonymous mode explicitly before acceptance.
Approval updates the affected pending photos only. The user then saves again.

Reserve the wider action label and a stable feedback area within each surface.
At narrow widths stack the selector above the action group. Use the same
control positions for both services. Announce progress in a polite live region,
guard duplicate keyboard and pointer actions and keep completion text
noninteractive. Setup disclosure and review are deliberate expansions.

### MP4 entry

Add **Upload video…** beside the existing video URL control. It opens a dedicated
video mode in the packaged uploader, with file selection, native preview,
duration/size and **Upload to Imgur and insert**. Show **Imgur only · MP4**
up front. The image default neither selects a video service nor changes when
the user uploads a video. Reuse the existing helper
tab and return-authority design; keep Photo Topos' drawing UI for images.

For the first version, MP4 uploads finish in that helper before insertion into
the report. Do not introduce pending local-video placeholders, video clipboard
paste, drag/drop upload, trimming, transcoding, or video annotations. This avoids
expanding the photo-only 16 MiB messages and native Save gate to large videos.
The resulting remote video can still round-trip through all three editor modes.

Show separate **Uploading…** and **Processing video…** states when needed. Only
show a percentage if the transport measures sent bytes. Keep cancellation
available; canceling a request does not establish that Imgur deleted its copy.

The original MP4 is uploaded, including audio and any embedded metadata. State
that briefly at file review; do not reuse the photo flow's metadata-stripping
promise. Do not claim that Imgur will preserve audio until tested.

## Credential setup without Postman

### Default: register your application, then connect in Settings

1. Settings supplies a **Register application** link and the exact callback for
   this installed extension, with **Copy**. The user signs in to Imgur, registers
   their application, and copies the returned Client ID. Verify and document the
   current form choices. The extension cannot issue a Client ID or register on
   the user's behalf. If registration is unavailable, explain that limitation
   and preserve ImgBB and existing direct-URL insertion.
2. The user pastes the Client ID and selects **Connect Imgur**. Obtain necessary
   permission and start browser authorization with that user's Client ID,
   `response_type=token`, a cryptographically random one-use `state`, and the
   registered callback. No Client Secret field is required for this flow.
3. Use `identity.getRedirectURL()` and `identity.launchWebAuthFlow()` where
   supported. Add the identity permission only with this flow. Register the exact
   callback for each supported browser/distribution; a user may need separate
   applications for different callbacks. Verify Chrome, Firefox, installed
   builds, and development extension IDs separately; callback support is not
   established by a mocked response. See
   [the browser identity API](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/identity/launchWebAuthFlow).
4. Check exact callback origin/path, matching state, expiry, denial, replay, and
   the Client ID and connection generation captured when authorization started.
   Parse tokens only in extension-owned code. Drop the full callback URL
   immediately; never log, sync, or display it.
5. Validate account identity with a read-only request, then atomically store the
   Client ID, access token, account identity, and expiry locally. Show **Connected
   as …**. Stage a replacement Client ID separately until its authorization
   succeeds; never pair it with the old token. Keep the previous connection if
   replacement fails, and let disconnect invalidate late callbacks.
6. Reconnect on expiry in v1. The documented refresh exchange requires a secret;
   collecting client secrets and implementing unattended refresh are outside
   this version. Discard any unused refresh token returned by authorization.
   Never switch to anonymous uploads or another application on expiry.

The extension assists registration and handles tokens after browser consent;
users need neither Postman nor manual access-token copying. It does not remove
the requirement for their own registered application.

### Optional: anonymous uploads with your own Client ID

1. After registering their application, the user opens **Anonymous uploads**,
   enters its Client ID, and chooses **Save and use anonymous uploads**. No client
   secret or access token is needed for the documented anonymous-image flow.
   A read-only credential check proves only that check, not upload permission.
2. Explain that anonymous uploads are not added to the user's account. Preserve
   deletion capability locally; after a response-lost upload, account-gallery
   inspection may not recover it. This is why account connection is preferred.
3. If live probes show anonymous MP4 is unavailable, require account connection
   for MP4 and say so in the video setup state. Moving between anonymous
   and account uploads is an explicit connection change, never an error fallback.

Postman's collection is an optional API testing workspace. It still requires
registered client credentials; importing it is not a way to obtain one's own
Client ID. Never reuse the ID embedded in its demonstration script.

### cURL examples for the guide

These are proposed examples, not commands executed during this planning task.
They require existing credentials. Placeholder values are intentionally not real
keys; for actual use, load credentials without saving them into shell history.

Read-only Client ID check:

```sh
curl --fail-with-body --silent --show-error \
  --header "Authorization: Client-ID ${IMGUR_CLIENT_ID}" \
  https://api.imgur.com/3/credits
```

After explicit account authorization, an MP4 upload following the current
collection's multipart contract:

```sh
curl --fail-with-body --silent --show-error \
  --header "Authorization: Bearer ${IMGUR_ACCESS_TOKEN}" \
  --form 'image=@/absolute/path/summit.mp4;type=video/mp4' \
  --form-string 'type=file' \
  https://api.imgur.com/3/image
```

For advanced manual use outside the extension, a user-owned registered client
with an existing refresh token can run the following. This does not imply that
the v1 extension retains refresh tokens or offers automatic refresh:

```sh
curl --fail-with-body --silent --show-error \
  --request POST https://api.imgur.com/oauth2/token \
  --data-urlencode "client_id=${IMGUR_CLIENT_ID}" \
  --data-urlencode "client_secret=${IMGUR_CLIENT_SECRET}" \
  --data-urlencode "refresh_token=${IMGUR_REFRESH_TOKEN}" \
  --data-urlencode 'grant_type=refresh_token'
```

The last command obtains a new **access token**, not a new API application key.
Its response contains credentials. Do not use deprecated PIN/code recipes to
bootstrap it; initial authorization remains a browser interaction. Do not add
automatic POST retries to either example.

## Implementation design

### One preference and a destination for each image

1. Define `ImageService = 'imgbb' | 'imgur'`, its strict parser and
   `defaultImageService` in [settings-schema.ts](../../src/settings/settings-schema.ts).
   Keep the preference portable like report width. An absent setting on a
   successful read seeds ImgBB. Map a present invalid setting to `null`
   (unavailable) until repaired. Reject unknown values in patches, imports, messages and
   versioned records. A disabled adapter is unavailable even if its ID is valid.
2. Read with [Settings.requireCurrent()](../../src/settings/settings.ts)
   and subscribe with an unreadable handler. Fail-soft `get()` can turn a
   storage failure into a plausible ImgBB choice. On failure select neither,
   offer **Retry** and allow an explicit per-image choice. Keep previously
   pinned work usable. Reuse the [slope source](../../options/slope-source.ts)
   radio interaction and [Options save queue](../../options/options.ts).
   Ignore late reads, serialize rapid changes, confirm only the latest intent
   and restore the last authoritative choice on failure. Restrict
   `SETTINGS_PATCH` requests containing `defaultImageService` to the exact Options page in
   [background.ts](../../src/background/background.ts). Keep the MAIN-world
   settings write allowlist unchanged.
3. Include the service ID in browser sync, ordinary settings files and GitHub
   settings backup. Preserve the current preference when restoring an older
   file that omits it. Check field presence before `settings-transfer.ts`
   fills defaults and cover both restore routes. Update the
   [portable inventory](../settings-storage-and-sync.md#complete-portable-settings-inventory).
   A restore or sync never grants access or authorizes a transfer.
4. Resolve once at **New photo** or paste, before decoding or queuing files.
   Use the explicit session choice for pastes when set, otherwise the latest
   confirmed default. A new standalone file, archive imported as a new draft,
   or new version of a hosted image starts fresh. Reopening an editable
   draft, recovering a tab or returning a local report edit retains its
   destination. A late default read cannot override a manual choice.
   Store the result in the catalog's existing `remote.provider`. Only an
   explicit change on an unsent draft may replace it. Never resolve a default
   during Save, retry, journal recovery or library insertion.
5. When the default cannot be read, let a new Photo Topos draft carry
   `provider: null` until the user chooses a service or explicitly retries
   the settings read. Editing, autosave, Copy and Export still work. Show
   **Choose a service** before upload. Require a valid service before creating
   a pending report photo or an upload operation. Never infer ImgBB from null.

### Photo Topos and report routing

- In [photo-output.ts](../../src/photos/photo-output.ts) derive the finish
  slot, sizing label and help from the selected service and its readiness.
  Keep the four existing finish contexts. In [photos.ts](../../photos/photos.ts)
  and [photo-routes.ts](../../src/background/photo-routes.ts) bind the selected
  service, connection generation, file revision and return context at activation
  before any await. Request needed optional access in the click handler.
  After encoding, recheck permission and lease only the matching credential
  immediately before dispatch. If the binding changed, stop and ask for review.
  Never substitute a newly saved key for a tab-only or just-entered key mid-action.
  Rotate an opaque, device-local generation on replacement, import, removal,
  account or anonymous-mode changes. Do not use the key or a timestamp as the ID.
- Extend `PHOTO_REPORT_STATUS` and `PHOTO_REPORT_CREATE` to check the same
  selected provider in the worker. Preserve the trusted paste capability.
  Keep [local references](../../src/photos/report-photo.ts) unchanged.
  Add a bounded, owner-checked metadata read for the IDs in the current
  report so review and restore do not fetch full pixels. Refresh on edits,
  undo, redo, mode changes and helper returns. Ignore stale responses.
  Share the resulting state with Rich node labels and the Markdown preview.
  Keep the connection generation in the private snapshot. Missing legacy
  bindings and changed generations require review. Expose only readiness,
  upload mode and a change flag alongside the service and snapshot ID.
  Bind acceptance to the exact reviewed connection through a short-lived
  opaque handle. Refresh the snapshot ID on acceptance. Reject a second
  connection change during review.
- Add an explicit trusted change action for a pending photo. In one
  [photo-store.ts](../../src/photos/photo-store.ts) transaction verify owner,
  accepted snapshot, draft state and absence of an operation, then update
  the catalog provider and the private `report-image:` snapshot binding.
  Use an opaque snapshot ID that changes on content or destination edits.
  Reject stale writes, including an older helper's **Save and return**.
  Inherit the accepted parent's provider for a child edit. A backup-only
  revision change must not invalidate otherwise unchanged pixels.
- In [report-local-photos.ts](../../src/reports/report-local-photos.ts) wait
  for paste preparation and pending edits. If a destination was still loading
  or changed during Save, show the completed review and require a fresh Save.
  Freeze the ordered, unique local IDs and visible destinations. Before any
  POST, preflight the entire batch in
  [report-photo-service.ts](../../src/background/report-photo-service.ts).
  Reconcile confirmed results first. Validate owner, snapshot, content,
  provider, permission and current connection for every remaining item.
  Block stale, unknown or unready entries with a specific remedy. Never
  request setup from native Save. Compare against the snapshot IDs the editor
  displayed so another tab cannot silently change a destination or connection.
- Bind that list and its connection generations to the existing trusted
  Save grant, sender and report. Accept only the next ID once. End the batch
  on failure, expiry, navigation or lost worker state. Recheck each snapshot
  atomically in `beginUploadOperation` and verify the connection again before
  dispatch. Record a provable pre-dispatch cancellation as unsent. Once a
  request may have left, preserve its original identity and recovery state.
  A failed check never allows a replacement credential or automatic replay.
- Preserve the existing all-items-before-replacement rule. If photo 1 commits
  on ImgBB and photo 2 is refused by Imgur, retain both placeholders and show
  **Uploaded to ImgBB · waiting to insert** for photo 1. The next trusted
  Save reuses that result without ImgBB credentials or another POST. Only
  after all URLs are ready, the report is unchanged and references are
  recorded may native submission resume once through the original submitter.

### Provider contracts and data migration

Add a small provider registry under the proposed **src/media/** directory and a
separate Imgur client.
Keep provider-specific endpoint, authorization, capability, response validation,
and error mapping in each adapter. Callers select a fixed provider identifier;
messages cannot supply arbitrary upload URLs or authentication headers.

A normalized result needs `provider`, `providerId`, `kind`, a direct `url` when
ready, a viewer URL, optional thumbnail/poster, MIME type and dimensions, plus
video duration where known. Preserve submitted-file metadata separately from
provider output metadata because a host can transform a file. Optional Imgur
thumbnails must not be invented to satisfy ImgBB's mandatory thumbnail fields.
Keep private deletion capabilities outside this public result.

Version the existing catalog and local journal; do not rename the entire photo
subsystem. Read version-1 entries as `kind: 'image', provider: 'imgbb'`, preserving
IDs, URLs, captions, references, project/source format, hashes, tombstones, and
secrets. Add discriminated validation for video: no annotation project or fake
JPEG export. Migrate metadata on controlled writes and change the IndexedDB
version only where its stores/indexes require it. Handle old open tabs and
unsupported future schemas without discarding records.

Require provider agreement across draft, operation, response and commit.
Migrate legacy ImgBB operations and accepted report snapshots alongside their
photos. Only recognized legacy shapes may infer ImgBB. Keep the existing
ImgBB delete-URL validation. Represent Imgur deletion by a private delete
hash or account-owned identity when available. A validated Imgur success
without a deletion capability keeps the URL and records that limitation.
During restore, retain a local secret only for the same provider, media kind,
remote ID and applicable account scope. The current `sameRemote` check in
`photo-store.ts` compares only the ID. Local removal never
issues remote deletion. A future explicit remote-delete action must construct a
fixed API request and validate provider/account identity; do not turn a hash
into an invented browser link.

Extend [catalog backup/import](../../src/photos/photo-backup.ts) and format
versions alongside validation, so Imgur
and videos cannot disappear on restore. Keep credentials, deletion capabilities,
upload journals, pixels, and MP4 bytes out of GitHub catalog backups. Preserve
existing photo project archives. In v1, videos offer original-file download and
metadata recovery, not a misleading Photo Topos project archive.

### Upload lifetime and recovery

Use the packaged uploader for long video transfers. Chrome documents worker
termination when a fetch response takes more than 30 seconds; increasing our
JavaScript timeout is insufficient. See
[service-worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle).
The existing small pasted-photo worker path stays bounded and gains provider
dispatch; verify its interruption behavior separately.

Keep blobs in extension IndexedDB and send identifiers/metadata between contexts.
Never base64 a 200 MB video into runtime messages or report drafts. Before POST,
validate nonzero file size, MP4 type/container, finite duration, dimensions, and
native preview support. Treat malformed/undecodable files as actionable failures.
Use a single active video upload, bounded metadata reads, and bounded hashing
that avoids loading multiple full file copies. Release object URLs, media
elements, buffers, and upload listeners on replacement, cancel, or page close.

Preserve the durable ordering:

```text
local snapshot + provider/account selection
  → durable request-started journal
  → one POST
  → durable response with remote identity and any private deletion capability
  → processing check if required
  → committed playable media in library
  → one-use report insertion
  → journal cleanup
```

If Imgur returns an ID before a playable result, preserve that known acceptance
and add a processing state. Use bounded, rate-aware GET polling only for that
known ID. Persist enough to resume a status check after restart. Do not invent a
processing endpoint or assume it always occurs; lock the actual state/response
contract from the probe. Processing timeout means **Uploaded; still processing**,
with **Check status**, not permission to upload again.

Distinguish refusal, unknown remote outcome, accepted/processing, and committed
but not inserted. Transport abort, unexpected proxy HTML, unreadable success, or
lost response must not trigger another POST. A report closing after commit
leaves a reusable library item. Respect rate-limit/reset headers; reconcile
known IDs with GET, and never automatically switch host/account or retry POST.
An account list with similar names/times is not proof of duplicate identity.

Validate returned direct URLs against Imgur's observed HTTPS media origins;
reject credentials, unsupported schemes, arbitrary endpoints, and unexpected
redirects. A viewer page or `.gifv` wrapper is not a playable video URL. Use the
returned direct MP4 field/URL; do not guess by changing a file extension.

### Permissions, secrets, and report insertion

Add only optional `https://api.imgur.com/*` API host access, requested from a
user action. Avoid wildcard Imgur content scripts. Request any additional
origin only if a verified extension fetch requires it; ordinary report playback
does not justify broad API permissions. Fixed API requests omit browser cookies
and referrers and do not forward tokens across redirects.

Store the user-owned Client ID and account credentials together in a separate
device-local connection record. The worker owns connection management. Only the
exact packaged uploader may obtain the Client ID or access token needed for the
chosen upload mode, bound to the operation and current connection. V1 neither
collects client secrets nor retains refresh tokens. Neither Peakbagger world,
general status replies, URLs, logs, nor GitHub backups receive credentials.
Removing credentials prevents subsequent uploads without erasing library items.

Keep the current **Include saved credentials** list (ImgBB, Open-Meteo, GitHub
and Garmin). Exclude Imgur Client IDs, account details, connection generations
and tokens from every export in v1. Restoring the preference on a new device
requires separate Imgur setup. Keep any existing local connection intact.

Return only public `{ localId, kind, url, width, height }` and supported text
metadata through the existing bound helper handshake. Validate kind and URL on
both sides; look up the committed record rather than trusting a claimed result.
Images retain their current caption/alt behavior. Videos use the existing video
node, controls, no autoplay, and existing width rules. Video captions and new
embed providers are outside this change.

Keep `JournalText` as submission authority. Preserve Rich/Markdown/Plain round
trips, draft restore, dirty-state guards, trusted native Save behavior, and
one-use source tab/frame/document/report checks. Do not add gallery publication,
account-wide media import, or automatic remote deletion.

## Execution sequence and acceptance

Commit each independently verified unit within these stages separately.

1. **Image feasibility.** Verify a new user's signed-in application
   registration/retrieval, exact callback behavior, permitted hosting use, and
   one user-authorized image upload per supported auth mode. Read that
   application's quota/reset data without deliberately exhausting its limits.
   Capture sanitized response fixtures and limits. Prove the intended hidden
   fixture can load the real extension before UI implementation. Keep Imgur
   unavailable in production until the image checks pass end to end.
2. **Provider-neutral image upload.** Introduce adapters, pinned host selection,
   versioned catalog/journal/secrets, and migrations while preserving all current
   ImgBB behavior. Cover source/export formats, captions, archives, backups,
   interrupted requests, multiple tabs, and return-after-commit behavior.
3. **Imgur connection.** Add the adapter, optional permission and setup. Implement
   user-owned Client ID setup and in-extension account authorization as the
   standard flow. Test expired/revoked tokens, denied permission, state/replay,
   Client ID replacement, disconnect/reconnect races, and secret exclusion.
   Verify that requests use the selected user's application, quota failure never
   changes it, and the build contains no default or fallback Imgur Client ID.
4. **Image default and upload routing.** Wire the schema, transfer, Settings
   radios, Photo Topos and report review through the same provider contract.
   Run the image acceptance cases below, update the guides and privacy
   disclosures and verify both providers before exposing the choice.
5. **MP4 uploader and library.** Separately verify authorized MP4 uploads per
   supported auth mode, playback, audio, processing and limits. Add video
   metadata, preview, blob retention,
   streaming/bounded preparation, processing recovery, and typed insertion.
   Cover over-limit/empty/corrupt files, unsupported decoding, cancellation,
   slow uploads, worker restart, helper close, quota failure, revoked permission,
   processing failure, rate limits, and provider changes during a transaction.
6. **End-to-end and documentation.** Update the photo guide, report-editor guide,
   architecture/privacy docs, settings transfer copy, and build composition.
   Add intercepted Imgur image/video/processing routes to the real packaged
   HTTPS Peakbagger fixtures. Verify all editor modes, library reuse, draft
   restore, and both native Save controls without duplicate uploads.

### Image acceptance cases

| Exercise | Required result |
| --- | --- |
| Upgrade, choose each default, reopen, sync and restore | Existing users start on ImgBB. Each choice seeds both new upload paths. Old settings files preserve the choice. Missing setup on another device prompts no automatic request. |
| Rapid radio changes, failed read/write, invalid value or forged patch | Last successful choice wins. An unreadable choice is visibly unavailable. Local editing and export work. Invalid writes fail. Changing the default sends no media or credential request. |
| Override one image, then start another and reopen the first | The override persists only on that draft. Verify the exact endpoint, authorization mode and request count for both directions. Existing URLs and library reuse require zero POSTs. |
| Paste a batch, change the default during preparation, edit one service, restore the report | All files in the paste share its original destination. Only the explicitly edited item changes. Check repeated references, undo, Plain mode and native handoff. |
| Two services, one unready before Save | Zero POSTs. Keep the report open. Recover after setup and a fresh Save. Test both native buttons and keyboard submit. |
| Second provider refuses, loses its response or commits before interruption | Reuse the first result. Only a definite refusal allows a fresh upload. A lost response stays blocked. Never submit unresolved placeholders. |
| Concurrent retarget, late helper return, credential swap during review or encoding, or grant replay | Reject stale operations. Require approval for a changed connection and a new Save. A dispatched request keeps its original journal through restart. |
| Restore legacy items and identical remote IDs across services | Preserve valid legacy URLs and private capabilities. Never attach another service's deletion secret. No credentials, private snapshots or journals in catalog backup. |

Run focused tests beside `test/photos`, `test/reports`, `test/options`,
`test/background` and `test/settings`, plus manifest/build/privacy guards.
Extend `scripts/verify-report-photos.mts` with intercepted provider requests
and both failure and recovery states. Run `npm test`, `npm run typecheck`,
`npm run lint`, `npm run check:typescript-policy` and `npm run verify -- browsers`
for the image release and again for the video changes.

Visually inspect Settings, the photo uploader, video uploader, and report
review and playback at 1280×900 and 720×900 in light/dark contexts, at normal
and enlarged zoom in dedicated hidden Chrome and Firefox profiles. Drive idle,
slow pending, denial, error, retry and success with keyboard and pointer.
Check long messages, wrapping, focus, duplicate activation and hidden controls.
Compare action and heading rectangles, following native content and scroll
through each transition within one CSS pixel for rounding. Gate on visible
conditions. Record browser/version, renderer and viewport. Native video
decoding/rendering and permission prompts require their own evidence.
No full-display screenshots or use of the user's normal browser for routine QA.

Mocks cannot prove Imgur account enrollment, upload permission, real processing,
audio retention, or Peakbagger server acceptance. Before claiming live support,
have a user-authorized report saved/reopened and viewed without the extension.
Verify owned browser/process/profile teardown and retain only deliberate evidence.

## Closure ledger

| Category | Current state |
| --- | --- |
| Fixed and verified | Reviewed Settings, Photo Topos, paste, Save, journal and restore assumptions against the repository. Confirmed the registration redirect and checked the signed-in settings and published API collection. |
| Intentionally not changed | ImgBB remains the initial service. Existing credentials, photo formats, metadata stripping, native Save authority and captions stay intact. Arbitrary embeds, video editing or paste, automatic publication or deletion, shared applications, quota fallback, client secrets and unattended refresh are outside scope. |
| Changed but not fully proven | Documentation only. We did not verify new Client ID issuance or permission for this hosting model. The proposed picker, overrides, mixed-service Save, recovery, MP4 behavior, live limits, OAuth callbacks and server save/reopen remain untested. No implementation work is scheduled. |
