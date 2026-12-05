# Cross-family review — guarded runtime owner and exact unknown inspection

Reviewed head: `a8f99b25`. Verdict: **bounded PASS for the two new units as contracts**, with two
low-severity accuracy findings (F1, F2), one low-severity precision finding (F3), and three
informational observations (F4, F5, F6) in [Findings](#findings).

This review covers only the two new units listed in [Scope](#scope) and the direct real
interfaces and tests they touch. It does **not** re-review the original journal registry, the
recovery reader, or the attempt-completion fence, which already have their own family reviews. It
does **not** replace the pending broader periodic review. It certifies no hardware, no physical
printer completion, no remote completion, and no production activation.

## Scope

| Unit                        | Commit     | Source                                                                                                                                                                                                                                                                                         | Contract test                                                                                                                 |
| --------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Exact unknown inspection    | `82a975c4` | `packages/connector/src/control/replay-recovery-inspection.ts`, `recordReplayInspection` in `packages/connector/src/control/command-journal.ts`                                                                                                                                                | `tests/node/replay-recovery-inspection.test.ts`                                                                               |
| Guarded runtime owner mount | `988939fb` | `packages/connector/src/control/pause-dispatcher.ts`, `packages/connector/src/runtime/pause-control.ts`, `packages/connector/src/runtime/api-command.ts`, `packages/connector/src/control/pause-command-relay.ts`, `openGuardedJournal` in `packages/connector/src/control/command-journal.ts` | `tests/node/pause-dispatcher.test.ts`, `tests/node/pause-multi-assignment.test.ts`, `tests/node/api-command-refusals.test.ts` |

Direct real interfaces read, none of them new in this series:

- `packages/connector/src/control/command-journal.ts` — `openJournal`, `closeCommandJournal`,
  `closeState`, `stateOf`, `transaction`, `clockStep`, `markWriteStarted`, `finishCommand`,
  `finishCommandAt`, `claimCommand`, `hasUncertainHold`, `hasReadyReleasableHold`,
  `releaseHoldsOnReady`, `clearUncertainHolds`, `readOriginalBrowserProvenance`,
  `readCommandOutcome`, `readReplayInspection`.
- `packages/connector/src/control/attempt-writer-registry.ts` and
  `packages/connector/src/control/journal-lifetime.ts` — read as the fence the mount depends on,
  not re-reviewed as units.

## Activation status — the exact source fact

Neither unit is reachable in production.

- No production driver implements `guardedExecute` or `guardedPauseOnce`. Bounded search finds
  both names only in `packages/connector/src/control/pause-dispatcher.ts` and in tests.
- No production caller supplies `guardedDriverFor`. It appears only as the optional
  `PauseControlInput` field at `packages/connector/src/runtime/pause-control.ts:156` and in
  `tests/node/pause-multi-assignment.test.ts`. `runPauseControl` therefore leaves `guard`
  undefined at `pause-control.ts:239`, and every guarded branch is skipped.
- `inspectReplayRecovery` has no caller outside its own module and
  `tests/node/replay-recovery-inspection.test.ts`. `recordReplayInspection` in the Connector has no
  caller outside `command-journal.ts` and `replay-recovery-inspection.ts`. The identically named
  `recordReplayInspection` in `apps/farm/app/utils/replay-attempt-store.ts:420` is a separate
  browser-side store method; that module imports nothing from the Connector control layer.
- `readReplayRecovery` has no caller outside its own module and its two test files.

The mount adds no pass-through capability to make a gate pass, which is what
`docs/architecture/guarded-journal-runtime-mount.md` requires.

## Guarded runtime owner — verified properties

| Requirement                                        | Observed implementation and boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One actual SQLite owner across assignments         | `runPauseControl` opens exactly one guarded owner at `pause-control.ts:239-246`, before `tasks = ids.map(...)` at `:263`. Each assignment resolves `guard?.journal ?? classified('journal', () => openCommandJournal(...))` at `:348-356`, so no second descriptor is opened under a guard. Per-assignment close is suppressed on both the error path (`:657`) and the shutdown path (`:809`). `closeCommandJournal` still throws for a guarded state (`command-journal.ts:1595-1596`), so a mistaken close fails loudly. Production contains exactly one `new DatabaseSync` site, `command-journal.ts:717`, reached only through `openJournal`; there is no `better-sqlite3` or `sqlite3` runtime dependency.                                                                                                                                                                                                                                                                                                                                                      |
| No same-inode second descriptor                    | `openJournal` refuses any existing owner on the same resolved path when the new open is guarded (`command-journal.ts:684-692`), any `openInodes` owner for the same `dev:ino` identity when guarded (`:713-715`), and the `failedStartupCloses` tombstone (`:711-712`). A legacy open is refused when a guarded state owns the inode (`:688`, `:714`). Guarded validation uses `lstatSync` only (`inode` `:324-327`, `privateStorage` `:540-555`); the only non-SQLite descriptor is the create-exclusive `openSync(path, 'wx')` at `:697`, closed immediately and only when the file is absent. The guarded open sets `PRAGMA locking_mode=EXCLUSIVE` at `:724` before any schema read, pins SQLite 3.53.4 with its exact source id at `:730-735`, and runs `BEGIN EXCLUSIVE; COMMIT` at `:736`. As the contract itself states, this cannot observe POSIX lock cancellation or an independent descriptor opened outside this module.                                                                                                                               |
| Registration and child retention before async work | `pause-dispatcher.ts:928-945` registers after the slot is taken and `sample()` succeeds (`:642-647`), and before `stopAttempts.add(onClose)` (`:972`), before `setTimeout` (`:975`), and before the work coroutine starts at `:1070`. The coroutine's first await is `retain(() => verifyCommandV2(...))` at `:1078`; `claimCommand` is at `:1151`. Registration therefore precedes claim and every await. The synchronous refusals at `:571-627` return before registration, so they never register. Retained children are `verifyCommandV2` (`:1078`), `waitForProbe` (`:1092`), `releaseOnReadyEvidence` (`:1140`, including its internal `driver.prepare` at `:1006` and `driver.closeAttempt` at `:1027`), `driver.prepare` (`:1231`), the guarded send preparation (`:1265`), `waitForAcknowledgement` (`:1299`) and `driver.waitForPaused`. A duplicate-identity throw maps to `{ kind: 'rejected', reason: 'replay' }` with `releaseSlot(); settleWork()` at `:940-944`, touching no journal, driver, timer or listener; `register` throws before mutating. |
| Final synchronous handoff                          | `pause-dispatcher.ts:1285-1299` runs `guardCalled = true`, `finalSendSample()`, `markWriteStarted(journal, receipt, finalSample.wall)`, `guard.issuePermit(writer)`, `permitted = true`, `guard.handoff(writer, permit, send)`, and only then awaits `retain(waitForAcknowledgement)`. There is no await between the last mutable check and the handoff. `markWriteStarted` receives `observedWall` so no injected clock callback runs inside the interval (`command-journal.ts:1311-1323`, `clockStep(state, observedWall)` at `:582`). `permitted = true` precedes `handoff`, so a throwing `send` finalizes `outcome-unknown` rather than `not-sent`. `registry.handoff` sets `outcome = 'unknown'` before calling `finalSend` and holds `sending = true` for the interval (`attempt-writer-registry.ts:162-178`); `writerOf` refuses `inspect`, `retain` and `revoke` while sending (`:54-59`).                                                                                                                                                                 |
| True delayed close, drain and poison               | `closeBarrier` (`pause-dispatcher.ts:924`) is the writer's `close` hook (`:937`) and resolves at `:1517`, after `closeDriverAttempt()` (`:1476`), after `finishCommand`/`finishCommandAt` (`:1489-1501`) and after `resolveResult(terminal)` (`:1516`). A delivered public result therefore never makes the writer quiescent. `completeAttempt` runs only after the coroutine settles (`:1520-1522`). `closeDriverAttempt` (`:963-970`) poisons and never settles on a rejecting `driver.closeAttempt`. `revokeAndDrain` requires every writer quiescent before calling `close()` and awaits retained work (`journal-lifetime.ts:159-171`). `runPauseControl` drains once at `pause-control.ts:314`, after `Promise.allSettled` at `:309`.                                                                                                                                                                                                                                                                                                                          |
| API guarded refusal before claim and driver calls  | `api-command.ts:507-512` refuses with `'unsupported'` and `'guarded API dispatch unavailable'` immediately after envelope verification, before `authorityRefusal` (`:513`), before `config.printer` (`:515`), before `claimApiCommand` (`:540`) and before any driver call. Refusal is total: there is no partial guarded API path and no unsupported-capability fallback. `tests/node/api-command-refusals.test.ts:206-247` asserts the exact refusal shape and fails the test if `printer()` or `grants.lookup()` is reached.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Unsupported capabilities refused before claim      | `pause-dispatcher.ts:596-611` refuses any action other than `clear_hold` that lacks both `guardedExecute` and, for `pause`/`resume`/`cancel`, `guardedPauseOnce`, with `unsupported-action`, before claim and before the driver is called. `clear_hold` is exempt from that check but returns at `:1227`, before the guarded send branch, so the `guardedPause!` non-null assertion at `:1271` is unreachable for `clear_hold` and guaranteed by `:601-611` for every other action.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Absent-guard legacy semantics preserved            | Every guarded branch is conditional on `guard`. Without `guardedDriverFor`, `runPauseControl` opens no guard, each assignment opens its own legacy `openCommandJournal`, `router.detect` runs (`pause-control.ts:537`), and `closeCommandJournal` runs per assignment (`:657`, `:809`). `createApiCommandRunner` has no refusal. `recordReplayInspection` requires `state.guarded` (`command-journal.ts:1798`) and returns `null` for a legacy handle.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Exact unknown inspection — verified properties

| Requirement                                                      | Observed implementation and boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Same original principal, browser, origin, context and raw digest | `recordReplayInspection` requires `canonicalize(provenance.attempt) === canonicalize(request.attempt)` at `command-journal.ts:1819`. `readOriginalBrowserProvenance` independently re-checks `attempt.command_wire_sha256 === row.wire_sha256` (`:1696`), the `args_sha256` of the library context (`:1691-1692`), `attempt.cmd_id === id.data` (`:1690`) and eight row fields (`:1697-1708`). The digest is re-checked against the stored row at `:1835`. `inspectionAuthorityMatches` (`:1755-1783`) requires `role` `owner` or `admin`, `clear_hold === true`, `issued_at <= now < expires_at`, `transport_id` equality and eight attempt fields equal.                                                                                                                                                                                                                              |
| Fresh actual `clear_hold` owner/admin authority                  | Authority comes only from `input.currentAuthority()`, never from the wire (`replay-recovery-inspection.ts:13-14`). It is read inside the transaction at `command-journal.ts:1810`, again in the idempotent readback at `:1861`, and again at `:1895` inside the proof-consuming callback immediately before the INSERT, with `valid()` re-checked at `:1901`. Authority is therefore rechecked at commit after the waits.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Opaque current successful drain proof                            | `row.writer_id !== state.writerId \|\| !input.proof` returns `null` at `:1870`, so a previous writer epoch cannot qualify. The proof is the registry's `QuiescentWriter` object (`attempt-writer-registry.ts:79-80`, `proofs` WeakMap), created only once `cleanupStarted && pending === 0 && closeSettled` (`:61-85`). `consumeProof`'s `valid()` requires `state === 'quiescent'`, `evidence.outcome === 'unknown'` and all four identity fields (`:239-245`). `journal-lifetime.consumeProof` also calls `lifetime.inspect()` (`:120`), which refuses during a synchronous handoff stack, and passes `() => state === 'active' && valid()` into `run`. No proof is derived from row status, timestamps, absence, the public result, `dispatcher.settled`, peer closure or a timeout: `pause-dispatcher.ts` never exposes a proof, and a new release requires the caller to pass one. |
| Atomic receipt and targeted hold release                         | The INSERT into `replay_inspections` (`:1904-1912`) is the only write, inside `transaction(state, ...)` (`:1806`). `NOT_INSPECTED` (`:502-503`) is the release mechanism, and every hold consumer honours it: the `claimCommand` assignment-busy exclusion (`:1176`), `hasUncertainHold` (`:1485`), `SETTLE_UNCONFIRMED` (`:611`, which gates `clearUncertainHolds` `:1546`, `releaseRestartHolds` `:619` and `releaseHoldsOnReady` `:1467`), and the `clearUncertainHolds` audit list (`:1530`). Receipt representability under the protocol byte limit is checked before insertion by `inspectionReplyFits` (`:1894`, `:1860`), and the schema caps `receipt` at 4096 (`:468`).                                                                                                                                                                                                       |
| Original unknown unchanged; unrelated holds preserved            | The inspection writes no `pause_commands` column, and the schema CHECK forces an `outcome-unknown` row to keep `retain_until IS NULL` (`:492`), so the original row, its unknown outcome and its finish time are untouched. `replay_inspections.cmd_id` is the PRIMARY KEY and `inspection_id` is UNIQUE (`:464-465`), so one command gets at most one inspection and an inspection ID cannot be reused across commands. Release is per `cmd_id` only. `tests/node/replay-recovery-inspection.test.ts:443` covers other attempt and other printer holds surviving.                                                                                                                                                                                                                                                                                                                      |
| Proof one-use and identity bound                                 | `consumeProof` deletes the proof before invoking `run` (`attempt-writer-registry.ts:247`), so it is consumed even when `run` returns `null` or throws. This matches the documented rule that only durable receipt readback may retry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Commit failure retains the hold                                  | A failed transaction rolls back (`command-journal.ts:641-648`), so no `replay_inspections` row exists and `NOT_INSPECTED` still holds the row. The `for kind of [... 'insert', 'commit']` cases at `tests/node/replay-recovery-inspection.test.ts:585-631` assert zero inspection rows, `status='outcome-unknown'`, `retain_until=null` and an unchanged `finished_at`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Idempotent readback safe                                         | The `existing` branch (`:1838-1869`) returns a stored receipt without a proof and without a second release, requiring fresh matching authority and `stateOf(input.journal) === state`. Readback survives a guarded reopen and a v21 migration, while an old drained proof from a previous writer stays unavailable (`:548`). `readReplayInspection` (`:1923-1941`) is evidence only, and `readReplayRecovery` re-checks `authorized()` before and after each read (`replay-recovery-reader.ts:78`, `:84`, `:91`, `:105`).                                                                                                                                                                                                                                                                                                                                                               |
| No permission, status, time or absence inference                 | A new release requires `status === 'outcome-unknown'`, numeric `finished_at` and `write_started_at`, `finished_at >= claimed_at`, `finished_at <= now`, `retain_until === null` and the digest match (`:1827-1837`), plus a real drained handle. Startup's synthetic unknown rows (`:969`) are excluded by the writer-epoch check. `replay-recovery-reader.ts` deliberately returns normalized unknown evidence that cannot carry an inspection receipt, and never treats it as terminal proof.                                                                                                                                                                                                                                                                                                                                                                                         |

## Legacy `clear_hold` and readiness branches under guarded mode

This is the branch named for specific inspection. Precise source facts:

- `pause-dispatcher.ts:1206-1227`: `clear_hold` runs `markWriteStarted` then
  `clearUncertainHolds(journal, receipt, capability.role)` and returns before the guarded send
  branch. It never calls `guardedExecute` or `guardedPauseOnce` and never hands off.
- It **is** registered and retained through the guard. Registration at `:928-945` covers every
  action, `verifyCommandV2` is retained at `:1078`, and the writer completes through
  `closeBarrier` at `:1517` and `completeAttempt` at `:1521`. It does not bypass registration or
  retention.
- It **cannot** produce an inspection proof. Its writer never hands off, so `outcome` stays
  `'not-handed-off'` and `consumeProof`'s `valid()` requires `evidence.outcome === 'unknown'`.
  This is why skipping `driver.closeAttempt` for `clear_hold` under guard (`:1475`) does not
  weaken the inspection fence.
- It **does not** release an in-flight writer's hold. `clearUncertainHolds`
  (`command-journal.ts:1528-1532`) selects only `status='outcome-unknown'`; an active writer's row
  is `claimed` or `write-started`.
- It **does** settle other attempts' terminal `outcome-unknown` rows across `SAME_PRINTER`, which
  is `(assignment_id=? OR (farm_id=? AND printer_key=?))` (`command-journal.ts:146`). A
  `clear_hold` on assignment A can therefore settle the terminal-unknown row of an attempt on
  assignment B sharing farm and printer, including while B's writer is still `revoking` behind a
  delayed `driver.closeAttempt`. It never consults the registry for other active writers.
- Retaining the old readiness helper is not treated as drain proof anywhere. `releaseOnReadyEvidence`
  is a retained child (`:1140`) whose own `driver.closeAttempt` failure poisons the lifetime
  (`:1029`); it produces no proof and no quiescence for any other writer. Closing one transport
  closes only that attempt's own writer handle, and `revokeAndDrain` independently requires every
  registered writer to be quiescent.

## Findings

### F1 — low, accuracy: stale "INACTIVE" and "never by a dispatcher" contract comments in the two fence modules the mount now uses

`packages/connector/src/control/attempt-writer-registry.ts:2` states "INACTIVE foundation used by
the guarded journal, never by a dispatcher." `packages/connector/src/control/journal-lifetime.ts:9`
states "INACTIVE." Commit `988939fb` mounted both into `pause-dispatcher.ts` — registration at
`:928-945`, `retain` at `:947-961`, `issuePermit` and `handoff` at `:1295-1297`, and
`completeAttempt` at `:1521`. The registry comment is now factually false and the lifetime comment
is stale. `openGuardedJournal`'s own "INACTIVE." was correctly removed in the same commit, and
`replay-recovery-inspection.ts:13` and `command-journal.ts:1785` correctly remain inactive because
nothing calls them. These comments are the declared contract for a safety fence, so a reader
trusting them would misjudge whether the fence is live.

Exact fix: reword both comments to state that the registry and lifetime are used by the guarded
dispatcher path and remain unselected in production because no driver implements `guardedExecute`
or `guardedPauseOnce`.

### F2 — low, dead code with failure-path retention: the module-level `retained` Set in `journal-lifetime.ts` is never read

`journal-lifetime.ts:11` declares `const retained = new Set<object>()`; `:180` adds every lifetime
and `:170` deletes only on the successful `revokeAndDrain` path. Nothing reads it. A repo-wide
search shows only `command-journal.ts:1` and `tests/node/journal-attempt-completion.test.ts:3`
import the module, and neither references `retained`. Effect: every poisoned or failed-drain
lifetime is strongly retained for the process lifetime, for no functional purpose.

Exact fix: delete the Set and its two call sites, or read it if a leak-detection assertion was
intended.

### F3 — low, precision: `hasReadyReleasableHold` omits `NOT_INSPECTED`

`command-journal.ts:1439-1443` selects on `READY_HOLD` (`finished_at<=? AND SAME_PRINTER AND
cmd_id IN (RESTART_HOLDS)`) without `NOT_INSPECTED`, while its paired write `releaseHoldsOnReady`
(`:1467`) applies `SETTLE_UNCONFIRMED`, which does include `NOT_INSPECTED` (`:611`). An inspected
`outcome-unknown` row can therefore make `hasReadyReleasableHold` return true, and the subsequent
`releaseHoldsOnReady` then correctly leaves the inspected row alone. Net effect is at most one
extra read-only `driver.prepare` plus observation in `releaseOnReadyEvidence`
(`pause-dispatcher.ts:994-1022`). No inspected row is rewritten and no hold is released.

Exact fix: add `AND ${NOT_INSPECTED}` to the `held` predicate at `:1441` so the pre-check matches
the write it gates.

### F4 — informational, contract-consistent: a guarded run still settles other attempts' holds through the legacy `clear_hold` command

The facts are in [Legacy `clear_hold` and readiness branches under guarded mode](#legacy-clear_hold-and-readiness-branches-under-guarded-mode). This matches the preserved legacy semantics that
`clearUncertainHolds`'s own doc states ("settles every unconfirmed row of that printer",
`command-journal.ts:1500-1504`) and the mount doc's trace. The contract that forbids printer-wide
clearing is scoped to the exact inspection transaction, and `recordReplayInspection` indeed never
calls `clearUncertainHolds`. So this is not a defect against the declared contract, but it is the
one path where a guarded run settles another attempt's hold without any active-writer
consultation, and the owner should confirm that is intended.

If it is not intended, the exact acceptance regression to add is: with a guard mounted, a
`clear_hold` on assignment A while assignment B, sharing farm and printer, has a handed-off writer
still awaiting acknowledgement must be refused before `markWriteStarted`, and B's row must stay
`write-started`.

### F5 — informational: `poison` during a synchronous handoff stack throws instead of draining

`journal-lifetime.ts:145-150` sets `state = 'poisoned'` and calls `seal()` **before**
`void lifetime.revokeAndDrain().catch(() => {})`, and `revokeAndDrain` (`:152`) begins with
`registry.inspect(handle)` for every writer, which throws while `sending` is true
(`attempt-writer-registry.ts:54-59`). A `poison` during a send stack therefore throws
synchronously and starts no drain. In compliant operation this is unreachable: `registry.handoff`
resets `sending = false` in its `finally` (`:175-177`) before `lifetime.handoff`'s catch runs, and
the dispatcher performs no journal call inside `send`. The state is already poisoned and sealed
before the throw, and `stateOf` returns `null` for a sealed guarded journal
(`command-journal.ts:559`), so every journal call refuses — fail-closed. A comment is sufficient.

### F6 — informational: `finalSendSample` does not guard `config.storageDegraded` against a throw

`pause-dispatcher.ts:869` calls `config.storageDegraded?.()` without try/catch, unlike the
dispatch-entry check at `:576-582`. A throwing gate propagates; at `:1286` it is caught by the
coroutine's catch at `:1442`. `guardCalled` is already true (`:1285`) and `permitted` is still
false, so the finalize at `:1462-1471` yields `not-sent` with reason `rpc-unknown` — truthful,
because no handoff occurred and the writer keeps `outcome = 'not-handed-off'`. Only the reason
label is imprecise for a pre-send storage failure. No send and no proof result.

## Executed checks and their limits

| Check                                                             | Result                                                                                           |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Full read of every in-scope source file and its direct interfaces | Completed; no source or test file was modified                                                   |
| Bounded fake-only Node probe of the writer fence and lifetime     | 15 of 15 properties held; see [Probe coverage](#probe-coverage)                                  |
| `node --test` on the four changed test files, by explicit path    | **Not executed** — dependencies are absent in this checkout and installing them was out of scope |
| Pinned Prettier on this document                                  | Passed                                                                                           |
| `git diff --check`                                                | Passed                                                                                           |

The four changed test files could not be executed: this checkout has no installed dependencies, so
loading `packages/connector/src/control/command-journal.ts` fails on `ERR_MODULE_NOT_FOUND` for
`zod` before any test body runs. Every test file failed at module load, not on an assertion, so
this is an environment limitation and not evidence about the units. The behaviour those files
assert was instead verified by reading the exact source lines named above and, for the
dependency-free fence modules, by the executable probe below.

No hardware, no service, no browser, no full suite, no new index and no integration, database,
security or e2e suite was run. Lint, typecheck and build remain owned by the native publication
gate and were not run.

### Probe coverage

A bounded, fake-only Node probe imported only `attempt-writer-registry.ts` and
`journal-lifetime.ts`, the two in-scope modules with no external dependencies. It used synthetic
writers, synthetic cleanup hooks and synthetic children. No SQLite, driver, socket, hardware or
implementation change. It was kept outside the repository and is not committed. All 15 properties
held:

1. A never-handed-off writer's proof is rejected by `consumeProof`.
2. A handed-off writer's proof is consumable exactly once; a second consume throws.
3. The proof rejects a foreign `journal`, `epoch`, `attempt` and `printer`, each independently.
4. `inspect`, `retain` and `revoke` are all refused inside the synchronous handoff stack.
5. A `finalSend` that throws still yields an unknown, consumable proof.
6. An unwrapped rejected retained child poisons the lifetime and never closes the journal.
7. The dispatcher's settle-only wrapper rethrows to the attempt without poisoning, and drain
   closes.
8. A delayed close keeps drain pending and the journal retained, then drains exactly once.
9. A rejecting close never settles and never closes; the lifetime reports `poisoned`.
10. A duplicate writer identity is refused.
11. `revokeAndDrain` waits for retained child work before closing.
12. A `run` that fails still consumes the proof, so there is no retry.

Properties 1, 2, 3, 4, 5, 8, 9, 11 and 12 correspond directly to the drain, poison, one-use,
identity-binding and handoff requirements verified above. Properties 6 and 7 confirm the
settle-only wrapper at `pause-dispatcher.ts:947-961` is what keeps an ordinary driver refusal from
poisoning every printer's journal.

## Limitations

- No physical printer, remote completion, constant-time or transport-level property is claimed or
  verified. The guard cannot observe POSIX lock cancellation, and an independent descriptor opened
  outside `command-journal.ts` is not detectable by this module.
- The exact inspection unit remains inactive. `recordReplayInspection` and `inspectReplayRecovery`
  have no production caller, and no RTC, transport, runtime or UI path reaches them.
- The guarded runtime mount remains unselectable in production because no driver implements the
  enclosed-send capability. This review verifies the mount's contracts, not an activated guarded
  runtime.
- The `guarded-journal-runtime-mount.md` dependency list is unchanged by these commits: the
  driver-side enclosed send, the post-guard synchronous writes in `queue-collection-hold.ts` and
  `library-print-start.ts`, the library-print child work, the API path mount, the router close
  binding and the `LibraryPrintArgs` provenance gap all remain open.
- This review does not certify the wider Connector runtime, the whole journal store, the legacy
  role-attestation path, or any unit outside [Scope](#scope). It does not replace the pending
  broader periodic review.

## Method

Each in-scope source file was read in full at the reviewed head, together with the real journal
interfaces it reads and the two fence modules it depends on. Line references were taken from the
files at that head. The changed contract tests were read in full and treated as the literal
contract. No CodeGraph index was created for this checkout; bounded ripgrep and exact file ranges
were used instead. No source or test file was modified. This document's own validation is pinned
Prettier on this file and `git diff --check`.
