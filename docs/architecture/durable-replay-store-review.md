# Durable browser replay attempt store review

Verdict: **NOT QUALIFIED.** Commit-before-handoff semantics hold: the store reports success only after the IndexedDB transaction completes. One blocking defect remains. A late change to the caller's context object can attach evidence or a receipt to another principal's hold, and can return another principal's records. Two fail-closed liveness defects also block activation. The store remains inactive, and this review grants no send, retry or release authority.

Reviewed base: `2c9c467e`. Subject: `apps/farm/app/utils/replay-attempt-store.ts`, introduced in `24696094`, and its tests in `tests/unit/replay-attempt-store.test.ts`. Contracts: the exact7faf approval in [the recovery design](replay-attempt-recovery-design.md), especially "Persist the identity before transport handoff" and "Bound retention without converting absence into success". The wire schemas come from `packages/farm-protocol/src/replay-recovery.ts`, which is reviewed in [the wire foundation review](recovery-wire-foundation-review.md).

## Inactive status

A bounded search of `apps`, `packages` and `tests` found no production importer of the store or its four exported functions. The only consumer is its unit test. `ReplayAttemptRecovery.vue` imports only protocol types and has no importer. Nothing calls the store before handoff, and the required `beforeCommandHandoff` adapter does not exist. Gortex navigation was unavailable because the daemon had not bound this worktree. The search therefore used exact-symbol `grep` limited to those three directories.

## Requirement trace

| Requirement                                                          | Observed behavior                                                                                                                                                                                                                                                                                                                                                                  | Result                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Ready only after commit, not request success                         | `transact` resolves only from `tx.oncomplete`. `onabort` and `onerror` reject. Exceptions in `update` call `tx.abort()`, which rolls back any `delete`, `add` or `put` already issued. Request `onsuccess` never resolves the caller. The transaction requests `durability: 'strict'`.                                                                                             | Pass                   |
| No volatile fallback                                                 | No module map or memory cache exists. An open error, `onblocked`, a missing `indexedDB` global, a synchronous `transaction()` throw, an abort, quota abort or forced close all reject. `loadReplayAttempts` maps every failure to `{ status: 'unavailable' }`. Writes propagate the rejection.                                                                                     | Pass, see limitations  |
| Corrupt or incompatible storage fails closed                         | Every row is parsed with strict schemas, a binding check and a 4 KiB canonical cap. One invalid row, more than 1,000 rows, or a different context for the same account, origin and browser makes the whole operation fail.                                                                                                                                                         | Pass                   |
| Unresolved attempts are never evicted                                | `resolvedAt` returns `null` without a receipt for an original `outcome-unknown` attempt, for `outcome-unknown` evidence, and for missing evidence. Only rows with terminal `not-sent`/`applied` evidence or a receipt expire after 600,000 ms. At 1,000 rows, persistence refuses instead of evicting.                                                                             | Pass                   |
| Account, browser, origin, attempt, digest and context immutable      | `persistReplayAttempt` refuses a differing record for an existing `cmd_id`. Evidence and receipts are write-once, so identical content is accepted and different content refused. Puts reuse the stored `prepared` value. The row schema binds `prepared.attempt` to `prepared.context`, and the receipt attempt must equal the prepared attempt, including `command_wire_sha256`. | Pass for stored values |
| Original unknown separate from evidence and receipt                  | `originalOutcome` lives only in `prepared` and has no update path. Evidence and receipt are separate fields. A receipt requires committed `outcome-unknown` evidence with a finish time no later than `inspected_at`.                                                                                                                                                              | Pass                   |
| No local checkbox release, resend handle, raw capability or raw wire | The schemas are strict. Only `command_wire_sha256` is stored, never wire bytes. The store has no send callback and no capability or role field. An extra `wire` field is rejected. Release requires a full receipt object. The store cannot verify where that receipt came from, so the caller must supply only a correlated, authenticated Connector reply.                       | Pass, caller-dependent |
| Foreign receipts and late identity changes cannot modify a hold      | A receipt or evidence for a different attempt, digest, account, printer or epoch is refused when supplied directly. A **late mutation of the caller's context object** bypasses the partition. See finding 1.                                                                                                                                                                      | **Fail**               |

## Findings

### 1. Late context mutation crosses the principal partition (blocking)

`transact` parses `contextInput` into a snapshot synchronously and runs the epoch guard against that snapshot. Each update closure still matches rows against the caller's original object. `recordReplayEvidence` also uses the raw `attempt` argument. `open()` awaits before the read, so a caller that mutates the same object after the call starts, for example a reactive session object during an account switch, gets this result:

- The guard approves the original principal, then `recordReplayEvidence` or `recordReplayInspection` writes evidence or a receipt onto another account's row. That row remains internally valid because its own attempt and context agree.
- `loadReplayAttempts` passes the guard for the original principal, then returns the other account's records.

Reproduced with the controlled transaction boundary: a direct call with the foreign attempt is rejected, the same call followed by `account_id` mutation is committed, and the original principal's row is unchanged. An earlier scratch run in this lane observed the same receipt case. Required fix: pass the parsed context into `update`, parse `attempt`, and match only against parsed snapshots.

### 2. Evidence cannot advance from an in-progress unknown (blocking for activation, fail-closed)

`ReplayOutcomeEvidence` allows `outcome-unknown` with `finished_at: null` for journal rows normalized from claimed or write-started states. Evidence is write-once. After the store records that read, it refuses a later `outcome-unknown` with a finish time and a later `applied` result. A receipt needs a non-null finish time, so the store also refuses every receipt. The hold can never resolve or expire. Reproduced with the controlled boundary. This is safe because the hold stays blocked, but the design's normal release path cannot run for it. The contract owner must decide whether to accept only the null-to-finished transition, or whether a browser should never persist non-final evidence.

### 3. One retained row locks its principal's other contexts (fail-closed)

The guard refuses every operation when any row for the same account, origin and browser has a different context, including epoch, key, farm, agent, assignment or printer. That includes resolved rows past retention. Expiry runs only inside a successful `persistReplayAttempt`, and that call fails under the new context. A new epoch or another printer selection therefore stays `unavailable` until a caller writes again under the stale context. Reproduced with the controlled boundary. This matches "stale epochs or changed selection fail closed", but it turns resolved history into a permanent lock. Activation needs an owner decision on whether resolved rows count for the guard.

### Notes

- `originalOutcome` is caller-chosen at preparation time and accepts `applied` or `not-sent`. Under commit-before-handoff, only `pending` is meaningful. Such rows stay unresolved without evidence, so they are not evicted. Restricting the value to `pending` would match the design more closely.
- Stored evidence may contradict `originalOutcome`, for example `not-sent` after an original `applied`. The store does not verify evidence provenance.
- The store key is `cmd_id`, not the full attempt identity, and the design's display index by farm and library item is absent. A differing record for the same `cmd_id` is refused, so the narrower key does not weaken immutability.
- Retention expiry uses the caller's `now`. A forward clock removes resolved rows early. It never removes unresolved rows.

## Real IndexedDB lifecycle compared with the fake adapter

Real lifecycle: open `open3dfarmmanager-replay-attempts` v1 → create `attempts` (keyPath `prepared.attempt.cmd_id`) on first upgrade → `readwrite` transaction with `strict` durability → `getAll(undefined, 1001)` → all deletes, adds and puts are issued synchronously inside `onsuccess` → auto-commit → `complete` → close. Abort sources include an `update` throw, a request `ConstraintError`, a commit-time `QuotaExceededError`, and forced connection close from site-data clearing or eviction. All reject. `onversionchange` closes the connection; an in-flight transaction still settles. A higher on-disk version raises `VersionError` on open and rejects.

The test fake in `tests/unit/replay-attempt-store.test.ts` correctly models the commit boundary: the draft becomes visible only after `onsuccess` returns without abort. It does not model:

- `onupgradeneeded`, `onblocked`, an open `onerror`, `onversionchange`, `VersionError` or a missing object store. It makes storage unavailable by throwing synchronously from `open`.
- Request-level errors, `tx.onerror`, `ConstraintError` on a duplicate `add`, `QuotaExceededError` at commit, or forced close. Quota refusal is therefore traced, not tested.
- Transaction mode, the `durability` option, or the `getAll` count. Its `put` replaces only existing keys.
- Separate connections or concurrent transactions. "Survives a store reload" creates a second store object over the same in-memory array. It is not a browser restart and proves nothing about durability.

## Limitations

- Fake-adapter tests prove ordering and fail-closed logic only. This review makes **no durability claim** about any browser engine. `durability: 'strict'` is a hint. An engine that ignores it reports `complete` under its default flush policy.
- Some private or ephemeral browsing modes keep IndexedDB in memory. The store reports a commit that will not survive a browser restart and cannot detect this. That is a browser-level volatile store outside this code's control.
- The store does not request persistent storage. Best-effort eviction under storage pressure, user clearing of site data, or a different profile or device leaves an empty store that is indistinguishable from first use. As the design states, there is **no erasure or cross-device guarantee**.
- Same-origin script can read and edit these rows directly. Stored rows are correlation evidence, never authority. The caller must still verify the authenticated session and Connector reply.
- No browser, Playwright, journey, e2e, integration or acceptance suite ran, per repository policy. The production handoff caller, recovery handler and Connector journal endpoints do not exist, so the end-to-end ordering of persistence before `pending` handoff is unverified.

## Verification evidence

- `npx vitest run tests/unit/replay-attempt-store.test.ts`: 1 file, 5 tests passed. Assertions and source unchanged.
- An untracked scratch Vitest file outside the repository reused the test's controlled transaction fake. It passed 6 cases: findings 1–3, the late `originalOutcome` note, unchanged rows after direct foreign or late-epoch receipts, and retention of unresolved rows. It was not committed.
- No product source, test or assertion was modified by this review.
