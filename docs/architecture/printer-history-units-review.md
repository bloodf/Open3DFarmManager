# Recorded filament display review

Reviewed source head: `f65dbd82c6e8126557e773f09e48963f6605cc07` (2026-12-05). Documentation-only review; no implementation changes.

## Source and units

- `packages/connector/src/moonraker/normalize.ts:71` maps Moonraker `print_stats.filament_used` to `filamentUsedMillimetres` without converting to mass. `moonraker/subscription.ts:453` records it as `filamentUsage[].millimetres`.
- `apps/farm/server/services/job-history-core.ts:59` prefers recorded `filamentUsage`; its legacy fallback maps `filamentUsedMillimetres` to `millimetres`, with tool `unknown`.
- `apps/farm/app/utils/job-history-view.ts:4` accepts separate `millimetres` and `grams` fields. The formatter divides millimetres by 1000 for metres and displays grams directly. It neither derives grams nor assumes diameter/density; simultaneous units are independent totals, not evidence of agreement.
- A separate helper, `packages/connector/src/runtime/job-filament-usage.ts:8`, can calculate mass using selected-material diameter and density. This is not called by either display formatter; this review does not certify provenance of every stored grams value.

## Both views

- `apps/farm/app/pages/historico.vue:49` maps jobs through `jobHistoryRow` (`utils/job-history-view.ts:79`), which passes `job.filamentUsage` to `recordedFilamentText` at line 89.
- `apps/farm/app/components/printer-detail/history-view.ts:120` merges printer rows and OpenFarm records. Matched rows use `best.filamentUsage` (line 151); remaining OpenFarm rows use `job.filamentUsage` (line 172). Unmatched printer rows display `Sem registro no OpenFarm`; raw printer history is not treated as a mass source.
- Matching uses filename and end-time proximity; running rows cannot match. This is a display association, not a durable identity guarantee. Outcome/state is handled separately from filament formatting.
- Both templates interpolate `row.filament` as text and use it as the accessible label (`HistoryPanel.vue:109`, `pages/historico.vue:386`); no HTML rendering is involved.

## Literal probes through actual modules

Node 24 imported the actual TypeScript modules; no copied formatter or existing test suite was used. A failed job literal produced the same `Filamento registrado: 1,2 m` through global, matched-printer and remaining-OpenFarm mappings. An unmatched printer row produced `Sem registro no OpenFarm`.

| Input                                                    | Observed output                                                   |
| -------------------------------------------------------- | ----------------------------------------------------------------- |
| undefined or empty usage                                 | `Não informado`                                                   |
| 0 mm and 0 g                                             | `Filamento registrado: 0 m · 0 g`                                 |
| 1234.5 mm / separate 1234.5 g                            | `Filamento registrado: 1,2 m` / `Filamento registrado: 1.234,5 g` |
| null record, negative length, string mass, NaN, Infinity | `Não informado`                                                   |
| invalid negative plus valid 1000 mm and 2 g              | `Filamento registrado: 1 m · 2 g`                                 |
| 1 mm and 0.01 g                                          | `Filamento registrado: 0 m · 0 g`                                 |
| string numeric length and HTML-like mass/tool            | `Não informado`                                                   |

`ui-format.ts:1,89` fixes locale to pt-BR. Finite nonnegative numeric fields only are accumulated; zero remains known. Invalid entries are skipped, so mixed valid/invalid input yields a partial total without a warning. No arbitrary strings are coerced or echoed.

Concrete limits: small positive values round to displayed zero; `[MAX_VALUE, MAX_VALUE]` millimetres formats identically to `[MAX_VALUE]` because overflowing additions are silently skipped. The separate printer summary helper `history-view.ts:89` accepts `-1000` and returns `-1 m`; that helper is used for totals (`HistoryPanel.vue:51`), not recorded job rows.

The inspected formatters and mappings perform no consumption booking, network command, or command-completion inference. Filament presence does not establish a completed print or acknowledged command. This finding is limited to the inspected display path, not a system-wide safety certification.

Navigation: bounded Gortex queries failed to yield usable results (including a five-second timeout); bounded text searches were used without indexing. Validation: literal probes and owned-document whitespace/format checks only. No changed test files; lint/typecheck/build belong to the native gate. Browser, integration, database, security and final acceptance suites remain deferred under project rules.
