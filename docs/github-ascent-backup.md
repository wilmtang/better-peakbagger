# GitHub backup and recovery: complete design and failure model

This is the single maintained design for GitHub backup. It covers the
manual saved-ascent action, automatic backup after Add/Edit, opt-in deletion
mirroring, full-profile backup, source-data acquisition, snapshot correlation,
batching, repository writes, the settings, climber-list and photo companion files,
the photo-library metadata recovery file, authentication, failure handling, and
the regressions that established the current invariants.

The completed implementation records remain in
[archive/github-ascent-backup-plan.md](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/github-ascent-backup-plan.md) and
[archive/full-profile-backup.md](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/full-profile-backup.md), with favorite
climbers in [archive/favorite-climbers.md](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/favorite-climbers.md). Those
files are historical. When they disagree with this document or current code,
this document and current code win.

Real GitHub device authorization, a rate-limited live Peakbagger Add/Edit, live
stored-GPX timing, and a scratch-repository commit remain manual pre-release
checks. They require the maintainer's signed-in sessions and must not be turned
into high-volume production-site automation.

## The contract in one paragraph

Every backup is a **complete replacement of one persisted Peakbagger ascent**,
not a patch assembled from whatever a display page happens to render. All three
entry points read raw ascent fields through the same edit-form snapshot builder,
classify Peakbagger responses through the same body-aware reader, serialize
through the same payload builder, and write through the same GitHub client and
worker queue. Manual and automatic individual backup are literally the same
`runBackup()` path. Full-profile backup has different orchestration and a
deliberately different way to discover whether a GPX exists, but its form
fields, response validation, GPX body validation, snapshot schema, and GitHub
writer are shared.

Settings, the two climber lists, and the photo library use separate root files.
Each has manual backup and restore actions. Settings and photo metadata have
automatic backup switches. The two climber lists share a two-way sync switch.
All automatic transfers start off on new installations.
Upgrading an existing local connection preserves its previous choices. They share the worker's
credential gate, write queue, repository marker validation, atomic commit, and
conflict retry, but never enter an ascent payload or the ascent
automatic-backup path. Photo recovery is metadata-only and performs a semantic
record merge before writing or restoring.

## The three shipped ascent entry points

| Concern | Full profile | Automatic after Add/Edit | Manual saved-ascent action |
| --- | --- | --- | --- |
| User trigger | **Back up all ascents and TRs** or confirmed **Refresh all** on the owner's `ClimbListC.aspx` | Ascent backup enabled; a confirmed Add/Edit success routes to `ascent.aspx` | **Back up ascent and TR** beside Peakbagger's owner actions |
| Raw fields | Fetch each owner-only `AscentEdit.aspx?aid=…`; shared persisted-form reader | Fetch that ascent's owner-only edit URL; shared persisted-form reader | Same as automatic; the same `runBackup()` function |
| Raw-field mapper | `src/ascent/ascent-snapshot.ts` via `src/ascent/ascent-backup-source.ts` | Same | Same |
| Report body | Persisted `JournalText`, bracket markup converted to Markdown | Fresh save-time exact Markdown sidecar when present; otherwise persisted `JournalText` conversion | Fresh sidecar if a matching save transaction still exists; otherwise persisted conversion |
| GPX existence | Owner-list GPS marker | Actual GPX link on `ascent.aspx` | Actual GPX link on `ascent.aspx` |
| GPX URL | Shared canonical `GPXFile.aspx?aid=<aid>&sep=1` builder | The exact display-page link | The exact display-page link |
| GPX validation | Shared response/body classifier requires `<gpx` | Same | Same |
| Worker message | `GITHUB_BACKUP_PROFILE_BATCH` | `GITHUB_BACKUP_ASCENT` with `auto: true`; `GITHUB_CHECK_ASCENT_BACKUP` on an ordinary revisit | `GITHUB_CHECK_ASCENT_BACKUP`, then `GITHUB_BACKUP_ASCENT` with `auto: false` only when clicked |
| GitHub unit | Up to ten ascents in one atomic commit | One ascent in one atomic commit | One ascent in one atomic commit |
| Durable resume point | Repository folder leaves | Repository state; pending save snapshot is only a short-lived report aid | Repository state |

The GPX discovery difference is intentional. Fetching every display page during
a profile sweep would add one request per ascent solely to find a link whose
existence is already represented by the owner list. The profile path therefore
trusts the verified list marker and centralizes the current URL shape in one
helper. Individual backup is already on the display page and follows its exact
link, which automatically tracks endpoint query changes.

## Non-negotiable correctness invariants

1. **A committed snapshot is complete.** `pageComplete: true` means the payload
   came from a validated owner edit form, not from a sparse display-page scrape.
2. **Missing and blank are different.** A blank control means the user cleared
   that field and the old value must disappear. A missing control means the page
   is incomplete and the backup must abort.
3. **Identity is checked twice.** The page surface proves ownership through the
   edit link; the shared form reader checks the requested ascent and peak ids;
   the worker checks message shape and ascent ids again.
4. **Track state is three-valued.** There is authoritatively no track; there is
   a validated GPX string; or a track was expected but could not be read. The
   third state aborts and must never be coerced to "no track."
5. **Peakbagger reads stay in a Peakbagger tab.** Content scripts use the signed-
   in, same-origin session. The background worker does not fetch private ascent
   forms or tracks.
6. **Raw provider GPX is not backup input.** Backup exports only Peakbagger's
   stored, user-published GPX. The Garmin/Strava capture privacy boundary is
   unchanged.
7. **Automatic means after a proven save.** A normal revisit must not produce a
   new commit. Automatic backup requires a fresh matching save-time snapshot.
8. **The token never enters a content script.** Only status, repository display
   name, folder leaves, payloads, and typed results cross extension messaging.
9. **Every branch change is atomic and non-forced.** A batch becomes visible
   only when one commit's branch-ref update succeeds.
10. **There is one extension-owned branch writer.** Manual, automatic, and
    profile writes share one worker promise queue. External writers are handled
    by bounded optimistic-concurrency retries.
11. **GitHub is not used to repair an incomplete read.** Merging a sparse new
    payload with old committed JSON would preserve values the user may have
    intentionally cleared. The safe operation is to reject the sparse read.
12. **The repository is the full-profile checkpoint.** In-memory pipeline state
    is bounded and disposable; committed `-a<aid>` folders determine later work.
13. **Current means page content, not provenance.** The passive comparison pins
    structured ascent and peak fields, `report.md`, and optional `track.gpx`.
    It ignores only `ascent.json.backup`, whose sync time and extension version
    can change without the Peakbagger record changing.
14. **Deletion is proven, scoped, and non-forced.** The editor records intent
    before Peakbagger receives a native Delete submit, but GitHub changes only
    after a fresh, authenticated, complete My Ascents list proves the aid absent
    and Peakbagger serves that ascent's own page as gone.
    Only `report.md`, `ascent.json`, and `track.gpx` are removed; user files and
    Git history remain.

## Runtime ownership

| Module | Owns | Must not own |
| --- | --- | --- |
| `src/reports/report-editor.ts` | Pre-Save flush, exact Markdown sidecar, save-time snapshot emission | GitHub token, repository writes, post-save identity guessing |
| `src/ascent/ascent-snapshot.ts` | The only mapping from Peakbagger form control names to raw snapshot fields | Network, extension storage, GitHub serialization |
| `src/ascent/ascent-saved.ts` | Add/Edit success recognition and routing to the saved ascent | Clicking Save, constructing backup payloads |
| `src/ascent/ascent-delete.ts` | The two observed native Delete submitters, combined confirmation, and pre-submit intent handoff | Treating a click as server success or accessing GitHub |
| `src/ascent/ascent-page.ts` | Saved `aid`, owner edit link, peak fallback, date fallback, actual GPX link | Raw form-field or rendered-report backup scraping |
| `src/ascent/ascent-backup-source.ts` | Authenticated Peakbagger reads, response classification, edit-form completeness, identity checks, persisted snapshot construction, profile GPX URL | UI, queue policy, GitHub access |
| `src/ascent/ascent-backup.ts` | Compact saved-ascent control and the shared manual/automatic individual orchestration | Form mapping, GitHub credentials |
| `src/profile/profile-backup-core.ts` | Pure owner-list parsing, response classifier, work diff, producer/consumer state machine and limits | Browser APIs, tokens, DOM globals |
| `src/profile/profile-backup.ts` | Owner-list UI, full-list fetch, deletion confirmation, per-ascent production, progress/pause/resume | Raw field mapping, GitHub credentials |
| `src/favorites/favorite-climbers.ts` | Pure favorites cleaning, backup serialization, parsing, and stable signatures | DOM, storage, GitHub access |
| `src/settings/settings-transfer.ts` | Pure known-key settings payload, parsing, serialization, and stable signatures through the shared schema | DOM, storage, GitHub access |
| `src/photos/photo-backup.ts` | Pure bounded `photo-library.json` serialization, signatures, semantic merge, tombstones, and metadata-only reconstruction | IndexedDB, pixels, credentials, network |
| `src/photos/photo-store.ts` | Authoritative photo IndexedDB transactions and backup-snapshot reads | GitHub token, network, backup merge policy |
| `photos/photos.ts` | Photo recovery status, manual actions, automatic toggle, preview copy, and explicit conflict choice | GitHub credentials, repository writes, or claiming pixels were restored |
| `options/climber-list-backup.ts` | Per-list transfer and conflict review, guarded Undo, and the shared sync switch | Backup serialization, GitHub credentials, or repository mutation |
| `options/settings-backup.ts` | File transfer, the explicit sensitive-connection opt-in, GitHub transfer controls, auto toggle, and confirmed settings replacement | Repository mutation or exposing a credential outside the selected manual file operation |
| `src/background/background.ts` | Sender gates, session-state keys, session-state serialization, cleanup coordination, message routing | Peakbagger DOM parsing or GitHub route implementation |
| `src/background/github-routes.ts` | Session snapshots, auth lookup, the shared write queue and its commit, root-file serialization, GitHub message handlers, automatic-backup alarms/state | Peakbagger DOM parsing or exposing credentials outside the worker |
| `src/github/github-write-queue.ts` | Pure write ordering: exclusive operations, root-file batching, last-write-wins squashing, superseded reporting | Network, storage, tokens, or what a commit contains |
| `src/github/github-backup.ts` | Pure folder naming and JSON/Markdown/file payload serialization | DOM, tokens, network |
| `src/github/github-errors.ts` | One stable GitHub integration error code set, error type, and worker-safe serialization | HTTP requests or user-interface copy |
| `src/github/github-api.ts` | Every authenticated `api.github.com` request: origin validation, headers, no-cache policy, JSON parsing, and HTTP classification | OAuth device-flow form posts or repository algorithms |
| `src/github/github-client.ts` | Repository inspection, atomic Git Data writes, owned-file pruning, conflict retry | Peakbagger data acquisition or UI |
| `src/github/github-auth.ts` | Device-flow protocol, paginated installation/repository discovery through the shared REST transport, and local token/repository storage | Synced settings or content-script exposure |

The bundle composition in `scripts/build-config.mts` pins
`ascent-backup-source.js` into both individual and profile bundles. Tests pin
that composition so a future refactor cannot silently give the surfaces
different source readers again.

## End-to-end topology

```mermaid
flowchart LR
    E["ascentedit.aspx<br/>live Form1 + report sidecar"]
    S["storage.session<br/>30-minute save snapshot"]
    A["ascent.aspx<br/>owner edit link + actual GPX link"]
    L["ClimbListC.aspx<br/>verified all-years owner list"]
    R["shared Peakbagger source reader<br/>classify + complete form snapshot"]
    P["profile bounded buffer<br/>30 ascents or 32 MiB"]
    W["background worker<br/>sender gates + one write queue"]
    G["GitHub client<br/>tree + commit + non-forced ref update"]

    E -->|"GITHUB_BACKUP_SNAPSHOT"| S
    E -->|"confirmed Add/Edit route"| A
    S -->|"same-tab-first correlation"| W
    A --> R
    L --> R
    R -->|"one complete ascent"| W
    R --> P
    P -->|"up to 10 / 4 MiB"| W
    W --> G
```

## Source acquisition: what “shared logic” means

### Authenticated fetch and response classification

`fetchPeakbaggerResource()` always uses:

```js
{
  credentials: 'include',
  redirect: 'follow',
  cache: 'no-store'
}
```

The classification does not trust `response.ok`:

- A Cloudflare managed challenge requires status 403 plus either
  `cf-mitigated: challenge` or `Just a moment` in the first 2,000 body
  characters; this strict detector lives in `src/peakbagger/peakbagger-cloudflare.ts`.
- status 0, 429, and 5xx responses classify as `transient`.
- other non-2xx responses classify as `wrong-content`.
- a GPX response is valid only if its body contains a `<gpx` root marker.
- an edit response is valid only if the body contains `Form1`, `JournalText`,
  `DateText`, and `PeakListBox`.
- a list response is valid only if its body identifies `ClimbListC.aspx` and an
  ascent-list heading.

This matters because Peakbagger endpoint failures and authentication redirects
can end at an HTTP 200 HTML error page. A status-only check turns an error page
into apparently valid data. Rejected bodies are not returned to callers as
successful text.

### Persisted form completeness and identity

`snapshotFromEditDocument()` performs one shared sequence:

1. Locate `Form1` by id or name.
2. Require `JournalText`, `DateText`, and `PeakListBox`. Their absence proves the
   response cannot be a complete ascent record.
3. Build URL parameters from the edit URL, then set the expected `aid`, `pid`,
   and `cid` when known.
4. Convert persisted `JournalText` from Peakbagger bracket markup to Markdown.
5. Call the one raw-field mapper, `ascentSnapshot.build()`.
6. Require the resulting ascent id and, when known, peak id to equal the
   requested identity.
7. Use the verified display/list date and peak name only when the edit form
   leaves those human-readable values blank.

The fallback does not turn a sparse page into a complete form. It supplies two
known list/display labels after the required edit controls and numeric identity
have already passed.

### Raw form-field map

`src/ascent/ascent-snapshot.ts` is the only module allowed to know these ASP.NET
control names:

| Snapshot field | Peakbagger source |
| --- | --- |
| ascent id, climber id, fallback peak id | edit URL `aid`, `cid`, `pid` |
| date, suffix | `DateText`, `SuffixText` |
| ascent type | checked `AscentTypeRBL` label |
| routes and external report URL | `RouteUp`, `RouteDn`, `URLTB` |
| gain/loss/distance | `GainFt`, `LossFt`, `UpMi`, `DnMi`, `ExUpFt`, `ExDnFt` |
| travel times | `UpHr` + `UpMin`, `DnHr` + `DnMin` |
| nights and elevations | `AscentNightsDD`, `StartFt`, `EndFt`, `PointFt` |
| quality | `AscentQuality` |
| gear | checked `GearCheckBoxList$…` labels |
| registered companions | links and labels in `OthersTable` |
| unregistered companions | plain-name rows in `OthersTable` |
| weather | `PrecipDD`, `TempDD`, `WindDD`, `VisDD`, `WeatherText` |
| peak | selected `PeakListBox` option, then verified URL/list fallback |
| report | `JournalText`, or the save-time Markdown sidecar described below |

`OthersText` is deliberately excluded. It is the autocomplete search input and
is normally cleared after adding a companion; the actual committed companion
state lives in `OthersTable`.

The snapshot layer preserves raw strings such as `"9,000"` or `"8.0"`. The
pure GitHub payload builder later converts finite numeric fields and omits blank
or unparseable values. This separation keeps DOM knowledge out of repository
serialization.

## Save-time transaction and Add/Edit routing

### Before Peakbagger Save

The report editor already has a synchronous flush boundary. On a qualifying
Save click or implicit form submission it:

1. flushes the active Rich/Markdown/Plain editor into `JournalText`;
2. resolves the report body to exact Markdown source when a valid Markdown
   sidecar exists, otherwise converts the submitted bracket markup;
3. serializes the live `Form1` through `ascent-snapshot.ts`; and
4. sends `GITHUB_BACKUP_SNAPSHOT` without delaying or changing the Peakbagger
   submission.

The snapshot is a best-effort Save attempt, not proof that Peakbagger accepted
it. It carries the attempt identity and submitted `JournalText`. Exact Markdown
reuse and automatic backup require that representation to match the complete
persisted form, normalizing only CRLF/CR line endings to LF. Tags, whitespace,
and blank reports remain significant. A mismatch uses persisted content for
manual backup, declines automatic backup, and retains the attempt for recovery.
Failure to capture a snapshot never blocks Save.

The worker stores at most ten pending records in `storage.session`, each with a
30-minute expiry. New ascents have no `aid` before Peakbagger accepts them, so a
plain climber + peak + date key is not globally unique. The storage key is
therefore:

```text
climberId | peakId | normalizedDate | source tab id
```

Matching prefers the same tab for a known `aid`, permitting cross-tab fallback
only for one unique positive `aid` match. New ascents require the original tab
plus peak and date. Each stored replacement has a unique generation; completed
writes consume only that generation. Reconciliation captures its candidate
before reading GitHub and compares the complete intended payload, including a
confirmed Markdown sidecar, before conditionally consuming it.

### After Peakbagger Save

Peakbagger does not reliably navigate to `ascent.aspx`. Add and Edit can both
finish on the same `ascentedit.aspx` URL in an ASP.NET UpdatePanel success view.
`src/ascent/ascent-saved.ts` therefore:

1. recognizes the observed success variants `Ascent Added/Saved Successfully`,
   `Ascent Added Successfully`, and `Ascent Saved Successfully`;
2. gets an edited ascent's id from the URL `aid`;
3. gets a new ascent's assigned id from Peakbagger's success-view photo link;
4. inserts **View the Saved Ascent** next to the native referring-page action;
5. observes the parent of the UpdatePanel because the panel itself may be
   replaced; and
6. follows the link only when GitHub backup is enabled, connected, automatic is
   enabled, the success view is still current, and the resolved id is unchanged.

The link is useful even when backup is disabled. No extension code clicks
`SaveButton` or `SaveButton2`.

## Individual backup: manual and automatic are one path

On `ascent.aspx`, `src/ascent/ascent-page.ts` reads only stable routing facts:

- `aid` from the page URL;
- ownership from an `AscentEdit.aspx?aid=<same aid>` link;
- peak id/name and a best-effort date fallback;
- the exact stored-GPX download link, when present.

The rendered report and other display fields are intentionally not backup
sources. The display page is presentation, not a lossless record.

After `GITHUB_BACKUP_STATUS` confirms enabled + connected, the extension mounts
a compact inline control beside Peakbagger's native owner actions. It reads the
same complete edit form and optional stored GPX used by manual backup, then sends
`GITHUB_CHECK_ASCENT_BACKUP`. The worker validates the marker and stable ascent
folder and compares only the extension-owned files. Matching content renders
**Backed up ✓**; a missing or changed backup renders the ordinary action. A
passive Peakbagger or GitHub read failure also falls back to the action so a
background status check never strands the user. While comparing, **Checking
GitHub…** is neutral, noninteractive status text in the reserved action slot;
only the available manual action has button styling. There is no fixed or sticky
banner, and none of these reads run while the feature is disabled or GitHub is
disconnected.

Manual individual and full-profile backup begin only from a trusted DOM
activation. The content script exchanges that event for a short-lived one-use
capability bound to the sender tab and action; profile backup upgrades it to a
cancelable session grant and renews that grant per batch. Automatic backup
after a fresh saved-ascent snapshot follows the ascent-backup switch and cannot
be manufactured from a page-script click.

The Settings ascent and TR backup panel performs a separate, extension-page-only
repository summary read. It reports either **No ascent and TR backups yet** or the
count of marker-validated ascent folders and links to the selected repository.
It refreshes when Settings regains focus, so returning from a bulk or individual
backup gives durable confirmation without exposing folder names to the page.

Both manual click and automatic entry call the same `runBackup(info, {auto})`:

1. fetch and validate the exact owner edit URL;
2. parse one complete persisted snapshot through the shared source reader;
3. if the display page has no GPX link, set GPX to `null` authoritatively;
4. if it has a link, fetch that exact URL and require valid GPX content;
5. send `GITHUB_BACKUP_ASCENT` with `pageComplete: true` and the `auto` flag;
6. render the commit link or a typed, retryable error.

Automatic mode has one additional worker rule: if no fresh save-time snapshot
matches, return `no-fresh-save`. The surface reuses its complete page read for
the same passive comparison, showing **Backed up ✓** or the manual action. This
is how an ordinary revisit avoids a surprise commit without losing current-state
feedback.

An individual backup or passive comparison also has a two-minute deadline for
the complete worker operation, including time spent behind the shared write
queue. The page changes its ordinary progress copy after 20 seconds so a slow
operation is not presented as routine. A timed-out write has an unknown outcome:
before showing Retry, the page performs a read-only complete-payload comparison.
If GitHub already holds the payload, the worker consumes the pending save
snapshot and reports success; otherwise the snapshot remains available and the
page exposes the typed timeout with Retry.

A BFCache suspension invalidates UI operations and clears their timers. On
restoration the surface rechecks ownership and connection, waits for any worker
write already in flight, then performs a fresh read-only comparison. It reuses
one control and never starts another automatic write merely because the user
traversed browser history.

### Merge precedence at the worker

When a pending snapshot has matching submission proof:

- the complete persisted form replaces ascent fields, including explicit
  blanks;
- nonblank persisted peak fields replace save-time peak fields;
- the confirmed exact save-time Markdown sidecar is retained, including an
  explicit empty report; and
- the worker stamps current extension version and `syncedAt`.

Without a pending snapshot, a manual backup remains safe because the content
script supplied a complete persisted form. Without both a pending snapshot and
`pageComplete: true`, the worker returns `no-data`.

## Opt-in deletion mirroring

**Remove ascent and TR backup files after I delete an ascent** is a separate, default-off
setting under ascent and TR backup. It is independent of automatic save backup but is
forced off when the parent ascent and TR backup gate is disabled.

The transaction deliberately has two phases:

1. `src/ascent/ascent-delete.ts` recognizes only `DeleteButton` and
   `DeleteButton2` on an existing positive-`aid` owner form. It pauses the
   native POST, asks for one combined confirmation, and records a 30-minute,
   session intent before resubmitting the original native button. The intent
   binds the source tab and this confirmation to the current GitHub connection,
   repository and branch.
2. The same tab's `ClimbListC.aspx` surface requests the complete all-years
   owner list. It never uses the open page, which may predate the ascent. When
   the aid is absent, it also reads that ascent's own page, which must be the
   signed-in frame Peakbagger serves for a missing ascent: no title, heading or
   peak. The worker rechecks the signed-in climber and mutates GitHub only then.
   If Peakbagger still lists the aid, the intent is cancelled and GitHub remains
   unchanged.

Inside the write queue the worker checks the connection, deletion settings,
expiry and original confirmation again. Reconnecting, switching destinations
or replacing the confirmation invalidates the queued request. Older intents
without a destination cannot authorize cleanup.

Before treating an ascent as absent, the list reader checks the final URL, the
served year, the owner’s export link after the table, and every ascent row. The
older link-based page must also have matching sort or units links. A
year-specific list, missing footer, duplicate ID or disagreement between the
date and edit links stops cleanup.

The Git client matches only folders whose terminal suffix is exactly
`-a<aid>`. One non-forced atomic commit removes only the three owned blob paths;
manually added files, root files, other ascents, and repository history remain.
A matching folder that contains only user files is an idempotent no-op. Pending
and briefly completed intents also act as tombstones inside the shared worker
write queue, so a stale individual or profile backup cannot resurrect the
deleted ascent. A confirmed Delete also clears its device-local trip-report
draft and suppresses the page-exit autosave race.

## GPX semantics

The writer accepts `string | null`, but acquisition must preserve three states:

| Observation | Meaning | Action |
| --- | --- | --- |
| No display link / no verified list GPS marker | Peakbagger stores no track | Commit without `track.gpx`; an old owned `track.gpx` is removed on re-sync |
| Link/marker exists and body validates as GPX | Track is present | Commit the returned bytes as `track.gpx` |
| Link/marker exists but request, redirect, or body validation fails | Track state is unknown | Abort that ascent; never replace with `null` |

For individual backup the link itself is the existence signal. For profile
backup the owner-list GPS icon/title is the existence signal and the shared
helper builds `/climber/GPXFile.aspx?aid=<aid>&sep=1`. The retired
`GetAscentGPX.aspx` endpoint can redirect to a 200 HTML error page; body
classification is what prevents that page from becoming a `.gpx` file or from
being mistaken for track absence.

## Full-profile producer-consumer pipeline

### Owner list and work diff

Profile backup mounts only on `ClimbListC.aspx`. The parser requires:

- a numeric `cid` in the page URL;
- native **Logged in:** navigation with valid Peakbagger account links that
  agree on that climber id;
- a valid ascent link and peak link for every included row; and
- an owner-only edit link on every ascent record.

Failure clears the work list rather than treating a public or mismatched list as
the user.

Peakbagger ignores `y=` on a GET of this page and serves one year. Choosing a
year posts `Form1` back with the hidden `HideYear` field. When the open page is
not a verified all-years list, backup and deletion cleanup copy that form's
hidden fields and post them with `HideYear=9999`, in date order.
`completeOwnerList` then requires `HideYear=9999`, the owner's id in the form
address, no one-year title or heading, and a section for every year the page's
buttons offer. The field can repeat what was posted, so it is never enough by
itself. Short lists open with every year under a one-year heading, so they are
posted too. `src/peakbagger/ascent-list-scope.ts` owns this contract. The older
link-based page is still accepted under its original `j=-1`, `y=9999` rules.

Links that ask for every year (the hover card's **All ascents**, Settings'
**Open My Ascents**) land on a one-year page. `ascent-filter.ts` presses the
page's own All button before the page finishes loading, and drops the year from
the form address so a year chosen later is not overridden. It marks the form
first, and profile backup does not start on a marked page. If the page is still
there after `ALL_YEARS_WAIT_MS`, both features use it as it is.

Settings' **Open My Ascents** verifies the first-party Peakbagger session through
the existing bounded page helper. An existing tab requires a fresh account read;
a newly navigated helper can use corroborated native account-bar evidence.
Temporary helper tabs open inactive and are released through their ownership
lease. A confirmed login form offers sign-in; missing or invalid account evidence
and challenges offer a site check without claiming the user signed out. This
navigation check does not replace deletion confirmation's separate fresh proof.

The worker preflight returns only root backup folder leaves. The work-list diff
extracts exact terminal `-a<aid>` identities:

- **Back up all ascents and TRs** skips ids already represented in the repository.
- **Refresh all** includes every unique list id after explicit confirmation.
- A failed or never-reached ascent has no committed folder change, so a later
  ordinary run naturally retries it.

### Why a pipeline

For ascent `i`, let `Pᵢ` be the edit-form + optional GPX production time and
`Gᵢ` the GitHub commit time. A serial loop costs roughly:

```text
Tserial ≈ Σ(Pᵢ + Gᵢ + pacing)
```

A bounded producer/consumer pipeline moves the healthy steady state toward:

```text
Tpipeline ≈ startup + max(total Peakbagger production, total GitHub consumption)
```

More importantly, ten ordinary ascents require one tree, one commit, and one
branch update instead of ten independent branch pushes. The producer remains
sequential and paced; concurrency exists between the Peakbagger reader and the
single GitHub consumer, not among Peakbagger requests or branch writers.

```mermaid
flowchart LR
    P["Peakbagger producer<br/>one paced ascent at a time"]
    B["In-tab bounded buffer<br/>30 ascents or 32 MiB"]
    C["Batch selector<br/>10 ascents or 4 MiB"]
    Q["Worker promise queue<br/>one extension writer"]
    H["GitHub branch<br/>one non-forced ref update"]
    P --> B --> C --> Q --> H
    H -. "success removes the front batch" .-> P
```

### Bounds, retry, and flush rules

| Control | Current default | Why it exists |
| --- | ---: | --- |
| Peakbagger pacing | 2 seconds between ascents | Avoid an aggressive same-origin sweep |
| Transient retry delays | 4 and 15 seconds | Retry short read failures without a tight loop |
| Consecutive exhausted transients before pause | 2 | Stop broad failure from turning into a full sweep |
| Batch ascent limit | 10 | Worker validation ceiling and readable commits |
| Batch payload target | 4 MiB | Flush GPX-heavy work before ten ascents |
| Buffer ascent limit | 30 | Bound object-count growth while GitHub is slow |
| Buffer payload limit | 32 MiB | Bound retained snapshot + GPX strings |
| Oversized-file inline limit | 1 MiB | Use Create Blob only for unusually large individual files |
| GitHub conflict delays | 0.5, 2, and 5 seconds | Absorb brief ref races and propagation windows |

The consumer starts a batch when any of these is true:

- ten ascents are buffered;
- buffered payload reaches 4 MiB; or
- production is finished and a smaller final batch remains.

`nextBatch()` includes at least one ascent even if that ascent alone exceeds the
4 MiB target. The producer cannot know the GPX size before reading it, so one
large ascent may take the buffer beyond 32 MiB. The invariant is that no next
Peakbagger request starts until successful consumption frees space.

The in-flight batch stays at the front of the buffer until GitHub succeeds. It
therefore counts against both buffer limits and remains available for Resume.

### Backpressure

When either buffer limit is reached:

1. production stops before the next Peakbagger request;
2. the GitHub consumer continues its current write/retry;
3. the UI says reading is waiting for GitHub and reports buffered count; and
4. a successful commit removes the batch and wakes the producer.

This is a wait state, not a failure. Unlimited read-ahead was rejected because
it would retain an entire private profile's reports and tracks during a GitHub
outage, continue loading Peakbagger when the destination cannot progress, and
still lose everything on tab closure. Making that queue durable would require a
new IndexedDB/storage retention model, quota policy, cleanup rules, and privacy
disclosure.

### Pause, challenge, cancel, and closure

- **Connection changes** require a fresh repository review. The folder check
  and every batch, including a resumed batch, must use the connection,
  repository and branch reviewed at the start. A superseded run ends without
  sending its buffered ascents to the new destination.
- **Cancel during preparation:** the complete-list fetch is aborted and the
  preparation generation is invalidated. A repository preflight already sent
  to the worker may finish, but its reply cannot start a runner or borrow a
  newer workflow. The entry action returns immediately; the existing running
  pipeline's stop-after-current-write rule remains unchanged.
- **User Pause:** the runner immediately publishes `pause-requested`. An owned
  Peakbagger read, retry backoff, pacing delay, or producer-buffer wait is
  interrupted; prepared ascents remain in memory. An already-issued GitHub
  batch finishes without automatic retry, the UI says it is pausing after that
  batch, and no later read or write starts.
- **Peakbagger challenge:** the producer stops on the interrupted URL. Resume
  probes that URL before retrying the item; it is not skipped. **Open check**
  first acquires a blank tab and navigates it only after success. If popup
  creation returns null or throws, the validated Peakbagger URL remains an
  ordinary `noopener` link beside Resume/Retry and Cancel.
- **Wrong content:** that ascent records a failure and the run continues. A
  later run sees no committed folder and retries it.
- **Transient read:** retry after 4 and 15 seconds. Two consecutive exhausted
  transient items pause before requesting the next ascent.
- **GitHub failure:** the rejected batch remains at the front of the buffer;
  Resume retries it without refetching its ascents.
- **Cancel during Peakbagger fetch or wait:** the runner immediately publishes
  `cancel-requested`, aborts the request signal or cancellable wait, and starts
  no later read or write.
- **Cancel during GitHub write:** an already-issued atomic write cannot be
  retracted or safely retried; the UI says it is stopping after that batch. A
  confirmed success is counted, and no later batch starts.
- **Tab refresh/closure:** discards the in-memory buffer. Repository data remains
  consistent, and the next run diffs committed folders again.
- **Worker restart:** there is no durable worker-side batch queue. Repository
  state, not worker memory, is the resumability boundary.

## Extension messages and trust boundaries

| Message | Expected sender | Worker validation | Response sensitivity |
| --- | --- | --- | --- |
| `GITHUB_BACKUP_SNAPSHOT` | Peakbagger Add/Edit tab | Peakbagger hostname, feature enabled, nonempty key/snapshot; worker adds source tab and expiry | No token returned |
| `GITHUB_BACKUP_STATUS` | Peakbagger tab | Peakbagger hostname | Only enabled/auto/connected and repository display name |
| `GITHUB_CHECK_ASCENT_BACKUP` | Owner saved-ascent surface | Peakbagger hostname; feature/auth/repo; complete persisted payload and final aid; marker/folder/blob validation | Boolean current state or typed error, never token |
| `GITHUB_BACKUP_ASCENT` | Owner saved-ascent surface | Peakbagger hostname; feature/auth/repo; fresh snapshot for auto; one-use trusted-action grant for manual; complete data requirement; final aid present before the client enforces a positive identity | Commit metadata or typed error |
| `GITHUB_ASCENT_DELETE_INTENT` | Existing `AscentEdit.aspx?aid=…` | Exact edit pathname; positive message aid equals URL aid; setting/auth/repo; worker adds source tab and expiry | Success or typed error, never token |
| `GITHUB_ASCENT_DELETE_PENDING` | `ClimbListC.aspx` | Exact list pathname and same source tab; returns only fresh pending aids | Pending aid list, never token |
| `GITHUB_ASCENT_DELETE_CONFIRM` | `ClimbListC.aspx` | Pending same-tab intent; complete all-years ids; signed-in climber recheck; setting/auth/repo | Commit/no-op metadata or typed error |
| `GITHUB_ASCENT_BACKUP_SUMMARY` | Extension options page | Extension origin; auth/repo; marker-validated repository tree | Ascent count only, never folder names or token |
| `GITHUB_BACKUP_PROFILE_STATUS` | `ClimbListC.aspx` | Peakbagger hostname and exact list pathname | Folder leaves, never token |
| `GITHUB_BACKUP_PROFILE_BATCH` | `ClimbListC.aspx` | Exact list pathname; active trusted-action session grant; 1–10 entries; each positive `aid` equals snapshot id; no duplicate ids; feature/auth/repo | Batch commit metadata or typed error |
| `GITHUB_CLIMBER_LISTS` | Exact packaged Settings or Climber lists page | Device-local consent, selected list, local schema, connection scope, reviewed signatures and baseline | Shared switch state or per-list status, impact/conflict preview and commit metadata |
| `GITHUB_IGNORED_LIST` | Same packaged pages | Compatibility route for the ignored list | Per-list result |
| `GITHUB_SETTINGS_BACKUP` | Extension options page | Extension origin; auth/repo; worker reads settings through the shared schema and exports known keys only; fixed `settings.json` path | Commit metadata, never token |
| `GITHUB_SETTINGS_RESTORE` | Extension options page | Extension origin; auth/repo; fixed `settings.json` path | File text or `null` and the read's connection scope, never token |
| `GITHUB_SETTINGS_RESTORED` | Extension options page | Extension origin; auth/repo; the restore read's connection scope is still current; strict parse of the restored `settings.json` text after the page applied it | Records that text's signature as the backup baseline and clears review; success/error only |
| `SETTINGS_FILE_EXPORT` | Exact packaged Settings page | Exact extension protocol/host/path; authoritative settings/API-key reads; GitHub auth is read only when the message carries the explicit opt-in | JSON file text; contains the token only for that opted-in manual download |
| `SETTINGS_FILE_IMPORT` | Exact packaged Settings page | Exact extension protocol/host/path; strict schema and credential parsing; included GitHub token/repository and the authenticated account are validated live before transactional replacement | Success/error only; imported token is not echoed |
| `GITHUB_PHOTOS_STATUS` | Exact packaged photo page | Extension origin/path; current repository and setting | Connection, automatic toggle, and matching backup state; never token or secret |
| `GITHUB_PHOTOS_BACKUP` | Exact packaged photo page | Extension origin/path; auth/repo; worker reads IndexedDB and builds fixed `photo-library.json` | Commit metadata and merge counts; never pixels, API key, or delete URL |
| `GITHUB_PHOTOS_RESTORE_PREVIEW` | Exact packaged photo page | Extension origin/path; auth/repo; bounded schema parse and semantic comparison | Counts, conflict ids, and content signature only |
| `GITHUB_PHOTOS_RESTORE` | Exact packaged photo page | Extension origin/path; fresh expected signature; explicit conflict policy; auth/repo | Restore counts; no repository or provider credential |

The individual worker gate is hostname-level; the content surface supplies the
stricter owner proof by requiring an edit link for the same aid before it even
asks for status. The profile worker gate is path-level because batch messages
are valid only from the owner-list surface. GitHub settings and favorite
messages are extension-page only; manual file transfer is restricted to the
exact packaged Settings path. The worker builds the settings and favorites backup files
from validated storage. Climber-list restore rereads the reviewed file in the
worker and checks the local snapshot before applying it.

The photo messages are extension-page only and the worker owns IndexedDB
serialization. The page never sends API keys, ImgBB delete URLs, or pixel blobs
through runtime messaging. The profile content surface treats transport availability as a discriminated
result. A confirmed disabled or disconnected setting removes the owner-only
panel; an unknown result keeps a compact error and **Try again** action. A
successful retry remounts the normal connected state without requiring a page
reload.

## Repository layout and schema

```text
.better-peakbagger.json
settings.json              # optional fixed root file; manual or automatic
favorite-climbers.json     # custom favorites, including imported buddies
ignored-climbers.json      # ignored climbers
photo-library.json         # optional metadata-only recovery; manual or automatic
2026-07-12-mount-rainier-a1234567/
  report.md
  ascent.json
  track.gpx        # omitted when Peakbagger authoritatively stores no track
```

The folder name is `<known-date>-<peak-slug>-a<aid>`:

- full dates remain `YYYY-MM-DD`;
- unknown day becomes `YYYY-MM`;
- unknown month/day becomes `YYYY`;
- no known date becomes `undated`;
- peak slugs are normalized, ASCII-safe, and capped at 60 characters; and
- terminal `-a<aid>` is the stable identity across date and peak edits.

Re-sync finds the exact aid suffix regardless of slug. A rename writes the new
folder and deletes only Better Peakbagger-owned `report.md`, `ascent.json`, and
`track.gpx` paths from old matching folders in the same tree. User-added files
under an ascent folder survive. Deletion mirroring uses the same owned-path
rule, so a folder remains when user-added files remain in it.

### `favorite-climbers.json` schema version 1

```jsonc
{
  "schemaVersion": 1,
  "exportedAt": "2026-07-21T21:04:05.000Z",
  "entries": [
    {
      "cid": 900002,
      "name": "Example Climber",
      "addedAt": 1784667845000,
      "source": "manual"
    }
  ]
}
```

The file is a complete export of the device-local custom list, capped at 1,500
entries. Restore rejects an unknown schema, malformed entry, duplicate id, or
oversized list before changing local storage, then offers guarded Undo.
Buddy List cache metadata, owner identity, the selected source, the Buddy-removal
preference, and settings-page search/sort state are never exported or changed by
restore. A missing file is reported as an empty backup state, not treated as an
empty list to restore.

### `settings.json` schema version 5

```jsonc
{
  "kind": "better-peakbagger-settings",
  "schemaVersion": 5,
  "exportedAt": "2026-10-23T18:04:05.000Z",
  "extensionVersion": "4.0.2",
  "settings": {
    "theme": "system",
    "units": "auto"
  }
}
```

The example abbreviates `settings`; the real file is a deterministic pick of
all 67 `PORTABLE_KEYS` in `settings-schema.ts`, after cleaning and filling
portable defaults. Unknown keys and the nine device settings (dimensions,
cache budget and GitHub transfer choices) are excluded. Weather model/placement,
overlay appearance and photo-tool defaults are now portable preferences.

GitHub `settings.json` never includes credentials. Manual files include private
map request parameters, so keep them private even without account credentials.
The worker checks the serialized file against the importer before offering
the download, including the 1 MiB UTF-8 limit. The optional
**Include saved credentials (ImgBB, Open-Meteo, GitHub and Garmin)**
checkbox adds `apiKeys.imgbb`, `apiKeys.openMeteo` and `apiKeys.garmin` (validated keys or explicit
null), plus a complete `githubConnection` token/repository. These files are
unencrypted; the checkbox resets after export. Missing credential fields
preserve the destination; explicit null API keys remove the corresponding key.

GitHub credential import requests host access and validates the token, account,
repository grant, writability, branch and root before transactional replacement.
Garmin key import requires its host permission and validation without copying
source-device processing consent, account binding or inbox data. Browser
permissions and temporary access tokens never transfer. Destination automatic
transfer choices remain local even when importing a connection.

Import and GitHub restore reject another kind or a newer schema, re-clean
portable values and require confirmation before replacement. Supported v1–v4
files remain readable, but their old device/transfer keys are discarded. Missing
portable keys receive defaults; destination device settings remain unchanged.
A missing GitHub file changes nothing. Lists, drafts, caches and photo projects
have separate transfer paths; see [the storage report](settings-storage-and-sync.md).

During a manual GitHub write, the Settings row reports that the backup is in
progress; after GitHub accepts the commit, it keeps **Settings backed up ✓** and
a commit link visible until the backed-up settings change or the repository is
changed.

### Debounced settings backup

A settings change replaces the `bpb-settings-backup` alarm. It fires after one
minute and every 30 minutes thereafter to recover missed notifications across
worker shutdowns. The worker rechecks consent and the connection, serializes the
current settings and compares the content signature with `bpbSettingsBackupState`.
The signature applies only to its recorded repository, branch and authorization
epoch. Manual backup records the same scoped signature.

Before a root-file replacement, the writer reads the remote blob from the
current head. It accepts an absent file with no prior baseline, the current
local signature, or this connection's last acknowledged remote signature.
Otherwise it returns a replacement review bound to the local/remote signatures,
path and connection. Automatic work records `needsReview`; an invalid/newer
remote file is never treated as absent. Git ref retries reread and revalidate
the remote blob, and the pre-ref check revalidates connection and automatic
consent. A reviewed old snapshot cannot overwrite a newer remote file.

Manual settings backup replies include the worker's snapshot signature and
repository identity. Settings shows a current-content success and commit link
only when both still match the displayed state and the queue did not supersede
that write. A newer local snapshot needs another backup; an acknowledgement
without identity produces a visible confirmation error instead of success.

A failed automatic write records its attempt count and re-arms the same alarm
after ten minutes, with at most two retry alarms for that change. A new change
resets the retry budget. The periodic watchdog continues recovery after those
retries. Automatic failures stay quiet; the manual action is the user-visible
retry path. Settings writes share the repository write queue with other backups.

### Two-way sync for favorites and ignored climbers

[Climber lists](climber-lists.md) use two separate root files. The ignored
climbers file contains `kind: "better-peakbagger-ignored-climbers"`,
`schemaVersion: 1`, ISO `exportedAt`,
and `entries: [{cid, name, addedAt}]`. The strict parser rejects duplicates,
invalid positive safe IDs, missing/invalid fields, unknown schema/kind, more than
1,500 entries, names over 200 characters and content over 2 MiB of UTF-8. Reads
use bounded raw blobs from one head; writes serialize only these fields.
`favorite-climbers.json` uses the existing favorites format described above.

`GITHUB_CLIMBER_LISTS` accepts requests only from the packaged
`options/options.html` or `options/favorites.html` protocol/host/path. Other
extension pages and Peakbagger senders cannot initiate transfer or sync.
Status, checks, backup, restore, conflict review and sync target one list at a
time. Shared status, enable and disable manage both lists on this device.
The worker checks GitHub host access before transfers. Responses contain
validated snapshots, counts and commit metadata. Credentials stay in the worker.

`src/background/climber-list-sync.ts` tracks device-local `bpbFavoritesSyncState` and `bpbIgnoredSyncState`, each with its own
opt-in, auth epoch + owner/repo/branch scope, common baseline, last success,
reviewed snapshots, retry time and durable proposal. Missing baseline requires
setup; failed storage never supplies an empty upload. Manual backup first reviews
a changed or first-seen remote file. Restore compares the reviewed revision and
both signatures before replacement and provides guarded Undo. With sync enabled,
restore/Undo become new local changes against the existing baseline.

Setup merges both lists automatically when possible. A conflict or a combined
list over the limit requires review. Subsequent sync compares each ID to the
last common version. For each climber,
unchanged sides yield to changed sides, identical changes converge and absence
propagates deletions. Concurrent different changes pause before writes or local
replacement. A missing previously confirmed file requires review rather than
automatic recreation. Capacity overflow also pauses. When both devices independently add the same
favorite, the merge resolves metadata deterministically.

Each read/merge/write uses exclusive `writeQueue.run` plus semantic
`client.updateRootFile`. A non-fast-forward re-runs its callback from a fresh head,
remote blob and local snapshot. A pre-ref callback rechecks connection and local
revision. It preserves unrelated tree entries and the existing marker rules.
A proposal is stored before commit. After confirmation, the worker rebases later
local edits onto the posted result and atomically stores membership, baseline and
transaction state in the shared climber-list mutation queue. New edits remain pending.

Restart recovery reads the remote file. An exact posted result confirms the
proposal; an unchanged prior file permits another attempt; an uncertain advanced
or missing file requires a new review. Cancelled control generations cannot
re-enable sync during recovery. Disconnect/target changes abort in-flight work,
retain local data and require setup for the new scope. A recovered snapshot has
no invented commit SHA when the accepted commit could not be identified.

Alarms debounce local edits for 30 seconds and check every 15 minutes. Browser
startup checks sync; manager opening is rate limited to one minute. Normal worker
boot maintains the existing alarm and recovers pending transactions without a
routine network check. Duplicate sync triggers share an operation. The existing
transport's deadlines, retry/backoff and Retry-After handling remain in force;
a whole transaction has a two-minute deadline. Closed browsers/offline operation
can delay delivery. Upload-only status says Backed up; only reconciled sync says
Synced. IDs/names removed from the current file can remain in prior Git history.

### `photo-library.json` metadata recovery

Photo recovery is deliberately not a pixel backup. The schema-versioned,
deterministic root file is limited to 8 MiB and contains clean catalog records,
public ImgBB URLs, sanitized source file names, source/export hashes and
dimensions, titles and alt state, lineage, bounded report references,
annotation projects, and tombstones. It never contains the ImgBB API key, ImgBB
delete URLs, source or thumbnail bytes, the upload operation journal, UI
history, GitHub credentials, or a remote deletion capability.

The worker builds the document from IndexedDB. A manual or automatic backup
reads the current remote file and merges records by stable `localId`. A deletion
at or after the last edit takes precedence even when the remote signature
matches a previous backup. A newer explicit restore can replace a known
deletion. Unknown concurrent edits
stop with a conflict rather than choosing a winner. `updateRootFile()` reruns
the semantic merge against the newest branch head after a non-fast-forward
conflict, so a repository race cannot replay stale serialized JSON.

Before any GitHub request, the worker creates one canonical UTF-8 local
representation and reuses it for the 8 MiB capacity check, content signature,
and upload. It also prepares and bounds the merged remote representation before
the repository mutation. An over-capacity generation reports its measured and
maximum sizes with a stable cleanup action; automatic runs stay blocked until a
new catalog generation makes another attempt meaningful.

Remote `photo-library.json` reads use the Git Data tree/blob path rather than
the Contents response envelope, whose base64 expansion becomes unreachable
below the advertised capacity. The worker checks the tree's declared blob size,
streams at most 8 MiB of raw bytes, requires strict UTF-8, and routes backup,
preview, and restore through that same reader.

Automatic photo backup is a third independent device-local preference, off on
new devices. Existing local connections retain their previous choice. Catalog
mutations atomically advance an IndexedDB generation and request the one-minute
trailing-edge run; an installed 30-minute watchdog also checks that durable
generation, so a lost page-to-worker notification does not strand a change.
Confirmed writes journal the generation and included record revisions before
per-record display stamps are reconciled in sequential 50-record IndexedDB
batches. The path keeps the content-only signature check, ten-minute retry
delay, and two-retry cap while remaining serialized through the shared worker
write queue. Restore is always
preview-first and explicit. The worker rereads the remote file and requires the
previewed signature before applying it. If local and remote records conflict,
the user may stop or explicitly keep local conflicting versions while restoring
nonconflicting changes.

Restored records state the limitation: metadata and annotations can return, but
original pixels, thumbnails, and ImgBB deletion capability cannot. A retained
local project is usable only while its source hash still matches the original
on that device. The full photo workflow and deletion lifecycle are in
[photo-topo-editor.md](photo-topo-editor.md).

### `ascent.json` schema version 1

```jsonc
{
  "schemaVersion": 1,
  "ascent": {
    "id": 1234567,
    "url": "https://peakbagger.com/climber/ascent.aspx?aid=1234567",
    "date": "2026-07-12",
    "suffix": "",
    "type": "Successful Ascent (stood on the summit)",
    "route": "Disappointment Cleaver",
    "routeDown": "Emmons Glacier",
    "externalUrl": "https://example.com/trip-report",
    "gainFt": 9000,
    "lossFt": 9000,
    "distanceUpMi": 8,
    "distanceDnMi": 8,
    "extraGainFt": 300,
    "extraLossFt": 300,
    "timeUp": "7:30",
    "timeDn": "4:15",
    "nightsOut": 1,
    "startFt": 5400,
    "endFt": 5400,
    "pointFt": 14411,
    "quality": 9,
    "gear": ["Ice Axe", "Crampons"],
    "companions": {
      "registered": [{ "id": 42, "name": "Ada" }],
      "others": "Sample Hiking Club"
    },
    "weather": {
      "precip": "No Precipitation",
      "temperature": "Cold",
      "wind": "Breezy",
      "visibility": "Clear",
      "description": "Clouds lifted at noon"
    }
  },
  "peak": {
    "id": 2296,
    "url": "https://peakbagger.com/peak.aspx?pid=2296",
    "name": "Mount Rainier",
    "elevationFt": 14411,
    "location": "Washington, USA"
  },
  "backup": {
    "syncedAt": "2026-07-12T21:04:05.000Z",
    "extensionVersion": "3.0.0"
  }
}
```

Only `id`, derived URL, `date` (possibly `null`), `suffix`, and the peak/backup
blocks are structurally present. Blank string fields, empty arrays/objects,
zero-valued dropdown placeholders, and unparseable numbers are omitted. A real
numeric zero is retained.

The serializer supports optional peak elevation/location if a trusted upstream
snapshot supplies them; the persisted edit-form path currently guarantees peak
id/name, not those optional display metadata fields.

### `report.md`

`report.md` has quoted YAML frontmatter for peak, known date, and Peakbagger URL,
followed by the resolved Markdown body. Exact save-time Markdown source wins
when available. Otherwise persisted bracket markup passes through the same
allowlisted report AST used by the editor.

### Track removal is intentional only after authoritative absence

The Git tree is built against the previous folder. If the new complete payload
contains no `track.gpx`, the old owned track path is deleted. That is correct
only because acquisition distinguished authoritative absence from failed read.

## GitHub authentication and repository selection

The shipped path is a GitHub App device flow with repository **Contents: read
and write**:

1. request a device code using the app's public `client_id`;
2. show the user code and GitHub verification URL;
3. poll no faster than GitHub's interval and honor `authorization_pending` and
   `slow_down`;
4. send the user through GitHub App installation, where repository scope is
   constrained to selected repositories;
5. discover installations and repositories through paginated GitHub APIs; and
6. require explicit repository selection and inspection.

Pending device state lives in `storage.session` so an MV3 worker restart does
not lose a code while the user is entering it. The long-lived user token and
chosen repository live in `storage.local`, never `storage.sync`. Content scripts
never receive the token. The exact packaged Settings page sees it only while
creating or reading a user-selected manual settings file that explicitly
includes the GitHub connection.

An empty or recognized backup repository connects directly. A populated,
unmarked repository needs confirmation. A repository containing root folders
that already look exactly like Better Peakbagger backup folders but lacks the
marker fails closed because ownership is ambiguous. Archived or non-writable
repositories also fail before mutation.

A fine-grained PAT with one-repository Contents access is a possible fork-only
alternative, not a shipped path. Classic OAuth `repo` scope remains rejected
because it is broad and web OAuth token exchange requires a client secret.

## Atomic GitHub write algorithm

Every request uses `cache: 'no-store'` and authenticated GitHub API headers.
For each attempt the client:

1. resolves repository and target branch; rejects archived/read-only state;
2. reads the current branch ref, commit, and root tree;
3. initializes a genuinely empty repository with a marker-only Contents API
   commit because GitHub cannot create its first branch through Git References;
4. validates the marker and root backup folders;
5. builds all ascent additions/updates and owned old-path deletions against that
   exact base tree;
6. places files up to 1 MiB inline in Create Tree and uploads larger individual
   files through Create Blob;
7. creates one commit with the read head as parent; and
8. updates the branch with `force: false`.

Settings and climber-list writes use the same sequence with a root blob entry
for the corresponding file (and the marker when adopting a
confirmed unmarked repository). They do not use a Contents API update, so they
have the same compare-and-swap behavior as ascent commits. Settings keeps the
returned commit URL visible as **View commit** after a successful manual
transfer. Restore reads the fixed file from the selected branch through
GitHub's Contents endpoint and validates file/base64/UTF-8 shape in the worker
client. Each climber list also validates its schema before reconciliation.

Settings export and backup require an authoritative settings snapshot, including
unmigrated legacy personal preferences; serialized payloads contain only portable keys.
Local export creates no Blob or download, and manual or automatic GitHub backup
performs no repository write, when that read fails. The existing local/remote
artifact remains untouched and the manual surfaces retain a retry state;
schema defaults are for passive rendering and never become preservation data.

No ascent in a batch is visible on the branch before step 8. A failed earlier
operation leaves the branch unchanged. A failed final ref update leaves an
unreferenced commit object, not a partial folder update.

Single commits read `Add ascent and TR: …` or `Update ascent and TR: …`.
Multi-ascent commits read `Back up N ascents and TRs` unless every entry is an
update, in which case they read `Refresh N ascents and TRs`.

### Internal and external concurrency

`src/github/github-write-queue.ts` serializes all extension-owned writers—
including manual and automatic settings and favorite backups—before they read
the branch. A separate browser, GitHub web edit, or another integration can
still race externally.

Queued snapshot writes can also coalesce. Climber-list reconciliation is
exclusive because it must merge both sides again on a branch retry. A batch stays open for a short window
(250 ms) and for however long an earlier operation is still running, then
commits every collected file as one tree, one commit, and one ref update.
Each batch carries the token-free repository/branch and authorization scope
accepted at submission. Different scopes never coalesce, and the worker
revalidates the scope before the first GitHub request; a changed connection
returns `superseded` instead of redirecting the action to another repository.
Repeated writes to one path keep only the newest content; the writers it
replaced still resolve with that commit and are told `superseded: true`, which
is what stops an automatic backup from recording a signature the commit did not
contain. Ascent pushes and deletions stay exclusive—they carry their own
pre-commit deletion gates and per-ascent results—and an exclusive operation
closes any collecting batch, so submission order is never rearranged.

The window is a real-browser tuning value, not a correctness boundary: merging
is what the tests pin, and a window too short only costs an extra commit.

On retryable 409 or non-fast-forward ref conflict, the client waits 0.5, 2, then
5 seconds. Each retry rereads the head and rebuilds the entire tree/commit.
Reusing the rejected commit would keep the wrong parent and cannot resolve a
real race. The client never force-pushes.

### Why every GitHub request bypasses browser cache

GitHub can serve authenticated ref GETs with `Cache-Control: private,
max-age=60`. The client reads through singular `/git/ref/heads/…` but PATCHes
plural `/git/refs/heads/…`; those are different browser cache keys. A successful
PATCH therefore does not guarantee eviction of the singular GET response.

Without `cache: 'no-store'`, the next profile batch could read the pre-push sha,
create a commit on the stale parent, and fail the non-forced update. All bounded
retries occur inside 60 seconds and can deterministically reread the same cached
sha. `no-store` is therefore a correctness requirement, not a performance
preference.

See GitHub's [Git Trees API][github-trees] and
[Git Database guide][github-git-database].

## Error and state model

### Peakbagger-side states

| State | Individual behavior | Profile behavior |
| --- | --- | --- |
| challenge | Show read/track error; retry is user-driven | Pause on exact URL; Open check + Resume reprobe |
| network/read transient | Abort and offer Try again | Retry 4s/15s; record failure; pause after two consecutive exhausted items |
| wrong edit/list body | Abort without worker push | Record ascent failure or fail list preparation |
| expected GPX but invalid body | Abort; preserve old repository track | Record ascent failure; later run retries |
| no GPX signal | Send `null` authoritatively | Send `null` authoritatively |

### GitHub-side typed errors

`src/github/github-errors.ts` is the single code/type authority, and
`src/github/github-api.ts` is the only authenticated REST response classifier. The UI
distinguishes invalid/revoked auth, withdrawn repo access, missing
selection, archived repository, branch protection, missing branch in a nonempty
repo, ambiguous backup paths, rate limits, network errors, GitHub-side outages,
requests that never answered, validation, and persistent conflicts. Profile
GitHub errors pause with the entire rejected batch retained. Individual errors
retain the pending save snapshot because it is consumed only after a successful
commit.

Two of those exist because a status code cannot report them:

- `server` covers 5xx. GitHub answers its own outages with an HTML error page,
  not the usual JSON envelope, so it must be decided on status alone —
  classified as `unknown` it inherited the copy layer's HTML-stripping and left
  the user a catch-all telling them to reload a page GitHub could not serve
  either way.
- `timeout` covers the failure no status reports at all. Every outbound request
  and its body read race one shared deadline from
  `src/net/request-deadline.ts`; without it a black-holing proxy or stalled TLS
  handshake leaves a spinner running with no error and no way out. The deadline
  both aborts the request and rejects the race, because an injected or
  non-conforming fetch may ignore `signal`.

The per-request bound is not the individual-ascent liveness bound. One backup
uses several requests and may wait behind another branch mutation, so
`src/background/github-routes.ts` gives the whole operation a parent deadline
and passes its abort signal through `src/github/github-client.ts` into the REST
transport. Reconciliation after an operation timeout is read-only and consumes
the exact save-time snapshot only after GitHub proves the complete payload is
current.

The shared REST reader also counts decoded bytes while streaming: ordinary
responses stop at 2 MiB, file-content responses at 12 MiB, tree responses at
16 MiB, and error bodies at 256 KiB. Parsed JSON has separate depth, node,
array, object-key, and string ceilings. Git's documented 100,000-entry tree
maximum remains representable, but a response marked `truncated` is rejected
instead of being treated as a complete ownership view. Installation and
repository discovery additionally stop at 100 pages or 10,000 items. Device
authorization responses have their own 64 KiB and narrow-structure budget.

A `rate-limit` failure carries GitHub's own retry window — `retry-after` on a
secondary limit, `x-ratelimit-reset` on a primary one — through
`publicError()` to the copy layer, so the UI names the wait instead of guessing
"a few minutes" at a limit that can last an hour. An unstated or elapsed window
falls back to the generic sentence rather than inventing a number.

Idempotent GET requests retry twice on `server`/`timeout` with a short backoff,
so one transient blip does not end a whole backup. Writes are deliberately
excluded: a 502 after a ref update may have applied it, and only the caller's
compare-and-swap retry can tell.

## Incident postmortem: lossy individual re-backup

### User-visible evidence

The regression was exposed by ascent 2279806 and backup commit
[`82aebfce`](https://github.com/wilmtang/better-peakbagger-backup/commit/82aebfce0303c04bb5a5671c157efa91d4cb9779).
That update:

- renamed `2022-06-04-mount-washington-a2279806` to
  `undated-mount-washington-a2279806`;
- changed `ascent.date` from `"2022-06-04"` to `null`;
- removed `type`, `nightsOut`, `pointFt`, and `quality`;
- removed the date from `report.md` frontmatter; and
- updated only the sync metadata.

The writer behaved as designed: it treated the new payload as the complete
current ascent and removed fields absent from it. The defect was upstream: the
individual page path had produced a sparse payload and incorrectly labelled it
complete enough to replace the old backup.

### Root-cause chain

1. The individual path treated `ascent.aspx` as a backup record even though it
   is a presentation page and omits many edit-form fields.
2. The date parser and fixture expected an **Ascent Date** label while the live
   page used **Date**, so even a field the display page did render became blank.
3. Missing display fields became empty/absent snapshot properties.
4. The background merge/writer could not distinguish "user cleared this field"
   from "the display page never rendered this field."
5. Re-sync correctly pruned old values and renamed the folder to `undated`.
6. GPX read failure and GPX absence were also too easy to conflate, risking
   removal of an older `track.gpx` after an ambiguous fetch.

### Add/Edit routing defects found in the same audit

- Peakbagger keeps both Add and Edit on an `ascentedit.aspx` success view; code
  that assumes navigation to `ascent.aspx` misses the real transition.
- New Add has no URL aid before save and must resolve the assigned id from the
  success-view photo link.
- Edit retains the stable URL aid and may not have the same new-ascent link.
- Success copy has multiple live variants and can arrive by whole-UpdatePanel
  replacement.
- Automatic logic that handles only Add, only one exact success string, or only
  an initial DOM load is incomplete.

### Concurrency defect found after the data-loss fix

A new ascent's save-time snapshot originally used only climber + peak + date.
Two tabs adding the same peak on the same day could overwrite each other before
either had an aid. The worker now namespaces storage by source tab and prefers
same-tab correlation. Regression coverage drives two identical new-ascent
identities with different reports through the built worker and proves each tab
consumes its own snapshot.

### Why tests allowed it

- The saved-ascent fixture used a label variant that the parser understood,
  while the referenced live page used another.
- Tests asserted fields present on the display fixture but did not assert that
  every raw edit-form field survived an individual re-backup.
- The individual and profile paths had separate fetch/form orchestration, so
  profile's safer owner-edit-form behavior did not protect the individual path.
- A success-path test proved "a commit happened" but did not prove the update
  was non-lossy against a previously richer backup.
- Status-only or happy-GPX stubs did not represent a redirected 200 HTML error
  from a retired endpoint.
- No test stored two identical pre-aid snapshots from different tabs.

### Safeguards now in code and tests

- Both surfaces bundle `ascent-backup-source.js`.
- Every individual backup fetches the owner edit form; the rendered report
  fallback has been deleted.
- The shared form reader rejects missing required controls and id mismatches.
- Explicit blanks from a complete form overwrite old values; incomplete forms
  never reach GitHub.
- Actual/expected GPX fetches require GPX content; ambiguous failure aborts.
- Add and Edit success variants, URL/photo aid extraction, and UpdatePanel
  replacement have focused tests.
- Auto revisit without a fresh save returns to the manual action.
- Concurrent same-identity new-ascent snapshots are isolated by tab.
- The obsolete one-at-a-time profile worker message has been removed; there are
  exactly three shipped ascent entry points and one profile batch message.
- Manual list backup and restore are restricted to packaged extension pages.
  Device-local list sync works independently of ascent backup.

## Verification matrix and what it cannot prove

| Check | Proves | Does not prove |
| --- | --- | --- |
| `test/ascent/ascent-snapshot.browser.mts` | ASP.NET field-name mapping and normalization | Live Peakbagger DOM stability |
| `test/ascent/ascent-backup-source.browser.mts` | Shared fetch options, body classification, form completeness/identity, GPX URL | Signed-in network behavior |
| `test/ascent/ascent-backup.browser.mts` | Compact action, persisted form + actual GPX, manual/auto message shape, fail-closed UI | Real Save transition or GitHub service |
| `test/ascent/ascent-saved.browser.mts` | Add/Edit success variants, aid extraction, UpdatePanel observation, auto routing | Peakbagger changing its success markup |
| `test/profile/profile-backup.browser.mts`, `test/profile/profile-backup-core.browser.mts`, `test/profile/profile-backup-runner.test.mts` | Owner gates, all-years diff, pipeline bounds, retry/pause/backpressure | A multi-hour live profile sweep |
| `test/github/github-backup-integration.test.mts` | Built worker gates, merge precedence, tab correlation, atomic batch/root-file calls, whole-operation timeout and reconciliation cleanup | Real extension worker eviction timing |
| `test/github/github-api.test.mts` | Shared authenticated request policy, origin gate, response parsing, and status taxonomy | GitHub service-side policy changes |
| `test/github/github-client.test.mts` | Git tree/root-file construction, owned deletion, root-file decode, and conflicts | GitHub service-side policy changes |
| `npm test` and `npm run verify -- dom` | Pure modules in Node; current built IIFE bundles in browser fixture pages | Real manifest interpretation and browser worker lifecycle |
| `npm run verify -- browsers` | Real unpacked Chrome/Firefox startup, worker messaging, content-script load | Signed-in Peakbagger/GitHub flows and visible native chrome |
| Manual release check | Real Add/Edit, device flow, stored GPX, scratch commit | Repeatable regression coverage |

Live checks must remain minimal, owner-only, read-only toward Peakbagger except
for the maintainer's explicit Save, and rate-limited. Automated coverage belongs
in masked fixtures and scripted GitHub backends.

## Privacy and manifest boundary

- GitHub host access is optional: `https://github.com/*` for device flow and
  `https://api.github.com/*` for repository APIs.
- `enableGithubBackup`, `autoGithubBackup`, and
  `removeGithubBackupOnDelete` are device-local ascent and TR backup booleans. Disabling the
  parent gate forces both subordinate choices off; `autoGithubBackup` is a
  compatibility field derived from `enableGithubBackup`. Neither gates settings or
  favorite transfer.
- Settings and photo backup each have a device-local switch. Climber lists
  share another switch. On upgrade, favorites sync adopts this device's
  previous `autoFavoritesBackup` choice, independently of the existing
  ignored-climber choice. Different choices appear as a mixed checkbox.
  Automatic transfer requires a connected repository and host access.
  Settings files, GitHub restore and browser sync cannot grant consent.
- Token and chosen repository are local auth state, not sync-schema settings.
- The options page presents that local auth/repository state as one shared
  GitHub connection used by ascent, settings, favorite, ignored-climber, and
  photo-library transfer. Every section refreshes when auth or GitHub host access
  changes; superseded status replies cannot repaint a newer connection state.
- Ascent fields, report, and Peakbagger's stored GPX go only to the selected
  repository, after explicit backup action or each save while ascent backup is enabled.
- Firefox's `locationInfo` declaration covers the stored GPS track.
- [PRIVACY.md](../PRIVACY.md) is the public canonical disclosure.

[github-trees]: https://docs.github.com/en/rest/git/trees
[github-git-database]: https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-your-git-database
