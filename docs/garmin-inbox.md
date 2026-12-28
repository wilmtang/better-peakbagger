# Garmin activity inbox

Connect Garmin to prepare Peakbagger ascent drafts automatically. You review
the detected peaks and click Save in Peakbagger yourself.

## Turn the inbox on or off

**Settings → General → Automatically detect Garmin activities** is on by default.
Turning it off stops imports and queued peak checks and hides the inbox entry
and Garmin connection settings. Your key, drafts and import history stay on this device.
Turn it back on to restore them. A validated Garmin key enables drafts on this
device; the master switch alone never creates a connection.

## Set up

1. Open **Settings → Capture & reports → Garmin connection**.
2. Use **Get a Garmin API key** to open
   [Garmin’s key page](https://connect.garmin.com/app/settings/personalApiToken).
   Paste the key, choose **Connect Garmin**, and allow access when your browser asks.
   This enables imports on your chosen schedule; there is no separate enable step.
3. Open Peakbagger and sign in to your climber account. The first peak check
   binds your queue to that account before downloading routes. Keep a signed-in
   Peakbagger tab available for peak matching; activities wait locally until then.
4. Open **Activity inbox** from the extension popup to review activities.

## See what is waiting

The number beside **Activity inbox** in the popup and on the toolbar icon counts
activities **waiting for peak checks**. Activities that already have a result,
including **No matching summits**, stay in the inbox but are not counted, so a
reviewable inbox can show no number. Capture warnings on a tab take priority over
the toolbar count. To hide the toolbar number, turn off **Settings → General →
Activity count on toolbar icon**; the popup keeps its number. The choice follows
your other portable settings through browser sync, settings files and GitHub
settings backups.

## Choose when and how far back to check

| Setting | What it does |
| --- | --- |
| Check every | Runs while your browser is open. Default: four hours. Choose Manual only or a custom interval of 1–168 hours. |
| Recent check range | How far back regular checks and Check now look by activity date. Default: 30 days; custom: 1–365 days. |
| Full history range | The earliest activity date to include. Default: connection date through today. Choose an earlier date or all history. Checked about weekly, or with Check full history. |

Recent checks stay within your full history range. After time offline they can
look farther back to catch up. Large histories continue in small batches; Manual
only disables automatic continuation, so use Check now again to continue.

Garmin returns activities by **activity date**. Upload-date sorting was not
honored in testing. The full-history check finds older activities uploaded late.
Activity IDs and saved/dismissed history prevent repeat imports on this device.
If a page of activities would exceed the 200-item inbox limit, the inbox
keeps the activities that fit. After you make room, the next check resumes
on that page and skips activities it has already recorded. Dismissed items
keep their slots for the one-minute Undo window. A paused scan schedules
another check after Undo and any provider cooldown expire, even if you close
the inbox. Undo cancels that release.
Ascents entered manually or imported independently elsewhere are not guaranteed
to be detected as duplicates.

**Activities:** the default **Mountain activities** group includes hiking,
walking, trail running, rock climbing, mountaineering and backcountry skiing.
Garmin's backcountry type also includes snowboarding. **All activities** admits
other types, including resort skiing and indoor workouts. Draft preparation
needs a usable GPS track. Existing default-group preferences gain the added
types automatically; choose **Check full history** to find older activities now.

## When Peakbagger needs attention

Garmin discovery continues on your chosen schedule. New activities wait locally
if Peakbagger is closed, signed out, rate limited or asking for a human check.
The inbox shows how many activities are waiting for peak checks, and its status
line names what Peakbagger needs: a sign-in, the climber this inbox uses, the
`www.peakbagger.com` address (peak checks cannot run from `peakbagger.com`), a
human check, or a cooldown. The info button beside **Open Peakbagger to resume**
explains why a Peakbagger tab must be open. Open a Peakbagger tab and complete
any check or sign-in: returning to a loaded Peakbagger page, or to a window
showing one, resumes the queue automatically, including in Manual only mode.
This prepares activities already discovered; it does not scan Garmin history.
A rate-limit cooldown resumes on its own when it ends if a Peakbagger tab is
open. No tabs open automatically and ready drafts are not prepared again.

A peak check that runs out of time is retried at once by **Check now**, or by a
Peakbagger visit after ten minutes, then after an hour; after a third timeout it
waits for **Refresh from Garmin** in its review. A route Peakbagger can never
check (too large, too many waypoints) says so and is not retried until Refresh,
or until a waypoint setting changes.

## Review and recover

- The inbox lists the newest activity first, under its Garmin title. Activities
  without a title show their type.
- **Dismiss** on any activity removes it from the inbox right away, even before
  its peak check. Undo is available for one minute. Activities whose draft forms
  are open are finished with **Mark activity done** instead.
- Strong matches start selected. Review Probable matches before selecting them.
- **Open selected drafts** opens Peakbagger forms. Verify each ascent and Save.
- **Refresh from Garmin** keeps the existing snapshot while preparing new results.
  Choose **Review updated matches** to accept refreshed suggestions.
- Drafts do not expire in the inbox. The separate form handoff lasts 30 minutes.
  If its outcome is uncertain, review the existing forms and saved ascents before
  marking the activity done; the extension does not automatically replay it.
- **Mark activity done** removes an activity from the inbox and prevents another
  import.
- If you later delete an ascent, open the activity in Garmin Connect and capture
  it from the extension popup. The popup says the activity was already imported;
  choose **Capture again** to prepare fresh drafts. Saving an ascent you still
  have creates a duplicate.
- An ascent saved without its GPX is not recorded as imported, so its activity
  stays in the inbox. Delete that ascent on Peakbagger and choose **Mark activity
  done** in the inbox first, then capture the activity again as above.
- If Garmin rejects a key, imports pause and drafts remain available. Use
  **Update key**. The error cannot reliably distinguish expiry from revocation.
- Unsupported or damaged FIT recordings need Garmin’s GPX export. Legacy FIT
  protocol 0 and multisport recordings are currently unsupported.

Keys, reduced routes and history stay on this device. **Disconnect** keeps drafts;
**Delete local Garmin data** removes them and their duplicate-prevention history.
The key is included in a downloaded settings file only when **Include saved
credentials** is checked. Importing a validated key also enables drafts on the
destination device, after granting Garmin access. It does not copy the source
device's Peakbagger account binding.

See the [audit ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/garmin-inbox-audit.md) for verification and release
gaps, and the [investigation](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/garmin-personal-api-draft-inbox.md) for API evidence.
