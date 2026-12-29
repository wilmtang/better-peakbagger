# Better Peakbagger developer documentation

Start with the [architecture and design guide](architecture.md). It contains the
runtime diagram, trust boundaries, module ownership, and deep dives for every
shipped subsystem.

## Maintained guides

- [Architecture and design](architecture.md) — current runtime topology,
  invariants, feature ownership, and deep dives.
- [Development](development.md) — build, test, browser, dependency, and package
  workflow.
- [Peak and ascent card conventions](card-conventions.md) — shared appearance,
  settings, lifecycle and stability rules, plus each surface's mounting,
  movement, disclosure and verification contract for every agent.
- [Weather](weather.md) — peak forecasts/history, ascent archives, experimental
  summit clouds, AQI, API calls by user action, quota, validation and audit ledger.
- [Browser store releases](releasing.md) — release checklist and the manual
  checks that automation cannot establish.
- [Privacy and data handling](../PRIVACY.md) — canonical public disclosure and
  field-level data boundaries.

## Focused design notes

These are living documents. Update them with the implementation when their
subsystem changes.

- [Design language](design-language.md)
- [Trip-report editor: markup, Markdown, and safety](trip-report-editor.md)
- [Photo topo editor, ImgBB upload, and local library](photo-topo-editor.md)
- [GitHub backup: ascents, TRs, root files, and recovery](github-ascent-backup.md)
- [Settings storage, export, and sync](settings-storage-and-sync.md)
- [Climber lists, quick actions, and report visibility](climber-lists.md)
- [Gaia saved-GPX handoff](gaia-import.md)
- [onX Backcountry saved-GPX handoff](onx-import.md)
- [CalTopo saved-GPX handoff](caltopo-import.md)
- [Peakbagger native map types](peakbagger-map-types.md)
- [3D map architecture and runtime contract](3d-map.md)
- [Peakbagger peak dots on 3D terrain](3d-peak-markers.md)
- [Chart times in the climb's local timezone](mountain-local-time.md)
- [Sun and Moon planning](sun-position.md)
- [Dark-mode startup without a light-page flash](dark-mode-flash.md)
- [`verify -- chrome` flakes under machine load](verify-extension-load-flake.md)
  — what was measured, and the timeout that was wrongly blamed

## Document lifecycle

- [Active plans](plans/) are for approved work that has not shipped. A plan is
  not a source of truth for runtime behavior.
- Completed plans, audits, experiments and point-in-time research are removed
  from the tree; the [archived records](plans/README.md#archived-records) index
  links each final version by GitHub permalink. They may contain stale file
  names, commands, or assumptions.
- Shipped behavior must be reflected in the architecture guide and, where the
  subject warrants it, one focused design note. Do not leave the only accurate
  description inside a completed plan.
