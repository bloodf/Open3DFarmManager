# Replay store correction closure

Verdict: **PASS for closure of original findings 1–3 only.** The store fixes satisfy the bounded correction policy. This does not qualify browser durability, activate the store, authorize publication or grant send, retry or hold-release authority. The [original review](durable-replay-store-review.md) and [counterexample confirmation](replay-store-counterexample-confirmation.md) remain unchanged historical evidence.

## Reviewed revisions and method

- Original review: `87ec0645a9b65069430533d4bb9916971accd7c5`.
- Retained confirmation baseline: `6bf41250817fee639b5cf795d3fc761a812db98e`; store introduced by `24696094e1a20a0052ac461b79c365b4b815df18`, blob `2805bcc2a874b10857c10f965cd05adde55b60f8`.
- Snapshot correction: `a614a5f971878411d447322355d60f85c3e2a373`.
- Evidence/liveness correction: `31804e8d8bdbb1cc473c82836c0692072305c618`.
- Inspected HEAD: `fd456ae33880bd208f4fbad75d26a2ee4f1f50cd`; fixed store blob `0b7148a9f7df3b74ddaea37e770c237f66df0c07`, SHA-256 `2dab061ebe8dac86b1ae981ede4ac07765e5ff984cca45582a2ed4d92ed51de9`.
- Original store test blob remains `3385bb29860461395ae01f7bb0ca2200e62312a4`, unchanged since introduction. Existing and new assertions were inspected; this closure edits no source, tests or assertions.

The retained production-function probe was rerun unchanged against the fixed store, using its original controlled adapter extracted from the unchanged test. The retained baseline reports `6 passed (6)`: its assertions expect the bugs. The fixed rerun reports `5 failed | 1 passed (6)`, exit 1. That is a counterexample comparison, not a passing regression suite. The two exact new regression files separately report `2 passed (2)` and `18 passed (18)`, exit 0.

Navigation used bounded text searches because Gortex reported that this linked worktree had no bound view. No index was created or reconciled.

The native ask-1 disposition approved monotonic evidence updates and unresolved-only context blocking within the existing recovery authority. It required immutable original outcomes, terminal freezing, exact authorized inspection receipts and no send or retry authority. The findings below apply that disposition without broadening it.

## 1. Late mutation across partitions — closed

In [the actual store](../../apps/farm/app/utils/replay-attempt-store.ts), `ReplayContext.parse` runs before `open()` is awaited. Every transaction rechecks the live context against that captured value and aborts on a mismatch. Updates and returned-row filters use the captured context. Evidence, attempt selectors, nested prepared attempts and receipts are parsed before their first storage await; later input changes cannot redirect them to another partition.

Literal retained baseline versus fixed results:

| Case                                   | Baseline actual                              | Fixed actual                                                                    |
| -------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------- |
| Late evidence context/attempt mutation | `{"status":"resolved"}`; B receives evidence | `{"status":"rejected","error":"Replay attempt storage unavailable or invalid"}` |
| Late inspection context mutation       | `{"status":"resolved"}`; B receives receipt  | `{"status":"rejected","error":"Replay attempt storage unavailable or invalid"}` |
| Late load context mutation             | `{"status":"available"}` with B records      | `{"status":"unavailable"}`                                                      |
| Late load into stale B context         | B records returned                           | `{"status":"unavailable"}`                                                      |

[Snapshot boundary assertions](../../tests/unit/replay-attempt-store-snapshot-boundaries.test.ts) pause both database opening and row reading. They verify rejected retargeting, unchanged foreign rows, captured evidence/attempt selectors, nested prepared inputs and receipts. Direct foreign requests still fail. The former cross-principal path no longer reproduces.

## 2. In-progress evidence cannot finish — closed

The correction disposition permits absent evidence to become valid evidence, identical repeats, and exactly one unfinished-unknown to finished transition with the same `claimed_at`. The protocol schema requires `finished_at >= claimed_at`; row lookup requires exact attempt, digest and context. Every finished outcome freezes. Changed claim times, backwards times, terminal conflicts and regressions reject atomically.

The unchanged probe records these literal differences:

| Operation after unknown with null finish   | Baseline actual                                                                 | Fixed actual            |
| ------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------- |
| Finish unknown at 20                       | `{"status":"rejected","error":"Replay attempt storage unavailable or invalid"}` | `{"status":"resolved"}` |
| Then replace finished unknown with applied | rejected                                                                        | rejected                |
| Commit exact inspection receipt            | rejected                                                                        | `{"status":"resolved"}` |

The second rejection is required terminal freezing, because the preceding call already finished the unknown evidence. [Liveness assertions](../../tests/unit/replay-attempt-store-liveness.test.ts) independently cover each allowed terminal outcome from unfinished evidence, identical writes, conflicts, rollback and commit visibility. They also preserve `originalOutcome` and reject a foreign receipt.

## 3. Resolved history blocks new contexts — closed

The correction disposition approves unresolved-only blocking within the account/browser/origin partition, exact-context reads and ten-minute resolved retention. It preserves receipt-only release: read evidence alone does not resolve an original pending or unknown hold, including applied/not-sent evidence. `resolvedAt` now keeps both original pending and original unknown rows unresolved without a receipt. No unknown outcome is rewritten.

The original finding-3 probe prepares **pending**, then records applied evidence without a receipt. Its literal baseline and fixed results both remain `{"status":"rejected","error":"Replay attempt storage unavailable or invalid"}` for the new-context write and `{"status":"resolved","value":{"status":"unavailable"}}` for the load. That one bug-expecting test still passes because its purported resolved row is now deliberately unresolved. Treating this retained result as proof that resolved history still blocks would contradict the approved hold policy.

The exact liveness regression supplies the missing resolution receipt. Before it, a mismatched context rejects persistence and returns unavailable. After it, that context returns exactly `{"status":"available","records":[]}`, while the original context still returns its history. At `600_029`, the resolved row remains; at `600_030`, a write prunes it atomically. Separate assertions preserve foreign-partition history, roll back deletion on abort, and refuse capacity instead of evicting 1,000 unresolved rows. The guard now explicitly tests `resolvedAt(row) === null`; resolved history cannot trigger the original guard.

## Commit boundary and caller limits

The real IndexedDB path opens version 1, requests a strict-durability readwrite transaction, parses bounded rows, issues synchronous writes from request success, and resolves only from `tx.oncomplete`. Request success alone cannot report readiness; transaction errors and aborts reject, and the database closes in `finally`. Blocked opening fails closed and closes a later successful abandoned connection. There is no volatile fallback.

The controlled adapters expose writes only at simulated commit and exercise abort after request success. They do not prove real-browser crash/restart durability, disk flush, quota/eviction behavior, upgrade/version races or browser lifecycle handling. There is still no erasure or cross-device guarantee. The store accepts correlation evidence, not remote authority; the caller must authenticate replies and enforce the exact authorized inspection conditions.

The [controller](../../apps/farm/app/utils/replay-recovery-controller.ts) increments its epoch on invalidation, aborts pending requests, and checks the captured epoch after evidence commit, after inspection commit and after the release reread. A late committed result cannot become a current successful result. This caller check complements store snapshots; it does not undo already committed history. An exact receipt is the only release indicator, and it grants no send permission.

## Verification and remaining work

Only these exact regression files ran, with existing dependencies and an external bounded config:

- `tests/unit/replay-attempt-store-snapshot-boundaries.test.ts`
- `tests/unit/replay-attempt-store-liveness.test.ts`

The runner reported only those two files and 18 passing tests. The unchanged original store test and unrelated contract suites were not replayed. The retained six-case counterexample file ran once unchanged. Documentation formatting and `git diff --check` passed. Lint, typecheck and build remain separate native-gate responsibilities. Browser/e2e, integration, security integration and final acceptance remain deferred; no hardware, services or physical commands ran.

No new high-severity reproduction emerged in this bounded review. The original preparation-lifecycle/provenance follow-ups remain separate from these three findings; this closure does not reopen or dismiss them.

Resource baseline recorded a clean checkout and existing worktrees, with 163 GiB available. No dependencies, worktrees, containers, services or simulators were created. Disposable task configuration/cache files were removed after verification. The bounded external evidence directory retains literal fixed-probe output, exact-unit output and the local resource ledger, including the intentionally failing unchanged witness and its pending-row explanation. Pre-existing confirmation evidence remains untouched.
