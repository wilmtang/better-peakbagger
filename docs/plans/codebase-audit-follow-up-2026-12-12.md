# Second codebase audit and follow-up review, 2026-12-12

This pass started at `d1b9fe18`. It revisited the December 1 verifier
failures and the first December 12 audit’s evidence gaps. Reviewers split
capture and handoffs, maps and terrain, and content and storage. I checked
worker transactions, settings, weather, browser tests and the integration of
the fixes. This was a risk-based review across the repository. It does not
certify every source line or every combination of providers and permissions.

## Fixed and verified

| Commit and area | Failed behavior and evidence after the fix |
| --- | --- |
| `945f413d` GitHub deletion | A change of connection or destination could send deletion requests under old consent. Five cases went from three requests apiece to none against the fake GitHub endpoint. The worker checks the original destination and connection inside the write queue. |
| `9eeaae65` Custom layer keyboard help | Scrolling could move a different field under the pointer and hide keyboard help. Reproduced with the pointer over Tile size and focus on Bounds. Kept the focused help and verified dismissal after scrolling the trigger out of view. The verifier waits for focus scrolling and measures both rows, the action and scroll without relaxing the geometry limit. |
| `21f66db8` Layer editor theme | The observer used the wrong attribute name. Both browsers failed to update a mounted editor before the fix and passed with the unsaved edit, bounds and focus intact afterwards. |
| `34f8177e` Climber list verifier | The main filter controls precede the Climber lists subsection. Verified the first subsection, reachable navigation and scroll in Chrome at 1024×900 and 390×844, including dark mode, high pixel density, pending and offline states. |
| `ba1fc51d` Photo status verifier | Captured the manual Settings state when the test expected automatic backup. Checked the two surfaces independently. Chrome passed 304 backup cases and nine library states, including 320 px width and enlarged controls. |
| `838c35b2` Peak weather | The verifier now measures the actual header and toolbar and waits for a reachable projected point and rendered busy state. Switching location moved the forecast rows below the subtitle by about 17 px. Reserving the alternate subtitle fixed it. Both browsers passed the location changes at 1440 and 375 px in both themes. Separate weather checks covered 768 px and enlarged day summaries. |
| `10402d39` Profile backups | A change of repository could redirect a running backfill. Preflight and writes now require the reviewed connection. Mid-batch changes require a new review instead of repeating Resume. Worker tests, 78 browser tests and eight layout cases at 390 and 1280 px passed. |
| `db6df0ac` Garmin capacity | At 199 entries, a page of two filled the last slot. Dismissing an item then closing the inbox left no wake-up. The scheduled retry respects Undo and cooldowns. Chrome and Firefox with native IndexedDB verified close, reopen, receipt deduplication and the return to 200 entries. |
| `40f4e949` onX | Cancellation or source navigation during permission checks previously opened a target. Both cases now leave zero new tabs. Worker tests cover duplicate attempts and uncertain completion. |
| `4400443f` Map handoffs | CalTopo, AllTrails and Gaia could receive a file after a route change or a competing import. Four assertions reproduced an unwanted change event. All 46 browser cases passed after rechecking the destination and input before dispatch. |
| `40a28205` Standalone terrain | The previous build retained cached tiles and the index at a zero budget. Verified removal on both engines, including a return to terrain, and checked rapid budget changes, abort, reset and disposal with controlled readers. |
| `8e0832ab` Air quality | Returning after a failed refresh or a long provider cooldown no longer keeps readings past 30 minutes. Tests also verify the focused control reports a pending request or rate limit until it becomes available without automatic retry. All 190 peak weather browser cases and the installed air-quality checks passed. |
| `3f84f38d` Multi-summit navigation | In Chrome, navigated away from the second queued draft before saving the first. The original tab stayed inactive at the unrelated URL before and after Review. Only the lost form got a new tab. Both three-summit fixture flows retained the GPX, shared trip and ordered suffixes without a duplicate preview. |
| `3844c208` Weather fixture cleanup | A rejected continuation escaped the Chrome handler. The same rejecting stub now records the error and aborts the request. The optional live probe stayed off. |
| `473d9fd4` Wildfire panel | A first incident arriving at 200% zoom moved Refresh by 48.5 px. The regression test reproduced the change in panel scroll from 20.5 to 69 px. Chrome and Firefox passed the empty, pending, success, failure and retry checks at 1440 and 375 px in both themes, including hardware terrain. |
| `fc2f112b` Dark navigation | With the native header image unavailable, black links had only 1.20 to 1 contrast. The fallback behind the photo raises contrast to 8.64 to 1. Both browsers verified home and climber paths, the original image URL and light-theme restoration. |

### Additional browser evidence

One-time checks with the unpacked extension extended the first audit’s
fixture coverage. The photo and report checks ran in hidden Chrome.

- **Photos at 1440×1100.** Two tabs shared extension IndexedDB. Selected
  two drafts, changed one in the other tab and confirmed its new revision
  in IndexedDB. The stale selection removed only the unchanged draft. Undo
  restored it and left the edited record unchanged in both themes. The
  check covers changes before the fresh read.
- **Report recovery at 1000×760 and 375×760.** Reproduced a real two-tab
  conflict. The draft bar, recovery message and footer fit the editor at
  normal and double text size in both themes. Copy Markdown retained DOM
  focus and passed a pointer hit test. Inspected the rendered conflict
  without writing to the system clipboard.
- **Blocked storage at 536×500.** With cookies blocked in the disposable
  profile, site storage raised `SecurityError`. The first animation frame
  had the theme stylesheet, dark attribute and RGB (24, 26, 27). The first
  captured compositor frame containing the page marker had the same
  background. The browser reported first paint at 44 ms and the first
  captured page frame at about 46 ms. Changing settings to light and back
  to dark worked with storage still blocked. A second Chrome launch with
  a light system theme and dark setting also captured a dark first frame.
  Firefox reported a dark first animation frame at 63 ms before its first
  contentful paint at 98 ms. The Firefox screenshot was taken after load.

### Review and evidence

- Subagents audited the assigned areas and reviewed changes after implementation.
  Review caught a stale Resume path, incorrect device settings in the terrain
  fixture, insufficient browser tab identity checks, a timer captured too early
  in the air-quality fixture and the optional route rejection. The corrected
  terrain fixture failed against an untouched build of `4400443f` before it
  passed with the fix. A second reviewer covered map handoffs when the first
  reviewer became unavailable.
- All six reproducible December 1 failures and the intermittent Firefox editor
  case now pass. Both engines ran the custom layer Settings checks at 1100 px
  and narrow widths (Chrome 375, Firefox 500), light and dark, at 1× and
  1.5× text. The custom overlay checks use 1000 and 375 px, including 200%
  zoom. Firefox passed repeated full runs. This resolves the observed failure
  modes without attributing every earlier intermittent result to one cause.
- All browser checks ran hidden with disposable profiles and synthetic data.
  Chrome for Testing 159.0.8154.6 and Firefox 159.0 ran targeted browser
  cases at 1000×760 unless otherwise noted. Terrain used 1280×800. Installed
  extension checks used Chrome 159.0.8154.6 and Firefox 162.0. Air quality
  used 1440 and 375 px at 100% and 200% browser zoom. Map checks required
  hardware graphics. The overlay and photo checks reported Apple M3 Pro.
  Wildfire rendering used ANGLE Metal on Apple M3 Pro in Chrome and the
  Firefox renderer reported Apple M1 or similar.
- The final code passed 2,428 Node tests, typecheck, lint with ten existing
  allowlisted web-ext warnings, and the indexed TypeScript policy check.
  The final unpacked extension passed `npm run verify -- browsers` in
  Chrome and Firefox at a 1000×760 base viewport, including page restoration
  and teardown. The theme suite ran 72 browser cases.

## Intentionally not changed

- Provider permission boundaries and manual review before Save or Import
  remain in force. All automated Save actions used local fixture pages.
  No live account changes, GitHub writes, releases, push, merge or history
  rewrite were performed.
- The native navigation labels are tightly spaced at 536 px in the
  masked climber fixture. This pass preserved the site's layout. The
  missing-photo check used the real header markup and a synthetic
  replacement image in Chrome at 536 and 1000 px, both 500 px high.
- The Garmin distribution agreement remains an owner decision. The prose
  review and optional lookup refactor in the reduction plan remain separate.
- Automatic approval review rejected `npm run audit:ci` because the request
  could disclose private dependency metadata to the registry. The offline
  dependency check `npm ls --offline --all` passed. Advisory status is
  still unknown.

## Changed but not fully proven

- A browser can begin navigation between checking the tab and updating it.
  The multi-summit check covers a completed navigation. A photo change
  between the fresh read and the write was not forced in the browser, and
  cross-device synchronization was not tested.
- Garmin capacity checks used a controlled clock, stubbed provider and alarm
  delivery. They do not establish a native alarm waking a suspended worker.
  The exact live all-years owner list and empty table still need confirmation.
  GitHub and provider operations used fixtures.
- Chrome’s captured first frame cannot establish physical display timing or
  every OS and explicit preference combination. Text scaling in the report
  editor does not cover every native zoom level or clipboard failure state.
  Native focus, window placement, permission prompts, physical input,
  screen-reader output and live-service behavior remain release checks.

The maintained list of outstanding checks is in `docs/plans/follow-ups.md`.
