# Cross-family review — new inventory proof and authority contracts

Reviewed head: `d2b1604f`. Verdict: **PASS (contracts only)**, with one P2 wiring-contract
finding and the limitations named in [Limitations](#limitations).

This review covers only the four new dependency units. It does not certify the older
strict role-attestation foundation, the wider legacy tree, or any unit outside the list
below. It does not replace the separate operational-trust-configuration review, which
remains unperformed.

## Scope

| Unit                              | Commit(s)              | Source                                                                                                                | Contract test                                             |
| --------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Final SQL server observation      | `dd144bad`             | `apps/farm/server/storage/postgres-signalling-authorization.ts`, `apps/farm/server/utils/spool-read-authorization.ts` | `tests/unit/inventory-server-observation.test.ts`         |
| Server one-use challenge manager  | `079b64fc`, `92124040` | `apps/farm/server/utils/inventory-service-challenge-manager.ts`                                                       | `tests/unit/inventory-service-challenge-manager.test.ts`  |
| Connector service proof responder | `e16314ed`             | `packages/connector/src/webrtc/inventory-service-responder.ts`                                                        | `tests/unit/inventory-service-responder.test.ts`          |
| New authenticated observation API | `376d3ab6`             | `packages/farm-protocol/src/expanded-inventory-attestation.ts`                                                        | `tests/unit/inventory-observation-authentication.test.ts` |

`92124040` is a type-only change: `Object.freeze<VerifiedInventoryServiceProof>({ … })`
instead of an annotated `const`. The emitted runtime behaviour is identical.

## What was checked and what holds

### Producer/consumer and opaque authority

Every in-scope authority result is an object that cannot be reconstructed by a caller:

- The challenge manager returns a token carrying a module-private symbol brand, backed by
  a module-level `WeakMap` (`proofs`). `consumeInventoryServiceProof` reads and deletes the
  entry before calling the retained `isCurrent`, so a second consumption, a structural copy
  and a foreign object all return `null`.
- The responder returns `recordHandle`, a frozen object carrying a module-private brand and
  backed by a per-responder `WeakMap` (`records`). A handle from another responder returns
  `null`.
- The new observation API returns `AuthenticatedObservation`, an unexported class whose
  constructor requires a module-private token. Claims are frozen and exposed read-only; the
  only authority predicate is the method `isCurrent()`.

No in-scope consumer copies a browser-supplied claim into a trusted context. The dispatcher
that consumes the observation matches on `local.context.scope` and
`local.context.monotonic_deadline`, and takes `sessionIdentity` from
`observation.claims.binding_digest`, never from a frame.

### Parse before crypto, and byte bounds

`decodeExpandedInventoryAttestation` and `decodeExpandedInventoryServiceChallenge` /
`…Proof` reject a wire whose UTF-8 byte length exceeds 2048 before any crypto call, then
parse with `parseBoundedJson` (`maxBytes: 2048`, `maxDepth: 3`, `maxValues: 64`) and require
the canonical form. The responder and the challenge manager both decode before any
`crypto.subtle` call, and the responder tests assert that `sign` was never reached for
malformed, non-canonical and duplicate-key wires.

### Exact binding, principal, assignment, service, key, jti, purpose and nonce

- **Binding:** `RtcSessionBindingV2` is re-parsed in the responder context, in the manager's
  `current()` (`b.v !== 2` refused) and in `LocalObservationContext`. `binding_digest` is
  recomputed on both sides from the canonical binding and compared three ways: challenge vs
  statement, statement vs recomputed, attestation claim vs recomputed.
- **Principal and key:** `farm_id`, `agent_id`, `account_id`, `key_id`, `browser_thumbprint`,
  `connector_public_key_spki`, `connector_fingerprint` and `credential_jti` are all compared.
  The responder additionally requires the enrolled key to be a non-extractable Ed25519
  private key whose SPKI equals `enrollment.publicKeySpki` and the binding.
- **Assignment:** `assignment_count` and `assignment_digest` are recomputed from the admitted
  set; the selected assignment must be a member of that set with a matching `agentId`.
- **Service:** `service_id` comes from trusted runtime configuration and must equal the scope
  and the runtime's own `serviceId`; `service_epoch` is the provider's own UUID and
  `configuration_revision` the durable revision, both re-read after every await.
- **Signed purpose and nonce:** the purpose is a literal in the schema and the payload is
  domain-separated (`Open3DFarmManager/expanded-inventory-current-service/v1\0`,
  `…current-role/v1\0`). The challenge nonce is burned in the responder before the first
  await and again in the server manager.

### One-use burn before await, atomic consumption after crypto

- **Challenge manager:** `verify()` takes `pending` and nulls it before parsing, before any
  callback and before every await, so a malformed, oversize or re-entrant wire burns the
  challenge. `busy` cannot coexist with a non-null `pending`, so no challenge is lost to the
  guard.
- **Responder:** `ids.add(c.challenge_id)` and `nonces.add(c.nonce)` run before the first
  await; neither set is reset by `update()`.
- **Observation API:** the challenge record is burned in a module-level `WeakSet` after
  signature verification, with no await between the `has` check and the `add`, and the
  trusted `consumeChallenge` callback is invoked immediately afterwards. Two concurrent
  authentications of the same record therefore yield exactly one observation and one
  consumption.

### Currentness before and after await, wall plus monotonic, original budget

Each of the three live-state units revalidates before and after every await, tracks wall and
monotonic separately, requires both to be non-decreasing, and latches closed on a null,
non-finite or non-safe-integer sample. The observation API's deadline is
`min(start.monotonic + claims.expires_at - start.wall, context.monotonic_deadline)` — the
retained original local budgets. It does **not** reconstruct or invent the eight server
`deadlines` fields that the older verifier requires; those stay in the older path only.

### Challenge id, provider epoch and durable revision are distinct

`observation_generation` is bound to `challenge.challenge_id` in
`boundObservationClaims`, while `service_epoch` and `configuration_revision` are bound
separately to the Connector's own current provider epoch and durable revision. The responder
statement carries all three as separate fields, and `pendingRecord` does not add an
`observation_generation` field of its own.

### Roles, command scopes and default-closed provenance

- The claims schema restricts `farm_role` to `operator | admin | owner`; a `viewer` claim is
  unparseable, so no viewer authority can be expressed on this path.
- The server observation calls `authorizeScope(scope, true)`, whose expanded branch admits
  only `owner`, `admin` and `operator` (`postgres-signalling-authorization.ts:408-412`) and
  then re-checks `result.farmRole === 'viewer'` as defence in depth. Legacy `authorize` still
  admits a viewer, and `authorizeExpandedSpoolRead` still denies one.
- `commands_enabled` remains `z.literal(false)` in both the binding and the claims. No command
  scope was added, and the responder signs only a service statement.
- Missing provenance is closed: `admitted`, `expanded_revalidation_current` and `invalidated`
  are literals in `LocalObservationContext`, so an absent or stale revalidation marker fails
  the parse and returns `null`. A null runtime, provider, section, service, revision or
  context returns `null` in the responder and latches the manager closed.

### Downgrade, revocation, ABA, reconnect and late signature outputs

- **ABA:** the manager latches `closed = true` on the first failed `current()`, so a
  null-then-restored context cannot revive a token. The responder's `update()` invalidates
  first and bumps a generation counter, so any update — including one that restores the
  identical context — kills an in-flight `respond()`.
- **Reconnect:** a re-admitted transport must present the identical canonical state including
  its deadline, so a renewed context cannot refresh an old admission's deadline.
- **Late signature outputs:** after `signExpandedInventoryServiceProof` the responder
  re-verifies the emitted wire, re-checks the retained source and re-checks local currentness
  before returning; a late proof is discarded and its challenge stays burned.
- **Revocation and expiry:** membership, key, connector, assignment, session and credential
  revocation, a disabled account, a storage failure and expiry during commit all return
  `{ ok: false, reason: 'denied' }` with no facts.

### SQL predicates and mock limitations

`observeInventoryIssuance` compares twelve `SignallingAuthority` fields against the
server-observed snapshot and validates the expected browser key by recomputing its thumbprint
against `actual.browser_thumbprint`, which covers `browser_public_key` without a reference
comparison. The returned `authority`, `selectedAssignment` and `farmRole` all come from the
locked rows, never from the caller. The budget is built from a `start` sample taken before
`authorizeScope` and an `end` sample taken after, with `observedAt` from the final observation.

The contract test's mock does not prove database behaviour. It emulates the `revoked_at IS NULL`
and status predicates by returning pre-shaped rows, never exercises
`readSignallingSuccessorRecords` (`to_regclass` returns `allowed: false`), and cannot prove
`FOR SHARE` locking or concurrency. It does assert the per-table bound parameters and
`ORDER BY id LIMIT 17`. Real-database isolation remains unverified here and belongs to the
held integration suites.

## Finding

### P2 — the admission cross-check compares `browser_public_key` by reference

`apps/farm/server/utils/inventory-service-challenge-manager.ts:111-114`

```ts
Object.entries(a).some(
  ([key, value]) => key !== 'validUntil' && Reflect.get(b, key) !== value,
)
```

`a` is `c.authority` and `b` is `c.binding`. Twelve of the thirteen compared fields are
strings or numbers, so `!==` is a value comparison. `browser_public_key` is a
`BrowserDevicePublicKey` — a `z.strictObject` of `kty`, `crv`, `x`, `y` — so for that one
field `!==` is a **reference** comparison. The sibling assignment check at lines 115-119 uses
`canonicalize(ref) === canonicalize(c.selectedAssignment)`, and the SQL unit compares the same
field by recomputed thumbprint, so the reference comparison is inconsistent with both
neighbours and is undocumented.

Consequences:

- An admission whose `authority` and `binding` were produced by separate parses — which is
  what the natural wiring does, because `observeInventoryIssuance` returns an `authority`
  whose `browser_public_key` comes from `validateBrowserDevicePublicKey(row.public_key)` while
  the binding's comes from `RtcSessionBindingV2.parse` — fails the check even when the key
  material is byte-identical.
- The failure path is `throw Error('Admission mismatch')`, and the `catch` at lines 124-128
  sets `closed = true` with no reset. The manager is therefore permanently dead for its whole
  lifetime: `challenge()` and `verify()` return `null` from the first call onward.
- The in-repo contract test cannot detect this. Its fixture derives `authority` from the same
  parsed binding by rest destructuring
  (`tests/unit/inventory-service-challenge-manager.test.ts:66-105`), so
  `authority.browser_public_key === binding.browser_public_key` holds by construction.

This is not P1: it fails closed, it grants nothing, and no carrier is mounted. It is a
functional wiring contract that will surface as a permanent denial at mount time rather than
as a privilege escalation. Suggested correction: compare
`canonicalize(a.browser_public_key) === canonicalize(b.browser_public_key)`, or compare the
thumbprint, or state the reference-identity requirement in the admission contract and in the
module doc comment.

The finding was established by reading; no counterexample was executed, because the head
already passed its contract tests and no blocker required confirmation.

## Observations

These are documented design differences, not defects.

1. **The new observation API does not compare `farm_role` to a local expectation.** The older
   `verifyExpandedInventoryAttestation` builds `expected.farm_role = authority.farm_role`
   (`expanded-inventory-attestation.ts:249-253`), whereas `LocalObservationContext`
   (lines 326-338) has no role field and `boundObservationClaims` excludes it. The new path
   adopts the signed role for the retained budget. This matches the adapter design, which
   states that the trusted input contains no expected database role and that the Connector
   must not invent server facts. The bound is the retained budget: at most a 30 s claims
   lifetime (`expires_at - issued_at <= 30_000`), the 10 s record window before activation,
   and `context.valid_until` / `context.monotonic_deadline`. A server-side role downgrade
   therefore stops new issuance and expires the existing observation within that budget rather
   than latching the Connector closed. A viewer remains structurally inexpressible.

2. **The observation API's atomic-consumption obligation has no implementation.** Nothing in
   the repository constructs `ExpandedInventoryObservationChallenge`,
   `ExpandedInventoryObservationLocalState` or `InventoryServiceAdmission`; only the two
   contract tests do. The synchronous compare-and-consume duty that
   `consumeChallenge` must satisfy is therefore contract-only. A forged trusted callback is
   not a remote exploit, but the atomicity guarantee is unproven until an adapter exists.

3. **The responder does not expose the deadline it computes.** `respond()` derives `deadline`
   at lines 192-196 but publishes neither it nor a monotonic deadline in the statement or the
   retained record, so a future adapter cannot carry the responder's original local budget into
   `RecordedObservationChallenge.monotonic_deadline` and must supply its own retained budget.

4. **The responder's lifetime cap is process-wide.** `maxChallenges = 128` bounds `ids`,
   `nonces` and `admissions`, and `update()` never resets them, so after 128 service proofs a
   long-lived Connector process stops answering service challenges permanently. This is the
   documented intent, but it is a hard functional cap rather than a per-session bound.

5. **The SQL unit collapses every failure into `denied`.** A storage outage and a genuine
   authorization failure are indistinguishable to the caller. That is a deliberate
   non-disclosure choice, and the issuer surfaces `unavailable` either way.

## Inactive status

All four units are inactive, and no carrier is mounted:

- `createInventoryServiceChallengeManager` is constructed only by its contract test.
- `createInventoryServiceResponder` is constructed only by its contract test.
- `authenticateExpandedInventoryObservation` is called only by
  `packages/connector/src/webrtc/inventory-read-dispatcher.ts`, which has no production
  caller, and by its contract test.
- `observeInventoryIssuance` is called only by
  `apps/farm/server/utils/spool-read-attestation-issuer.ts`, which has no production caller,
  and by its contract test.
- The only route added in this area,
  `apps/farm/server/api/rtc/inventory-key-metadata.get.ts`, reads
  `runtimeConfig.spoolReadKeyMetadata`, whose `enabled` defaults to `false`, so it answers
  `503` with `{"error":"unavailable"}`.

No in-scope or adjacent code path grants expanded inventory authority at this head.

## Limitations

- Scope is the four units above. The older strict role-attestation foundation, the issuer, the
  dispatcher, the Connector observation source and the key-metadata route were read only far
  enough to confirm the in-scope contracts and their real producers and consumers; they are
  not certified here.
- The four owned contract tests were read as the literal contract and were **not** rerun at
  this head, because they already passed here and no blocker required confirmation. The
  verdict is therefore a contract review of the source, not a fresh execution result.
- No lint, typecheck or build was run; the native gate owns those.
- No integration, Postgres, security, journey, browser or acceptance suite was run. Those
  remain held.
- Graph retrieval was not used: the four units are new and each was read directly in bounded
  ranges, which was sufficient. No index was written or copied.

## Method

Each in-scope source file was read in full, together with the protocol primitives the units
share (`expanded-inventory-service.ts`, `canonical.ts`, `rtc-session-binding.ts`,
`signalling-clock.ts`) and the two adjacent consumers (`spool-read-attestation-issuer.ts`,
`inventory-read-dispatcher.ts`). The four owned contract tests were read in full and treated
as the literal contract. No source or test file was modified.
