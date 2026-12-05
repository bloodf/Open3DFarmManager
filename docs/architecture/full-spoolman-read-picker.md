# Current Spoolman reads for manual selection

## Decision and existing gap

Inactive contract and trusted server authorization foundation, not an activated feature. Add explicit, bounded page, search,
and current-row reads on the existing verified browser-to-Connector read session.
Keep the eight-row status summary unchanged. Selection records operator intent in
this browser; it neither installs a spool nor changes Spoolman.

`packages/farm-protocol/src/inventory.ts` limits `SpoolInventory.spools` to eight.
`apps/farm/app/components/farm/ActiveSpoolAssign.vue` derives ordinary options from
that summary. `apps/farm/app/utils/active-spool-confirmation.ts` checks membership
in those same rows. Typing a ninth ID creates a draft but cannot confirm it.
An RFID delivery row covers a particular offer, not ordinary inventory browsing.
This proposal does not change matching, offers, or their negotiation.

## Authority and source ownership

The parent is `apps/farm/app/pages/farm.vue`: `spoolContextFor` resolves the current
farm view, exact assignment, agent, printer key, and view epoch. It obtains the
service from the sole fresh inventory observation for that agent. The child picker
cannot choose another agent or service. Missing or ambiguous observations block reads.

`apps/farm/server/storage/postgres-signalling-authorization.ts` checks the account
session, farm membership (owner, admin, operator, or viewer), Connector credential,
and active assignment set. The signed RTC binding and both transport proofs establish
that read context. `packages/connector/src/webrtc/readonly-session.ts` is closed to
arbitrary application messages today; a new explicit read dispatch is required.
A verified connection alone does not make an unknown request valid.

Use that existing farm observation authority only. The Connector checks the exact
assignment against its current admitted assignment references and configured farm.
It resolves the configured service internally, using the existing provisioning,
credential, and origin validation. A request's serviceId is an equality check,
never a routing key, URL, sourceId alias, or new credential. Preserve ongoing
session revocation, credential expiry, and assignment-set invalidation checks.
Legacy viewer read authority remains unchanged. Expanded current-row RFID suggestions
and bounded page/search/current-row reads require current operator, admin, or owner
membership. Viewer membership is denied. Existing manual eligibility remains necessary;
this permission adds no confirmation, write, or command rights.

`packages/farm-protocol/src/api-query.ts` currently supports printer files, macros,
dispatch, and farm/service-bound `spool-membership`. `createSpoolMembershipReader`
in `packages/connector/src/runtime/api-query.ts` checks a fresh full local inventory
but returns only presence. `apps/farm/server/services/signalling-runtime.ts`
uses its read-only agent inbox with explicit support, pending-request bounds,
and a two-second membership timeout. The integration physical-inventory caller
is not browser farm-read authority. Neither that caller nor historical inventory
snapshots authorize a new browser route. Do not extend the integration scopes,
reuse `start_library_print`, borrow journal grants, or add an HTTP proxy endpoint.

Owner approval sets the expanded-read role ceiling to OPERATOR/ADMIN/OWNER,
excluding VIEWER and other farm readers. It covers expanded current-row RFID
suggestions and bounded page/search/current-row reads of existing SpoolSummary
projections only. It authorizes no arbitrary URLs, extras, history, writes or commands.

`PostgresSignallingAuthorization.authorizeExpandedSpoolRead` is an inactive trusted
server method. It parses the sealed scope and reuses the existing session evaluation,
DB observation time, membership/key/enrollment locks, credential validation, and
complete active assignment-set digest. Its separate server result binds the exact
session scope to account, browser key, Connector credential, farm, assignment set,
origin, audience, and finite validUntil. Validity ends at the earliest session absolute,
session idle, or credential deadline. Current role revocation and context changes
require fresh authorization. All denials return the same context-free result.
Browser-supplied roles and parser acknowledgements are never authority.

No transport, handlers, offers, or capability negotiation consume this method yet.
The legacy viewer read path and strict RTC binding fields are unchanged. Activation
still requires reviewed capability and dispatch integration that enforces this result
for the exact verified context and current lifetime, including revocation checks.

## Exact proposed read DTOs

All objects are strict. Unknown fields fail. JSON is UTF-8, with no nested JSON
strings. UUID means the existing BrowserDeviceUuid constraint; integer means safe
integer. No client-provided observation timestamp or transport authority is accepted.

Each request has exactly `v: 1`, `t: "spool.read"`, `requestId: UUID`,
`farmId: UUID`, `agentId: UUID`, `assignmentId: UUID`, `printerKey` using
RtcAssignmentRef's constraint, `serviceId: UUID`, and one of these variants:

| kind   | Additional fields                                                 |
| ------ | ----------------------------------------------------------------- |
| `page` | `search: string`, `cursor: string or null`, `limit: integer 1..2` |
| `row`  | `spoolId: positive integer`                                       |

Search is trimmed, Unicode NFC, at most 64 characters and 256 UTF-8 bytes, with
control characters rejected. Empty search browses all rows. Match case-insensitive
literal substrings of projected name, material, and location, or the decimal ID.
No regex, upstream query fragments, or hidden-field search. Archived rows remain
visible for inspection but cannot be confirmed.

Every reply has exactly `v: 1`, `t: "spool.read.result"`, the five binding fields
from the request, `requestId`, and `result`. Result is one strict variant:

| result.kind | Exact additional fields                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `page`      | `observedFrom`, `observedTo` (nonnegative millisecond integers), `rows` (0..2 rows), `nextCursor` (string or null)             |
| `row`       | `observedFrom`, `observedTo`, `row` (one row or null)                                                                          |
| `error`     | `reason` in `unsupported`, `unavailable`, `scope-changed`, `service-changed`, `expired`, `invalid-cursor`, `too-large`, `busy` |

Row is exactly SpoolSummary with required positive safe-integer `spoolId`:
nullable `name` (32 characters), `material` (16), `colorHex` (six lowercase hex),
`remainingGrams` (integer -1000000..1000000), and `location` (32);
required boolean `archived`; optional `remainingPercent` (finite 0..100).
Use the existing projection, preserving nulls and negative quantities. No RFID,
extra fields, vendor objects, origin, account, secrets, or full upstream document
crosses this boundary. A missing row is advisory absence, not permission to delete
saved associations. Malformed or duplicate source IDs yield unavailable, never
first-row-wins behavior.

## Bounded source reads, cursors, and session lifecycle

Read the Connector's full validated current observation before its status projection,
not the status summary or server's persisted summary. Reuse
`packages/connector/src/spoolman/bounded-read.ts` and `read.ts` without re-porting
helpers. Their existing traversal requests ascending IDs with offset and limit,
including archived rows: at most 200 rows per upstream page, 256 pages,
10000 rows, 256 KiB per upstream response, and 4 MiB per traversal.
Retain fatal UTF-8 decoding, no redirects, configured authorization, cancellation,
and the configured overall timeout. A read request does not start an additional
traversal or fall back to another source. No usable observation means unavailable.

On the first page request, retain an immutable projected observation in this peer,
ordered by ascending spoolId. Search it locally. This freezes review pagination,
not upstream inventory. Retain at most one such observation per peer, at most
10000 rows and 4 MiB of serialized projection; reject rather than truncate if
that bound fails. Account for projected escaping separately from upstream bytes.

Cursor is an opaque random 32-byte base64url token (43 ASCII characters), accepted
only from this peer's current cursor table. Bind it to all five scope fields,
current view/session identity, normalized search, limit, snapshot, and next index.
Keep at most one outstanding continuation; consuming it replaces it. No arbitrary
offset, decoded client state, global token lookup, or cross-session reuse. Wrong,
replayed, or expired cursors fail. A terminal page has null nextCursor. Changing
search discards the old cursor. Closing the picker releases its retained snapshot.

The observation must be younger than SPOOL_INVENTORY_STALE_MS (30000 ms), measured
from observedFrom with a monotonic remaining-age budget. It also must have a valid
observedTo no earlier than observedFrom and no future observation time. Cursors
expire at that same deadline, never extended by browsing. After expiry, keep the
visible review and explicit draft labeled stale; a new explicit refresh starts a
new browse observation. An expired page is not evidence for confirmation.

Both request and reply are at most 2048 UTF-8 bytes and 2048 string units, including
the entire envelope and escaping. Fit whole rows only. If a row or binding cannot
fit, return too-large rather than silently skipping a row. A page may return one
row with continuation even when limit is two. Do not infer exhaustion from a short
page; nextCursor alone ends this local traversal. Never increase the existing
status frame budget to fit inventory.

Permit one pending read per peer, at most four per Connector and 32 globally in
the dispatcher; excess returns busy without queuing source work. Each request has
a two-second monotonic deadline. Abort on caller cancellation, picker close,
session replacement, revoked authority, or scope/service change. Ignore late or
mismatched replies and release retained state. No automatic retries. Preserve
status and proof priority and existing bounded backpressure.

The extension must be positively negotiated per verified peer before either side
sends these DTOs. It needs its own reviewed capability, not an RFID token or a
Connector version inference. Old peers receive identical legacy status bytes and
no unsolicited request or reply. No new signing fields, channel labels, command
scope, or registration fields are implied. Capability implementation must preserve
the existing application's strict parsing and coexist with other read extensions.

## Stable human review and confirmation

The operator explicitly browses or searches, selects a row, inspects its name,
material, color, quantity, location, service, and observation age, then confirms
one supported slot. Proposed accessible copy is “Buscar bobina”, “Revisar bobina”,
“Dados desatualizados. Atualize para confirmar.”, and “Confirmar bobina nesta bandeja”.
These are workflow requirements, not UI implementation in this change.

Selection freezes the displayed row and scope. Ordinary status frames, one-second
RFID observations, offer disappearance, and inventory refreshes do not replace the
manual choice or reset its review. Actual farm, agent, assignment, printer, view
epoch, configured service, or session/source replacement invalidates pending reads
and confirmation evidence. Preserve the chosen ID visibly as unconfirmed where
safe; do not reinterpret it in the replacement service. No automatic selection,
assignment, enrichment, confirmation, or persistence follows an observation.

On explicit confirmation, request kind row for the selected ID against the current
full observation of the same configured service. Do not answer from the retained
browse snapshot. A fresh local observation is still a bounded observation, not
an upstream transaction. Compare the returned row with the reviewed fields. If
any displayed field changed, show it for review and require another explicit
confirmation. Consume equal-row evidence only for that confirmation attempt,
within two seconds of receipt and before its 30-second observation deadline.

Immediately before saving, obtain the parent context again. Recheck exact scope,
view epoch, current service, live nonhistorical authenticated observation,
supported slot, Moonraker ownership exclusion, archival state, duplicate IDs,
and assignments in freshly read local storage. The current-row evidence supplies
membership for this one selected ID; it must not replace the summary globally or
mark the entire inventory complete. Abort or stale evidence leaves intent
unconfirmed. Storage failures retain existing explicit repair behavior.

Reuse `apps/farm/app/utils/confirmed-spool-storage.ts`: the version-2 envelope
includes farmId, agentId, assignmentId, and printerKey, with per-slot
{serviceId, spoolId}, at most 17 slots and 16384 bytes. Its key alone is not scope
authority. Do not store cursors, review tokens, service credentials, or observations
as durable confirmation authority. Local duplicate-slot guards are not a global
reservation. No claim that all inventory rows coexisted atomically is made.

## Ready implementation units and literal acceptance

1. **Pure read contract and Connector-local selector.** Add
   `packages/farm-protocol/src/spool-inventory-read.ts` and
   `packages/connector/src/spoolman/inventory-read-session.ts`, with exact-file
   tests `tests/unit/spool-inventory-read-contract.test.ts` and
   `tests/unit/spool-inventory-read-session.test.ts`. This is ready as an inactive
   module using injected validated observations, clock, identity, and abort signal.
   Prove strict DTOs, escaped byte limits, 10000-row memory bound, cursor binding,
   expiry, cancellation, one pending request, source replacement, and changed-row
   review. No service startup, live transport activation, or new authority.

There is deliberately no second ready implementation unit. Transport activation
needs a reviewed independent capability and bounded dispatch integration in both
`packages/connector/src/webrtc/readonly-peer.ts` and
`apps/farm/app/utils/webrtc/readonly-peer.ts`. Browser consumption then belongs in
`apps/farm/app/pages/farm.vue`, `components/farm/ActiveSpoolAssign.vue`, and
`utils/active-spool-confirmation.ts`. Those are dependent work, not ready parallel
units. The approved operator-only ceiling must be enforced before activation.

Literal fixture: one configured service has IDs 1, 2, 3, 4, 5, 6, 7, 8, and 9;
status contains only 1..8. Empty search with limit 2 returns [1,2], [3,4], [5,6],
[7,8], then [9] with null continuation. Searching decimal 9 returns [9]. Select
9, inspect it for five seconds while status observations continue, then request
row 9 and explicitly confirm it in the same scope. The local version-2 binding
contains that serviceId and spoolId 9. No printer or inventory write occurs.
Also prove ID 9 archived, absent, changed during review, duplicate, stale, service
replaced with another service also containing ID 9, assignment revoked, late reply,
and storage failure all prevent silent confirmation. Keep all existing assertions
in any changed exact test file.

## Validation and limits

This foundation adds no endpoints, UI, dependencies, migrations, or active transport.
The exact owned unit file exercises the actual production authorization method with a
controlled transaction adapter and real key validation, including role denial, revoked
and wrong context, expiry, and unchanged legacy viewer authority. It does not validate
Postgres lock behavior against a running database. Native gates own lint, typecheck,
and build; integration, database, browser, e2e, hardware, and final acceptance remain
deferred. The existing two-row page, byte, TTL, cursor, and SpoolSummary limits above
remain unchanged.
