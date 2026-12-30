# Development guide

Better Peakbagger is a Manifest V3 extension whose `src/` is written as **ES
modules** and bundled with **Vite** into `dist/`. `dist/` is the extension:
it is what you load in a browser, what the release packagers zip, and what the
real-extension checks exercise. You never load the repo root directly.

If you worked on this project before the build step existed: the old model was
"build-free"—the browser loaded raw files from `src/` and extension modules
found each other through `globalThis.BPB*`. That is gone. Modules now use ES
imports. Third-party browser builds still expose their documented globals, and
the provider adapter has one deliberate cross-world API described below; no
Better Peakbagger module uses a global as an internal dependency.

## Prerequisites

- Node.js 24 or newer (CI uses Node.js 24) and npm. Node strips erasable
  TypeScript from authored `.ts`/`.mts` tooling and tests; type checking remains
  a separate required command.
- `npm ci` to install the exact dependency graph in `package-lock.json`
  (Vite, runtime vendor packages, Playwright, Selenium, and web-ext).
  Its `prepare` step also points this clone's `core.hooksPath` at `.githooks`,
  which makes `.githooks/pre-commit` scan staged contents and paths and
  `.githooks/commit-msg` scan the proposed message through
  `scripts/privacy-guard.mts`. Salted hashes cover personal identifiers and
  complete private hostnames/IPs, including compound resource names; common
  hostname words and individual IP octets are not banned. Never commit the
  plaintext identifiers as test cases. This is the one check whose absence is
  invisible until something has already been committed. If you already set
  `core.hooksPath` yourself the install leaves it alone and says so; enable the
  scan by hand with `git config core.hooksPath .githooks`.
  The pre-commit hook also enforces the TypeScript creation/modification rule
  below, after the privacy scan.
- For Chrome verification: `npx playwright install chromium` (Chrome for
  Testing — stable Chrome refuses `--load-extension`).
- On macOS, run browser checks outside Codex's Seatbelt sandbox through its
  approved execution path. Headless Firefox and Chrome still register with
  macOS and can abort during a sandboxed launch, causing a visible crash
  dialog. The launch guards check the effective sandbox even when the
  environment omits `CODEX_SANDBOX`. Keep browsers hidden, isolate test
  profiles, and leave macOS crash reporting enabled.
- For Firefox verification: Firefox Stable and `geckodriver` on `PATH`.
  `npx playwright install firefox` additionally installs the isolated Firefox
  build used by the GPU terrain check. On macOS this check selects ANGLE Metal
  and verifies the unsanitized hardware renderer before loading terrain; native
  OpenGL on hosted virtual Macs can stall past the production startup deadline.
- OpenSSL. Every browser fixture server — both extension verifiers, both
  terrain verifiers, and `showcase:render` — creates a one-day self-signed
  certificate in a disposable directory and deletes it in teardown, so the local
  fixture is served over HTTPS on a real Peakbagger hostname. That is required
  by the product, not a formality: `src/peakbagger/peakbagger-request.ts`
  refuses any other origin.

## TypeScript creation and modification policy

Use `.ts` for browser modules and `.mts` for Node ESM scripts, tests and
configuration. This covers authored fixtures, documentation probes and
store-asset tooling. HTML, CSS, JSON and prose keep their existing formats.
Generated bundles and reviewed upstream code retain their JavaScript formats
in the explicit roots listed by [the guard](../scripts/typescript-policy.mts).

Convert the actual implementation, update exact import extensions, build entry
aliases, scripts/workflows, source readers and test discovery, and preserve the
generated `.js` filenames consumed by the manifest and pages. New Node tests use
`.test.mts`; run converted scale tests explicitly until their owning runner is
updated. Do not add forwarding JavaScript stubs or disable checking. Runtime
conversion must also update the relevant source guards and watch coverage from
[the adoption plan](plans/modern-stack-adoption.md). The Units settings panel
and Summit Cloud controls ship as Svelte islands.

Svelte components (`.svelte`) and rune modules (`.svelte.ts`) compile through
[the shared Svelte settings](../scripts/svelte-build.mts) applied by Vite.
Every build uses runes mode and production client output. The component
injects its styles so each bundle keeps one output file. `npm run typecheck` runs
`svelte-check --tsconfig ./tsconfig.check.json` over the browser project, and
ESLint lints components and rune modules in the runtime roots with the
TypeScript rules, requiring `<script lang="ts">`. Mount a component beside
legacy DOM through [svelte-island.ts](../src/ui/svelte-island.ts), which owns
mount, prop updates and BFCache-aware disposal, and removes a half-mounted
component if its first update throws. ESLint forbids other runtime TypeScript
from importing components or rune modules. Svelte resolves to its server build
in Node and rune modules only run compiled, so test an island's owner through
its built bundle in the browser DOM tier, not unbundled imports. Scoped
style names hash the CSS, so builds are identical from any working directory,
and the runtime's development flag is pinned off. Test-only components live in `test/fixtures/svelte/`, with
`valid.check.json` and `invalid.check.json` as their explicitly selected checking
projects; [svelte-tooling.test.mts](../test/project/svelte-tooling.test.mts)
compiles, checks, lints and watches them, and
[svelte-island.dom.mts](../test/dom/svelte-island.dom.mts) mounts one in the
browser DOM tier.

Repository-wide runtime policy checks use
[test/helpers/runtime-sources.mts](../test/helpers/runtime-sources.mts), which
recursively discovers the build's `AUTHORED_SOURCE_ROOTS` rather than maintaining
another directory list. It includes JavaScript, TypeScript and Svelte source,
excludes declaration files and generated/vendor directories, and keeps test
fixtures outside production discovery. TypeScript syntax is erased alongside
raw text for policy matching; Svelte script blocks receive the same treatment
while template handlers remain visible in the raw scan. The actual policy
functions live in [source-policies.mts](../test/helpers/source-policies.mts),
shared by the repository checks and failing fixture tests. Reviewed settings
read counts and module-specific exceptions must be updated explicitly when an
owner changes.

`npm run typecheck` checks separate browser/Node projects without emitting files.
[typecheck-node.mts](../scripts/typecheck-node.mts) splits the Node project by
import closure: a script or test that imports extension source, or declares
`/// <reference lib="dom" />` (browser tests and callbacks), is checked with the
DOM library through `tsconfig.dom.check.json`; every other Node file is checked
without DOM globals.
[fixture-dom.mts](../test/helpers/fixture-dom.mts) and
[page-types.mts](../test/helpers/page-types.mts) type fixture pages as known
markup. jsdom is not a dependency: DOM behavior is tested in real browsers.
The current Chrome definitions include the cross-browser `browser` alias; do not
install conflicting global definitions or assume these types prove Firefox API
support. ESLint loads [its TypeScript config](../eslint.config.mts) through the
locked Jiti loader. TypeScript uses compiler name checking and TypeScript-aware
unused and shadow rules. The checking projects use separate config filenames
to keep compiler checks independent of build configuration discovery.

`npm run check:typescript-policy` examines every tracked path in the Git index,
including paths outside the staged diff. The pre-commit hook runs the guard after
privacy scanning. CI and release use `--committed` to inspect all of `HEAD`.
An unknown option or unavailable Git snapshot fails the check.

## Shared UI/UX skill

The repository includes [UI UX Pro Max](../.agents/skills/ui-ux-pro-max/SKILL.md)
for interface design, accessibility, interaction, and layout reviews. Codex and
Gemini CLI discover it in `.agents/skills/ui-ux-pro-max/`; Claude Code discovers
the same copy through `.claude/skills/ui-ux-pro-max`, a relative symlink. The
skill defers to the project rules in `AGENTS.md`.

It is available to Codex on the next turn. Start a fresh Claude Code or Gemini
CLI session if an existing session has not discovered it. Ask any agent to
"use ui-ux-pro-max to review the popup UX"; in Claude Code you can also invoke
`/ui-ux-pro-max`.

Its local search helper requires Python 3 and no third-party Python packages.
For example, from the repository root:

```bash
python3 .agents/skills/ui-ux-pro-max/scripts/search.py "keyboard focus modal" --domain ux
```

The upstream revision, license, and local adaptations are recorded in
[UPSTREAM.md](../.agents/skills/ui-ux-pro-max/UPSTREAM.md). Update the canonical
copy and preserve its Claude Code symlink rather than maintaining separate
versions for each agent.

### Updating the shared skill

The **Update UI/UX skill** GitHub Actions workflow checks upstream on the first
day of each month at 15:17 UTC and supports **Run workflow** for an immediate
check. It runs entirely on GitHub, without Codex or the maintainer's computer.
Verified skill updates are committed directly to `main`; no feature branch or
pull request is created.

`scripts/update-ui-ux-skill.mts` pins the upstream commit, verifies downloaded
blob hashes, and three-way merges `SKILL.md` with the installed upstream version
to retain project guidance. Changed local helpers, merge conflicts, license
changes, unsupported layouts, and divergent upstream history stop the run.
Only the canonical skill directory changes; the license and Claude symlink
remain intact. Before merging, the task validates the skill's data and runs an
example Python search. It verifies that every changed file belongs to the
canonical skill directory. A separate publishing job checks the patch scope,
regular file modes, unchanged project guidance, license and checked base before
committing. That job never executes downloaded helpers. Only its final SSH step
receives the dedicated repository deploy key stored as `SKILL_UPDATE_SSH_KEY`
in the `skill-updates` GitHub environment, which allows only the `main` branch.
The key is limited to this repository, and the `main` ruleset permits deploy
keys to bypass unrelated extension checks as authorized by the maintainer. A
separate `main history guard` still blocks deploy-key deletions and force
pushes. Keep future deploy keys subject to the check-bypass policy in mind. Automatic skill
commits include `[skip ci]`; conflicts and failed skill checks stop the run.
Updater and publisher regressions also run with `npm test`.

For a local preview, run `node scripts/update-ui-ux-skill.mts --check`; omit
`--check` to apply the proposed update in a clean skill working tree. Neither
command commits, pushes, or merges anything locally.

## Source and test layout

Runtime modules are grouped by the behavior they own. The directory is an
ownership boundary for maintainers; esbuild bundles may still import modules
from several directories when a shipped surface crosses those boundaries.

| Directory | Ownership |
| --- | --- |
| `src/ascent/` | Ascent form filling, filtering, snapshots, upload, and backup of saved ascents and TRs |
| `src/background/` | Extension service-worker coordination |
| `src/capture/` | Provider adapters, ownership checks, and pure capture analysis |
| `src/favorites/` | Climber-list schemas, shared favorite source, profile controls and conservative report adapters |
| `src/github/` | GitHub authentication, API transport, repository writes, and backup payloads |
| `src/gaia/` | Gaia's visible import adapter and optional-access fallback page |
| `src/onx/` | onX Backcountry import adapter and optional-access fallback page |
| `src/caltopo/` | CalTopo file-import adapter and optional-access fallback page |
| `src/alltrails/` | AllTrails custom-route upload adapter and optional-access fallback page |
| `src/gpx/` | Shared GPX parsing, saved-track validation, metrics, and ascent-page analysis |
| `src/maps/` | BigMap and Peak map coordinators, bridges, links, and peak markers |
| `src/peakbagger/` | Authenticated Peakbagger request and response policy |
| `src/profile/` | Full-profile backup parsing, pipeline, UI, and profile elevation/prominence unit conversion |
| `src/reports/` | Trip-report conversion, editing, and local drafts |
| `src/settings/` | Settings schema, storage, and the page-world bridge |
| `src/terrain/` | 3D lifecycle, renderer, camera, cache, tiles, and styling |
| `src/theme/` | Theme startup and the packaged dark stylesheet |

Tests mirror those names under `test/<domain>/`. Cross-cutting build, manifest,
release, and repository-policy tests live in `test/project/`; extension-page
tests live in `test/options/` and `test/popup/`; shared fixtures and helpers
remain under `test/fixtures/` and `test/helpers/`. Scale tests add one more
level, `test/scale/<domain>/`, so no executable test is loose in `test/`.

Put a new module in the directory that owns its behavior and place focused
coverage in the matching test directory. Do not add loose files directly under
`src/` or `test/`. A generic `shared/` directory is intentionally avoided:
reusable code still needs one domain owner, and cross-domain imports make that
dependency visible.

## Everyday workflow

For test-driven work, edit source and run the affected domain's tests; see
[local check discipline](#local-check-discipline). `npm test` creates a fresh
development build before the suite.

For interactive browser work, use one of the managed development commands:

```bash
npm run start -- firefox
npm run start -- chromium --chromium-binary "/path/to/chrome-for-testing"
```

Without additional profile flags, each command makes the initial `dist/` build,
launches web-ext with a temporary browser profile, watches the source tree,
and reloads the extension after every successful build generation. Stop the
command with Ctrl+C; the watchers, browser process, and Firefox temporary source
are then cleaned up.

To keep site logins and browser settings across development sessions, give each
browser a dedicated persistent development profile:

```bash
npm run start -- firefox \
  --firefox-profile "$HOME/.better-peakbagger-firefox-profile" \
  --profile-create-if-missing \
  --keep-profile-changes

npm run start -- chromium \
  --chromium-binary "/path/to/chrome-for-testing" \
  --chromium-profile "$HOME/.better-peakbagger-chromium-profile" \
  --profile-create-if-missing \
  --keep-profile-changes
```

Log into Peakbagger once in each profile; subsequent runs reuse its cookies.
Keep these profiles outside the repository because they contain login state.
Do not point either command at an everyday profile: web-ext changes Firefox
security-related preferences when keeping profile changes, and Chromium can
lock or damage a profile opened concurrently by another browser process. See
the [web-ext profile options](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#firefox-profile)
for the upstream behavior and Firefox warning.

The reload is transactional. Each generation builds every browser bundle,
notice, and runtime asset into its own staging tree, validates the complete
inventory there, then publishes the tree with a directory swap. The previous
`dist/` remains available until publication succeeds; a bundle, copy, notice,
or swap failure therefore leaves both the on-disk runtime and web-ext reload
token at the last complete generation. Startup and teardown remove only
identified abandoned staging trees. Fix the error and save again to retry.

Extension reload is not page reload. Content scripts already injected into an
open Peakbagger, Garmin, or Strava tab keep their old page instance, so refresh
that tab after the extension reloads. Reopening the popup or Preferences is
enough for those extension pages. The commands deliberately do not refresh
activity or ascent-editor tabs automatically, because that could discard page
state or interrupt a capture.

Do not run `watch`, `start`, or another build command concurrently in the
same worktree at the same time. The managed browser commands already own the
watcher, while one-off builds deliberately replace `dist/`; concurrent writers
can produce a transient mixed tree.

For a manually managed browser instead, run `npm run watch`, load `dist/` as an
unpacked extension, and reload it yourself after a rebuild:

- **Chrome/Edge/Brave:** open the browser's extensions page → enable Developer mode → *Load
  unpacked* → pick the `dist/` folder. Click the reload ↻ on the card after each
  rebuild.
- **Firefox:** load `dist/manifest.json` via
  `about:debugging` → *This Firefox* → *Load Temporary Add-on*.

Standalone `npm run watch` still writes the completed-build signal, but a
manually loaded browser does not subscribe to it; use the browser's extension
reload control, then refresh the target page. Watch mode recursively watches
every existing directory in `AUTHORED_SOURCE_ROOTS` (`src/`, `options/`,
`popup/`, `photos/` — derived from the top-level roots referenced by `ENTRIES`),
the copied asset directories (`icons/`, `terrain/`, `third_party/`), and copied
root files (`manifest.json`, `README.md`, `PRIVACY.md`, `LICENSE`,
`ACKNOWLEDGEMENTS.md`), with overlapping directory watches deduplicated.
Creating new nested subdirectories or files inside an already-watched root works
live without restarting. Restart any watcher after adding a new top-level source
or asset directory, creating a configured top-level directory that did not exist
when the watcher started, or changing entry or compiler configuration
(`scripts/build-config.mts`, `scripts/build.mts`, `scripts/vite-build.mts`, `tsconfig.check.json`,
`tsconfig.node.check.json`) or installed dependencies (`package.json`,
`package-lock.json`, `node_modules/`). A restart reloads the watch layout and
compiler settings together.

Do **not** load the repo root — `manifest.json` there names bundle files that
only exist under `dist/` after a build.

### Local check discipline

`npm run verify -- air-quality` checks the compact Conditions and Air Quality
surfaces in hidden Chrome and Firefox, including narrow layouts, real browser
zoom, keyboard inspection and refresh/error/retry geometry. It also runs the
[DOM-tier suite](../test/dom/air-quality-refresh.dom.mts) for DST refresh and
UTC viewport anchoring, which CI runs too. That suite uses native markup and
shipped CSS with stubbed time/provider responses, and supplements the
real-extension checks rather than proving native assistive technology or
window-focus behavior.

While iterating, build and run the affected domain:

```bash
npm run build && node --test --test-concurrency=3 "test/<domain>/*.test.m[jt]s"
npx eslint <changed source files>
```

Keep the glob quoted, and confirm the summary reports more than zero tests:
Node exits 0 when a glob matches nothing. Include `test/project` when changing
package scripts, workflows, docs or repository policy.

Before committing a completed unit, run the checks it needs, in this order:
`npm test`, `npm run typecheck`, `npm run lint`, then the verifiers for the
touched surface. Skip unrelated surfaces, but follow each touched surface's
Chrome and Firefox requirement. Run `npm run verify -- chrome` or `browsers`
after manifest, build-configuration, worker, execution-world or content-script
load changes. Run `npm run test:scale` when changing what it covers. Stage the
files before `npm run check:typescript-policy`, which reads the full index.

A pass stays valid until something it covers changes. After a failure, rerun
the failing check, then any earlier check that covers what the fix changed.

Run build-owning commands sequentially in a worktree. Run browser verifiers
one at a time with nothing else heavy beside them, in any worktree: see
[the load-flake measurements](verify-extension-load-flake.md).

## Browser failure evidence

CI retains browser logs and available terrain screenshots for seven days when
one of the browser jobs fails. The full Chrome verifier also records up to three
fixture-page screenshots with form fields masked, bounded pending/failed fixture
requests, and structural page state. Firefox records its current fixture's
structural state without changing the failed document to mask a screenshot.
Queries, fragments, credentials, form values, storage, and request bodies are
excluded. These diagnostics run before teardown and cannot make a failed check
pass. For local diagnosis, set `BPB_VERIFY_ARTIFACTS` to an output directory;
use this only with the isolated fixture verifiers.

## Commands

`package.json` is strict JSON and cannot carry comments. This table is the
complete command reference; `test/project/development.test.mts` fails when a
script is added or removed without updating it.

| Command | What it does |
| --- | --- |
| `npm run prepare` | Installs this clone's privacy-preserving Git hooks after `npm install`/`npm ci`; leaves an existing custom `core.hooksPath` unchanged. |
| `npm run build` | One-off development build (unminified, source maps) into `dist/`. |
| `npm run build:release` | Minified production build (no source maps). |
| `npm run watch` | Transactionally rebuild on change and re-copy static assets; does not launch or control a browser. |
| `npm run start -- BROWSER [web-ext options]` | With `BROWSER` set to `chromium` or `firefox`, builds, watches, launches an isolated web-ext development browser, and reloads after complete builds. Firefox mirrors each build into an inline-Preferences source first. |
| `npm test` | Builds `dist/` and runs the `.test.mts` suites under `test/`. DOM behavior runs through `npm run verify -- dom`. Runs three test files in parallel locally. CI uses available parallelism minus one. To change concurrency, build first and run `node --test --test-concurrency=N` with the flag before the file glob. |
| `npm run typecheck` | Strict, no-emit TypeScript checks: the browser project with `tsc` and `svelte-check`, then the Node project split into a DOM-free program and a DOM program; runs in Test CI and release verification. |
| `npm run check:typescript-policy` | Rejects authored JavaScript across the Git index. Use `-- --committed` to scan the committed tree. |
| `npm run test:scale` | Exercises the 4,145-row ascent fixture, a complete 100,000-point/5,000-peak cooperative capture analysis, 100,000-point provider parsing, the full 1,500-entry favorite manager/search/backup path, and a 1,200-photo library. Runs the Node `*.scale.mts` tests, then the `*.scale.browser.mts` tests in hidden Chromium and Firefox (`npm run verify -- dom --scale`); the default browser run leaves them out. |
| `npm run verify -- TARGET [arguments]` | Runs a named verification target; see the target reference below. Builds once first, except when checking supplied package archives. Use `npm run verify -- --help` to list targets. |
| `npm run lint` | Runs ESLint over source, page-local surfaces, scripts, and tests; then builds and runs `web-ext lint` against `dist/`, accepting only the owner-reviewed warning baseline. |
| `npm run audit:ci` | Requires zero advisories in shipped code, and reports but accepts advisories in build and test tooling at any severity. `DEVELOPMENT_TOOLS` in `scripts/check-npm-audit.mts` names the tools; every other direct dependency and everything it depends on counts as shipped, because `package.json` lists shipped libraries under `devDependencies`. See [releasing](releasing.md). |
| `node scripts/verify-layout-stability.mts --surface=timestamps` | After a build, checks local-file timestamp removal, per-file keyboard exceptions, busy/failure recovery, capture exceptions and Options presentation in hidden Chrome/Firefox at 390×900 and 1280×900, light/dark, 100% and simulated 150% zoom using a scaled CSS viewport and device pixel ratio. APIs and summit lookup are stubbed; no live Save or account sync. `BPB_JITTER_ARTIFACTS` retains screenshots. To prove pre-feature failure without changing the worktree, set `BPB_TIMESTAMP_BASELINE` to a full earlier commit SHA; the expected failure is timestamps still attached to the native upload. |
| `node scripts/verify-layout-stability.mts --surface=ascent-columns` | After a build, checks content-sized native summary labels/values containing the route map, with a saved 900px map preference, against the shipped layout/analyzer/weather bundles. Hidden Chrome/Firefox cover 390×900 and 1280×900, light/dark, and simulated 150% zoom at 260×600 and 853×600. Asserts unequal metadata widths, aligned table/GPS/weather edges, no horizontal overflow, keyboard divider extremes, and stable geometry/scroll during held weather refresh and retry; error details may deliberately expand. Only the full-width map host is contained. Storage, Leaflet and provider responses are stubbed; no manifest/worker or native window-focus proof. `BPB_JITTER_ARTIFACTS` retains screenshots. The width assertion failed on the former fixed-layout summary. |
| `node scripts/verify-layout-stability.mts --surface=ascent-filters` | After a build, checks repeated climber/GPS/link/beta toggles, month selection, Reset filters and ignored-ascent disclosure against the native full-column list and shipped filter/theme bundles. Hidden Chrome/Firefox cover 390×900 and 1280×900, light/dark, simulated 150% zoom at 260×600 and 853×600, plus pointer toggles at 2048×900. Asserts stable toolbar/chips/header columns, keyboard focus and scroll, with and without ignored ascents. At 2048×900, with and without ignored ascents, also asserts equal space above and below each control in the single-line toolbar. At 1512, 1760 and 2048px, opening the trip-report word input must not change the toolbar height. When a case ends, every layout surface asserts that any visible extension dropdown insets its arrow and that no two horizontal rules sit within 40px with nothing between them; a source test covers dropdowns no case leaves open. Following content may move only by the deliberate change in list height. Storage and image bytes are stubbed; no live account, manifest/worker or native window-focus proof. Remote Buddy List recovery is outside this check. `BPB_JITTER_ARTIFACTS` retains screenshots. The unfixed toolbar failed with a 40px height jump when favorites were enabled. |
| `node scripts/verify-layout-stability.mts --surface=peak-columns` | After a build, checks both native peak metadata tables against shipped column/map owners with a saved 900px map preference. Same hidden Chrome/Firefox themes, widths and zoom matrix as `ascent-columns`; asserts unequal label/value widths, table/map containment and keyboard divider extremes. Storage, frame content and unrelated external images are stubbed; BPB-created data tables are outside this check. `BPB_JITTER_ARTIFACTS` retains screenshots. Historical fixed-layout CSS fails the new metadata-width assertion. |
| `node scripts/verify-report-draft-ownership.mts` | After a build, exercises two editors against one real worker in hidden Chrome: untouched exits and conflicting edits preserve the newest draft. `BPB_DRAFT_OUTPUT` retains desktop/light and narrow/dark conflict screenshots. |
| `node scripts/verify-report-photos.mts` | After a build, checks paste, local editing, fixture-owned ImgBB upload, native form resumption, and the acknowledged In report library badge in hidden Chrome. No live upload or server Save proof. |
| `node scripts/verify-layout-stability.mts --surface=captions` | After a build, checks caption entry, typing, acknowledged autosave, repeated clicks, clearing and keyboard entry against the shipped editor bundles and masked native form in hidden Chrome/Firefox at 390×900 and 1280×900, light/dark, with normal and 150% editor text. Samples viewport, editor scroll, photo, caption, surrounding panel and native form geometry through each transition (1px rounding tolerance), including compact reports and a final image. Storage, worker write acknowledgements, and image bytes are stubbed; no live Save or native window-focus proof. `BPB_JITTER_ARTIFACTS` retains screenshots. |
| `node scripts/verify.mts map-layers` | The DOM-tier suites for the Overlays menu ([layer-control*](../test/dom/maps/layer-control.dom.mts)), search and Edit ([overlay-list](../test/dom/maps/overlay-list.dom.mts)), the site's map picker ([native-map-theme](../test/dom/maps/native-map-theme.dom.mts)) and map access pages in Chrome and Firefox, which CI also runs; then the real extension in hidden Chrome and pinned Leaflet on ascent, peak, Full Screen and standalone maps. Checks independent rasters, overlap pixels at 0/50/100% with a failing naive-alpha negative control, one-use Full Screen state/pass handoff, SNOTEL, and hardware MapLibre capture selection/suspend/resume. The suites stub storage and the native map; OS dropdown rendering is not proven. `BPB_VERIFY_LAYERS_SCREENSHOT_DIR` retains integration renders. |
| `npm run showcase:render` | Builds, then renders the store and README images into `store-assets/`: the capture and GPX scenes from the showcase fixtures (same HTTPS showcase host), the rest from the built extension on page fixtures. Needs `ffmpeg` and a GPU; downloads USGS map tiles and Mapterhorn elevation. `node scripts/render-store-screenshots.mts <scene>` renders one scene. The `screenshot-3D-map-*` and `screenshot-gpx-terrain.gif` recordings and the promo art are made by hand. |
| `npm run package` | Release build + `web-ext build` from `dist/`; writes the canonical Chrome ZIP under `web-ext-artifacts/`. |
| `npm run build:firefox -- CHROME.zip FIREFOX.zip` | Derives the Firefox store ZIP from the verified Chrome ZIP, changing only Firefox-specific manifest presentation. |
| `npm run release:bump X.Y.Z` | From a clean synchronized `main`, validates and stamps release metadata and the UTC changelog date; deliberately creates no commit or tag before verification. |
| `npm run release:check -- vX.Y.Z` | Validates an exact release tag, synchronized versions, stable Gecko identity, store description, and changelog heading. |
| `npm run release:preflight -- vX.Y.Z --ci-run ID --rehearsal-run ID` | Read-only pre-tag gate: pins successful CI, fresh consecutive rehearsal passes, archive hashes and publication safeguards to clean synchronized main. Emits a receipt; creates no tag or submission. |
| `npm run release:readiness -- [--previous-tag vX.Y.Z] [--online]` | Prepare permission disclosures and optionally probe fixed public links/tiles; dashboard authentication and Google validation remain manual. |
| `npm run release:check-history` | Fails when already-released changelog sections or tags have been rewritten; CI runs it with full Git history. |
| `npm run release:check:firefox-version -- X.Y.Z --require-unused` | Authenticates to AMO for a read-only exact-version lookup and fails unless the Firefox version is unused; both release and guarded Firefox-only recovery workflows run it before submission. |
| `npm run release:metadata:firefox` | Converts the canonical store description into the AMO metadata JSON used for submission. |
| `npm run release:sign:firefox` | Submits the prepared Firefox source to AMO with the release environment's credentials and metadata. |
| `npm run release:verify-archive -- ARCHIVE.zip BROWSER` | Checks a Chrome or Firefox archive for required runtime files, licenses, browser-specific manifest policy, and forbidden development artifacts. |
| `npm run release:verify-packages` | Builds, derives, validates, and executes both exact store archives. The shared CI/release action additionally checks popup and capture flows against that minified build. |
| `npm run store:description:chrome` | Regenerates Chrome's checked-in plain-text listing from the canonical Markdown description. |

### Verification targets

`npm run verify -- dom [chrome] [firefox] [--suite TEXT] [--case TEXT] [--dist DIR] [--jobs N]` runs the
browser DOM tier: the suites in `test/dom/`, each case in a fresh context of a
hidden browser (Chrome for Testing in new headless mode, and
Playwright's Firefox). Pages load at their real HTTPS Peakbagger URL entirely
through request routing; any other request is aborted, a `chrome`/`browser` stub
is installed by init script, and built bundles come from `dist/` or `--dist`, a
disposable copy for proving a case fails. Retries are off, unknown arguments and
an empty selection are rejected, and `BPB_VERIFY_ARTIFACTS` retains failure
evidence. Three tests run at once, each in its own browser process; CI uses
available parallelism minus one, `--jobs` overrides both, and `--jobs 1` rules
out interference while debugging. After a failure nothing new starts, the tests
already running finish, and each failure is reported as it happens. `--scale`
runs default to one at a time because they measure time. CI runs the tier in
the required `dom-tier` job. It does not load the
extension, Playwright's Firefox is a patched build, and hidden runs do not
establish native focus or window placement.

The same command then runs in-page browser tests, `test/**/*.browser.mts`
([browser-tests.mts](../scripts/browser-tests.mts)). These are written like
`node:test` files: the runner bundles each one with small in-page runtimes for
`node:test`, `node:assert/strict`, read-only `node:fs`, `node:path` and
`node:url` (`test/dom/runtime/`), and opens it in a fresh hidden page per
engine on its HTTPS fixture origin (`// @browser-origin https://host`
overrides www.peakbagger.com). A file fails on a failing test, an uncaught
error or unhandled rejection in the page or a fixture frame, a load error, a
hung test or hook, a missing built file, or when none of its tests passed.
Requests no route serves (fixture images, page scripts) are listed in the
output. A complete run (no `--suite` or `--case`) first proves the runner
rejects each broken file in `test/dom/runtime/negative/`; the assertion
runtime is checked against `node:assert/strict` by
[browser-assert-runtime.test.mts](../test/project/browser-assert-runtime.test.mts).

Fixture documents are frames from
[fixture-dom.mts](../test/helpers/fixture-dom.mts) with real layout, at the
fixture URL as their own URL and base URL. Fixture markup cannot run code: the runner's CSP refuses inline scripts,
handler attributes and `javascript:` URLs, while evaluated bundles run.
`await FixtureDom.open()` navigates a real frame, which an extension page with
its own CSP needs and which reaches same-site hosts such as peakbagger.com.
[fixture-page.mts](../test/helpers/fixture-page.mts) loads a Peakbagger
fixture with the extension stub and built bundles, and `fireTrustedEvent`
performs real automation input, so events are trusted. Each test starts with
empty web storage on the test origin and ends by clearing and closing every
fixture frame it opened. A fixture frame is not a top-level page: `window.top`,
`window.parent` and `frameElement` describe the runner page, so an owner that
checks them (for example the climber hover card or the terrain frame) belongs
in a `.dom.mts` suite. `--suite` matches the file path and `--case` the test
name; set `BPB_BROWSER_TEST_CONSOLE=1` to follow a test's console.

Pass one target after `npm run verify --`. Arguments after the target go to each
selected verifier; there is no second npm `--` separator. For example:

```sh
npm run verify -- browsers
npm run verify -- report-security
npm run verify -- instagram
npm run verify -- instagram --live
npm run verify -- instagram --display --live
npm run verify -- layout-stability --surface=maps --firefox-only
npm run verify -- fixture-preflight --chrome-only
npm run verify -- layout-stability --chrome-only --shard=1/4
npm run verify -- capture-readiness firefox
npm run verify -- terrain firefox
npm run verify -- terrain chrome /private/tmp/bpb-terrain-evidence
npm run verify -- packages CHROME.zip FIREFOX.zip
```

`terrain` alone selects Chrome; use `terrain chrome` when supplying an output
directory. Weather and inline-buddy targets run Chrome and Firefox sequentially.
The `packages` target checks existing archives without rebuilding `dist/`;
`release:verify-packages` creates and checks fresh store packages. Missing or
unknown targets fail before any build or browser launch. Gaia and onX coverage
is part of `map-handoffs`.
CI launches the required `fixture-preflight` on both browsers alongside the
independent suites. It reports fixture failures without serializing suite startup.
It checks the real worker sender policy and locale/evidence contracts, then exercises the
shipped popup, timestamp, Settings and map fixtures, including lifecycle cleanup.
It supplements the complete suites. A fixture exception fails while the page is
still available for evidence.

`report-security` checks hostile saved-ascent documents against the real Chrome
response rules and Firefox header listener, including native map and Quick Search
compatibility, ordinary list pages and Cloudflare exceptions. After building,
`node scripts/verify-report-security.mts chrome --baseline` removes protection
from a disposable copy and must fail on observed execution.

`instagram` uses real packaged extension frames with a local HTTPS provider
behind a deny-by-default test proxy. It checks no contact before activation,
cross-origin sandbox isolation, same-origin lazy video loading, blocked provider
forms/top navigation, provider links that open an unsandboxed tab without
navigating the report or its wrapper, native captions, bounded one-time sizing, per-post loading, consent, cancellation/error/retry,
keyboard focus and geometry at 1000/375×900 in both themes and enlarged text;
editor paste and Markdown retention use 1280/375×900. The provider and native
form are fixtures. `--live` instead loads a public post, author-linked Reel and
the reported ten-slide mixed carousel, including captions and decoded video
playback after carousel navigation. Avatar images do not count as loaded media.
`--display` clones `dist/` into a disposable test source with the optional
Instagram host pregranted. It verifies packaged injection, terminal carousel
bounds, stable pending/loaded viewport widths and theme transitions without
reloading or filtering media. It does not test the native permission prompt. The production
manifest retains optional access. Fixture-only code in the disposable copy
lets the packaged parent send theme restoration configurations and stubs native
permission results in Settings; the shipped controller, keyboard/focus and
worker sync remain real. Pending, denial, retry/grant and removal compare the
control, row and following heading geometry with a one-pixel tolerance. Narrow
Settings checks enlarge the new row's text to 22px. Without `--display`, checks exercise the
ordinary viewer without that access.
`BPB_INSTAGRAM_LIVE_POST` optionally adds
one validated public sample. Provider availability can change. It does not submit a
live ascent or modify the user's clipboard. All runs are hidden and own their
temporary profiles, certificate, proxy and teardown.

Layout CI runs four deterministic shards per browser on Linux. Each shard owns
one theme/viewport combination and 22 surfaces (`--suite=portable`). A separate
two-browser Linux job runs the backup surfaces (`--suite=backups`).
The combined jobs contain the same 192 cases as the complete command, exactly once. Focused `--surface` commands
retain their existing additional zoom cases. Unknown, duplicate, conflicting or
empty selections fail before launch. Every result includes its duration and each
shard checks the executed count against its complete plan.

Snow, card disclosure, card placement, weather interactions and backup layout for
both Chrome and Firefox, as well as the current-Chrome package/capture smoke,
run on Linux (`ubuntu-24.04`), rather than waiting behind the layout suite. Only
hardware WebGL checks (`snow-map`, `chrome-terrain`, `firefox-terrain` on
`macos-15`) remain on macOS, because standard free Linux runners lack a GPU.
Fixture-only shards install only their chosen Playwright engine. Real extensions
and hardware GPU checks retain their existing browser/runner contracts. The
required aggregate rejects failed or skipped preflight, shards, backup layout and
surface jobs.

CI uses `BPB_VERIFY_SCREENSHOTS=references` for layout and peak surfaces, preserving
selected reference states and all geometry assertions. Failures retain the failed
fixture before teardown regardless of this selection. `all` (the local default)
captures all requested intermediate images; `failure` skips passing captures.
An explicit evidence-directory environment variable is still required. Live pages
and unrelated extension pages are excluded from screenshots. Passing reference
images are included with other evidence if that job fails.

For a repair, start with the matching `--surface`/browser or independent peak
surface command and the preflight, then run the complete published pipeline once
the focused checks pass. A rerun of a failing job without code changes is useful
for infrastructure diagnosis; passing on retry alone does not establish a fix.

The [script inventory](../scripts/README.md) groups executable drivers and shared
case/fixture modules; imported diagnostics are retained when a current runner
uses them.

| Target | What it checks |
| --- | --- |
| `connections` | Packaged Garmin, ImgBB and GitHub disconnect controls in hidden Chrome and Firefox. Checks pending/error/retry/success, duplicate keyboard/pointer activation, focus and surrounding geometry at 1180×1000 and 390×1000, both themes and 200% CSS zoom, features on/off and missing host access. Service/storage replies are stubbed; no real account or credential is changed. |
| `garmin` | Builds and checks Garmin connection, inbox and popup in hidden Chrome and Firefox. Covers rejected keys, range descriptions, dismissal Undo, refreshed matches, draft-opening recovery and stable pending/error controls at 1180/390px, both themes and 200% CSS zoom. Uses shipped UI with stubbed permissions and provider/session replies; native permission prompts and live sessions remain separate checks. |
| `capture-popup` | Builds and opens the real Chrome toolbar popup without a viewport override; asserts 390px sizing in light/dark over tabs at 100% and 200% zoom. Also renders every recovery family in hidden Chrome and Firefox at 390×600 CSS pixels, including 2x pixel density, asserting one action and no clipping. Runs in CI; does not prove visible chrome or focus. |
| `popup-photo-entry` | Builds and loads the real unpacked extension in hidden Chrome. With the popup as a tab, checks the Photo editor header button's geometry and focus in both themes at 100%/200% zoom, reuse of an open editor tab, and that a report-bound tab is left alone. As a store installation, checks that the experimental peak map button starts hidden, appears without moving its neighbors, and that its page follows the switch. Then opens the real toolbar popup for its sizing and tab-less sender, and checks that reuse focuses another window, as the browser reports it. |
| `layout-stability` | Builds and checks state-dependent action geometry across 24 surface groups in hidden Chrome and Firefox at 390×900 and 1280×900, light/dark. Uses controlled pending/error/retry/completion responses, repeated progress and enlarged-text cases; movement tolerance is one CSS pixel. Set `BPB_JITTER_ARTIFACTS` to retain screenshots or pass `--surface=maps` after the target for one group. The `settings-actions` and `photo-backup` groups run shipped page code with held replies, checking keyboard focus, duplicate activation, deliberate focus changes, restore confirmation and doubled control text. Text scaling does not establish native zoom. These HTTPS fixtures load shipped assets and selected component layouts; run `verify -- browsers` separately for real manifest/worker proof. |
| `gpx-header` | Builds and checks the real extension's compact GPX header in hidden Chrome at 1600×900, 800×900 and 390×900, light/dark, including doubled panel text and segment review controls. Samples series-toggle geometry through keyboard and pointer activation (1px tolerance). GPX and map APIs use HTTPS fixtures; no live provider or native focus proof. Set `BPB_VERIFY_GPX_HEADER_ARTIFACTS` to retain screenshots. The shared header checks also run in `browsers`, including Firefox. |
| `multi-summit` | Verifies sequential Preview and simulated manual Save for multiple summit drafts in hidden Chrome with isolated HTTPS Peakbagger fixtures. Navigates one queued tab away and checks that Review preserves the unrelated tab, replaces only the missing draft and avoids duplicate Preview. Checks complete GPX retention, shared trip identity and session payload cleanup. |
| `draft-recovery` | Checks slow preparation, rollback, repeated errors, keyboard reload and Preview recovery in hidden Chrome and Firefox at 390 and 1000 by 760, light/dark and 100%/200% CSS zoom. Compares Save, heading, following content, scroll and recovery-action geometry. Uses the native HTTPS form fixture and shipped bundle; worker replies and the native Preview postback are stubbed. `BPB_DRAFT_RECOVERY_ARTIFACTS` retains screenshots. |
| `profile-units` | Hidden Chrome for Testing with the real unpacked extension and Firefox with shipped bundles and stubbed settings APIs. Checks native metric/imperial profile tables, default and elevation-specific preferences, native-format restoration and stable panel/scroll geometry at 1280/720 pixels, light/dark, and 200% zoom reflow. Set `BPB_PROFILE_UNITS_OUTPUT` for screenshots. No live profile is fetched or changed. |
| `inline-buddies` | Builds and runs the real extension in hidden Chrome for Testing and Firefox against the masked HTTPS Buddy form. Each browser verifies six inline/native Add/Remove POSTs, cross-tab Buddy/Ignore protection, custom-favorite reconciliation, and card containment at 1000×760 light and 320×760 dark. Set `BPB_BUDDY_SCREENSHOTS` to retain screenshots; add `--firefox` to `node scripts/verify-inline-buddies.mts` for Firefox alone. No live account is changed. |
| `signed-out` | Builds and checks peak/full-list Buddy recovery and transient retry in hidden Chrome/Firefox at 375/1000×900, light/dark, CSS zoom 1/2. Covers held reads, repeated errors, success, duplicate Enter/Space, focus and action/heading/scroll geometry. Uses native HTTPS fixtures and shipped bundles with explicit storage/network stubs; `browsers` separately checks real-manifest signed-out Buddy recovery and local Favorite persistence through the actual worker. Add `--browser=chrome` or `--browser=firefox` for one renderer; `BPB_SIGNED_OUT_SCREENSHOTS` retains screenshots. CSS zoom does not prove native browser zoom. |
| `capture-flow` | Exercises the unmodified extension in current hidden Chrome through its actual toolbar action: temporary provider access, Garmin/Strava exports, summit lookup, results, draft Preview, privacy gates, outage retry, cancellation/restart, popup reopening, and track deletion. All sites are isolated HTTPS fixtures; no live provider compatibility or native focus is established. |
| `capture-readiness` | Builds and runs the real capture worker and Peakbagger helper in hidden Chrome and Firefox with a permanently pending page image and delayed helper navigation. Verifies that login can complete and that signed-out sessions still block GPS export. Uses a fixture provider adapter and isolated HTTPS origins; pass `chrome` or `firefox` after the target for one browser. |
| `provider-contracts` | Builds and runs the sanitized provider ownership, SPA navigation, Garmin session-mode, export, redirect, rate-limit, and challenge corpus in hidden Chrome for Testing and Firefox at intercepted Garmin/Strava HTTPS origins. No provider request leaves the browser. |
| `provider-performance` | Builds and measures 1,000-, 5,000-, 20,000-, and 100,000-point provider GPX parsing, a 100,000-point Garmin-shaped export with extensions, and over-limit rejection in hidden Chrome for Testing and Firefox at 1280×720. It blocks all network traffic and reports the exact browser versions and timings. |
| `map-handoffs` | Loads the real unpacked extension in hidden Chrome for Testing against masked Peakbagger, Gaia, onX, AllTrails, and CalTopo HTTPS fixtures; verifies exact saved-GPX handoffs, shared placement, manual Save/Import/Upload, membership and uncertain states, storage exclusion, and light/dark rendering. The disposable manifest grants the four map hosts because hidden automation cannot inspect native permission prompts. |
| `api-rate-limits` | Hidden Chrome with the real extension and refused fixture responses: GitHub device authorization, ignored-climber lookup and hover-card Ignore. Checks readable errors at 375/1000 pixels in light/dark; no live provider write. |
| `ascent-backup-lifecycle` | Hidden Chrome against an HTTPS ascent fixture and stubbed GitHub. Requires the exact BFCache document to restore its pending check, one backup control and zero writes; 1000×760 and 390×760. |
| `peak-map-layout` | Hidden Chrome, external requests blocked: Sun & Moon geometry through dates/times at 1280/780/640/390/320 pixels in light/dark, plus keyboard/drag resize, continuous viewport sizing, persistence and reset. |
| `weather-intervals` | Hidden Chrome with intercepted weather responses at 1440×1000. Nepal's 45-minute civil-day boundaries must produce 25 displayed intervals summing to exactly 24 mm, with truthful boundary labels and keyboard reading. `BPB_WEATHER_INTERVALS_OUTPUT` retains the render. Other weather cases stay in `weather`/`peak-weather`. |
| `custom-overlays` | Real unpacked Chrome and Firefox, direct HTTPS/CORS provider fixtures, raster/GeoJSON/MVT pixels and packaged workers, native/terrain renderers, URL/CORS recovery, keyboard Retry, compact light/dark editor, field-help placement, name/URL-only source detection, TileJSON zoom/manual overrides and stable Save/detection pending/error/retry status. Chrome additionally exercises all 15 map-type fixtures, multiple instances, one-use Full Screen and focused help at 200% browser zoom. Set `BPB_CUSTOM_SCREENSHOTS` to retain screenshots. Firefox's privileged Options window has a minimum size; actual editor frame dimensions are reported. No live provider or host-layout survey is implied. |
| `settings-navigation` | Real packaged Chrome/Firefox Settings pages: fresh anchor URLs, refresh from anchored and manually scrolled positions, Back/Forward, keyboard links and later preference updates. Also checks the Experimental section: development-install detection, device-only switches and the info popup. Covers chart/map/custom-layer groups, nested backup anchors and a clamped final section, light/dark and expanded/compact settings at desktop/narrow sizes. Reports actual viewports; Firefox enforces a minimum privileged-window width. Set `BPB_SETTINGS_FRAGMENT_SCREENSHOTS` to retain screenshots. Hidden page checks do not establish native OS focus behavior. |
| `weather` | Builds and checks the real weather bundle in hidden Chrome and Firefox at 375, 681, 768 and 1440 pixels, with HTTPS ascent fixtures, saved column and within-column placement, pointer/keyboard moves and move menus, preview geometry, GPX/no-GPX/no-map, long reports, divider resizing, light/dark, loading, model selection, partial data and errors. Set `BPB_VERIFY_WEATHER_SCREENSHOT_DIR` to retain card and page screenshots. For one optional public-summit live CORS probe, run `node scripts/verify-ascent-weather.mts --live` (add `--firefox` for Firefox). |
| `peak-weather` | Builds and checks the real peak weather bundle in hidden Chrome and Firefox at 375, 768 and 1440 pixels: right-column placement, forecast/past period switching from one response, full-day forecasts, responsive hourly graphs, data tabs, keyboard disclosure/sampling, click cursor, conditions timeline, no map, light/dark, loading, partial/empty data and failed refresh. The native fixture retains its existing minimum page width; the 375-pixel check verifies the card and charts fit without widening that layout. Set `BPB_VERIFY_WEATHER_SCREENSHOT_DIR` to retain screenshots. One optional public-summit live CORS probe: `node scripts/verify-ascent-weather.mts --peak --live`. |
| `snow` | Real unpacked extension in hidden Chrome and Firefox, HTTPS Peakbagger fixtures and intercepted NRCS responses. Checks initial/pending/error/retry geometry, keyboard station selection and Refresh, missing data, rate limits, mapless/long-name layout, settings and 200% browser zoom at 375/681/1440 pixels in light/dark. Set `BPB_VERIFY_SNOW_SCREENSHOT_DIR` for screenshots. See [nearby-snow.md](nearby-snow.md) for proof limits. |
| `snow-depth` | Real extension in hidden Chrome and Firefox at 1440/375 pixels, light/dark and 200% text, with controlled NOAA HTTPS responses and synthetic DEM. Requires hardware WebGL. Checks keyboard retry/focus, geometry, valid-time/legend, painted 2D/3D opacity and off/on. Set `BPB_VERIFY_SNOW_DEPTH_SCREENSHOT_DIR` for screenshots. See [map layers](map-layers.md#snow-depth). |
| `snow-map` | Real unpacked extension in hidden Chrome and Firefox with pinned Leaflet, intercepted NRCS JSON and synthetic non-flat DEM. Checks compact toggle stability at 375/1440 pixels, light/dark, 200% zoom, pending/cancel/retry, keyboard popups, frame reload, 2D/3D switching, parked-frame reuse and settings. Requires hardware WebGL. Set `BPB_VERIFY_SNOW_MAP_SCREENSHOT_DIR` for screenshots. See [nearby-snow.md](nearby-snow.md). |
| `peak-cards` | Real unpacked extension in hidden Chrome and Firefox at 375/1440 pixels, both themes and 200% zoom. Requires the BPB map links after column initialization and navigation; checks wrapping and stable keyboard focus. Exercises automatic weather/snow units, card collapse, column resizing, cross-column and within-column keyboard/pointer movement, move menus, Escape, drag preview stability, edge autoscroll, saved order/disclosures on navigation, closed pending/error states and feature off/on. Provider responses are intercepted. Set `BPB_VERIFY_PEAK_CARDS_SCREENSHOT_DIR` for screenshots. |
| `peak-card-placement` | Real unpacked extension in hidden Chrome and Firefox at 375/1440 pixels, both themes and 200% zoom. Checks moving above/below native peak details by keyboard, move menu and pointer; retained focus, cancellation, stable previews, expanded cards and restored placement. Runs separately from `peak-cards` to stay within browser sync-write quotas. Uses the same intercepted providers and screenshot variable. |
| `weather-interactions` | Real unpacked extension in hidden Chrome and Firefox at 375/1440 pixels, both themes, 100/200% tab zoom. Holds Refresh and individual model metadata responses, checks Enter/Space and immediate pointer activation, request counts, focus through failure/retry/success and model cooldown, deliberate focus changes, delayed/unavailable metadata, action/panel/following-card geometry and reading position (1 CSS px rounding tolerance). Providers are intercepted. `BPB_VERIFY_WEATHER_LOCALE=de-DE` checks German Intl formatting (Firefox uses its isolated test locale service; browser chrome translation is not tested). Set `BPB_VERIFY_WEATHER_INTERACTIONS_SCREENSHOT_DIR` for screenshots. |
| `map-controls` | Hidden Chrome and Firefox on HTTPS showcase fixtures with shipped map bundles and hardware MapLibre rendering. Checks mode-button bounds and surrounding map/scroll through loading, cancel, active, return, renderer failure and retry on Peak, Ascent and both route/peak Big Maps at 1280/375 × 1000, light/dark. Storage, activation and provider data are stubbed; this does not prove native browser focus or window placement. The Ascent panel's existing error detail may deliberately expand once; the button and map must stay fixed and retry restores the panel. Set `BPB_VERIFY_MAP_CONTROLS_ARTIFACTS` for screenshots; use `node scripts/verify-map-controls.mts --firefox` for Firefox alone. |
| `chrome` | Builds and loads the real unpacked `dist/` in hidden Chrome for Testing, including trusted GPX selection, draft handoff, 1,500-row favorite management, long settings navigation, and native Buddy synchronization. |
| `firefox` | Builds the derived Firefox source, temporarily installs it in hidden Firefox, and runs the same manifest-surface and feature smoke. |
| `browsers` | Builds once, then runs the Chrome and Firefox extension gates. |
| `packages CHROME.zip FIREFOX.zip` | Executes the extracted minified Chrome package and the exact generated Firefox archive through the browser gates. |
| `terrain` | Renders the real MapLibre terrain frame on Chrome's GPU with synthetic route, basemap, peak, and CORS-enabled DEM fixtures. Serves the showcase over HTTPS on `www.peakbagger.com`; needs `openssl`. |
| `vector-map` | Hidden hardware Chrome and Firefox, real Leaflet and packaged MapLibre, synthetic Maptoolkit replies. Exercises 2D loading/success/failure, keyboard retry and cancellation, native marker interaction, raster restoration and anchored page/picker geometry at 1280/375 × 800 and 200% CSS zoom. Geographic pixel assertions compare vector points with native markers at world zoom 0/1 and polar edges; `node scripts/verify-vector-map.mts --camera-only` isolates them. Chrome loads the real extension; Firefox stubs only extension runtime/capability transport. `BPB_VECTOR_SCREENSHOTS` retains target-page screenshots. No live provider/style survey or native window-focus proof. |
| `terrain firefox` | Runs the focused Firefox GPU terrain/interaction check and refuses software WebGL. Includes inherited/explicit Sentinel capture resume, loaded source identity and desktop/narrow light/dark warning geometry. Uses instrumented fixture authorization/storage, distinct from the real-manifest check. Same HTTPS showcase host. |
| `standalone-map` | Runs the shipped standalone MapLibre page in hidden Chrome and Firefox with deterministic basemap and DEM responses. Requires hardware WebGL and covers 3D consent, right-click inspection, basemap recovery, graphics denial, and cold packaged search. Mocked online cases cover consent, scoped requests, stable retry geometry and source retirement at desktop, narrow and enlarged-text sizes. `BPB_PLACE_SEARCH_EVIDENCE` saves rendered search states. The [standalone map plan](plans/standalone-map.md#verify-the-local-implementation) describes the optional HTTPS loopback case. |
| `terrain cache-owners` | Uses two same-origin frames in hidden Chrome for Testing and Firefox to verify that distinct and identical DEM writes share one CacheStorage budget and one exact index. This is a non-rendered Web Locks/storage check. |
| `terrain lod` | Measures painted elevation provenance across a cold-cache tilt sweep and 20 fixed-angle Rainier zoom cases, with local delayed DEM tiles and elevation/drape traffic counts. Same HTTPS showcase host and GPU rules as `verify -- terrain`. |

For a focused provider-feedback check, run
`npm run verify -- terrain chrome --provider-ui` or
`npm run verify -- terrain firefox --provider-ui`. Each uses
real hidden GPU rendering with eight credit layouts and eight held-tile → HTTP
403 → keyboard retry → rendered-map paths: 800/320px maps, both themes and
normal/enlarged text. It checks focus, feedback visibility, control overlap,
and action/map/following-content geometry within one CSS pixel.

`node scripts/verify-vector-map.mts` runs the vector matrix against Maptoolkit
Hiking, including its packaged logo, clickable copyrights and overlay-menu
clearance. `--live` renders live provider tiles before and after one zoom-in/out
sequence; ordinary matrix runs use synthetic responses. `--layout-only` checks
the faithful fixed-width native picker surround in both themes at 1280/375 × 800
and 100/200% CSS zoom. `--performance-only` holds a secondary tile while
checking progressive display, then reselects the provider and verifies renderer
identity and a single style request. `--stats-only` checks the engine Stats for
nerds names through loading, failure, recovery and a raster switch in the real
extension, so it runs in Chrome only. `--credits-only` checks that the credits,
logo, scale and zoom buttons stay apart down to a 320px map and, in Chrome, that
the Overlays menu ends above the logo. The other modes
accept `--firefox`. None can be combined with `--terrain` or another mode
selection.
`--zoom-only` checks 36 repeated button/wheel zooms across desktop/narrow,
light/dark and 100/200% CSS zoom, holding renderer view messages through native
animation and checking the delayed handoff. Composited PNG pixel checks run
outside the page to avoid blocking animation; an independent per-frame trace
checks geographic alignment. A final case reverses a distant camera change
before releasing its captured image and checks that it cannot replace better
current coverage. Chrome exposes only the renderer constructor and test-only
message/capture delays in a disposable extension copy; Firefox uses its usual
extension-transport stubs. Every run snapshots built assets before launch.

Add `--terrain` to exercise the actual BigMap 2D → 3D → 2D path. Its eight
renderer cases cover desktop/narrow layouts, both themes, enlarged text,
non-flat elevation, rendered vector features, named sprites, attribution and
menu clearance, pending cancellation, failure/retry and style/tile cooldowns.
Chrome additionally checks real first-use consent at 1280/375 × 800. Chrome
loads a disposable copy of the real extension with only its Map constructor
instrumented for inspection; settings and worker authorization remain real.
Firefox uses explicit extension API/storage shims. Optional hover/focus warming
is suppressed to keep synthetic elevation requests in the visible frame;
warming has separate coverage. `--terrain --live` renders one
live 3D viewport. No native window/focus or long-term provider reliability is
established by these checks.

The vector
`--recovery-only` selection isolates post-load tile outages, keyboard recovery,
valid empty tiles and partial/cached availability. `--cooldown-only` covers
style/tile 429 replies, a retained 120-second limit, pointer/keyboard/programmatic
retry guards and short real-timer expiry without automatic requests. A held vector
style checks pending selection and neutral loading feedback. Provider responses
and extension activation/storage are fixtures; native windows, browser menus
and live provider enforcement remain separate proof. Unknown selections fail.

When diagnosing OSM warning-image tiles, leave DevTools **Disable cache**
unchecked during an ordinary-use capture. Cache bypass reproduced the reported
block, and disabling that option restored the user's 3D map. The raster path
leaves HTTP caching and request identity with the browser; changing the tile
transport or spoofing headers is not an established fix. See the
[policy/recovery closure ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/2026-10-24-osm-terrain-policy.md).

Ordinary Test CI runs `snow`, `peak-cards`, `peak-card-placement` and `weather-interactions` per browser after the generic
layout matrix, reusing its completed `dist/` build. A separate always-run
`snow-map` matrix uses hardware GPU runners. Both feed the required Chrome
aggregate, so a failure or skipped matrix cannot appear successful. These
surface verifiers check the launched browser against setup's exact version and
retain bounded fixture-only failure state before teardown when
`BPB_VERIFY_ARTIFACTS` is set; provider requests remain intercepted.

Set `BPB_VERIFY_REPETITIONS=3` for consecutive exact-package verification with
fresh profiles and the same archive bytes. All repetitions must pass, including
teardown; a failed assertion stops the run rather than being retried. The manual
release rehearsal defaults to three for current and floor browsers. CPU scale
sampling is separate and always retains all three measured samples.

Pushes and pull requests use one least-privilege workflow with independent
jobs for Node tests/lint, the scale suite, current Chrome for Testing, Chrome
128, and Firefox 152 plus latest. The desktop manifest promises those exact
floors (`minimum_chrome_version: 128` and Firefox `strict_min_version: 152.0`),
and release CI repeats both floor smokes against the minified store archives
before either submission job can start. Firefox Android 142+ remains a separate
physical-device release check. Each job installs its own runtime and reports
failures separately. The Node job runs both lint stages through `npm run lint`:
ESLint reads source, while web-ext reads the built package, and neither
substitutes for the other. It also runs
`audit:ci`, so any new advisory in shipped code fails CI. Release CI runs the same two linters, adds the
scale test, and executes both generated store archives before either
publication job can start.

The source manifest declares the verified Firefox desktop floor 152.0 and the
Firefox Android floor 142.0 independently. Android 142 is the first mobile
release that supports
[`gecko.data_collection_permissions`](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)
and remains separately declared even though the working desktop floor is newer.
Desktop browser automation cannot prove the Android declaration or mobile
layout; use the physical-device release check in [Browser store releases](releasing.md).

The browser smokes select a fixture GPX through the native file input and
confirm that a fresh ascent form receives its local date and replaces Preview
with the extension's Process action. They also exercise the 1,500-entry favorite
total and fuzzy search, the distance-aware jump over that list, and native Buddy
add/remove convergence under both removal policies. Exhaustive parsing, summit
selection, and failure cases remain in `npm test`; the browser gates continue
through the shared draft path to prove real file attachment and exactly-once
Preview.

Chrome stable 137+ rejects command-line `--load-extension`, so
`npm run start -- chromium` needs a compatible Chromium/Chrome for Testing binary (pass
web-ext's `--chromium-binary` after the `chromium` argument) or it will fail. Manual **Load
unpacked** from `dist/` remains the simplest Chrome-family loop.

The in-tree build marker (`dist/.better-peakbagger-reload`) exists only in watch
mode. One-off and release builds replace `dist/` without packaging it. The
managed development command gives web-ext a separate, nonhidden `generation`
file under its disposable control directory so its watcher sees the signal
even when an extension directory is replaced.

The managed Firefox loop derives and validates its Firefox-specific source
before swapping either tree. The watched file advances after both swaps. A
failed generation, including a candidate superseded by a source edit during
the build, leaves both published trees and the reload signal on the last
successful generation when rollback succeeds. If restoration itself fails,
the watcher reports that error without issuing a reload.

## How the build works

`scripts/build-config.mts` is the **single source of truth** for how the
extension is assembled—which source roots belong to each bundle and which
assets/vendor distributions are copied. `scripts/vite-build.mts` runs one Vite
library build per bundle from its ordered source imports. `scripts/build.mts`
validates and publishes the complete tree. The manifests, copied vendor files
and notice inventory share this build in development and releases.

Every classic browser entry point (the service worker, each content script, and
the options and popup pages) is bundled into one self-contained **IIFE** file.
Browsers cannot load an ES module as a classic content script, so those entries
must be bundled down to classic scripts. The extension-owned terrain frame is a
deliberate native-ESM exception: its module entry imports the local MapLibre ESM
distribution directly.

ES imports determine dependency evaluation order. The source order in an
`ENTRIES` record matters only where independent side-effect roots intentionally
run in sequence; tests pin those compositions. Separately loaded third-party
browser globals remain ordered by `manifest.json`.

`dist/` layout:

```
dist/
  ACKNOWLEDGEMENTS.md, LICENSE, README.md
  manifest.json            # copied from the repo-root manifest.json
  background.js            # the MV3 service worker (one bundle, both browsers)
  provider-page.js         # injected on demand into provider pages
  peakbagger-page.js        # narrow account evidence and capture transport in a Peakbagger tab
  content/*.js             # one bundle per content-script entry
  terrain/terrain.html + terrain-frame.js
  options/ popup/          # page html + bundled js + css
  css/                     # shared stylesheets
  icons/
  vendor/                  # browser builds copied/derived from node_modules
```

`dist/` is ignored generated output. Never patch a file there: the next build
removes it. Make the change in `src/`, the page/asset source directory, or the
build config.

## Adding or changing a source module

1. Write `src/<domain>/foo.ts` as an ES module: `export` what other modules
   need, and `import` your own dependencies. Do **not** publish a `globalThis`
   global.
   - Modules that only run for side effects and need an early `return` (e.g. "no
     matching DOM, do nothing") may keep a small `(() => { … })()` IIFE for
     control flow. That is fine as long as they publish no globals.
2. Add the module to the relevant bundle(s) in `scripts/build-config.mts`
   `ENTRIES` as an explicit root. A module can appear in several bundles;
   Vite follows and deduplicates imports within each bundle.
3. If it's a brand-new entry point (a new content script, page, or worker), add
   an `ENTRIES` record **and** wire it into `manifest.json` (or the page HTML).
4. Add focused coverage and run `npm test`.
   `test/project/manifest-capture.test.mts` cross-checks that every manifest bundle
   reference is a declared build output and pins security-sensitive bundle
   composition.

For a new copied HTML, CSS, or root file, add a `[source, destination]` pair to
`COPY_FILES`. Add an asset directory to `COPY_DIRS` only when the whole tree is
runtime material. A file that exists in the repository but is absent from the
build config does not ship.

### Testing a module

- **Pure logic** (no DOM/chrome/vendor globals): `import` it directly in a
  `test/<domain>/*.test.mts` and call it. A module that needs a browser global
  (`DOMParser`, `location`, …) is tested in the browser tier instead.
- **Content-script behaviour**: evaluate the *built bundle* into a fixture page
  in a `*.browser.mts` test, with `loadPage`/`evalBundle` from
  `test/helpers/fixture-page.mts`. This runs exactly what
  ships and needs no Better Peakbagger module globals. Feed settings through a
  `chrome.storage` stub (`makeChromeStub`), not a `globalThis.BPBSettings` stub
  — modules import settings now.
- **Behaviour that depends on layout, scrolling, trusted input, focus or
  browser-specific DOM**: write an in-page `*.browser.mts` test beside its
  owner, or, when the case must drive the page from outside, a `.dom.mts`
  suite under `test/dom/` (a default-exported `defineDomSuite` from
  [dom-tier.mts](../scripts/dom-tier.mts)). Both run in hidden Chromium and
  Firefox through `npm run verify -- dom`. Use
  `npm run verify -- dom --suite OWNER` to select by suite name or relative
  path. The browser tier runs separately from `npm test`.

Routing rule: pure logic stays in `node:test` with no DOM; DOM behaviour uses
the browser tier ([M7.5](plans/modern-stack-adoption.md) retired jsdom).

Keep degradation tests for genuinely absent third-party globals where the
runtime supports that fallback. Do not recreate removed `BPB*` module globals
as test seams.

### Peak planning link order

The **Better Peakbagger links** panel on `Peak.aspx` is rendered by
`src/maps/peak-links.ts`; `src/maps/peak-link-order.ts` owns grip dragging,
keyboard movement, cancellation, and persistence. The saved `peakLinkOrder`
contains link IDs only, with its allowed IDs and default order defined by
`PEAK_LINK_ORDER` in `src/settings/settings-schema.ts`.

The order is an extension setting in `chrome.storage.sync`, so it can follow
the browser profile across devices when browser sync is enabled. It is also
included in **Settings → Backup & sync → Settings backup → Export settings**
and in the GitHub `settings.json` backup. Importing or restoring either file
restores the order. GitHub writes require a connected repository and either
**Back up settings** or **Keep settings backed up automatically**; storing an
order in browser sync does not by itself establish a GitHub backup.

When adding or changing a planning link:

1. Give the link a unique, stable key in the `addLink(key, label, description,
   href)` call in `src/maps/peak-links.ts`, and register that same key in
   `PEAK_LINK_ORDER`. Adding markup alone does not make its order persist.
2. Keep existing keys unchanged when editing labels or destinations. A renamed
   key is treated as a removed link followed by a new link, losing its saved
   position. Set the default position for the new key in `PEAK_LINK_ORDER`.
3. Preserve the schema's order normalization: keep recognized saved IDs in
   their existing sequence, remove duplicates and unknown IDs, then append
   recognized IDs missing from the saved array. Existing users therefore get
   new links at the end of their saved order, even if the new default places
   them elsewhere. Users without a saved order get the current default.
4. Keep temporarily unavailable services registered in the schema. The
   controller replaces only visible slots when saving, retaining positions
   for links hidden by country. The first forecast uses the `avalanche` slot
   across countries; additional border-peak sources use `avalanche-2` through
   `avalanche-8`. These are forecast positions rather than provider identities.
   Remove a key from the schema only when the link is permanently retired.

The CascadeClimbers link comes from `src/maps/cascade-climbers.ts`. Its wiki
publishes no Peakbagger IDs and names repeat, so `CASCADE_CLIMBERS_PAGES` holds
hand-checked pairs of peak ID and page address. Other peaks in Washington,
Oregon and British Columbia get a search for the peak's name; subpeaks search
for the parent mountain. To add a pair, open the page yourself and match its
name, elevation and state. Do not build addresses from names or crawl the site,
whose owner blocks automated collection.

Older files containing `peakLinkOrder` receive newly registered IDs at the end
when imported by the newer extension. Files predating that setting use the
current default. This supports upgrades, but mixed-version browser sync is not
lossless: an older extension can discard IDs it does not recognize when writing
settings, so newer links can lose their custom positions.

After changes, build and run the planning-link, settings-schema, and
settings-transfer tests. For interaction or styling changes, also run
`node scripts/verify-peak-link-order.mts` and its `--firefox` variant after the
build. These use hidden HTTPS fixtures; Chrome loads the real extension, while
Firefox checks shipped assets with controlled settings. Use
`npm run verify -- browsers` separately for both browsers' real manifest and worker
coverage. Follow the browser launch and teardown rules below.

## Vendor libraries

Vendor libraries are dev dependencies declared in `package.json` and resolved
exactly by `package-lock.json`. The build sources them from `node_modules` into
`dist/vendor`—nothing is hand-copied.

- **marked and Chart.js** ship browser builds that are copied verbatim.
- **MapLibre 6** ships ESM only. The build copies its main module, module worker,
  shared module, stylesheet, and license from npm. The main module receives the
  guarded terrain LOD correction in
  `scripts/maplibre-terrain-lod-patch.mts`; worker/shared code stays verbatim.
  Dependency upgrades must review or remove that patch. The native terrain-frame
  entry imports the main module directly and sets the packaged worker URL.
- **geo-tz** is data. The build compacts its borders into `vendor/time-zones.js`
  with `scripts/time-zone-borders.mts`. The first build after an update takes
  about 25 seconds longer; later builds reuse `node_modules/.cache`.

Chart and marked stay **separately-loaded browser globals** because the manifest
orders their browser artifacts, and the time zone borders load the same way so
one page shares one copy. MapLibre is a local native ESM dependency.
"Zero globals" means no Better Peakbagger module uses a global as an internal
dependency; it does not refer to third-party UMD APIs, the time zone data or the
provider boundary below.

To add or update a runtime dependency:

1. Run `npm install --save-dev <pkg>@<version>` and commit both package files.
2. Import an ordinary bundled dependency from the consuming module. For a
   separately loaded browser build, add its npm path, destination, and license
   to `VENDOR_COPY`; generate a wrapper only when an entry must stay a separate
   global.
3. Update `ACKNOWLEDGEMENTS.md` and Firefox review metadata when distributed
   third-party code or its version changes. Authored source roots in the AMO
   instructions are derived from `scripts/build-config.mts`; do not maintain a
   second directory list when adding a page-local bundle root.
4. Run `npm test`, the relevant real-browser check, and `npm run package` when
   packaging paths or vendor outputs changed.

Dependency updates arrive automatically; see
[Dependency updates](#dependency-updates) for what merges on its own.

### The intentional page APIs

`src/capture/provider-page.ts` publishes `globalThis.BPBProviderPage`. That is a narrow,
deliberate boundary rather than a module dependency: `background.js` injects
the built adapter into a provider page, then injects inline functions that call
the API across the worker→page boundary, where an ES import cannot reach.
`src/peakbagger/peakbagger-page.ts` uses the same mechanism for capture requests
that Cloudflare can reject from the worker while accepting from the signed-in
site. Its request API accepts only the canonical login page and bounded
summit-box endpoint. Its account-evidence API exposes only allowlisted global
navigation links from a freshly loaded canonical page; it never exposes cookie
values or arbitrary page text. The worker revalidates both result shapes.
Neither API is a general fetch, DOM, or module seam. Do not generalize these
exceptions.

For Garmin's current-session flow, `waitForOwnership` also waits for the
same-page CSRF token within its existing readiness deadline. The token stays
in the provider page. Missing session state and failed downloads have distinct
capture error codes; their **Reopen activity** action opens the canonical
activity in a new tab and preserves the source tab. Export still requires a
new toolbar gesture, with account and ownership checks repeated.

`BPB_CAPTURE_DIAGNOSTICS` is a local developer/test switch, not telemetry. When
set to the boolean `true` in the worker or popup realm, the capture path emits
one allowlisted duration/count object to that realm's console. The worker asks
the provider adapter for its timings through an explicit capture argument; a
page global alone does not enable them. The hook is inert by default, persists nothing, and has no string or
payload channel for URLs, account identity, coordinates, GPX, or response text.

## Dependency updates

Dependabot checks for routine npm updates every other Monday
at 09:00 UTC
(`0 9 * * mon%2`, using the [Fugit modulo extension supported by Dependabot](https://github.com/dependabot/dependabot-core/issues/12246#issuecomment-2875021010)).
The cadence continues across month and year boundaries. Grouped npm updates
merge without a human once their checks pass, majors included; security updates
still arrive immediately. GitHub Actions updates are checked monthly, on the
first day at 09:00 UTC, and wait for review because they change CI and release
machinery rather than extension code. They wait 30 days after release.
TypeScript and `@types/node` majors are ignored and raised by hand: the first is
bounded by its tools' peer ranges, the second follows the Node major CI runs.
Four pieces carry that:

| Piece | Where |
| --- | --- |
| Schedule, grouping, cooldown | `.github/dependabot.yml` |
| npm auto-merge trigger and provenance gate | `.github/workflows/dependabot-auto-merge.yml` |
| Updating behind branches, retrying lost runners, reporting stuck ones and retrying branch cleanup | `.github/workflows/dependabot-queue-sweep.yml` |
| Checks that must pass first | `.github/workflows/test.yml` |
| Enforcement of those checks | the `main` ruleset, in repository settings |

### Why the groups exist

Grouping is a correctness constraint, not tidiness. `@tiptap/*`,
`@codemirror/*`, and `@lezer/*` are released in lockstep and carry peer
relationships, so each family moves as a single pull request. A lone bump of one
member against an unchanged sibling is exactly the breakage grouping prevents.
The npm updater also uses `versioning-strategy: increase`: Dependabot raises the
minimum in every matching manifest range even when an older caret already
admits the release. That makes already-satisfied TipTap siblings visible to the
group. That alone does not stop lockfile resolution from mixing TipTap
versions. Direct TipTap requirements therefore use one exact version,
and the policy check requires every top-level and nested TipTap installation to
match it. Keep the family grouped and update its exact pins together; do not use
`--legacy-peer-deps` to accept an inconsistent update.

GitHub validates `.github/dependabot.yml` only after a push, and one invalid key
rejects the whole file: Dependabot keeps running the last configuration it
accepted, with no failing workflow and no open issue. After changing the file, read the
**`.github/dependabot.yml`** check on the pushed commit. A semver cooldown under
`github-actions`, which supports only `default-days`, caused this from August to
December 2026.

An existing Dependabot PR can retain an older updater job definition, including
groups and a requirements strategy the default-branch config no longer has.
When diagnosing recurrence, inspect the **Dependabot Updates** job definition as
well as the PR test logs. Recreating an old PR is not evidence that the new
configuration ran; verify a fresh scheduled update uses the current groups and
strategy after integrating the old branches.

Within npm, group membership no longer decides whether an update waits, since
none of those groups do. It decides how much of `dist/` one merge can move,
which is what you need when a release rehearsal fails and the cause has to be
attributed:

| Group | Reaches `dist/` via | Ships? |
| --- | --- | --- |
| `bundled-runtime` | bundled by Vite | yes |
| `copied-runtime` | copied by `scripts/build-config.mts` | yes |
| `tooling` | Vite, Rolldown, and other build and test tooling | no |
| `svelte` | `svelte`, `clsx`, and `esm-env` runtime helpers bundled by Vite | yes (runtime only) |
| `remaining-npm` | depends on the owning dependency path | inspect |
| `security-fixes` | depends on the vulnerable dependency path | inspect |

Both runtime groups are third-party code vendored with the extension in the
broad sense. Their names describe the packaging path: `bundled-runtime` modules
are imported into Better Peakbagger bundles, while `copied-runtime` packages
remain separately loaded browser builds under `dist/vendor/`.

Exact dependency versions have one owner: `package-lock.json`. Build and
release tooling derives `THIRD_PARTY_NOTICES.txt`, AMO approval notes, and
web-ext warning-owner labels from that lockfile. Maintained acknowledgements and
editor documentation intentionally name projects without copying their current
versions; the metadata test rejects reintroducing those redundant pins. The
web-ext gate rejects unreviewed warning codes/files and occurrence counts above
the reviewed per-file limits. Fewer warnings pass and the report shows actual
counts. Counts cannot detect a replacement warning of the same type in the same
file, so dependency source review remains necessary.

Every package is declared under `devDependencies`, so that field says nothing
about whether a package ships. The named groups do; updates
in either catch-all require tracing the package through its parent dependency.

Dependabot assigns a version update to the first matching group. The
`remaining-npm` wildcard therefore stays after the named groups
and combines only otherwise unmatched direct and transitive updates. This
prevents separate incomplete lockfile repairs from deadlocking the
shipped-code advisory check. `security-fixes` applies the same all-npm grouping to
security updates, which GitHub does not combine with ordinary version updates.

### What gates a release after an npm update

Nothing here publishes. A merge only updates `main`. The store release runs
solely from a manually pushed `vX.Y.Z` tag, and that tag sits behind the manual
rehearsal in [releasing.md](releasing.md)—real Chrome and Firefox profiles, a
live owned capture through the native toolbar action, native popup
presentation, Firefox for Android.

Copied-runtime changes now run both hardware-GPU terrain verifiers before the
stable Chrome and Firefox required checks can pass. The comparison reads the
resolved Chart.js, Marked, and MapLibre versions from the base and proposed
lockfiles; additions and removals count as changes, and an unreadable base fails
closed. The browser jobs refuse software WebGL and exercise the real copied
MapLibre modules in hidden Chrome and Firefox.
Browser-tooling changes (Playwright and its core), source or script changes,
manifest changes, and changes to the test workflow also require these GPU checks.
That keeps a fixture or graphics-backend regression from waiting unnoticed until
the next copied-library update.

The release rehearsal remains a gate because those focused GPU checks do not
visually inspect the report editor, charts, native browser UI, or live provider
surfaces. A dependency that breaks layout outside the terrain fixture can still
pass automation—see
[What each check can and cannot see](#what-each-check-can-and-cannot-see). Such
an update should not reach a store, and skipping the rehearsal removes the last
human check in the chain.

GitHub Actions bumps are the exception the rehearsal does not cover at all. They
change what CI itself runs, including the release workflow holding the Chrome
workload-identity and AMO credentials, and the rehearsal exercises the
extension rather than the workflow that publishes it. They stay grouped and
carry a longer cooldown, but they do **not** auto-merge; inspect the action's
upstream change and the workflows it reaches before merging one.

### How the merge happens

1. Dependabot opens a PR against `main`. The read-only `Test` workflow builds and tests the proposed change.
2. A finished npm PR test or successful queue sweep wakes `dependabot-auto-merge.yml` through `workflow_run`. It checks out the trusted default-branch revision and reads PR metadata through GitHub's API.
3. The merger scans open Dependabot npm branches in this repository. A qualifying PR is ready for merge and contains current `main`. Beyond `main` it holds exactly one Dependabot commit, plus any merges of `main` that the queue sweep added, all signed by GitHub. Every changed file must be a modification to the root `package.json` or `package-lock.json`. Drafts and GitHub Actions updates stay manual.
4. The latest `Test` run for that head must have succeeded: either the PR's own run for the same PR and base, or the run the sweep started on the branch. GitHub ignores the checks of such a dispatched run, so the merger reports each required check as a commit status, but only when the job of that name passed in the run it verified. The unapproved pull-request run keeps such a PR `unstable`, which the merger accepts only when the commit's combined check result is a success. GitHub's merge endpoint checks the expected head SHA atomically and enforces the live ruleset. A new commit needs fresh verification. Each scan merges at most one update.
5. After GitHub confirms a merge, the workflow dispatches `dependabot-merged` to run full `Test` verification on the current default-branch revision. A later scan can recover a missed dispatch when the bot's merge is still the tip of `main` and has no push or dispatch verification. A newer tip supersedes the old revision.

The ruleset does not require a pull request, so ordinary work still commits
straight to `main`. Dependabot goes through a pull request because that is the
only way it proposes changes, and the required checks apply to its merge either
way. Merge commits are enforced in repository settings rather than by the
ruleset—squash and rebase merges are disabled.

### Keeping the queue moving

The ruleset requires a branch to contain current `main`, but Dependabot rebases
only for a conflict or a newer release, and it refuses `@dependabot rebase` from
the Actions account. The queue sweep therefore updates branches itself. It runs
on pushes to `main`, after each automatic merge, when `Test` fails on `main`,
every six hours, and on manual dispatch.

It first reruns the failed jobs of every current update whose only failures are
jobs GitHub cancelled, usually because no macOS runner was free. It stops after
eight attempts and reports the update. These retries do not wait for other updates: a tested update that
waited could be overtaken by a merge and need a full run again.

If it retried nothing and no update that could still merge is running checks, it takes the first
step that applies:

1. Start `Test` on a current branch that has no test run.
2. Merge `main` into the oldest behind branch and start `Test` there. The merge
   message carries `[dependabot skip]`, which lets Dependabot still replace the
   branch when it conflicts or a newer release arrives.

Separately, the sweep covers `main` itself. When the newest `Test` run there failed
only because GitHub found no runner for some macOS jobs, it reruns those jobs and
the summary checks that need them, up to eight attempts, then reports the run. A
test job that started is never retried there, so a real failure or timeout stays
red. This does not hold up the steps above. A run completed this way does not
count as release evidence; see [releasing](releasing.md).

GitHub holds the pull-request run of a push made with `GITHUB_TOKEN` for approval,
and a run dispatched with that token emits no `workflow_run` event when it
finishes. So the chain is dispatched at every link: the sweep starts `Test`, the
last `Test` job wakes the merger, and the merger starts the next sweep. That
job, and the one that wakes the sweep when `main` fails, hold an actions-write
token but run no repository code. The held run stays
listed on the pull request and can be ignored. No personal token is involved.

A single issue, **Dependabot auto-merge needs attention**, reports updates stuck for three days, updates or `main` runs out of retries, and steps GitHub refused. The sweep closes the issue when the list clears. A push or scheduled sweep also wakes the merge workflow so already-green updates can proceed after a missed event.

GitHub's **Automatically delete head branches** setting is enabled, but a missed
deletion otherwise has no retry, and GitHub can skip it without reporting why
even for an unprotected branch. A separate `cleanup-branches` job in the same scheduled workflow retries cleanup
with its own token, separate from the queue job's.
It considers only same-repository Dependabot PRs merged into `main`, paginates
all branches and PRs, and leaves branches used by any open PR alone. A branch
must still match the merged PR's exact head and be an ancestor of the observed
`main` commit. A SHA lease rejects deletion if the branch moves after inspection.
Forks, protected branches, changed tips and squash/diverged heads stay manual.
The schedule is necessary because a merge performed with `GITHUB_TOKEN` need
not trigger another workflow run; a closed-PR trigger alone cannot ensure cleanup.

Cleanup closure ledger:

- **Fixed and verified:** deleted the two remote tips fully contained in `main`
  using exact SHA leases; cleanup/queue regression tests and a live metadata-only
  cleanup run passed. Oversized PR bodies are projected away inside `gh`.
- **Intentionally not changed:** native automatic deletion remains enabled;
  unmerged branches, merge provenance gates and required checks are preserved.
- **Changed but not fully proven:** the scheduled cleanup job has not yet deleted
  a surviving merged branch with its Actions token. The original native deletion
  omission remains unexplained by GitHub's exposed metadata.

### What still stops a bad merge

For npm updates, three automated controls remain:

- **The four required checks.** A bump that breaks the build, the tests, or
  either browser smoke never merges. A copied-runtime version change also has
  to pass hidden hardware-GPU terrain checks in both browsers before the Chrome
  and Firefox statuses succeed.
- **Cooldown.** npm version updates wait 3, 7, or 21 days by semver level, which
  lets an ecosystem find a bad release first. Security updates ignore cooldown
  by design and arrive immediately.
- **Complete branch provenance.** The trusted merger verifies every signed commit on the branch, its ancestry, the changed paths and the latest test run. The merge request names the verified head SHA.

GitHub Actions updates add a fourth control—a person—because the extension tests
cannot establish that a new action implementation handles release credentials
safely.

### Why the action pins are annotated the way they are

Every `uses:` line pins a full commit SHA and carries its version as a **trailing
comment on the same line**:

```yaml
uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
```

That position is load-bearing, not style. Dependabot rewrites the SHA and the
trailing comment together, but it will not touch a comment on the line above—so
annotations written above the pin silently claim a version the SHA no longer is.
This repository learned that on the first automatic Actions merge, which left
seven pins reading `v7.0.0` above a v7.0.1 SHA. Keep new pins in the trailing
form.

`browser-actions/setup-firefox` and `setup-geckodriver` are the exception.
Dependabot tracks them SHA-to-SHA and reports no version, so nothing it does can
maintain an annotation for them. Their comments stay above the pin and say so.
In every case the SHA is the truth and the comment is a hint.

### Turning it off

Delete `.github/workflows/dependabot-auto-merge.yml`. Every update then waits
for a human, and the checks are unaffected. Mark a single PR as a draft to hold it for manual handling.

## What each check can and cannot see

- `npm test` builds `dist/` first and runs pure logic and Node-side state;
  `npm run verify -- dom` evaluates the shipped bundles in hidden Chromium and
  Firefox fixture pages. Neither exercises the real manifest — execution
  worlds, injection order, and the live service-worker lifecycle are invisible
  to them.
- `npm run test:scale` keeps the expensive 4,145-row ascent fixture,
  100,000-point GPX completeness case, 100,000-point/5,000-peak analysis, and
  1,500-entry favorite render/search/backup path and 1,200-photo library out of
  the fast local loop. The photo case accounts for the editor's startup resume
  lookup while retaining two transactions per library filter or page render.
  Scale files run sequentially so their timing gates do not compete with other
  CPU-heavy fixtures in the same runner.
  The capture case checks summit identities and protected reduction anchors,
  internal cancellation checkpoints, and three complete CPU samples. Every
  sample must satisfy correctness and yielding checks. The median must stay
  below 15 seconds, and any sample at or above 30 seconds fails; a 120-second
  test deadline bounds hangs. CPU timing covers detection, reduction, and draft
  calculation rather than assertion overhead. Logs retain all samples, phase
  CPU, wall time, yields, and range. CI and release use Node 24 on Ubuntu 24.04.
  Cooperative timer waits and runner descheduling are not CPU consumption. It still
  cannot prove native renderer responsiveness or the live MV3 message scheduler.
- `npm run verify -- provider-performance` measures native `DOMParser` and
  extraction for synthetic 1,000-, 5,000-, 20,000-, and 100,000-point GPX,
  including a Garmin-shaped export with extensions, plus early
  over-limit rejection in hidden Chrome and Firefox. It blocks network and does
  not estimate provider latency or slower hardware. The parser remains
  synchronous; this gate does not measure peak memory or cancellation latency.
- `npm run verify -- provider-contracts` routes sanitized provider-shaped pages to
  the exact Garmin and Strava HTTPS origins, intercepts every request, and
  exercises ownership, loading, sign-out, localization, navigation, Garmin
  session mode, response redirects, rate limits, and challenge markers in
  native browser DOM/fetch implementations. It proves the checked fixture
  contract only—not current live markup, endpoints, sessions, or challenges.
- `npm run verify -- capture-popup` opens the real unpacked Chrome action popup
  without a viewport override and asserts its 390px width in light/dark over
  tabs at 100% and 200% zoom. This catches viewport-dependent CSS that collapses
  browser autosizing. It also runs every recovery family using the shipped
  bundle and styles in hidden Chrome and Firefox at 390×600 CSS pixels,
  including 2x pixel density (which is not browser zoom). CI runs both gates.
  These checks prove sizing, action mapping, and content containment, not visible
  popup chrome, dismissal, browser focus, or screen-reader speech. Firefox's
  native toolbar autosizing is not exercised by this verifier.
- `npm run verify -- capture-flow` invokes Chrome's real toolbar action with the
  unmodified extension, so the provider adapter receives the same temporary
  `activeTab` grant as a user click. Garmin and Strava fixtures go through
  ownership, export, summit lookup, results, and one draft Preview without Save.
  Failure cases cover the privacy gates and recovery actions; held exports
  exercise cancellation, restart, and popup reopening without duplicate work.
  Use `node scripts/verify-capture-flow.mts --fresh-profiles 3` after a build
  to repeat the full suite with independent profiles, servers and certificates;
  CI requires three and alternates the first provider. Native click/submit/invalid
  state and browser/server POST stage counters are bounded and omit field values,
  GPX, filenames, cookies and URLs. Set `BPB_CAPTURE_FLOW_ARTIFACTS` to retain JSON
  on failure. The Preview deadline remains 15 seconds. This improves diagnosis;
  the original intermittent timeout is still unresolved.
  This proves the fixture flow, not current live provider compatibility.
- `npm run verify -- capture-readiness` exercises the real worker and Peakbagger
  page helper with a parsed, signed-in page whose image never finishes loading.
  It also delays the first response in an automatically created helper tab to
  exercise its uncommitted URL state. Both paths must progress past session
  verification, clean up completed helpers, and block GPS export when signed out,
  including a live response that disagrees with stale signed-in page links. The provider adapter
  and its host permission exist only in a disposable test extension; no live
  provider compatibility, native popup behavior, or browser focus is established.
- `npm run lint` first checks undeclared names, unused bindings, and unsafe
  equality in source without rewriting it, then checks the built extension
  package. Neither lint stage establishes browser behavior.
- `npm run verify -- terrain` and `npm run verify -- terrain firefox` render the true MapLibre
  frame on a reported hardware GPU, but their
  analyzer showcases load the production settings bridge over stubbed extension
  storage and runtime APIs. Mapterhorn requests are intercepted with a synthetic
  CORS-enabled DEM. These checks exercise the real bridge protocol but not the
  actual extension manifest, worker lifecycle, settings storage, or live terrain
  service.
- `npm run verify -- terrain lod` measures which elevation level each visible pixel is
  actually drawn from, on the same real GPU frame, so the tilt detail behaviour is
  a number rather than an impression. It generates continuous 512-pixel DEM
  tiles as lossless WebP through the locked Playwright toolchain, preserving
  every Terrarium elevation channel and satisfying the production cache's MIME
  and byte validation. It adds a 140 ms delivery delay after fixture generation;
  encoding cost, tile sizes and provider latency do not model live Mapterhorn.
- The LOD probe uses MapLibre 6.13's custom terrain rendering hook to paint
  desired/actual DEM levels onto the mesh and count the resulting pixels.
  It replaces the removed private coordinate framebuffer. Samples contain the
  tile census and pixel read from the same painted frame; movement cannot be
  reported settled. This diagnostic replaces the imagery's appearance and
  therefore does not measure imagery quality, frame rate, or live Rainier
  elevation. Passing terrain/snow-map smoke alone does not prove LOD criteria.
- `BPB_LOD_DRAPE` picks which of the two shipped drape LOD settings that run
  exercises: `L_OS` (the default, full `(4, 3)`) or `L_OT` (thrifty `(6, 1.5)`,
  what OpenTopoMap and every live Leaflet layer get). Run both when touching
  either constant pair — the gap between them is the reason there are two. Its
  per-pitch census counts are stable; the sweep traffic total is not, so compare
  levels-against-ceiling rather than totals.
- Every fixture server — the terrain verifiers, `verify -- terrain lod`, and `showcase:render` — serves
  over **HTTPS on `www.peakbagger.com`**, with a self-signed certificate minted
  per run and deleted in teardown. This is a product constraint, not a
  preference: `src/peakbagger/peakbagger-request.ts` refuses any URL that is not
  `https:` on a Peakbagger host, and the GPX Analyzer fetches its track through
  that guard. See *A plain-HTTP fixture breaks these checks* below.
- `npm run verify -- browsers` loads the real Chrome and derived Firefox manifests.
  The isolated HTTPS fixtures exercise extension origins, execution worlds,
  worker/background startup, real storage, every manifest surface, store credit,
  report editing, filtering, the owner-only profile-backup entry point, tab
  grouping when supported, sender-bound draft handoff, native file assignment,
  exactly-once Preview, the no-Save boundary, a 1,500-entry favorite total and
  fuzzy search, a long settings-navigation jump, and native Buddy add/remove
  convergence under both removal policies. The profile-backup mount uses a
  fixture-only local credential and makes no GitHub request.
  Run it after touching `manifest.json`, bundle composition, execution worlds,
  the worker, or anything a content script relies on at load.
- `npm run verify -- packages CHROME.zip FIREFOX.zip` runs those same gates against minified store bytes
  and additionally pins Chrome's full-tab versus Firefox's inline Preferences
  manifest presentation.
- CI additionally supplies exact `CHROME_BIN` and `FIREFOX_BIN` paths to run
  the same hidden verifier against Chrome for Testing 128 and Firefox 152.
  Current-browser success does not substitute for either declared desktop
  floor, and neither desktop run establishes Firefox Android behavior.

The real-extension and terrain checks are hidden/headless and use an isolated
test profile. They establish browser loading, DOM behavior, and (for terrain)
the reported WebGL renderer; they do not establish browser-chrome focus,
window placement, permission-prompt appearance, or live Garmin/Strava DOM and
export behavior. The full-profile suites script list/edit/GPX responses and
GitHub commits; they cannot prove live Peakbagger challenge markers or GitHub
session behavior. Live provider and profile-backup verification therefore
remains a minimal, rate-limited manual release check in both browser families.
The Buddy scenarios also use validated synthetic Peakbagger pages; they do not
prove current live control labels, authenticated cookies, or report markup.

The runners open ordinary extension pages in hidden tabs; they do not establish
native popup size, browser-chrome focus, permission-prompt presentation, or the
toolbar click that grants `activeTab`. Those remain explicit release checks.

### Climber-list verification

The [climber lists guide](climber-lists.md) describes behavior; the
[archived ledger](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/ignored-climbers.md) records proof and release gaps.
Focused tests live in `test/favorites/`, `test/ascent/ascent-filter.browser.mts`,
`test/ascent/ascent-report-visibility.browser.mts`,
`test/background/climber-list-sync.test.mts` and
`test/options/options-ignored-backup.browser.mts`. They cover exact author evidence,
visibility/count composition, unknown/empty/error states, mutation races, bounded
files, reviewed replacements, three-way deletions/conflicts, ref retry, journal
recovery, cancellation and durable scheduling. Scale coverage includes native
4,145-row groups separately from the added empty-state row.

Both real-extension verifiers load the ignored profile/manager, peak report,
full/compact ascent list and individual-report fixtures. The detail fixture's
synthetic identities/media preserve the live validated Climber heading and report
cell boundary. HTTPS fixture routes add `peak.aspx?ignored=1`,
`climber/PeakAscents.aspx?compact=1` and `climber/ascent.aspx?ignored=1`.
Chrome also exercises the real packaged worker/client against a fully synthetic
GitHub Git Data endpoint, including an external ref race and unrelated root files.
No real backup repository is test scratch space.

Set `BPB_VERIFY_IGNORED_SCREENSHOT_DIR` to an existing output directory for light/
dark site and manager screenshots. `node scripts/verify-climber-list-ui.mts`
checks the real Settings bundle with synthetic worker replies, long names,
1,500-entry counts and a 200% equivalent reduced CSS viewport at DPR 2. It proves
layout, not live GitHub. Firefox logs measured CSS viewport dimensions; native
headless window limits may require test-tab zoom. Inspect those dimensions and
screenshots rather than treating requested outer window sizes as viewport proof.
Run build-owning npm commands sequentially in one worktree: concurrent build
publication can collide. All runners close only their disposable browser/profile.

After building, `node scripts/verify-climber-transitions.mts --checks=card-links`
checks the compact name card in hidden Chrome and Firefox at 390, 768 and 1280
pixels, both themes and normal/enlarged text, plus 320-pixel wrapping. It verifies
all-year ascent URLs, social links from existing profile evidence without new
requests, and anchored pending/error/details/check/recovery transitions. Worker
and profile replies are synthetic; use the real-extension verifiers for manifest
and worker integration. Set `BPB_JITTER_ARTIFACTS` to retain rendered screenshots.
`--checks=name-copy` covers the same matrix for copying the climber's name:
pointer, keyboard and fallback copies, a selection drag that leaves the card, long
names and stable geometry. It captures clipboard writes instead of making them.

Live read-only Peakbagger inspection confirmed the author/section adapters on
2026-10-01. Before release, validate two-device sync and interrupted operations
against an owner-authorized disposable GitHub repository. Browser-store builds,
minimum browser versions, Firefox Android, native focus/permission presentation
and screen-reader speech remain separate checks.

### A plain-HTTP fixture breaks these checks

`src/peakbagger/peakbagger-request.ts` refuses any URL whose protocol is not
`https:` or whose host is not `peakbagger.com`/`www.peakbagger.com`, before it
fetches anything. That guard is a security property and must not be relaxed to
suit a test. The GPX Analyzer fetches its track through it, so a fixture served
over `http://localhost` makes the extension refuse *its own fixture*:

- the analyzer panel renders **"Better Peakbagger refused an invalid Peakbagger
  request."** instead of the chart,
- the route never loads, so the 3D toggle stays disabled with its
  "Available after the GPX route loads" title,
- `verify -- terrain` then times out on
  `Timed out waiting for page state: {"ready":false,"disclosureExists":false}`,
  `verify -- terrain firefox` on `Timed out waiting for Firefox terrain readiness`,
- and `showcase:render` succeeds while writing that refusal into the
  store-listing screenshots.

The failure looks like a broken renderer or a hung frame, and is neither. All
three scripts therefore mint a disposable self-signed certificate for
`www.peakbagger.com` with `openssl`, serve over `node:https`, map the hostname
to the local server (`--host-resolver-rules` in Chrome,
`network.dns.localDomains` in Firefox), accept the certificate for that launch
only, and delete the key and certificate in teardown.
`test/project/showcase.test.mts` fails if any of them regresses to HTTP, and
also asserts the product-side refusal is still in force — the fixtures follow
the product, not the reverse.

`openssl` must be on `PATH`; the scripts fail with
`Could not create the isolated HTTPS fixture certificate` if it is not.

## Packaging and release rehearsal

`npm run package` first replaces `dist/` with a minified, sourcemap-free build,
then asks web-ext to create the canonical Chrome archive. Derive the Firefox
archive from that exact ZIP so only `options_ui.open_in_tab` differs:

```bash
npm run package
npm run build:firefox -- web-ext-artifacts/better_peakbagger-X.Y.Z.zip web-ext-artifacts/better_peakbagger-X.Y.Z-firefox.zip
npm run release:verify-archive -- web-ext-artifacts/better_peakbagger-X.Y.Z.zip chrome
npm run release:verify-archive -- web-ext-artifacts/better_peakbagger-X.Y.Z-firefox.zip firefox
npm run verify -- packages web-ext-artifacts/better_peakbagger-X.Y.Z.zip web-ext-artifacts/better_peakbagger-X.Y.Z-firefox.zip
```

The archive verifier derives required runtime files from
`scripts/build-config.mts`; it rejects stale raw-source layouts and missing
bundles/vendor licenses. See [Browser store releases](releasing.md) for version,
tag, credential, and live-verification requirements.

Private custom-source verification: `npm run verify -- private-layers` runs both
hidden browsers. `node scripts/verify-private-layers.mts chrome --screenshots=PATH`
(or `firefox`) checks the actual Settings editor, masked editing, no private
values in public storage/backups, no requests before approval, forged
destination rejection, worker GETs to an HTTPS provider without CORS, and
BigMap parent/child plus hardware 3D paths. Credentials are synthetic. Disposable
test manifests pregrant the fixture host; native permission prompts and every
provider’s access/billing/referrer policies remain separate proof boundaries.

The focused onX check is `npm run verify -- onx`. It runs the real extension
in hidden Chrome and Firefox against HTTPS Backcountry and identity fixtures,
keeps the identity host ungranted, and checks silent/manual authentication,
slow startup, preview timeout, exact file delivery and transition geometry.
Native permission prompts and live signed-in onX behavior remain manual checks.
