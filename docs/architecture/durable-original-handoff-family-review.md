# Cross-family review — durable original handoff gate

Reviewed head: `eb4fb7c0` (`feat(replay): persist original command handoff before send`), parent
`cd02c91a`. Verdict: **bounded PASS for the new unmounted primitive as a contract**, with one
medium-severity release-path finding (F1) that is carried forward rather than introduced, one
low-severity liveness finding (F2), and two informational observations (F3, F4) in
[Findings](#findings).

This review covers only the new durable-original-handoff diff and the direct real store and client
interfaces and tests it touches. It does **not** re-review the earlier snapshot fixes, the original
journal registry or the recovery reader, and it does **not** replace the pending broader periodic
review. It certifies no whole-store behaviour, no real-browser durability, no physical printer
completion and no production activation. The unit is an unmounted primitive; this review is not
authority to activate or deploy it.

## Scope

| Unit                               | Commit     | Source                                                                                                   | Contract test                                                                                                                                                                                                |
| ---------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Durable original handoff gate      | `eb4fb7c0` | `apps/farm/app/utils/replay-attempt-gate.ts` (new), `apps/farm/app/utils/replay-attempt-store.ts`        | `tests/unit/replay-attempt-gate.test.ts` (new), `tests/unit/replay-attempt-store.test.ts`, `tests/unit/replay-attempt-store-liveness.test.ts`, `tests/unit/replay-attempt-store-snapshot-boundaries.test.ts` |
| Optional pre-send persistence seam | `eb4fb7c0` | `apps/farm/app/utils/webrtc/pause-command-client.ts`, `apps/farm/app/utils/webrtc/farm-pause-control.ts` | `tests/node/pause-command-client.test.ts`, `tests/node/farm-pause-control.test.ts`                                                                                                                           |

Direct real interfaces read at the reviewed head, none of them new in this series:
`packages/farm-protocol/src/replay-recovery.ts` (`ReplayAttemptRef`, `ReplayOutcomeEvidence`,
`ReplayInspectionReceipt`, `digestReplayCommandWire`),
`packages/farm-protocol/src/pause-capability.ts` (`SignedPauseCapabilityV1`),
`packages/farm-protocol/src/pause-channel.ts` (the `control.result` outcome union) and
`packages/connector/src/webrtc/pause-control-session.ts` (`PauseCommandOutcome`).

## Activation status — the exact source fact

The primitive is not reachable in production.

- `createReplayAttemptGate` and `deriveReplayIdentityEpoch` occur only in
  `apps/farm/app/utils/replay-attempt-gate.ts` and `tests/unit/replay-attempt-gate.test.ts`. No
  production importer exists.
- `prepareReplayHandoff` and `recordOriginalTransportResult` occur only in the store, the gate and
  tests.
- `beforeCommandHandoff` is an optional option of `createPauseCommandClient` and an optional field
  of `FarmPauseControlInput`. No production caller of `openFarmPauseControl` supplies it, so
  `pause-command-client.ts:502` evaluates `options.beforeCommandHandoff` as `undefined` on every
  production path.

## Verified properties — atomic preparation and result settlement

| Requirement                                                             | Observed implementation and boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real IndexedDB transaction timing                                       | Every non-IDB await precedes transaction creation. `prepareReplayHandoff` awaits `replaySha256` twice (`replay-attempt-store.ts:249`, `:252`) and `recordOriginalTransportResult` awaits it once (`:311`), all before `transact(...)`. Inside `transact`, `await open()` (`:193`) precedes `db.transaction(storeName, 'readwrite', { durability: 'strict' })` (`:196-198`). The `update` callbacks are fully synchronous: `store.add`, `store.put`, `store.delete` and `parseRow` contain no await. No crypto or other non-IDB await can therefore auto-commit the transaction or raise `TransactionInactiveError` before the atomic check-and-put. |
| Atomic per-printer admission                                            | The unresolved-row check and `store.add(row)` run in the same readwrite transaction and the same synchronous callback (`replay-attempt-store.ts:266-296`). The blocked test is `resolvedAt(old) === null && samePartition(...) && samePrinter(...)` (`:273-280`), and it examines every loaded row, including rows this flow did not create.                                                                                                                                                                                                                                                                                                        |
| Prepared stays immutable                                                | The version-2 row reuses the existing `prepared` field unchanged. `tests/unit/replay-attempt-store.test.ts:293` asserts `canonicalize(next)` is byte-identical after preparation, and `:283-289` asserts the stored `prepared` equals the input.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Opaque handle only after commit, hash only persisted                    | The handle is 32 random bytes encoded base64url to exactly 43 characters (`replay-attempt-store.ts:243-248`), and `handoff_sha256` is its SHA-256 (`:249`). `return { handle }` (`:299`) executes only after `transact` resolves on `tx.oncomplete` (`:206`). `tests/unit/replay-attempt-store.test.ts:262-274` forces an abort and asserts zero handoffs and zero rows; `:292` asserts the persisted row does not contain the handle.                                                                                                                                                                                                              |
| No reusable wire or secret handle                                       | Only `command_wire_sha256` is persisted, computed by `digestReplayCommandWire(wire)` (`replay-attempt-gate.ts:99`), which digests the wire string itself. `tests/unit/replay-attempt-gate.test.ts:169` asserts the prepared record does not contain the wire.                                                                                                                                                                                                                                                                                                                                                                                       |
| Existing correlation persist cannot retrofit admission                  | `persistReplayAttempt` writes a version-1 row (`:340`). `prepareReplayHandoff` refuses any row with the same `cmd_id` (`:267-272`), and `recordOriginalTransportResult` requires `'version' in row` and a matching `handoff_sha256` (`:320-327`). `tests/unit/replay-attempt-store.test.ts:319-333` proves a correlation row grants neither a handoff nor a settlement.                                                                                                                                                                                                                                                                             |
| Correlation persist cannot clobber a handoff row                        | `persistReplayAttempt` throws when an existing row with the same `cmd_id` differs (`:345`) and returns without writing when it is identical (`:359`). `tests/unit/replay-attempt-store.test.ts:295-296` asserts the loaded version-2 row is unchanged afterwards.                                                                                                                                                                                                                                                                                                                                                                                   |
| First result is write-once and idempotent                               | `recordOriginalTransportResult` stores the first result, returns without writing for an identical repeat (`:328`), and throws for a conflicting outcome **or** a conflicting `recordedAt` (`:324-325`). The throw aborts the transaction, so no partial write commits. `tests/unit/replay-attempt-store.test.ts:418-436` covers the identical repeat and both conflict shapes.                                                                                                                                                                                                                                                                      |
| Wrong handle, digest, principal or epoch cannot settle                  | The row lookup requires exact `attempt` and exact `context` equality (`:315-319`), then the `handoff_sha256` comparison. `tests/unit/replay-attempt-store.test.ts:404-417` rejects a forged handle, a forged `command_wire_sha256`, a foreign `cmd_id`, a foreign `account_id`, a foreign `key_id` and a stale epoch.                                                                                                                                                                                                                                                                                                                               |
| History cannot resolve pending or an original unknown                   | `resolvedAt` returns `null` for `unknownEvidence`, for `prepared.originalOutcome === 'outcome-unknown'`, for a recorded `originalTransportResult.outcome === 'outcome-unknown'` and for `evidence.outcome === 'outcome-unknown'` (`:132-138`), and a pending original resolves only at its own `recordedAt` (`:139-140`). `tests/unit/replay-attempt-store-liveness.test.ts:368-408` proves a later `applied` history cannot release pending or a recorded unknown, even past retention.                                                                                                                                                            |
| Unknown cannot become applied                                           | `unknownEvidence` is sticky (`row.unknownEvidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |     | evidence.outcome === 'outcome-unknown'`, `:410-413`), and a recorded transport unknown keeps `resolvedAt`at`null`even after evidence is upgraded to`applied`. `tests/unit/replay-attempt-store-liveness.test.ts:409-447` covers the contradictory-evidence case. |
| Two printers independent, one same-printer admission                    | `mismatchedContext` (`:121-128`) refuses only on key divergence, epoch divergence, or a same-printer non-identical context, all inside the same partition. `tests/unit/replay-attempt-store.test.ts:335-391` races two same-printer preparations to exactly one fulfilment and keeps a second printer independent.                                                                                                                                                                                                                                                                                                                                  |
| Mismatched principal or assignment refuses without retarget or eviction | `prepareReplayHandoff` evicts only rows that are resolved and at least ten minutes old in the same partition (`:283-293`), and never deletes or retargets an unresolved row. `tests/unit/replay-attempt-store-liveness.test.ts:448-485` refuses changed `key_id`, `epoch`, `agent_id` and `assignment_id` while exact recovery still works.                                                                                                                                                                                                                                                                                                         |
| Live mutation fences retained                                           | `transact` compares the parsed context against the raw live caller object inside `request.onsuccess` (`:209-210`), and both new methods pass `input.context` as `liveContext` (`:297`, `:331`). `tests/unit/replay-attempt-store-snapshot-boundaries.test.ts:287-342` proves refusal on live context mutation during hashing, while attempt and result are captured before hashing.                                                                                                                                                                                                                                                                 |
| Caller inputs captured before crypto and storage awaits                 | The gate parses and freezes its selection at construction (`replay-attempt-gate.ts:53`), before any signing or persistence. `tests/unit/replay-attempt-gate.test.ts:134-168` mutates the selection after gate creation and asserts the originally captured `itemId` and `printer_key` were used.                                                                                                                                                                                                                                                                                                                                                    |
| Stable identity epoch, separate from UI generation                      | `deriveReplayIdentityEpoch` hashes only `account_id`, `key_id`, `browser_thumbprint` and `origin` (`replay-attempt-gate.ts:16-28`). `tests/unit/replay-attempt-gate.test.ts:110-131` proves a reload yields the same epoch and that each of the four fields changes it. The volatile generation fence is the separate `current()` option.                                                                                                                                                                                                                                                                                                           |

## Verified properties — the pre-send seam

| Requirement                                                       | Observed implementation and boundary                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seam after signing and encoding, before `commandSent`             | `pause-command-client.ts:501-504` encodes the wire and awaits `beforeCommandHandoff` before `commandSent = true` at `:529`. `command` is reserved only after the seam (`:521-525`).                                                                                                                                                                                                                                                                                   |
| Post-await recheck of abort, selection, session and both expiries | `:505-519` rechecks `aborted`, `options.current?.() === false`, `binding`, a defined monotonic sample, `mono >= sessionDeadline`, and `at` against both `signed` and `issued` `issued_at`/`expires_at`. `tests/node/pause-command-client.test.ts:775-822` invalidates each of abort, command expiry, capability expiry, selection and session during the await and asserts no send and no settlement.                                                                 |
| Final handoff synchronous, exact stored wire digest               | There is no await between the recheck and the transport call: `attemptSend` (`:208-218`) and `armResult` (`:352-361`) are synchronous. The send uses the same `wire` variable (`:538`) that was handed to the seam and digested by the gate. `tests/node/pause-command-client.test.ts:798` asserts `encodeCommandV2(signed) === wire`.                                                                                                                                |
| Settlement bound to the first actual result only                  | `settleCommand` clears `command` before settling (`:283-285`), so a second call returns early. It calls the handoff only when `commandSent && current.handoff` (`:290`). The gate memoises with `settlement ??=` (`replay-attempt-gate.ts:122`), so a later outcome cannot rewrite the first. `tests/node/pause-command-client.test.ts:824-846` proves a mismatched `cmd_id` result is ignored and a second result for the same command does not rewrite the outcome. |
| No callback retry or historical settlement path                   | The gate exposes only `beforeCommandHandoff` and a `refusal` getter (`replay-attempt-gate.ts:142-147`). No recovery or retry entrypoint can reach `settle`. `tests/node/pause-command-client.test.ts:848-866` proves a lost result persistence never resends and a second `pause()` is refused.                                                                                                                                                                       |
| Persistence failure fails closed                                  | A failed result write is swallowed at `:293` and the row stays pending, which keeps `resolvedAt` at `null` and blocks the next same-printer preparation. `tests/unit/replay-attempt-store.test.ts:460-484` proves an aborted result write leaves `originalTransportResult` null and refuses another handoff.                                                                                                                                                          |
| Unrelated controls unaffected                                     | The gate returns early for any action other than `start_library_print` (`replay-attempt-gate.ts:62`). `tests/unit/replay-attempt-gate.test.ts:205-223` proves a pause command prepares nothing and settles nothing.                                                                                                                                                                                                                                                   |

## Findings

### F1 — medium, release path: a recorded transport unknown whose evidence later turns terminal can never accept the exact inspection receipt

`recordReplayEvidence` permits a provisional-unknown evidence row to be finished with any outcome,
provided `finished_at` becomes non-null and `claimed_at` is unchanged
(`replay-attempt-store.ts:396-401`). For a version-2 row whose
`originalTransportResult.outcome` is `outcome-unknown`, that upgrade produces a state that is held
forever with no release path:

- `resolvedAt` stays `null`, because the recorded transport unknown is checked before any history
  (`:135`). That is correct and required.
- `recordReplayInspection` can no longer attach the receipt, because `rowSchema` requires
  `row.evidence?.outcome === 'outcome-unknown'` (`:86`), and the evidence is now terminal.

The accepted disposition requires that a recorded transport unknown remain held regardless of later
applied or not-sent history, and that **only** the exact authorized inspection receipt release such
a hold. In this state the only authorized release is structurally unavailable, so the hold becomes
permanent and every later same-printer preparation is refused.

A bounded probe against the real store entrypoints confirmed both halves. With evidence left at
`outcome-unknown` the receipt is accepted and the hold is released. After the upgrade to `applied`
the row reads `originalTransportResult: { outcome: 'outcome-unknown', recordedAt: 20 }`,
`evidence: { outcome: 'applied', claimed_at: 10, finished_at: 30 }`, `unknownEvidence: true`,
`receipt: null`; a new same-printer preparation is still refused, and
`recordReplayInspection` rejects with `Replay attempt storage unavailable or invalid`.

This is **carried forward, not introduced**. The same probe on a version-1 row with
`prepared.originalOutcome === 'outcome-unknown'` rejects the receipt identically, and that path
predates this diff. The new recorded-transport-unknown state simply inherits it. It also fails
closed, so it is not a safety defect.

Actionable for the subsequent scoped mount, which already owns the effective-original checks in the
recovery controller: either restrict the evidence upgrade to keep `outcome` at `outcome-unknown`, or
admit the exact receipt for an originally-unknown row whose evidence has since become terminal. The
mount must not treat "the connector journal now says applied" as a local release.

### F2 — low, liveness: a committed preparation followed by a post-await rejection leaves a permanently pending row

When `beforeCommandHandoff` commits and the post-await recheck then returns `'rejected'`
(`pause-command-client.ts:507-519`), `command` is never reserved and `commandSent` stays `false`, so
`settleCommand` returns early at `:284` and the handoff's `settle` is never invoked. The committed
version-2 row keeps `originalTransportResult: null` and `prepared.originalOutcome: 'pending'`, which
`resolvedAt` treats as unresolved (`:139-140`).

This is the disposition's explicit rule that pending without a recorded result remains held, and it
fails closed, so it is not a safety defect. The operational consequence is that an abort, expiry,
selection change or session expiry during the persistence await blocks every later same-printer
preparation until an exact authorized inspection receipt releases it, even though this client knows
the command was never handed to the transport. `tests/node/pause-command-client.test.ts:775-822`
asserts `settlements === 0` for exactly these five paths, so the behaviour is intended as
committed.

Actionable for the mount: decide whether a pre-transport rejection should record a definitive
`not-sent` original result, or whether the receipt-only release is the intended cost. Do not change
it silently in this unit.

### F3 — informational: the always-supplied `current` fence changes the outcome of a stale generation for existing callers

`farm-pause-control.ts:178` now always passes `current: () => current() && (input.current?.() ?? true)`,
where `current()` is the `mine === generation` fence. Previously a stale generation reserved the
command, set `commandSent = true`, and settled `outcome-unknown` because `sendCommand` refused at
`:187`. It now returns `'rejected'` at `pause-command-client.ts:509` before `commandSent`.

This is more accurate, because the frame never reached signalling, and there is no await between the
check and the transport call, so no time-of-check-to-time-of-use window exists. It is nonetheless a
behaviour change on an existing path, and no changed test asserts the old outcome.
`tests/node/farm-pause-control.test.ts:441-468` covers the new selection-recheck path only.

### F4 — informational, evidence strength: the controlled IndexedDB double does not model transaction serialization

The `database()` double in the three store test files snapshots `draft` at `transaction()` time,
reads the **current** `rows` inside the `getAll` microtask, and commits by replacing `rows` with the
snapshot wholesale. Two overlapping transactions could therefore lose one another's writes, which
real IndexedDB does not permit: readwrite transactions on the same object store are serialized.

The "admits exactly one racing same-printer preparation" assertion
(`tests/unit/replay-attempt-store.test.ts:342-349`) therefore holds because the two identical await
chains stay ordered and the second read observes the first commit, not because the double enforces
serialization. Production atomicity rests on IndexedDB's own readwrite serialization together with
the single-transaction check-and-add verified above. This is a limitation of the controlled
boundary, not a defect in the store, and it is consistent with the standing rule that controlled
adapters are not real-browser durability proof.

## Executed checks and their limits

| Check                                                                           | Result                                                                      |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Full read of every in-scope source file and its direct interfaces at `eb4fb7c0` | Completed; no source or test file was modified                              |
| `npx vitest run` on the four changed unit test files, by explicit path          | 4 files, 40 tests, all passed; the runner reported exactly those four files |
| `node --test` on the two changed node test files, by explicit path              | 44 tests, 0 failed, 0 skipped; both files supplied explicitly               |
| Bounded probe of the recorded-transport-unknown release path (F1)               | 3 of 3 properties held; see [Probe coverage](#probe-coverage)               |
| Pinned Prettier (`3.10.1`) on this document                                     | Passed                                                                      |
| `git diff --check`                                                              | Passed                                                                      |

No hardware, no service, no browser, no full suite, no whole-store sweep, no new index and no
integration, database, security or e2e suite was run. Lint, typecheck and build were not run: this
review changes no implementation, and those gates remain owned by the native publication gate. The
workspace dependencies installed to execute the two exact test commands were task-owned and were
removed afterwards.

### Probe coverage

A bounded probe imported only `replay-attempt-store.ts` and `canonical.ts` behind the same
controlled IndexedDB boundary the committed tests use, with synthetic contexts and no browser, RTC,
hardware or implementation change. It was kept outside the repository, is not committed, and its
evidence is retained privately. All three properties held:

1. Control — a recorded transport unknown whose evidence stays `outcome-unknown` accepts the exact
   receipt, and the hold is released.
2. Probe — after the evidence is upgraded to terminal, the row is still held, and
   `recordReplayInspection` rejects, so no release path remains.
3. Baseline — a version-1 row with `prepared.originalOutcome === 'outcome-unknown'` rejects the
   receipt identically, establishing that F1 is carried forward rather than introduced.

## Limitations

- No real-browser durability, no physical printer, no remote completion and no transport-level
  property is claimed or verified. Every storage result above comes from a controlled IndexedDB
  double.
- The primitive remains unmounted. `createReplayAttemptGate` has no production importer and no
  production caller supplies `beforeCommandHandoff`.
- F1 is confirmed only for the store contract. Whether a real recovery reader ever writes a terminal
  evidence upgrade onto an originally-unknown row belongs to the subsequent scoped mount.
- This review does not certify the whole replay store, the recovery controller, the library identity
  wiring, the Connector runtime, or any unit outside [Scope](#scope). It does not replace the
  pending broader periodic review, and it does not re-review the earlier snapshot fixes.
- The subsequent mount still owes the exact item and version identity wiring, the complete qualified
  read and inspection release path, and the effective-original checks. The existing reasonless retry
  loop is not certified safe by this review.

## Method

Each in-scope source file was read in full at the reviewed head, together with the real protocol
interfaces it reads. Line references were taken from the files at that head. The changed contract
tests were read in full and treated as the literal contract, and the two exact changed test
commands were executed against the reviewed head. No CodeGraph index existed for this checkout and
none was created; bounded exact-symbol search and exact file ranges were used instead. No source or
test file was modified. This document's own validation is pinned Prettier on this file and
`git diff --check`.
