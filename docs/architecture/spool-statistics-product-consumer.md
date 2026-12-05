# Spool statistics need a provenance-bearing usage read contract

Qualification for authorized1061/1063/1144/1148, against repository head
`7d5c032600758d04df8be0effb77b8d043cc8d11`. This is source inspection,
not evidence from a running farm, a publication approval, or final acceptance.

## Decision

Actual farm-scoped usage records can supply consumption grams and event times.
They cannot currently supply one **source-matched** Spoolman detail/rate
projection. The missing prerequisite is a complete history read contract that
binds each local usage spool to an evidenced Spoolman service and spool ID.
A farm-local numeric spool ID is not a Spoolman ID. A usage `source` value is
an acquisition method, not a service identity or history `origin`.

No integrated consumer is ready to implement from the existing responses alone.
Do not use an empty origin, the current configured URL, or an arbitrary service
UUID to fill this gap. Do not derive historical identity from current inventory.

## Existing consumer and reads

Paths below are repository-relative evidence anchors.

| Path                                                                   | Existing behavior and consequence                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/farm/app/pages/bobinas/index.vue`                                | Lists local spools with edit, use, measure, archive, and delete actions. Fetches `/api/farms/{farmId}/spool-library/spools`; there is no spool-detail statistics route or call to the three source helper modules in this page.                                                                               |
| `apps/farm/app/utils/spool-library-types.ts`, `SpoolItem`              | Local numeric `id`, `used_weight`, optional remaining/initial weights, filament, and descriptive fields. No service binding or usage history.                                                                                                                                                                 |
| `apps/farm/server/api/farms/[farmId]/spool-library/spools/[id].get.ts` | Delegates to `spoolLibraryResource`; returns the local spool resource, not a history projection.                                                                                                                                                                                                              |
| `apps/farm/app/pages/bobinas/uso.vue`                                  | Existing usage records/report consumer. Its period and applied-query behavior belongs to the existing usage work, not this proposal.                                                                                                                                                                          |
| `apps/farm/server/api/farms/[farmId]/spool-library/usage/index.get.ts` | Calls `spoolUsageFeature` with `usage-list` and `usageQuery`. Existing read endpoint suitable for a future explicit response extension, once the contract below exists.                                                                                                                                       |
| `apps/farm/server/services/spool-usage.ts`                             | `usageQuery` refuses unknown/repeated keys; `spoolUsageFeature` seals the session and delegates authorization/storage. No alternate scope is needed or proposed.                                                                                                                                              |
| `apps/farm/server/storage/postgres-spool-usage.ts`                     | `PostgresSpoolUsage.run` checks session and current farm membership, including viewer reads. `list` joins spools/filaments by farm and local ID. Returns `{currency, records}` with record `id`, `spoolId`, nullable `jobId`/`printerId`, `grams`, `source`, `correctedBy`, `createdAt`, and computed `cost`. |

`list` defaults to 200 rows, permits at most 1000, orders newest first by
`created_at DESC, id`, and exposes no cursor, total, earliest observation, or
completeness flag. Therefore even a successful response cannot establish the
first record needed by the source rate denominator. Exactly 1000 rows is not
proof of completeness; fewer rows also cannot repair absent provenance.

`usageReport` groups by job, printer, filament, or UTC period and caps groups at 5000. It loses individual spool rows and event times. A sum or daily bucket is
not interchangeable with source history. Do not rebuild history from reports.

`filters` uses milliseconds with `from <= created_at < to`. Period grouping uses
UTC `date_trunc` with day/week/month. Preserve these query and period contracts,
and the fixes tracked by `docs/architecture/usage-period-consistency-review.md`.
Source statistics periods are a different vocabulary, not replacement query
values for the existing report endpoint.

## What the grams and identities actually mean

`infra/db/migrations/0089_spool_features_schema.up.sql` defines non-null finite,
nonnegative record grams and a farm-local spool foreign key. Creation refuses
zero; correction can set an existing record to zero. Correction replaces grams
in place, so a read is current corrected consumption, not an immutable sequence
of signed adjustments. Never add the old and corrected versions together.

`PostgresSpoolUsage.recordJobIn` consumes job filament usage, with positive bounded
grams or conversion from filament length through `gramsFromMillimetres` in
`apps/farm/server/services/spool-usage-ledger.ts`. The conversion uses diameter
in mm and density in g/cm³, dividing mm³ by 1000. Persisted telemetry time is
job `endedAt`; manual/API records use record time. These are consumption record
times, not RFID observation times or proof that booking completed. Slot resolution
at job start is existing ledger behavior, not new historical hardware evidence.

`apps/farm/server/utils/integration-spool-identity.ts` provides `spoolIdentity`
and `publishSpoolBinding`. The identity is a validated service UUID plus its
numeric spool ID. `apps/farm/server/utils/integration-spool-physical.ts` can bind
a physical spool to `spoolman_service_id`/`spoolman_spool_id`. Neither establishes
a historical mapping for `farm.spool_usage_records.spool_id`, and the usage read
does not return either component. Physical registration must not be inferred
from a matching numeric local ID. URL normalization is also not a UUID mapping.

Costs in `list`/`usageReport` are recomputed from current spool/filament prices,
not historical paid amounts. `readSettings` falls back to USD when settings are
absent. Neither value may be promoted to historical finance evidence or used to
invent a currency for this projection. Omit financial output from the bounded
consumption contract; preserve unknown remaining weight as unknown.

## Source helpers are calculations, not provenance validators

All helper paths are under `packages/shared/src/orca-spooler/`.

| Function and file                                                | Exact input/output semantics relevant to reuse                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spoolDetail` in `spooler-detail-stats.ts`                       | Numeric spool matching; history time and `now` in Unix seconds; `grams` is consumption, `rate` is g/week, `weeks` is remaining grams divided by rate. Totals include all supplied matching history; print entries are reversed from input order. Cost comes only from supplied row costs. Requires additional settings/presets even when the desired result is only consumption.                  |
| `weeklyRates` in `spooler-weekly-rates.ts`                       | Returns a map keyed by the original number/string ID. Window includes `time >= now - 28*86400`; no upper bound. Denominator is earliest supplied history time through `now`, clamped to 1–4 weeks, across all supplied spools. Filtering to one spool first changes source semantics. Zero remains zero in this map, while `spoolDetail` displays a zero rate as null.                            |
| `statsProjection`, `statsCalendar` in `statistics-projection.ts` | Full Stats projection requires history, configured URL, time zone, currency code, stock threshold, spool inventory, and translated other-material label. Calendar boundaries use supplied IANA zone and Unix seconds. `all`, `year`, `90`, and fallback 30 days differ from report bucket choices. `parseLowStock` defaults invalid input to 100 g; do not adopt that product default implicitly. |
| `historyEntries`, `histHere` in `history-origin.ts`              | Source parsing accepts Python-like numeric booleans and retains entries with missing origins. URL matching trims whitespace/trailing slashes. This compatibility behavior is insufficient to establish product service identity.                                                                                                                                                                  |

`spoolDetail` has an internal rate calculation rather than calling exported
`weeklyRates`. Preserve source helpers and their independent source fixtures;
do not silently change either to make a product adapter pass. `statsProjection`
requires name/printer/result keys for selected entries. The usage list does not
supply those historical facts. Blank display text may be a documented product
placeholder, but must never mean a successful print or completed booking.

## Original literal contract cases

These are authored qualification vectors, not captured farm/hardware records.
Symbols `A` and `B` denote two distinct validated service identities; `L7` is a
local spool key. Candidate rows deliberately include fields the current read
contract lacks. `now = 2419200` seconds and remaining stock is `100` grams unless
stated otherwise. A complete one-week history has `firstTime = 1814400`.

| Literal candidate input                                                                | Required product treatment                                                                                                                                              |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{local: 'L7', service: 'A', serviceSpoolId: 7, createdAt: 1814400000, grams: 14}`     | After evidenced binding and completeness, map time to `1814400`, grams to `14`; one-week rate is `14` g/week, remaining duration `100/14` weeks before source rounding. |
| `{local: 'L7', grams: 14, createdAt: 1814400000}`                                      | Missing service identity: unavailable source match, never assume A.                                                                                                     |
| `{service: 'A', serviceSpoolId: 7, createdAt: 1814400000}`                             | Missing grams: reject malformed input, not zero consumption.                                                                                                            |
| `{service: 'A', serviceSpoolId: 7, createdAt: 1814400000, grams: 0}`                   | Valid corrected zero; total zero, map rate zero, source detail rate/weeks null.                                                                                         |
| `{service: 'A', serviceSpoolId: 7, createdAt: 1814400000, grams: -2}`                  | Reject at product boundary; not an accounting reversal. Source arithmetic alone would accept it.                                                                        |
| `{service: 'A', serviceSpoolId: 7, createdAt: null, grams: 14}`                        | Unknown time: unavailable temporal projection, never replace with now or epoch.                                                                                         |
| `{service: 'A', serviceSpoolId: 7, createdAt: 1814400000, grams: 14, remaining: null}` | Consumption remains known; weeks remaining stays unknown. No stock default.                                                                                             |
| `{service: 'B', serviceSpoolId: 7, createdAt: 1814400000, grams: 900}`                 | Exclude from A before helper invocation; same numeric ID is not an alias.                                                                                               |
| `{service: 'A', serviceSpoolId: 7, createdAt: 0, grams: 14}`                           | Source treats zero time as falsy for rate calculation; explicitly qualify this compatibility edge instead of pretending a normal timestamp.                             |
| `{service: 'A', serviceSpoolId: 7, createdAt: 2419200001, grams: 14}`                  | Beyond as-of time: exclude using the declared upper bound; source helper would otherwise include it.                                                                    |

For a boundary vector at `now = 4838400` seconds, timestamp `2419200000` ms
is exactly the 28-day lower boundary and is included; `2419199999` ms is excluded.
Keep millisecond precision when dividing by 1000. Existing `to` remains exclusive;
state it explicitly when choosing the projection as-of boundary. Do not round
timestamps into a neighboring bucket.

## Exact missing contract and bounded next unit

The prerequisite is an authorized read response with all of the following:

1. Farm scope and a stable service identity with an evidenced per-record mapping
   from local spool ID to service spool ID, plus the corresponding origin when
   invoking URL-based source helpers. An explicit unavailable reason covers
   absent or conflicting bindings. Current configuration alone cannot backfill it.
2. A declared as-of boundary and complete service-matched history, including
   earliest relevant history time across that service's spools. Pagination or
   server-side aggregation must prove completeness without the current row cap.
3. Finite nonnegative corrected grams and original millisecond record times,
   with acquisition method retained separately from identity. Nullable stock
   stays nullable. No finance, RFID, booking, or result inference.

Until that contract exists, there is no ready integrated endpoint/UI unit.
The bounded next unit is contract qualification for an explicit read-only
extension of `GET /api/farms/{farmId}/spool-library/usage`, using existing
`usageQuery`, `spoolUsageFeature`, and `PostgresSpoolUsage.list` authorization and
farm filters. It must resolve whether historical mapping can be evidenced
without a schema change; this review found no such mapping in the usage response.
Do not implement an extension that merely labels today's binding as history.

After that prerequisite is proven, one adapter unit can live at
`apps/farm/server/services/spool-detail-statistics.ts`, reuse `spoolIdentity`
for identity validation and `weeklyRates` for consumption rate, and receive a
complete, explicitly scoped input. Reusing `spoolDetail` or `statsProjection`
requires their additional history/settings contract first; they are not ready
substitutes for that narrower adapter. Do not add dummy currency or stock values
to satisfy their types.

The exact future adapter unit file is
`tests/unit/spool-detail-statistics.test.ts`. Assert literal outputs for the
vectors above, cross-service exclusion, missing provenance/completeness,
chronological order, zero corrections, the 28-day boundary, and millisecond
conversion. Include a second spool with older history to prove the shared
source denominator. Run only that changed file with
`npx vitest run tests/unit/spool-detail-statistics.test.ts`; confirm the runner
reports that file only. Source helper tests remain unchanged and are not replayed.

## Verification and limits

Only this document is changed. Owned Markdown formatting and `git diff --check`
are the checks for this qualification. No changed executable test file exists,
so no unit tests were run. Native gates own lint, typecheck, and build separately.
Database, integration, security integration, browser, e2e, and final acceptance
remain deferred. No services, simulators, hardware, accounting writes, schema,
product, dependency, provider, or GitHub changes were made.

Gortex navigation failed because this worktree had no bound view. Bounded `rg`
and direct file reads supplied the evidence; no indexing or reconciliation ran.
No token-savings claim is made. This establishes repository contract limitations,
not availability or correctness of live farm records.
