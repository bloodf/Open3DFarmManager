# Next estimate integration: spool-backed material price projection

Issue: [#1128 — Print estimates: map calculator contracts to product integration gaps](https://github.com/bloodf/Open3DFarmManager/issues/1128). Parent gap map: [calculator-plugin-support.md](calculator-plugin-support.md).

## Evidence pins and navigation

- Reviewed checkout revision: `21e777f3062714d3f7cace1eebece04d2634f1e4` (the actual HEAD for this review). The earlier `22c1bb6864d6f545fb46681ca7ce46f698f2c87c` note naming local `main` at `53397c9a` as its base is stale for this checkout; it does not identify the prepared source scope, previously identified as `51fcc4fb`.
- Calculator reference: `bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc` (MIT). Its source tree was not available in this checkout. The ported helper and two-case parity test are not complete primary-source evidence, so reference behavior remains unverified here. Preserve the MIT attribution if the port is used.
- Gortex is installed, but the query could not run because this worktree has no bound view. Its suggested repository reconciliation was not run; indexing and daemon changes are outside this task. The bounded source findings below use current checkout files.

## Verified product contracts

- Spool and filament forms store a numeric `price`; the visible label is only “Preço”. Filament form labels its net weight “Peso líquido padrão (g)”; the spool form records initial weight in grams. These UI labels do not establish the price's currency or whether it means total spool/filament price.
- Usage cost is calculated server-side as `(spool.price ?? filament.price) / (spool.initial_weight ?? filament.weight) * grams`, and is unknown when price or effective weight is missing or weight is zero (`apps/farm/server/storage/postgres-spool-usage.ts`, `apps/farm/server/storage/spool-features-types.ts`). This establishes the fallback and ratio used for usage accounting; it does not establish currency for the calculator or that stored price is a total purchase price.
- Usage responses carry the farm's configured currency. If no farm settings row exists, the server currently returns `USD`. That is a storage/reporting fallback, not evidence that all farm prices are USD, and it must not be copied as a calculator default.
- The print calculator currently accepts operator-entered `pricePerKg` and grams. Its price input and all displayed monetary results are explicitly BRL (`R$/kg`, `R$`, `BRL`), and the initial `130` is a hardcoded example. The calculator has no spool fetch or selector. The spool library page calls the spool-list endpoint, but that alone does not settle calculator permission scope, farm selection, or whether such a read is authorized from that page.

## Readiness and owner decisions

**Projection is not ready for implementation.** The existing evidence cannot establish a valid conversion from stored spool/filament price to the calculator's BRL-per-kg field. The owner must decide and document:

1. What unit and currency does each stored `price` represent (including whether spool price is total price), and how should it be converted when the farm currency is not BRL? Current forms and usage ratio do not answer this.
2. May the calculator read a selected farm's spool list, under which authorization scope, and how is that farm selected?
3. If approved, should the selected spool-derived value replace the operator's per-kg input or be shown alongside it? The current field is operator-controlled; do not silently replace it.

Until these decisions are settled from product requirements, retain the manual operator-entered value. Do not introduce fabricated defaults, presume BRL/USD from examples, add a fetch or selector, or infer pricing policy.

## Scope boundary

No implementation or acceptance examples are specified while the units and behavior remain undecided. Once decisions are recorded, define a projection contract and exact-file caller tests from those decisions and verified primary reference evidence. This slice does not define markup, margin, taxes, channel fees, accounting, printer selection, Connector data, multi-material behavior, persistence, or commercial policy.

Project-gated lint, typecheck, and build remain owned by the gate process. Integration and final acceptance suites remain deferred under project rules.
