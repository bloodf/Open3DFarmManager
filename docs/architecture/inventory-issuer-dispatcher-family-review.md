# Cross-family review — inventory issuer, read dispatcher and purpose key source

Reviewed head: `f1558ad7`. Verdict: **findings — two P2, no P1**, with the limitations
named in [Limitations](#limitations).

This review covers only the three named new dependency units and their actual direct
interfaces. It is adjacent to, and does not replace,
[inventory-proof-contracts-family-review.md](inventory-proof-contracts-family-review.md),
which covered the proof and authority contracts only. The broader periodic review that
covers the wider unit set remains **pending and unperformed**; nothing here substitutes
for it.

## Scope

| Unit                         | Commit     | Source                                                          | Owned test                                         |
| ---------------------------- | ---------- | --------------------------------------------------------------- | -------------------------------------------------- |
| Inventory attestation issuer | `cad00751` | `apps/farm/server/utils/spool-read-attestation-issuer.ts`       | `tests/unit/spool-read-attestation-issuer.test.ts` |
| Inventory read dispatcher    | `a9b9dbbe` | `packages/connector/src/webrtc/inventory-read-dispatcher.ts`    | `tests/unit/inventory-read-dispatcher.test.ts`     |
| Connector purpose key source | `22895e17` | `packages/connector/src/webrtc/inventory-purpose-key-source.ts` | `tests/unit/inventory-purpose-key-source.test.ts`  |

All three commits add new files only. Each in-scope file is byte-identical to its commit at
the reviewed head (`ae499752`, `fb4715c6`, `1ee141e1`); no later commit touches them.

Direct interfaces read to establish real producers and consumers:
`expanded-inventory-attestation.ts`, `expanded-inventory-service.ts`,
`expanded-inventory-key-metadata.ts`, `inventory-service-challenge-manager.ts`,
`spool-read-purpose-key-loader.ts`, `postgres-signalling-authorization.ts`,
`signalling-coordinator.ts` (scope and authority shapes), `spoolman-provider.ts`,
`inventory-service-observation.ts`, `inventory-read-session.ts`, `spool-inventory-read.ts`.

## Inactive status

All three units are inactive adapters. Each factory is constructed only by its own contract
test; there is no production caller anywhere in the tree:

- `createSpoolReadAttestationIssuer` — only `tests/unit/spool-read-attestation-issuer.test.ts`.
- `createInventoryReadDispatcher` — only `tests/unit/inventory-read-dispatcher.test.ts`.
- `createInventoryPurposeKeySource` — only `tests/unit/inventory-purpose-key-source.test.ts`.

No carrier, route, transport, key provisioning or role grant is installed by any of the
three. The issuer's own `Config` defaults to `{ enabled: false }` and returns `unavailable`
before consuming anything. Findings below therefore describe mount-time behaviour, not a
live authority path. No operational provisioning, hardware or runtime acceptance is
inferred or claimed.

## What was checked and what holds

### Exact current service proof consumption

`consumeInventoryServiceProof` reads and deletes the `WeakMap` entry before calling the
retained `isCurrent`, so a second consumption, a structural copy and a foreign object all
return `null`. The issuer calls it as the first statement inside `issue()`, before any
callback, storage read or await, and a failure never restores the proof
(`spool-read-attestation-issuer.ts:52-56`). A per-issuer `challenges` set then rejects a
repeated `challenge_id` before any work.

`verifyExpandedInventoryServiceProof` pins every `challengeFields` entry of the statement to
the server-issued challenge (`expanded-inventory-service.ts:154-156`), so `purpose`, `v`,
`nonce`, `challenge_id`, `issued_at` and `expires_at` cannot be chosen by the Connector.
The issuer then re-derives `binding_digest` from `admission.binding` itself and compares
`transport_id`, `farm_id`, `agent_id`, `credential_jti`, `connector_fingerprint`,
`assignment_id` and `printer_key` against the admission
(`spool-read-attestation-issuer.ts:109-122`).

### Final SQL role and assignment projection

`observeInventoryIssuance` calls `authorizeScope(scope, true)`, whose expanded branch admits
only `owner`, `admin` and `operator`, then denies `viewer` explicitly. It compares twelve
`SignallingAuthority` fields by value and validates `browser_public_key` by recomputing its
thumbprint against `actual.browser_thumbprint`. The returned `authority`,
`selectedAssignment` and `farmRole` come from the locked rows.

The issuer then requires, before signing:

- `final.selectedAssignment` canonical-equal to `admission.selectedAssignment`;
- every `admission.authority` entry except `validUntil` canonical-equal to the
  `final.authority` entry — so `assignment_count` and `assignment_digest` are re-checked
  against the fresh SQL read;
- `final.farmRole` within `operator | admin | owner`;
- `final.finalObservedAt === final.aggregateAuthorityBudget.observedAt`, not before
  `binding.issued_at`, and not after the post-read clock sample.

`final.authority.validUntil` and `final.aggregateAuthorityBudget.validUntil` both enter the
`expires_at` minimum, so a shortened server validity shortens the attestation.

### Purpose pin and configuration expiry

The metadata decoder enforces `purpose: z.literal(EXPANDED_INVENTORY_PURPOSE)`, a canonical
wire, a 2048-byte limit applied before JSON parsing, and a bounded validity window
(`not_after - not_before <= 90 days`). The issuer calls
`isExpandedInventoryKeyMetadataCurrent(metadata, now.wall)` inside `check()`, which runs
before and after every await, so `not_before <= now < not_after` holds with no grace at
every step. `metadata.not_after` also bounds `expires_at`.

The key loader is re-invoked on every `issue()`; there is no cache, so a replaced key file
or configuration is picked up on the next call. It refuses a non-absolute path, a
non-regular or multiply-linked file, group/other permission bits, a foreign uid, a changed
`dev`/`ino`/`size`/`mtimeMs`/`ctimeMs` between `lstat`, `open` and the final `stat`, a
mismatched issuer/kid, a fingerprint that appears in `otherPurposeFingerprints`, and a
private key that does not verify against the configured public key.

The Connector key source bounds every fetch by
`min(enrollment.expiresAt, configuration.expiresAt, bindingExpiresAt, start.wall + ttlMs)`
with `ttlMs <= 60_000`, and the lease expiry is `min(deadline, metadata.not_after)`.

### Canonical signed content, and verification before adopting server facts

`signExpandedInventoryAttestation` signs `domain + canonicalize(claims)` and refuses a key
that is not a non-extractable Ed25519 private key. The issuer does not trust its own call:
after signing it decodes the emitted wire, rebuilds the payload from
`canonicalize(envelope.claims)` — the parsed wire, not the locally built object — and
verifies the signature twice, once against the public key imported from the enrolled
metadata and once against `key.pin.publicKey`. Only if both pass does it return `available`.

That double verification is what pins the signing key to the enrolled metadata: the issuer
never compares `key.pin.publicKey` to `metadata.public_key_spki` directly, but a signature
that verifies under two distinct Ed25519 public keys is impossible, so the two must be the
same key. `farm_role` and the budget-derived `expires_at` are inside that verified wire, so
no server role or budget fact reaches a consumer unverified.

### Viewer refusal

Four independent layers, all present:

1. `authorizeScope(scope, true)` excludes `viewer` from the admitted roles.
2. `observeInventoryIssuance` denies `result.farmRole === 'viewer'`.
3. The issuer requires `['operator', 'admin', 'owner'].includes(final.farmRole)`.
4. `ExpandedInventoryAttestationClaims` restricts `farm_role` to that enum, so a `viewer`
   claim is unparseable and cannot reach the dispatcher at all.

`commands_enabled` stays `z.literal(false)` in the claims, and the issuer signs no command
scope.

### Context invalidation and no stale-key grace

- **Issuer:** `check()` re-reads the admission, the pin, the proof and the clock, and throws
  on a changed admission (reference **and** canonical form), a changed pin string, a
  non-current proof, a non-monotonic clock sample, non-current metadata, or any passed
  deadline. A throw is caught and returns `unavailable`.
- **Dispatcher:** `close()` clears both timers, aborts, closes the prepared session and
  closes the port; `live()` re-checks the observation, the peer identity and the provider
  identity on every use; a 50 ms monitor re-runs `current()` and a `consumeCurrent`
  generation/lifecycle comparison.
- **Key source:** `invalidate()` bumps an epoch, drops the cached lease and aborts the
  in-flight fetch. `update()` invalidates first, so any update — including one restoring an
  identical context — kills an in-flight `refresh()`. A lease's `isCurrent()` latches
  `live` and additionally requires `cached === lease`. `now.wall < expiresAt` is strict;
  there is no timer refresh, no retry, no rotation inference and no offline grace.

`update()` also refuses a revision rollback, an identity change at an unchanged revision,
a non-`https:` origin, an origin that is not already normalized, and an issuer that differs
between enrollment and configuration. `acceptedSpki` is reset only by an explicit
configuration revision increase or by `close()`, which matches the documented rule that key
continuity changes only on a configuration revision.

## Findings

### P2 — the dispatcher binds its read session to the first page's qualification, so every later page fails after the provider's first refresh

`packages/connector/src/webrtc/inventory-read-dispatcher.ts:212-228`

```ts
if (!prepared)
  prepared = createSpoolInventoryReadSession({
    context,
    currentContext: () =>
      live() && qualification.isCurrent() ? context : null,
    observation: () => ({
      items: inventory.items,
      observedFrom: qualification.startedAt,
      observedTo: qualification.finishedAt,
    }),
    …
  })
const reply = await prepared.read(wire, abort.signal)
```

`prepared` is created once and is only reset by `close()`, which is terminal. The
`currentContext` and `observation` closures therefore capture the `inventory` and
`qualification` parameters of the **first** `consumeCurrent` callback, and keep them for the
whole dispatcher lifetime.

A completed provider refresh does not change what the dispatcher's own latches compare:

- `spoolman-provider.ts:256-268` replaces `inventory` and `observation` together and sets
  `stale = false`, but does **not** increment `generation`. `generation++` occurs only in
  `disconnected()` (line 318).
- `lifecycle` is a module-level frozen constant.
- So `generation === qualification.generation && lifecycle === qualification.lifecycle`
  still holds for the new qualification, and the per-dispatch `qualification.isCurrent()`
  — the current one — is true.

The session, however, validates against the stale first qualification:
`currentQualification(savedObservation).isCurrent()` returns false as soon as
`observation !== savedObservation` (`spoolman-provider.ts:139`). So `currentContext()`
returns `null`, `scopeFailure()` returns `'scope-changed'`, the cached snapshot is released
and `read()` returns an error reply. That reply is truthy, `current()` still passes, the
emit `consumeCurrent` succeeds, and the dispatcher emits the error and stays open. The
monitor does not close it either, because its `consumeCurrent` callback only compares
generation and lifecycle.

Consequences:

- Reads succeed only while the **first** qualification stays current — until the provider's
  next successful read (scheduled roughly every 15 s, and sooner on any spool, filament or
  vendor WebSocket event) or until its 30 s age bound, whichever comes first.
- After that, every page and cursor request returns `scope-changed` for the rest of the
  dispatcher's life, which the attestation budget caps at about 30 s. The port is never
  closed by this path.
- `observation()` is bound to the first `inventory` as well. It is unreachable today only
  because `scopeFailure` fires first; a fix that rebinds `currentContext` alone would
  silently start serving the first page's inventory.

This is not P1: it fails closed, returns no rows and grants nothing. It is a functional
defect that turns a large part of the dispatcher's usable window into a permanent scoped
error instead of a close.

The owned test cannot detect it. Its `generation` case
(`tests/unit/inventory-read-dispatcher.test.ts:290-322`) emits a WebSocket `updated` message,
which sets `stale = true`; `consumeCurrent` then refuses at entry and the dispatcher closes.
No owned case completes a refresh and reads again.

Suggested correction: create the session per `consumeCurrent` callback, or pass the current
`inventory`/`qualification` through a mutable holder that the callback refreshes on every
invocation, so `currentContext` and `observation` always describe the qualification being
consumed. Closing on a detected refresh is also acceptable; returning `scope-changed`
forever is not.

### P2 — `service_id` provenance must be explicit in the issuer and claims contract

`apps/farm/server/utils/spool-read-attestation-issuer.ts:210`

```ts
service_id: statement.current_service_id,
```

`service_id` is taken from the verified Connector current-service statement and relayed into the server-signed claims. The server verifies the Connector signature and challenge binding, but has no independent service fact to compare: `SignallingScope` (`sessionRecordId`, `farmId`, `agentId`, `keyId`, optional `cameraPrinterId`) and the final SQL projection contain no `serviceId`. The approved producer is the Connector's current runtime configuration; adding a server service registry or another authority gate is outside this contract.

The issuer and claims contract must say explicitly that the server attests a fresh current role/admission and relays a Connector-authenticated current-service assertion. `service_id` is therefore not an independently server-observed database fact. Every consumer must bind it to its own trusted enrolled/current service context and reject mismatches. The existing `authenticateExpandedInventoryObservation` check does this in `expanded-inventory-attestation.ts`: it requires `challenge.service_id === scope.serviceId` and `boundObservationClaims` requires the signed claim's `service_id` to equal that same trusted `scope.serviceId` (`packages/farm-protocol/src/expanded-inventory-attestation.ts`).

Existing coverage is narrow and concrete: `tests/unit/inventory-observation-authentication.test.ts` includes `service_id` in the signed-claim substitution cases and expects refusal without challenge consumption; `tests/unit/expanded-inventory-attestation.test.ts` checks that changing the trusted current `scope.serviceId` makes an already authenticated observation no longer current. These tests cover consumer mismatch rejection; they do not establish an independent server-side service fact, and the issuer adoption test only confirms that the Connector assertion is relayed. Keep that distinction visible to future consumers.

## Observations

Documented design differences and minor notes, not defects.

1. **The issuer's `challenges` set is unbounded.** `challenges.add(statement.challenge_id)`
   grows for the issuer's lifetime, unlike the responder's documented 128-challenge cap.
   `consumeInventoryServiceProof` already makes a proof one-use, so the set is redundant
   defence; a per-issuer bound or a `WeakSet`-style approach would avoid the growth.

2. **`check()` requires admission reference identity as well as canonical equality.**
   `current !== admission || canonicalize(current) !== snapshot` means an admission provider
   that returns a fresh but equal admission per call can never issue. The same
   reference-identity requirement exists in the challenge manager. It fails closed and is
   consistent, but it is a wiring contract that is not stated in either module comment.
   The real provider does satisfy the analogous requirement: `currentService()` returns one
   frozen `service` object for the process lifetime.

3. **The issuer duplicates the signing domain separator as a literal.**
   `'Open3DFarmManager/expanded-inventory-current-role/v1\0'` is hardcoded at
   `spool-read-attestation-issuer.ts:222` instead of imported from
   `expanded-inventory-attestation.ts:18`, where it is a module-private `const`. The two
   agree at this head. A future change to the protocol domain would break the issuer's
   self-verification and fail closed to `unavailable` rather than mis-sign.

4. **The `final.scope` comparison is a self-echo.** `observeInventoryIssuance` returns
   `scope: scope.data`, the parse of the caller's own input, so
   `canonicalize(final.scope) !== canonicalize(admission.scope)` re-checks the issuer's own
   argument rather than an independent server projection. The meaningful projection checks
   are `selectedAssignment`, `authority` and `farmRole`. Harmless, but it should not be read
   as a server-side scope confirmation.

5. **The dispatcher performs no role check of its own.** It relies entirely on the claims
   schema excluding `viewer`. That is sufficient at this head and matches the adapter
   design, which states that the trusted input carries no expected database role.

6. **`viewGeneration` is inert.** The dispatcher builds `context` once with
   `viewGeneration: 0` and returns that same object from `currentContext`, so the session's
   `current.viewGeneration !== initial.viewGeneration` comparison can never fire. Real
   invalidation comes from `currentContext()` returning `null` and from the latched
   generation/lifecycle comparison. See the P2 above for why that is not sufficient.

7. **The dispatcher's expiry timer omits `context.valid_until`.** It uses
   `min(claims.expires_at - wall, monotonic_deadline - monotonic)`. `valid_until` is still
   enforced transitively: `authenticateExpandedInventoryObservation` requires
   `claims.expires_at <= context.valid_until` and `isCurrent()` requires
   `now.wall < claims.expires_at`.

## Limitations

- Scope is the three units above plus the direct interfaces needed to establish their real
  producers and consumers. The proof and authority contracts are covered by
  `inventory-proof-contracts-family-review.md` and are not re-certified here. The broader
  periodic review remains pending and unperformed.
- The three owned tests were run at this head and pass: 81 tests, 0 failures, and the runner
  reported exactly those three files. No other test file was run. No lint, typecheck or
  build was run; the native gate owns those.
- The P2 dispatcher finding was established by reading the provider and dispatcher sources,
  not by executing a counterexample: reproducing it needs a completed provider refresh
  between two reads, and the owned test file is the only place that harness exists, and it
  was not modified. The mechanism is fully determined by
  `spoolman-provider.ts:139,256-268,318` and `inventory-read-dispatcher.ts:212-228`.
- No integration, Postgres, security, journey, browser or acceptance suite was run. Those
  remain held. Real-database isolation of `observeInventoryIssuance`, `FOR SHARE` locking
  and concurrency remain unverified here.
- Graph retrieval was not used. The three units are new and each was read directly in
  bounded ranges, together with the interfaces they consume. No index was written or copied.
- No implementation or test file was modified.

## Method

Each in-scope source file was read in full at the reviewed head, together with the protocol
primitives and Connector runtime interfaces they consume, and the three owned tests were
read as the literal contract. `git diff` confirmed each in-scope file is unchanged since its
own commit. No operational provisioning, hardware behaviour or runtime acceptance is
inferred from any of the above.
