# Library metadata concurrency review

Inspected commit: `36df3fa03f86eae08d509044b6f5b768e216e2d3`.

## Result

No finding for metadata optimistic concurrency or version immutability in the inspected PATCH path. Two edits carrying the same item revision cannot both apply through this path. A stale edit returns a conflict without changing title, tags or notes. This conclusion follows the existing revision contract and does not require a different consistency model.

## Authorized caller and transaction trace

The session endpoint `apps/farm/server/api/farms/[farmId]/library/items/[itemId].patch.ts` calls `libraryRoutes` with `item-metadata-update`. In `apps/farm/server/utils/library/routes.ts`, the route checks method and mutation origin, authenticates the session, obtains the sealed session record, applies rate limiting and validates the bounded body with `itemMetadataPatchSchema`. The schema requires `expectedMetadataRevision`, accepts only title/tags/notes as changes, and rejects unknown keys. `stale-revision` maps to HTTP 409.

`PostgresLibrary.updateItemMetadata` in `apps/farm/server/utils/library/store.ts` normalizes the patch and enters `scoped`. That method uses `sql.begin`, reads and locks current account/session records, evaluates session validity and checks an active farm membership. Only owner/admin membership reaches the metadata helper. It rechecks session validity before returning; lost authority throws to reject the transaction. An authorized conflict can still touch session activity, but does not change item metadata.

The shared exported `updateItemMetadata` in `apps/farm/server/utils/library/item-metadata.ts` selects the farm/item row `FOR UPDATE`, compares the stored revision with the expected revision, and returns `stale-revision` before any metadata write or audit on mismatch. Its single UPDATE assigns only title, tags, notes and `metadata_revision = metadata_revision + 1`. The WHERE clause also includes farm, item and expected revision. Omitted fields use values read under the lock. An empty UPDATE result also returns conflict without audit or retry. The audit runs on the same transaction and propagates failures.

The integration PATCH also uses the shared schema and helper. `apps/farm/server/middleware/integrations-auth.ts` obtains the principal with `authorizeIntegrationRequest`. The metadata HTTP adapter passes the validated change to `IntegrationLibraryService.updateItemMetadata`, which requires `library:write` plus a matching farm-wide grant. `PostgresIntegrationLibrary.itemMetadata.update` in `apps/farm/server/storage/integration-library-postgres.ts` wraps the helper and audit in `sql.begin`, using unarchived visibility. The service maps stale revision to `metadata-revision-stale`. This integration trace was inspected in source, not exercised as an HTTP request.

## Version immutability

The metadata SQL never addresses `farm.library_versions`, `farm.library_blobs`, file bytes or a Connector. Digest, size, storage location, agent/source and original filename are absent from the accepted PATCH schema and from the UPDATE assignments. Item notes are separate from version upload snapshots.

Migration `0129_library_item_metadata.up.sql` adds item notes and revision, and grants updates to those item columns. Its initial notes seed reads versions and updates items only. The version guard from migration `0056_print_library.up.sql`, replaced in `0071_library_blob_locations.up.sql`, rejects changes to version digest, size and source columns, including agent ID in the final replacement. These database protections were inspected, not executed.

## Narrow executable evidence

No implementation or existing test file was changed. A temporary TypeScript probe imported the actual exported `PostgresLibrary` and `itemMetadataPatchSchema`. A lazy tagged-template transaction double rendered nested SQL fragments and recorded bound parameters, following the existing narrow fake in `tests/unit/library-item-metadata-boundaries.test.ts`. The double supplied a valid account/session and active membership. Its `begin` serialized callbacks and restored state on rejection.

The probe used esbuild from existing dependencies to bundle those real imports, with output outside the repository. No dependencies were installed. Actual execution command, after exporting the required environment variables:

```sh
node "$ORQ_TMP/run-probe.mjs" > "$ORQ_TMP/probe-result.txt" 2>&1
cat "$ORQ_TMP/probe-result.txt"
```

Exit status was 0. Results:

```text
PASS two owner edits at revision 4: one success, one stale-revision; complete winner preserved; one item UPDATE and one audit; no version/blob SQL
PASS operator denied before item access
PASS audit error escapes action and rejects begin; fake transaction restores metadata
PASS strict PATCH schema rejects version/source fields and missing revision
```

Both edits requested different values for all three mutable fields. Assertions checked the literal final title, tags, notes and revision 5, one item UPDATE, one audit, two item lock reads, the conditional UPDATE predicate and its bound farm/item/revision values. No statement referenced versions or blobs. Version fixture equality was supplemental; the recorded SQL and explicit assignment allowlist support the immutability conclusion. Unknown `sha256`, `sizeBytes`, `storageLocation`, `agentId` and `originalName` fields and a missing expected revision failed schema validation.

Navigation began with these bounded Gortex commands:

```sh
~/.local/bin/gortex query symbol patchLibraryItem --index primary --limit 5 --format json
~/.local/bin/gortex query symbol updateLibraryItemMetadata --index . --limit 5 --format json
```

Both reported an unbound worktree view. No reconciliation, indexing or service startup followed. Bounded `rg`, `sed` and file reads supplied the source trace. `git rev-parse HEAD` confirmed the inspected commit before and after the probes; `git status --short` was initially empty.

## Severity and verification limits

No actionable defect or severity is assigned. The executable evidence covers actual store/helper branch behavior and emitted SQL under supplied transaction results. The transaction double serializes calls itself, so this is not a live PostgreSQL race, lock, privilege or rollback test. Audit rollback was demonstrated in the fake transaction only. The HTTP authorization trace is source inspection; the executable owner/operator checks start at the exported store with synthetic session records.

PostgreSQL, security integration and final acceptance checks remain pending under the project completion hold. No browser, e2e, simulator, service, hardware or broad unit suite ran. Lint, typecheck and build were not rerun for this documentation-only verification; no new gate result is claimed. Mesh read authority and metadata UI copy were outside scope.

## Resource audit

The disk/Git/worktree baseline and probe ownership were recorded outside the repository. The baseline showed approximately 185 GiB available; the final check showed approximately 184 GiB available, rounded by `df -h`. No worktree, process, service, simulator, container, image, volume or network was created. The generated probe bundle was removed. The bounded local baseline, probe source/runner and result remain outside the repository as review evidence. No pre-existing resource or other edit was removed.
