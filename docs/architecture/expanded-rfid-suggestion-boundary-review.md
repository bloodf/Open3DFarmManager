# Expanded RFID suggestion gate — boundary review

Review of the newly integrated current RFID suggestion gate: role and scope fences, the
two-row cap, expiry, and generation/assignment change handling, plus the limitations of
the inactive producer behind it.

Scope boundary: only the gate and its immediate contract surface are certified here. The
legacy `farm-status` RFID offer negotiation, the browser spool picker UI, the Spoolman
reader and the spool library are out of scope and are not certified by this document.

## Verdict

**Conditionally acceptable, inactive.** The gate is fail-closed at every check and holds no
exposed path: no production code calls it, and the sibling production mount passes
`localCurrent: () => null`, so the whole expanded-observation path is inert today. Within
its own boundaries the gate is internally consistent. Six findings are recorded below; all
six are **INACTIVE** (not reachable at this head) and none is an enabled defect. Two of them
(F1, F2) are structural gaps that would silently disable the feature rather than weaken a
fence, so they are the ones worth fixing before the gate is mounted.

No enabled defect was found. No existing review is re-certified or repeated; prior findings
are cited where they already own a conclusion.

## Change set under review

Single commit `31d65446 feat: gate expanded RFID suggestions`, two **new** files, no
modification to existing product code:

| File                                                          | Lines |
| ------------------------------------------------------------- | ----- |
| `packages/connector/src/runtime/expanded-rfid-suggestions.ts` | 154   |
| `tests/unit/expanded-rfid-suggestions.test.ts`                | 323   |

Adjacent code read for contract, not under review: `packages/farm-protocol/src/expanded-inventory-attestation.ts`,
`packages/farm-protocol/src/inventory.ts`, `packages/farm-protocol/src/spool-inventory-read.ts`,
`packages/connector/src/runtime/inventory-service-observation.ts`,
`packages/connector/src/runtime/spoolman-provider.ts`, `packages/connector/src/runtime/spool-inventory.ts`,
`packages/connector/src/spoolman/rfid-offer.ts`, `packages/connector/src/runtime/agent.ts`,
`packages/connector/src/webrtc/inventory-read-dispatcher.ts`,
`packages/connector/src/webrtc/inventory-service-responder.ts`,
`apps/farm/server/utils/spool-read-attestation-issuer.ts`,
`apps/farm/server/utils/storage/postgres-signalling-authorization.ts`.

## Trace: exported code and concrete callers

`expandedRfidSuggestions` (`packages/connector/src/runtime/expanded-rfid-suggestions.ts:41`)
is exported and referenced in exactly two places in the repository: its own definition and
`tests/unit/expanded-rfid-suggestions.test.ts:156`. There is **no production caller**.

`createRfidOfferProvider` (`packages/connector/src/runtime/rfid-offer-provider.ts:46`) is
exported and referenced only in its own file and in
`tests/unit/rfid-offer-provider.test.ts` / `tests/unit/rfid-offer.test.ts`. There is **no
production instantiation**.

The nearest live sibling is `createInventoryReadDispatcher`
(`packages/connector/src/webrtc/inventory-read-dispatcher.ts`), which consumes the same
observation and service-observation contracts. It is mounted in production with
`localCurrent: () => null` (`packages/connector/src/runtime/agent.ts:991`), so
`authenticateExpandedInventoryObservation` returns `null` there
(`packages/farm-protocol/src/expanded-inventory-attestation.ts:420`) and the dispatcher
answers `null` for every read. The gate inherits that same inert mount: its `observation`
input can only be `null`.

Consequence: the entire expanded observation path — gate, producer, local-context carrier,
challenge carrier, and the `{ offers, truncated }` transport — is unmounted. Every finding
below is therefore a statement about the code as written, not about current runtime
behaviour.

## Verified properties (no defect found)

**V1 — Expiry coverage is complete, and partly transitive.** The gate enforces, through
`observation.isCurrent()` (`packages/connector/src/runtime/expanded-rfid-suggestions.ts:62`,
`:79`), the attestation wall and monotonic expiry, clock-regression rejection, and the
challenge window before activation
(`packages/farm-protocol/src/expanded-inventory-attestation.ts:482-489`). The local
context's `monotonic_deadline` is folded into the attestation deadline
(`packages/farm-protocol/src/expanded-inventory-attestation.ts:462-465`). The local
context's `valid_until` is checked once at authentication
(`packages/farm-protocol/src/expanded-inventory-attestation.ts:448`) and is then enforced
transitively, because `claims.expires_at <= context.valid_until` and currency requires
`now.wall < claims.expires_at`. Service currency and the durable configuration revision are
enforced twice, before and after the snapshot reads
(`packages/connector/src/runtime/expanded-rfid-suggestions.ts:95-98`,
`packages/connector/src/runtime/inventory-service-observation.ts:90-103`). No deadline
declared in the protocol is left unenforced by the gate.

**V2 — Material freshness is the producer's duty, by design.** A material observation up to
5 s old can still reach an offer
(`packages/connector/src/runtime/rfid-offer-provider.ts:200-205`), and inventory age is
bounded at 30 s (`packages/connector/src/runtime/rfid-offer-provider.ts:118`,
`:149-152`). The gate holds no clock of its own and delegates freshness to
`view.snapshot()`. This matches the documented division of labour and is not a gate defect.

**V3 — The two-row cap holds and the "existing row" guarantee holds.** `truncated` is
computed against the pre-slice array
(`packages/connector/src/runtime/expanded-rfid-suggestions.ts:144`), so a cut is announced
and never silent. Rows are guaranteed to exist in the current inventory: the producer
builds them from the qualified traversal
(`packages/connector/src/runtime/rfid-offer-provider.ts:240`) and a new traversal revokes
and clears the cache (`packages/connector/src/runtime/rfid-offer-provider.ts:87-92`,
`:155-158`). The gate additionally requires `item.row.spoolId === r.spoolId`
(`packages/connector/src/runtime/expanded-rfid-suggestions.ts:113`), and an archived row is
structurally impossible because the offer's row schema pins `archived: z.literal(false)`
(`packages/farm-protocol/src/inventory.ts:33-36`).

**V4 — The role fence is redundant with the claims schema and consistent with the
established attested-claims contract.** `claims.farm_role` is already constrained to
`operator | admin | owner` by the claims schema
(`packages/farm-protocol/src/expanded-inventory-attestation.ts:26`, `:37`), so the gate's
membership test (`:83`) cannot reject anything the decoder accepted. That is the intended
position for this family: the server attests a fresh current role and the Connector's
trusted input carries no expected database role
(`docs/architecture/inventory-issuer-dispatcher-family-review.md:274-276`,
`docs/architecture/inventory-proof-contracts-family-review.md:205-210`). The issuer does read
the role from the database in the same transaction
(`apps/farm/server/utils/storage/postgres-signalling-authorization.ts:404`, `:415-417`),
refuses `viewer` for the expanded read (`:242`, `:410`) and re-checks membership before
signing (`apps/farm/server/utils/spool-read-attestation-issuer.ts:134`). The Connector holds
no independent farm-role fact — `farm_role` appears nowhere else in `packages/connector/src`
— so a role downgrade _after_ issuance is not detected by the Connector; the bound is the
at-most-30 s claims lifetime
(`packages/farm-protocol/src/expanded-inventory-attestation.ts:54-58`). This is a property of
the attested-claims model that the prior reviews already own, not a defect introduced here.
Relative to the sibling dispatcher, which performs no role check at all, the gate's check is
strictly stronger.

**V5 — The byte-length check is at least as strict as the protocol's own frame bound.** The
protocol's `bounded()` requires both the UTF-16 length and the UTF-8 byte length to fit
(`packages/farm-protocol/src/spool-inventory-read.ts:40-41`); the gate measures UTF-8 bytes
only (`packages/connector/src/runtime/expanded-rfid-suggestions.ts:146`). UTF-8 byte length
is always greater than or equal to UTF-16 code-unit length, so the gate's measurement
cannot be the looser of the two.

**V6 — The gate is fail-closed on every path.** Every refusal returns the same
`{ offers: [], truncated: false }` (`:55`), including the `catch` that swallows any thrown
error (`:151-153`). No path emits a partial or unvalidated result.

## Findings

### F1 — Medium — INACTIVE — The generation fence cannot be bound to the producer's counter

The gate requires every proposal to carry `r.viewGeneration === input.view.generation`
(`packages/connector/src/runtime/expanded-rfid-suggestions.ts:118`) and rejects a
non-safe-integer or negative generation (`:90-91`).

The producer's counter is private. It is declared as `let generation = 0`
(`packages/connector/src/runtime/rfid-offer-provider.ts:60`), incremented only inside
`revoke()` (`:88`), and stamped into each proposal as `viewGeneration: generation` (`:228`).
The provider's entire public surface is `{ snapshot, callbacks, replace, close }`
(`packages/connector/src/runtime/rfid-offer-provider.ts:396`). There is no `generation()`
accessor and no `isCurrent(generation)` predicate.

The only value a caller can put into `input.view.generation` is one read back out of
`proposal.result.viewGeneration`, which makes the comparison at `:118` tautological. With an
empty proposal list the loop body never executes, so no generation value is examined at all.
The gate's own docstring requires that the view producer "bind its generation and currentness
to the same provider" (`:33-39`); the producer exposes no way to do that. The architecture
contract expects the numeric collection generation to be checked "separately through the real
provider" (`docs/architecture/inventory-authenticated-observation-adapter.md:161-165`,
`:175-179`), so this is a documented-contract gap, not a design choice.

This is the same class as the already-recorded dispatcher finding "viewGeneration is inert"
(`docs/architecture/inventory-issuer-dispatcher-family-review.md:278-282`), but a distinct
code path with a distinct cause: the dispatcher hard-codes `viewGeneration: 0`
(`packages/connector/src/webrtc/inventory-read-dispatcher.ts:61`), whereas here a real
counter exists and is simply not exported.

**Reproduction.** Bind `view.generation = provider.snapshot()[0]?.result.viewGeneration ?? 0`.
The check at `:118` can never fail for any proposal that came from the same snapshot, so it
detects no generation change. A revoke that lands between the gate's two snapshot reads
(`:101` and `:140`) is caught only by the JSON-equality comparison at `:140` — a content
check, not a generation check.

**Smallest fix.** Return the counter from the producer — add `generation: () => generation`
to the object literal at `packages/connector/src/runtime/rfid-offer-provider.ts:396` — and have
the future caller pass `view.generation = provider.generation()`.

### F2 — Low — INACTIVE — The service-epoch fence is asserted by construction in the test and has no test that can fail

`matchesService` requires `value.epoch === local.context.service_epoch` and
`value.configurationRevision === local.context.configuration_revision`
(`packages/connector/src/runtime/expanded-rfid-suggestions.ts:76-77`). This implements the
documented contract correctly: the local context is meant to carry the Connector's own
provider epoch and durable revision, compared against current local values
(`docs/architecture/inventory-authenticated-observation-adapter.md:150`, `:161-165`;
`packages/farm-protocol/src/expanded-inventory-attestation.ts:431-432`), and the gate
re-reads them after every await.

The gap is in the evidence, not the code path. `InventoryServiceObservation.epoch` is the
Spoolman provider _instance_ identity — `const epoch = randomUUID()` per provider instance
(`packages/connector/src/runtime/spoolman-provider.ts:107-112`), surfaced through
`currentService()` (`:414`) and copied into the observation
(`packages/connector/src/runtime/inventory-service-observation.ts:111`). The only repository
code that ties a `service_epoch` to a provider instance is the Connector-signed service
statement (`packages/connector/src/webrtc/inventory-service-responder.ts:251`, documented as
"Provider instance identity, never authorization observation_generation" at
`packages/farm-protocol/src/expanded-inventory-service.ts:51`), and that statement is
consumed by the browser
(`apps/farm/app/utils/webrtc/browser-inventory-read.ts:180`), not by the local observation
context. The local context and challenge have no producer outside the contract tests
(`docs/architecture/inventory-proof-contracts-family-review.md:212-217`).

The existing fixture therefore makes the binding true by construction: the challenge's
`service_epoch` is a fresh `randomUUID()`
(`tests/unit/expanded-rfid-suggestions.test.ts:94`) and the test's service observation is
then handed `epoch: local.context.service_epoch` (`:165-167`). No test would fail if the
future adapter wired a per-challenge nonce instead of the provider epoch, in which case
`:76` could never be true and the gate would refuse forever.

**Reproduction.** Change the fixture's challenge `service_epoch` to a value the service
observation does not carry and leave the observation's `epoch` at the provider value; the
gate returns empty with no test failing, because the fixture supplies the epoch from the
context rather than from a provider.

**Smallest fix.** Add one case to `tests/unit/expanded-rfid-suggestions.test.ts` that binds
the service observation's `epoch` to a provider-instance UUID and the context's
`service_epoch` to a _different_ value, asserting refusal — and record in the future adapter
that `context.service_epoch` is the Connector-signed provider epoch
(`packages/connector/src/webrtc/inventory-service-responder.ts:251`).

### F3 — Low — INACTIVE — The frame check measures the payload only, and the emitted shape has no protocol schema

The gate emits `{ offers, truncated }`
(`packages/connector/src/runtime/expanded-rfid-suggestions.ts:51-54`, `:150`). No zod schema
or wire envelope for that shape exists in `packages/farm-protocol/src/spool-inventory-read.ts`;
that reply's `result` is a union of `page | row | error`
(`packages/farm-protocol/src/spool-inventory-read.ts:31-35`, `:79`). The budget check
measures `JSON.stringify(result)` — the inner payload only (`:145-148`), not an envelope.

Measured at this review, against `SPOOL_READ_FRAME_LIMIT = 2048`
(`packages/farm-protocol/src/spool-inventory-read.ts:8`):

| Payload                                                                                                                                                            | Bytes |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| One maximal offer (32-char multibyte `name`, 16-char multibyte `material`, 32-char multibyte `location`, safe-int `spoolId`)                                       | 661   |
| Gate payload, two maximal rows                                                                                                                                     | 1354  |
| Same payload inside the existing `SpoolInventoryReadReply` envelope fields (`v`, `t`, `requestId`, `farmId`, `agentId`, `assignmentId`, `printerKey`, `serviceId`) | 1683  |
| Gate payload, two realistic rows                                                                                                                                   | 656   |

So the two-row cap does not overflow the current limit, and the measurement is not
immediately unsafe. The defect is that the measurement is not tied to any envelope: the
check will keep passing while the payload grows under a future envelope that is never
measured, and no consumer can validate the shape because no schema exists for it.

**Reproduction.** Serialize the two maximal rows above, wrap them in the envelope fields
listed, and observe that the gate's check sees 1354 bytes while the frame is 1683 bytes.

**Smallest fix.** Define the reply variant — schema plus envelope — in
`packages/farm-protocol/src/spool-inventory-read.ts` and run the size check against the full
serialized frame, as `bounded()` does at `:40-41`.

### F4 — Low — INACTIVE — `input.localCurrent() === local` imposes an undocumented reference-stability requirement

`live()` compares the holder's return value by reference
(`packages/connector/src/runtime/expanded-rfid-suggestions.ts:80`). The gate's `localCurrent`
contract (`packages/farm-protocol/src/expanded-inventory-attestation.ts:367-374`) documents no
stability requirement, and the sibling dispatcher calls `localCurrent()` exactly once
(`packages/connector/src/webrtc/inventory-read-dispatcher.ts:38`).

`observation.isCurrent()` already revalidates the local context by canonical content, the
challenge identity and the pin
(`packages/farm-protocol/src/expanded-inventory-attestation.ts:487-492`), so the reference
comparison adds no content guarantee — it only requires the holder to return the _same
object_. A holder that returns a fresh but identical object on each call makes `live()`
permanently false and the gate permanently empty: a silent availability failure, fail-closed,
not a leak.

**Reproduction.** Have the holder return `{ ...state }` per call instead of the retained
object; `observation.isCurrent()` still passes, `live()` at `:80` never does, and the gate
returns `{ offers: [], truncated: false }` for every input.

**Smallest fix.** State the stability requirement in the `ExpandedInventoryObservationLocalState`
docblock and in the gate's docstring; if a re-created but identical context should be
accepted, compare the canonicalised `local.context` instead of the object identity.

### F5 — Low — INACTIVE — Proposals for other assignments can suppress this assignment's suggestions

The loop registers the offer id and the slot key and evaluates the whole-result failure
conditions _before_ the scope filter: `ids.has / slots.has / row.spoolId !== r.spoolId`
returns empty (`packages/connector/src/runtime/expanded-rfid-suggestions.ts:110-115`), the
ids are registered (`:116-117`), the generation mismatch returns empty (`:118`), and only
then does the scope filter `continue` (`:119-126`).

The producer admits up to 16 assignments
(`packages/connector/src/runtime/rfid-offer-provider.ts:76-77`) and `snapshot()` returns
proposals for all of them (`packages/connector/src/runtime/rfid-offer-provider.ts:197`),
while the gate serves a single `scope.assignmentId`. A proposal
belonging to another admitted assignment that carries a duplicated `offerId`, a duplicated
slot key, a `row.spoolId` disagreeing with its own `result.spoolId`, or a different
`viewGeneration` empties the result for the in-scope assignment. The producer is
Connector-owned, so this is a robustness issue rather than an attack surface, and it fails
closed.

**Reproduction.** Snapshot a provider with two admitted assignments, corrupt the foreign
proposal's `row.spoolId`, and call the gate for the in-scope assignment; the result is empty
even though the in-scope proposal is well formed.

**Smallest fix.** Move the scope filter to the top of the loop body, before the id
registration and the mismatch checks.

### F6 — Low — INACTIVE, producer-bounded — Offer-id de-duplication is case-sensitive

The gate compares offer ids as-is
(`packages/connector/src/runtime/expanded-rfid-suggestions.ts:111`), while the established
protocol invariant lower-cases before comparing
(`packages/farm-protocol/src/inventory.ts:61`). Zod's `uuid()` accepts upper-case hex, so
two proposals whose ids differ only in case both survive the gate, while the same pair would
be rejected by the legacy `SpoolInventory` refinement. Reachability is bounded: the only
producer emits `randomUUID()` (`packages/connector/src/runtime/rfid-offer-provider.ts:245`),
which is lower-case.

**Reproduction.** Pass two proposals whose `offerId` values are the same UUID in different
case; the gate emits both, while `z.array(RfidDeliveryOffer).max(MAX_RFID_DELIVERY_OFFERS)`
inside `SpoolInventory` rejects the equivalent set.

**Smallest fix.** Compare `item.offerId.toLowerCase()`, matching
`packages/farm-protocol/src/inventory.ts:61`.

## Inactive versus enabled

Nothing in this review is an enabled defect: the gate, the producer and the whole expanded
observation path are unmounted at this head, and the nearest live sibling is mounted with
`localCurrent: () => null` (`packages/connector/src/runtime/agent.ts:991`).

| Surface                                                      | State at this head                                                                                          | Consequence once mounted                        |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `expandedRfidSuggestions`                                    | No production caller                                                                                        | F1, F2, F3, F4, F5, F6 become reachable         |
| `createRfidOfferProvider`                                    | No production instantiation                                                                                 | Producer-side staleness bounds (V2) become live |
| `ExpandedInventoryObservationLocalState` / challenge carrier | No producer outside contract tests (`docs/architecture/inventory-proof-contracts-family-review.md:212-217`) | F2 becomes decidable                            |
| `{ offers, truncated }` transport                            | No protocol schema or consumer                                                                              | F3 becomes decidable                            |
| Sibling dispatcher mount                                     | `localCurrent: () => null` (`packages/connector/src/runtime/agent.ts:991`)                                  | Unchanged by this change set                    |

Two of the six findings fail towards _silently disabling_ the feature rather than weakening
a fence: F1 (the generation fence cannot fire) and F4 (the reference-identity check can
permanently refuse). F2, F3, F5 and F6 are evidence and consistency gaps that should be
closed before the gate is mounted, but none of them lets an unauthorised party obtain an
offer.

## Limitations of this review

- Source review of the exported code and its real callers. The gate has no caller, so no
  runtime behaviour was observed for it.
- Checks run: the exact related unit file `tests/unit/expanded-rfid-suggestions.test.ts`
  (1 file, 1 test, passing), `prettier --check` on the two new gate files and on this
  document (clean), and the root `tsc --noEmit` (exit 0, covers `packages/connector` and
  `packages/farm-protocol`). The `apps/farm` workspace typecheck was not run: it requires a
  generated `.nuxt` tree that is absent in this checkout, and no farm code changed.
- Not run, by project rule: whole-suite unit runs, `npm run check:all`, browser, journey,
  e2e, Postgres, Go, RTSP, hardware and any integration or acceptance suite. No build was
  run. No lint gate beyond the two new gate files and this document was run.
- No product, test, protocol, deployment or configuration change was made. No physical
  printer, credential, DNS or authority change was attempted.
- The frame measurement is a static calculation over the real schemas at maximal field
  lengths. It does not cover a future envelope beyond the fields listed in F3.
- The prior reviews already own the attested-claims role bound, the inert dispatcher
  `viewGeneration`, the contract-only nature of the local state and the service-provenance
  seam. Those are cited, not re-certified:
  `docs/architecture/inventory-issuer-dispatcher-family-review.md`,
  `docs/architecture/inventory-proof-contracts-family-review.md`,
  `docs/architecture/inventory-authenticated-observation-adapter.md`,
  `docs/architecture/rfid-observation-provider-review.md`,
  `docs/architecture/expanded-rfid-current-read-path.md`.
- The independent second-opinion review used a different provider family (Claude Opus) and
  reached the same conclusions on all six scope items; its two additional observations, the
  activation bypass of the challenge window
  (`packages/farm-protocol/src/expanded-inventory-attestation.ts:484-486`) and the
  non-strict proposal schema, are consistent with the verified properties above.
