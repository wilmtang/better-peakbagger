# Repository follow-up ledger

This ledger tracks outstanding work from [completed audits](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/README.md).
The [active plans](README.md) track feature work. Remove an entry when its
decision or verification is complete.

## Engineering follow-ups

The December 1 rerun of the [ten baseline verifier cases](codebase-reduction-2026-11-13.md#intentionally-not-changed)
left six reproducible failures and one intermittent case. Run each command
with `node scripts/` before its filename.

| Verifier | Browser | What to investigate |
| --- | --- | --- |
| `verify-ascent-weather.mts --peak` | Chrome and Firefox (add `--firefox`) | The check expects the location in the disclosure header. In a disposable Chrome probe that measured the actual title and toolbar, right-clicking the fixture map left the menu hidden and recorded no weather-menu message. |
| `verify-custom-layer-settings.mts chrome` | Chrome | During keyboard reorder the content scroll position and both rows moved by 3 px. Establish when the scroll moved before changing the geometry assertion. |
| `verify-custom-layer-settings.mts firefox` | Firefox | Scrolling the editor fields to the top leaves the bounds-help tooltip open when the verifier expects it to close. |
| `verify-climber-list-ui.mts` | Chrome | The test expects Climber lists immediately after the beta heading. Settings places the main filter controls there, before the Climber lists subsection. Reconcile the placement with the [climber lists guide](../climber-lists.md). |
| `verify-photo-library-status.mts` | Chrome | The backup-status check timed out waiting for the expected state text and repository name to appear together. Capture the rendered text and fixture state at the failing transition. |
| `verify-custom-overlays.mts --firefox` | Firefox | The editor passed this run. Earlier runs alternated between success and failure. Capture the failing state before changing the check. |

### December 12 codebase audit

The [audit ledger](https://github.com/wilmtang/better-peakbagger/blob/518be4135532c47bd45df666b1aad3e91ea52a39/docs/plans/codebase-audit-2026-12-12.md)
records the fixture results. Remaining evidence to collect follows.

- Confirm the all-years Peakbagger owner list and empty-table markup on a
  live page before relying on automatic backup cleanup. Unknown structures
  leave the GitHub backup intact.
- Verify multi-summit recovery during real tab navigation, Garmin intake at
  capacity, and photo changes across browser tabs and devices. The browser
  can start navigating between the worker's tab check and its update.
- Inspect first paint with page storage blocked and recovery feedback at
  enlarged text sizes. The hidden checks do not establish native focus.
- Check dependency advisories in an environment approved for registry
  metadata. The offline dependency check cannot detect new advisories.

## Owner decision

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
