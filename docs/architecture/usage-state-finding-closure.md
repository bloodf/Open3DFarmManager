# Usage state findings closure

Independent verification of findings 1–8 in
[the usage consistency review](usage-period-consistency-review.md).
All eight reported reproductions are closed within the scope below. This is
neither publication authorization nor final project acceptance.

## Exact source scope

Baseline integrated commit: `bae54d3073a2e6060fd2c530f3c75181d5662f7f`.
Verified checkout commit: `97fb7ec2e26af415f7fe71af62365e508112f1f8`.
Native worktree status identified the attached review checkout; Git supplied its
exact commit. No later fix head was supplied by native status. The intervening
commits changed unrelated architecture documents. Each source blob below is
identical at both commits and in the working files. These results do not approve
any future commit or changed source blob.

The query fix is present through `33918a207ab8c92207782af63d0e4b459b6fa2a5`;
the confirmed-write fix is present through
`b5251a0b19f950d25a4684de617dca2e47dbbdcf`.

| Consumed source                                    | Verified blob                              |
| -------------------------------------------------- | ------------------------------------------ |
| `apps/farm/app/pages/bobinas/uso.vue`              | `e52627f5f37b110b261be570494030e03408ef0a` |
| `apps/farm/app/pages/bobinas/relatorios.vue`       | `f86736522be2e952c759dceada1a1adc5cd1f3c1` |
| `apps/farm/app/composables/useSpoolFeaturePage.ts` | `97df6716b83b0fadd5f4916c7c7f574655cbb97b` |
| `apps/farm/app/utils/spool-usage-query-state.ts`   | `adbbdd1ecea86258897463108e6ed48c758b304e` |
| `apps/farm/app/utils/spool-usage-write-state.ts`   | `3db524b1380dc8a2d003fafbf60309c5a5ec67c4` |
| `apps/farm/app/utils/spool-features-format.ts`     | `d86a0e3361b566eff750cdc3b1b49a4dc986590c` |
| `apps/farm/app/utils/spool-library-format.ts`      | `3b92bf5071560ab8f834d4837e4d648109f4a0a2` |
| `apps/farm/app/utils/farm-request-guard.ts`        | `757b246d09846f6698e2b169e90b91608de58e9d` |
| `apps/farm/app/utils/printer-pages.ts`             | `d88f212d1ce3b1a06004e79505ba8bb44c626e47` |

## Probe method

A disposable Node probe compiled the real `uso.vue` and `relatorios.vue` script
and template with the installed Vue SFC compiler, then mounted each through a
Vue custom renderer. It exposed existing page bindings for direct handler calls.
It executed the actual `useSpoolFeaturePage`, query controller, write controller,
formatters, farm request guard and printer pagination helper. Only the farm
source, UI components, renderer host nodes and `$fetch` were stubbed. Deferred
fake-fetch promises controlled completion order. There was no replacement state
machine. Dependencies were reused read-only; nothing was installed.

The probe asserted page bindings, outgoing request arguments, rendered text and
link props. It finished with the literal `PASS consumed page probes`. Its scope
was one new exact probe file, executed directly with Node; no unchanged test file
or existing suite ran. Direct handler calls do not prove browser interaction,
focus behavior, dialog implementation, CSS, HTTP behavior or backend CSV bytes.

## Per-finding evidence

| Finding                                          | Exact reproduction and literal result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Disposition                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1. Apply drops metadata during save refresh      | After a confirmed manual POST, hold the printers refresh, invoke Apply, then release printers. Result: `printers=1`, `spools=1`, `canWrite=true`; status `Uso atualizado.`. The form was already closed. Metadata and result generations are independent.                                                                                                                                                                                                                                                                                                                 | Closed for the reported race. Correction uses the same `saveUsage` refresh path.  |
| 2. Draft selections relabel applied rows and CSV | Apply period/day with printer `p`, spool `1`, job `42`; edit draft to printer/week with `q`, `2`, `99`. Caption stays `Resumo por período (dia)`, first column `período`, rendered row `2026-12-01`. Request query is `{"printerId":"p","spoolId":"1","jobId":"42","groupBy":"period","period":"day"}`. Link stays `/api/farms/A/spool-library/reports/usage?groupBy=period&format=csv&period=day&printerId=p&spoolId=1&jobId=42`. Separately, changing a job draft to printer preserves `Trabalho #42`, column `trabalho`, and `groupBy=job` in CSV.                     | Closed for grouping, period and valid filters.                                    |
| 3. Held/failed reads look empty                  | Hold report fetch. Render contains `Carregando registros…` and no `Sem consumo registrado` or `Nenhum registro de uso`. Reject it. Result kind is `error`, rendered alert includes `Não foi possível carregar o resumo. Tente aplicar os filtros novamente.`, and neither empty message appears. Resolve a separate list/report pair with empty arrays: kind becomes `ready` and both empty messages appear.                                                                                                                                                              | Closed; loading, error and successful empty are distinct.                         |
| 4. Superseded Apply publishes success            | Hold request 1, fail request 2, then resolve request 1. Status remains `""`; error remains `Não foi possível filtrar o uso.`. Reverse outcome also passes: latest success followed by stale failure retains `Uso atualizado.` and error `""`.                                                                                                                                                                                                                                                                                                                             | Closed.                                                                           |
| 5. Reports export misnames day                   | Mount real reports page. Rendered link text is `Uso por dia (CSV)` and href is `/api/farms/A/spool-library/reports/usage?groupBy=period&format=csv&period=day`.                                                                                                                                                                                                                                                                                                                                                                                                           | Closed; day label matches day request.                                            |
| 6. Previous farm changes current messages        | Hold an Apply on A, switch to B and resolve it; repeat with a rejection after switching again. Both current status and error remain `""`. The real shared `page.act` also suppresses an older success after a newer failure and a rejection after a farm switch. A POST acknowledged after leaving its farm leaves current status/error `""`.                                                                                                                                                                                                                             | Closed for tested success and failure completions.                                |
| 7. Previous farm filters persist                 | Set all three filters, switch farms, and finish old work. Current filters are `{"printerId":"","spoolId":"","jobId":""}`; new report query is `{"groupBy":"printer"}` and CSV ends `?groupBy=printer&format=csv`, with no previous IDs. Grouping choice intentionally persists.                                                                                                                                                                                                                                                                                           | Closed.                                                                           |
| 8. Confirmed write becomes failed/resubmittable  | Manual POST succeeds; report refresh fails. Status is `Consumo de 3 g registrado na bobina #1.` and error is `Consumo salvo. Não foi possível atualizar os dados exibidos.`. Dialog is closed and grams is `""`; calling submit again leaves write count at `1`. Correction repeats with PATCH: status `Consumo corrigido para 4 g na bobina #1.`, same refresh warning, closed dialog, grams `""`, correcting record `null`, and write count `1`. Manual success followed by printers metadata failure also retains success and cannot POST again from the cleared form. | Closed for report failures in both forms and metadata failure in the manual form. |

## Concrete residual and limits

Entering job ID `abc` and applying still reports `Uso atualizado.`. The applied
snapshot retains `jobId: "abc"`, but the outgoing report query and CSV omit
`jobId` entirely. The probe asserted this mismatch. The digit check in
`usageQueryParams` also silently omits non-digit spool IDs. This is the existing
invalid-input behavior called out outside the original eight findings; it is not
fixed by this closure. No implementation change was made.

Gortex refused navigation because this linked worktree had no bound view.
Bounded text reads and blob comparisons supplied the evidence; no indexing or
daemon configuration changed. No browser, server, database, hardware, simulator,
security integration, e2e or final acceptance checks ran. Lint, typecheck and build
remain the native gate's responsibility and are not claimed as passing here.
Only this document's formatting and diff checks were run for delivery.

The local resource ledger records a clean Git baseline, pre-existing worktrees
and disk availability. The disposable probe and its bounded output are retained
outside the repository for reproducibility and the residual-input diagnostic.
No services or other runtime resources were created. No pre-existing dependencies,
worktrees, outputs or other edits were removed.
