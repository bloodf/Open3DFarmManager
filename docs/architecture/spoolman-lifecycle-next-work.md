# Remaining Spoolman lifecycle work

No ready independent implementation unit was established by this inspection.
This is a bounded source review, not a claim that the lifecycle has no defects.
No implementation, service, permission, or inventory visibility changed.

## Inspected revisions and open work

The inspected checkout is `01cba46f2d7737cb7c11dd86de3a0677e96dd3e5`.
The open PR list contained one product draft,
[PR 1187](https://github.com/bloodf/Open3DFarmManager/pull/1187), at
`ed9091a221db8c72d811ea5de175450bbcb9c734`; the other open PRs were dependency
updates. The draft reported zero passed and zero pending checks, so its presence
does not establish validation or merge readiness.

The draft's source was inspected locally at that exact head. Its provider,
settings store, and Connector API-query implementation are identical to the
inspected checkout. Its changes against local `main` include safer spool
selection, provider qualification, and the read-picker design. These are existing
work, not new lifecycle units. The PR body's tool response was an opaque,
unrecoverable compression marker. Therefore this report verifies the source
overlap and title-level scope, but does not certify every statement in its body.

## Reachable paths and disposition

| Area                                     | Actual caller evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Disposition                                                                                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Configuration and connection             | [`spoolman.vue` submits through `configureSpoolmanOnConnectors`](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/apps/farm/app/pages/spoolman.vue#L166). [The onboarding function](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/apps/farm/app/utils/spoolman-onboarding.ts#L150) prepares and commits through config-v1, closes each session, and reports only non-secret outcomes. [The provisioning engine](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/packages/connector/src/provisioning/engine.ts#L910) calls the Connector-side connection test. [The test](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/packages/connector/src/provisioning/spoolman.ts#L30) uses the configured origin, refuses redirects, bounds the body, and distinguishes authorization failure. | No additional missing behavior established. Uncertain commit recovery is outside this task.                                                                                  |
| Current service settings                 | [The farm-setting service](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/apps/farm/server/services/spoolman-farm-setting.ts#L96) authenticates and calls the settings store. [The store](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/apps/farm/server/storage/postgres-spoolman-settings.ts#L140) reads the effective service ID and preserves an applied setting after a failed test.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Existing service provenance work is not proposed again.                                                                                                                      |
| Bounded refresh and connection lifecycle | [`collect.ts`](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/packages/connector/src/runtime/collect.ts#L377) starts the provider and forwards its full observation before downstream use. [The provider](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/packages/connector/src/runtime/spoolman-provider.ts#L172) serializes refreshes, rejects invalidated generations, reconnects with bounded backoff, and aborts on close. [The reader](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/packages/connector/src/spoolman/bounded-read.ts#L9) rejects partial or oversized traversals.                                                                                                                                                                                                                                       | Provider qualification is existing work. Offset exhaustion still does not prove an atomic inventory snapshot. See [the inventory audit](spoolman-inventory-completeness.md). |
| Generic API adapters                     | [`agent.ts`](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/packages/connector/src/runtime/agent.ts#L817) installs the membership reader and updates it from collection callbacks. [The reader](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/packages/connector/src/runtime/api-query.ts#L30) checks farm, service, and freshness and returns presence only. [The signalling runtime](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/apps/farm/server/services/signalling-runtime.ts#L300) dispatches the explicit membership kind. [Physical registration](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/apps/farm/server/utils/integration-spool-physical.ts#L120) consumes prefetched evidence and rechecks it in the storage flow.                                           | This route does not authorize browser full-inventory reads. No separate reachable adapter defect established.                                                                |

The separate import adapter also has an actual bounded caller: [the import
pipeline](https://github.com/bloodf/Open3DFarmManager/blob/01cba46f2d7737cb7c11dd86de3a0677e96dd3e5/apps/farm/server/utils/spool-library-import/pipeline.ts#L77)
checks the exact origin allowlist before calling `readSpoolmanLibrary`. It is not
an arbitrary URL route or authority to extend the live lifecycle.

RFID visibility still needs the owner decision. The inactive
`inventory-read-session.ts` imports the pure read contract, but the bounded caller
search found no live consumer. Its implementation is already present, while
activation remains gated by [the current-read design](full-spoolman-read-picker.md).
Neither item supplies an independent ready unit. Historical remapping, export,
price or currency inference, and automatic uncertain recovery remain excluded.

## Validation and resources

Only this report changed. No tests, installs, builds, browser checks, network
service probes, or hardware commands ran. No executable test changed, so there
is no changed-file unit target. Lint, typecheck, and build were not run;
integration and final acceptance remain deferred under repository policy.

Gortex could not navigate the unbound worktree view. Bounded text searches and
source reads supplied the evidence without reconciliation or indexing. Disk,
Git status, and worktree baselines were recorded outside the repository. The
task created only that bounded local ledger, retained for the audit. No process,
simulator, container, image, volume, network, worktree, or build output was
created or removed. Final free space was approximately 195 GiB. Existing
resources remain untouched because this task does not own them.
