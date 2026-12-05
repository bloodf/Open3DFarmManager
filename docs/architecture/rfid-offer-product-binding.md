# RFID offer to confirmed spool: implementation contract

## Decision and reviewed revisions

Build matching against the complete Connector inventory, then offer one identity to
an operator. The current browser snapshot cannot establish a unique RFID match.
This closes the implementation prerequisite in [the slot/RFID roadmap](../roadmap/slot-rfid-integration.md),
with follow-up tracked by [#1134](https://github.com/bloodf/Open3DFarmManager/issues/1134)
and [#1057](https://github.com/bloodf/Open3DFarmManager/issues/1057). These links are
tracking references, not evidence that either workflow is already implemented.

Product source reviewed: `1547b4a1448d134b1e95d4e3b8f61205605da05c`.
Owner plugin source read at immutable revisions:

- [Spooler netprinters.py](https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/plugin/spooler/netprinters.py),
  `_tag_ids`, `spool_tags`, `match_spool`, `place_spool`;
  [rfid.py](https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/plugin/spooler/rfid.py), `tray_tag`.
- [U1 u1.py](https://github.com/bloodf/u1control/blob/9a3e3e0f612c34488e9dee7792e705d7a7335bee/src/u1control/u1.py),
  `rfid_tags`. No hardware capture was reviewed.

## Actual producer and consumer contracts

| Stage                 | Current evidence and consequence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bambu producer        | `packages/connector/src/bambu/ams.ts`, `material`, calls `bambuTrayTag` in `orca-rfid-observation.ts`. It prefers `tray_uuid` (shared spool identity across chips), otherwise `tag_uid` (chip identity), and emits only `rfid.tag`. Slots are literal `ams:<amsId>:<slotId>`, `external`, or `external:254` where supported by the producer. Original spelling, both simultaneous fields and their provenance are lost. A preferred UUID can hide a conflicting chip UID.                                                                          |
| U1 producer           | `packages/connector/src/moonraker/orca-u1-observations.ts`, `u1RfidTags`, reads `filament_detect.info[physicalHead].CARD_UID`, `MAIN_TYPE`, `VENDOR`, `SKU`. Byte-array UID is converted to uppercase hex; all-zero UID becomes empty. `u1-tools.ts`, `snapmakerU1Materials`, emits `rfid.tag` and `rfid.sku`, bounded to 64 characters, on the actual `tool.tool` slot (`extruder`, `extruder1`, `extruder2`, `extruder3`). Physical heads 0–3 are not the 32 logical filament indices. SKU, material and vendor are not unique spool identities. |
| Protocol and browser  | `packages/farm-protocol/src/state.ts` allows only optional `rfid: { tag?: string; sku?: string }` within materials. `runtime/farm-snapshot-provider.ts` carries material observations and inventory in the snapshot. `apps/farm/app/utils/farm-view.ts` validates admitted complete snapshots and retains observation clocks/historical status. Thus the browser receives a display tag, not original Bambu identity fields or raw U1 bytes.                                                                                                       |
| Normalized inventory  | `packages/connector/src/spoolman/read.ts`, `SpoolmanSpool`, retains `id`, `archived`, `extra`, `filament.extra`, and `filament.vendor.extra`. Extra values are bounded strings, absent extras become `{}`; JSON-looking extra values remain opaque at this boundary. `SpoolmanPageContext.serviceId` is a UUID, supplied from Connector config by `runtime/spoolman-provider.ts`; it is not spool numeric ID, URL, vendor ID or a tag.                                                                                                             |
| Browser inventory gap | `runtime/spool-inventory.ts`, `summarizeSpoolman`, drops every extra field and sorts active rows before taking at most eight. `inventoryAt` can reduce this count further. `farm-protocol/src/inventory.ts`, `SpoolSummary`, contains optional `spoolId` and display fields; `SpoolInventory` contains optional UUID `serviceId`, `total`, freshness and summaries. Never prove uniqueness from this truncated list, even when the visible row is unique.                                                                                          |

The existing `spoolman/identity.ts` functions `spoolTagIds` and
`matchSpoolIdentity` are bounded source-derived helpers. `spoolTagIds` parses
quoted strings/arrays, separates comma/semicolon/pipe/newline, removes whitespace,
colons, hyphens and quotes, uppercases and accepts nonzero hex of length >=8.
`matchSpoolIdentity` prefers an explicit active numeric spool ID, otherwise finds
one active row intersecting either tag field. Its inventory tag policy prefers
`spool.extra.tag`; if absent/unusable it scans spool and filament extras. It does
not scan vendor extras. The pinned upstream also considers top-level `tags`,
which normalized `SpoolmanSpool` does not expose. No guessed `rfid`, `uid`,
`card_uids` or vendor-extra key becomes an added inventory requirement.

Do not call `matchSpoolIdentity` unchanged for this offer: explicit ID precedence
can conceal conflicting evidence, and a single union intersection does not prove
that all usable observed identities agree. Reuse `spoolTagIds` only for canonical
comparison; retain literal evidence separately. For U1 byte arrays, apply the
existing `u1RfidTags` byte-to-hex semantics before `spoolTagIds`; passing each byte
as a separate numeric tag would be incorrect. Upstream `place_spool` mutates
assignments and is explicitly outside this contract.

## Exact proposed adapter boundary (not an existing exported API)

This is a pure Connector-side adapter over the complete normalized inventory.
The names below are proposed; they do not imply protocol support already exists.
`SpoolmanSpool` below denotes the inferred schema type from `spoolman/read.ts`.

```ts
type IdentityField = 'tray_uuid' | 'tag_uid' | 'CARD_UID'
type LiteralIdentity = Readonly<{
  field: IdentityField
  literal: string | readonly number[]
}>
type OfferInput = Readonly<{
  scope: Readonly<{
    farmId: string
    printerKey: string
    assignmentId: string
    agentId: string
  }>
  viewGeneration: number
  serviceId: string // validated UUID of this inventory, never inferred
  slot: string // exact live material slot, never a numeric alias
  observedAt: number
  inventoryObservedAt: number
  live: boolean // authenticated active assignment, fresh, non-historical
  inventoryState: 'complete-current' | 'stale' | 'incomplete' | 'unavailable'
  moonrakerManaged: boolean
  slots: readonly string[]
  identities: readonly LiteralIdentity[]
  explicitSpoolId: number | null // independently reported, not tag-derived
  inventory: readonly SpoolmanSpool[]
}>
type OfferResult =
  | Readonly<{
      kind: 'offer'
      scope: OfferInput['scope']
      viewGeneration: number
      serviceId: string
      slot: string
      spoolId: number
      observedAt: number
      inventoryObservedAt: number
      evidence: readonly Readonly<{
        field: IdentityField
        literal: string | readonly number[]
        canonical: readonly string[]
      }>[]
    }>
  | Readonly<{
      kind: 'unresolved'
      reason:
        | 'observation'
        | 'inventory'
        | 'slot'
        | 'moonraker'
        | 'unknown'
        | 'ambiguous'
        | 'archived'
        | 'conflicting-identity'
    }>
declare function offerRfidSpool(input: OfferInput): OfferResult
```

All fields are readonly; the adapter neither writes nor returns command inputs.
Validate UUIDs, timestamps, positive safe IDs and bounded raw identities at the
producer boundary. Reject duplicate inventory IDs as incomplete evidence. Use
existing observation/inventory freshness decisions, not a second timeout policy.

For each usable observed field independently, compute matching non-archived rows
using the existing primary-tag/fallback-extra policy. Offer only when every usable
field resolves uniquely to the same row in the same service. Empty/all-zero fields
provide no identity; no usable field is unknown. Multiple rows are ambiguous;
only archived matches are archived. A usable unmatched second field or a different
explicit spool ID conflicts with a match; an explicit ID alone never qualifies an
RFID offer. Never reinterpret a decimal tag as a spool ID. Keep originals in the
result, including separators, case and byte arrays; canonical values are comparison
evidence only. Unsupported/duplicate live slots remain unresolved.

## Literal examples for the future exact-file test

These are synthetic contract examples, not captured printer reports. Service A is
`11111111-1111-4111-8111-111111111111`; service B is
`22222222-2222-4222-8222-222222222222`. Each case starts with complete, fresh
inventory in A, active spool 17, `extra.tag = '"04AA1122334455"'`, and live slot
`ams:0:1`, unless overridden.

| Literal input/change                                                                 | Required result                                                                                 |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `tag_uid = '04:aa:11:22:33:44:55'`                                                   | Offer `(A, ams:0:1, 17)`; preserve literal and canonical `04AA1122334455`.                      |
| U1 `CARD_UID = [4,170,17,34,51,68,85]`, actual reported U1 slot                      | Same canonical tag; offer only for that exact reported slot. No inferred Bambu slot conversion. |
| `tag_uid = '17'`, or old saved numeric selection `17`                                | Unknown RFID; never resolve through numeric ID alias.                                           |
| Same tag on active spools 17 and 18                                                  | Ambiguous; never choose first/lowest ID.                                                        |
| Only matching spool 17 is archived                                                   | Archived; do not offer it.                                                                      |
| Spool 17 archived, spool 18 active with same tag                                     | Only active 18 can qualify; archived rows are excluded.                                         |
| Service changes from A to B, both have spool 17                                      | Old offer/draft invalid; `(A,17)` is not `(B,17)`.                                              |
| Literal slot `1` while only `ams:0:1` is reported                                    | Slot unresolved; no numeric slot alias.                                                         |
| Stale inventory, incomplete pagination, or historical observation                    | Inventory/observation unresolved, even if one visible tag matches.                              |
| `tray_uuid = 'AABBCCDDEEFF0011'` matches 17; `tag_uid = '04BB1122334455'` matches 18 | Conflicting identity; do not hide chip conflict behind UUID preference.                         |
| UUID matches 17, usable chip UID matches no row; or explicit spool ID is 18          | Conflicting identity; no explicit-ID override.                                                  |
| Both fields match 17; only eight of nine inventory rows visible in browser           | Connector may qualify against all nine; browser cannot qualify from eight.                      |
| UID changes after offer, before confirmation                                         | Invalidate/recompute offer; prior tag alone cannot confirm any binding.                         |

## Operator confirmation and command isolation

`apps/farm/app/components/farm/ActiveSpoolAssign.vue` already has a two-step
selection/confirmation flow. Its `setDraft` calls `createSpoolDraft`; `confirm`
reads `props.spoolContext()` again and calls `confirmSpoolDraft` (or repair).
`active-spool-confirmation.ts`, `checkSpoolConfirmation`, checks exact scope,
view generation, live observation, Moonraker ownership, current service, supported
slot, exactly one present non-archived spool and no assignment elsewhere.
`confirmSpoolDraft` reloads stored selections and persists through
`confirmed-spool-storage.ts`; the component emits `change` only after storage
succeeds. This is browser-local operator selection, not physical installation,
Connector assignment persistence or an inventory mutation.

A future offer button may call the existing draft path only after operator
selection. Before doing so, re-read scope/service/slot and regenerate matching
against current evidence. Confirmation must revalidate that offer evidence as well
as the existing guard: the current guard checks no RFID and cannot by itself catch
a tag changing while scope/service remain stable. If the offered spool is outside
the bounded browser summaries, the current guard returns absent: retain the offer
as unavailable until a separately reviewed producer/consumer change supplies that
row. Do not bypass the guard or pretend a candidate is an inventory row.

Accessible proposed pt-BR copy: “Bobina encontrada pelo RFID. Revise o serviço,
a bandeja e a bobina antes de confirmar.” Selection remains unconfirmed until
“Confirmar bobina nesta bandeja”. Changed evidence clears the offer, not an
unrelated manual draft. No automatic assignment, tag-only confirmation,
Spoolman write, new command scope, or command-input influence before confirmation.
Existing WebRTC-only command policy and Connector safety remain unchanged.

## Ready bounded implementation unit and remaining gaps

**Ready unit:** implement only the pure adapter above in new
`packages/connector/src/spoolman/rfid-offer.ts`, importing `spoolTagIds` from
`identity.ts` and the inferred `SpoolmanSpool` schema type from `read.ts`.
Add only `tests/unit/spoolman-rfid-offer.test.ts`; run exactly
`npx vitest run tests/unit/spoolman-rfid-offer.test.ts`. Acceptance is every literal
case above, immutable inputs, duplicate-ID refusal, primary-tag versus fallback
extras, missing tag, same-service qualification and explicit-ID conflict, and rejection of SKU-only evidence. This
unit has no runtime, protocol, UI, storage or command caller. Do not replay existing
unchanged tests. It is ready because the adapter takes explicit raw evidence and
complete inventory; it does not claim those inputs are currently joined at runtime.

**Smallest upstream observation unit:** preserve both bounded original Bambu
fields and their provenance in `bambu/ams.ts` instead of relying on the collapsed
tag; extend `farm-protocol/src/state.ts` with an explicit bounded evidence schema
if raw evidence must reach the browser. Preserve current display `rfid.tag`.
Exact affected tests are `tests/unit/bambu-ams-telemetry.test.ts` and the changed
protocol test selected for that schema. U1 raw bytes are similarly lost between
`orca-u1-observations.ts` and `u1-tools.ts`; preserving them requires its own
producer change and `tests/unit/port-u1-tool-observations.test.ts`.

**Inventory and delivery unit still needed:** join raw observation evidence with
`spoolman-provider.ts` complete inventory before `summarizeSpoolman` truncation;
carry a bounded qualified offer through `farm-snapshot-provider.ts` and a reviewed
protocol field. Do not send all arbitrary extras or match the eight-row summary.
Current consumer `spoolConfirmationContext` receives summaries only. Reuse its
freshness/scope decisions and add offer revalidation at deliberate selection and
confirmation in `ActiveSpoolAssign.vue`. Budget the snapshot payload before adding
fields. Current `tests/unit/spool-inventory-protocol.test.ts` covers the bounded
inventory contract; change/run it only when that contract changes. The UI change
would change/run `tests/unit/active-spool-confirmation.test.ts` with literal tag
change/service change/storage failure cases. These are later units, not completed
by this document.

## Qualification limits

Documentation only: no implementation, tests, inventory writes, commands, hardware
or services were exercised. Lint/typecheck/build belong to the native gate;
integration, security integration, database, browser, e2e and final acceptance stay
deferred under the repository rules. Exact-file formatting and diff checks qualify
this document only. Gortex navigation could not resolve this worktree view;
bounded source searches were used without indexing or daemon changes.
