# Climber lists and report visibility

Open **Settings → Ascent beta filter → Climber lists → Manage climber lists**.
Climber lists is the first subsection. Favorites and Ignored
have separate tabs, searches and counts. The existing `favorites.html` page and
Settings `#favorites` link remain valid; `favorites.html#ignored` opens Ignored.

## Quick actions on climber names

Hover over a visible climber-name link for one second to open a compact card.
The adjacent **⋯** button opens it explicitly with keyboard or touch input.
The name itself keeps its normal profile-link behavior. Escape, Close, or an
outside click dismisses the card; Escape returns focus to the actions button.

The copy button beside the name copies it given name first: a card headed
"Longlastname, Morgan" copies "Morgan Longlastname". A checkmark confirms it.
If the browser refuses, the card selects the name and asks for Ctrl/Cmd+C, which
copies the same order. Text you select yourself copies exactly as shown, and
pressing on the name keeps the card open until you dismiss it.

The card links to the climber's profile, **All ascents** (all years), **Buddy list**,
and **Reverse buddy list**. An already-loaded matching profile can reveal that
a list is absent, in which case its link is omitted. Profile responses fetched
by an explicit Buddy action provide the same evidence for the next opening.
Elsewhere, availability stays unknown and both links remain available. Checking
these links never adds a network request or shifts an open card's actions.

In custom-favorites mode, **Add favorite climber** and **Remove favorite climber**
save directly from the card. In Buddy mode, the card explains the active source
and links to Settings to choose custom favorites. **Ignore climber** and
**Unignore climber** work in either mode, subject to the membership rules below.
The labels change after a confirmed save. A failed save keeps a short visible
message; **Details** shows the complete explanation. **Check lists** refreshes
the card's list state without repeating a save. Use the original action to try
a failed Favorite or Ignore save again. On profiles, **Retry** explicitly retries
the failed local save. Profile messages appear in a dismissible panel at the
bottom of the viewport, leaving no empty status row below the climber's name.
Progress and recovery keep the actions and reading position anchored; opening
Details is a deliberate disclosure. Dismissing a message does not cancel a save.
The card ends after its visible Ignore help or status message, with no reserved
empty recovery row. Recovery controls appear only when needed, extending the
footer downward while the actions and their scroll position stay anchored.

**Add climbing buddy** and **Remove climbing buddy** save directly from the card.
An explicit action fetches a fresh authenticated profile, submits only the chosen
native Buddy control, and checks the resulting profile before showing success.
An uncertain result offers **Check buddy status**, which never repeats the write.
Supported native profile controls use this same confirmation path. Signed-out
users get a sign-in link; unsupported forms show an error beside the profile link.
Hovering never fetches a profile or Buddy List. An explicit
Ignore addition, when signed in, first verifies the current account's Buddy List;
an unsuccessful read leaves the ignored list unchanged. Your own name shows
only profile navigation.

## Favorite and ignored membership

Favorites follows either your Peakbagger climbing buddies or your custom list,
as selected in Settings. These sources are never combined. A Buddy cache is used
on site pages only when its owner matches the signed-in account; a stale matching
cache stays usable if refresh fails. Missing or failed data is distinct from a
valid empty list.

Without a verified Peakbagger account, an active Buddy filter offers **Sign in
to Peakbagger** and **Use custom favorites…**. It keeps the saved filter choice;
**Show all reports** remains available. A temporary read failure offers Retry
and retains keyboard focus while checking. Changing to custom favorites updates
the current page without a reload.

Opening or refreshing your own signed-in Buddy List updates the saved members
and their displayed update time from that page, without another network request.
If the background service is unavailable, the page asks you to reload the
extension and then the page; it does not claim that the list loaded or its update
time changed.

**Ignore** appears on another climber's public profile in either source mode.
After a confirmed save it becomes **Unignore**. Ignored climbers cannot be newly
added to custom favorites or through the profile's native **Add to My Buddy
List** control. Those actions are dimmed, with guidance to Unignore first.
Favorites and known climbing buddies cannot be newly ignored; remove them from
the indicated list first. The rule applies in either source mode, including
custom favorites that are not the currently selected source. Your own profile
omits Ignore.

Unignore, Remove favorite, and Remove buddy remain available to resolve existing
overlaps. Nothing is silently deleted or moved between lists. Ignore still takes
precedence for visibility when an old overlap exists. Conflicting actions wait
while a profile save or native Buddy addition is pending. If a Buddy change
cannot be confirmed, use **Check buddy status** before ignoring. Pending changes
remain protected across tabs and browser restarts until reconciled. If a Buddy
change succeeds but custom favorites cannot be updated, the card reports that
partial result; **Check status** checks the outcome and retries the local update,
without repeating the Buddy POST. Buddy removal
remains available after that partial success.

Imports, replacements, GitHub restores, sync merges, and Undo enforce the same
rule. A conflicting bulk operation leaves the lists unchanged and identifies
the climber and required removal. Concurrent extension list edits share one
worker transaction lane; pending uploads reserve the affected IDs against conflicting
additions to the other list until reconciliation or review.

Buddy report refreshes publish through that same lane. A delayed response cannot
replace a newer confirmed Buddy change; a superseded refresh asks you to refresh
again. Rendered Buddy reports keep their original navigation timestamp when read
by the Settings helper. Unreadable or unsupported saved favorites block edits
and preserve the saved list instead of silently replacing it with an empty list.

Peakbagger owns the Buddy List. Protection uses the native profile controls and
the last saved Buddy cache, even when the custom favorite source is selected.
Refresh your Buddy List after changing it elsewhere. Changes through other
Peakbagger surfaces, another browser, or another device can still introduce an
overlap; the extension does not silently edit the server or provide a global
transaction across Peakbagger and local storage.

When a saved Buddy List belongs to a previous or currently unverified account,
Ignore explains that protection and offers **Open saved account**. Sign in to
that account and refresh its list in Settings to check membership. Local Favorite
removal and Unignore remain available. Signing out does not discard the cache or
resolve an uncertain Buddy write.

Ignored climbers are saved on this device, across browser restarts and Peakbagger
account changes. Each entry contains a climber ID, displayed name and date added.
The list holds up to 1,500 entries. In the Ignored tab, add a verified profile link
or ID, search by name or ID, sort by name or newest, and remove entries with
**Unignore**. Entry Undo preserves unrelated edits. Errors stay beside the action;
a failed write does not display saved success.

## Current and former buddies

Custom favorites keep someone after you remove them from your Buddy List, unless
**Keep Buddy removals in sync** is on. That setting covers later removals made in
this browser; it doesn't look back.

Once your Buddy List has been loaded, **Buddies** shows the favorites who are in
it now, however you added them. **Manual** shows everyone else you added
yourself. **Not buddies now** appears when favorites added from buddies are no
longer in your Buddy List. There you can:

- choose **Keep** to make someone a manual favorite, or **Remove**;
- choose **Remove all…** to check your Buddy List again, then confirm. Current
  buddies and manual favorites stay, and you can undo for six seconds. The
  confirmation names whose Buddy List was used. If you have switched Peakbagger
  accounts, it stops and asks you to check first.

**Sync buddies**, above the list, loads your Buddy List from Peakbagger. It adds
buddies who are missing and says how many favorites aren't buddies now, with
**Review** to see them. It removes nobody, skips ignored climbers, and lets you
undo what it added for six seconds. If the list can't be loaded, nothing changes.
The line below shows how old the saved list is. Until a complete list has been loaded, the page says
**From buddies** and shows how each favorite was added.

Peakbagger includes you in your own Buddy List. Adding or mirroring buddies
leaves you out. If an earlier version added you, you appear under **Not buddies
now**, labelled **You**. When Favorites follows your Buddy List, it still shows
your own ascents. With a custom list it shows them only while you are in that
list: choose **Keep**, or add yourself.

## Reports and ascents

| Surface | What ignoring conceals | What stays available |
| --- | --- | --- |
| Peak → Selected Trip Reports | Rows from ignored authors | Other peak information, maps and Peakbagger totals |
| PeakAscents, full or compact view | Ignored authors' loaded ascent rows, including rows without report text | Native table headers, ordering, year navigation and unaffected rows |
| Individual ascent | The author's dedicated report body, links, images, captions and embedded media | Author/title, date, route, summary, GPX and map tools |

Personal ascent lists, Buddy reports, editors and peak-list sorters keep their
existing behavior. Ambiguous author markup is left readable. Empty individual
reports receive no hidden-report placeholder.

**Show ignored · N** temporarily includes ignored content on the current page.
It never removes anyone from the list. **Hide ignored · N** conceals it again.
The count describes loaded rows, not unique climbers or all ascents on Peakbagger.
Reveal resets on navigation, reload and BFCache restoration. Another tab's list
edit updates membership and counts without changing this page's reveal choice.

On peak pages, **Favorites** or **Climbing buddies** is one independent toggle,
remembered on this device across peak visits. It preserves Peakbagger's ordering.
On full ascent lists, the month, beta, report, GPS, link and favorites filters
combine. Condensed peak lists also support **Ascent month**. Reveal continues
to respect those filters. **Reset filters** clears the active filters on this
list for future visits, resets an active trip report minimum to one word, and
hides ignored ascents again. It preserves sorting, filter order, and preferences
for controls absent from the current list. If nothing matches, **View full
list** temporarily bypasses ordinary filters and includes ignored rows; **Restore
filters**, **Hide ignored**, or changing an ordinary filter ends that override.
Saved filter choices remain intact.

For a legacy overlap, with 12 loaded rows, 3 ignored, 4 favorites and 1 favorite
also ignored:

| Favorites | Reveal | Shown | Hidden by ignore | Hidden by other filters |
| --- | --- | --- | --- | --- |
| Off | Off | 9 | 3 | 0 |
| On | Off | 3 | 3 | 6 |
| On | On | 4 | 0 | 8 |
| Off | On | 12 | 0 | 0 |

A saved active favorites filter stays active when its list is empty. The table
shows an honest empty state and recovery actions. Failed Buddy or ignore reads
show actionable status and Retry; failed ignores do not conceal arbitrary rows.

Report nodes stay in place. Concealment removes the report from layout and
keyboard navigation, recovers focus to the reveal button, and pauses playing
media. Embedded iframe sources, including `srcdoc`, are suspended and restored
on the same outer nodes; their players can restart on reveal. This is a display
preference, not a network blocker: native pages and media may load before hiding.

## Standalone JSON files

The custom-favorites and ignored tabs each offer **Export JSON** and **Import
JSON…** without a GitHub connection. Each file contains one list, up to 1,500
climbers and 2 MiB, excluding credentials, Buddy cache, sync state and settings.
Favorites files include a kind marker; older GitHub favorite files without one
remain accepted. A wrong-list file, even empty, is rejected.

Import previews additions/removals and requires **Replace list**. It replaces
entry metadata too. The existing worker signature/revision checks and membership
rules apply; a concurrent edit requires a new review before replacement. An
empty valid file may intentionally clear a list. Imports do not modify native
Buddy membership. If automatic GitHub transfer was already enabled locally,
the resulting list change follows that existing policy.

## Optional GitHub backup and two-way sync

Open **Settings → Backup & sync → Climber lists backup & sync** on each device
and connect the same GitHub repository and branch. **Sync climber lists from
this device** checks both custom favorites and ignored climbers for changes.
Buddies you have added to custom favorites travel with that list. Peakbagger
continues to manage your native Buddy List.

Sync starts off on new installations. On upgrade, the device keeps each list's
previous automatic transfer choice. If only one was on, Settings tells you which
list syncs. Selecting the mixed checkbox enables both when connected. If
GitHub access is unavailable or one list's sync settings cannot be read,
the checkbox lets you turn off the active list. Each list has its own file,
status, manual backup or sync action, restore preview and Undo.

With sync on, changes from either device are compared with the last common
list. Additions and removals propagate. If you remove a climber on one device
while another edits that entry, **Review changes** lets you choose which
version to keep. If both devices independently add the same buddy as a
favorite, their membership already agrees and sync resolves the metadata.
A climber cannot belong to both lists. If sync identifies a membership conflict,
remove the climber from the list you want them to leave, then sync again.

**Sync now** runs an immediate check. The extension also checks on browser
startup, when you open the manager (rate limited), after local edits settle for
30 seconds, and every 15 minutes while the browser runs. Offline edits stay
on the device until a later check.

With sync off, **Back up now** uploads one list and **Restore…** previews a
replacement from GitHub. A changed remote file or a stale preview requires
review. A valid empty file can clear the list after confirmation. A missing
file cannot be restored. If a previously synced file disappears, you can
recreate it from this device or cancel. Turning sync off or disconnecting
leaves your local lists available.

The files contain IDs, names and added dates. Favorites also record whether
each entry was added manually or from Buddies. A public repository can expose
those details, and older commits can retain removed entries. See
[Privacy](../PRIVACY.md) and the [GitHub failure model](github-ascent-backup.md).

Implementation and verification evidence, including remaining live-service and
native accessibility gaps, is recorded in the
[archived delivery ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ignored-climbers.md).
The mutual-exclusion change and its verification boundaries are recorded in the
[membership delivery ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/climber-membership-2026-10-04.md).
The name-link card and direct Buddy adapter, including Chrome/Firefox contract
evidence and the remaining authenticated live-write checks, are recorded in the
[hover-card delivery ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/climber-hover-card.md).
