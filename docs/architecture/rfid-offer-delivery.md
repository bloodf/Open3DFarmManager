# Bounded RFID offer delivery and confirmation

## Decision and source boundary

Deliver a qualified offer with its actual current spool summary inside the optional
`SpoolInventory` snapshot object. Match only in the Connector against complete
inventory before truncation. The browser displays the offered row separately from
the eight-row picker and creates a draft only after an operator selects the offer.
Confirmation rechecks the latest offer and row, then uses existing browser storage.
No inventory-detail read is part of this change.

This is a design, not an implemented protocol or UI. It follows
[the adapter contract](rfid-offer-product-binding.md) at
`604f7481f56d8bb0346eee31da48fca37b62072e`. The checked-out product baseline is
`cee3593500943655e8e627223b8e331db1cfe051`.
Two actual implementation commits are available locally but are not ancestors of
that baseline. This document compares their committed contents, without merging:

- `4a92cd57efd64f3d997b93d84404e6f784469320` exports `offerRfidSpool`,
  `OfferInput`, `OfferResult`, `IdentityField`, and `LiteralIdentity` from
  `packages/connector/src/spoolman/rfid-offer.ts`. Its input requires complete
  inventory and caller-supplied freshness, scope, and generation decisions.
  Its successful result contains identity and evidence, but no display row,
  runtime subscriber, delivery mechanism, or confirmation guard. Its numeric
  `viewGeneration` does not establish a browser view epoch across the network.
- `3aa9e524707dc283f2c4aa8cc73f2a9290f9cb46` exports `RfidEvidenceIdentity` and
  `RfidEvidence` in `packages/farm-protocol/src/state.ts`, under each material's
  optional `rfidEvidence`. It preserves separate Bambu `tray_uuid` and `tag_uid`
  through `bambuTrayEvidence` in `packages/connector/src/bambu/ams.ts`.
  `packages/connector/src/moonraker/orca-u1-observations.ts` and `u1-tools.ts`
  retain U1 `CARD_UID` text or bytes with `physicalHead` provenance.
  Limits are three distinct fields, 64 text units, and 32 bytes. Present malformed
  or oversized evidence becomes `unavailable`, not a partial usable set.
  This is narrower than the adapter's 64-number array bound. Preserve the
  producer's stricter bound and physical provenance at the runtime join.

The names `RfidDeliveryOffer` and `rfidOffers` below are proposed contract names,
not current exports. This document does not redefine matching or port upstream code.

## Current producer and consumer chain

| Path and actual type or function                                                                                           | Relevant behavior                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/connector/src/spoolman/bounded-read.ts`, `createBoundedSpoolmanReader`                                           | Reads ordered pages including archived rows. At most 256 pages, 10,000 rows, 256 KiB per response, 4 MiB total, and 10 seconds per traversal. Strictly increasing IDs and complete pagination are required. Failure returns no partial inventory.                                                                                                                              |
| `packages/connector/src/spoolman/read.ts`, `parseSpoolmanSpoolInventory`, `SpoolmanSpool`                                  | Produces normalized items with farm, service, `observedFrom`, and `observedTo`. Arbitrary extras stay inside the complete mirror.                                                                                                                                                                                                                                              |
| `packages/connector/src/runtime/spoolman-provider.ts`, `SpoolmanSnapshot`, `createSpoolmanProvider`                        | Maintains one traversal and socket. `kind` is observed only while connected, not invalidated, and age is below 30 seconds. Events invalidate immediately. Reads coalesce with a one-second floor, refresh after 15 seconds, and back off to 30 seconds after failures. Disconnect changes its internal generation and rejects obsolete reads. That generation is not exported. |
| `packages/connector/src/runtime/collect.ts` and `agent.ts`, `onInventory`                                                  | The collector supplies full snapshots. The agent fans them to `spoolMembership.update`, `snapshots.setInventory`, and the optional observer. Join here or within the snapshot provider before discarding full items.                                                                                                                                                           |
| `packages/connector/src/runtime/spool-inventory.ts`, `summarizeSpoolman`, `inventoryAt`                                    | Sorts active rows first, then numeric ID, takes at most eight, and clips display fields. It retains truthful `total`, not proof that the visible rows are complete.                                                                                                                                                                                                            |
| `packages/connector/src/runtime/farm-snapshot-provider.ts`, `setInventory`, `observe`, `snapshot`                          | `setInventory` currently keeps only the summary. Snapshot sizing first fits printer state, then tries summary counts from eight down to zero with `validatedStatusMessage`. The 2048-byte application cap includes JSON escaping, UTF-8, and worst-case sequence width. It may omit inventory entirely.                                                                        |
| `packages/farm-protocol/src/inventory.ts`, `SpoolInventory`, `SpoolSummary`; `channel.ts`, `StatusMessage`                 | Strict bounded schemas. `serviceId` and `spoolId` are optional for older producers. `parseStatusMessageTolerant` can drop an invalid inventory while retaining otherwise valid printer status. It does not tolerate arbitrary new top-level or printer fields.                                                                                                                 |
| `apps/farm/app/utils/farm-view.ts`, `FarmSpoolObservation`; `apps/farm/app/pages/farm.vue`, `spoolContextFor`              | Inventory is tied to the authenticated agent. The current page supplies farm scope and `viewEpoch`, current row, inventory, and clocks to `spoolConfirmationContext`. Historical inventory is unusable.                                                                                                                                                                        |
| `apps/farm/app/utils/active-spool-confirmation.ts`, `SpoolConfirmationContext`, `SpoolConfirmationDraft`                   | The service must be the sole current inventory from the assigned agent. The guard checks live authenticated observation, exact scope and browser generation, Moonraker ownership, service, reported slot, one present non-archived row, and assignment elsewhere. It currently sees only summary rows and checks no RFID.                                                      |
| `apps/farm/app/components/farm/ActiveSpoolAssign.vue`                                                                      | `setDraft` creates a selection. `confirm` rereads `props.spoolContext()`. `confirmSpoolDraft` reloads saved selections, checks again, and emits change only after successful storage. Repair is a separate explicit action.                                                                                                                                                    |
| `apps/farm/app/utils/confirmed-spool-storage.ts`, `ConfirmedSpoolScope`, `ConfirmedSpoolBinding`, `ConfirmedSpoolEnvelope` | Full scope is farmId, printerKey, assignmentId, and agentId. The key uses farm and printer, but the stored envelope validates all four. Version 2 stores slot bindings of serviceId plus spoolId, at most 17 slots and 16,384 bytes. Legacy numeric selections remain unconfirmed.                                                                                             |

## Existing reads do not supply inventory detail

`packages/farm-protocol/src/printer-detail.ts` has `PrinterDetailQueryKind`,
`PrinterDetailQueryRequest`, and `PrinterDetailQueryResponse`. Its generic scalar
records, cursor, and 100-item limit do not authorize arbitrary resource reads.
Its enumerated kinds cover files, history, totals, configuration, queue, power,
timelapse, updates, and temperature history. None reads Spoolman inventory.

`packages/farm-protocol/src/printer-detail-stream.ts` has typed
`PrinterDetailStreamQueryRequest` and `PrinterDetailStreamQueryResponse` with
`unsupported`, `not-found`, and `too-large` refusals. Its `materials` capability
is observation detail, not permission to query a spool row. There is no inventory
query kind. Do not tunnel a new read through configuration, files, or generic records.

`packages/farm-protocol/src/api-query.ts` separately defines
`ApiSpoolMembership` and the `spool-membership` request, gated by
`API_SPOOL_QUERY_SUPPORT_HEADER`. `runtime/api-query.ts` reads the complete mirror
through `createSpoolMembershipReader`; it returns only serviceId, spoolId,
`present`, and observedAt. The signalling runtime uses that for API membership.
It returns no row, archived flag, RFID evidence, slot qualification, or uniqueness
proof. Its 5500-byte result cap is not the browser snapshot budget. Do not use it
as browser confirmation evidence or add a printer scope. An inventory-detail
query would need a separate authorization and compatibility design. It is deferred.

## Proposed delivery contract and byte budget

Add only optional `rfidOffers` to `SpoolInventory`, an array of zero to 16 strict
`RfidDeliveryOffer` objects. Each object has these required fields:

| Field                        | Exact bound and meaning                                                                                                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offerId`                    | Valid UUID, new for every changed qualification input or successful inventory refresh. Ephemeral identity, never a stored assignment or permission.                                             |
| `assignmentId`, `printerKey` | Existing `RtcAssignmentRef` constraints. Must identify exactly one assignment on this authenticated snapshot session.                                                                           |
| `slot`                       | Existing material slot, 1 to 32 units, exactly reported once. Reject numeric aliases and `__proto__`.                                                                                           |
| `observedAt`                 | Nonnegative safe integer wall time of the printer evidence, never delivery time.                                                                                                                |
| `row`                        | Current `SpoolSummary` projection of the actual unique complete-inventory item. Require its otherwise optional positive safe `spoolId`; require `archived: false`. No arbitrary extras or tags. |

The envelope supplies serviceId, inventory observedAt, and stale. Require serviceId
for any offer. Farm and agent come from the authenticated view and assignment
binding, never a free-standing offer claim. Permit at most one offer per exact
assignment and slot, with no duplicate offer IDs. Sort by assignmentId and slot.
A packet can contain a bounded prefix of qualified offers. A missing offer is
unavailable, never a negative match or permission to retain a previous offer.

Keep literal and canonical evidence Connector-local. The browser needs an opaque
identity for revalidation plus the actual row, not another matching implementation.
The producer keeps the full successful `OfferResult` with provenance until it
invalidates the offer. Do not synthesize a row from `spoolId`, the tag, or picker text.

Size the entire snapshot through the existing validator. First retain the existing
printer and safety payload. Then fit offers and summary rows within 2048 UTF-8
bytes and 2048 string units, including the worst-case sequence width. Try the
largest bounded offer prefix with zero ordinary rows, then fit up to eight ordinary
rows in the remaining space. If no complete offer fits, send ordinary inventory
under the current policy. Never split an offer from its row, truncate identifiers,
raise the frame limit, or discard printer safety fields to fit an offer. `total`
continues to count the complete inventory, not summaries plus offers. Do not append
offer rows to the eight-row summary array or count them twice.

Keep the extension inside optional inventory. A current tolerant older browser
will drop the extended inventory and retain printer status. A strict older parser
may reject the entire snapshot. Therefore emit only the existing shape to peers
without positive support for this extension. No existing capability examined here
negotiates `rfidOffers`; connectorVersion alone is not proof. Implementation unit 1
must add explicit read-only session support negotiation through the existing session
binding, with absence defaulting to off. Never send an unknown field to probe support.
Until negotiation is available, delivery remains disabled. Do not export raw
`rfidEvidence` in old peers' strict `PrinterState` as a side effect of this join.

## Freshness, generation, and cancellation

The runtime owns a qualification generation separate from browser `viewEpoch`.
Pass that generation to the adapter's `viewGeneration`. Never pretend the Connector
knows the browser's counter. Bind received offers to the browser's current full
scope and viewEpoch. Bind runtime offers to their current session assignment refs.

Revoke the old offer before recomputing on any raw identity or provenance change,
slot change, explicit spool-ID change, Moonraker ownership change, printer epoch
change, assignment change, service change, inventory invalidation, refresh result,
disconnect, abort, or provider close. Allocate a new offerId even if the eventual
spool ID is unchanged. A callback from an older qualification generation cannot
publish. Complete-current inventory is necessary on every recomputation.

Use existing printer freshness and material observation deadlines. In particular,
`farm-snapshot-provider.ts` currently retains material evidence for 5000 ms.
Inventory expiration uses the earlier of the provider's remaining 30-second age
window and `observedFrom + 30_000`, measured conservatively with monotonic elapsed
time. This avoids granting a new 30 seconds to the last page of an old traversal.
Do not refresh either timestamp when serializing. Schedule snapshot publication
at the earliest dependent deadline so expired offers disappear without waiting for
another event. No second arbitrary RFID TTL is introduced.

The browser rejects historical, stale, unauthenticated, out-of-order, mismatched,
or expired offers. Compute remaining deadlines at receipt from source timestamps
and existing clock checks, then reduce them by monotonic elapsed time. Repeated
snapshots cannot extend them. A missing inventory, missing offer, changed offerId,
changed row, closed connection, view change, or deadline expiry cancels an RFID
draft and its confirmation action. Drop late callbacks after cancellation.
Manual drafts and saved selections are independent and remain intact.

## Display and deliberate confirmation

1. Display the offered row beside the exact reported slot, even when it is outside
   the picker summary. Show spool ID, service, name, material, color text, remaining
   quantity, and location with existing pt-BR formatters. Unknown values remain
   unknown. Copy: "Bobina encontrada pelo RFID. Revise os dados antes de selecionar."
2. "Selecionar bobina encontrada" creates an RFID draft containing the existing
   `SpoolConfirmationDraft` plus offerId and a copy of the displayed row. Bind it
   to the current full scope and browser viewEpoch. Do not select on arrival.
   If a manual draft exists, require an explicit replacement choice before creating
   the RFID draft. Preserve it on cancellation. A saved binding remains effective
   until the operator deliberately confirms its replacement.
3. On "Confirmar bobina nesta bandeja", read `spoolContextFor` again. Require the
   same current offerId, scope, viewEpoch, service, slot, displayed row, and fresh
   evidence deadlines. Supply the actual delivered row to the existing guard only
   for this RFID draft. If the summary also contains that ID, deduplicate identical
   rows by the scoped ID. Conflicting rows refuse confirmation. Do not inject the
   offer row into general inventory or make absent manual IDs confirmable.
4. Run all existing guard checks, including non-archived presence and assignments
   elsewhere. A boolean membership result or candidate ID cannot bypass them.
   Reload storage and recheck before `saveConfirmedSpool`. Persist only the existing
   serviceId and spoolId binding under the full scope. Never persist an offer as
   confirmation. Storage failure leaves the draft unconfirmed and emits no change.
   Do not invoke repair automatically. Keep the explicit repair workflow and warning.
5. Announce success only after storage succeeds. Changed evidence says
   "Os dados mudaram. Revise e selecione a bobina novamente." Cancellation says
   "Sugestão cancelada. A seleção anterior foi mantida." Use text and accessible
   status announcements, not color alone.

Confirmation records the operator's choice against the latest delivered evidence.
It cannot prove a physical installation or an event the Connector has not observed.
There is no new remote confirmation transaction in this design. No inventory write,
automatic enrichment or assignment, new printer scope, numeric tag alias, HTTP
printer fallback, or command-input influence before successful confirmation is allowed.

## Original nine-row example and exact cases

This synthetic complete normalized inventory belongs to service
`11111111-1111-4111-8111-111111111111`. All nine rows are active. Every row has
`filament.extra = {}`, `remaining_weight = 250`, `location = null`, and filament
material `PLA` and color `336699`. The table supplies every ID, filament name,
and `extra.tag`; other optional normalized fields are null.

| ID  | Filament name | Literal extra.tag  |
| --- | ------------- | ------------------ |
| 1   | Azul 1        | `"04112233445501"` |
| 2   | Azul 2        | `"04112233445502"` |
| 3   | Azul 3        | `"04112233445503"` |
| 4   | Azul 4        | `"04112233445504"` |
| 5   | Azul 5        | `"04112233445505"` |
| 6   | Azul 6        | `"04112233445506"` |
| 7   | Azul 7        | `"04112233445507"` |
| 8   | Azul 8        | `"04112233445508"` |
| 9   | Azul 9        | `"04AA9988776655"` |

The exact live slot `ams:0:1` reports original `tag_uid = "04AA9988776655"`.
Only row 9 qualifies against all nine rows. The ordinary summary is IDs 1 through
8 before byte fitting. An example proposed inventory payload is below. The empty
summary represents a tight frame that retained the offer. It does not mean empty
inventory. This is the inventory member, not an independently valid full snapshot.

```json
{
  "observedAt": 1800000000000,
  "stale": false,
  "total": 9,
  "serviceId": "11111111-1111-4111-8111-111111111111",
  "spools": [],
  "rfidOffers": [
    {
      "offerId": "44444444-4444-4444-8444-444444444444",
      "assignmentId": "22222222-2222-4222-8222-222222222222",
      "printerKey": "printer-a",
      "slot": "ams:0:1",
      "observedAt": 1800000001000,
      "row": {
        "spoolId": 9,
        "name": "Azul 9",
        "material": "PLA",
        "colorHex": "336699",
        "remainingGrams": 250,
        "location": null,
        "archived": false
      }
    }
  ]
}
```

| Change from that example                                                                                | Required result                                                                                                                             |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Row 9 absent from summary but included as the current offered row                                       | Display row 9; explicit selection and confirmation can succeed through the scoped guard.                                                    |
| Add the same tag to row 8 or a tenth active row                                                         | Adapter refuses ambiguity using the complete inventory. Eight visible rows cannot prove uniqueness.                                         |
| Truncated page, duplicate ID, traversal timeout, response over 256 KiB, total over 4 MiB or 10,000 rows | No complete-current inventory and no offer. Never qualify a retained partial page set.                                                      |
| Raw producer says unavailable, only SKU is present, or slot is numeric alias `1`                        | No offer. Do not reinterpret display RFID or SKU as raw identity.                                                                           |
| Same numeric ID in another service, assignment changes, or browser viewEpoch changes                    | Cancel RFID draft; require a new scoped offer and selection.                                                                                |
| UID changes to another valid UID while row 9 stays selected                                             | Old offerId is revoked before recomputation. Confirmation with the old ID refuses.                                                          |
| Same inventory contents returned by a successful refresh                                                | New offerId; old RFID draft requires review again.                                                                                          |
| Spool event, socket loss, material age reaches 5000 ms, or inventory age reaches 30,000 ms              | Remove offer and disable its confirmation immediately at the known deadline or invalidation.                                                |
| Offer row becomes archived, absent, assigned elsewhere, or conflicts with same-ID summary row           | Refuse confirmation. Retain saved selection and unrelated manual draft.                                                                     |
| Payload is 2048 bytes or units, then grows to 2049 in either measurement                                | Boundary size may pass validation; larger payload loses whole optional offers or inventory. Printer status remains within its existing cap. |
| More than 16 offers, duplicate offerId, duplicate assignment-slot, missing serviceId or row spoolId     | Invalid extension. Browser cannot confirm from it. No clipping into a seemingly complete valid offer.                                       |
| No offer fits even after all ordinary summary rows are removed                                          | Omit offers; preserve ordinary bounded inventory if it fits. No detail read or automatic retry to recover an offer.                         |
| Older producer omits offers, peer lacks positive support, or inventory extension is rejected            | Ordinary behavior only. Current tolerant readers drop bad inventory; strict old peers receive the legacy shape.                             |
| Operator cancels, manual draft exists, storage read/write fails, or saved data needs repair             | No automatic replacement or success emission. Preserve existing guards and explicit repair consent.                                         |

## Two bounded implementation units

1. **Connector and protocol delivery owner.** Own
   `packages/connector/src/runtime/{agent,farm-snapshot-provider,spool-inventory}.ts`,
   the existing read-only session binding and sender path,
   `packages/farm-protocol/src/{inventory,channel}.ts`, and the minimal session
   support schema needed for positive negotiation. Consume the two actual commits
   above after integration. Retain complete inventory only within existing bounds,
   join raw evidence before summary, implement revocation and conservative deadlines,
   project the real row, and serialize optional offers under the unchanged cap.
   Acceptance is exact payload bounds, nine-row and hidden-duplicate behavior,
   stale refresh cancellation, obsolete callback rejection, and legacy-shape delivery
   without support. Keep printer commands and inventory writes untouched.
   Change and run only directly affected exact test files, including
   `tests/unit/spool-inventory-protocol.test.ts` if modified, and new explicit
   runtime delivery test files. Select session test paths from the actual diff.
2. **Browser confirmation owner.** Own
   `apps/farm/app/utils/{farm-view,active-spool-confirmation}.ts`,
   `apps/farm/app/pages/farm.vue`, and
   `apps/farm/app/components/farm/ActiveSpoolAssign.vue`. Consume unit 1's reviewed
   schema. Deliver current offered rows into a draft-specific guard context,
   preserve the eight-row picker, bind scope and generation, and require deliberate
   selection followed by confirmation. Acceptance is row 9 success, hidden duplicate
   refusal upstream, cancellation on every generation and freshness case, conflict
   refusal, manual-draft preservation, existing storage failure and repair behavior,
   and no change emission before successful persistence. Modify and run exactly
   `tests/unit/active-spool-confirmation.test.ts` plus any new exact changed-file
   unit test paths. Keep `confirmed-spool-storage.ts` format unchanged.

These units have distinct ownership and a real dependency. Neither author starts
browser delivery against a draft schema. Native gates own lint, typecheck, and build.
Browser, e2e, integration, database, hardware, and final acceptance remain deferred.

## Evidence limits

This document was checked with bounded source searches and local immutable commit
reads. Gortex symbol navigation failed with `search_symbols: context deadline
exceeded`; no graph indexing or daemon configuration changed. No runtime, browser,
service, simulator, hardware, or database was exercised. The two implementation
commits were compared as available local commits, not represented as integrated
baseline exports. This design adds no endpoint, UI implementation, or runtime code.
