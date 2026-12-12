# Standalone map audit, 2026-12-11

Scope started at `2d92c781`. Independent reviewers examined the map UI and
runtime before remediation and reviewed the resulting changes. Each confirmed
finding below has a regression check. The retained behavior is described in
[Map overlays](../map-layers.md#standalone-peak-map).

## Fixed and verified

| Area | Change and evidence | Commits |
| --- | --- | --- |
| Location | The first denied permission result invalidates an outstanding fix. A details-only search choice also cancels pending location work. A passive denial leaves focus alone. Tests delivered stale callbacks after both actions. | `b3033615` |
| Graphics | Loading and retry preserve the action position, including the original error's space. The old desktop layout moved Load map by 190 px. Search retains focus through context loss. Tests held rendering, retried by keyboard and forced WebGL loss. | `45b85472` |
| Search | The open search panel covers the inert point readout. Arrow keys reveal the active title within both scrollers. Compact search keeps the canvas extent, and selecting a result reveals its heading. Tests exercised Enter, Back and Escape. The old 390 × 230 layout clipped the input and result, and a first revision grew the hidden map from 140 to 164 px. | `18f4f38c`, `33a94c36`, `d52cffdf`, `6e45a74a` |
| Online retry | A 429 whose deadline already elapsed now offers retry. A controlled clock reproduced the stuck pending state, and the retry completed. Superseded requests still contribute shared deadlines. | `b2837ca7` |
| Basemap preference | Only successful user picks and their retries can write a native layer preference. Tests changed storage before a simulated restore, delayed one write across two picks, and reselected an unpaintable source after 429 and 503 responses. Restoring and failed picks preserve the newer setting. | `b1e20b2b`, `127d4712`, `6762e15b` |
| Land overlays and inspection | A partial layer keeps provider deadlines through graphics recovery. Point inspection consults current deadlines, including after tab visibility changes. The old renderer sent 18 extra tile requests and a resumed read sent a second parcel query. Tests checked request counts and Service busy. US and Alberta query limits are independent. | `c0f7b938`, `1308f77e`, `ec7ee33b` |

### Verification

- All 2,391 Node tests passed outside the macOS sandbox, including the two
  file-watcher tests that hit EMFILE in the initial sandboxed run.
  TypeScript, Svelte, ESLint, build and web-ext lint passed with the existing
  web-ext warning allowance. The TypeScript policy passed on each staged unit.
- Both standalone suites ran in hidden Chrome for Testing 159.0.8154.6 and
  Firefox 159.0. Each browser passed 14 standard and 34 GPU cases. Hardware
  WebGL reported Apple M3 Pro via ANGLE Metal in Chrome and
  “Apple M1, or similar” in Firefox. Screenshots and layout
  assertions covered light and dark states at 1280 × 800, 390 × 790,
  390 × 360 and 390 × 230. Additional checks used doubled root text at
  390 × 315 and 390 × 790.
- The shared inspection module passed 20 in-page cases across both engines
  at 1000 × 760. The shared menu and legend passed 16 cases at 1280 × 900 and
  375 × 900 across themes and text sizes. The bundled Leaflet integration
  passed in both browsers.
- The real unpacked extension passed `npm run verify -- chrome` after the shared
  inspection change. That hidden run used a 1000 × 760 default viewport and
  checked the standalone page's worker and settings scope. The final standalone
  browser runs exercised the later map-page changes.

## Intentionally not changed

- The packaged online place endpoint remains empty. No provider activation,
  consent, manifest permission, or data-retention changes were required.
  BC's optional image permission still grants no parcel queries.
- The native-layer allowlist and the settings worker's serialized write queue
  remain authoritative. A renderer may restore its own imagery.
- Ordinary point dismissal already updates the mounted UI synchronously.
  Review found no evidence for a separate dismissal workaround.

## Changed but not fully proven

- Map fixtures used controlled provider responses, synthetic location inputs
  and extension API stubs. They simulated persisted page transitions and tab
  visibility. Verify an actual standalone tab restore and live provider
  behavior before release. The unpacked run's cache check was separate.
- The hidden runs establish DOM focus and rendered layout. Native permission
  prompts, foreground window focus, real zoom, IME, screen readers and physical
  touch remain [release checks](follow-ups.md#release-checks). Firefox used
  the shipped bundles in fixtures. Only Chrome loaded the unpacked extension.
