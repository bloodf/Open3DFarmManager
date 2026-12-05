# Printer setup restoration authority: what a restored digest may authorize

Status: verified diagnosis, not code approval. Pinned to commit `58b46a46` (immutable current source). Product files are read-only for this task. This answers the open question left by [next-printer-onboarding-slice.md](../roadmap/next-printer-onboarding-slice.md) — "whether `configuration-authority.ts` rejects a digest mismatch on commit; not re-read in this slice" — by reading that file and the Connector's own authority, not by assumption.

## Question

A browser reload restores a pending printer setup operation from `sessionStorage` with a **sanitized** target (credentials and the client certificate stripped) next to the digest of the **secret-bearing** target. Can an edited, sanitized, browser-stored target ever authorize a _different_ target — or does fresh server/Connector evidence replace it and keep commit blocked?

## Verdict

No counterexample found in the current source. Three properties hold, each independently:

1. **Target content held by the browser is never authority.** `commit`, `status` and `cancel` frames carry no target at all — only digests ([configuration-frames.ts](../../packages/farm-protocol/src/configuration-frames.ts) L33-48). The Connector applies the target from its own durable journal and its own credential custody ([engine.ts](../../packages/connector/src/provisioning/engine.ts) L782-807 and the commit branches, e.g. L1346-1391). An edited local target therefore never reaches the wire as authority; it is display data and, at most, one compared field (`device_id`).
2. **A tampered digest is refused twice, by two independent authorities.** The server denies the admission challenge ([configuration-authority.ts](../../apps/farm/server/services/configuration-authority.ts) L129 and L320-323) and the Connector refuses the frame with `identity-conflict` **before any effect** ([engine.ts](../../packages/connector/src/provisioning/engine.ts) L1113-1117 commit, L1469-1470 cancel, L1580-1581 status).
3. **A hash of sanitized data can never equal a secret-bearing target hash.** The digest covers the canonical wire projection of the full target ([configuration-target.ts](../../packages/farm-protocol/src/configuration-target.ts) L378-383). Stripping the client certificate changes that content, so the digests differ. Confirmed at runtime (check A1 below).

Consequence for the restored flow: it is **reconcile-only**. A restored operation can be reconciled against the Connector's durable state; it cannot be committed until a reconcile returns a fresh Connector-signed prepared receipt.

## What was traced and what was run

Traced by reading the current source end to end: browser persist/restore → browser frame construction → server challenge/capability → Connector journal and dispatch → server receipt registration.

Run for runtime proof, out of tree, with no network, no printer, no database, no browser and no service: a standalone script that drives the **real** production modules — `configurationTargetHash`, `configurationFrameTargetHash`, `signConfigurationReceipt`, the real server authority service (`createConfigurationAuthorityService`) against an in-memory fake store plus fake live registry, and the real Connector provisioning engine (`createProvisioningEngine`) against a fake trusted-authority adapter and a real journal seeded exactly as the engine's own `prepare` leaves it. 13 of 13 checks passed. The script is not part of this repository; its location and cleanup are reported with this task.

| #   | Check                                                                                                   | Result                         |
| --- | ------------------------------------------------------------------------------------------------------- | ------------------------------ |
| A1  | `hash(sanitized target) != hash(secret-bearing target)` (Kobra-X native, client certificate stripped)   | different digests              |
| B1  | `prepare` frame hash equals the full-target digest                                                      | equal                          |
| B2  | `status` frame hash equals the digest the client claimed                                                | equal (verbatim)               |
| B3  | `commit` frame hash is the **prepared receipt** hash, not the target digest                             | equal to prepared receipt hash |
| C1  | Server admits `prepare` with the full-target digest                                                     | challenge issued               |
| C2  | Server denies `status` when the claimed digest differs from the pinned prepare digest                   | `denied`                       |
| C3  | Server admits `status` when the claimed digest equals the pinned prepare digest                         | challenge issued               |
| C4  | Server pins the commit digest the client claimed                                                        | pinned = prepared receipt hash |
| D1  | Connector refuses `status` whose digest differs from its journaled prepare digest                       | `identity-conflict`            |
| D2  | Connector answers `status` with its own signed receipt when the digest matches                          | signed receipt                 |
| D3  | Connector refuses `commit` whose target digest differs from its journaled prepare digest                | `identity-conflict`            |
| D4  | Connector refuses `commit` whose prepared receipt hash is not its own signed receipt                    | `identity-conflict`            |
| D5  | Connector passes the identity gate for an honest commit and stops later on the revision gate (no write) | `revision-conflict`            |

D5 matters: it shows the identity gate is the discriminator, reached only when both digests are correct, and that the honest path was stopped before any write by an unrelated guard.

## The two digests

The browser computes the digest over the **full** target and then keeps a **sanitized** copy for storage:

- [impressoras.vue](../../apps/farm/app/pages/impressoras.vue) L204 `configurationTargetHash(validated.target)` → L208-211 `sanitizeTargetForClientStorage(validated.target)` → L218-219 stores `target: safeTarget` with `targetSha256`.
- [printer-setup-session.ts](../../apps/farm/app/utils/printer-setup-session.ts) L39-68 persists the sanitized target next to `op.targetSha256` (L56), and restores it unchanged (L122).
- The Connector mirrors the same split: [engine.ts](../../packages/connector/src/provisioning/engine.ts) L782-807 stores the sanitized target in the journal while `target_sha256` (L807) is the digest of the **secret-bearing** target.

So both peers hold "sanitized content + full digest" pairs. The digest is the authority; the content is not. Re-deriving the digest from the sanitized content is impossible by construction — `withoutKobraClientCertificate` removes the `client_certificate` field ([configuration-target.ts](../../packages/farm-protocol/src/configuration-target.ts) L128-133), and `sanitizeTargetForClientStorage` is exactly that call ([kobra-client-cert-ui.ts](../../apps/farm/app/utils/kobra-client-cert-ui.ts) L225-231).

## Authority chain: restore → reconcile → commit

| Binding                      | Where it is checked on reconcile (`status`)                                                                                                                                                                                                            | Where it is checked on commit                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| account / farm / agent / key | server: [configuration-authority.ts](../../apps/farm/server/services/configuration-authority.ts) L118-125 (`existing.account_id !== a.account_id` … `existing.key_id !== a.key_id`)                                                                    | server: same block, before the action branch                                                                                                                                                                                                                                                                                                           |
| operation id                 | server: the operation record is looked up by id (L100); a different id cannot reuse the pinned digest                                                                                                                                                  | server: same record; Connector: journal lookup by id ([engine.ts](../../packages/connector/src/provisioning/engine.ts) L1574-1577)                                                                                                                                                                                                                     |
| revision                     | server: `existing.expected_revision !== request.expectedRevision` (L124) and again in the capability (`op.expected_revision !== challenge.expected_revision`, L320)                                                                                    | server: same; Connector: `op.expected_revision !== frame.expected_revision` (L1118-1119) and the journal revision (L1121-1122)                                                                                                                                                                                                                         |
| **full target digest**       | server: `existing.target_sha256 === request.targetSha256` (L129); Connector: `op.target_sha256 !== frame.target_sha256` → `identity-conflict` (L1580-1581)                                                                                             | Connector: `op.target_sha256 !== frame.target_sha256` **and** `preparedHash !== frame.prepared_receipt_sha256` → `identity-conflict` (L1113-1117)                                                                                                                                                                                                      |
| prepared receipt             | Connector: the signed receipt returned to the browser is verified against the pinned Connector key ([configuration-receipt.ts](../../packages/farm-protocol/src/configuration-receipt.ts) L164-194) and matched against the claimed context (L207-220) | Connector: the commit's authority digest is the **prepared receipt hash** ([configuration-frames.ts](../../packages/farm-protocol/src/configuration-frames.ts) L162-171); the receipt itself pins `target_sha256`, `device_id` and `bridge_instance_id` ([configuration-target.ts](../../packages/farm-protocol/src/configuration-target.ts) L344-348) |
| receipt registration         | —                                                                                                                                                                                                                                                      | server: `op.commit_sha256 === null` and `receipt.prior_receipt_sha256 !== op.commit_sha256` are refused, and the receipt must match `op.target_sha256` and `op.expected_revision` ([configuration-receipt-registration.ts](../../apps/farm/server/services/configuration-receipt-registration.ts) L186-196)                                            |

Two facts close the chain:

- **The commit frame carries no target.** Its authority digest is the prepared receipt hash, which the Connector signed over the immutable target. A tampered target digest therefore cannot change what the commit is authorized to do — it only trips the Connector's journal comparison ([configuration-frames.ts](../../packages/farm-protocol/src/configuration-frames.ts) L33-38; [engine.ts](../../packages/connector/src/provisioning/engine.ts) L1110-1117).
- **The browser cannot reach commit after a restore.** `commitKobraX` requires stage `prepared`, a confirmed checkbox and a non-null `preparedReceiptSha256` ([printer-setup-operation.ts](../../apps/farm/app/utils/printer-setup-operation.ts) L188-194); the restore sets the receipt fields to `null` and the stage to `awaiting-reconcile`/`recovery-required` ([printer-setup-session.ts](../../apps/farm/app/utils/printer-setup-session.ts) L125-128). Only a reconcile that returns a fresh prepared receipt re-enables it ([printer-setup-operation.ts](../../apps/farm/app/utils/printer-setup-operation.ts) L92-104).

## Browser corruption detection is not cryptographic authority

These are different things and must not be conflated in the roadmap slice:

- A **second client-stored digest** detects that a browser storage entry was edited. It grants nothing: the client-stored value is an input to a comparison, never a key. It also cannot be checked against the secret-bearing target hash, because the secret-bearing target no longer exists anywhere the browser can read.
- A **hash of sanitized data** can never equal a hash of secret-bearing data, since the canonicalized content differs (check A1). No amount of local storage rewriting changes that.
- The **cryptographic authority** is the set of digests and signatures the browser cannot produce: the server's pinned prepare digest, the Connector's journaled prepare digest, and the Connector's Ed25519-signed prepared receipt. Those are what actually decide whether a printer is configured.

The restore check is therefore type-only by necessity, not by omission: it validates the shape of the persisted entry ([printer-setup-session.ts](../../apps/farm/app/utils/printer-setup-session.ts) L102-114) because that is all the browser can validate. The existing restore test even stores a digest that does not match the production digest format (`'a'.repeat(64)`, [tests/node/e16-369.test.mjs](../../tests/node/e16-369.test.mjs) L380), which shows the field is carried, not checked.

## Findings

**F1 — The server's commit pin is not a target check (documentation gap, not a defect).** `admitOperation` pins `commit_sha256` from the client's claim for a `commit` and never compares it to the pinned prepare digest ([configuration-authority.ts](../../apps/farm/server/services/configuration-authority.ts) L132-135), whereas `status`/`cancel` do compare (L129). This is deliberate and already pinned by a test ("admits only the first pinned commit hash", [tests/unit/api-configuration-authority-boundaries.test.ts](../../tests/unit/api-configuration-authority-boundaries.test.ts) L585-608): the commit's authority digest is the prepared receipt hash, and the Connector independently compares both the journaled target digest and its own signed prepared receipt hash before any write. The asymmetry must still be recorded: the target↔commit binding lives in the Connector's signed receipt, **not** in the server's commit pin. Anyone reading `pinCommit` as a target check would be wrong.

**F2 — A restored operation is reconcile-only, and may be unrecoverable (product-visible limit).** Because the restore clears the receipt fields and the stage, the restored flow is: reconcile → the Connector's durable state → commit only if a fresh prepared receipt comes back. If the Connector has no durable record for that operation id (reinstall, wiped state), the status answers `no-durable-record` ([engine.ts](../../packages/connector/src/provisioning/engine.ts) L1575) and the operation cannot be recovered; the operator must prepare again. This is the honest boundary of the restored flow and it is a product decision, not a code defect.

**F3 — The restored digest is neither validated nor re-derivable (no action needed for safety).** The restore accepts the persisted digest on a type check only. Adding validation would only reject entries the server would deny anyway; it would not add authority. The correct description of the field is "the digest the browser must repeat to the server", not "an integrity check of the restored target".

**F4 — The server side of the fail-closed rule is covered; the restored path is not.** The server already refuses a `prepare`/`status`/`cancel` for a target other than the prepared one ("refuses %s for a target other than the prepared one", [tests/unit/api-configuration-authority-boundaries.test.ts](../../tests/unit/api-configuration-authority-boundaries.test.ts) L560-569), refuses any action under a foreign revision (L539-558) and signs nothing when the ledger no longer matches the challenge (L613-629). The Connector's `identity-conflict` refusals are covered for other backends' flows ([tests/unit/creality-onboarding.test.ts](../../tests/unit/creality-onboarding.test.ts) L335, [tests/unit/bambu-onboarding.test.ts](../../tests/unit/bambu-onboarding.test.ts) L560). What nothing pins is the **restored** operation: that a restored operation whose persisted digest was edited is refused by the Connector, and that a restored operation is not committable before a reconcile returns a receipt.

## Limitations

- Read-only source analysis plus the out-of-tree diagnostic above. No server, database, browser, printer or hardware was exercised, and no integration, e2e or acceptance suite was run.
- The diagnostic covered the Kobra-X native backend shape (the backend whose restore path strips a client certificate). The other backends strip credentials instead (Anycubic username/password, Moonraker key or password, Bambu access code) and use the same sanitized-content-plus-full-digest structure, so the reasoning transfers; the runtime checks were not repeated per backend.
- The diagnostic used a fake trusted-authority adapter and a fake storage/live registry, exactly as the task's "in-memory fake-adapter" allowance describes. It proves the _comparisons_, not the surrounding production adapters (Postgres store, signalling registry), which were not started.
- The roadmap slice's own wording remains open on one point this document does not settle: whether the restored operation should be able to commit at all (see below).

## Recommended next step

**Retain the existing fail-closed flow.** It is correct as it stands: no source change to the restore, reconcile or commit path is justified by this analysis, and no bounded defect fix is demonstrated. The smallest verified next step is documentation plus two regression tests:

1. Amend [next-printer-onboarding-slice.md](../roadmap/next-printer-onboarding-slice.md) so its "contract decision" is no longer open: the answer is that the restored digest is not authoritative, so neither a second client-stored digest nor a re-hash of the persisted target is the right instrument. Keep the option analysis in this document.
2. Add the two regression tests named in F4, each with a literal acceptance: (a) a restored operation whose persisted digest was edited is refused by the Connector with `identity-conflict` (the server half already exists at [tests/unit/api-configuration-authority-boundaries.test.ts](../../tests/unit/api-configuration-authority-boundaries.test.ts) L560-569); (b) a restored operation is not committable until a reconcile returns a Connector-signed prepared receipt (`preparedReceiptSha256` null → commit unavailable).

## Owner decision

One decision is genuinely the owner's, and this task does not take it:

- **Should a restored pending operation be committable without a new prepare?** Today the answer is no, by construction (F2): the restored flow can only reconcile, and it is lost if the Connector no longer holds the operation. If the product wants a restored operation to be committable, that needs a new signed-receipt path (the Connector must re-issue the prepared receipt, or the commit must accept a receipt recovered from the Connector's durable state). That is a design change to the prepared-panel restoration, not a digest change, and it is out of scope here.
- Everything else in this document is source-verified and needs no product decision.
