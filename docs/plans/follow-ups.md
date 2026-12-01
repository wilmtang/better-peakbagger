# Repository follow-up ledger

Status: opened November 6, 2026, when the completed audit and implementation
records moved to [the archive](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/README.md). This is the single list of
what those records left open. Their original evidence and limits stay in the
archived documents; add new open items here rather than reopening them.

Feature backlog is not tracked here. It stays in its own
[active plan](README.md).

## Fixed and verified

- **Standalone live peaks stuck on “Peakbagger is busy.”** A blocked render
  could cross the retry deadline and leave the shared cooldown without an
  expiry timer. A Firefox trace caught this on an early timer. A hidden Chrome
  159 probe with native time and a fixture reply carrying 1 ms of cooldown
  caught it during the initial reply's render, before the cooldown armed its
  first timer. The fixed gate schedules a refresh whenever it reports blocked.
  The browser regression crosses that deadline during rendering and checks
  the automatic request and its visible result. It failed on the old build and passed on the
  fixed build in both engines.
- **Hidden browser stalls while opening the first page.** Both DOM runners
  give `context.newPage()` 30 seconds and identify the engine and case or file
  on timeout. A deliberately stopped Chrome for Testing process hit that
  deadline. The verifier finished teardown in 61 seconds from launch,
  including forced browser termination and temporary profile removal.

## Intentionally not changed

- **Live peak retry budget.** The existing one-automatic-recheck-per-view rule
  still applies. The traced failures occurred before a recheck was queued.
- **Development-only `picomatch` advisory chain.** Ten `npm audit` findings
  (`@typescript-eslint/*`, `fdir`, `picomatch`, `svelte-check`, `tinyglobby`,
  `typescript-eslint`) trace to `picomatch@4.0.7`, which is the newest upstream
  release on npm with no patched release available. None ship in the extension
  (`npm audit --omit=dev` reports zero vulnerabilities), and `npm run audit:ci`
  reports dev-only advisories without failing. Origin:
  [modern-stack-adoption.md](modern-stack-adoption.md) (`M1`).
- **Historical-tag Firefox recovery.** It stays limited by current-main metadata;
  see [the release guide](../releasing.md). Supporting it is a separate decision.
  Origin:
  [CI/UX maintainability audit (October 3, 2026)](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ci-ux-maintainability-audit-2026-10-03.md)
  (`C4`) and
  [October 10 follow-up](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ci-ux-maintainability-audit-2026-10-10.md).
- **CI flakiness Phase 4 and standalone non-CI verifiers.** Phase 4 kept Option A
  (paired store package verification inside `.github/actions/verify-package` via
  `scripts/verify-store-packages.mts`; see
  [CI verifier flakiness remediation](https://github.com/wilmtang/better-peakbagger/blob/893853927c3a02c58600de32add1aa7e50196e6f/docs/plans/ci-verifier-flakiness.md)).
  Ten standalone verifiers recorded in
  [codebase-reduction-2026-11-13.md](codebase-reduction-2026-11-13.md) remain
  outside `.github/workflows/test.yml` as separate non-CI debt.

## Changed but not fully proven

### Needs a decision or a person

- **Garmin distribution agreement.** The review is still open. Origin:
  [Garmin inbox audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/garmin-inbox-audit.md).

### Reproduced or still open

- **Instrumented CI watch items (`F5` and single-pass green cells).**
  `verify-capture-flow.mts` Preview and Full Screen peak terrain frame timeout
  instrumentation (`01babfb3`, `acc32703`) had no recurrences locally or in `main`
  `Test` run `44266845670` (`35/35` jobs at `65783d5e`), and
  `Peak surface (firefox, snow)` / macOS Metal GPU cells passed in the same run;
  keep passive monitoring across subsequent `main` runs. Origin:
  [CI verifier flakiness remediation](https://github.com/wilmtang/better-peakbagger/blob/893853927c3a02c58600de32add1aa7e50196e6f/docs/plans/ci-verifier-flakiness.md).

### Local proof limits

- **Standalone peak map live provider and input checks.** The hidden fixtures
  cover raster and vector switching, terrain, point inspection and WebGL
  recovery. Live Sentinel capture search, BC permission prompts, private
  custom layers, SNOTEL card handoff and physical touch need release checks.
  [Standalone map parity closure ledger](https://github.com/wilmtang/better-peakbagger/blob/335bf720af24fc9c39574c2551f4d0e3d5edcf08/docs/plans/standalone-peak-map.md#changed-but-not-fully-proven)
- **Standalone map audit proof gaps.** The November 30, 2026 narrow dark Chrome
  run recorded a missing fifth viewport request. Its retained log contains no
  clock or map-state trace, so the cause of that specific run remains unknown.
  The earlier desktop Chrome timeout was an intentional negative control with
  the recheck removed. The steep-tilt regional state also did not reproduce in
  hidden Chrome. The query clamp has unit coverage. Browser alias-index build
  time, IME, screen readers and physical touch remain unverified.
  [Standalone map audit closure ledger](https://github.com/wilmtang/better-peakbagger/blob/30b0c99115a3e8fe8ea9c7a32f6266f0a753f7f8/docs/plans/standalone-map-audit-2026-11-30.md)
- **Report source inspector.** Native picker keyboard navigation in Chrome and
  Firefox, Firefox popup focus return, browser chrome zoom and assistive speech
  remain unverified. Hidden fixtures prove source switching and layout stability
  with normal/doubled inspector text; the focused change handler preserves focus.
  Live provider playback and unknown server-side URL rewrites remain outside that
  evidence. Origin:
  [report protection closure ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/report-protection-remediation-2026-11-07.md).
- **Hosted CI (`release.yml` and Dependabot auto-merge).** The `ubuntu-24.04` /
  `macos-15` `test.yml` matrix passed `main` `Test` run `44266845670` (`35/35`
  jobs at `65783d5e`), leaving two untriggered hosted workflows unexercised:
  `.github/workflows/release.yml` current-browser compatibility on `ubuntu-24.04`
  (awaiting a `workflow_dispatch` rehearsal or release tag) and the Dependabot
  auto-merge workflow against the updated matrix (awaiting the next dependency
  pull request). Origins:
  [CI: Linux by default, macOS only for hardware WebGL](https://github.com/wilmtang/better-peakbagger/blob/86c975a09f884e3726a726e05dc248048f589240/docs/plans/ci-macos-gpu-only.md)
  and
  [Dependabot auto-merge](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/dependabot-auto-merge-2026-10-25.md).

### Release-only checks

Fixtures cannot establish these, so check them by hand before a release (see
[the release guide](../releasing.md) and each originating archived audit):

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
- Provider-specific private-layer policies and authenticated map formats
  ([Private custom-layer relay](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/custom-layer-private-relay-2026-10-26.md)).
- Instagram's own resize, login and availability behavior
  ([Instagram embed display audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/instagram-embed-audit-2026-10-26.md)).
- Actual Firefox BFCache delivery with real extension messages
  ([October 12 codebase audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-12.md),
  [October 22 follow-up](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-22-followup.md)).
- Native permission prompts, browser menus, browser zoom, screen-reader output,
  physical touch, and visible focus and window placement
  ([October 12 codebase audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-12.md),
  [report protection closure ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/report-protection-remediation-2026-11-07.md)).
- Store submission and acceptance
  ([the release guide](../releasing.md),
  [CI/UX maintainability audit (October 10, 2026)](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ci-ux-maintainability-audit-2026-10-10.md)).
