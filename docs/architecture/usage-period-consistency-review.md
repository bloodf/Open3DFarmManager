# Usage period request, export and stale response review

Independent, bounded code review. It is not a publication authorization and not
a project acceptance.

## Pin

- Reviewed change: `30577297fc9a400ab0d3a9324d0625c788896f39`
  (`feat: select usage report period`), parent `ec28a83e`.
- Review head: `4d0d1ea1825bb8c853962ea094878413dd5ba7a9`. The page, helper,
  types, composables and server files named below are unchanged between the
  reviewed change and this head.

| File                                               | Blob       |
| -------------------------------------------------- | ---------- |
| `apps/farm/app/pages/bobinas/uso.vue`              | `a295c5ce` |
| `apps/farm/app/utils/spool-features-format.ts`     | `d86a0e33` |
| `apps/farm/app/utils/spool-features-types.ts`      | `749d34f0` |
| `apps/farm/app/pages/bobinas/relatorios.vue`       | `3601b019` |
| `apps/farm/app/composables/useSpoolFeaturePage.ts` | `cbb7ca09` |
| `apps/farm/app/composables/useSpoolLibraryFarm.ts` | `bba19a5b` |
| `apps/farm/server/services/spool-usage.ts`         | `34234e3c` |
| `apps/farm/server/storage/postgres-spool-usage.ts` | `66189d86` |

## Verdict

The request and CSV parameters match the server read contract. Rows from before
a failed load or a farm change are removed. Eight mismatches remain around how
the page reports state: findings 1 to 5 come wholly or partly from the reviewed
change, findings 6 to 8 are older behavior.

## What holds

Source proof, with the server files above.

- `loadUsage` sends `period` only when `groupBy` is `period`. Job, printer and
  filament report requests omit it. The record list request never carries
  `groupBy` or `period`.
- The select offers only `day`, `week` and `month`, the three values
  `usageReport` accepts. `usageQuery` on the server allows `groupBy`, `period`
  and `format`, and refuses unknown or repeated keys. The client sends neither.
- `exportHref` adds the same `printerId`, `spoolId` and `jobId` filters that the
  JSON requests use, adds `period` only for period grouping, and changes no
  other filter.
- `load` and `loadUsage` clear `records` and `report` before awaiting, so a
  failed request cannot leave earlier rows on screen. A response whose
  `requestId` is old returns without writing.
- On a farm change the composable's synchronous watcher calls `load` before its
  first await, which clears the old rows. When no farm remains, the page watcher
  clears them. In the probe, a held farm A response did not overwrite farm B
  rows, whether it later succeeded or failed.
- A failed initial load or farm change shows the page error state with
  "Tentar novamente".
- The reviewed change does not touch server guards, authorization or accounting.

## Findings

Each reproduction starts on `/bobinas/uso` with farm A loaded and job grouping.
"Held" means the request has not answered yet.

### 1. Apply during the refresh after a save drops page metadata (medium, new)

`load` and `loadUsage` share one `requestId`.

1. Submit "Registrar consumo manual" with a spool and `3` grams. The POST
   succeeds. Hold `GET /api/farms/A/printers` of the following refresh.
2. Close the dialog with "Fechar" while it is saving. Press "Aplicar".
3. Release the printers request.

Observed: `load` sees a newer `requestId` and returns, so `printers`, `spools`
and `canWrite` stay empty. The printer options are gone, "Registrar consumo
manual" and "Corrigir" are hidden, and the status says "Consumo de 3 g
registrado na bobina #1." Only a reload or farm change restores them. The
correction dialog takes the same path.

Owner: `uso.vue` (separate sequence for page metadata and usage rows).

### 2. Table and CSV follow different selections (medium, partly new)

Labels, columns, caption and `exportHref` read the form's current values, not
the values that produced the rows.

- Load job rows, choose "Por impressora", do not press "Aplicar". The job row is
  shown as "Sem impressora" under an "impressora" column. This relabeling
  predates the change.
- Apply "Por período" with "Dia", then choose "Semana" without applying. The
  table still holds day rows while the link is
  `/api/farms/A/spool-library/reports/usage?groupBy=period&format=csv&period=week`.
  The export link is new in the change. It matches the selection but not the
  table beside it. The filter fields behave the same way.

Owner: `uso.vue` (keep the applied grouping, period and filters with the report,
or clear the report when a selection changes).

### 3. A held or failed request is shown as an empty result (medium, new)

1. Press "Aplicar" and hold `GET .../reports/usage`.
2. Observed while held: "Sem consumo registrado" and "Nenhum registro de uso",
   with no busy indication.
3. Fail the request. Both empty states stay, saying that nothing matches the
   filters, next to "Não foi possível filtrar o uso."

Before the change the previous rows stayed. Clearing them is right, but the page
has no loading or failed state for a filter request.

Owner: `uso.vue`.

### 4. A superseded request still reports success (medium-low, new)

1. Press "Aplicar" and hold report request 1.
2. Press "Aplicar" again and fail report request 2.
3. Let request 1 succeed.

Observed: status "Uso atualizado." together with the alert "Não foi possível
filtrar o uso.", and both empty states. The stale call returns normally, and
`act` treats that as success.

Owner: `uso.vue` with `useSpoolFeaturePage.ts` (`act` must be able to skip the
messages of a superseded call).

### 5. Reports page names a period link that exports days (medium-low, new)

The shared label changed from "Por dia" to "Por período". `relatorios.vue` lists
every `GROUP_BY_OPTIONS` entry and calls `usageReportHref(farmId, option.value)`
without a period. Its link now reads "Uso por período (CSV)" and points to
`...?groupBy=period&format=csv&period=day`, with no way to choose another period.

Owner: `relatorios.vue` (name the day export or offer the three periods).

### 6. Farm A messages appear on farm B (low, older)

1. Press "Aplicar" on farm A and hold the report request.
2. Switch to farm B and let farm B load.
3. Fail the held request: farm B shows its own rows and "Não foi possível
   filtrar o uso." If it succeeds instead, farm B shows "Uso atualizado."

Owner: `useSpoolFeaturePage.ts`.

### 7. Filters carry over to the next farm (low, older)

Apply a farm A printer filter, then switch to farm B. Farm B is requested with
`?printerId=<farm A printer>` and the CSV link keeps it. That printer is not
among farm B's options. Numeric spool and job filters carry over the same way
and can match unrelated farm B records.

Owner: `uso.vue`.

### 8. A saved entry can be reported as failed and sent twice (medium, older)

1. Submit a manual entry. The POST succeeds.
2. Fail the report request of the refresh.

Observed: "Não foi possível registrar o consumo.", the dialog keeps its values,
and submitting again sends a second POST. The server's `record` creates a new
record ID for each POST. The correction dialog reports the same way. The
reviewed change adds empty states behind the dialog but did not introduce the
message or the retry.

Owner: `uso.vue` (`submitManual`, `submitCorrect`).

## Evidence and limits

- A disposable fake-fetch probe mounted the real `uso.vue` and
  `useSpoolFeaturePage` with a stubbed farm source, UI components and renderer.
  It reproduced findings 1, 2, 3, 4, 6, 7 and 8. Finding 5 is source proof.
- The probe calls form handlers directly. Closing the dialog while saving
  (finding 1) is source proof: `Dialog.vue` does not block it.
- No browser, database, server, existing test suite, lint, typecheck or build
  ran. `tests/unit/bobinas-usage-period.test.ts` was read, not run; it covers
  parameters and cleared rows, not findings 1 to 4.
- Not changed by the reviewed change and not counted above: period buckets are
  UTC dates; period CSV has only the bucket start date, with the same file name
  for day, week and month; non-digit spool or job input is dropped without a
  message; the record list has a smaller default limit than the report.
- Navigation gap: one bounded Gortex usage query timed out after 20 seconds.
  Call sites come from plain text search and direct reading.
