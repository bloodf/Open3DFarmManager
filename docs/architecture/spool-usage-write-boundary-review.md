# Manual spool usage write and report boundary review

Inspected commit: `36df3fa03f86eae08d509044b6f5b768e216e2d3`.

Result: no actionable finding in the bounded #576 source-matched usage scope. No concrete current caller and literal counterexample demonstrated an authorization, validation, persistence-construction, or origin-identity defect. This is not database acceptance or a claim of new idempotency guarantees.

## Current callers and authority

The farm spool-library POST `usage/index.post.ts` calls `spoolUsageFeature` with `usage-record`. PATCH `usage/[id].patch.ts` calls it with `usage-correct` and supplies the route record ID after the body, so a body ID cannot override the route. GET `reports/usage.get.ts` calls `spoolUsageReport`. These paths are under `apps/farm/server/api/farms/[farmId]/spool-library/`.

The current manual and correction callers in `apps/farm/app/pages/bobinas/uso.vue` send a local numeric `spoolId` and positive grams for POST, or the selected usage record ID and absolute grams for PATCH. This review traced those request constructions only. It did not repeat the page state review.

`apps/farm/server/services/spool-usage.ts:142` applies the mutation-origin check for non-GET requests, resolves the sealed session, and passes the route farm to the store. `authenticated-session.ts:34` checks the request Origin against the configured application origin. This HTTP request origin is separate from inventory provenance.

`apps/farm/server/storage/postgres-spool-usage.ts:87` begins a transaction, locks and evaluates the account/session, and checks an active membership in the requested farm. Missing or revoked membership returns 404. Owner, admin, and operator can record and correct usage. Viewer can read reports but receives 403 for those writes. Mutations take a farm advisory transaction lock. The store rechecks session validity before updating session activity and returning.

## Identity, validation, and persistence

At `postgres-spool-usage.ts:196`, manual insertion selects the spool by both farm and local spool ID. Optional job and printer IDs must exist in that farm. Correction reads and updates the usage record by farm and record ID, then applies the difference to its stored spool. A correction body does not select another spool.

The schema in `infra/db/migrations/0089_spool_features_schema.up.sql:78` supplies composite foreign keys for the usage spool, printer, and job. `0085_spool_library_storage.up.sql:64` supplies the spool-to-filament composite farm key. These are inspected constraints, not constraints executed by the probe.

POST accepts finite numeric grams greater than zero and at most 1,000,000. PATCH accepts finite numeric grams from zero through 1,000,000. Numeric strings, NaN, infinities, negatives, and excess amounts are rejected. IDs must be positive safe integers or the required UUID form. POST source defaults to `manual` and accepts only `manual` or `api`. That source labels the record producer, not a Spoolman service or material origin.

Manual creation uses the store clock for `created_at`; the current caller does not send a consumption date. Report `from` and `to` filters must be nonnegative safe integer timestamps. The report uses an inclusive lower bound and exclusive upper bound. The query parser at `spool-usage.ts:129` rejects unknown and repeated query keys and parses only bounded decimal strings for numeric keys. This does not establish a backdated-write API or a separate business date policy.

The record insert or correction and `adjustSpool` execute through the same transaction executor. `apps/farm/server/services/spool-usage-ledger.ts` adjusts used weight by the delta, clamps it at zero, updates use timestamps for positive deltas, and can enqueue a threshold alert in that transaction. An error rejects the transaction callback. Source inspection establishes this construction; the fake executor does not prove rollback, lock behavior, or durable commit.

## Duplicate requests and report origin

Each manual POST generates a fresh UUID. The literal repeated input `{ spoolId: 1, grams: 12 }` produced two records with different IDs and two 12-gram deltas in the probe. It is not an idempotent request. A lost response therefore does not justify replay or a success/failure inference. The current `featureFetch` wrapper in `apps/farm/app/composables/useSpoolFeaturePage.ts:19` sets `retry: 0`.

PATCH sets an absolute amount. For a 12-gram record, PATCH to zero produced a -12 delta, and repeating PATCH to zero produced a zero delta. This sequential observation does not promise an idempotency key, conflict detection, or safety against another intervening correction. The separate `recordJob` telemetry deduplication comment does not apply to manual POST.

The report at `postgres-spool-usage.ts:315` reads local usage records and joins local spools and filaments with composite farm predicates. Its period branch at line 329 groups `created_at` in UTC using day, week, or month and limits results to 5,000 groups. JSON and CSV use the same report result through `spoolUsageReport`. No remote Spoolman history query or service-origin history remapping occurs in this path.

Import provenance is separately keyed by farm, source key, entity kind, and upstream ID in `infra/db/migrations/0086_spool_library_import.up.sql:27`. The report does not join that mapping or accept an origin filter. Material and filament labels come from the current local catalog join, not an immutable historical material snapshot. For example, two remote sources with upstream spool ID 1 do not authorize submitting remote ID 1 to this endpoint: the endpoint expects the local farm spool ID. These boundaries do not establish per-origin report parity or a defect in the declared local report contract. No price or currency conclusion was inferred.

## Commands and observed results

Shells exported `T3CODE_HOME`, `ORQ_TMP`, `TMPDIR`, `TMP`, and `TEMP` as instructed. Baseline commands were `git rev-parse HEAD`, `git status --short`, `git worktree list --porcelain`, and `df -h .`. Git was clean and the filesystem had approximately 184 GiB available. The worktree inventory and ownership ledger stayed outside the repository.

Navigation attempted `gortex status` and bounded `gortex query symbol` calls for `recordUsage` and `PostgresSpoolUsage`, with `--limit 5 --format json`. The first symbol call used `--index primary`, which the CLI resolved as an unbound worktree path. A subsequent call used the existing primary repository path with a 12-second timeout. Status reported an unresponsive daemon, and no usable navigation result was obtained. No reconcile, indexing, or daemon restart was performed. Bounded `rg`, `rg --files`, and file-range reads supplied the source evidence above.

The sole execution probe was `node "$ORQ_TMP/probe.ts"`, exit 0. It constructed the actual exported `PostgresSpoolUsage` and reused `fakeDatabase` from `tests/unit/api-spool-usage-contract-boundaries.test.ts` without running that test file. Temporary instrumentation captured SQL template text and values. The probe made 32 assertions/checks covering invalid amounts and sources, invalid date bounds, all three write roles, viewer write denial and report access, revoked membership, duplicate POST IDs and deltas, sequential zero corrections, accepted periods, invalid period rejection, and UTC/month SQL construction.

Observed summary: five records, deltas `[12, 12, 12, 12, 12, -12, 0]`, and the period SQL template contained `AT TIME ZONE 'UTC'` with the bound value `month`. Report rows and inventory responses came from the existing fake executor. They do not prove SQL aggregation results, foreign-key rejection, farm isolation inside PostgreSQL, or transactional rollback.

No implementation or test file changed. `git diff --check` passed. A report-only formatting attempt, `node node_modules/prettier/bin/prettier.cjs --check docs/architecture/spool-usage-write-boundary-review.md`, failed with `MODULE_NOT_FOUND`; a bounded file lookup confirmed that the local Prettier bin directory was absent. No dependency was installed. No unchanged contract suite, lint, typecheck, build, browser, database, integration, or final acceptance suite was rerun. Database, security integration, and end-to-end acceptance remain deferred under the project completion gate. No release criterion or new policy follows from this review. The no-finding result is limited to the inspected source and bounded in-process store checks.

## Resource audit

No services, simulators, containers, images, networks, volumes, dependencies, or worktrees were created. Temporary probe files were removed after their results were recorded here. The external baseline and ownership ledger remain as task records. Existing dependencies, outputs, worktrees, and other tasks' resources were preserved. No cleanup was blocked by ownership. Final `df -h .` reported approximately 184 GiB available.
