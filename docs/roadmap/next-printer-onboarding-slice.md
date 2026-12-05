# Next printer onboarding slice: restored pending operation

Status: bounded next unit for [#1132](https://github.com/bloodf/Open3DFarmManager/issues/1132), derived from [`onboarding-integration.md`](./onboarding-integration.md). This is a source reading, not an acceptance claim. No test was run against hardware, services, or a browser.

## Current caller and boundary

The reload path is `refreshKobraContext` in [`printer-setup-context.ts`](../../apps/farm/app/utils/printer-setup-context.ts) (around lines 218-240). After the browser key scope loads, it calls `restorePersistedOperation(farmId, agentId, keyId)` only when `preserveUnresolvedOp` is true and an agent and key are selected. `restorePersistedOperation` in [`printer-setup-session.ts`](../../apps/farm/app/utils/printer-setup-session.ts) (lines 79-130) reads `sessionStorage` under `openfarm:kobra-x-pending-op` and accepts the record only when account, farm, agent, key and operation id match and `targetSha256` and `expectedRevision` have the right types.

What the restore does not do:

- It does not recompute the digest of the restored `target` and compare it with `targetSha256`. The check is type-only.
- It does not restore a prepared review. `persistPendingOperation` (same file, lines 29-70) stores any stage other than `recovery-required` as `awaiting-reconcile`. A reload during `prepared` therefore comes back as "awaiting reconcile", with `preparedReceipt` set to `null`. The commit gate in `commitKobraX` requires `preparedReceiptSha256`, so the commit stays disabled until reconciliation. This is the safe direction, but the reviewed identity panel is lost.

Authority for the digest and revision binding is the server in [`configuration-authority.ts`](../../apps/farm/server/services/configuration-authority.ts), per the roadmap. This slice did not re-read that file, so the server check is assumed, not verified here.

## Evidence

- Existing test: `existing KobraLink assignments and pending bridge operations still load unchanged` in [`tests/node/e16-369.test.mjs`](../../tests/node/e16-369.test.mjs). It persists with `awaiting-reconcile`, restores, and asserts stage, revision and target backend. It has no case for a tampered `target` versus `targetSha256`, and no case for a `prepared` persist.
- No other unit test found for `openfarm:kobra-x-pending-op` (searched `tests/` for the key and for `restorePersistedOperation`). The matches in `tests/e2e` and `tests/journey` are browser suites and are out of scope for this slice.

## Next unit and blocking prerequisite

The obvious fix, re-hashing the restored target and comparing it with `targetSha256`, is blocked. Reading the sources shows the stored target is not the hashed target:

- `targetSha256` is computed in [`impressoras.vue`](../../apps/farm/app/pages/impressoras.vue) with `configurationTargetHash` ([`configuration-target.ts`](../../packages/farm-protocol/src/configuration-target.ts) lines 378-383). It hashes the full parsed `ConfigurationTarget` through `wireProjection` (lines 359-371), which keeps every defined field.
- `persistPendingOperation` removes credentials before storing the target: `withoutAnycubicCredentials`, `withoutMoonrakerKey`, `withoutBambuAccessCode`, and `sanitizeTargetForClientStorage` (which drops the Kobra client certificate). See [`printer-setup-session.ts`](../../apps/farm/app/utils/printer-setup-session.ts) lines 29-70 and [`kobra-client-cert-ui.ts`](../../apps/farm/app/utils/kobra-client-cert-ui.ts) lines 225-231.

So for those backends a digest recomputed from the restored target would differ from the stored one, even for an untampered record. A digest check added in `restorePersistedOperation` would silently drop valid restored operations. This slice does not change that code.

Bounded next unit, pending one contract decision:

1. Decide how restore proves integrity without the secrets. Option A: persist a second digest of the sanitized target at persist time and check it on restore. This is a new persisted field and touches only `printer-setup-session.ts` plus its test. Option B: keep the current type-only check and rely on the server binding in `configuration-authority.ts`, documenting that the browser does not verify restored targets.
2. Whichever is chosen, owner test: a new exact-file test (for example `tests/node/printer-setup-restore-digest.test.mjs`) rather than editing the shared `tests/node/e16-369.test.mjs`.
3. Literal mock acceptance for Option A: persist a valid sanitized target with its digest, restore, and expect the operation set at stage `awaiting-reconcile`. Change one non-secret field (for example the host) and expect no operation. Change a stripped secret only and expect the operation still restored, since the sanitized digest excludes it by design.
4. Do not change the persisted stage mapping for `prepared` in this unit. Restoring a reviewed-prepared panel is a product decision.

Minimal contract: a restored operation is identified by `(accountId, farmId, agentId, keyId, operationId)` plus the sanitized-target digest from option A. No secret is stored or hashed in the browser.

Safety preserved: no printer LAN probe; discovery does not authorize; the browser does not command the printer; reconcile stays the only path to confirmation.

## Open contract questions (not resolved here)

- Option A vs Option B for restore integrity (above). This is the blocker for the implementation unit.
- Whether a reload during `prepared` should show the reviewed target again. This needs a product decision.
- Whether `configuration-authority.ts` rejects a digest mismatch on commit. Not re-read in this slice; the claim is assumed, not verified.

## Checks for the implementation unit

Exact-file unit evidence for the changed test file, the owned formatter on changed files, and `git diff --check`. Lint, typecheck and build run as separate gates. No e2e, journey, Postgres, Go, RTSP, or whole-suite runs.
