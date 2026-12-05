# Authenticated server observation adapter for expanded inventory

## Decision and closure boundary

This closes the design question behind the PASS foundation integration blocker in
[the attestation review](expanded-inventory-attestation-review.md). It does not
close implementation or activation gates. Use one purpose-specific authenticated
server observation API, then a Connector adapter. Do not manufacture a DB role or
eight independent DB deadlines in `current()` to satisfy the existing verifier.

Use [the qualified service provenance seam](inventory-service-provenance-seam.md):
a Connector-signed current-service statement followed by final locked server
membership/identity/assignment observation. This replaces the older receipt/DB
service-registration idea in the issuer proposal. Service identity comes from the
verified Connector statement, not SQL, a browser selector or a historical receipt.
This report also refines the service seam's generation mapping below. Other
reports remain unchanged; these are explicit design refinements, not descriptions
of already implemented behavior.

## Actual foundation and missing caller

`packages/farm-protocol/src/expanded-inventory-attestation.ts` exports
`verifyExpandedInventoryAttestation(wire, current, clock)`. Its
`ExpandedInventoryTrustedState` contains a purpose pin and `CurrentAuthority`:
complete v2 binding, assignments, scope, exact eligible role, observation UUID,
observation time and eight mandatory deadlines. It compares those expectations,
hashes binding/assignments, verifies the signature, then calls `isCurrent()` after
crypto. Later calls compare the entire authority snapshot and pin and permanently
latch failure. It is correct for independently supplied trusted expectations;
it cannot bootstrap those expectations from an unverified frame.

The Connector has admitted binding/assignments, local service and provider state,
and purpose-specific issuer trust. It has no farm DB role reader or eight DB
source clocks. A decoded role copied into the old callback is not independent
proof. Neither peer possession signatures nor an RFID parser ACK fills that gap.

The source now has more server foundation than the older review describes:
`PostgresSignallingAuthorization.observeInventoryIssuance` in
`apps/farm/server/storage/postgres-signalling-authorization.ts` returns the
`InventoryServerObservationDecision` in
`apps/farm/server/utils/spool-read-authorization.ts`. It returns eligible
`farmRole`, exact selected assignment, matched bound authority,
`finalObservedAt` and `aggregateAuthorityBudget`. It rechecks browser public-key
thumbprint and bound authority fields and denies foreign scopes. It deliberately
returns no service identity, per-source deadlines or membership-generation UUID.
`authorizeExpandedSpoolRead` alone still does not return an exact role.

Bounded searches of `apps` and `packages` found signing/verifying helpers at their
definitions, with no production invocation. Purpose-key loading and metadata
helpers exist; their presence does not establish an installed issuer or trust.
The qualified current-service protocol/source and this observation adapter are
still future code. No foreign-object existence oracle or exploit from a forged
trusted callback is claimed.

## Minimal API refinement: authenticate before adopting server facts

Add `authenticateExpandedInventoryObservation(wire, localCurrent, clock)` in the
same protocol module. Keep `verifyExpandedInventoryAttestation` and its existing
independent-authority contract intact. Share strict parsing, canonical payload,
binding/assignment checks, signature verification and clock/latching code within
that module; do not create a general capability framework or a permissive mode
flag on the existing verifier.

The new API's trusted input contains only the exact admitted binding, admitted
assignment set, selected local scope, independently provisioned purpose pin and
an immutable recorded challenge correlation described below. It also exposes
current local admission/revalidation and invalidation state. It contains no
expected DB role or invented source deadlines. Return null or an opaque,
module-created authenticated observation with immutable claims and `isCurrent()`.
The Connector must not accept a structurally supplied observation as authenticated.

Admission has this order:

1. Bound the complete wire to 2048 UTF-8 bytes, parse bounded strict canonical
   JSON and reject duplicate/unknown fields. Require
   `EXPANDED_INVENTORY_PURPOSE = expanded-inventory-current-role`,
   `commands_enabled: false`, and an eligible role. Use the existing domain
   `Open3DFarmManager/expanded-inventory-current-role/v1` followed by NUL.
2. Read trusted local state and a certain clock sample. Require the exact purpose,
   issuer and key ID on the independently authenticated Ed25519 pin. Match every
   account/browser/farm/agent/credential/fingerprint/transport field against the
   local binding; recompute its complete canonical v2 digest and assignment
   count/digest; require the exact selected assignment/printer/service in current
   local state. A v1 binding cannot pass. Browser input supplies none of these
   expectations. A mismatch returns the same refusal without foreign lookup.
3. Require the recorded single-use challenge correlation, exact service and
   unchanged local epoch/revision. Require positive original lifetime at most
   30000 ms, issue time no earlier than binding/challenge issue time and no later
   than receipt, and expiry no later than binding expiry or the retained local
   admission/revalidation budget. Derive one receipt monotonic deadline from the
   remaining original lifetime, shortened by existing monotonic deadlines.
   Reject invalid, uncertain or backward clocks. Never start a fresh 30 seconds.
4. Verify the purpose signature over the canonical original claims. Until this
   succeeds, role, issue time and expiry are untrusted candidates used only for
   refusal. After every await, and before returning, re-read the local state,
   pin, clocks and invalidation latch; reject any change. Only then adopt signed
   role and aggregate expiry as a bounded server observation.

The signature authenticates the server's assertion; it is not a second,
independent DB observation at the Connector. A malicious trusted issuer is outside
this contract. Unauthenticated browser claims cannot create the opaque result.
No browser frame can populate pins, challenge records or local current state.

## Aggregate budget contract

The issuer may sign only after consuming/verifying the exact current-service
statement and obtaining a successful final `observeInventoryIssuance` result for
that same admitted context. `issued_at` equals `finalObservedAt` and cannot
precede the challenge issue time. The source owns final DB time, not request time.

The original deadline is the minimum of binding expiry, final authority
`validUntil`, the final observation plus its explicit bounded role-observation
budget, final observation plus 30000 ms, issuer-pin validity, and any earlier
service/admission deadline. Preserve the original `aggregateAuthorityBudget`
monotonic accounting through verification, transaction commit, signing and
sending; all asynchronous elapsed time consumes it. An exhausted or uncertain
budget signs/delivers nothing. The service challenge must be consumed before its
own original deadline; issuance does not renew it or the RTC admission budget.

The signed expiry asserts a conservative observation-use bound for session,
browser key, membership, credential, assignment, service provenance, observation
and issuer pin. It does not assert eight DB expiry timestamps or promise that
membership cannot change before expiry. The server must enforce every known
source deadline and the bounded observation policy for sources governed by
revocation rather than an expiry. If any source is unavailable or no such bound
can be justified, issue nothing. The final reader's aggregate authority budget
alone does not establish service provenance or pin validity.

The new API consumes this aggregate directly. It never fills the old
`deadlines.{session,browser_key,membership,credential,assignment,service,observation,issuer_pin}`
with copies of `expires_at`. No such derivation is needed or asserted. Keep
separate local pin/admission checks and local service checks in addition to the
authenticated aggregate. This removes the circular expectation without weakening
the old strict API or fabricating database facts.

## Concrete generation mapping without another wire field

Use the service challenge's existing `challenge_id` as the server authorization
observation correlation. Here “server challenge ID” means that qualified field,
not a new `server_challenge_id` in the RTC binding or attestation. Set the existing
attestation `observation_generation = challenge_id`, not `service_epoch`.

This is safe only with the following required state machine:

- The server creates a fresh random UUID challenge per admitted binding and
  selected assignment. It stores the exact challenge and consumes it before
  asynchronous proof verification. It permits at most one final issuance from
  that consumed challenge; failure burns it and there is no automatic retry.
- The Connector records its own signed response as
  `{challenge_id, binding_digest, assignment, service_id, service_epoch,
configuration_revision}` under that context. A browser cannot insert records.
- The issuer verifies the response, obtains the final eligible-role observation
  and signs that challenge ID with exact binding/scope/service. The challenge ID
  correlates this one final observation; it is not a DB membership UUID, DB
  revision, freshness timestamp or proof of a role by itself.
- After signature verification, the Connector atomically consumes the matching
  pending local record into one active observation. It retains a consumed marker
  for the context lifetime and rejects duplicates/replacements. Concurrent
  authentication attempts cannot both activate it. Context loss destroys the
  record and active authority; old proofs cannot recreate them after reconnect.
- Active currentness compares the separately recorded service epoch and durable
  configuration revision against current local values. Provider instance
  identity, numeric collection generation and observation freshness are checked
  separately through the real provider. Same service ID with another epoch or
  revision invalidates authority, cursors, offers and review evidence.

This establishes a one-to-one mapping from challenge to final observation while
retaining the local service correlation already present in the signed statement.
The server attestation need not echo epoch/revision: its authenticated challenge
ID selects the Connector's immutable record of exactly those values. The server
must never issue from a different statement under that ID. Without single-use
server issuance and atomic Connector record consumption, this mapping is unsafe
and implementation must refuse rather than silently equate generations.

A provider epoch identifies one provider lifetime; its numeric generation changes
with collection/invalidation. A durable configuration revision identifies local
configuration. Authorization observation generation identifies one server final
read/issuance. None substitutes for either of the others. No new wire field or
schema version is necessary under the state machine above.

## Currentness, role loss and source provenance

Add a Connector-owned adapter that combines the opaque authenticated observation,
local service correlation and `consumeCurrent({ farmId, serviceId }, consumer)`.
Use only source-owned exhaustive rows and the existing `projectSpoolSummary`.
`createSpoolInventoryReadSession` remains an unmounted selector: its trusted
`currentContext` must return null on authority or provider loss. Its existing
provider identity/view checks alone do not authenticate a role.

Before dispatch, after each await, and immediately before emitting rows or RFID,
require observation `isCurrent()`, unchanged local service record and provider
currentness. The dispatcher must check again after the selector returns; cached
cursor pages cannot bypass authorization just because no new provider read occurs.
Keep source freshness at 30 seconds from the original collection start, separate
from the original authorization deadline. A provider descriptor, serialized clone
or injected array cannot establish exhaustive provenance.

The authenticated signalling lifecycle must carry dedicated expanded-role
revalidation or invalidate expanded authority when that revalidation is absent,
late or unavailable. A successful ordinary `revalidate` admits viewers and is
therefore insufficient to preserve expanded access. A role change, including
eligible-role substitution, requires invalidation and a fresh authorized session;
viewer downgrade cannot leave the old eligible observation live. Positive
revalidation may preserve only the unchanged observation within its original
budget, never renew it. The old code does not implement this dedicated lifecycle.

On role/session/key/credential/assignment loss, pin replacement, service or
provider change, lost signalling revalidation, expiry or clock uncertainty:
latch invalidity, close the read session, abort pending work, discard snapshots,
cursors, RFID offers and reviewed current-row evidence. Post-await checks discard
late replies. Reconnect or later role restoration cannot revive old state.
No offline grace, replacement proof, parser ACK or browser action extends a
budget. Ordinary summary behavior follows its existing rules. No HTTP/TURN
command fallback or printer command is introduced.

## Implementation paths and exact proof targets

All additions below are future implementation, not code activated by this report.
Run only exact changed test files, preserving existing assertions.

| Implementation path                                                                                                                                   | Exact test targets and required evidence                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/farm-protocol/src/expanded-inventory-attestation.ts`                                                                                        | Extend `tests/unit/expanded-inventory-attestation.test.ts` only when changed; add `tests/unit/expanded-inventory-observation.test.ts` for the two-stage API. Real keys; canonical purpose/domain, malformed/duplicate/unknown fields, byte budget, wrong pin/key, every identity/scope substitution, pre-auth role adoption forbidden, original wall/monotonic bounds, post-crypto invalidation and permanent latch. Preserve the old verifier's eight-deadline tests. |
| New `packages/farm-protocol/src/expanded-inventory-service.ts`; additive `signalling-socket.ts` variants                                              | New `tests/unit/expanded-inventory-service.test.ts`; changed `tests/node/signalling-socket-protocol.test.ts`. Exact challenge echo, distinct purpose, bounded canonical statement, wrong enrolled key, one-use correlation, no unsolicited legacy extension.                                                                                                                                                                                                           |
| `apps/farm/server/storage/postgres-signalling-authorization.ts`; `utils/spool-read-authorization.ts`                                                  | `tests/unit/inventory-server-observation.test.ts` already covers eligible roles, viewer/unknown roles, bound identity/assignment mismatch, final role/lifetime, commit/budget failures, foreign scopes and client role rejection. Extend this exact file only for changed reader behavior; do not replay unchanged tests. Mock SQL does not prove database concurrency.                                                                                                |
| New `apps/farm/server/services/expanded-inventory-issuer.ts`; `services/signalling-coordinator.ts`; `services/signalling-runtime.ts`                  | New `tests/unit/expanded-inventory-issuer.test.ts`; changed `tests/node/signalling-coordinator.test.ts` and `tests/node/signalling-runtime.test.ts`. Final reader after service verification, one issuance per challenge, aggregate source bounds, expiry/revocation during each await, dedicated role loss despite ordinary viewer revalidation, generic denial without foreign existence disclosure.                                                                 |
| New `packages/connector/src/runtime/expanded-inventory-service-source.ts`; `cloud/authenticated-signalling-client.ts`; `runtime/spoolman-provider.ts` | New `tests/unit/expanded-inventory-service-source.test.ts`; changed `tests/unit/spoolman-provider.test.ts` and `tests/node/signalling-authenticated-rtc.test.ts`. Record only own signed statement, fresh provider epoch, unreadable revision refusal, duplicate/concurrent consumption, restart and same-ID ABA rejection.                                                                                                                                            |
| New `packages/connector/src/runtime/expanded-inventory-observation.ts`; future dispatch in `webrtc/readonly-session.ts`                               | New `tests/unit/expanded-inventory-observation-adapter.test.ts`; changed `tests/unit/spool-inventory-read-session.test.ts`, `tests/node/readonly-rtc-session.test.ts` and `tests/unit/rfid-offer-provider.test.ts` only where affected. Exact challenge-to-record mapping, independent provider generation loss, cached-page and post-await role loss, pending cancellation, late-row/RFID suppression, legacy/mixed support and ACK-only refusal.                     |

Keep the issuer lifecycle/purpose-pin prerequisite separate. Existing metadata
and key loader do not authorize operating keys, configuring trust or activating
transport. No configuration, database, service or production action is part of
this static closure.

## Evidence and limitations

Read the real verifier, current final-reader DTO/implementation and its exact unit
file, coordinator revalidation, v2 binding, provider qualification and unmounted
selector. Bounded `rg` found no production sign/verify caller. Gortex query failed
because this worktree has no bound view; no indexing, reconciliation or hook
changes were made. Static design closure is not runtime integration proof.

Only this report changed. No source or unit test changed, so no unit suite was
run or unchanged contract file replayed. Check this document with
`git diff --check -- docs/architecture/inventory-authenticated-observation-adapter.md`
and document newline/trailing-whitespace checks. The local Prettier module is
unavailable in this worktree; no dependency was installed. After the native
gate reported a formatting failure, the existing primary checkout Prettier
formatted this exact report and its exact-file check passed. The gate reported
typecheck and build passing; full lint remains subject to the native gate rerun.
Native lint, typecheck and build remain separate gates. Integration/database/security/browser/e2e/final acceptance
remain deferred. No physical commands, services, simulators, dependencies, key
operations or private configuration reads were used.
