# Repository follow-up ledger

This ledger tracks outstanding work from [completed audits](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/README.md).
The [active plans](README.md) track feature work. Remove an entry when its
decision or verification is complete.

## Engineering follow-ups

### USGS slope shading

- The [USGS report](../usgs-slope-report.md) is an unsent draft. Get owner
  approval before contacting the provider. Investigate origin waits and
  reuse of identical requests without changing raster content.
- The [live audit](https://github.com/wilmtang/better-peakbagger/blob/cc75842098ee7005edbef8ea0820aca52616d956/docs/plans/usgs-live-latency.md#results-and-closure-ledger)
  found warm edge hits on the repeat. Use the [trace](../map-layers.md#usgs-slope-timing)
  after natural expiry. Verify actual misses before comparing cold views.
  Require matching RGBA and paired performance checks for any candidate.
  Further terrain performance work would need projected coverage during
  movement, GPU upload and presentation timings, and peak memory use.
- Revisit [serving USGS tiles ourselves](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/usgs-slope-server.md)
  only if use of the USGS source justifies the storage and refresh costs.
  The plan predates the current USGS request settings, so its pinned URLs
  and timings need new measurements. Confirm request volume and
  redistribution with USGS first.
- The standalone search fixture failed the Load map visibility check with
  Mount Everest details open in Chromium at 390 × 790 and 200% text.
  This also reproduced on `bbb83ff1` before the slope changes. Check the
  search layout separately.

### December 12 codebase audit

The [first pass](https://github.com/wilmtang/better-peakbagger/blob/518be4135532c47bd45df666b1aad3e91ea52a39/docs/plans/codebase-audit-2026-12-12.md)
and [second pass](https://github.com/wilmtang/better-peakbagger/blob/d97b0bb2a21ee73caa6b02ca2dfc994728c728d9/docs/plans/codebase-audit-follow-up-2026-12-12.md) record the completed checks.

- Confirm the all-years Peakbagger owner list and empty-table markup on a
  live page before relying on automatic backup cleanup. Unknown structures
  leave the GitHub backup intact.
- Check a navigation starting between the worker’s tab lookup and update.
  Chrome verified recovery after navigation had already completed.
- Verify a real extension alarm wakes the paused Garmin scan after Undo
  expires with the inbox closed. The capacity tests used native IndexedDB
  with a controlled clock, provider and alarm delivery.
- Verify photo edits across devices. Two Chrome tabs sharing IndexedDB
  passed the stale-selection, partial removal and Undo checks.

### November 11 codebase audit

The [audit](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/codebase-audit-2026-11-11.md#closure-ledger) records the fixes and the steps for each item below.

- **F1, Garmin inbox writes.** The whole inbox is still one IndexedDB record.
  Time `mutate` and `read` with 5, 25 and 90 full-size items in Chrome and
  Firefox. If a 90-item write takes under about 50 ms in both, record that and
  stop. Otherwise follow the audit's
  [split](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/codebase-audit-2026-11-11.md#f1--garmin-inbox-state-is-one-indexeddb-record).
- **F6b, inbox polling.** Settings and the inbox still poll the worker at
  fixed intervals. Decide this after F1.
- **F2, download URLs.** The settings and climber-list exports revoke their
  URL right after the click, and the photo project bundle after one second.
  Prove a completed settings export in Firefox and a bundle of at least 20 MB
  in both browsers, then share one download helper.
- **F18, background draft filling.** Filling waits on a timer after every
  numeric field and holds a 30-second lease. Measure a fill in a hidden tab
  in both browsers.
- **Not proven in a browser:** Garmin questions at 200% zoom, including the
  expired-Undo and failed-Undo states; long provider error pages (F12);
  interrupted GPX preparation (F14); photo editor questions (F5); and the
  confidence text (F7).
- **No worker-level regression test:** a second capture of an unsaved
  activity (F9), local GPX on the bare host (F15) and sleeping tabs (F17).

### Climber list sync

- Check conflict review, recovery and Undo in Chrome and Firefox at 390 × 900
  and 1280 × 900, in both themes and with enlarged text. Cover keyboard focus
  and whether the actions stay in place. See the
  [plan](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/climber-lists-sync.md#changed-but-not-fully-proven).

### Coordinate search

- Accept UTM and MGRS input on peak pages. The owner agreed to this as a
  follow-up. Reject an easting and northing without a zone, state that only
  WGS84 is supported, and settle zone and band ambiguity and how precision is
  shown. See the [decision](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/coordinate-search.md#decisions).
- A wheel zoom closes the panel in 3D but not in 2D. Pick one behavior.
- Drive the search in the installed extension, including the pin and camera
  in 3D, replay after the frame reloads or resumes, and the pin surviving
  2D → 3D → 2D. Check the minimum map size, coarse pointers, 200% zoom, and
  the pin over imagery and the native summit marker.

### Wildfires

- Canadian locations are blocked. On October 24, 2026 the CWFIF layer
  `public:cwfif_national_activefires` reported 63,336 matches without a filter
  and returned points from 2010; `record_end IS NULL` returned none. Find the
  query that selects current fires and compare it with the official map. See
  the [evidence](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/wildfire-map-overlay.md#original-research-evidence-and-remaining-proof-before-implementation).
- Check unusual fire shapes that cross the dateline and very large perimeters.
  Satellite hotspots, smoke and Canadian perimeters are optional later work.

### Release verification

These hosted failures never reproduced, and no cause is known. See the
[ledger](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/release-pipeline-reliability.md#changed-but-not-fully-proven).

- The native Preview timeout during the 4.1.0 release.
- A Firefox cards check that timed out after reorder and reload at 375 px in
  the light theme.
- A terrain frame that was never created after the page started.

Also check that the terrain toggle stays in place when clicked during startup.
The fixture now waits for the controls to settle, so it does not cover this.

## Owner decision

- Review the prose cuts to three incident narratives in `AGENTS.md` and three
  Dependabot incidents in `docs/development.md`. See the
  [reduction ledger](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/codebase-reduction-2026-11-13.md#changed-but-not-fully-proven).
- Decide whether the photo editor should keep its two native confirmation
  dialogs. See [F5](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/codebase-audit-2026-11-11.md#f5--native-dialogs-remain-where-the-product-decided-against-them).
- Review the Garmin distribution agreement before broader distribution. See the
  [Garmin inbox audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/garmin-inbox-audit.md).

## Release checks

- Live Garmin and onX sign-in, cold start and recovery, including a truly expired
  Garmin key and a real Cloudflare challenge
  ([Garmin inbox audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/garmin-inbox-audit.md),
  [onX export reliability](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/onx-export-reliability-2026-10-27.md)).
- Live Peakbagger acceptance and saved-trip persistence, and Peakbagger cookie
  isolation for signed-out users
  ([Garmin personal API draft inbox](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/garmin-personal-api-draft-inbox.md),
  [Signed-out Peakbagger feature gates](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/signed-out-peakbagger-audit-2026-10-23.md)).
- Live Strava, NRCS and other provider compatibility and throttling
  ([External API rate-limit audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/2026-10-11-external-api-rate-limit-audit.md),
  [October 19 codebase audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-19.md)).
- Loading a private custom layer under its provider’s access policy, with the
  actual credentials and map format
  ([Private custom-layer relay](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/custom-layer-private-relay-2026-10-26.md)).
- Instagram's own resize, login and availability behavior
  ([Instagram embed display audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/instagram-embed-audit-2026-10-26.md)).
- In the standalone map, check visible permission prompts and focus, including
  Chrome's optional BC access prompt. Exercise a physical touchscreen, a
  platform input method and spoken screen-reader feedback. Check signed-in
  Peakbagger results and the store's location disclosure before release.
  Both extension pages reloaded on Back. If an extension page enters the
  back-forward cache, verify that restoring it preserves the newer basemap
  chosen in another tab. The HTTPS fixture passed that check. See the
  [release checks](https://github.com/wilmtang/better-peakbagger/blob/8e0170283049c786ddd4316d601f7c02815f64f4/docs/plans/standalone-map-release-checks-2026-12-11.md#changed-but-not-fully-proven),
  [map parity audit](https://github.com/wilmtang/better-peakbagger/blob/335bf720af24fc9c39574c2551f4d0e3d5edcf08/docs/plans/standalone-peak-map.md#changed-but-not-fully-proven),
  [map UX audit](https://github.com/wilmtang/better-peakbagger/blob/30b0c99115a3e8fe8ea9c7a32f6266f0a753f7f8/docs/plans/standalone-map-audit-2026-11-30.md)
  and [December map audit](https://github.com/wilmtang/better-peakbagger/blob/c80f1b7ea3dc0e101b6cea86b70e8377a2ca3ec8/docs/plans/standalone-map-audit-2026-12-11.md#changed-but-not-fully-proven).
- In the report source inspector, use the native picker by keyboard in both
  browsers, check where Firefox returns focus, and verify browser zoom and
  screen-reader announcements. Check playback against a live provider, including
  server-side URL rewrites when observed. See the [report protection audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/report-protection-remediation-2026-11-07.md).
- Check native menus and permission prompts, visible focus and window placement,
  browser zoom, physical touch, and screen-reader output on the affected surfaces. See the
  [October 12 audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-12.md)
  and [release guide](../releasing.md).
