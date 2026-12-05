# Replay store fixes cross-family review

Verdict: **PASS for the two fix commits only.** Both corrected units satisfy the accepted review findings and the approved correction disposition. This is a bounded source review of the two fix diffs and their literal assertions. It does **not** certify the store, qualify browser durability, activate the store, authorize publication, or grant any send, retry or hold-release authority. The [original review](durable-replay-store-review.md), the [counterexample confirmation](replay-store-counterexample-confirmation.md) and the [author-side closure](replay-store-correction-closure.md) remain unchanged; this review edits no source, test or assertion.

## Scope and reviewed revisions

| Item                                      | Value                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| Accepted review                           | `87ec0645a9b65069430533d4bb9916971accd7c5`                                                  |
| Approved correction disposition           | Native ask-1, branch `orq/tpjl65/ask-1`, status `answered`                                  |
| Fix 1, input snapshots                    | `a614a5f971878411d447322355d60f85c3e2a373`                                                  |
| Fix 2, evidence monotonicity and liveness | `31804e8d8bdbb1cc473c82836c0692072305c618`                                                  |
| Inspected HEAD                            | `f64e8d19cf72a4bc8c34deb19c54a5216ce2f277`                                                  |
| Fixed store blob                          | `0b7148a9f7df3b74ddaea37e770c237f66df0c07`                                                  |
| Fixed store SHA-256                       | `2dab061ebe8dac86b1ae981ede4ac07765e5ff984cca45582a2ed4d92ed51de9`                          |
| Original store test blob                  | `3385bb29860461395ae01f7bb0ca2200e62312a4`, unchanged                                       |
| New regression files                      | `replay-attempt-store-snapshot-boundaries.test.ts`, `replay-attempt-store-liveness.test.ts` |

Each fix commit touches exactly two paths: the store source and one new test file. No configuration, dependency, capability, key, protection or lease file appears in either diff. The original store test is byte-identical to its introduction, so no existing assertion was weakened or removed.

The approved disposition reads, literally: "Approve both liveness corrections within exact7faf, with monotonic evidence updates and unresolved-only context blocking." The recorded question text in the native ask record is stored truncated, so this review relies on the recorded outcome plus the constraints the author-side closure attributes to it: immutable original outcomes, terminal freezing, exact authorized inspection receipts, and no send or retry authority.

## Method and navigation gap

Graph navigation was unavailable: `codegraph status --json` reports `initialized: false` and `lastIndexed: null` for this checkout. No index was created, synced or copied, and no second index writer was started. Navigation therefore used bounded exact-file reads of the store, the controller, the protocol schema file and the three replay test files, plus exact-symbol `grep` limited to `apps`, `packages` and `tests`. Graph retrieval is not runtime proof in any case.

The author-side closure owns runtime counterexample execution. This review did not duplicate it and did not re-run the retained probe.

## 1. Source boundary — snapshots precede every storage await

Fix 1 changes `transact` to parse the context before `open()` is awaited, to re-parse the caller's context inside `request.onsuccess` and abort on any difference, and to hand the captured context to the update closure as a third parameter. Every selector now reads a parsed snapshot.

| Entry point              | Snapshot taken before the first await                                                        | Selector actually used                                       |
| ------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `persistReplayAttempt`   | `ReplayAttempt.parse(input)`, then `parseRow` of the new row; `now` is a primitive           | Captured `prepared` only; never the caller's object          |
| `loadReplayAttempts`     | `ReplayContext.parse` before `open()`                                                        | Third parameter `capturedContext`                            |
| `recordReplayEvidence`   | `ReplayAttemptRef.parse(attempt)` and `ReplayOutcomeEvidence.parse(input)` before `transact` | `capturedAttempt`, `capturedContext` and captured `evidence` |
| `recordReplayInspection` | `ReplayInspectionReceipt.parse(input)` before `transact`                                     | `receipt.attempt` and `capturedContext`                      |

Three properties make this airtight. The context re-check and the whole update body are synchronous, so no await separates the re-check from the writes. `persistReplayAttempt` passes the store's own parsed copy rather than the caller's object, so its re-check is trivially satisfied and its selectors cannot be redirected. Every parsed value is a fresh object, so a later caller mutation cannot reach a stored row or a returned record.

The new boundary file pauses at both the database-open and the row-read boundary, mutates the same caller objects in place, and asserts the outcome. Retargeting is refused at both boundaries, the foreign row keeps `evidence: null` and `receipt: null`, and a direct foreign request still rejects. Nested `prepared` inputs and receipts are covered separately. This closes finding 1 at the source level, not merely in the happy path.

## 2. Monotonic evidence — one unfinished-to-finished transition

Fix 2 replaces the blanket write-once evidence check with a narrow exception. From `previous` evidence, a differing write is accepted only when all four hold: `previous.outcome === 'outcome-unknown'`, `previous.finished_at === null`, `evidence.finished_at !== null`, and `previous.claimed_at === evidence.claimed_at`.

| Transition                                        | Result                                 |
| ------------------------------------------------- | -------------------------------------- |
| No evidence to any evidence                       | Accepted, unchanged from baseline      |
| Identical repeat, including an unfinished repeat  | Accepted, `same()` short-circuits      |
| Unfinished unknown to finished, same `claimed_at` | Accepted, the single permitted advance |
| Unfinished unknown with a changed `claimed_at`    | Rejected                               |
| Any finished evidence to a differing evidence     | Rejected, terminal freeze              |
| Finished evidence back to unfinished              | Rejected, terminal freeze              |
| Finished evidence to a different outcome          | Rejected, terminal freeze              |

The protocol schema independently enforces `finished_at >= claimed_at`, so a backwards finish time is refused at parse before the store's own rule is reached. The freeze test asserts `db.snapshot()` is unchanged after every rejection, which demonstrates that a conflicting write rolls back atomically rather than partially applying. The commit-boundary test asserts that an aborted transaction retains the prior evidence and that a later commit publishes the new evidence.

`originalOutcome` is untouched. Evidence lives in its own field and has no path to `prepared`, and `persistReplayAttempt` still refuses a differing `prepared` for an existing `cmd_id`. Read evidence therefore cannot release a hold: `resolvedAt` returns `null` for both an original `outcome-unknown` and an original `pending`, regardless of evidence, until a receipt exists. The liveness file asserts this for both terminal outcomes crossed with both original outcomes, including that the row survives a far-future write.

## 3. Unresolved-only blocking, exact-context reads, ten-minute retention

Fix 2 restricts the partition guard to unresolved rows and extracts `samePartition` over `account_id`, `origin` and `browser_thumbprint`, the same three fields the baseline guard used. A resolved row in the same partition with a different context no longer blocks. An unresolved mismatched row still blocks.

`loadReplayAttempts` filters on full context equality, so retained resolved history stays readable only in its exact context. Retention remains `600_000` ms from `resolvedAt`. The boundary is asserted exactly: at `600_029` the resolved row remains, at `600_030` a write prunes it.

Two ordering changes in `persistReplayAttempt` are the substantive part of this fix and both are correct.

- Expiry now runs before the idempotent early return, so an identical repeat no longer skips pruning. The baseline returned first, which the confirmation recorded as a defect.
- The early return now sits after the delete loop, so an expired idempotent write prunes its historical row without recreating it. Re-adding would have produced a fresh unresolved row that both resurrects a resolved hold and guards the context indefinitely.

Expiry is now limited to the writing principal's own partition. Previously a write under one principal could delete another principal's expired resolved rows. Narrowing that is a privacy improvement and cannot delete an unresolved row in any partition, because deletion still requires `resolvedAt !== null`.

## 4. Invariants preserved by both fixes

| Invariant                                 | Evidence                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ready only after commit                   | `tx.oncomplete` resolves; `onabort` and `onerror` reject; `request.onsuccess` never resolves; `tx.abort()` on any throw. Unchanged by both diffs. |
| No volatile fallback                      | No module map or memory cache. Blocked open fails closed and closes a later abandoned connection.                                                 |
| 4 KiB row cap                             | `parseRow` still applies the byte cap on every read and on every evidence, receipt and persist write.                                             |
| Capacity refuses instead of evicting      | `count >= 1000` throws after pruning; the test seeds 1,000 unresolved rows and asserts the rejection leaves all 1,000 intact.                     |
| Unresolved rows are never evicted         | Deletion requires `resolvedAt !== null`; both original `pending` and original `outcome-unknown` stay unresolved without a receipt.                |
| Receipt binding                           | Row schema still requires an equal attempt, `outcome-unknown` evidence, a non-null finish time and `inspected_at >= finished_at`.                 |
| Receipt literals                          | Protocol requires `original_outcome: 'outcome-unknown'` and `hold: 'released'`; receipts remain write-once.                                       |
| No send, retry or capability in the store | The store exports four functions, holds no callback, stores no wire bytes and has no role or capability field.                                    |

## 5. Controller caller check

The controller does not treat absence or read evidence as permission.

- `committedRelease` requires a stored receipt with `hold === 'released'`, `original_outcome === 'outcome-unknown'` and an attempt equal to the requested one. A missing row, a receipt-less row and an `applied` evidence row all yield `false`.
- `findAttempt` maps a non-`available` load to `storage-unavailable` and a missing row to `not-found`. Both become refusals. An `unavailable` load is never read as "no attempt exists".
- `inspect` refuses `not-inspectable` when a receipt exists, when the original outcome is `not-sent` or `applied`, or when evidence is not `outcome-unknown`.
- The controller freezes its own context on construction, so it never hands a mutable caller object to the store.
- The epoch is rechecked after the attempt lookup, after the evidence commit, after the inspection commit and after the release reread, so a late committed result cannot become a current success.
- `unsupportedRecoveryTransport.send` throws, `sent` is capped without resend, and `cancel` infers no outcome. There is no retry path.
- The controller imports the store with `import type` only, so no runtime import exists. There is no production caller and no store mount. This review makes no remount claim.

## 6. Status of the original three findings

| Finding                                                  | Status after the two fixes                                                                                              |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1. Late context mutation crosses the principal partition | **Closed.** Snapshots precede every await, selectors use captured values, and the context is rechecked inside the read. |
| 2. In-progress unknown evidence cannot advance           | **Closed.** Exactly one unfinished-to-finished transition with the same `claimed_at`; every finished outcome freezes.   |
| 3. One retained row locks its principal's other contexts | **Closed.** Only unresolved mismatched rows guard; resolved history stays in its exact context and prunes on writes.    |

## 7. Follow-ups below high severity, outside the accepted fix scope

None of these is a defect in the two fix diffs, and none blocks this verdict. All are fail-closed or caller-dependent.

1. `resolvedAt` returns a non-null value for an original `not-sent` or `applied` row carrying terminal non-unknown evidence. Such a row stops guarding a new context. The `resolvedAt` semantics are unchanged from baseline; the new guard's dependence on them makes the case reachable. `originalOutcome` is caller-chosen and immutable, the store has no production caller, and the original review already recorded the caller-chosen `originalOutcome` as a note. Restricting the value to `pending` remains an owner decision.
2. Unfinished unknown evidence may now advance to `applied` or `not-sent`. Because a receipt requires `outcome-unknown` evidence, a row that takes that branch can never obtain a receipt, so it stays unresolved and keeps guarding. This is a liveness dead end, not a safety defect, and it is strictly better than baseline, which permitted no forward transition at all.
3. Pruning is now confined to the writing principal's partition, so total rows can grow across partitions and the 1,000-row refusal can be reached sooner. The refusal is fail-closed and unresolved rows are never evicted.
4. `samePartition` excludes `key_id`, `farm_id`, `agent_id`, `assignment_id`, `printer_key` and `epoch`, matching the baseline guard. An unresolved row under a rotated key or a changed selection still blocks the new context. This is the intended fail-closed behaviour, not a regression.
5. The row schema does not bind `receipt.original_outcome` to `prepared.originalOutcome`. The store cannot verify receipt provenance, so the caller must still supply only a correlated, authenticated Connector reply. This is pre-existing and caller-dependent.

## Limitations

- The retained baseline and fixed probe output was **not available** in this environment, so its literal tables were not independently re-read here. This review relies on the committed literal tables in the confirmation and closure documents, plus independent inspection of the two diffs, the current source and the literal existing and new assertions. The probe was not re-executed, because the author-side closure owns it.
- No browser durability claim. The controlled adapters model the commit boundary only. They do not prove crash or restart survival, disk flush, quota or eviction behaviour, upgrade or version races, or browser lifecycle handling. `durability: 'strict'` remains a hint. There is still no erasure or cross-device guarantee.
- No store certification, activation, publication, send, retry or hold-release authority is granted or implied.
- No browser, Playwright, journey, e2e, integration, security-integration or acceptance suite ran. No hardware, physical command, service, VM or simulator was used.
- Lint, typecheck and build were not run; they remain separate native-gate responsibilities.
- The unchanged original store test and unrelated contract suites were not replayed.

## Verification evidence

- `npx vitest run tests/unit/replay-attempt-store-snapshot-boundaries.test.ts tests/unit/replay-attempt-store-liveness.test.ts`: the runner reported exactly those two files, `Test Files 2 passed (2)`, `Tests 18 passed (18)`, exit code 0, with existing root dependencies and no install.
- The two exact regression files are the only test files added by the two fix commits. They were selected by explicit path; no directory, whole suite, related-run or name-only filter was used.
- Documentation formatting and `git diff --check` were applied to the owned document only.
- No product source, test or assertion was modified by this review.

## Resources

Baseline recorded a clean checkout at the inspected HEAD, 166 GiB available, and the pre-existing worktree set untouched. No dependency was installed, and no worktree, container, image, volume, network, service or simulator was created. The only task-owned resource was a temporary dependency symlink in the checkout, which is git-ignored, was removed after verification and was never staged. A bounded external temporary directory under the task's own area holds this review's scratch space and remains outside the repository.
