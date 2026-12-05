# Next spool usage slice: usage period selector

Status: proposed contract, read-only. Scope owner: [#1126](https://github.com/bloodf/Open3DFarmManager/issues/1126) (usage history, detail statistics and export row in [spooler-plugin-support.md](spooler-plugin-support.md)).

Pinned revisions:

- OpenFarm source: `51fcc4fbf7136f8c4ca8911aad5a7a17bc600cfa` (branch head when this scope was taken).
- Spooler reference: `bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030` (as cited in `packages/shared/src/orca-spooler/statistics-projection.ts`).

## Selected slice

Expose the period choice that the server already accepts for the usage summary grouped by period (`groupBy=period` with `period` = `day` | `week` | `month`) on the usage page. Today the page never sends `period`, so the summary is always daily, and the server's week and month grouping is unreachable from the UI.

This is one display behavior on an existing read-only endpoint. It creates no record, changes no ledger row and sends no command.

## Why this slice

| Candidate                                                   | Result                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `statistics-projection.ts` (Spooler Stats tab, `statsData`) | Rejected. Exported from `packages/shared/src/index.ts` and covered only by `tests/unit/orca-ports/statistics-projection.test.ts`; no product caller. Its input is Spooler's `history.json`, which OpenFarm does not store. Wiring it would require a guessed join between that file and the ledger. |
| `spooler-history-export.ts`                                 | Rejected. Already covered by CSV export on the usage report (`spoolUsageReport`, `format=csv`). Export parity needs its own design.                                                                                                                                                                 |
| Period selector on usage summary                            | Selected. Connected source, existing server validation, no new authority.                                                                                                                                                                                                                           |

## Evidence

- `apps/farm/server/storage/postgres-spool-usage.ts:306-312`: `usageReport` reads `groupBy` (default `filament`) and `period` (default `day`), and accepts `period` ∈ `day|week|month` only when `groupBy` is `job|printer|filament|period`; otherwise 400.
- `postgres-spool-usage.ts:329`: `groupBy=period` groups by `date_trunc(period, created_at)` in UTC. `period` is echoed only when `groupBy=period`.
- `apps/farm/server/services/spool-usage.ts:126`: `TEXT` whitelist already includes `period`; unknown query keys are refused with 400.
- `apps/farm/server/storage/postgres-spool-usage.ts:155`: `report-usage` dispatches to `usageReport` with the parsed query input (`spool-usage.ts` passes it through unchanged).
- `apps/farm/app/utils/spool-features-format.ts` (`usageReportHref`) is covered by `tests/unit/spool-features-ui.test.ts:141`; it currently emits `groupBy` and `format=csv` only.
- `apps/farm/app/pages/bobinas/uso.vue:44`: `groupBy` ref; `:68` `loadUsage` sends `{ ...query, groupBy }` only, with no `period`; `:309` the "Agrupar resumo" select.
- `apps/farm/app/utils/spool-features-format.ts:27`: option label `Por dia` for value `period`, which becomes wrong once week or month is selectable.
- `apps/farm/app/utils/spool-features-types.ts:37-47`: `UsageGroupBy` and `UsageReportRow.period` already typed as the server returns them.
- `tests/integration/spool-usage/usage.test.ts:241-247`: server-side `groupBy=period, period=month` is covered. No UI test covers period.
- Authorization boundary (unchanged): farm comes from the route parameter; the session is resolved server-side (`sealedSessionRecordId`); every query is filtered by `farm_id` in SQL; the endpoint is GET-only. The client supplies no farm identity.

## Contract

Inputs (client to existing endpoint `GET /api/farms/{farmId}/spool-library/reports/usage`):

- `groupBy` is one of `job`, `printer`, `filament`, `period`. The default stays `job` in the page.
- `period` is sent only when `groupBy` is `period`, with value `day`, `week` or `month`. Default `day`.
- Existing filter keys (`printerId`, `spoolId`, `jobId`) are preserved unchanged.
- No new query key, no new route, no new server behavior.

UI behavior:

- When "Agrupar resumo" is `Por período`, show a second select "Período" with options `Dia`, `Semana`, `Mês`, default `Dia`.
- Changing either select re-runs the existing report load through the page's existing action path. Success status and error copy stay as they are; failure shows the existing message `Não foi possível filtrar o uso.`
- Rows render the server `period` string verbatim as the group label. The summary caption reads the selected grouping.
- Empty rows use the existing empty state.
- Copy is pt-BR and keeps the existing `Por ...` labels for other groupings. Rename the `period` option label from `Por dia` to `Por período`.

Non-goals:

- CSV export href (`usageReportHref`) still carries no `period`. A follow-up must add it; this slice does not.
- No change to the statistics projection, ledger, assignment, RFID, command outcome or accounting logic.
- No automatic retry, no write, no cached client-side accounting.

## Mock literal acceptance

Use a mocked `featureFetch`; do not hit a database.

1. Set grouping to `period`, period to `week`, press `Aplicar`. Assert the report call is `featureFetch(farmId, 'reports/usage', { query: { groupBy: 'period', period: 'week' } })` (no filter keys because they are empty).
2. Set grouping back to `job`. Assert the query is exactly `{ groupBy: 'job' }`, with no `period` key.
3. Mock response `{ "currency": "BRL", "groupBy": "period", "period": "week", "rows": [{ "period": "2026-11-30", "records": 2, "grams": 12.5, "cost": 1.23, "unpricedRecords": 0 }] }`. Assert one row whose group label text is exactly `2026-11-30`.
4. Mock a 400 response to the period request. Assert the message `Não foi possível filtrar o uso.` and that prior rows are not presented as the new period.
5. Farm switch: load farm `A` with `period=week`, then switch to farm `B`. Assert the next request targets `B` and no row from `A` is rendered.
6. Assert the option labels are exactly `Dia`, `Semana`, `Mês` and the grouping label is `Por período`.

## Test plan

Run only exact changed test files, for example a new `tests/unit/bobinas-usage-period.test.ts` and the existing `tests/unit/spool-features-ui.test.ts` if it is touched. Do not run related, full or browser suites. Lint, typecheck and build are separate gates.

## Limitations and prerequisites

- No durable accounting authority is needed; this is display over the existing ledger report.
- Spooler detail-stats parity (`statsData`, low-stock period semantics, origin filter) is not part of this slice and has no OpenFarm data source for per-origin history yet.
- Hardware and end-to-end qualification are not claimed.
