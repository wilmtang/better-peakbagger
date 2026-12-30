# Active plans

- [Choose a slope angle source](slope-angle-source.md)
  — implemented, not yet released; its pre-release checks remain open. Covers Settings for AWS and USGS shading, plus [live map zoom and Stats for nerds](slope-angle-source.md#stats-for-nerds).

- [Standalone map plan](standalone-map.md) — one document with contents for
  outdoor place search (the worldwide index ships with the extension),
  static GitHub Pages delivery of place data (reviewed, accepted; phase 0
  measurements done; phase 1 normalization committed) and the shared map
  engine (partly implemented: catalog, engine modules and OpenTopoMap; EOX
  satellite withdrawn;
  the frame's controller adoption and split remain). Owner decisions are
  recorded at its top.

- [Repository follow-up ledger](follow-ups.md)
  — Remaining audit checks, the Garmin distribution review and release checks
  that need live providers, native browser controls or physical input.

- [Modern stack adoption with legacy compatibility](modern-stack-adoption.md)
  — TypeScript conversion and jsdom retirement are complete locally. Vite
  builds production directly. Hosted Linux and store verification remain open.

- [Weather guide and open API optimizations](../weather.md)
  — cloud-request cost and cross-card/page caching remain open in its ledger.

- [Cell coverage storage and Cloudflare hosting](cell-coverage-cloudflare-hosting.md)
  — requirements for moving to newer or 5G data. The shipped overlay uses the
  Forest Service's 2021 LTE tiles. Conversion and measurement belong to the
  [independent server repository](../server-repository.md).

- [Avalanche forecasts: peak links and map layer](avalanche-forecast-layer.md)
  — worldwide peak links and Canadian and US zones in 2D, 3D and Full Screen are
  implemented; not yet released. No Avalanche.org permission is on record.

- [Strava Global Heatmap overlay](strava-heatmap.md)
  — implemented on its branch, not released. Strava's terms prohibit it, and
  the owner still has to check it with a signed-in Strava account.

- [Owned activity export from Garmin and Strava feeds](activity-feed-export.md)
  — proposed; implementation has not started.

## Completed plans

Once a plan is implemented or abandoned, update the maintained architecture or
focused design note with the resulting runtime behavior, then delete the plan
from the tree with its closure ledger intact in that final version. Add one line
below linking the GitHub permalink of that final version: name the parent of the
deleting commit, never the deleting commit itself, and never rebase that parent
before it is on the pushed `main`, or every permalink to it breaks. Carry anything it
left open to the [follow-up ledger](follow-ups.md). Plans are decision and
execution records, never the source of truth for shipped code.

Historical weather records are consolidated in the
[weather closure ledger](../weather.md#audit-closure-ledger).

- [Shared two-way sync for favorites and ignored climbers, 2026-12-11](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/climber-lists-sync.md)
  — One device-local switch for both [climber lists](../climber-lists.md), with
  three-way merges and conflict review. See [remaining checks](follow-ups.md#climber-list-sync).
- [Coordinate search on the peak map, 2026-11-27](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/coordinate-search.md)
  — Shipped as [Go to coordinates](../map-layers.md#go-to-coordinates-on-peak-pages).
  Includes the design review and [remaining work](follow-ups.md#coordinate-search).
- [Serving exact USGS slope tiles from our map server, 2026-12-24](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/usgs-slope-server.md)
  — **Archived — Deferred, never deployed.** Local AWS shading became the
  default. See [when to revisit](follow-ups.md#usgs-slope-shading).
- [Faster slope shading from elevation tiles, 2026-12-21](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/local-slope-shading.md)
  — **Archived — Superseded.** Neither elevation source met the 5° limit.
  AWS shading later shipped with [its measured differences](../map-layers.md#slope-accuracy).
- [Codebase size and redundancy reduction, 2026-11-13](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/codebase-reduction-2026-11-13.md)
  — All phases implemented or declined with reasons. The Phase 5 prose cuts
  [await owner review](follow-ups.md#owner-decision).
- [Bugs, performance, engineering and UX audit, 2026-11-11](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/codebase-audit-2026-11-11.md)
  — 18 findings. F1, F2, F6b and F18 still need browser measurements. See
  [remaining checks](follow-ups.md#november-11-codebase-audit).
- [Release pipeline reliability and turnaround, 2026-11-09](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/release-pipeline-reliability.md)
  — Exact package promotion, parallel browser checks and the Chrome metadata
  checkpoint, now in the [release guide](../releasing.md). The 4.2.1 release
  passed the checkpoint live. See [unexplained failures](follow-ups.md#release-verification).
- [Wildfire map overlay, 2026-10-24](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/wildfire-map-overlay.md)
  — [US wildfires](../map-layers.md#wildfires) shipped. Canadian locations
  [remain blocked](follow-ups.md#wildfires).
- [Default image service and Imgur uploads, 2026-12-28](https://github.com/wilmtang/better-peakbagger/blob/4852455cddce549f9880cd4b7a2438a72c4558c0/docs/plans/imgur-media-hosting.md)
  — **Archived — No longer pursued.** We found no working registration path
  for new Client IDs. Imgur's terms also leave permission for a reusable
  report photo library unclear. [ImgBB uploads](../photo-topo-editor.md) remain unchanged.
- [Live USGS slope timing and reuse audit, 2026-12-24](https://github.com/wilmtang/better-peakbagger/blob/cc75842098ee7005edbef8ea0820aca52616d956/docs/plans/usgs-live-latency.md)
  — added a [repeatable trace](../map-layers.md#usgs-slope-timing). Retained
  single exports and recorded [remaining provider checks](follow-ups.md#usgs-slope-shading).
- [Faster USGS slope shading, 2026-12-24](https://github.com/wilmtang/better-peakbagger/blob/e1a9dfe12b46571f5ea5484f730acc6170d6380c/docs/plans/usgs-slope-performance.md)
  — Leaflet reached 90% coverage about 215 ms earlier in replay with matching
  pixels and request counts. See [remaining checks](follow-ups.md#usgs-slope-shading).
- [Second codebase audit and follow-up review, 2026-12-12](https://github.com/wilmtang/better-peakbagger/blob/d97b0bb2a21ee73caa6b02ca2dfc994728c728d9/docs/plans/codebase-audit-follow-up-2026-12-12.md)
  — Closed the remaining December 1 verifier cases. Covers backup consent,
  map handoffs, Garmin capacity, weather, terrain storage, dark navigation,
  browser recovery tests and [remaining checks](follow-ups.md#december-12-codebase-audit).
- [Codebase audit and remediation, 2026-12-12](https://github.com/wilmtang/better-peakbagger/blob/518be4135532c47bd45df666b1aad3e91ea52a39/docs/plans/codebase-audit-2026-12-12.md)
  — Draft recovery, owner-list cleanup, capture, Garmin intake, photo backup
  and selection, map coverage, text reads, settings files and theme startup.
  Includes peer review outcomes and [remaining checks](follow-ups.md#december-12-codebase-audit).
- [Standalone map release checks, 2026-12-11](https://github.com/wilmtang/better-peakbagger/blob/8e0170283049c786ddd4316d601f7c02815f64f4/docs/plans/standalone-map-release-checks-2026-12-11.md)
  — Search composition and aliases, short-window recovery, focus, optional
  BC access, browser zoom and tab history. Distinguishes installed add-on
  checks from the cached HTTPS fixture and remaining device checks.
- [Standalone map audit, 2026-12-11](https://github.com/wilmtang/better-peakbagger/blob/c80f1b7ea3dc0e101b6cea86b70e8377a2ca3ec8/docs/plans/standalone-map-audit-2026-12-11.md)
  — Location callbacks, graphics recovery, compact keyboard search, basemap
  preferences and public-land rate limits. Includes the code review findings
  and browser verification gaps.
- [Standalone map audit, 2026-11-30](https://github.com/wilmtang/better-peakbagger/blob/30b0c99115a3e8fe8ea9c7a32f6266f0a753f7f8/docs/plans/standalone-map-audit-2026-11-30.md)
  — UX, UI and engineering fixes after outdoor place search: live-dot carry
  and expiry, search ranking and classification, focus handoff, touch targets,
  tab-switch readouts and the extracted live supplement.
- [Standalone peak map and parity audit](https://github.com/wilmtang/better-peakbagger/blob/335bf720af24fc9c39574c2551f4d0e3d5edcf08/docs/plans/standalone-peak-map.md)
  — one WebGL 2 renderer, Svelte controls and planning cards. Includes the
  design mocks, rendered evidence and the parity closure ledger.
- [CI: Linux by default, macOS only for hardware WebGL](https://github.com/wilmtang/better-peakbagger/blob/86c975a09f884e3726a726e05dc248048f589240/docs/plans/ci-macos-gpu-only.md)
  — follow-ups closed: `83cef8b0` / `c7347111` fixed CodeQL `#119` pipe escaping
  in `scripts/probe-chrome-extension-load.mts`, and `f599ca20` fixed Linux
  backup action widths (`src/ascent/ascent-backup.css`,
  `src/profile/profile-backup.css`) and offloaded `backup-layout` to
  `ubuntu-24.04` (`16/16` local backup cases; `main` `Test` run `44266845670`
  `35/35` at `65783d5e`).
- [CI verifier flakiness remediation](https://github.com/wilmtang/better-peakbagger/blob/893853927c3a02c58600de32add1aa7e50196e6f/docs/plans/ci-verifier-flakiness.md)
  — follow-up closed: `f682bf54` fixed synthetic/unlaid-out `hashchange`
  handling in `src/ui/section-nav.ts`, finishing Phases 1–3 alongside
  `2effc2b7`, `bfb83e1b`, and `f95a4c63` (`main` `Test` run `44266845670`
  `35/35` at `65783d5e`).

### Completed experiments

- [Garmin key expiry](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/experiments/garmin-key-expiry.md)
  — a rejected key is detectable, but an expired one was never tested.
- [Garmin upload ordering](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/experiments/garmin-upload-ordering.md)
  — upload-date sorting was not established. See [the inbox guide](../garmin-inbox.md).
- [WXT and Vite build evaluation](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/experiments/wxt-evaluation.md)
  — production later dropped WXT and calls Vite directly.
- [FCC tooling pointer](https://github.com/wilmtang/better-peakbagger/blob/283f170ca899462448f67d2cd47d733cb25230e2/docs/plans/experiments/fcc-browser-coverage/README.md)
  — the tooling lives in the [server repository](../server-repository.md).

### Archived records

The former archive directory was removed after commit
`9bcb42a3e0572218f7fe244eeaacf6197fab54f1`; browse it whole at
[that commit](https://github.com/wilmtang/better-peakbagger/tree/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive).
Each record is a point-in-time note: its code paths, line references and file
names may be stale.

- [External API rate-limit feedback audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/2026-10-11-external-api-rate-limit-audit.md)
- [OSM terrain policy and recovery](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/2026-10-24-osm-terrain-policy.md) — follow-up closed: the 2D gap (`41px` against `40px`) and Firefox Sentinel trigger no longer reproduce; `verify -- terrain chrome` and `firefox` pass on Metal.
- [Drape resolution on tilt, and verifying on the real GPU](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/3d-drape-resolution-and-gpu-verification.md)
- [3D map audit — findings and fix plan (2026-07-21)](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/3d-map-audit-2026-07-21.md)
- [3D map audit and zoom-flicker remediation — October 22, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/3d-map-audit-2026-10-22.md) — follow-up closed: `verify -- terrain lod` passes with `maplibre-gl` `6.17.0` within the unchanged `120ms` budget (`4/4` tilt criteria, worst `45ms` per tile on headless Metal; `20/20` fixed-angle zoom cases).
- [3D map: the layer drape usually fails to load](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/3d-map-basemap-drape-cors.md)
- [Plan: stop the 3D map blinking when you tilt it](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/3d-tilt-detail-blink.md)
- [Vector basemaps for the 3D terrain view](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/3d-vector-basemap-investigation.md)
- [Better Peakbagger — 5-feature implementation plan](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/5-feature%20implementation%20plan.md)
- [Bug audit remediation — 2026-10-14](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/bug-audit-remediation-2026-10-14.md)
- [Chrome capture validation — 2026-09-29](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/capture-chrome-validation-2026-09-29.md)
- [Capture trip recovery audit remediation](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/capture-trip-recovery-2026-10-17.md)
- [Capture trust and recovery audit remediation](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/capture-trust-recovery-audit-2026-10-17.md)
- [Peak and ascent card reuse audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/card-reuse-audit-2026-10-24.md)
- [Dependency verification latency — 2026-10-25](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ci-latency-2026-10-25.md) — follow-up closed: `f599ca20` fixed Linux backup action widths and offloaded `backup-layout` (`Backup layout (chrome)` and `Backup layout (firefox)`) to `ubuntu-24.04` (`main` `Test` run `44266845670` `35/35` at `65783d5e`).
- [CI, UX, and maintainability audit — 2026-10-03](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ci-ux-maintainability-audit-2026-10-03.md)
- [CI, UI, and maintainability follow-up — 2026-10-10](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ci-ux-maintainability-audit-2026-10-10.md)
- [Climber hover card](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/climber-hover-card.md)
- [Climber interaction and layout re-audit — 2026-10-14](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/climber-layout-reaudit-2026-10-14.md)
- [Climber membership delivery ledger — 2026-10-04](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/climber-membership-2026-10-04.md)
- [Code-removal audit — 2026-10-09](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/code-removal-audit-2026-10-09.md)
- [Code and UX audit — 2026-10-09](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/code-ux-audit-2026-10-09.md)
- [Codebase audit — 2026-07-19](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-07-19.md)
- [Codebase audit — 2026-07-22 follow-up](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-07-22-followup.md)
- [Codebase audit — 2026-07-22](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-07-22.md)
- [Codebase audit — 2026-07-23 (ascent sync UX round)](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-07-23.md)
- [Codebase audit — 2026-07-26 (privacy, transactions, lifecycle, and recovery)](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-07-26.md)
- [Codebase audit — 2026-07-30](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-07-30.md)
- [Codebase audit — 2026-08-08](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-08-08.md)
- [Code, performance, and UX audit — 2026-08-12](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-08-12.md)
- [Code, performance, and UX audit — 2026-08-19](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-08-19.md)
- [Code, performance, and UX audit plan — 2026-08-29](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-08-29.md)
- [Codebase audit — 2026-09-13](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-09-13.md)
- [Codebase audit — 2026-09-25](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-09-25.md)
- [Repository bugs, engineering, and UX audit — 2026-10-12](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-12.md)
- [Repository bugs, engineering, and UX audit — 2026-10-19](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-19.md)
- [Repository audit and remediation — 2026-10-21](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-21.md)
- [Repository bugs, performance, engineering, and UX audit — October 22 follow-up](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-22-followup.md)
- [Codebase Audit & Remediation Plan — 2026-10-22](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-22.md)
- [Repository audit and remediation — October 24, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-24.md)
- [Code, performance, engineering and UX audit — October 27, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-27.md) — follow-ups closed: `7719f08d` (custom-overlay reorder waits for deep-link scroll), `70738f63` (`-no-remote` across all 13 Selenium Firefox verifiers, pinned in `test/project/verification-launch.test.mts`), recorded editor zoom-fit and hover-help failures no longer reproduce in hidden Chrome `156` and Firefox `159`, and upstream removed vulnerable `deepmerge` from the `addons-linter` / `web-ext` chain (`npm audit --omit=dev` is zero).
- [Code, performance, engineering and UX re-audit — October 28, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-2026-10-28.md)
- [Codebase audit remediation — 2026-07-31](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-remediation-2026-07-31.md)
- [Codebase audit remediation — 2026-08-01](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-remediation-2026-08-01.md)
- [Codebase audit remediation — 2026-08-03](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/codebase-audit-remediation-2026-08-03.md)
- [Cross-browser extension verification: execution plan](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/cross-browser-verification.md)
- [Private custom-layer relay — October 26, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/custom-layer-private-relay-2026-10-26.md) — follow-up closed: Firefox custom-overlay GeoJSON stuck on `"Loading"` no longer reproduces in hidden Firefox `159`.
- [Custom layer Options and backup audit](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/custom-layer-settings-audit-2026-10-25.md)
- [Custom map overlays: direct raster and vector sources](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/custom-map-overlays-2026-10-25.md)
- [Dependabot auto-merge investigation — 2026-10-25](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/dependabot-auto-merge-2026-10-25.md)
- [Dependabot auto-merge audit — 2026-08-02](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/dependabot-auto-merge-audit-2026-08-02.md)
- [Dependabot integration and recurrence investigation — 2026-09-08](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/dependabot-integration-2026-09-08.md)
- [Dependabot integration and 3.8 release preparation — 2026-09-29](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/dependabot-integration-2026-09-29.md)
- [Dependency integration — 2026-10-17](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/dependabot-integration-2026-10-17.md)
- [esbuild + ES-module migration — plan & progress](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/esbuild-migration-plan.md)
- [Favorite climbers](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/favorite-climbers.md)
- [Firefox Android 3.8 validation — 2026-09-30](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/firefox-android-validation-2026-09-30.md)
- [Full profile backup: design](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/full-profile-backup.md)
- [Garmin inbox implementation audit — October 23, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/garmin-inbox-audit.md)
- [Garmin Personal API and automatic draft inbox](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/garmin-personal-api-draft-inbox.md)
- [Garmin/Strava capture reliability, performance, and UX audit — 2026-09-03](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/garmin-strava-capture-audit-2026-09-03.md)
- [GitHub ascent backup: implementation record](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/github-ascent-backup-plan.md)
- [Fix plan: profile backup "repository changed" conflict from HTTP-cached ref reads](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/github-ref-cache-conflict-fix.md)
- [GitHub sync controls audit — 2026-10-04](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/github-sync-controls-2026-10-04.md)
- [Suspect GPX segments: cause analysis and remedy plan](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/gpx-suspect-segments.md)
- [Plan: Process an uploaded GPX on the ascent form](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/gpx-upload-processing.md)
- [Climber lists and report visibility — UX specification](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ignored-climbers-ux.md)
- [Ignored climbers and report filtering](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ignored-climbers.md)
- [ImgBB photo editor: implementation record](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/imgbb-photo-editor.md)
- [Instagram embed display audit — October 26, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/instagram-embed-audit-2026-10-26.md)
- [Instagram embeds and trip-report script protection](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/instagram-embeds-and-report-security-2026-10-25.md)
- [Mainline and dependency integration — 2026-10-03](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/mainline-dependency-integration-2026-10-03.md)
- [Map code audit, 2026-11-08](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/map-audit-2026-11-08.md)
- [Shared map Layers menu and overlays](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/map-layers-and-overlays-2026-10-21.md)
- [Shared map overlays audit — October 21, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/map-overlays-audit-2026-10-21.md)
- [MapLibre GL JS 6 migration plan](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/maplibre-6-migration.md)
- [Maptoolkit basemap integration — October 31](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/maptoolkit-basemap-2026-10-31.md)
- [Maptoolkit branch audit — November 6](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/maptoolkit-branch-audit-2026-11-06.md)
- [Maptoolkit performance and picker audit — October 31](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/maptoolkit-performance-audit-2026-10-31.md)
- [Modern stack adoption evidence — through November 6, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/modern-stack-adoption-evidence-2026-11-06.md)
- [Native Peakbagger table widths — 2026-10-25](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/native-table-width-audit-2026-10-25.md)
- [New features and UI audit — 2026-10-10](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/new-features-ui-audit-2026-10-10.md) — follow-ups closed: `e9a0b694` (climber-hover late-content replacement focus; `8/8` passes after fix) and `f7a172e8` (`verifyDisappearingRowReplacementFocus` in `scripts/verify-climber-transitions.mts` passes in Chrome `158.0.8127.18` and Firefox `159.0`).
- [onX export reliability](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/onx-export-reliability-2026-10-27.md) — follow-up closed: the intermittent climber-hover late-content timeout reproduced here was fixed in `e9a0b694` (`8/8` passes after fix).
- [Options page sidebar navigation — investigation and execution plan](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/options-sidebar.md)
- [Comparing the pan-end zoom jolt](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/pan-jolt-comparison.md)
- [Panel button audit — October 23, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/panel-button-audit.md)
- [Peak column regression audit — 2026-10-22](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/peak-column-regression-audit-2026-10-22.md)
- [Peak-page presentation follow-up — 2026-10-12](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/peak-page-presentation-2026-10-12.md)
- [Peakbagger GPX Ascent Logger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/peakbagger-gpx-ascent-detection-research.md)
- [Polish audit — 2026-07-24 (feedback, dark mode, and shared-idiom round)](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/polish-audit-2026-07-24.md)
- [Profile backup "Peakbagger returned HTTP 200" failures — root cause and fix plan](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/profile-backup-gpx-endpoint.md)
- [Release hardening — 2026-09-30](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/release-hardening-2026-09-30.md)
- [Release verification reliability](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/release-verification-reliability-2026-10-08.md)
- [Report image captions](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/report-image-captions.md)
- [Report image display size](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/report-image-display-size.md)
- [Report protection remediation](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/report-protection-remediation-2026-11-07.md)
- [Repository layout-stability audit — 2026-10-12](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/repository-layout-stability-2026-10-12.md)
- [Connected-service disconnect audit — October 31](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/service-disconnect-audit-2026-10-31.md) — follow-up closed: `69c7a321` aligned `verify -- chrome` and `-- firefox` with `132303e1` keeping the Garmin section available for Disconnect; both browsers pass.
- [Settings and favorites transfer: completed implementation record](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/settings-export-import-github-backup.md)
- [Settings hierarchy audit — October 25, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/settings-hierarchy-audit-2026-10-25.md)
- [Settings portability remediation](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/settings-portability-remediation.md)
- [Signed-out Peakbagger users: feature gates and remediation plan](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/signed-out-peakbagger-audit-2026-10-23.md)
- [SNOTEL map camera audit — 2026-10-22](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/snotel-map-camera-audit-2026-10-22.md)
- [SNOTEL timeout and recovery UX audit — October 20, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/snotel-timeout-ux-audit-2026-10-20.md)
- [Summit Cloud Cover audit (November 8, 2026)](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/summit-cloud-audit-2026-11-08.md)
- [Sun position code, performance, and UX audit — 2026-08-25](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/sun-position-audit-2026-08-25.md)
- [Sun position calculator execution plan](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/sun-position-calculator.md)
- [Trip Info audit remediation](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/trip-info-audit-remediation-2026-10-17.md)
- [Trip-report color conversion: CSSOM canonicalization or raw tokens](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/trip-report-color-conversion-spike.md)
- [Better Peakbagger — trip-report drafts manager](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/trip-report-drafts-manager.md)
- [UI state audit remediation — 2026-10-06](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ui-state-audit-2026-10-06.md)
- [UX audit — October 22, 2026](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ux-audit-2026-10-22.md)
- [UX and engineering audit follow-up — 2026-08-08](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ux-engineering-audit-2026-08-08.md)
- [2D vector map audit remediation — October 31](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/vector-map-audit-2026-10-31.md)
- [2D vector zoom audit — November 1](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/vector-zoom-audit-2026-11-01.md)
