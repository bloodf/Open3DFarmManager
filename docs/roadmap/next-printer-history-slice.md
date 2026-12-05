# Next printer history slice: filament usage on OpenFarm job history rows

Tracking: [#1136](https://github.com/bloodf/Open3DFarmManager/issues/1136). Parent audit: [job-history-integration.md](job-history-integration.md). This is a read-only presentation slice. It is not release, hardware, or project-completion evidence, and it does not close the identity, acknowledgement, or dispatch gaps listed in the parent audit.

## Selected gap

The OpenFarm job history already persists and returns filament usage, but no caller presents it.

| Layer               | Current behavior (pinned to this worktree's source)                                                                                                                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connector telemetry | `packages/farm-protocol/src/state.ts` defines `FilamentUsage` as `{ tool, millimetres?, grams? }`.                                                                                                                                                                                                                                    |
| Farm record         | `apps/farm/server/services/job-history-core.ts` `jobsFromEvents` copies `lastJob.filamentUsage`, or falls back to `filamentUsedMillimetres` as `{ tool: 'unknown', millimetres }`, into `JobRecord.filamentUsage`.                                                                                                                    |
| Storage and API     | `apps/farm/server/storage/job-history-store.ts` persists `filament_usage` and returns `filamentUsage` on each `JobHistoryRow` when non-empty. `apps/farm/server/services/job-history.ts` passes `jobs` through unchanged.                                                                                                             |
| Client type         | `apps/farm/app/utils/job-history-view.ts` `JobHistoryItem` has no `filamentUsage` field, so the value is dropped at the client boundary.                                                                                                                                                                                              |
| Presentation        | `jobHistoryRow` (used by `apps/farm/app/pages/historico.vue`) and `mergeHistory` (used by `apps/farm/app/components/printer-detail/HistoryPanel.vue` through `history-view.ts`) do not emit any filament field. The printer-level "Filamento" total in `HistoryPanel.vue` comes from the Moonraker `totals` query, not from job rows. |

The gap is a missing projection and a missing caller, not an inferred lifecycle state. The value is taken from the printer's own `lastJob` snapshot for a finished job, so it is not a completion signal, a spool booking, or a material-use acknowledgement.

## Boundaries

- **Read-only.** No new query, polling, background service, or Connector command. The slice only renders fields the API already returns.
- **Identity.** A row is shown with the filament of the OpenFarm job it came from. A Moonraker-only row (`source: 'moonraker'`) has no OpenFarm record and shows `Sem registro no OpenFarm` instead of a filament value. Matching remains the existing `mergeHistory` rule (same file, end within `HISTORY_MATCH_TOLERANCE_MS`).
- **Not a booking.** The label describes the usage recorded by the printer job. It must not say the spool was reduced, booked, or acknowledged. Spool booking stays in `apps/farm/server/services/spool-usage-ledger.ts` and is tracked by [#1079](https://github.com/bloodf/Open3DFarmManager/issues/1079).
- **Unknowns stay unknown.** Missing or empty `filamentUsage` shows `Não informado`. A `tool` of `unknown` is not shown as a tool name.
- **Farm and printer views match.** Both `historico.vue` and `HistoryPanel.vue` use the same formatter, so the same row shows the same filament text.

## Proposed unit

Add one pt-BR filament text per OpenFarm job row and show it in both existing history views.

Files (owned by this unit):

1. `apps/farm/app/utils/job-history-view.ts`
   - Add `filamentUsage?: { tool: string; millimetres?: number; grams?: number }[]` to `JobHistoryItem`.
   - Add `jobFilamentText(usage)` that returns `Filamento registrado: <m> m` from the summed `millimetres` (formatted with `filamentText` from `history-view.ts`, or the same one-decimal rule), with grams appended as `· <g> g` when present, and `Não informado` when no usable values exist. Ignore non-finite and negative values.
   - Add a `filament` field to `jobHistoryRow`.
2. `apps/farm/app/components/printer-detail/history-view.ts`
   - Add `filament: string` to `HistoryRow`. Set it from the matched or unmatched OpenFarm job in `mergeHistory`. Moonraker-only rows (no OpenFarm record) get the text `Sem registro no OpenFarm`.
3. `apps/farm/app/components/printer-detail/HistoryPanel.vue`
   - Render the filament text in the existing row markup, next to duration, with the same `aria-label` pattern as the library cell. Do not add a new column that breaks the mobile grid.
4. `apps/farm/app/pages/historico.vue`
   - Show `filament` in the row list. Reuse `jobHistoryRow`; do not duplicate the formatter.

Tests (exact files only, per AGENTS.md):

- `tests/unit/ui-job-history-boundaries.test.ts`: add cases to the existing `describe` for `jobHistoryRow`.
- `tests/node/ui-history-view-boundaries.test.ts`: add cases for `mergeHistory` carrying the OpenFarm filament onto `both` and `openfarm` rows.

Literal synthetic events for the tests:

```ts
// Connector snapshot -> farm record (job-history-core.ts)
{ kind: 'printer-state', state: { printerKey: 'printer-a', lastJob: {
  outcome: 'completed', filename: 'peca.gcode', endedAt: 1_763_553_600_000,
  filamentUsage: [{ tool: 'T0', millimetres: 1234.5 }] } } }
// expected row filament: 'Filamento registrado: 1,2 m'

{ kind: 'printer-state', state: { printerKey: 'printer-a', lastJob: {
  outcome: 'failed', filename: 'peca.gcode', endedAt: 1_763_557_200_000,
  filamentUsedMillimetres: 800 } } }
// expected row filament: 'Filamento registrado: 0,8 m'

{ kind: 'printer-state', state: { printerKey: 'printer-a', lastJob: {
  outcome: 'cancelled', filename: 'peca.gcode', endedAt: 1_763_560_800_000 } } }
// expected row filament: 'Não informado'
```

Expected pt-BR result strings and cases to assert:

- `jobHistoryRow` with the first event shows `Filamento registrado: 1,2 m`.
- Values with `grams` only show `Filamento registrado: 3,5 g`, and values with `millimetres` and `grams` show both.
- Negative, `NaN`, or missing values show `Não informado`.
- `mergeHistory` with a Moonraker `completed` job and a matching OpenFarm job carrying usage shows `source: 'both'` and the OpenFarm filament text.
- A Moonraker-only row shows `Sem registro no OpenFarm`; an OpenFarm-only row shows its own text.

Acceptance:

- The two exact test files pass under `npx vitest run tests/unit/ui-job-history-boundaries.test.ts` and `node --test tests/node/ui-history-view-boundaries.test.ts`.
- Existing assertions in both files stay unchanged.
- Lint, typecheck, and build run as separate gates before publication.

## Not in this unit

- Any change to `job-history-core.ts`, the store, the API, or migrations. The data already reaches the client.
- Material-use acknowledgement, retry, or booking reconciliation ([#1079](https://github.com/bloodf/Open3DFarmManager/issues/1079)).
- `JobRecord` identity linking for dispatched or slicer-originated jobs ([#1113](https://github.com/bloodf/Open3DFarmManager/issues/1113)).
- Organizer or Spooler history import, export UI, and embedder geometry.
- Playwright, browser, PostgreSQL, Connector integration, and final acceptance suites, which stay deferred under AGENTS.md.

## Limitations of this audit

- Source navigation used bounded `rg` searches. The Gortex graph was not used for this linked worktree.
- Dependencies are not installed in this worktree, so the owned formatter (`prettier`) was not run here. Lint and formatting must run in the gate.
- Pinned owner-plugin references were not re-read for this slice; the parent audit's pins still apply.
