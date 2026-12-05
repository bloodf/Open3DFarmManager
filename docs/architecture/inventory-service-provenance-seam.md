# Current Spoolman service provenance for expanded inventory issuance

## Decision

The expanded inventory issuer needs a current Spoolman service ID, bound to the
verified farm, agent and assignment, before it signs an attestation. Neither the
server role/assignment read nor any stored configuration record supplies one.
Use a **Connector-signed current-service statement**. The server requests it
with a single-use nonce on the already admitted Connector context socket. The
statement is bound to the delivered v2 RTC binding, the credential, the
Connector key and the selected assignment. The server verifies it against the
Connector key pinned in that binding, and the dedicated final authorization
transaction rechecks the key and credential. No new table, migration,
configuration framework or private configuration read is needed.

Reusing configuration receipt registration is rejected: the source cannot
establish the service identity this way (see the trace below). The owner's role
approval stands (operator, admin or owner; viewer keeps the summary). This seam
needs no new owner decision.

Canonical attestation purpose: `EXPANDED_INVENTORY_PURPOSE` in
`packages/farm-protocol/src/expanded-inventory-attestation.ts`, whose value is
`expanded-inventory-current-role` (domain
`Open3DFarmManager/expanded-inventory-current-role/v1` plus NUL). A different
purpose literal proposed elsewhere must not be used. This document leaves that
other document unchanged. The new Connector statement uses its own separate
purpose (below) and never the attestation purpose.

## Bounded source trace

The source was traced with bounded `grep`/`sed` slices. Gortex was reachable,
but its index tracks the main checkout, is marked stale and does not cover this
worktree. No configuration value, key or private file was read.

| Source                                                                                                                                                                    | Observed contract                                                                                                                                                                                                                                                                                               | Consequence                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/connector/src/provisioning/engine.ts`, `pendingInventoryConfirmations`, `unconfirmedAssignmentIds`, `confirmInventory`                                          | Spoolman operations are explicitly filtered out ("A farm setting has no printer inventory to confirm") and `confirmInventory` rejects them.                                                                                                                                                                     | No Spoolman receipt ever reaches `registerReceipt`, so the server has no stored Spoolman registration.                                                              |
| `apps/farm/server/storage/postgres-configuration.ts`, `registerReceipt`; `infra/db/migrations/0026_configuration.up.sql`                                                  | Registration derives a canonical assignment from bridge/device identity and inserts `farm.printer_assignments`. `configuration_receipts` maps operation to assignment only.                                                                                                                                     | Registering Spoolman this way would create a printer assignment for `spoolmanIdentity(origin)`. That pseudo-device is not a printer. No column holds a service ID.  |
| `packages/farm-protocol/src/configuration-receipt.ts`, `ConfigurationReceiptClaims`; `configuration-target.ts`, `ConfigurationImmutableTarget`, `configurationTargetHash` | Strict receipt claims carry `target_sha256`, `device_id` and `bridge_instance_id`, with no service field. The target hash is computed over the full wire target, including Spoolman `token`/`username`/`password`.                                                                                              | The server cannot recompute or check a service ID from a receipt without receiving secrets. A new receipt version would break strict legacy parsing.                |
| `packages/connector/src/provisioning/spoolman.ts`, `commitSpoolman`                                                                                                       | `serviceId` = target `service_id`, else the previous value for the same origin, else a Connector-generated `randomUUID()`.                                                                                                                                                                                      | The service ID may exist only on the Connector. Reconfiguring the same origin with a new credential keeps the same ID (an ABA risk for any check keyed only by ID). |
| `packages/connector/src/provisioning/revision.ts`, `readDurableRevision`                                                                                                  | A durable, monotonic Connector configuration revision covers every committed operation, including Spoolman. Returns null when the journal is unreadable.                                                                                                                                                        | This is a usable current configuration revision on the authority holder.                                                                                            |
| `packages/connector/src/runtime/collect.ts`; `runtime/spoolman-provider.ts`, `consumeCurrent`                                                                             | One provider per collection run of `config.spoolman`. `consumeCurrent` requires matching farm/service, an exhaustive observation and `isCurrent`. An internal counter `generation` resets with each provider instance.                                                                                          | A per-instance random epoch is needed. The counter alone repeats across restarts.                                                                                   |
| `apps/farm/server/services/signalling-coordinator.ts`, `prove`, binding pump, `revalidate`                                                                                | The Connector context proof is a credential proof (purpose `signalling`, per-transport `connection_id`, `jti`, SPKI, fingerprint, nonce). The v2 binding pins `connector_public_key_spki`, `connector_fingerprint`, `credential_jti`, the assignment digest and both nonces, and is delivered as `rtc.binding`. | An authenticated, nonce-bound, per-transport Connector channel already exists after binding.                                                                        |
| `packages/farm-protocol/src/signalling-socket.ts`; `apps/farm/server/services/signalling-runtime.ts`                                                                      | Both control unions are strict. Older Connectors reject unknown frames. Precedent: support headers (`API_QUERY_SUPPORT_HEADER`, `API_REFUSAL_MESSAGE_SUPPORT_HEADER`) are hints that carry no authority.                                                                                                        | New frames are sent only after an explicit support hint.                                                                                                            |
| `apps/farm/server/storage/postgres-signalling-authorization.ts`, `authorizeExpandedSpoolRead` → `authorizeScope(..., true)`                                               | Locks session, membership (operator/admin/owner), browser key, enrollment, credential and the active assignment set, and returns the final `clock_timestamp` `observedAt`. It returns no role or service.                                                                                                       | Extend the dedicated result only. The service comes from the Connector statement, never from SQL guesses.                                                           |

**Cheap controlled counterexamples.** Each was derived statically from the
cited source. No runtime probe was run: the worktree has no installed
dependencies, and installing them is out of scope.

1. _Receipt reuse is ABA-prone._ An owner configures origin O with credential
   C1, so `serviceId` S is minted. The owner then reconfigures O with C2, and
   `commitSpoolman` keeps S. A check keyed by "S was once confirmed" accepts
   the replaced configuration. The chosen seam binds the durable revision and
   the provider epoch, and both change.
2. _Browser-selected service._ `spool.read` frames carry a browser-supplied
   `serviceId`. A farm-wide operator role plus a browser-chosen ID would let
   another farm's service ID reach the signer. The chosen seam never reads a
   service ID from the browser, from a URL or from a receipt.

## Chosen seam: current-service challenge and statement

New protocol module `packages/farm-protocol/src/expanded-inventory-service.ts`:

- `EXPANDED_INVENTORY_SERVICE_PURPOSE = 'expanded-inventory-current-service'`
  and the domain `Open3DFarmManager/expanded-inventory-current-service/v1\0`.
  The domain is distinct from `credential-proof/v1`, the configuration domains
  and the attestation domain.
- `EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER = 'open3dfarm-expanded-inventory-service'`,
  with value `1`. It is a capability hint only and grants no authority.

**Challenge** (server → Connector, new strict `SignallingServerControl` variant
`connector.inventory-service-challenge`):

```text
{ v:1, purpose, challenge_id (uuid), transport_id, farm_id, agent_id,
  credential_jti, connector_fingerprint, binding_digest,
  assignment_id, printer_key, nonce (32 random bytes, base64url),
  issued_at, expires_at }
```

- `binding_digest` = `expandedInventoryBindingDigest` of the exact delivered
  v2 binding. The coordinator must keep that binding in the context.
- `issued_at` = the latest database `observedAt` of the context (`c.budget`).
- `expires_at` = `min(issued_at + 10000, c.deadline)`. A monotonic deadline is
  derived from the existing context clock. The challenge never extends the
  binding or admission.
- At most one outstanding challenge per context, and a bounded number of
  challenges per context lifetime (for example 4).
- `assignment_id`/`printer_key` are a selector chosen by the future carrier.
  They are verified twice: by the Connector against its admitted binding and
  runtime, and by SQL against the locked active set. A selector alone is never
  authority.

**Statement** (Connector → server, new strict `SignallingClientControl` variant
`connector.inventory-service-proof`):

```text
{ statement: { ...challenge fields echoed verbatim,
               service_id, service_epoch (uuid), configuration_revision (int) },
  signature }   // Ed25519 over domain + canonical(statement), Connector enrollment key
```

Bound the whole frame (≤ 2048 bytes) before parsing. Reject duplicate or
unknown fields, and require canonical encoding.

**Connector duties** (`authenticated-signalling-client.ts` plus a new current
service source). The Connector answers only in phase after `rtc.binding` for
the same `transport_id`, and only to one challenge per `challenge_id`/`nonce`.
The nonce must differ from the inbox and context nonces. The Connector checks:

- `binding_digest` matches the digest of its own admitted binding;
- `farm_id`, `agent_id`, `credential_jti` and the fingerprint match its scope;
- the assignment is in the admitted binding set and in the current runtime;
- the wall clock is within the challenge window.

The Connector then reads its current service:

- the runtime `collection.spoolman` section, with `farmId` equal to the
  runtime farm;
- `serviceId`;
- the current provider's `epoch`, a new `randomUUID()` minted per
  `createSpoolmanProvider` instance and exposed read-only;
- `readDurableRevision` (non-null).

If anything is missing or unreadable, the Connector sends nothing. It signs
with the same enrolled private key as `proof`, and it records
`{challenge_id, binding_digest, assignment, service_id, epoch, revision}` for
this context only.

**Server duties** (`signalling-runtime.ts` routes the frame to a new
`SignallingCoordinator` method):

- The challenge is sent only when the Connector connection carried the support
  header, the context is admitted and the binding has been delivered.
- On receipt, before the monotonic expiry:
  - require exact echo equality with the stored challenge;
  - consume the challenge before any `await`;
  - verify the signature with `c.authority.connector_public_key_spki`, using
    the existing crypto task budget.
- A failure, timeout or late reply drops the challenge and makes expanded
  issuance unavailable. It never closes the ordinary read-only session and never
  retries automatically.

## Final authorization, deadline and issuance

After statement verification, the issuer calls a dedicated reader method that
extends `authorizeExpandedSpoolRead` (one transaction, existing lock order, no
new lock). It returns denied unless all of the following hold:

- the role is operator, admin or owner (returned as `farmRole`);
- the locked enrollment is approved, with the SPKI and fingerprint equal to the
  statement's key;
- the locked credential is current and unrevoked, with `jti` equal to the
  statement's `credential_jti`;
- `assignment_id`/`printer_key` is in the locked active set for that
  farm/agent, and that set still produces the binding's count and digest.

The last database observation (`clock_timestamp`) stays final and yields
`observedAt`/`validUntil`. The service identity is not stored or looked up in
SQL. Its authority is the verified statement, which is bound to the same key
and credential that this transaction rechecks.

The attestation claims follow `ExpandedInventoryAttestationClaims`:

- `service_id` is taken from the statement;
- `observation_generation` is the statement's `service_epoch`;
- `issued_at` is the final `observedAt`, which must be ≥ the challenge
  `issued_at` (same database clock);
- the deadline is `min(binding.expires_at, validUntil, observedAt + budget,
observedAt + 30000)`, where `budget` is the bounded role-observation budget.

Reject an exhausted deadline after every await (statement verify, transaction,
key import, signing). Before delivery, recheck `live(c)`, unchanged pins and the
original monotonic deadline.

The Connector accepts the attestation only when `observation_generation` and
`service_id` equal a statement it signed for this binding/assignment, and when
its current epoch and durable revision are unchanged. Its
`ExpandedInventoryTrustedState.current()` returns null as soon as the provider
epoch or revision changes, or the Spoolman section is removed. Reads still pass
through `consumeCurrent`, which needs an exhaustive, current observation. A
transient provider reconnect fails reads closed without minting new authority.

## Revocation, ABA and generations

| Event                                                                 | Effect                                                                                                                                                                       |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role downgrade to viewer or membership revoked                        | The final transaction denies. An issued attestation lives ≤ 30 s and is never renewed. Ordinary revalidation keeps the summary only.                                         |
| Credential, enrollment or browser key revoked or rotated              | The existing `revalidate` closes the context. The final transaction compares the SPKI and `jti`. A statement under the old key fails.                                        |
| Assignment removed or replaced                                        | The locked-set and digest check fails, and the Connector-side assignment check fails.                                                                                        |
| Spoolman reconfigured (same or new ID)                                | The durable revision increments, and the provider restarts with a new epoch. The Connector `current()` returns null and pending replies are discarded.                       |
| Connector restart, or a state directory loss that resets the revision | A new provider epoch (UUID) differs from any signed `observation_generation`.                                                                                                |
| Statement replay to another transport, binding or nonce               | `transport_id`, `binding_digest`, `challenge_id` and `nonce` mismatch. The challenge is single-use and kept in memory per context. A server restart discards all challenges. |

## Mixed legacy behavior

| Server | Connector                                                     | Result                                                                                                                                  |
| ------ | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Legacy | Any                                                           | No challenge is sent. The new Connector never sends an unsolicited statement. Summary only.                                             |
| New    | Legacy (no header)                                            | No challenge (a legacy Connector would reject an unknown frame). Expanded issuance is unavailable.                                      |
| New    | New, without a Spoolman section or with an unreadable journal | No reply, the challenge times out, issuance is unavailable, and the session continues.                                                  |
| New    | New                                                           | Issuance is possible only with an enabled purpose signer and Connector trust (issuer prerequisite) and with eligible current authority. |

Existing strict v1/v2 bindings, credential proofs, receipts and trusted-key
sets stay unchanged. No field is added to any existing message variant.

## Disjoint implementation ownership and exact tests

| Unit              | Owned paths                                                                                                                                                                                                       | Exact tests                                                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Protocol          | new `packages/farm-protocol/src/expanded-inventory-service.ts`; two additive variants in `signalling-socket.ts`                                                                                                   | new `tests/unit/expanded-inventory-service.test.ts`; extend `tests/node/signalling-socket-protocol.test.ts`                    |
| Connector         | `packages/connector/src/runtime/spoolman-provider.ts` (epoch), new `packages/connector/src/runtime/expanded-inventory-service-source.ts`, `cloud/authenticated-signalling-client.ts` (header, challenge handling) | extend `tests/unit/spoolman-provider.test.ts`; new exact source test; extend `tests/node/signalling-authenticated-rtc.test.ts` |
| Server signalling | `apps/farm/server/services/signalling-runtime.ts` (header, routing), `signalling-coordinator.ts` (retained binding, challenge state, proof acceptance)                                                            | extend `tests/node/signalling-runtime.test.ts`, `tests/node/signalling-coordinator.test.ts`                                    |
| Server reader     | `apps/farm/server/storage/postgres-signalling-authorization.ts`, `utils/spool-read-authorization.ts` (role, assignment, SPKI/jti comparison in the final transaction)                                             | extend `tests/node/signalling-reader-policy.test.ts`                                                                           |

Signer, metadata and Connector trust stay with the issuer prerequisite units.
The browser trigger and channel delivery stay with a later carrier gate. Every
unit ships disabled, with no channel or offer activation.

The tests must prove refusal for:

- a wrong or missing header;
- an echo mismatch, wrong signature or wrong key;
- a reused, late or second challenge;
- a mismatched binding or transport;
- an assignment outside the set;
- no Spoolman section or an unreadable revision;
- a revision or epoch change before and after signing;
- a role downgrade or SPKI/`jti` change in the final transaction;
- deadline exhaustion after each await.

The tests must also prove that the ordinary session survives every expanded
refusal. Database concurrency and lock integration proof stays deferred to final
acceptance.

## Owner operation

None is required to implement or review this disabled seam. Activation still
depends on the separately authorized signer, trust configuration and rollout
described for the issuer prerequisite.

## Evidence command

The documentation changed only. Native lint, typecheck and build remain
separate gates.

```sh
git diff --check HEAD~1 -- docs/architecture/inventory-service-provenance-seam.md && python3 -c 'from pathlib import Path; s=Path("docs/architecture/inventory-service-provenance-seam.md").read_text(); assert s.endswith(chr(10)); assert all(x == x.rstrip() for x in s.splitlines()); assert all(x in s for x in ["EXPANDED_INVENTORY_PURPOSE", "expanded-inventory-current-role", "readDurableRevision", "connector.inventory-service-proof", "## Mixed legacy behavior"]); print("ok")'
```
