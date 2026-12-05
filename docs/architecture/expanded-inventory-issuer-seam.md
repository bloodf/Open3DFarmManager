# Purpose-bound expanded inventory issuer seam

## Qualification

This is the implementation prerequisite for
[the qualified role carrier](expanded-inventory-role-carrier.md), not activation.
The approved role ceiling is operator, admin, and owner; viewer retains the
existing summary. No further role decision is required. The qualified wire purpose is `expanded-inventory-current-role`, the value of
`EXPANDED_INVENTORY_PURPOSE`; its canonical domain is
`Open3DFarmManager/expanded-inventory-current-role/v1`. The existing internal
permission `expanded-current-spool-read` is an internal authorization result,
not a wire grant. Neither implies commands, history, writes, or configuration authority.

Implement a separate issuer lifecycle and explicit Connector trust for that
purpose. Existing code supplies bounded crypto, private-file loading, enrolled
origin, and metadata-fetch patterns. **No current provision schema explicitly
carries this purpose.** Existing command, configuration, pairing, `clear_hold`,
trusted-key-set issuer entries, and browser public keys must not authorize it.
Production signing-key creation, installation, pin distribution, rotation, and
configuration changes require later operational authorization. This document
requires none of those actions and grants none of them.

## Bounded source trace

Paths and symbols below describe source contracts, not inspected deployment
settings. No private configuration or key file was opened.

| Existing source                                                                                                                         | Observed contract and consequence                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/farm/server/utils/connector-pairing/runtime.ts`, `loadPairingSigningKey`                                                          | Strict credential issuer configuration names issuer, signing key ID and absolute private-file path. It signs Connector credentials; it does not provision this inventory purpose.                                                                                                                                                                                                 |
| `packages/connector/src/cloud/pairing-client.ts`, `pairConnector`; `config/credential.ts`, `CredentialFile`                             | Pairing performs start, proof, browser approval, claim and private credential persistence. The strict credential envelope binds approval to the expected Connector fingerprint. A credential envelope is explicitly not a JWT authorization decision or inventory issuer pin.                                                                                                     |
| `apps/farm/server/utils/configuration/config.ts`, `parseConfigurationRuntimeConfig`; `plugins/configuration-lifecycle.ts`               | Explicit enabled configuration plus issuer path, SPKI pin, issuer/kid/audience and database inputs. Disabled input does no filesystem/crypto/database work. Lifecycle requires a dedicated key distinct from pause configuration, checks database readiness and installs runtime only after loading the key. No inventory-purpose field exists.                                   |
| `apps/farm/server/utils/configuration/issuer-key.ts`, `loadConfigurationIssuerKey`                                                      | Absolute path, owner-only regular single-link file, no symlink following, bounded reads and before/open/after identity checks; strict metadata/private DTOs; canonical Ed25519 DER imports, nonextractable keys, private buffers cleared, sign/verify match against independently configured public pin. Reuse these safeguards, not its configuration grant or domain separator. |
| `apps/farm/server/utils/configuration/runtime.ts`, `installConfigurationRuntime`                                                        | No default runtime or metadata: absent lifecycle leaves routes unavailable. Closing removes authority/signalling runtime. Inventory needs equivalent independent absence/close behavior.                                                                                                                                                                                          |
| `packages/connector/src/runtime/configuration-issuer.ts`, `ConfigurationIssuerMetadata`, `createConfigurationIssuerSource`              | Strict config-v1 metadata, exact enrolled HTTPS origin match, fixed metadata endpoint, no redirects/cookies, bounded JSON/body, timeout, cached key and rate-limited unknown-kid refresh. TLS to the enrolled origin authenticates distribution; the metadata alone does not. This source returns configuration authority only.                                                   |
| `packages/connector/src/config/pause.ts`; `auth/trusted-key-store.ts`                                                                   | Locally provisioned bounded pause issuer anchors; signed persisted key sets verify against current/anchor keys, enforce versions, persist before accepting confirmation and fail closed on storage failure. This is existing pause trust, not purpose-scoped inventory trust.                                                                                                     |
| `packages/farm-protocol/src/trusted-keys.ts`, `TrustedIssuerKey`, `TrustedKeySetV1`; `apps/farm/server/utils/trusted-keys/publisher.ts` | Strict v1 issuer entries contain issuer/kid/SPKI, without a per-key purpose. The set itself has `trusted-key-set` purpose and authenticates browser/issuer key distribution over the credential inbox. Adding a field breaks strict legacy parsing; absence cannot mean inventory permission.                                                                                     |
| `packages/farm-protocol/src/api-envelope.ts`                                                                                            | Dedicated API command issuer learned through signed trusted-key sets; envelopes bind app/grant/command authority. Neither that key nor its transport is an inventory grant.                                                                                                                                                                                                       |

The repository exposes mechanisms, not evidence that a deployed issuer or pin
exists. The configured values were deliberately not read. No active channel,
offer, strict RTC binding, or trust store changes accompany this qualification.

## Current authorization result and final database time

`PostgresSignallingAuthorization.authorizeExpandedSpoolRead` in
`apps/farm/server/storage/postgres-signalling-authorization.ts` already calls
`authorizeScope(..., true)`. Its locked membership query admits only owner,
admin, and operator; ordinary signalling still admits viewer. The result in
`apps/farm/server/utils/spool-read-authorization.ts` contains permission, scope,
authority and `observedAt`. It does **not** return the current role, individual
assignment references, a configured service, or a revocation generation.

The transaction observes database wall time before the snapshot and again after
potential waits/digesting. `databaseTime` uses `pg_catalog.clock_timestamp()` in
milliseconds. `authorizeScope` rejects backwards time, invalid sessions and
expiry, and returns final `observedAt` with `authority.validUntil` equal to the
minimum of session absolute expiry, session idle expiry, and credential expiry.
Membership/browser-key locks and Connector enrollment locking protect the
snapshot; assignment digest covers the full active set, not caller-selected refs.
Do not replace this final observation with request time or a cached peer role.

Extend the dedicated successful result, not the strict ordinary `Authority`
schema, with current `farmRole`, selected assignment/printer/service, authoritative
configuration revision, and an observation generation. Obtain these in the same
transaction, before the final database-time observation. A missing role result,
resolver, revision or deadline returns denied/unavailable and signs nothing.

`SignallingCoordinator` in `apps/farm/server/services/signalling-coordinator.ts`
hashes SDP, revalidates, constructs `RtcSessionBindingV2`, then calls both peers'
`bindReadOnly`. `revalidate` matches pins and bounds time through
`signallingRemaining`; deadlines only shorten. Its normal reader does not call
the expanded-role reader. Therefore a normal successful revalidation cannot be
used as an eligible-role result. Add a dedicated issuance call after SDP hashing
and final current expanded authorization, before delivery, without adding role
or service fields to existing v1/v2 bindings.

The signed deadline must be:

```text
min(existing binding expiry,
    final result authority.validUntil,
    final DB observedAt + explicit current-role observation budget,
    final DB observedAt + 30000)
```

Require a positive bounded budget and reject an already exhausted result after
any asynchronous resolver, key import, signing or delivery work. Preserve the
existing monotonic admission deadline; signing cannot restart its clock. Derive
the Connector monotonic deadline from receipt with wall-clock/future-time checks;
reject clock uncertainty. Revalidation loss, role downgrade, pin invalidation,
assignment/configuration replacement or deadline expiry closes expanded access.
No refresh from cached proof or offline grace is allowed.

## Authoritative assignment to printer to service resolver

The reader currently selects active `farm.printer_assignments` by farm/agent,
ordered and limited to 17 to reject sets above 16. It has assignment ID and
printer key, not service identity. `postgres-configuration.ts` registers canonical
printer assignments and stores configuration receipts; the signalling read does
not resolve a Spoolman service from those receipts.

`packages/farm-protocol/src/configuration-target.ts` has a strict Spoolman target
with optional `service_id`, described as one Spoolman per farm. This input is not
a server-owned printer/service relationship. `packages/connector/src/spoolman/config.ts`
requires local farmId/serviceId. `provisioning/spoolman.ts` writes the local
collection service ID from the target, a compatible existing value, or a new UUID.
Those local mechanisms do not prove that the server can resolve the same service.
Do not infer a service from origin, assignment digest, browser input, an arbitrary
receipt, or the first available provider.

Add a bounded server resolver with this contract:

```text
resolveCurrentInventoryScope(tx, admittedFarm, admittedAgent, assignmentId)
  -> denied | { assignmentId, printerKey, serviceId, configurationRevision }
```

It must verify the selected assignment belongs to the locked current admitted
set, resolve its printer, then exactly one active registered Spoolman service for
that farm/Connector and configuration revision. No origin or credential belongs
in this result. Until a durable confirmed service registration exists, return
unavailable. Add a narrow relation/migration if current receipts cannot establish
this identity: farm/agent/service registration plus assignment-to-service mapping,
revision and active/revoked state, with uniqueness, farm/agent consistency and
foreign-key constraints. Populate only from authenticated confirmed configuration
registration, never from browser service choice or guessed historical data.
Legacy rows remain unmapped and denied; no automatic backfill grants access.

The resolver and registration writer must share an explicit lock order with
assignment/enrollment and service replacement/revocation. Resolve before the
final DB observation. Return the revision/generation and revalidate it before
issuance. Connector verification compares the exact tuple against its own current
assignment and configured service/revision before using `consumeCurrent` from
`runtime/spoolman-provider.ts`. Same service ID with a replaced configuration or
provider generation invalidates sessions and pending replies.

## Minimum implementation ownership split

These are proposed files/contracts, not claims that new modules already exist.
Each unit can be committed independently with access disabled until all contracts
are wired. No channel or offer activation belongs in these prerequisite units.

| Unit and owned paths                                                                                                                                                                                                                           | Acceptance boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol: new `packages/farm-protocol/src/expanded-inventory-attestation.ts`; new exact protocol unit test                                                                                                                                     | Strict v1 purpose-bound claims and signature; canonical domain `Open3DFarmManager/expanded-inventory-current-role/v1` plus NUL; 2048-byte whole envelope before parsing/import, duplicate/unknown-field refusal. Reuse canonical/encoding/JSON primitives. Bind eligible role, account/browser identity, farm/agent/credential, exact canonical v2 binding hash, transport, assignment/printer/service/revision, observation generation and deadline; commands false. |
| Server issuer: new `apps/farm/server/utils/expanded-inventory/{config,issuer-key,runtime}.ts`, new lifecycle plugin and metadata route; exact loader/config tests                                                                              | Explicit disabled-by-default new-purpose config, independent signing key/public pin and fixed metadata purpose/version. Port private-file safeguards and dedicated-key checks. Validate match before installation; shutdown removes signer. No default/generated key or fallback to another issuer. Metadata exposes public material only.                                                                                                                            |
| Server resolver: `apps/farm/server/storage/postgres-signalling-authorization.ts`, `utils/spool-read-authorization.ts`, new `storage/postgres-expanded-inventory-scope.ts`; registration storage/service and one new migration pair if required | Return current role and exact authoritative scope/revision from the final transaction. Establish confirmed durable service registration without credentials/origins in authorization DTO. Define lock order and replacement invalidation. Missing/mixed legacy registration refuses expanded issuance.                                                                                                                                                                |
| Issuance seam: `services/signalling-coordinator.ts`, `services/signalling-runtime.ts`, new server inventory issuer service; exact reader/coordinator tests                                                                                     | Explicit dedicated current expanded read after SDP hashing; sign only exact admitted v2 binding and resolved scope; final DB budget and original monotonic deadline only shorten; post-await invalidation prevents delivery. Ordinary signalling keeps its strict schemas.                                                                                                                                                                                            |
| Connector trust: new `packages/connector/src/runtime/expanded-inventory-issuer.ts`, explicit opt-in in `config/runtime.ts` and runtime lifecycle; exact trust/source/config tests                                                              | New strict purpose/version metadata from fixed endpoint on enrolled HTTPS origin, independently matched issuer/audience/kid, verification-only key, bounded fetch and refresh. No browser pin, redirect, arbitrary URL or cross-purpose fallback. Bind cache to origin and purpose; stale/failed refresh cannot authorize unknown keys or extend authority. Invalidate active sessions on pin retirement.                                                             |

Prefer the separate metadata path over extending `TrustedIssuerKey` v1: it is
the smallest reuse of an existing authenticated distribution mechanism without
changing legacy key-set semantics. The new route/source still needs explicit
purpose support and enabled configuration on both ends. Merely publishing an
extra public key on the old route is insufficient. If signed key-set distribution
is chosen instead, it requires a new strict version, explicit per-key purposes,
support negotiation, persisted purpose separation and restart/rotation tests;
legacy v1 entries never receive an implied inventory purpose.

## Migration, mixed legacy behavior and refusal evidence

Implement code first with no provisioned inventory signer/trust and no expanded
transport activation. Preserve old configuration, credential, trusted-key-set and
RTC strict versions unchanged. Old binaries may reject new configuration fields;
never install an upgraded config into a legacy binary or silently ignore its
purpose. New binaries reading old config leave expanded inventory unavailable.
A rollback removes expanded access and preserves existing summary behavior.
Production rollout later needs a separately authorized dedicated signer and
public pin/metadata configuration at the enrolled origin, Connector opt-in,
confirmed service mappings and an explicit rotation/retirement plan. Existing
pairing approval does not authorize this operational change. No owner action is
needed now to implement and review the disabled seam.

Future exact tests must prove these boundaries before activation:

- Strict purpose/schema/domain separation: wrong purpose/version, duplicate or
  extra fields, oversize JSON, wrong signature/issuer/kid/audience, browser key,
  API/configuration/pause key alone, and old trusted-key-set entry all refuse.
- Loader/source: disabled means no I/O; wrong file ownership/mode/link/type,
  mutation during read, mismatched key/pin, redirected/wrong-origin metadata,
  unknown kid/refresh failure, rotation and restart cannot broaden trust.
- Resolver/reader: all three eligible roles succeed only with current authority;
  viewer/downgrade/revoked membership deny. Wrong farm/agent/assignment/printer,
  absent or ambiguous service, unconfirmed receipt, legacy unmapped row,
  concurrent replacement/revocation and same-ID new revision refuse issuance.
- Final time: waits past session idle/absolute or credential expiry, backwards DB
  time, exhausted observation budget, expiry during signing, post-await revision
  change and lost revalidation deliver no proof. No deadline extension on reuse.
- Legacy browser/legacy Connector and either mixed pair retain existing messages
  and summary only. Two upgraded peers still require explicit support and valid
  new-purpose trust. No new field in old strict messages, unsolicited extension,
  RFID ACK or v1 binding enables expanded reads. Future channel negotiation has
  its own separate implementation gate; this seam changes no channel or offer.

Use new exact test files for new contracts; extend only directly changed existing
files such as `tests/node/signalling-reader-policy.test.ts` and
`tests/node/signalling-coordinator.test.ts`. Preserve their assertions. Database
constraint/concurrency integration proof remains deferred until repository final
acceptance is permitted; unit fixtures cannot establish that proof.

## Evidence command and limits

This source qualification changed documentation only. No tests, key generation,
secret reads, configuration edits, services, simulators or physical commands were
needed. Gortex status did not respond within its 30-second deadline; bounded
`rg` and source slices supplied the trace. No indexing or daemon changes occurred.
The command below checks this owned document, not implementation correctness.
Native lint, typecheck and build remain separate publication gates. Integration,
database, security, browser/e2e and final acceptance remain deferred.

```sh
git diff --check -- docs/architecture/expanded-inventory-issuer-seam.md && python3 -c 'from pathlib import Path; s=Path("docs/architecture/expanded-inventory-issuer-seam.md").read_text(); assert s.endswith(chr(10)); assert all(x == x.rstrip() for x in s.splitlines()); assert all(x in s for x in ["expanded-inventory-current-role", "Open3DFarmManager/expanded-inventory-current-role/v1", "expanded-current-spool-read", "EXPANDED_INVENTORY_PURPOSE", "authorizeExpandedSpoolRead", "clock_timestamp", "resolveCurrentInventoryScope", "TrustedIssuerKey", "## Minimum implementation ownership split", "## Migration, mixed legacy behavior and refusal evidence"]); print("Owned issuer seam document checks passed")'
```
