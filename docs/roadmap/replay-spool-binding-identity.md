# Persisted Spoolman identity for replay amounts

## Scope and pinned evidence

Design only, based on code SHA `a2fa0f7df67de5666db78aa11372451228d0e5a2`. This is the prerequisite identified in [the implementation queue](../IMPLEMENTATION-QUEUE.md#next-integration-slice-replay-spool-amount) for #1135. No product behavior changes or runtime qualification accompany this document.

Persist the identity the operator actually confirms before replay may consume grams. Numeric spool IDs identify rows within a Spoolman service, not across services. Existing numeric selections remain readable without becoming evidence for grams. This design concerns browser-local manual selection only. It adds no printer commands, booking, RFID confirmation protocol, server assignment migration or initial-weight contract.

## Actual sources and callers

Paths below refer to the pinned SHA.

| Source | Current behavior and consequence |
| --- | --- |
| [slot-spools.ts](../../apps/farm/app/utils/slot-spools.ts), `activeSpoolStorageKey` and `readActiveSpoolAssignments` | Reads `openfarm.active-spool.${farmId}.${printerKey}` from localStorage. Values are a slot-to-positive-safe-integer map. Farm and printer exist only in the key; the value records no service, Connector or assignment incarnation. |
| [ActiveSpoolAssign.vue](../../apps/farm/app/components/farm/ActiveSpoolAssign.vue), `pick`, `save`, `writeStored` | Picker changes and numeric saves immediately persist that map and emit numeric assignments. Mount and scope changes read and emit it. `availableSpools` contains summaries, not their service identity. A current picker option cannot establish the origin of an old selection. |
| [farm.vue](../../apps/farm/app/pages/farm.vue), `availableSpoolsFor`, `spoolsFor`, inspector | Filters inventory by the row's agent and freshness, drops service context when passing picker options, and holds emitted numeric maps by assignment ID. [FarmPrinterCard.vue](../../apps/farm/app/components/farm/FarmPrinterCard.vue) forwards picker props and selection events. |
| [slot-spools.ts](../../apps/farm/app/utils/slot-spools.ts), `activeSlotSpools` | Requires authenticated, non-historical printer observation and suppresses manual projection when Moonraker manages the external spool. Selects inventory by `agentId`, requires a present service ID and fresh mirror, then joins by number. Presence of a current service ID is not equality with a persisted service ID. The map currently overwrites duplicate spool IDs and does not project grams. |
| [useReplayLive.ts](../../apps/farm/app/composables/useReplayLive.ts) and [printer detail](../../apps/farm/app/pages/impressoras/%5BprinterKey%5D.vue) | Call `activeSlotSpools` without assignment overrides, so they read storage. Replay checks the selected farm against the current view. Farm cards instead may use the in-memory override. All must consume one identity-aware contract. |
| [replay-live.ts](../../apps/farm/app/utils/replay-live.ts), [replay-view.ts](../../apps/farm/app/utils/replay-view.ts) | Join active spools to material slots and carry percentage/color into `ReplayMaterial`, without grams. `ActiveSpool` already permits optional integer `remainingGrams` in [status.ts](../../packages/farm-protocol/src/status.ts). |
| [farm-view.ts](../../apps/farm/app/utils/farm-view.ts), `onSnapshot` and `spoolInventoryStale` | Admits snapshots against the current session/scope, sequence, exact printer set and bounded message. Stores one inventory observation per agent inside the selected farm view. Historical, unavailable, explicitly stale or monotonic age at least 30 seconds is unusable. `FarmSpoolObservation` has no separate farm field; callers must preserve its enclosing scope. |
| [Spoolman config](../../packages/connector/src/spoolman/config.ts), [provisioning](../../packages/connector/src/provisioning/spoolman.ts), `commitSpoolman` | Service identity is a configured UUID. Provisioning accepts an explicit ID or preserves the previous ID for the same origin, otherwise generates one. It is not a browser-generated identity or an upstream database fingerprint. |
| [spoolman-provider.ts](../../packages/connector/src/runtime/spoolman-provider.ts), [spool-inventory.ts](../../packages/connector/src/runtime/spool-inventory.ts), [inventory.ts](../../packages/farm-protocol/src/inventory.ts) | Provider reads under configured farm/service context; summary and `inventoryAt` retain service ID. Authenticated status supplies the browser's evidence. Summary is bounded to eight rows, remaining grams may be null or negative, and initial grams are absent. Missing rows do not imply an empty spool. |
| [slot-bindings-load.ts](../../apps/farm/app/utils/slot-bindings-load.ts), [useFarmSlotBindings.ts](../../apps/farm/app/composables/useFarmSlotBindings.ts), `verifiedSlotBindings` | Separate farm-scoped HTTP library slot records and individually fetched spool rows provide tray weights. They do not prove the original browser-local numeric assignment's service. Do not merge these identities or infer equivalence between library printer IDs and printer keys. |

[slot-spools.test.ts](../../tests/unit/slot-spools.test.ts) currently covers exact agent/spool and zero percentage, stale/other-agent mirrors, and absence of both active-spool grams and replay grams for numeric-only assignments, including another farm and another service. Its separate library-binding cases reject invalid IDs and conflicting records/assignments. These assertions remain; the new confirmed-binding cases must be additional coverage. This document reports source inspection, not execution of these unchanged tests.

## Proposed storage contract

Use a separate versioned key `openfarm.active-spool.v2.${farmId}.${printerKey}`. Do not change the legacy key's shape. A v2 envelope contains `version: 2`, exact `farmId`, `printerKey`, `assignmentId`, `agentId`, and `slots`, keyed by exact protocol slot strings. Each slot value contains `spoolId` and `serviceId`. `spoolId` is a positive safe integer and `serviceId` uses the protocol UUID schema. Slot bounds follow the existing 1–32 character contract. Do not normalize slot aliases for this join.

Farm/printer scope is duplicated in the envelope so copied or mis-keyed data cannot establish identity. Agent and assignment IDs bind the selection to the authenticated printer assignment incarnation. They prevent reuse after reassignment, even if a printer key survives. Service identity belongs to each slot because confirming one slot must not silently rebind others. No origin, credentials, account identifiers, cached grams, initial grams or fabricated service UUID belong in this record. Local storage records a user selection, never command authority or proof of physical installation.

Parse stored JSON as unknown with a bounded strict schema before use. Reject malformed, future-version and scope-mismatched envelopes for evidence. Model read results explicitly as absent, legacy-unconfirmed, confirmed or invalid; do not represent legacy records by optional service fields on confirmed bindings. Existing helper signatures that accept numeric overrides must never gain grams through implicit enrichment.

A present v2 key is authoritative, including an empty `slots` object. An invalid present v2 value yields unknown and a repair prompt, not fallback to legacy. If v2 is absent, read legacy as unconfirmed display-only selections. Never upgrade on mount, inventory arrival, reconnect, farm switch or replay opening. Do not write to the legacy key from the new flow. Older clients can still read their old map, but their later writes cannot override a present v2 selection. Cross-version editing is deliberately unsupported; rollback sees the old map without grams evidence.

## Confirmation and invalidation

The picker receives the authenticated selected farm, printer assignment and inventory service context together with its options. Selecting an option or entering a number creates a draft. A deliberate accessible action, for example "Confirmar bobina nesta bandeja", confirms the displayed farm, impressora, slot and spool in the current service. Legacy data uses "Confirme a bobina no serviço atual". Unknown amount uses "Quantidade desconhecida". Expose a readable service identifier without exposing its private origin.

Immediately before saving, recheck current farm/view generation, assignment ID, agent, printer key, live non-historical observation, absence of Moonraker management, mirror freshness, service equality with the draft, exact slot membership and an unambiguous non-archived spool row. A farm/service/assignment change while the prompt is open invalidates the draft. A typed ID missing from the bounded mirror cannot be confirmed in this slice. Do not fetch an unrelated HTTP row to bypass this requirement. Preserve the draft and explain unavailability; do not retry automatically.

Persist only the explicitly confirmed slot and emit the complete identity-bearing result after a successful storage write. Storage denial leaves it unconfirmed and shows a save failure; do not claim persistence or let a numeric optimistic event unlock grams. Reconfirming the same numeric ID under a new service is a new explicit confirmation. Unlink removes that slot from v2; write an empty authoritative envelope for the last removal so old legacy entries cannot reappear. Other legacy slots stay visibly unconfirmed until individually confirmed or removed.

At read time, require matching envelope farm, printer, agent and assignment, matching entry slot/spool/service, and current authenticated inventory from that same agent within that farm view. Require exactly one usable spool claim; contradictory duplicate IDs or multiple candidate inventories yield unknown, never last-write-wins. Keep the Moonraker-managed suppression. Read-only stale/degraded/historical paths may show the saved selection with an unavailable indication but cannot confirm, rebind or supply cached grams. Clearing a local selection can remain a local action and sends no command.

Switching service S1 to S2 invalidates S1 entries immediately for projection, even when S2 contains the same numeric spool ID. Keep the saved S1 identity for explanation; never replace its service ID automatically. Freshness recovery of the same service can restore a still-matching confirmation. Replacing a Spoolman database at the same origin must rotate the configured service UUID through the existing authorized provisioning boundary. Current provisioning preserves identity for the same origin, so this design cannot detect a replacement that reuses its UUID. Browser heuristics based on URL, name, color, grams or row ID cannot fix that limitation. Operational rotation and its contract must be established before claiming replacement safety; this document does not alter provisioning.

## Projection and migration boundary

Only a matching confirmed binding unlocks `remainingGrams` from the current summary. Null or absent amount stays absent in the active-spool result and `ReplayMaterial.spoolmanRemainingGrams`; zero remains literal zero. Preserve signed negative grams as reported, never clamp to availability or treat them as permission to print. Percentage and grams are independent; initial weight is not required to show grams. Do not invent initial weight from percentage.

Legacy percentage/color behavior may remain for compatibility, but it is not a verified service binding and must never unlock grams. File filament color stays distinct from selected spool color. A stale or mismatched confirmed record supplies no inventory-derived amount. Recompute on farm/service changes and storage changes, including clearing same-page in-memory overrides; an already open replay must drop an old farm's amount before rendering the next farm. No inventory amount changes command eligibility, signed envelopes or Connector safety rules.

Migration is lazy and per confirmed slot, confined to browser storage. Preserve the old map, carry untouched numeric entries only as unconfirmed UI state, and never copy a current service ID onto them. No SQL migration, server backfill, account synchronization or Connector assignments-file migration is part of this work. Separate HTTP library bindings and Moonraker-reported active spool identity require their own contracts before they can substitute for this confirmation path.

## Bounded implementation units

Units have distinct ownership. B and C can start after A's contract is fixed; D waits for both. No unit is qualified by this design alone.

| Unit and owned files | Acceptance boundary |
| --- | --- |
| A. New browser storage/parser utility and its new exact unit test file | Define the v2 envelope/read variants and save result. Cover legacy preservation, malformed/future versions, scope mismatch, authoritative empty envelope, failed writes and removal without resurrection. No UI or replay edits. |
| B. `ActiveSpoolAssign.vue`, `FarmPrinterCard.vue`, `farm.vue`, and focused changed/new assignment tests | Carry full current context instead of bare summaries/numeric events. Draft then confirm with final context recheck. Remove numeric optimistic overrides, retain unconfirmed legacy display, handle blocked storage and scope changes. No projection or replay helper edits. |
| C. `slot-spools.ts`, `tests/unit/slot-spools.test.ts` | Consume A's confirmed contract and current farm scope. Preserve numeric-only unknown-grams assertions. Reject mismatches/ambiguity and project current signed grams including zero only after full equality. No picker/replay edits. |
| D. `useReplayLive.ts`, printer detail page, `replay-live.ts`, `replay-view.ts`, `ReplayDialog.vue`, `FilamentMatch.vue`, exact changed replay/dialog tests and new focused amount test | Integrate confirmed reads on every caller and carry optional grams through replay. Show grams independently of level/initial weight; clear old-farm data. Keep existing presentation and command assertions. No storage schema changes. |

Only execute explicit changed test file paths. The gate owner runs lint, typecheck and build separately for the candidate. Database, simulator, integration, security acceptance, browser and e2e qualification remain pending under repository policy. No hardware commands are permitted in automated tests.

## Literal acceptance cases

Use synthetic farm A and farm B, printer P, slot `ams:0:0`, spool 11, services S1 `00000000-0000-4000-8000-000000000011` and S2 `00000000-0000-4000-8000-000000000022`. Test IDs stand for validated farm/assignment/agent fixtures, not production accounts.

| Given and transition | Required observation |
| --- | --- |
| A/P/slot confirmed for S1/11, fresh authenticated row has 250 g | Active-spool `remainingGrams` and replay `spoolmanRemainingGrams` equal 250; dialog shows 250 g without initial weight. |
| B/P/slot has S2/11 with 500 g; only A has confirmation | Switching A to B immediately removes 250 g and yields unknown, never 500 g. After an explicit B confirmation, B shows 500 g; A still shows 250 g when selected again. |
| A switches from S1 to S2, both contain 11, S2 reports 500 g | Saved S1/11 stays recorded but supplies no grams. Reconfirm S2/11 explicitly to show 500 g. An open S1 confirmation cannot save after the switch. |
| Same origin receives a replacement database with rotated S2 | Same invalidation as above. If UUID remains S1, report the identity-contract limitation; do not assert automatic detection. |
| Matching fresh S1/11 reports 0 g and no initial weight or percentage | Project literal 0 and display 0 g, never unknown and never an inferred fraction. Spool ID 0 remains invalid. |
| Matching S1/11 reports null grams | Omit amount and show unknown, even with a known percentage. |
| Matching S1/11 reports -5 g | Preserve -5 g; do not turn it into zero, a positive amount or print authorization. |
| Legacy `{ "ams:0:0": 11 }` plus fresh S1/11 reporting 250 g | Saved selection remains visible but both grams fields stay absent until explicit confirmation; no automatic storage upgrade. |
| Missing service ID, missing/capped-out spool, archived spool, conflicting duplicate 11, wrong agent/printer/assignment/slot, or copied A envelope under B | Unknown grams and no confirmation from that evidence. No remapping or last-write-wins. |
| Mirror age exactly 30 seconds, historical mirror, disconnected/degraded observation, or absent inventory | Unknown grams, saved identity retained, confirmation unavailable. Reconnect alone never promotes legacy identity. |
| Remove final v2 slot while legacy still contains 11, then reload | Empty v2 stays authoritative; 11 does not reappear. Failed persistence reports failure and never claims a confirmed saved binding. |

## Evidence limits

Inspected the files above and the current queue without running product code. Gortex navigation was unavailable because the checkout had no bound view; bounded text searches supplied the evidence without indexing or daemon changes. This design does not prove runtime authentication, cross-tab updates, storage failure UX or service replacement rotation. Those require the assigned implementation checks and later permitted acceptance gates.
