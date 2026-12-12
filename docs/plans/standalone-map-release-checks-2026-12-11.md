# Standalone map release checks, 2026-12-11

This follow-up covers the open browser checks from the
[December map audit](https://github.com/wilmtang/better-peakbagger/blob/c80f1b7ea3dc0e101b6cea86b70e8377a2ca3ec8/docs/plans/standalone-map-audit-2026-12-11.md#changed-but-not-fully-proven).
The baseline was `376526e7`. The checks ran headlessly with disposable
profiles on Apple M3 Pro hardware using ANGLE Metal. All location inputs
were synthetic.

## Fixed and verified

- **Place search.** Before `5ad21dda`, composing 珠穆朗玛峰 announced a miss
  before commit. Replacing a selection kept the old active descendant.
  Chrome's input protocol and accessibility tree confirmed the corrected
  transition from no active option to Mount Everest and back to no active
  option while composing Tahoma. Both engines exercised the same sequence
  with DOM events. In `3693e5d0` a held alias read stays in the loading state
  for an empty name search. Canonical matches remain usable immediately.
  A failed read returns to canonical search and reopening retries the aliases.
- **Compact map.** The old picker intercepted a click at the center of Retry
  map at 390 × 230. With larger text it also obscured the error message.
  `dc7978ee` reserves space for recovery, lets short workspaces scroll and
  sizes the search sheet to fit the text. Regression checks cover hit testing,
  message clearance, pending geometry, duplicate activation and focus after
  success. The reviewer found two more reproducible failures during this
  change. The inspector focused a hidden heading and the enlarged search
  sheet clipped a selected title. The revised tests cover inspection,
  direct summit selection, search, Back and Escape at 390 CSS pixels wide
  and heights of 230, 360, 390 and 420 pixels, including 24px root text.
- **Public lands.** In `b20d9bd2` the standalone recovery control has a minimum
  44 × 44 CSS pixel target. The previous Allow target measured 38 × 16.
  A new request clears the previous denial. Layer updates cannot overwrite
  the pending prompt. The action retires on success and returns focus to
  the layer disclosure only if the button still had focus. The reviewer
  traced two additional failures to opacity changes during a prompt. Tests
  reproduced both. Granting at 0% now leaves the layer idle until opacity
  increases again, preserving the user's focus on the slider. Controlled
  permission and worker replies cover denial, retry and successful loading
  at 1280 × 875 and 390 × 790 with enlarged text.
- **Review and tests.** An independent subagent reviewed the fixes, including
  the subsequent corrections. No outstanding code finding remained in that
  review. All 2,391 Node tests, type checking, lint, and the TypeScript
  policy passed. The two standalone browser suites passed 100 cases across
  Chrome for Testing 159 and Firefox 159, including the WebGL checks.
  Fixture viewports included 1280 × 800, 1280 × 875, 390 × 790 and
  390 × 230.

## Intentionally not changed

- Location still requires a user action. The BC host permission is optional
  and grants access to map imagery. This work changes no layer definitions,
  subtypes, inspection queries, provider endpoints, settings or permissions.
  The packaged online place search endpoint remains empty.
- The store dashboard, publication settings and personal browser profiles
  were left untouched. The standalone location disclosure is in
  [the privacy policy](../../PRIVACY.md#standalone-peak-map).

## Changed but not fully proven

- **Installed extensions.** Firefox 162 at 900 × 775 exercised BC access
  through the native add-on notification handlers. The browser recorded
  no BC requests before permission or after denial, then nine successful
  PNG responses after approval. The focused disclosure and loaded layer
  were visible. Firefox's location prompt was also handled both ways.
  Chrome 159 declined location in headless mode and accepted an explicit
  protocol grant. Its optional BC host prompt stayed pending. Both fixture
  engines exercised grant and denial with controlled replies.
- **History.** Back preserved a newer Satellite choice from a second tab
  in both installed extensions. Both extension pages reloaded. Chrome
  reported an ineligible URL scheme. A separate Chrome HTTPS fixture
  using the built page, local imagery and simulated shared storage restored
  the original canvas with trusted persisted page events, resumed tile
  requests, zoomed and opened a point inspection without overwriting the
  other tab's setting. A cached extension-origin restoration remains unproven.
- **Human interaction.** Both installed browsers exercised full page zoom
  from 1280 × 875 to 640 × 437 in Chrome and 640 × 438 in Firefox. Chrome
  also exercised emulated touch selection and Back. Protocol-driven IME
  composition and accessibility tree inspection cannot establish physical
  IME candidate handling or spoken output. Visible prompts, native focus and
  placement, physical touch, and a screen reader remain manual checks.
- **Providers.** A single public sample for each of the three Esri rasters,
  OpenTopoMap, Maptoolkit's hiking style, Mapterhorn elevation and BC land
  imagery returned HTTP 200 with expected content. These samples do not
  establish all service coverage, continued availability or authenticated
  Peakbagger behavior. The masked fixtures use local tiles and controlled
  extension APIs. No real location, signed-in account or store submission
  was used.
