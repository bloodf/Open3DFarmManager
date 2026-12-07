# Inventory attestation verification review

## Verdict

PASS foundation only, against owner decision at7722 and the qualified design in
[expanded-inventory-role-carrier.md](expanded-inventory-role-carrier.md).
Reviewed implementation head `8bd6bda49c01a34a21b3144d0facf9402e6acc86`.
No concrete actual-function counterexample was identified. This is not approval
to activate expanded reads or RFID. The carrier and trusted-state adapter remain
integration blockers, separately from security defects.

## Verified foundation

The implementation is `packages/farm-protocol/src/expanded-inventory-attestation.ts`.
Its decoder accepts only the strict claims/signature envelope, enforces 2048 UTF-8
bytes, bounded JSON and canonical equality before verification crypto. Duplicate
keys and escaped duplicate keys fail in the bounded parser. Signing checks the
complete wire budget with a fixed-size placeholder before signing. The domain
separator is `Open3DFarmManager/expanded-inventory-current-role/v1` followed by NUL.

The verifier requires an Ed25519 public key with the exact purpose, issuer and
key ID from trusted configuration. A different signing key, other-purpose pin or
other-purpose signed payload fails. Neither helper provisions pins or establishes
where a key came from. Relabelling a browser key as trusted configuration violates
the caller contract; the cryptographic primitive cannot discover that provenance.
A browser frame must never populate the pin callback.

Claims admit only operator, admin and owner, with `commands_enabled: false`.
The verifier requires exact current role equality and exact account, browser key,
thumbprint, farm, agent, credential, Connector fingerprint, transport, assignment,
printer, service and authorization observation generation. It hashes the complete
strict v2 binding, recomputes assignment count/digest, checks assignment membership
and compares local scope farm/agent. A v1 binding cannot pass this schema.

The original issue/expiry interval is positive and at most 30000 milliseconds.
Expiry cannot exceed binding expiry or any mandatory session, browser-key,
membership, credential, assignment, service, observation or issuer-pin deadline.
Issue time cannot precede binding/authority observation or exceed receipt time.
Receipt derives one monotonic deadline from the remaining original lifetime.
Wall expiry, monotonic expiry, backward clocks and uncertain clocks deny access.
There is no grace or renewal.

After asynchronous digest/signature work, verification calls `isCurrent()` before
returning. That method reparses and compares the complete authority snapshot and
pin identity, checks both clocks, and permanently latches failure. Consumers must
call it before dispatch and after each await immediately before emitting rows or
RFID. It does not itself abort work, schedule revocation or enforce attestation-ID
consumption. Those duties belong to the unmounted carrier. Intermediate revocation
that no callback ever observes cannot be inferred by this primitive.

## Trusted-state integration blocker

`PostgresSignallingAuthorization.authorizeExpandedSpoolRead` already filters membership
to operator/admin/owner. Its trusted result in
`apps/farm/server/utils/spool-read-authorization.ts` carries permission, scope,
`SignallingAuthority` and observation time. However, the strict authority in
`apps/farm/server/services/signalling-coordinator.ts` contains peer identity,
assignment digest/count and aggregate validity, not the exact farm role, service,
authorization generation and per-source deadlines required by `CurrentAuthority`.
The DB reader checks role but does not return that role in this authority.
The coordinator constructs v2 after revalidation and calls both peers'
`bindReadOnly`. Peer signatures prove possession over that binding; they do not
sign server membership state.

The Connector has verified peer/binding state, admitted assignments and local
service configuration. It has no independent DB session or farm-membership
reader. Consequently no existing caller can truthfully manufacture the complete
`ExpandedInventoryTrustedState` from Connector state alone. In particular,
copying unverified attestation claims into `current()` and calling the same
verifier would make its expected-role/observation comparison circular.

A future adapter can use the admitted verified binding and local assignment/service
state together with independently authenticated server authority. Before using
server fields as current state, it must authenticate the purpose pin, canonical
signed proof, exact binding/context and original validity bounds. The server must
supply the missing exact role, configured service resolution, generation and
bounded validity evidence from its final authoritative read. The current closed
claims do not transport the eight individual deadlines; they only carry a final
expiry. An authenticated server observation may establish an aggregate bound,
but translating that into the current API's individual deadline fields requires
an explicit justified contract or a revised adapter API. Inventing eight local
DB deadlines is not such a contract. Neither the existing binding nor a successful
call using self-derived expectations establishes current membership.

Authenticated signalling must invalidate this observation on revocation or loss
of revalidation, close pending inventory state, and preserve the original deadline
through reconnect and outage. Missing authority returns null. Provisioning,
authenticated delivery, duplicate/replacement handling and cancellation remain
unimplemented here. Repository search found the sign/verify helpers only at their
definitions under `apps` and `packages`, with test callers separately.

`createSpoolmanProvider.consumeCurrent` in
`packages/connector/src/runtime/spoolman-provider.ts` supplies source-owned rows
and checks local exhaustive qualification after consumption. Its lifecycle,
numeric generation and observation times describe provider collection, not DB
membership. They cannot supply the server authorization observation UUID or role.
Both authorization currentness and provider currentness must hold. In
`packages/connector/src/webrtc/readonly-session.ts`, `RfidOfferNegotiation` accepts
only the exact protocol ACK and records parser support. It grants no role or
expanded-read authority. No new transport is mounted by this foundation.

## Evidence and limits

Read `tests/unit/expanded-inventory-attestation.test.ts` without replaying it.
Its assertions use real ephemeral Ed25519 keys, literal domain bytes, explicit
null/true/false outcomes, a literal 2048-byte bound and role iteration over the
three allowed roles. Negative cases cover cross-purpose bytes/pins, wrong keys,
strict/duplicate fields, each claim and binding substitutions, assignment/scope,
each deadline, clock uncertainty/rollback, post-await rejection and latched state
revocation. The fixture intentionally supplies trusted authority; it does not
prove an actual DB-to-Connector adapter. The tests do not instrument crypto-call
counts for malformed frames; pre-crypto ordering was checked in source. Digest
expectations use the canonical encoder, so that assertion alone is not an
independent canonical-encoding oracle.

No unit test was rerun because no suspected concrete defect needed confirmation.
No external exploit is claimed from a forged trusted callback. No implementation
or existing assertion was changed. Integration and final acceptance remain
pending, including the carrier compatibility and invalidation matrix in the
qualified design. Native lint, typecheck and build remain separate gates owned
by the coordinating gate, not tests run by this review.

Gortex query failed because this worktree has no bound view. Bounded `rg` and
source reads supplied navigation; no reconciliation, indexing or settings changed.

Prettier could not run because this worktree has no installed Prettier module.
No dependency was installed. Whitespace and document checks passed.

The following exact document check was run successfully and printed
`Owned review document checks passed`. It validates the report only, not runtime
security or integration readiness.

```sh
git diff --check
python3 - <<'PYDOC'
from pathlib import Path
p = Path('docs/architecture/expanded-inventory-attestation-review.md')
s = p.read_text()
assert s.endswith('\n')
assert all(line == line.rstrip() for line in s.splitlines())
assert 'PASS foundation only' in s
assert '## Trusted-state integration blocker' in s
print('Owned review document checks passed')
PYDOC
```
