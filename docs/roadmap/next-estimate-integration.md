# Next estimate integration: spool-backed material price projection

Issue: [#1128 — Print estimates: map calculator contracts to product integration gaps](https://github.com/bloodf/Open3DFarmManager/issues/1128) (open). Parent gap map: [calculator-plugin-support.md](calculator-plugin-support.md).

## Pinned revisions and ownership

- Product checkout: branch `orq/tpjl65/scope-next-estimate-integration-a1`, base `main` at `53397c9a`.
- Reference source: `bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc` (MIT). Source tree is not vendored here; only the ported helper and its parity test are evidence.
- Open PR check (read-only, this session): no open PR matched `1128`, `calculator` or `estimate`. No other agent claim was found for this slice.
- Gortex navigation was not used; findings come from bounded `rg`/`git` reads.

## Source contract: units and defaults

`apps/farm/app/utils/print-calculator/cost.ts` (ported, MIT attribution kept):

| Input                                                                                                         | Unit                                        | Source-side meaning                                          |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------ |
| `Material.pricePerKg`                                                                                         | BRL per kg                                  | Filament price; helper computes `pricePerKg / 1000 * grams`. |
| `Material.grams`                                                                                              | g per print                                 | Filament consumed per print job.                             |
| `printMinutes`                                                                                                | min                                         | Print duration; divided by 60 for hours.                     |
| `unitsPerPrint`                                                                                               | pieces                                      | Floored to integer, minimum 1.                               |
| `printerWatts`, `kwhPrice`, `printerCost`, `lifetimeHours`, `maintenancePerHour`, `laborPerHour`, `packaging` | W, BRL/kWh, BRL, h, BRL/h, BRL/h, BRL/piece | Printer and labor cost terms.                                |
| `failurePct`, `taxPct`, `pricing.pct`, `channel.feePct`                                                       | percent                                     | Capped/validated by helper.                                  |
| `channel.feeFixed`                                                                                            | BRL per piece                               | Fixed channel fee.                                           |

Negative or non-finite numbers are silently clamped to `0` by the helper (`n()`), so a projection must reject bad input **before** calling `calculate`.

Operator-entered values vs source defaults: `apps/farm/app/pages/tools/print-calculator.vue` initializes `grams: 20`, `pricePerKg: 130`, `printMinutes: 120`, `watts: 120`, `printerCost: 3000`, `lifetime: 4000`, etc. These are the reference example values, not farm data. They must never be presented as a farm material, printer, or price.

## Farm data contract (read-only source)

- Spool/filament form fields are in `apps/farm/app/components/spool-library/SpoolFormDialog.vue` (`Peso inicial (g)`, `Preço`) and `FilamentFormDialog.vue` (`Preço`). The price field has **no unit label**.
- Server cost rule, documented in `apps/farm/server/storage/spool-features-types.ts:80` and implemented in `apps/farm/server/storage/postgres-spool-usage.ts:64-66`:
  `cost = COALESCE(spool.price, filament.price) / COALESCE(spool.initial_weight, filament.weight) * grams`, `NULL` when price or weight is missing or the weight is zero.
- Read endpoint already used by the spool library page: `GET /api/farms/{farmId}/spool-library/spools` (called from `apps/farm/app/pages/bobinas/index.vue:153`).

## Missing workflow: read-only material projection for the calculator

Gap: the calculator's only material is the hardcoded `'Filamento'` entry in `print-calculator.vue`. No page path reads a spool, so the calculator cannot show an estimate for a farm spool.

Proposed read-only projection (one slice):

- Pure function in a new file, `apps/farm/app/utils/print-calculator/spool-material.ts`: input = one spool row with `price`, `initial_weight`, and nested `filament.price` / `filament.weight`; output = either `{ status: 'ok', material: { name, pricePerKg } }` or `{ status: 'unknown', reason }`.
- `pricePerKg = effectivePrice / effectiveWeightG * 1000`, using the same fallback order as the server rule above.
- `grams` stays operator-entered; the projection never sets grams.
- Page wiring: `print-calculator.vue` loads the spool list read-only and lets the operator pick one spool. Real caller stops at the page: no spool fetch or selector exists today, so wiring stops at `print-calculator.vue` `materials: [{ name: 'Filamento', … }]`.

Unknown states (no fabricated default; the page shows the reason, pt-BR, and keeps the manual field):

- price missing on spool and filament → unknown, "Preço do filamento não informado."
- weight missing or `0` on spool and filament → unknown, "Peso do filamento não informado."
- negative or non-finite price/weight → unknown, "Valor inválido."

### Literal mock acceptance (pure function, no network)

| Case | Input (spool / filament)                                                  | Expected                                            |
| ---- | ------------------------------------------------------------------------- | --------------------------------------------------- |
| A    | `price: 130, initial_weight: 1000` / `filament.price: null, weight: 1000` | `ok`, `pricePerKg: 130`                             |
| B    | `price: null, initial_weight: null` / `filament.price: 120, weight: 500`  | `ok`, `pricePerKg: 240`                             |
| C    | `price: null` / `filament.price: null`                                    | `unknown`, price reason                             |
| D    | `initial_weight: 0` / `filament.weight: null`                             | `unknown`, weight reason                            |
| E    | `price: -1, initial_weight: 1000`                                         | `unknown`, invalid-value reason (helper not called) |

Exact-file test target: `tests/unit/print-calculator/spool-material.test.ts` (new), importing only `apps/farm/app/utils/print-calculator/spool-material.ts`.

## Product prerequisites (must be answered before implementation)

1. Confirm the spool and filament `Preço` fields are total BRL per spool/filament, with weight in grams. Form labels do not state this; the projection above follows the server rule, not a verified product statement.
2. Confirm the calculator may read the spool list (`spool-library/spools`) from its page, including the permission scope and farm selection.
3. Confirm whether the selected spool's price should replace the hardcoded `pricePerKg` 130 in the page, or sit beside it.

## Out of scope

- New pricing or commercial policy (markup/margin defaults, channel catalogs, taxes).
- Saving or sharing estimates, accounting or spool usage history, cloud services.
- Printer selection or Connector data.
- Multi-material and per-print extras wiring (already listed in the parent gap map).
- Reimplementing the reference source.

## Limitations

- Source tree not present here; reference behavior is limited to the ported helper and its two-case parity test (`tests/unit/orca-ports/print-calculator.test.ts`).
- No page-level test exists for the calculator.
- Deferred per project rules: browser/e2e, Postgres, Go, RTSP and final acceptance suites. Lint, typecheck and build are owned by the gate process.
