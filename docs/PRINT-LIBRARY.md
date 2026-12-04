# Print library: storage, retention and replay rules

Status: rule set for [E17.1, #373](https://github.com/bloodf/Open3DFarmManager/issues/373). The original rule set below includes proposals. The farm manager decisions and session API sections describe implemented behavior. Values marked **proposed** are conservative starting values chosen for this rule set; the implementing issue may change them only by amending this file.

Scope boundary: [E7, #204](https://github.com/bloodf/Open3DFarmManager/issues/204) excludes server-side print file storage. A library and replay need stored files, so this document is the only place that permits them, and only under the two modes below. The integration API keeps its existing rule: the Connector fetches a job file from an HTTPS `fileUrl`, and the server does not host it (see [INTEGRATION-API.md](INTEGRATION-API.md)).

## Terms

- **Library**: the files a farm keeps for re-printing. A library belongs to one farm.
- **Print file**: a named file (for example a `.gcode` or `.3mf`) with one or more immutable **versions**.
- **Version**: one stored byte sequence of a print file, identified by its lowercase SHA-256 digest and its exact size.
- **Blob**: the stored bytes for one digest within one farm.
- **Thumbnail**: a small preview image stored with the version's metadata.

## Storage modes

Each library uses exactly one mode. The mode is selected by one of:

- a farm-wide default set by an `owner` or `admin` of the farm; or
- an override on one library, set by an `owner` or `admin` when the library is created or while it has no live versions.

Valid modes are `server` and `connector`. No other value is accepted; an unknown value is refused. The mode of a library with live versions changes only through the switching procedure below.

| What                               | `server` mode                                                   | `connector` mode                                |
| ---------------------------------- | --------------------------------------------------------------- | ----------------------------------------------- |
| Print file bytes                   | Server, `OPENFARM_LIBRARY_DIR` on local disk                    | Connector host, configured library directory    |
| Metadata (names, versions, hashes) | PostgreSQL                                                      | PostgreSQL                                      |
| Thumbnails                         | Server                                                          | Server                                          |
| Quota and retention enforced by    | Server                                                          | Connector (same defaults, locally configurable) |
| Who fetches bytes                  | Connector, by hash, over its authenticated HTTPS credential     | Nobody remote; the Connector reads its own copy |
| Replay starts from                 | Connector cache filled from the server, after hash verification | Connector's own copy, after hash verification   |
| Works when the server cannot store | No                                                              | Yes                                             |

### Server mode

- Files are stored in a content-addressed store on local disk under `OPENFARM_LIBRARY_DIR`. The path is `<OPENFARM_LIBRARY_DIR>/<farmId>/<sha256>`, with the file named by its lowercase SHA-256 digest and no extension.
- Writes go to a temporary file in the same directory, are hashed while written, are flushed, and only then renamed to the final name. A rename onto an existing name is not an error: the temporary file is discarded and the existing blob is used, after its size is checked. A temporary file found at startup is removed by the server.
- Upload is rejected unless the streamed digest and byte count match the declared `sha256` and `sizeBytes`. A mismatch leaves no blob and no metadata row.
- **Per-farm dedupe**: a digest is stored once per farm. The same bytes uploaded by two farms create two blobs, so one farm cannot learn from the server whether another farm holds a given file.
- **Connector fetch**: the Connector requests a blob by farm and digest over its authenticated HTTPS credential. It verifies the SHA-256 and size of the received bytes before use; a mismatch is discarded and reported as `checksum-mismatch`, and nothing is cached.
- **Connector cache**: the Connector keeps fetched blobs in a bounded least-recently-used cache. The default limit is **2 GiB** (proposed) and it is configurable. Cache files use the same temporary-then-rename write. The cache is disposable: deleting it only costs a re-fetch. A blob larger than the whole cache is verified and used once, not cached.
- Replay re-verifies the cached or fetched bytes against the digest before the start command is sent.

### Connector mode

- Files live on the Connector host in its configured library directory, using the same `<farmId>/<sha256>` layout and the same temporary-then-rename write as server mode.
- The server keeps only metadata, thumbnails and hashes. It never receives the bytes.
- The web lists files from server metadata and fetches file bytes through the Connector, not from the server.
- Replay starts from the Connector's copy. The Connector re-hashes the file immediately before the start command. If the copy is missing or does not match, the start is refused (`not-ready`); the server is never used as a fallback.
- Quota and retention are enforced by the Connector. The server may show the Connector's reported usage but does not decide it.

## Versioning

- Each print file has version numbers starting at 1 and increasing by one. A version is immutable: its digest, size and metadata never change.
- Uploading bytes identical to the latest live version of the same print file creates no new version and returns the existing one.
- Replay names a version by its ID and digest. A file name alone never selects bytes.

## Quota and retention

Defaults are **proposed** and apply to both modes unless the Connector configures otherwise:

- Maximum file size: **256 MiB** per version.
- Farm quota: **20 GiB** of unique blob bytes per farm, counting live and soft-deleted versions until they are purged. An upload that would exceed the quota is refused with `quota-exceeded` before any bytes are written.
- Version retention: at most **10 live versions** per print file. An upload beyond that marks the oldest live version deleted.
- Soft delete: a delete (explicit or from retention) sets `deleted_at`. A soft-deleted version is hidden from listings and cannot be replayed.
- Purge: **30 days** after soft delete (proposed), the metadata row is removed and the blob is removed when no live or pending version references its digest. Purge never runs on a version that is the target of a queued or running replay.

## Compatibility levels

Each version records compatibility checks against the target printer's known state. Levels:

- **block**: the start is refused. Used for a bed-size or axis-bounds violation from the file's declared bounding box, and for a tool count that exceeds the printer's tool count.
- **warn**: the operator must acknowledge the warning in the start command. Used for a nozzle-diameter mismatch, a filament-type mismatch and a printer-model mismatch declared in the file.
- **info**: shown only. Used for everything else the file declares.

Enforcement: the Connector always enforces `block` itself, because it holds the printer's live state. It enforces the presence of an operator acknowledgement for `warn` in the signed start command. It does not enforce `info`. The server may display all three levels but cannot clear a `block` result.

Current implementation status (describes the code as it is; it does not change the rules above):

- Bounding box: current Connector parsing does not supply the declared part bounding box, so its start-time path does not perform that size comparison; absence is not evidence of fit. This describes the current parsers, not what the file formats can carry.
- Nozzle diameter and printer model: `checkCompatibility` in `packages/shared/src/print-file/compatibility.ts` returns `block`, not `warn`, for a nozzle-diameter mismatch with the printer's profile, for a tool slot the printer does not have, for a printer model that is neither the profile model nor listed as compatible, and for a 3MF file that declares it is not sliced. The Connector start path refuses on these `block` results before any upload, without an operator acknowledgement. A missing nozzle diameter in the file is `warn`. The level table above lists the nozzle-diameter and printer-model mismatches as `warn`; that difference is not resolved by this status and is left to the rules owner.
- Material and colour: start-time material and colour comparison is not currently wired. The Connector start path refuses only on `block`, does not act on `warn` or `info` results, and `start_library_print` has no acknowledgement field, so the `warn` acknowledgement above is not enforced at start. The available material source is keyed by tool slot and may require an upstream call. This document defines no tool indexing, freshness threshold, additional call or print restriction for it.

## Replay checks

A library start is refused unless every check below passes, in this order. Checks 8 and 9 are the signature, freshness, replay and rate-limit checks defined for every signed command in [COMMAND-SECURITY.md](COMMAND-SECURITY.md); the others are specific to library starts.

1. Caller role is `operator` or higher in the farm, and not `viewer` (see the `start_library_print` rule in COMMAND-SECURITY.md).
2. The printer is assigned to the farm and bound to the Connector.
3. The version exists, is live and is not purged.
4. The storage mode is the one the Connector currently serves for this library; the server and Connector agree on the version.
5. The bytes match the version's SHA-256 and size. Server mode verifies the cache or fetched copy; Connector mode re-hashes its copy.
6. Compatibility `block` results are clear; each `warn` result has an acknowledgement in the command.
7. The printer is idle: not printing, not paused, not in an error or fault state, and the bed-clear state reported by the printer is satisfied.
8. Signature, freshness and replay claim pass, as for every signed command.
9. Rate limit (ten commands per minute per printer, shared with other start commands).

A start is sent once. An uncertain outcome is reported as `outcome-unknown` and is never retried automatically.

## Mode switching

- Switching is an explicit action by an `owner` or `admin`. It is refused while an upload, replay or purge is running for that library.
- Switching never changes version IDs, digests or sizes.
- **server → connector**: the Connector fetches each live version by digest, verifies it, and stores it in its library directory. Only after verification does the metadata record the Connector copy. The server blob is purged on the normal schedule, not immediately.
- **connector → server**: the Connector sends each live version; the server verifies the digest while writing and records it. The Connector copy is kept until an owner confirms its removal.
- The switch reports, per version: `migrated`, `already-present`, `failed` (with the verification reason) or `pending` (Connector offline). A version that is not migrated keeps its old-mode copy, and the library stays in its old mode for that version. Reads and replay of the old-mode copy remain available during the switch.
- A switch never silently drops a version. A library with any `failed` or `pending` version reports a partial state until the owner retries or removes that version.

## Tests

Tests for these rules use only in-process mocks from `packages/sim-tools/src/mocks` (the E16 harness, [#351](https://github.com/bloodf/Open3DFarmManager/issues/351)): the HTTP mock for the Connector fetch, the network guard and fault injection for interrupted writes and checksum mismatches. Servers bind to `127.0.0.1` on port `0`. No Docker, no network, and no physical printer is used. Printer state is supplied by the Moonraker or Kobra-X mock.

## Farm manager decisions

These decisions apply where the rules above leave a choice open. Where they differ, they describe the farm manager as built.

- **Default mode**: a farm with no stored setting uses `connector` mode.
- **One setting per farm**: each farm has one storage mode, read and changed only by an `owner` or `admin` of that farm (`GET`/`PUT /settings` below).
- **A switch applies to future uploads**: changing the mode never copies or deletes files by itself. Existing versions keep their recorded location until a migration moves them (see "Migration over the Connector session"). The UI and API report where each version actually is, including the Connector identity for Connector copies.

### Connector host store

The host store (`packages/connector/src/runtime/library-store.ts`) keeps files at
`<directory>/<sha256>`, writes through a temp file and rename, keeps one copy per
hash, applies the quota and retention rules of server mode (oldest unpinned
versions are evicted; the removal is reported) and reports quota and usage with
the `library.storage.report` frame. File listings carry metadata, thumbnail and
hash only (`packages/farm-protocol/src/library-storage.ts`). Errors for a full
disk, a missing file and a hash mismatch are distinct and shown in pt-BR.

### Print file metadata

G-code metadata is read by `packages/shared/src/print-file/gcode-meta.ts`
(`readGcodeMetadata`, first and last 256 KiB only, `schema.ts` shape). The
library stores a flat shape (`print-file/metadata.ts`); `fromGcodeMetadata`
maps the parser result onto it for uploads, 3MF plate G-code and replay
compatibility checks.

### Migration over the Connector session

Switching mode alone never copies or deletes files. A migration, in either
direction, runs on the Connector over the existing session
(`packages/connector/src/runtime/library-migration.ts`): one transfer per hash,
bytes verified against SHA-256 before they are stored or sent, and a per-version
result (`moved`, `already-there` or `stays` with a reason: purged, disk full,
quota, hash mismatch, not found, unconfirmed transfer, refused). A version that
stays keeps its recorded location, and a transfer that ends without
confirmation is never retried automatically (the source copy is kept). Show each
version's storage mode and, for Connector storage, its Connector identity.
Replay always retrieves the exact
selected version by hash, verifies it, and runs compatibility checks before
starting. A blocked version cannot be replayed.

### Session API

Routes live under `/api/farms/{farmId}/library`. Viewers read; operators and
above upload; owners and admins edit item metadata, delete versions, and change settings. A farm the caller
does not belong to answers 404 on reads and 403 on writes.

- `POST /` uploads a raw `application/octet-stream` body (`.gcode` or `.3mf`,
  at most 512 MiB) with `name`, optional `title`, `itemId` (adds a version),
  repeated `tag`, `notes` and, in Connector mode, `agentId`. Server mode stores
  the file under `OPENFARM_LIBRARY_DIR`; Connector mode relays it to the
  Connector and keeps no bytes on the server.
- `GET /` lists items newest first. Filters `title`, `tag`, `printerModel`,
  `nozzle`, `material` and `slicer` combine; `limit` (max 100) and `cursor`
  page without skipping or repeating items when new ones arrive.
- `GET /tags` suggests the farm's existing tags for the metadata editor,
  optionally filtered by `prefix` and bounded by `limit` (see "Tag suggestions
  API").
- `GET /versions/{id}`, `GET /versions/{id}/thumbnail` (immutable cache
  headers, `ETag` is the file hash), `DELETE /versions/{id}` (soft delete),
  `GET /items/{id}/versions`.
- `GET`/`PUT /settings` read and change `storageMode`, `quotaBytes` and
  `retentionDays`. Both answers include `locations`: how many files and bytes
  stay on the server and on each Connector. Nothing is migrated.

### Item metadata API

The backend core of [#993](https://github.com/bloodf/Open3DFarmManager/issues/993)
adds `GET` and `PATCH /api/farms/{farmId}/library/items/{itemId}`. It does not
complete #993 or provide the #994 UI.

`GET` returns `{ item }` with `id`, `title`, `tags`, `archived`, `createdAt`,
`notes`, and `metadataRevision`. All farm members can read it. Existing list,
item, and version responses retain their contracts. Item notes are separate
from immutable version notes. A new item starts with revision `0` and the
upload's notes. Adding a version preserves the item's edited metadata and
stores that version's own notes as its original snapshot.

`PATCH` accepts a strict JSON object with `expectedMetadataRevision` and at
least one of `title`, `tags`, or `notes`. The revision is a non-negative safe
integer. Only owners and admins can edit. Operators retain upload and read
access, and viewers retain read access. Unknown fields, including identity,
role, storage, version, hash, and extracted metadata fields, are refused.

Titles are trimmed and contain 1 to 200 characters. Tags are trimmed, empty
tags are removed, and exact duplicates are removed with case preserved.
The normalized result permits at most 32 tags of at most 64 characters each.
Notes permit at most 2000 characters and preserve whitespace. Upload notes
and item notes refuse NUL (U+0000); line breaks, tabs and other text are kept
as sent. Empty notes and an empty tag list are valid. Existing text validation also applies.
The body requires `application/json` and is bounded to 32 KiB.

A successful edit returns the updated metadata DTO and advances its revision,
including when supplied values are identical to the current values. A stale
revision returns HTTP 409 without an audit entry or metadata change. The API
does not retry it. The store locks the item row and conditionally updates the
expected revision inside the existing session and farm authorization transaction.
The same transaction inserts an audit row with the trusted account identity,
prior and new revision, applied field names, and time. Applied field names
identify accepted input fields, not a claim that their values changed.
Loss of session authority rejects the transaction callback, including metadata
and audit writes. SQL failures remain `storage-unavailable`.

Both storage modes use the same item metadata. An edit does not read or write
file bytes, call a Connector, change a version's digest, size, extracted metadata
or notes, or change the item's `createdAt`. Updated tags use the existing search
filter. Pagination retains its `createdAt` and item ID ordering.

Migration `0129_library_item_metadata` adds item notes and revision columns and
an append-only metadata audit table. Existing item notes are seeded from the
latest live version without rewriting versions or truncating notes. The
application library role receives only the required column update and audit
insert privileges. Integration credentials receive no additional privileges.
The down migration refuses to discard populated metadata or audit evidence.
A code rollback can retain the additive schema.

The exact-file `tests/unit/library-routes.test.ts` checks production handlers
with the existing FakeLibrary and production store callbacks with a SQL mock.
Fake concurrent requests do not prove PostgreSQL locking or races. The SQL mock
checks callback rejection and audit statement behavior, not a live database
rollback. Real PostgreSQL assertions are retained in
`scripts/test-postgres-library.ts` for the deferred integration gate. No migration,
PostgreSQL, browser, journey, hardware, or final acceptance run is part of this
backend slice. Item deletion, replay audit, and UI callers remain separate work,
and #993 stays open.

### Existing version soft-delete audit

A successful explicit `DELETE /versions/{id}` inserts one receipt in
`farm.library_version_delete_audit` in the same scoped SQL transaction as the
conditional `deleted_at` UPDATE. The receipt records farm, returned version and
item identities, the authenticated account from `scoped()`, and its trusted
clock reading. Client actor and time properties are not used. Existing
responses, roles, farm/session checks, retention and physical deletion behavior
are unchanged. Automatic retention marking does not create this explicit-delete
receipt. No replay, printer or source authorization is added here.

Denied, unauthorized, missing and already-deleted requests create no successful
deletion receipt. An audit INSERT failure rejects the transaction callback and
retains the existing `storage-unavailable` response. Authority loss or clock
regression after the mutation and audit also rejects that callback before
translation to `unauthorized`. There is no automatic retry.

Additive migration `0130_library_version_delete_audit` follows existing
append-only audit patterns and stable farm/item/version foreign keys. The
application library role receives INSERT only, with no SELECT, UPDATE, DELETE
or TRUNCATE privilege. Integration credentials gain no privilege. Receipts
contain no bearer/session secrets or file bytes. The down migration locks the
table and refuses to discard populated evidence; a code rollback can leave the
additive table in place.

The production-store SQL mocks in `tests/unit/library-routes.test.ts` cover
trusted receipt values, refused/repeated deletion, audit failure and rejection
after mutation/audit on authority loss. They prove callback and SQL statement
behavior, not live PostgreSQL locking or durable rollback. Real database
assertions in `scripts/test-postgres-library.ts` remain held for the deferred
integration gate, including actual audit failure and authority-loss rollback
and role privileges. No PostgreSQL or migration execution is claimed. #993
remains open.

### Tag suggestions API

The backend core of [#993](https://github.com/bloodf/Open3DFarmManager/issues/993)
also adds `GET /api/farms/{farmId}/library/tags`. It completes no part of #993
and provides no #994 UI caller.

The answer is `{ tags: string[] }`. Every authenticated member of the farm
reads it. A farm the caller does not belong to answers 404, and a missing or
expired session answers 401, as for the other library reads.

`prefix` is optional. It is trimmed, accepts at most 64 characters, and
refuses control and surrogate characters. An empty prefix offers every
suggestion the farm has. `limit` defaults to 20 and must be an integer from 1
to 50. Unknown or repeated query fields and invalid values answer 400.

The prefix matches from the beginning of the tag, case-insensitively, as literal
text: `%` and `_` are ordinary characters and never wildcard syntax. Exact
duplicate tags are removed while the stored casing is kept, so `PLA` and `pla`
are both offered when both are stored. The answer is ordered by the case-folded
tag and then by the tag itself, with an explicit SQL `C` collation for the
tie order, and the limit is applied in SQL.

Suggestions come only from the items of that farm that the current list can
expose: an item counts when it has a live, non-deleted version with its
matching library blob, through the same tenant joins the search uses. The list
does not exclude archived items or purged blob references, and this read
invents no extra filter. An item whose versions are all deleted, and every item
of another farm, suggest nothing. The read stores no file bytes, calls no
Connector and no printer, changes no metadata revision and writes no receipt.
The existing read grants already cover the query, so no schema or grant change
was needed.

The exact-file `tests/unit/library-routes.test.ts` proves the HTTP contract
with the existing FakeLibrary and the store SQL with a SQL mock. That mock
proves the farm scope, the visible-item joins, the literal prefix predicate,
the collation order and the SQL bound. It does not prove PostgreSQL locking, a
live database collation, or a real rollback. Real PostgreSQL expectations for
this endpoint are retained in `scripts/test-postgres-library.ts` for the
deferred integration gate and were not executed in this slice. No migration,
PostgreSQL, browser, journey, hardware, or final acceptance run is part of this
backend slice. The UI suggestion caller, item deletion and replay audit remain
separate work, and #993 stays open.

Connector mode goes through the Connector relay. The server cannot dial a
Connector, so the Connector asks: it long-polls
`POST /api/connector/library/relay/poll` with the same credential headers
telemetry and library downloads use (`authorization`, `x-connector-agent`,
`x-connector-farm`), is handed one operation (`put`, `read`, `discard`, `purge`
or `sweep`; schemas in `packages/farm-protocol/src/library-relay.ts`) and runs
it on its own store. An upload's bytes are pulled once through
`GET .../relay/{op}/body` (capped at the operation's size limit) straight from
the browser upload into the Connector store; ranges for parsing come back in the
body of `POST .../relay/{op}/result`. The server keeps no file bytes and no
Connector connection: the hub (`utils/library/connector-relay.ts`, started by
the `library-relay-lifecycle` plugin) holds operations in memory only, so a
server restart fails the ones in flight. `libraryRuntime()` always carries the
relay; an upload answers 503 while the target Connector is not polling, and 507
when the Connector reports its quota or disk full. List, search and get never
need the Connector. Retention reaches the Connector copy through the same hub
(`purge` and `sweep`).

The Connector builds its store from the optional `library` section of its
runtime configuration (`directory`, `quotaBytes`, `retentionDays`,
`keepVersions`, `cacheMaxBytes`; default directory `<data dir>/library`) in
`createConnectorLibrary`, and the agent serves the relay while it runs. Moving
files from the Connector back to the server still needs a server-side receiver;
until it exists those versions report that they stay.

### Quota and retention job

The default quota is 20 GiB per farm; `OPENFARM_LIBRARY_QUOTA_BYTES` changes the
default for farms with no stored setting. An upload that does not fit is refused
before any file is accepted, with an accessible pt-BR message. Server mode counts
the unpurged files on the server disk. Connector mode checks the quota the
Connector host reports for its own library directory (`farm.library_connector_storage`);
the Connector enforces it too. The Connector posts its `library.storage.report`
(quota and used bytes) to `POST /api/connector/library/relay/storage` with the
same credential headers as the relay: when it starts, every five minutes and after
each operation that can change usage. The owner sees used and available space for the
active mode.

The retention job (`libraryRetention`, off by default, login in
`farm_library_retention` from migration 0057) runs beside the telemetry prune:

- when the owner sets "keep newest N versions", older live versions of an item are
  soft-deleted;
- a stored file is purged once every version using it has been soft-deleted for
  the retention window (30 days by default) and none is live; files no version
  references are removed after a one-hour grace;
- the file is removed on the server disk, or on the Connector host in Connector
  mode (the server records the purge only after the Connector confirms it);
  without the disk or a Connector transport the purge is deferred;
- version rows are kept: a purged version shows "arquivo removido" instead of
  being replayed, and uploading the same bytes again restores the file.

### Browser requested-intent audit (#993)

Before the existing WebRTC replay callback starts, the browser resolves the exact
stored version with `GET /api/farms/{farmId}/library/versions/{versionId}`.
Legacy callers without a version ID use the existing `replay-source?sha256`
lookup for the same bytes. An explicit missing version never switches versions.
The browser checks the source hash, deletion/purge state and plate bound, freezes
the farm, view epoch, assignment and arguments, and checks selection after every
await and immediately before dispatch.

`POST /api/farms/{farmId}/library/replay-requests` accepts only bounded JSON
`{versionId, sha256, printerAssignmentId, plate}`. It uses the existing session,
origin and role boundaries and exactly `controlRoleAllowed(role,
'start_library_print')`. In the existing scoped transaction, it matches the
nondeleted, unpurged stored source and plate with an unrevoked farm assignment
and approved enrollment at the stored snapshot. It records trusted account,
time, version, item, hash, assignment and plate in `farm.library_replay_requests`.
It returns `{requestId, versionId, sha256, printerAssignmentId, plate,
outcome: 'requested'}`. No file bytes are read or stored by this endpoint.

The request ID is an audit receipt only. It is never authentication,
authorization, a command capability, a readiness guarantee or proof that a
command was sent, accepted, completed or physically printed. Existing
Integration Jobs `job.submitted` and library replay records describe the API job
accepted/held path. The browser receipt describes only requested intent.
Connector and physical outcomes remain unverified by this receipt.

A failed, refused, timed-out or malformed/mismatched receipt stops before the
RTC callback, so no printer command has been attempted by that send. A lost
response may still have persisted an audit row. The browser never automatically
retries the POST or continues without a confirmed matching receipt. There is
one intent per explicit user send, independent of existing confirmed-unsent
reconnect attempts inside the RTC callback. Once that callback starts, its
result passes through unchanged, especially `outcome-unknown`. Signed-session,
Connector role, freshness, hold and delivery checks remain in their existing
paths. SQL/audit failures reject the scoped callback; authority loss keeps the
existing rollback and unauthorized translation.

Additive migration `0131_library_replay_requests` grants the library role only
INSERT on the evidence table and minimal assignment identity column SELECT.
It adds no command or printer write authority. Its down migration refuses to
discard populated requested-intent evidence.

The narrow helper and route tests are unit evidence for orchestration and SQL
callback behavior, not database, WebRTC, Connector or physical verification.
The synthetic PostgreSQL fixture includes requested-receipt values, refusal,
least-privilege and rollback assertions but remains held and unexecuted.
Coordinator qualification is pending. #993 remains open pending owner acceptance;
the whole project is not declared complete, and hardware outcomes are not claimed.
