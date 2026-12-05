# Library pagination during metadata edits

Inspected commit: `36df3fa03f86eae08d509044b6f5b768e216e2d3`.

No reproduced defect against the documented pagination guarantee. The guarantee in `docs/PRINT-LIBRARY.md` covers new items arriving during paging. It does not promise snapshot membership during metadata edits or bind a cursor to a query. Strict farm/query cursor binding is absent. If that is an acceptance condition for #993, the inspected implementation does not satisfy it. This review does not add that condition to the existing contract.

## Order and metadata writes

`PostgresLibrary.searchItems` in `apps/farm/server/utils/library/store.ts` orders by `i.created_at DESC, i.id ASC`. Its continuation predicate is `created_at < timestamp OR (created_at = timestamp AND id > cursorId)`. It fetches `limit + 1` rows, returns at most `limit`, and takes the next tuple from the last returned row, rather than the lookahead row.

The session route in `apps/farm/server/utils/library/routes.ts` encodes base64url JSON `[createdAt, id]`. Neither title, tags, notes nor metadata revision participates in this tuple. `updateItemMetadata` in `item-metadata.ts` changes only title, tags, notes and metadata revision. The row creation key stays unchanged.

A deterministic fixture used four UUIDs ending in 1, 2, 3 and 4. The first three had timestamp 100 and the fourth 90. With limit 2, the first page returned 1 and 2, with next tuple `[100, id2]`. Title, tag and notes writes through the exported normalization/update helpers on item 2 each preserved that tuple. The next page returned 3 and 4 after every write. No repeated item or lost equal-timestamp neighbor was observed.

## Current filter membership

Title search reads `i.title` through a literal, case-insensitive substring predicate. Tag search uses case-insensitive equality against `unnest(i.tags)`. Notes are not a list filter. The latest live version supplies the version metadata filters.

The fixture also checked current membership at a fixed boundary. A tag-filtered first page returned items 1 and 3 after item 2 changed to PETG. Removing PLA from item 4 left the next page empty. Changing item 2 back to PLA made it visible on a fresh first page, but continuation after item 3 still excluded it. A title-filtered first page ending at item 2 omitted item 3 after its title stopped matching; item 4 remained on the next page. These are consequences of evaluating current filters against a fixed keyset boundary. They do not demonstrate a snapshot-isolation defect. The fixture's membership evaluation is an explicit model of the inspected predicates, not execution of SQL by PostgreSQL.

## Strict parsing and binding limits

The session list query uses a strict Zod object and rejects repeated query keys before calling the store. This rejects unexpected fields; it does not bind cursor contents to the accepted filters. Its decoder checks a safe-integer timestamp and UUID after destructuring parsed JSON, without the integration decoder's exact-array-length and canonical-base64 checks. The session decoder is private and was inspected, not executed in this probe.

The exported integration helpers `encodeLibraryCursor` and `decodeLibraryCursor` round-tripped the same tuple. The decoder rejected padding and an extra array element in executed assertions. Those checks do not add scope/query binding: the payload still has only timestamp and ID. The session store accepted the same continuation tuple with a different title filter and another farm argument. Captured SQL still constrained `i.farm_id` to the requested farm. This proves tuple reuse acceptance at the store boundary, not unauthorized access or an HTTP authorization bypass. No security severity is assigned to that observation.

The integration item list is a separate ordering contract. `IntegrationLibraryService.list` emits the latest version's creation time and item ID. `integration-library-postgres.ts` orders by `v.created_at DESC, i.id DESC`, with the matching less-than ID predicate. Metadata updates do not change either key. The integration HTTP list accepts farmId, limit and cursor, rather than the session list's title/tag search fields. Version-list cursor item binding must not be attributed to either item-list cursor.

## Tag suggestion projection

`getTagSuggestions` reads current item tags in the requested farm. Its live-version/blob joins match list visibility, and it does not add an archived-item exclusion absent from the session list. It selects distinct stored spellings, matches a literal case-insensitive prefix using `position`, orders by `lower(tag) COLLATE "C", tag COLLATE "C"`, and applies the limit in SQL.

The real method constructed that query with trimmed prefix `P%_` and limit 2. Assertions checked the bound prefix, live-version predicate and explicit collation. The adapter supplied PLA and pla and the real method returned both. This proves query construction and result projection, not database deduplication, collation behavior or live visibility after a write. The SQL reads item tags directly, with no suggestion cache to invalidate. No database or concurrent transaction behavior was exercised.

## Commands and evidence limits

Commands ran with `T3CODE_HOME` exported and all temporary-file variables directed to the assigned task directory.

- `git rev-parse HEAD`, `git status --short`, `git worktree list` and `df -h .` recorded the baseline. Git was clean; available disk was 185 GiB.
- `gortex query symbol listLibraryItems --limit 5 --format json` could not query because the worktree had no bound Gortex view. Bounded `rg`, `rg --files` and `sed` reads supplied the fallback. No index or daemon configuration was changed.
- `node "$ORQ_TMP/bundle.mjs"` bundled exports from the inspected store, metadata helper and integration service with the existing esbuild installation, without an install or repository dependency changes.
- `node "$ORQ_TMP/probe.mjs"` exited 0. All explicit assertions passed. The real store methods ran with a tagged-template SQL adapter and a scoped callback substituted for authorization. The real metadata helper ran against adapter rows. No database, authentication, HTTP handler, transaction isolation or rollback was tested.

The existing Prettier CLI checked only `docs/architecture/library-edit-cursor-review.md` and exited 0. `git diff --check` also exited 0. Neither check is a project lint gate or a unit test.

No implementation or test files changed. No unit suite, lint, typecheck, build, browser, service, simulator, hardware or integration gate ran. Integration and final acceptance checks remain deferred under repository policy. No previously passed gate was replayed.

## Resource audit

Only the requested report and a bounded local evidence directory were created. The existing dependency installation was read without changes. No processes, containers, images, volumes, networks or worktrees were created. Generated helper bundle and query capture were removed; probe sources, command result and baseline ledger remain outside the repository for review. Final available disk was 183 GiB, compared with 185 GiB at baseline. This is a host-level observation; the probe outputs do not explain that change. No cleanup was blocked and no pre-existing resource was removed.
