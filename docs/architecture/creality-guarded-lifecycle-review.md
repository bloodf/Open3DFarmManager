# Independent review of the Creality guarded send and close lifecycle

## Decision

**Needs-correction before activation, sound as implemented.** The integrated Creality guarded implementation satisfies the four lifecycle properties it was written for: the real final command send happens only inside the guarded synchronous handoff, every asynchronous writer and callback is registered and drained on revocation and close, late acknowledgements cannot certify quiescence, and unsupported operations refuse before writing. One correction is required before this path is activated: argument-level refusals lose their reason and, on the legacy path, are recorded as `outcome-unknown` even though nothing was written (finding 1). One qualification-report acceptance line is now literally false and should be reconciled (finding 4).

This review reads committed code and existing tests. It does not authorize implementation, activation, publication, opt-in changes or hardware use. It makes no claim about printer behaviour, and no manufacturer or protocol fact is asserted beyond what the repository already records.

## Scope and evidence

Reviewed implementation: commit `a9635355` "feat(connector): guard Creality command sends and close", read at branch `orq/tpjl65/review-creality-guarded-lifecycle-a1`, HEAD `44ad558b`, clean worktree.

- Implementation: `packages/connector/src/creality/control-driver.ts`.
- Qualification report: `docs/architecture/creality-guarded-send-close.md`.
- Test: `tests/node/creality-guarded-send-close.test.ts`.
- Contract: the `PauseDriver` interface and the guarded dispatch branch in `packages/connector/src/control/pause-dispatcher.ts`.
- Guard owner: `packages/connector/src/control/attempt-writer-registry.ts`, `packages/connector/src/control/journal-lifetime.ts`.
- Router and composition: `packages/connector/src/runtime/pause-driver-router.ts`, `packages/connector/src/runtime/pause-control.ts`, `packages/connector/src/runtime/api-command.ts`.
- Out of scope for the unit and unchanged: `packages/connector/src/creality/commands.ts`, `packages/connector/src/creality/filament.ts`.

Method: bounded source reads and `git grep`. `codegraph` is not initialized in this checkout and `gortex` was not started as an index writer, so no graph retrieval was used; the gap is reported rather than worked around. **No test was executed**: `node_modules` is absent from this worktree, so `ws` could not be resolved and no test runner could start. Every statement below is a traced code path, not an observed run.

## Property 1 — the real final send occurs only inside the guarded synchronous handoff

**Verified.**

`guardedExecute` (`control-driver.ts:459-495`) returns a frozen `{ send, waitForAcknowledgement }` pair. `send()` (`control-driver.ts:480-486`) is synchronous end to end:

- It re-checks `sent` and that the socket is still the one resolved before the handoff: `if (sent || readySocket(requestSignal) !== peer) throw failure()` (`:481`). `readySocket` (`:130-135`) calls `current()` (`:110-117`), which re-reads the stopped latch, the attempt signal and the live binding.
- It calls `capture(next, args, preflightMono)` (`:482`) with a monotonic sample taken at `:475`, before the handoff, so no injected clock call happens inside the interval. `capture` (`:400-410`) only mutates local fields.
- It sets `sent = true` (`:483`) and writes every pre-serialized frame through `writeFrame` (`:484`). It contains no `await`, no clock call and no `request.beforeSend()`.

Command frames cannot be written before the handoff: they are serialized at `:473` from `plan()` (`:296-362`), and the only `writeFrame` inside `plan()` is the `CREALITY_BOXES_REQUEST` slot read at `:328-331`. That read is a declared preflight read, matching `docs/architecture/creality-guarded-send-close.md`. `writeFrame` is otherwise reached only at `:454` (legacy) and `:484` (guarded `send`).

The dispatcher invokes `send` only through `guard.handoff(writer, permit, send)` (`pause-dispatcher.ts:1297`). The registry sets `writer.outcome = 'unknown'` and `sending = true` before the call and clears `sending` in a `finally` (`attempt-writer-registry.ts:172-177`); while `sending` is set, `writerOf` throws `'handoff stack active'` for any inspect, register, retain or proof consumption (`:56`, `:90`, `:238`). So nothing can mutate the writer from inside the interval.

The dispatcher's final cursor sample (`finalSendSample`, `pause-dispatcher.ts:1286`), `markWriteStarted` (`:1290`), `guard.issuePermit` (`:1295`) and `guard.handoff` (`:1297`) form one synchronous stack with no `await`, so no socket report can interleave between the cursor sample and the first frame. The pre-handoff `sentMono` therefore cannot admit a pre-send report: confirmation is frame-based against `sentFrame`, which `capture` records inside `send()` (`:408`), and the dispatcher independently requires `observation.sequence > cursor.sequence` and `observation.receivedMono > cursor.sentMono` against the later cursor (`pause-dispatcher.ts:1418`, `:1423-1425`).

A throw partway through a two-frame `set_speed` leaves the outcome `unknown` (`attempt-writer-registry.ts:172`), so a partial send is never certified as not-sent and is never retried.

**Contract dependency, not a defect.** The driver cannot itself prove that `send()` ran inside a handoff; a caller that invoked `send()` directly would still write. The registry catches that afterwards: `outcome` stays `'not-handed-off'` (`attempt-writer-registry.ts:109`) and `consumeProof` requires `writer.evidence?.outcome === 'unknown'` (`:241-243`). The property is enforced by the dispatcher and the registry, which is the documented split. `tests/node/creality-guarded-send-close.test.ts` covers a second `send()` call and an uncoordinated drain at `:344` and `:438`.

## Property 2 — asynchronous writers and callbacks are registered and drained on revocation and close

**Verified statically; one residual dependency is an evidence gap, not a code defect (finding 2).**

Every asynchronous child enters `pending` through `track()` (`control-driver.ts:118-123`), which attaches a settle handler in both directions, so no tracked promise is ever unhandled. The three entry points are `run()` (`:124-129`), `writeFrame()` (`:136-149`) and `wait()` (`:366-388`). The 30 s lifetime timer, the socket listeners and the abort handlers are all cleared on close (`:172-173`, `:153`, `:156-157`).

`close()` (`control-driver.ts:167-193`) is fail-closed and drains:

- Sets `stopped = true` (`:171`), clears the lifetime timer (`:172`) and the attempt abort listener (`:173`), clears `latest` (`:174`) and wakes the current wait (`:175`).
- Schedules socket close (`:176`) and resolves only after `Promise.allSettled([shutdown, closedStatus.promise, ...pending])` (`:179-185`).
- Throws if the socket close or the `publish(null)` rejected (`:181-182`), so a close that cannot succeed cannot report success. `tests/node/creality-guarded-send-close.test.ts:424` covers the rejection.

The `[...pending]` snapshot at `:179` is safe, which was the main hazard to check. `run()` tracks before calling `start()` (`:124-128`), so a `guardedExecute`, `sendLegacy` or `prepare` call made after close does add an entry after the snapshot — but every such body throws on its first synchronous step while `stopped` is set: `begin` calls `current()` (`:389-390`), `prepare` calls `current()` (`:524`), and `guardedExecute`'s action check either throws or falls through to `begin` (`:465-470`). Every write path checks `stopped` first, because `writeFrame` is reached only through `readySocket` (`:329`, `:449`, `:481`), and in `sendLegacy` the external `beforeSend()` is followed by a `stopped` re-check (`:450`). `wait` is reached only after `current()` or `readySocket`, or on the same synchronous stack. No live writer or timer can be added after the snapshot.

On the registry side, quiescence requires `cleanupStarted && pending === 0 && closeSettled` (`attempt-writer-registry.ts:62-64`). `closeSettled` is set only when the dispatcher's `closeBarrier` resolves (`:205`, `:211`), which happens at `pause-dispatcher.ts:1517` after `await closeDriverAttempt()` (`:1476`) reaches the router's `closeAttempt` (`pause-driver-router.ts:637-643`) and then this driver's `close()`. The attempt is registered with the guard before the coroutine starts (`pause-dispatcher.ts:928-945` precedes the coroutine at `:1070`), and every descendant runs under `guard.retain` (`:1078`, `:1140`, `:1231`, `:1265`, `:1299`), so the writer's own `pending` count covers verification, readiness, preparation, the guarded prepare-and-send, and the acknowledgement wait. A cancelled acknowledgement is converted by the `retain` wrapper (`pause-dispatcher.ts:940-953`) rather than poisoning the writer.

The remaining exposure is the socket write callbacks themselves: see finding 2.

## Property 3 — late acknowledgements cannot certify quiescence

**Verified.**

- `close()` sets `stopped` synchronously (`:171`). `onMessage` returns at `:256` before touching `latest` and re-checks `stopped` before publishing (`:276`); `closeSocket()` additionally removes the `message` listener (`:153`). `close()` clears `latest` (`:174`) and publishes `null` (`:187`). A report that arrives after close cannot reach the observation.
- A waiter rejects on close (`:374`), so no acknowledgement can settle after the latch.
- Confirmation is frame-based: `confirmed()` compares against `sentFrame` (`:222-235`), which `capture` records inside `send()` (`:482` to `:408`), so a report that predates the send cannot satisfy it. `confirmedMono` is latched once and cannot be re-armed.
- Quiescence is a registry decision that requires `closeSettled`; a late report has no path to set it. A handed-off write whose outcome was never consumed stays `outcome: 'unknown'` and `consumeProof` refuses it (`attempt-writer-registry.ts:241-243`), so an unconsumed send cannot be certified as not-sent either.

`tests/node/creality-guarded-send-close.test.ts:363` and `:409` cover a late callback that lands after the drain barrier, and `:424` covers a failed close.

## Property 4 — unsupported and reference-unqualified operations refuse before writing

**Verified for the ordering; two gaps in classification and policy.**

Refusals that classify correctly, all before any write:

- Unadvertised action: `guardedExecute` refuses at `control-driver.ts:465-469` before `begin()` and before `plan()`, as `CrealityRefused('unsupported-action')`. The dispatcher classifies it at `pause-dispatcher.ts:1442-1447` as `not-sent` / `unsupported-action` / `guard-denied` with the driver message. The dispatcher's own advertisement check at `pause-dispatcher.ts:1113` is a second, earlier gate.
- CFS: `plan()` refuses at `:315-319` when `cfsFeed !== true`, and `checkCrealityFeed` refuses unmapped models and non-idle feed state (`filament.ts:30`, `:104-108`, `:109-113`), both before the slot read at `:328`. The read is re-validated by `current()` (`:341`) and a second `checkCrealityFeed` (`:343-348`) before any command frame is built.
- `set_speed`: Sleep Mode and the F022 print-state gate refuse at `:305-311` before any frame; an unsupported level refuses as `CrealityRefused('unsupported-action')` inside `buildCrealitySpeedFrames` (`commands.ts:90-93`), which `plan()` returns at `:312` outside the wrapping catch.
- `load_filament` with `cfs_target`, or with an AMS HT tray id 128-135 that `ControlArguments` allows (`control-actions.ts:535-539`), refuses as `CrealityRefused('invalid-command')` in `filament.ts:96-103`.

Two gaps: argument-level refusals are misclassified (finding 1), and Creality has no qualification gate at all (finding 3).

## Legacy behaviour

**Preserved for send ordering and outcome classes; two deliberate changes, both required by the drain property.**

Against `a9635355^`, the base legacy order was `current()` then `request.signal.aborted`, then capture with a fresh `monotonicNow()`, then `transport.publish`, which re-checked `current()`, evaluated `request.beforeSend()` and sent every frame on the same stack. `sendLegacy` (`control-driver.ts:441-457`) keeps that order: `begin` (`:443`), `plan` (`:445`), `current()` (`:446`), aborted (`:447`), `capture(..., clock.monotonicNow())` (`:448`), `readySocket` (`:449`), `beforeSend()` with the stopped and aborted checks (`:450`), `sent = true` (`:452`), writes (`:453-455`), `acknowledge` (`:456`). One guard evaluation, same throw-on-refusal, same synchronous stack, one `set` frame per action.

Changes, all intentional:

1. `acknowledge` now awaits the socket write callbacks alongside the report wait (`:423-433`), where the base sent with no callback. This is what makes the legacy path drainable.
2. Legacy writes are tracked in `pending`, so `close()` drains them and `closeAttempt` may now wait up to about `timeoutMs` (5000 ms) or until the write callbacks fire. The base `close()` was `stop()` plus `transport.close()` and drained no child at all. This is the correction the qualification report required.
3. Legacy waits now reject on `requestSignal` abort, where the base relied on the socket error path.
4. `prepare()` now refuses a concurrent second call (`:525`) where the base refused only an already-prepared one. The router already serialises `prepare` per binding (`pause-driver-router.ts:592-596`).

Outcome classes are unchanged: a write error used to arrive as a socket error, then `stop`, then the wait rejected; it now rejects `acknowledge`. Both end `outcome-unknown`, because `permitted` is true. `pauseOnce` still drops `request.args` (`:501`) exactly as the base did.

## Findings

### 1. Medium — defect, pre-existing but now on the guarded path. Argument-level refusals lose their reason, and on the legacy path become `outcome-unknown`

Locations: `control-driver.ts:357-361`; `commands.ts:119`, `:127`, `:170`, `:175`, `:185`, `:195`, `:203`, `:217`, `:221`, `:246`, `:252`, `:268`, `:294`; `pause-dispatcher.ts:1301`, `:1442-1471`.

`buildCrealityCommand` throws plain `Error` for every argument-level refusal. `plan()` wraps it in `try { return [buildCrealityCommand(next, args)] } catch { throw failure() }` (`control-driver.ts:357-361`), which discards both the type and the message. The dispatcher classifies only `DriverRefusalError` as a precise `not-sent` with `error.refusal` and `error.userMessage` (`pause-dispatcher.ts:1442-1447`); anything else falls to `pause-dispatcher.ts:1462-1471`, which finalises `outcome-unknown` when `permitted || contractBroken || (driverCalled && !guardCalled)`, otherwise `not-sent` with reason `rpc-unknown`, and never carries a `userMessage`.

Traced reproductions, not executed:

- A signed `start_print` with `{ file: 'part.gcode', plate: 2 }` passes `ControlArguments` (`control-actions.ts:633-639`, where `plate` and `ams_mapping` are optional), passes `controlWithinLimits` (`control-limits.ts:18-38`, which only bounds temperature), passes the advertisement check (`pause-dispatcher.ts:1113`; `start_print` is in `CREALITY_ACTIONS` at `commands.ts:28`), then fails the `keys(['file'])` call at `commands.ts:125`, which throws a plain `Error` from the `keys` helper at `commands.ts:119`.
- A signed `set_fan` with `{ fan: 'controller_fan', percent: 50 }` passes `ControlArguments` (`control-actions.ts:596-602`, `fan: OutputName`, a `/^[A-Za-z0-9_]{1,64}$/` string at `:116`) and reaches the fan-type check at `commands.ts:246`.
- The temperature-cap throws at `commands.ts:175`, `:185` and `:195` are not reachable in production: no production caller sets `controlLimits`, so the defaults equal Creality's own caps.

Nothing is written in any of these cases: for non-CFS actions `plan()` is pure and runs before `readySocket` and before the handoff (`:472-476` guarded, `:445-449` legacy). The defect is classification.

The two paths differ in severity:

- **Guarded path:** `guardCalled`, `permitted` and `driverCalled` are all false and `receipt` is set, so the result is `not-sent` with reason `rpc-unknown` and no operator message. Safe, but the reason is lost.
- **Legacy path:** `driverCalled = true` is set at `pause-dispatcher.ts:1301` before `driver.execute` is called, so the same refusal yields **`outcome-unknown`** with reason `rpc-unknown`. Nothing was written, yet the signed result says the outcome is unknown, which forbids automatic retry and prevents an operator from distinguishing a clean refusal from an uncertain send.

Both halves predate `a9635355`: the same `catch { throw failure() }` is present in `a9635355^` at `control-driver.ts:282-286`, and the dispatcher's classification at `pause-dispatcher.ts:1462-1471` is unchanged. The guarded unit did not introduce this; it made the guarded path inherit it.

Smallest bounded fix, inside the owned file and with no packet change: in `plan()`, rethrow `CrealityRefused` unchanged and convert any other `buildCrealityCommand` throw into `new CrealityRefused('invalid-command', message)` instead of `failure()`. Add one guarded case and one legacy case to `tests/node/creality-guarded-send-close.test.ts`. A later unit may move the refusal type into `buildCrealityCommand` itself, but `commands.ts` is declared out of scope here.

### 2. Low — evidence gap, not a code defect. The write-callback drain rests on Node stream semantics that no test here exercises

Locations: `control-driver.ts:136-149`, `:150-166`, `:179`; `attempt-writer-registry.ts:62-64`, `:203-215`; `pause-dispatcher.ts:1476`, `:1517`; `package.json:69`, `packages/connector/package.json:18`.

`writeFrame` registers `peer.send(bytes, callback)` and tracks `callback.promise` (`:136-149`). `close()` awaits it (`:179`) before it can settle, and `closeSocket()` terminates the socket (`:150-166`). Every other wait in the driver is bounded: `resolveCrealityEndpoint` probes with a 3000 ms timeout, and the `wait()` timers are capped at 5000 ms (`:85`). The write callbacks are the only unbounded dependency in the drain.

The independent reviewer read the pinned `ws@8.23.1` source from an installed copy in a sibling worktree, without modifying it, and reports: with deflate off and a string payload the sender stays in `DEFAULT` state, so `send` goes straight to `socket.write(…, cb)` with no `ws`-level queue (`ws/lib/sender.js:566-573`); `terminate()` calls `this._socket.destroy()` (`ws/lib/websocket.js:513-524`); and a `send` on a non-OPEN socket routes its callback through `sendAfterClose` (`ws/lib/websocket.js:488-490`). This review did not independently verify those reads. What follows from them is that `ws` does not hold the callback; whether Node invokes every pending `socket.write` callback on destroy, for both `ws://` and `wss://`, is general Node behaviour that neither reviewer verified in this repository.

Failure direction, which is the important part: an uninvoked callback leaves `close()` unsettled, so `closeDriverAttempt()` never returns, `closeBarrier` never resolves (`pause-dispatcher.ts:924`, `:1517`), `closeSettled` stays false, `settle()` never marks quiescent, and `revokeAndDrain()` hangs. That fails safe — no false quiescence — but it is a liveness hazard on the revocation path. A `close()` that _rejects_ instead goes further: `closeDriverAttempt` poisons the guard and parks forever (`pause-dispatcher.ts:963-969`).

The existing evidence does not cover the pending-callback case. `tests/node/creality-guarded-send-close.test.ts` proves the drain only against a `FakeSocket` that the test itself drives through `finishWrites()` (`:43-45`, invoked at `:363` and `:392-423`). The two tests that use a real `ws` socket or the simulator — `tests/node/creality-file-journeys.test.ts:137` and `tests/node/creality-control-wiring.test.ts` — call `close()` only after the command is already acknowledged, so no write callback is pending at terminate.

Smallest bounded fix: none in the code. When final acceptance is permitted, add one simulator test that runs `close()` with a write still unflushed over a real `ws` socket and asserts `close()` settles. If a hard guarantee is wanted sooner, give the write-callback drain a bounded deadline inside `close()` so a still-pending callback makes `close()` reject rather than hang. Do not relax the quiescence predicate in `attempt-writer-registry.ts:62-64`.

### 3. Low to medium — policy gap, not a defect in this unit. Creality has no write-qualification gate

Locations: `pause-driver-router.ts:246-250`; `commands.ts:20-30`, `:40-42`; `config/creality.ts:22-26`.

The router advertises `CREALITY_ACTIONS` unconditionally for a Creality binding and adds `CREALITY_CFS_ACTIONS` only when `cfsFeed: true`. Sibling families gate writes on a qualification set: `phrozenQualifiedWrites`, `anycubicQualifiedWrites`, `halotQualifiedWrites`, `photonResinQualifiedWrites`, `flashforgeQualifiedWrites` (`pause-driver-router.ts:180-198`, `:220-226`, `:266`, `:275`, `:546-553`). Creality has no equivalent, and `supportedCrealityActions` ignores the model (`commands.ts:40-42`).

`docs/protocols/creality-commands.md` records that `set_speed` and the CFS pair have no hardware capture and that no physical acceptance is inferred from a simulator. CFS feed is at least opt-in through `cfsFeed`; `set_speed` is advertised and sendable for every model, with only the runtime Sleep Mode and F022 gates at `control-driver.ts:305-311`.

This review makes no claim about what a printer does with any of these frames. The gap is that the "reference-unqualified operations refuse before writing" property is not enforced for Creality at all, because no qualification set exists to enforce it.

Smallest bounded fix, if the owner wants one: decide separately whether Creality needs a `crealityQualifiedWrites` set, and if so gate `controls()` and `plan()` on it exactly as the sibling families do. Do not infer hardware acceptance from the simulator, and do not change the CFS owner opt-in.

### 4. Low — acceptance conflict. Qualification item 6 is now literally false

Locations: `docs/architecture/creality-guarded-send-close.md:66`; `control-driver.ts:418-435`, `:453-456`.

Qualification acceptance item 6 reads "Guard absent: legacy unchanged, one guard call and one `set` frame per action." The second half still holds. The first half does not: with the guard absent, legacy acknowledgement now waits for the socket write callbacks, legacy waits now reject on `requestSignal` abort, and legacy work is tracked in `pending`, so `closeAttempt` can now wait up to about 5000 ms where the base returned as soon as the socket closed.

The change is required for the drain property when one driver instance also serves guarded work, and outcome classes are unchanged. On a legacy-only path it only adds close latency.

Smallest bounded fix: no code change. Either amend item 6 to state the intended legacy delta, or record the acceptance of the change explicitly. The qualification report also lists router edits and production activation as prohibited (`creality-guarded-send-close.md:54`, `:69`), which is why finding 5 is a prerequisite rather than a defect.

### 5. Informational — activation prerequisite. The router does not forward the guarded seam

Locations: `pause-driver-router.ts:596-644`; `pause-control.ts:508-510`; `api-command.ts:507-512`; `docs/architecture/guarded-api-command-chain.md:56`.

`createPauseDriverRouter` returns `prepare`, `execute`, `pauseOnce`, `waitForPaused` and `closeAttempt`, and no `guardedExecute` or `guardedPauseOnce`, although every per-family driver it wraps does expose them. The guarded browser path needs a host-supplied driver: `browserDriver = input.guardedDriverFor ? input.guardedDriverFor(assignmentId, observe) : hold(libraryDriver)` (`pause-control.ts:508-510`). A host that wraps the router would have to reach into `attempt.driver.driver` itself.

Currently unreachable, and therefore a prerequisite rather than a defect:

- `guardedDriverFor` has no production caller; the only caller that sets it is `tests/node/pause-multi-assignment.test.ts`. So `guard` is undefined in production and the guarded branch stays dormant. This is already recorded at `docs/architecture/guarded-api-command-chain.md:56`.
- The API-originated path refuses outright when a guard is configured: `api-command.ts:507-512` returns `'guarded API dispatch unavailable'` before any dispatcher call. The router's missing members are therefore not reachable from the API path, and a guard cannot make API commands reject as `unsupported-action` at `pause-dispatcher.ts:602-610`.

Smallest bounded fix, when the activation seam is decided: add `guardedExecute` and `guardedPauseOnce` to the router that run the same advertisement and limits checks as `pause-driver-router.ts:595-620` and then delegate to the attempt's driver.

### 6. Low — defect. `closeSocket` leaks a listener when `terminate()` throws

Location: `control-driver.ts:150-166`.

`peer.once('close', closed)` is registered at `:161` before `peer.terminate()` at `:162`. If `terminate()` throws, the promise executor rejects and `closed` is never removed, so the listener is retained on a socket that is being abandoned. The `message` listener was already removed (`:153`) and `stopped` is already true, so no write and no publish can follow. The rejection itself is correct and fail-closed: `close()` rejects, and `closeDriverAttempt` then poisons the guard and parks (`pause-dispatcher.ts:963-969`), as tested at `tests/node/creality-guarded-send-close.test.ts:424`. The residue is a retained listener that keeps the peer reachable.

Smallest bounded fix: remove the `close` listener in a `finally` around `peer.terminate()`, or wrap `terminate()` in try/catch, remove the listener and rethrow.

### 7. Low — informational. `notify` is a single slot

Locations: `control-driver.ts:104`, `:293`, `:380`, `:384`.

`wait()` assigns the single `notify` slot, and `finish` clears it only when `notify === check`. Two concurrent waits would let the later one shadow the earlier, so `onMessage` would wake only the later and the earlier would fall back to its own timer. A wait left behind after `read` rejects inside `Promise.all` (`:333-336`) still holds the slot until `close()`'s `notify?.()` or its own ≤5 s timer, and it stays tracked in `pending`.

Not reachable as two concurrent waits on the guarded path: `attempted` (`:393`, `:398`) allows one attempt per connection, and `prepare` finishes before `begin`. Worth a comment or an assertion if that sequencing ever changes.

### 8. Informational. `guardedPauseOnce` and `pauseOnce` differ on `args`

Locations: `control-driver.ts:498-499` versus `:501`; `pause-dispatcher.ts:1266`.

`guardedPauseOnce` passes `request.args ?? {}` while legacy `pauseOnce` passes `{}`, as the base did. The dispatcher prefers `guardedExecute` when it exists (`pause-dispatcher.ts:1266`), so `guardedPauseOnce` is never called from the dispatcher, and `ControlArguments` forces `args: z.strictObject({})` for pause, resume and cancel. A direct caller passing extra arguments would hit `keys([])` and refuse before any write, but as a generic error (finding 1). Legacy behaviour is preserved.

### 9. Informational — documentation traceability. The qualification report's line anchors are stale

`docs/architecture/creality-guarded-send-close.md` cites pre-implementation line numbers: `:112-127`, `:117`, `:227-287`, `:291-307`, `:320`, `:380-383`, `:259`, and its "What can send after the final frame" section (`:24-26`, `:38`) describes the old `transport.publish` and `stop()` code. At HEAD `44ad558b` the corresponding code is `control-driver.ts:136-149` (`writeFrame`), `:150-166` (`closeSocket`), `:167-193` (`close`), `:296-362` (`plan`), `:366-388` (`wait`), `:110-117` (`current`) and `:480-486` (`send`).

The report is a pre-implementation qualification, so this is expected. Adding a short as-implemented anchor table would let later reviewers trace the claims without re-deriving them.

## Properties not verified

- **No test was executed, by either reviewer.** `node_modules` is absent from this worktree, so `ws` could not be resolved and no runner could start. No install was performed, per the read-only and no-heavy-work constraints of this task. The independent reviewer also declined to run `creality-speed-cfs`, `creality-commands`, `creality-control-wiring`, `e16-355` and `secure-creality-transport` for the same reason.
- **Node destroy semantics for pending `socket.write` callbacks** are unverified, for both `ws://` and `wss://` TLS; see finding 2.
- **Real-socket behaviour of the guarded path** is unverified. Every guarded assertion in `tests/node/creality-guarded-send-close.test.ts` runs against the `FakeSocket` and the injected `connectCreality` seam.
- **Graph navigation was unavailable.** `codegraph` is not initialized in this checkout and no index writer was started, so bounded source search was used throughout, by both reviewers.
- **Router integration of the guarded path does not exist** (finding 5), so it could not be reviewed.
- **Hardware acceptance is out of scope and is not claimed.** Nothing here establishes that any frame is accepted by a printer, whether buffered frames reach the printer before termination, whether `speedMode` is reported, or how CFS behaves physically. `docs/protocols/creality-commands.md` records that `set_speed` and the CFS pair have no hardware capture.

## Independent reviewer

The implementation was authored by `codex-3` / `gpt-6.1-sol`; the qualification report was authored by `minimax` / `m:minimax:MiniMax-M3.1-Flash:v:thinking`. An independent review was routed natively to `claudeAgent` / `claude-opus-5-5`, a family independent of both, in `isolation: "shared"` with a read-only brief.

Its verdict: properties 1 to 4 hold under static reading; the one reachable defect is the argument-refusal classification, which predates `a9635355`; production never activates the guarded path; and the `close()` snapshot hazard is refuted. It independently confirmed findings 1, 3, 5, 6, 7, 8 and 9, added the legacy `outcome-unknown` consequence in finding 1 and the acceptance-item-6 conflict in finding 4, downgraded the write-callback concern to an evidence gap after reading the pinned `ws` source, and confirmed that no path adds a live writer or timer after the `close()` snapshot.

Two points of difference were resolved in favour of the independent reviewer: the severity of finding 2 (Low, evidence gap, no code fix) and the reachability of the router gap from the API path (unreachable, because `api-command.ts:507-512` refuses first). One suggestion was adopted as optional hardening rather than a finding: call `current()` in `run()` before `track()`, so a post-close call cannot add to `pending` at all.

## Resource and cleanup report

- Baseline before work: 229 GiB available on the checkout filesystem; `git status --porcelain` empty; no test resources, containers, simulators or images were created. After work: 227 GiB available. The 2 GiB drift is not attributable to this task, whose only repository write was a 32 KiB Markdown file; the filesystem is shared with other concurrent worktrees.
- Task-owned temporary resources: only the directory `$ORQ_TMP` = `/home/cortexos/Developer/t3-cortexos/projects/Open3DFarmManager/.orq/tmp/review-creality-guarded-lifecycle-a1`, used as `TMPDIR` for every shell. The only content it acquired was a `node-compile-cache` directory (204 KiB) created by Node during this task's own `node` invocations; it was removed with the runtime trash command, leaving `$ORQ_TMP` empty.
- No installs, builds, simulators, containers, worktrees, branches, commits or test runs were performed. No heavy work was started, so no mid-task disk recheck was required.
- The only file authored is `docs/architecture/creality-guarded-lifecycle-review.md`. `git diff --check` on it, run with intent-to-add and then reverted, exits 0 with no whitespace findings; the index was restored to its prior untracked state. No other file was modified; no other agent's edits and no pre-existing dirty files were touched.
- The delegated reviewer read `ws@8.23.1` from an installed copy in a sibling worktree and changed nothing there. It ran in `isolation: "shared"` under a read-only brief, so it created no checkout to remove.
- Cleanup blocked: nothing.
