# Standalone map audit, 2026-11-30

A UX, UI, code and engineering audit of the standalone peak map
(`src/maps/standalone/`) after the outdoor place search landed (`e2b50a93`).
Sources: a hidden-browser visual pass, an audit subagent and two review
subagents over the fixes. All work is committed on `main`; the place-search
service changes are in the separate local `~/Dev/map-server` repository.

Verification used hidden Chrome for Testing 159 on Apple Metal and Firefox 159,
headless, at 1280×800 and 390×790 (light and dark), with 200% text where the
existing cases cover it. `npm run verify -- standalone-map` (21 cases per
engine), the standalone DOM-tier suite, the map-layer-inspection browser tests,
`npm test` (2266 tests), typecheck and lint passed.

## Closure ledger

| Category | Items |
| --- | --- |
| Fixed and verified | List-selected summits keep their ring and label below the dot threshold. Canonical-name prefixes rank above alias-only prefixes, with elevation breaking ties, in the extension and the place-search service. No-match, offline-type and start-card copy. Live-only dots carry across pans, expire after ten minutes, on zoom-out and on a verification reply, and an expired reply is fetched again for its own view. The post-cooldown live recheck runs once per view and survives a briefly busy map. Numeric names (`Peak 13,762`, `Peak 13762`) read as names while grid references and several long numbers stay on-device. Canonical summit search answers before aliases load; a failed alias read retries. Focus handoff from Zoom to peaks and Retry peaks; Escape closes Overlays; startup no longer takes focus the user moved. 44 px touch targets for peak dots. One coordinate format. The point readout survives tab switches and resumes its unfinished reads. Tilted summit-scale views list peaks. An off-screen place is recentred before inspection. Typed `ServiceBusyError`, schema-owned opacity clamp, shared breakpoint and starting-basemap helpers, rAF-throttled compass, a typed focus-target registry, and the live supplement extracted to `peak-map-live.ts`. Each behavior fix has a Node or hidden-browser regression that failed without it, except where noted below. |
| Intentionally not changed | The 400-dot cap and alphabetical list order. Shared Peakbagger-page search markers (`data-bpb-search-trigger`, `data-place-search-panel`) stay for the native maps. The weather card keeps its own `lat, lon` subtitle, pinned by its test. Server prefix candidates keep FTS rowid order instead of an `ORDER BY` that would sort every match of a common prefix; a test pins that preferred names survive the cap. |
| Changed but not fully proven | The steep-tilt regional state did not reproduce at 1280×800 or 2560×1440 near Rainier; the clamp rules it out by construction and is unit tested. A full hidden Firefox run twice timed out waiting for the post-cooldown recheck; isolated and CPU-loaded reruns passed, the recheck now retries a busy map, and that wait allows 30 s. Timer throttling is suspected, not proven. The alias index build (22–34 ms in Node) was not re-measured in a browser. Native IME, screen readers, real touch hardware and the live Peakbagger endpoint were not exercised. The refactor commit `29bfad8a` also began clearing the cooldown recheck on a successful reply, which its message called unchanged behavior. |
