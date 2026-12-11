# Shared two-way sync for favorites and ignored climbers

Implemented and reviewed against `main` at `9a2d853b`. Browser checks remain open.

## Problem before this change

**Settings → Backup & sync → Climber lists backup & sync** treats the two lists
differently. Ignored climbers have two-way sync: a device-local switch, a
three-way merge against the last common list, review for conflicts, alarms and
an interrupted-upload journal (`src/background/climber-list-sync.ts`).
Favorites (custom favorites, including Buddies absorbed into the list) only
have one-way backup: **Back up now**, **Restore…** and **Back up automatically
on this device** (`favoritesAutoBackup` in `src/background/github-routes.ts`,
the former favorites backup controller). A favorite added or removed on another device
never reaches this one unless the user restores, and restoring replaces the
whole list.

The owner asked for:

1. Favorites and climbing buddies share the ignored list's sync control.
2. With sync on, changes made on another device reach this device.
3. Conflict resolution.

## Decisions

### One device-local control for both lists

A single checkbox, **Sync climber lists from this device**, sits in its own card
below the two list cards. On means both lists sync two-way. Off cancels network
work for both and keeps both local lists. Upgrades preserve the existing consent
for each list. Settings files and browser sync cannot turn it on.

One control is also the engineering choice. Favorites and ignored are mutually
exclusive (`src/background/climber-list-policy.ts`), so moving a climber from
one list to the other on device A changes both files. Device B can only accept
that move if both lists sync; with independent switches one half of the move
could arrive alone and stop at a membership conflict forever.

Each list card keeps its own status, **Sync now** (or **Back up now** while sync
is off), **Restore…**, review panel and Undo. The favorites card gets the
ignored card's controls and review panel, so the two cards look and behave the
same.

### Favorites reuse the ignored sync engine

`createClimberListSync` becomes generic over a list adapter: storage keys, root
file path, alarm names, user-facing noun, entry validation, signature,
serialization, merge and membership-change arithmetic. Ignored climbers keep
their adapter, files, keys, alarm names and copy exactly. Favorites get:

| Piece | Favorites value |
| --- | --- |
| Root file | `favorite-climbers.json`, the existing backup file and format, so older backups are read as the first remote |
| Local list | `storage.local.bpbFavoriteClimbers` (unchanged shape: no revision field) |
| Sync state | new `storage.local.bpbFavoritesSyncState`, same schema as ignored |
| Alarms | `bpb-favorites-sync` (15-minute period) and `bpb-favorites-sync-changes` (30-second trailing change alarm) |
| Membership guard | `assertFavoriteMembership` for the merged result |

The favorites list has no revision counter and other writers drop unknown
fields, so the adapter reports revision 0 and staleness checks rely on the
content signature alone. Identical content is identical for sync purposes.

### Merge rules

Both lists keep the engine's three-way merge: absence is a value, independent
additions and removals converge, and a removal on one side against an edit on
the other is a conflict the user resolves per climber. Timestamps never decide
membership.

Favorites add one rule. When both sides contain a climber but their entries
differ only in metadata (name, added date, Buddy/manual source), membership
already agrees, so the merge picks one entry deterministically instead of asking:
the earliest added date, then manual over Buddy, then the name in code-point
order. Every device computes the same winner, so they converge. Without this,
two devices that each absorb the same new Peakbagger Buddy would raise a
conflict for every new Buddy, because each records its own `addedAt`. Ignored
climbers keep the engine's existing rule.

### Moves between lists

When a sync of one list stops on a membership conflict, the worker syncs the
other list and retries the first once. A move in either direction then converges
in one pass: the removal lands first and the addition is no longer blocked. If
the retry still conflicts (one device favorited a climber while another ignored
it), the list shows **Review changes** with the existing message naming the
climber and the list to remove them from. Removing them locally clears the stop
and the next sync proceeds. The first, retryable attempt must not leave the
engine in its blocking review phase.

`assertIgnoredMembership` also reserves the IDs in a pending favorites upload,
mirroring how `assertFavoriteMembership` already reserves a pending ignored
upload.

### Migration

On the first start after upgrade the favorites sync state is absent:

- Favorites sync starts enabled exactly when `autoFavoritesBackup` was on, so
  nobody gains or loses automatic favorites transfer. Ignored keeps its state.
- If the legacy favorites baseline (`bpbFavoritesBackupState`: signature and
  connection scope) matches the current connection and the remote file's
  signature, the first sync adopts that remote list as the common base. Removals
  made since the last backup then propagate instead of coming back through a
  first-time union. Otherwise first setup is the engine's: merge silently when
  there are no conflicts or overflow, review otherwise.
- When exactly one list syncs, the shared checkbox shows the native mixed state
  (`indeterminate`, announced as mixed) with one line saying which list syncs.
  Selecting it turns both on when connected. If access is unavailable or one
  sync record is unreadable, the control can still turn off the working list.

The one-way favorites machinery is removed: `favoritesAutoBackup`, the
`bpb-favorites-backup` alarm (cleared on start), `GITHUB_FAVORITES_BACKUP`,
`GITHUB_FAVORITES_RESTORE`, `GITHUB_FAVORITES_RESTORED`, the
`favoritesBackupNeedsReview` status field and the restore/Undo code in
the former favorites backup controller. `autoFavoritesBackup` stays in the settings
schema as a read-only migration input, so stored settings and settings files
keep parsing; a settings file can no longer enable favorites sync, matching the
ignored list.

### Routes

`GITHUB_CLIMBER_LISTS` replaces `GITHUB_IGNORED_LIST` with a `list` field
(`favorites` or `ignored`) for per-list actions (status, sync, backup, restore,
confirm, dismiss, check) and list-less `enable`, `disable` and `status` for the
shared control. Same sender gate as today: Settings and the climber-lists page.
`GITHUB_IGNORED_LIST` remains as an alias for the ignored list.

## Not changed

- Peakbagger owns the Buddy List; the Buddy cache and pending Buddy writes stay
  device-local. Only Buddies already absorbed into favorites sync.
- Settings, photo library and ascent backups.
- Ignored climbers' file, merge rule, copy and alarm names.
- Delivery is not instantaneous: startup, manager opening, the change alarm and
  the 15-minute alarm drive checks while the browser runs.

## Verification plan

- Engine unit tests with the favorites adapter: two-device convergence of adds
  and removes, concurrent Buddy absorption without conflict, remove-versus-edit
  conflict and its resolution, interrupted upload recovery, legacy-baseline
  adoption, migration of the enabled flag, mixed state.
- Cross-list tests: a move in each direction converges in one pass; a true
  favorite/ignore conflict stops in review and clears after a local removal.
- Extend ignored-sync coverage for cross-tab previews and recovery.
- Worker integration tests for the shared route and its sender gate.
- Settings UI in hidden Chromium and Firefox: both cards, the shared checkbox in
  on, off and mixed states, a favorites conflict review, layout stability of the
  actions through Syncing… and review, narrow and wide, light and dark.

## Closure ledger

### Fixed and verified

Node tests exercise two-device convergence, opposite moves, consent migration,
membership conflicts, restore and Undo, and recovery after cancellation. The
worker rejects a missing file as a source for local replacement and rechecks
GitHub host permission before transfers. Stale confirmations and dismissals
cannot invalidate another tab's decision. Tests use simulated GitHub responses.

### Intentionally unchanged

The native Buddy List stays on Peakbagger. Existing local data formats and
repository filenames are preserved. No live credentials or repositories were used.

### Changed but not fully proven

The Settings and favorites browser tests bundle successfully. Visual and
interaction checks remain open for the shared checkbox, conflict review,
recovery and Undo. Check narrow and wide layouts (390 × 900 and 1280 × 900),
both themes, enlarged text, keyboard focus and action stability in Chrome and
Firefox, plus the Chrome Settings checks at 390 × 844 and 1024 × 900.
