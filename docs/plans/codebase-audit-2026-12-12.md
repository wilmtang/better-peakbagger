# Codebase audit and remediation, December 12, 2026

Reviewed the local main branch starting at `f2dfa568` through the final runtime
change at `fb827b6e`. The review sampled risk across capture, the worker and
storage, Peakbagger pages and editors, backup, settings, maps, terrain,
weather and other providers, browser integration, build tooling, tests and
release workflows. Three independent reviewers examined those areas and
reviewed fixes. The review prioritized data loss, ownership, privacy,
incomplete results and recovery. It did not inspect every line or exercise
every provider, UI state, release job or third-party dependency.

## Fixed and verified

Each row names the local fix and the behavior demonstrated by regression
checks. The tests reproduced the failure before the change. Live integration
limits follow separately.

| Change | Evidence |
| --- | --- |
| `dddd7186` Report recovery | Mode changes and leaving an untouched form preserve a differing draft. A discarded draft stays deleted. 80 browser cases plus the unpacked Chrome draft ownership check. |
| `eec054fb` Profile backup and cleanup | Incomplete, mis-scoped or inconsistent owner lists stop cleanup. Sorted tables and the empty fixture remain usable. 74 browser cases. |
| `b74d1c28`, `3ab696da` Multi-summit capture | Worker tests cover repurposed and loading tabs, existing ascent edits, replacement and reuse with a saved form still open. The Chrome multi-summit check exercised three fixture ascents each for Strava and GPX upload. |
| `3a741614` Garmin intake | With 199 items, one slot fills, the page resumes after removal, and receipts prevent duplicate preparation. Foreign ownership still rolls the page back. 48 import tests. |
| `51b64dd4` Photo backup | The next backup keeps the newer remote deletion even with a matching base signature. Two deletions converge and a later restore remains possible. 10 backup tests. |
| `5aa0bad5`, `0b2449bc` Bulk photos | Month-end and leap-day cutoffs clamp to the target month. Selection skips replaced revisions even after a failed thumbnail refresh. 14 library tests and 14 browser selection cases. |
| `859ec6d2` Favorites scale fixture | Copying the iframe message at the worker stub boundary preserves the full payload assertion and removes a cross-realm prototype mismatch. The full scale run passed. |
| `916738c3` Slope inspection | A partially covered viewport permits no fetch for an uncovered click. Tests include territories and both date-line representations. 22 browser cases. |
| `81017a44` Peak markers | Missing or blank coordinates are rejected while real zeroes survive. 40 browser cases. |
| `29f2382a` Text reads | A stalled cancellation cannot hide a declared size error. Fallback body and file readers discard cancelled results. 14 tests. |
| `0749bcdb` Settings files | The importer accepts 20 private layers with 16 vector rules and 12 parameters each. An oversized UTF-8 file is refused before download. 71 file and transfer tests. |
| `fb827b6e` Theme startup | A throwing storage getter permits system-theme initialization, sync reconciliation and later changes. 18 browser cases. |

Post-fix review added coverage for discarded drafts, incomplete owner lists,
loading tabs, saved confirmations, failed thumbnail reads and the date line.
The final peer reviews reported no remaining blockers in the reviewed changes.

The final runtime tree passed `npm test` (2,412), `npm run typecheck`,
`npm run lint` (10 existing, allowlisted web-ext warnings) and indexed
TypeScript policy. The scale run passed 8 Node and 12 browser cases at
`859ec6d2`. Browser counts above combine both engines per targeted suite.
The targeted runs used hidden Chrome 159.0.8154.6 and Firefox 159.0 at
1000×760. Full extension checks passed on the integrated tree in hidden
Chrome 159.0.8154.6 and Firefox 162.0 with a 1000×760 base viewport and
page restoration. The report conflict view was inspected at 1000×760 light
and 375×760 dark. The verifiers finished and the process and temporary
directory check found no remaining browser or profile owned by this run.

## Intentionally not changed

- Manual review and Save, provider permission boundaries, credential opt-in,
  and the 1 MiB settings-file limit remain in force. Only the structural node
  budget increased to accommodate duplicated public and private definitions.
- The fallback text readers cannot stop a platform `text()` call that never
  resolves. Callers still own request deadlines.
- No live uploads, GitHub mutations, account changes, releases, history
  rewrites or reconciliation with the diverged upstream branch were attempted.
  Existing verifier backlog remains in the repository follow-up ledger.
- Dependency advisory status is unknown. Automatic approval review rejected
  the networked `npm run audit:ci` because it would send potentially private
  dependency metadata to the registry. `npm ls --offline --all` passed and
  establishes local dependency consistency only.

## Changed but not fully proven

- Profile checks used masked fixtures. Validate the exact all-years owner
  markup on the live site, including a literally header-only empty table.
  The empty test retains a year heading. Unknown shapes stop cleanup.
- Worker and storage tests simulate Garmin, GitHub and concurrent edits.
  Browser tab lookup and navigation are separate calls. A navigation that
  begins between them remains possible. True cross-device sync and two live
  IndexedDB tabs were not exercised.
- Browser checks used isolated fixture profiles. They do not establish
  native window placement or focus, actual first paint under browser storage
  restrictions, or the layout of every recovery message under zoom. No GPU
  or WebGL renderer assertion was part of this audit.
