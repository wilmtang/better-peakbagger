# onX Backcountry saved-GPX handoff

Better Peakbagger's **Send to onX** button supplies the exact GPX attached to a
saved Peakbagger ascent to onX Backcountry's visible import page. The extension
stops when onX shows the file ready to import. The user reviews the file and
clicks **Import**.

onX documents three relevant limits for Web Map imports: the file must be GPX
or KML, must be under 4 MB, and requires a Premium or Elite membership. See
[onX Backcountry: Importing and Exporting Markups](https://onxbackcountry.zendesk.com/hc/en-us/articles/360057195972-Importing-and-Exporting-Markups-Waypoints-Routes-Lines-Shapes-and-Tracks).

## User workflow

1. Open a saved Peakbagger ascent that has a GPX download.
2. Click **Send to onX** beside the native GPX link.
3. Grant one-time access to `backcountry.onxmaps.com`, if the browser asks.
4. Silent session renewal continues automatically. If onX needs attention,
   choose **Open onX**, sign in if prompted, return to Peakbagger, and choose
   **Continue export**. This starts a fresh bounded attempt and rereads the GPX.
5. Review the selected file in onX and click **Import**.
6. If onX cannot complete the import, return to Peakbagger and click
   **Send to onX again**. Better Peakbagger opens a fresh importer tab and
   leaves the failed tab available for inspection.

## Runtime sequence

```mermaid
sequenceDiagram
    actor User
    participant Page as Peakbagger ascent
    participant PB as Peakbagger GPX endpoint
    participant Worker as Better Peakbagger worker
    participant onX as onX Backcountry importer

    User->>Page: Click Send to onX
    Page->>Worker: Request optional onX permission
    Worker-->>Page: Permission result
    Page->>Worker: Begin trusted onX workflow
    Worker-->>Page: One-use sender-bound grant
    Page->>PB: Fetch displayed GPX link
    PB-->>Page: Original saved GPX
    Page->>Worker: Prepare import with GPX and grant
    Worker->>Worker: Revalidate ascent identity, size, permission, and grant
    Worker->>onX: Open exact Backcountry import route
    Worker->>onX: Inject packaged import adapter
    onX->>onX: Select GPX in visible file input
    onX-->>Worker: File ready or actionable failure
    Worker-->>Page: Result and target tab id
    Page-->>User: Review the file and click Import
```

## Security and privacy boundaries

- The source must be the exact `GPXFile.aspx?aid=...` link for the current
  saved ascent. Analyzer data and captured-provider tracks are not accepted.
- onX's 4 MB limit is enforced before the worker opens or injects the target
  tab and again inside the adapter.
- Optional access is limited to `https://backcountry.onxmaps.com/*`. Better
  Peakbagger does not request access to onX's identity service, read passwords,
  or inspect unrelated onX tabs.
- A trusted click is exchanged for a sender-bound workflow grant that the
  worker consumes once. The source tab, document and ascent also own the
  attempt while permission is pending. Cancelling or leaving the source
  during that check prevents a late grant from opening a target.
- The GPX remains in memory while it passes from Peakbagger to the selected
  file input. It is never written to extension storage.
- The adapter dispatches the file input's `change` event and waits until onX
  shows one file and enables its Import button. It never clicks that button.
- After a file may have been supplied, the onX button becomes **Send to onX
  again**. A click is an explicit new trusted action and always opens a fresh
  importer tab; Better Peakbagger never automatically retries or reuses the
  possibly failed document.

## Maintainer contract

The importer uses `backcountry.onxmaps.com` directly. The retired
`webmap.onxmaps.com` address redirects across origins, so permission for that
old host cannot authorize file injection on the new one. Existing installs
request the new optional host permission on their next explicit send.

Automatic work shares one ten-second budget after permission approval, including
source reading, navigation, readiness and preview confirmation. Progress reports
the actual phase; after three seconds, a known target can be opened explicitly.
An unreadable URL is treated as an unknown destination, never proof of login.
The worker and page independently enforce the cutoff. Expiry cannot recall a
file supplied before it, and browser suspension may delay the next UI paint.

The GPX-free preflight runs immediately in the isolated main document. Delivery
is bound to its document identity and nonce and performs no pre-supply wait.
The current adapter validates the exact origin and
`/backcountry/map/content/import` path, one empty
`#add-files-input[type=file]`, no existing `[data-test="file-item"]`, and one
enabled `[data-test="import-card-import-button"]` after selection. A present
`[data-test="upgrade-now-button"]` returns a membership-required result before
any file crosses the boundary. These conditions are rechecked at delivery.

Only attempt metadata enters private session storage. Dispatch is recorded
before injection; an uncertain outcome is never replayed after worker restart
or downgraded by a late reply. Explicit continuation reuses only an owned
untouched importer; Open and Check only focus the target and never resend.

Focused coverage lives in `test/onx/`, `test/background/onx-routes.test.mts`,
and `test/ascent/ascent-gaia.browser.mts`. `npm run verify -- onx` exercises cold startup, authentication, deadlines,
manual Import and transition geometry in hidden Chrome and Firefox.
`npm run verify -- map-handoffs` loads the
real unpacked extension in hidden Chrome for Testing against masked HTTPS
fixtures. It proves exact file transfer, manual final confirmation, placement,
failure gates, storage exclusion, and light/dark rendering. It does not inspect
the browser's native permission prompt or the live signed-in onX service.
