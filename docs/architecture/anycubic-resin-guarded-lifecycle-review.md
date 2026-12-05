# Anycubic resin guarded lifecycle review

Status: read-only review of the integrated implementation. No product or test file was changed; this document is the only artefact. No hardware, no simulator instance, no service, no browser and no suite was run.

Reviewed: commit `1742eab1` "feat(connector): prepare guarded P1 Max stop and drain close", on `orq/tpjl65/review-anycubic-resin-guarded-lifecycle-a1` at `44ad558b`.

Contract reviewed against: the `PauseDriver` guarded surface and guarded dispatch path (`packages/connector/src/control/pause-dispatcher.ts`), the writer registry (`packages/connector/src/control/attempt-writer-registry.ts`), the journal lifetime wrapper (`packages/connector/src/control/journal-lifetime.ts`), and the qualification report [resin-guarded-send-close.md](resin-guarded-send-close.md), whose acceptance paragraph (`:63`) is the yardstick.

## Method, scope and gaps

Read: `anycubic-resin/{session,control-driver,collection,qualification}.ts`, `control/{pause-dispatcher,attempt-writer-registry,journal-lifetime,driver-refusal}.ts`, `runtime/{pause-driver-router,pause-control,api-command}.ts`, the qualification report and the guarded-chain notes, and the tests `tests/node/anycubic-resin-prepared-send.test.ts`, `tests/node/anycubic-resin-session.test.ts`, `tests/node/anycubic-resin-runtime.test.ts`, `tests/node/pause-multi-assignment.test.ts`.

Navigation gap: CodeGraph 1.6.2 is installed, but this checkout has no index (`codegraph status --json` reported `initialized: false`). A read-only review must not become a second index writer in a checkout, so no index was built; navigation was bounded ripgrep plus exact file ranges, the same method the qualification report used. Gortex is present on the host and was not needed for these files. Line numbers are this checkout's.

Dependency facts were read from the installed sources, read-only, in the main checkout: `mqtt` 5.17.0 (`packages/connector/package.json:16`) and `mqtt-packet` 9.0.2.

**No test was executed.** This worktree has no `node_modules`, and installing dependencies or running a suite is outside a read-only review. Every statement about test behaviour below is from reading the test source, not from a run. No hardware acceptance is claimed or implied; no manufacturer or protocol fact is asserted beyond the cited repository sources.

Independent review: an independent cross-family reviewer was sought through the native delegate route and ran on `claudeAgent` / `claude-opus-5-5`, independent from the implementation thread's `codex-3` / `gpt-6.1-sol`. It read the same sources and the same mqtt build, wrote nothing and ran nothing. Its findings are folded in below and reconciled in [Independent cross-family review](#independent-cross-family-review). No family was bypassed and no fallback was used.

## Verdict

The four contract properties hold on the integrated code. Eight findings follow: one high, two medium, three low and two informational.

- The real final send happens only inside the guarded synchronous handoff. **Holds.**
- Asynchronous writers and callbacks are registered and drained on revocation and close. **Holds, except** one unregistered write (F6); F2 is closed below.
- A late acknowledgement cannot certify quiescence. **Holds.**
- Unsupported and reference-unqualified operations refuse before any control write. **Holds**; the refusal loses its typed reason on guarded pre-send failures (F7).

The guarded capability is **not activated in production**; that is a missing seam, not a defect (A1, A2). An independent cross-family reviewer reached the same four verdicts and the same three substantive defects; see [Independent cross-family review](#independent-cross-family-review).

## Findings

### F1 — medium — the prepared `send` closure is neither single-use nor invalidated

Locations: `packages/connector/src/anycubic-resin/session.ts:588-596` (`send()`), `session.ts:104-116` (`publish()`), `packages/connector/src/anycubic-resin/control-driver.ts:224-233` (`prepareSend` hands out `operation.send`), `packages/connector/src/control/pause-dispatcher.ts:1282-1297` (the only supported caller).

The registry does invalidate the _handoff_: `issuePermit` refuses a second permit (`attempt-writer-registry.ts:148-156`) and `handoff` throws unless the writer is `active` and the permit matches, then deletes the permit (`:163-179`). So no later write is possible through the contract, and the qualification criterion "a revoked writer leaves no later write" is met at the contract level.

The closure itself stays live and unguarded:

- Calling it after revocation or after `session.close()` publishes nothing, because mqtt 5.17.0 refuses first — `Client.publish` calls `_checkDisconnecting(callback)` while `end()` is in flight, and afterwards `_sendPacket` routes to `_storePacket`, which for QoS 0 with `queueQoSZero: false` (`session.ts:183`) invokes the callback with `Error('No connection to broker')`. `publish()` discards that error (`session.ts:112`, `() => finish()`), so the call **returns `undefined` and reports success** while nothing was written.
- It still sets `sent = true` and starts the acknowledgement timer (`session.ts:589-593`), so the attempt degrades to an uncertain stop instead of refusing.
- A second direct call publishes a second stop frame and overwrites `timer` (`session.ts:590-593`); the first timer's `waiter.finish` then clears the _new_ timer, so the acknowledgement timeout is cancelled as a side effect.

The safety property therefore currently rests on mqtt.js internals plus the transport being ended, not on this code. The existing test does not cover it: `tests/node/anycubic-resin-prepared-send.test.ts:146-148` proves only that a second permit cannot be issued; it never invokes `operation.send` directly.

One further consequence: a call after `close()` assigns `timer` (`session.ts:590-593`) after `waiter.finish` has already run at `session.ts:204`, so nothing ever clears it. That timer outlives the drain and fires into an already-resolved promise — detached work, not a write.

Reproduction: `const op = await s.prepare(); await s.revoke(); op.send()` — no throw, no publish, `sent` becomes true. Or `op.send(); op.send()` — two `print/stop` frames on the simulator's received record.

Smallest bounded fix, inside `send()` before `sent = true` (`session.ts:588`):

```ts
if (sent || closed || !connected) throw new Error('Photon stop unavailable')
```

Fully synchronous, so the enclosed interval keeps its no-await property, and it makes the closure single-use and self-invalidating. The independent reviewer proposed the softer `if (sent) return undefined` plus not arming the timer when `closed`; that also closes the gap, but a silent success is harder to diagnose than a refusal, so the throwing form is preferred here.

### F2 — high — closed: publish callbacks deferred to `drain` retain ownership until actual close

Resolution (2026-12-05): the session now owns each actual publish callback and its stream `drain` listener, following the integrated Bambu transport pattern. Close detaches those capabilities and settles their tracked finishers only after the real transport close; MQTT end errors still reject close and cannot certify quiescence. No timeout, missing callback or forced process exit supplies proof. Unsent prepared STOP resolves refused, sent STOP without a matching report stays uncertain, and a prior printer acknowledgement remains confirmed. Neither cancellation nor a late callback acknowledges a command or retries it.

The changed `tests/node/anycubic-resin-prepared-send.test.ts` exercises the real session and MQTT 5.17.0 over a controlled Duplex: real QoS0 callbacks deferred to drain, dropped drain, actual delayed stream close, late callback/report and outgoing-store close error. Existing guarded STOP payload, unsupported-action, unknown-no-retry and registry poison assertions remain. The historical diagnosis and alternatives below describe the reviewed pre-fix head; the owner authorized the callback ownership fix and corresponding assertion update in the F2 implementation task. Other findings and activation gaps remain outside this fix.

Locations: `session.ts:104-116` (a tracked promise resolved only by mqtt's callback), `session.ts:206-216` (`close()` resolves only when `pending === 0` after `transportClosed`), `control-driver.ts:269-272` (`close()` awaits `session.close()`), `pause-dispatcher.ts:963-969` and `:1476` and `:1517` (the registered close hook is `closeBarrier`, resolved only after `await closeDriverAttempt()`), `attempt-writer-registry.ts:62-86` (`settle` requires `closeSettled`).

Mechanism, from the installed library: `_writePacket` invokes a QoS-0 callback immediately after `writeToStream`, or defers it to `stream.once('drain', cb)` when the write returns false; `writeToStream` returns `stream.write(payload)`, so false means socket back-pressure. `end(force=true)` runs `_cleanUp(true)`, which calls `_flush()` — that only drains `this.outgoing`, i.e. QoS ≥ 1 message ids — and then `stream.destroy()`. A `drain` listener on a destroyed stream is never called.

Consequence: `pending` stays ≥ 1, so `session.close()` never settles, `revoke`'s close hook never settles, `closeSettled` stays false, and `waitForDrain` neither resolves nor rejects. Because `await closeDriverAttempt()` sits in the dispatcher's `finally` (`pause-dispatcher.ts:1476`) before `resolveResult` and `closeBarrier?.resolve()` (`:1516-1517`) and before `settleWork` (`:1523`), the command result, the attempt drain and `dispatcher.settled` all hang, with no error, no poison and no journal reason.

Reachability, two independent triggers:

- Any tracked publish — the preflight `status/query` (`session.ts:538`) or the stop frame (`session.ts:594`) — while the TLS socket is back-pressured. That is an unresponsive printer, which is exactly when a stop is attempted.
- No back-pressure needed: the packet limiter calls `socket.destroy()` with no error (`session.ts:157-159`), and the session's `connected` flag is only cleared by the asynchronous mqtt `close` event. A publish issued in that window — for example the collection's `send('print','query')` on a microtask continuation — writes to a destroyed stream, `writeToStream` returns false, and the callback waits for a `drain` that never comes.

This fails closed; it is an unbounded liveness defect, not a false-quiescence defect.

Fix, and a correction to this reviewer's first draft. Two bounded options exist, and they differ in which composition they help:

1. **Settle pending publish finishers at `transportClosed`** (proposed by the independent reviewer). Keep the publish finishers in a `Set`; inside `transportClosed.then(...)` in `close()` call every remaining finisher before checking `pending`. Once the socket has closed, the userland buffer is discarded and this client cannot send more bytes, so the callback proves nothing beyond the transport close. This removes the hang in both the registry composition and the dispatcher composition. It requires amending the assertion in `tests/node/anycubic-resin-prepared-send.test.ts:218-259`, which currently asserts that a held publish callback keeps the barrier pending. Amending an existing test assertion is an owner decision and outside this review.
2. **Bound the wait and fail closed** (this reviewer's first draft). A close-drain deadline that rejects the close promise converts the silent hang into a recorded failure. Correction: in the dispatcher composition this does **not** make `waitForDrain` reject. The registered close hook is `closeBarrier.promise` (`pause-dispatcher.ts:937`), and `closeDriverAttempt` swallows a driver-close rejection, calls `guard?.poison(error)` and then deliberately never returns (`pause-dispatcher.ts:963-969`). So the outcome becomes a poisoned guard plus a deliberate fail-closed hang — better diagnosed, still a hang. In the registry composition the drain does reject, as `tests/node/anycubic-resin-prepared-send.test.ts:198-216` shows.

Option 1 is the one that removes the hang; option 2 only makes it diagnosable. Either way the constant or the amended assertion needs an owner decision, and neither may be applied by this review.

### F3 — medium — a guarded close tears down the broker session shared with the collection, including for preparations that produced no closure

Locations: `control-driver.ts:220-222` (`guardedAttempt = true` before `await session.prepareStop`), `control-driver.ts:269-272` (`close()` awaits `session.close()`), `session.ts:187-225`, `packages/connector/src/anycubic-resin/collection.ts:10-17`, `:59-65`, `:111-131`.

Effect: ending the session ends the one LAN client the collection shares. The collection's next `publish(session)` throws `Photon session returned no current status` (`collection.ts:64-65`), so it reports the printer unavailable and bumps the epoch (`collection.ts:116-119`), deletes the session (`:121`), waits `PHOTON_RESIN_RECONNECT_MS` = 30 s (`:17`, `:126`) and reopens. Status, camera and `controls()` are gone for that window, and the code's own comments say reopening fights Photon Workshop because the broker accepts one client with the issued ID (`collection.ts:13-17`, `session.ts:174-176`).

This is load-bearing, not gratuitous: `publish()`'s callback promise is tracked only by the session (`session.ts:104-116`). The registry retains driver-level work only (`attempt-writer-registry.ts:119-146`), and the stop frame is written inside `handoff` (`:174-178`) without being retained, so ending the transport is the only mechanism that makes the barrier cover a pending publish callback. That is what `tests/node/anycubic-resin-prepared-send.test.ts:218-259` exercises.

Two aggravations:

- The bounded unit owned `session.ts` and `control-driver.ts` only ([resin-guarded-send-close.md](resin-guarded-send-close.md):55), and the report states the session "is shared with the collection and never closed" (`:43`). The behaviour change lands on `collection.ts`, which the unit declared out of scope, and no test covers the collection's reaction.
- `guardedAttempt` is set before preparation, so a preflight failure — for example `The printer sent no fresh status` (`session.ts:538-539`, exercised by `tests/node/anycubic-resin-prepared-send.test.ts:301-314`) — also tears the shared session down even though no closure ever existed.

Smallest bounded fix, both inside the two owned files: set `guardedAttempt` only after `prepareStop` resolves (`control-driver.ts:221-222`), and add a session-level `drain()` that finishes the waiters and awaits `pending === 0` without calling `client.end`, which `close()` awaits when no closure was handed out. The barrier stays sound for a real closure and the outage disappears for refused preparations.

### F4 — low — no re-validation at the handoff; the captured frame can target a stale job

Locations: `session.ts:540-556` (`taskId` and the frame are captured during preparation), `session.ts:588-596` (`send()` re-checks nothing), `session.ts:386-395` (`refresh()` publishes queries without consulting `controlling`), `collection.ts:111-113` (the collection polls `refresh()` concurrently with a control attempt).

Between preparation and the handoff the collection can apply a new report and change `readings.job`, so the stop frame can carry a stale `taskid`. The legacy path re-checks immediately before the publish and after `authorize()` (`session.ts:613-621`).

Smallest bounded fix, synchronous so the enclosed interval is preserved, in `send()` before `publish`:

```ts
const job = readings.job
if (
  !job ||
  !stoppable(job) ||
  job.taskId !== taskId ||
  job.filename !== filename
)
  throw new Error('Photon stop unavailable')
```

### F5 — low — `sentMono` is captured at preparation, not at the send

Locations: `control-driver.ts:223` (guarded) against `control-driver.ts:182` (legacy); gate at `control-driver.ts:253`.

The guarded path makes `latest.receivedMono < sentMono` a weaker gate than the legacy path. It is not exploitable through the dispatcher: the dispatcher's own cursor is sampled at the final send (`pause-dispatcher.ts:890-894`, used at `:1286`), and `waitForPaused` also requires `latest.sequence > request.after.sequence`, `latest.connectionGeneration === request.after.connectionGeneration`, `latest.receivedMono > request.after.sentMono` (`control-driver.ts:250-253`) and `cancelled` (`:247`), which only becomes true after a confirmed acknowledgement.

Optional fix: capture `sentMono` inside the closure, or drop the now-redundant gate.

### F6 — informational — `client.subscribe` is an untracked transport write and its handler ignores `closed`

Locations: `session.ts:353-358`.

Not reachable today (`reconnectPeriod: 0`, `manualConnect: true`, and it runs before any control attempt), but it is the one write path that `track()` does not cover.

### F7 — low — guarded pre-send failures lose their typed refusal

Locations: `session.ts:533`, `:539`, `:548` (`prepareStop` throws plain `Error`s), `control-driver.ts:222` (`prepareSend` does not translate them), `pause-dispatcher.ts:1462-1471` (the non-refusal branch), against `control-driver.ts:186-192` (the legacy path's `DriverRefusalError('state', reason)`).

`prepareStop` reports its three pre-send failures — `Photon stop unavailable`, `The printer sent no fresh status`, `The printer reports no matching stoppable job` — as plain errors. The dispatcher's catch therefore finalises them as `not-sent` with reason `rpc-unknown`, where the legacy path maps the same situations to a typed `state` refusal. The operator loses the reason, and the journal records `rpc-unknown` for a condition that was never an unknown outcome.

Smallest bounded fix: catch inside `prepareSend` and rethrow as `DriverRefusalError('state', message)`. Safe, because only a `status/query` was published before the throw — the same frames the legacy path publishes before refusing.

### F8 — informational — the stop frame's `timestamp` and `msgid` are captured during preparation

Locations: `session.ts:550-556` against the legacy path, which captures them at send time (`session.ts:265-274`).

This follows from the contract: `handoff` requires bytes prepared already (`attempt-writer-registry.ts:158-161`). No claim is made here about how the printer treats timestamp age.

## What was checked and found correct

**The real final send occurs only inside the guarded synchronous handoff.** In the guarded path the only stop publish is `session.ts:594`, reached through the frozen object returned by `prepareStop` (`session.ts:587-598`) and handed to `guard.handoff(writer, permit, send)` at `pause-dispatcher.ts:1297`. The closure is the actual send, not a pass-through wrapper. A guard-enabled dispatch cannot fall back to the legacy asynchronous path: `pause-dispatcher.ts:601-611` rejects with `unsupported-action` when neither `guardedExecute` nor `guardedPauseOnce` exists, and the legacy branch at `:1300-1318` runs only when `guard` is undefined. `guardCalled` is set at `:1285`, so a failure after that point finalises as `driver-contract` rather than as a silent legacy send (`:1321-1324`).

**Asynchronous writers and callbacks are registered and drained, with F2 and F6 as the exceptions.** Every printer write goes through the tracked `publish()` (`session.ts:104-116`); `control()` tracks its operation (`session.ts:418`); `prepareStop` tracks both its preparation and the acknowledgement (`session.ts:536`, `:579`); `close()` finishes every waiter and its timer before ending the transport (`session.ts:204`); the driver's poll interval and 30 s lifetime timer are cleared synchronously in `stop()` (`control-driver.ts:111-119`); and the registry retains driver-level work (`attempt-writer-registry.ts:119-146`) and seals the writer before requesting cancellation (`:182-215`).

**A late acknowledgement cannot certify quiescence.** `client.on('message')` returns early once `closed` (`session.ts:305-311`); `close()` finishes every waiter with `undefined` before ending the transport (`session.ts:204`), so the acknowledgement resolves as uncertain and never as confirmed; `close()` resolves only after the real socket close (`session.ts:212`) with `pending === 0`; the registry additionally requires `cleanupStarted && pending === 0 && closeSettled` (`attempt-writer-registry.ts:62-86`); and `consumeProof` re-checks identity and `outcome === 'unknown'` (`:233-250`). A late report can neither resolve the acknowledgement nor satisfy the drain.

**Unsupported and reference-unqualified operations refuse before any control write.** Qualification and action checks precede any stop frame in both paths (`control-driver.ts:155-174` legacy, `:204-219` guarded); the shipped qualification list is empty (`qualification.ts:22-23`); the router refuses before reaching the driver (`pause-driver-router.ts:594-619`); and a typed `DriverRefusalError` thrown before the permit keeps its own reason, because `guardCalled` is still false (`pause-dispatcher.ts:1447-1461` against `:1285`). The only frames published before a refusal are the `prepare()` refresh queries, identical to legacy; `tests/node/anycubic-resin-prepared-send.test.ts:261-282` asserts no non-query `print/*` frame.

**Legacy behaviour is preserved.** `stopPrint` keeps its order — fresh status, job checks, `authorize()`, then the publish with no await in between (`session.ts:606-637`); the packet, topic and qos are unchanged and asserted (`tests/node/anycubic-resin-prepared-send.test.ts:124-138`); the legacy router path still publishes exactly one stop after `beforeSend()` returns true (`tests/node/anycubic-resin-runtime.test.ts:208-225`), with `['status/query', 'print/stop']` ordering (`tests/node/anycubic-resin-session.test.ts:442-445`); and the legacy path still refuses with no write when `beforeSend()` returns false (`tests/node/anycubic-resin-runtime.test.ts:199-204`). The only legacy-visible changes are that `send()` now passes a callback to `client.publish` — no wire change under `queueQoSZero: false` — and that legacy writes are now counted in `pending`.

## Missing activation, not defects

- **A1.** `guardedDriverFor` has no production caller: `runtime/agent.ts:1319-1338` calls `runPauseControl` without it, so `runtime/pause-control.ts:239` leaves `guard` undefined and `pause-control.ts:508-510` falls back to the legacy `hold(libraryDriver)`. The only `guardedDriverFor` user is `tests/node/pause-multi-assignment.test.ts`. The dispatcher therefore always takes the legacy branch. This is already recorded in [guarded-api-command-chain.md](guarded-api-command-chain.md):56.
- **A2.** `runtime/pause-driver-router.ts:586-634` exposes `prepare`, `execute`, `pauseOnce`, `waitForPaused` and `closeAttempt`, and does not forward `guardedExecute` or `guardedPauseOnce`. A wired `guardedDriverFor` that returned the router would be rejected at `pause-dispatcher.ts:601-611`. The guarded composition must supply the family driver directly, as the test does with `fixed.driver` (`tests/node/anycubic-resin-prepared-send.test.ts:76-83`).

Until both seams are decided, the resin guarded path is inert and unselectable, and no resin write is reachable in production at all, because the shipped qualification list is empty and only an injected `photonResinQualifiedWrites` (`agent.ts:258`, `:1336-1338`) enables it.

## Test coverage gaps

In `tests/node/anycubic-resin-prepared-send.test.ts`:

- No test invokes `operation.send()` directly after revocation or after `session.close()`; `:146-148` proves only that a second permit cannot be issued (F1).
- No test invokes `operation.send()` twice, so the double publish and the timer clobber are uncovered (F1).
- No test covers a publish callback deferred to `drain` that never fires; `:218-259` defers the callback by hand, which is the case that does settle (F2).
- No test changes the job between preparation and handoff (F4).
- No test asserts that the collection's concurrent `refresh()` writes during a guarded attempt are drained, or that a guarded close leaves the collection able to recover (F3).
- No test asserts that a guarded preflight failure avoids the shared-session teardown (F3).
- No test asserts the typed refusal of a guarded pre-send failure (F7).

Gaps identified by the independent reviewer:

- **No dispatcher-level test exists.** Every test drives the registry by hand. Nothing covers `createPauseDispatcher` with a guard and this driver, the `markWriteStarted` → `issuePermit` → `handoff` order, the `closeBarrier` → `closeAttempt` → `session.close()` chain, or the refusal mapping.
- No test of a guarded `cancel` while unqualified: `setup()` always injects the qualification (`:57-63`), and the shipped empty list is only exercised on the legacy path (`tests/node/anycubic-resin-runtime.test.ts:166`). `guardedPauseOnce` is never called.
- The refusal test (`:261-282`) counts only `^print/(?!query)` frames, not "no frames at all", and does not cover "no stoppable job" or a mismatched filename in the guarded path.
- No late-acknowledgement test: nothing sends a `stoped` report after `commandTimeoutMs` or after close and asserts the result stays uncertain and the drain proof is unaffected.
- No test for `send()` after the session closed between preparation and handoff, for example on network loss.
- `:284-299` asserts `poisoned` only because the raw `guard.retain` poisons on the second `prepare` rejection. The dispatcher's own `retain` wrapper (`pause-dispatcher.ts:947-961`) converts a rejection into a fulfilled `{ ok: false }` for the registry and rethrows afterwards, so it does **not** poison. That assertion does not reflect production semantics.

## Independent cross-family review

An independent reviewer ran on `claudeAgent` / `claude-opus-5-5` against the implementation thread's `codex-3` / `gpt-6.1-sol`, read-only, with no build, no test run and no file written. It read the same sources and the same mqtt 5.17.0 build.

**Agreement.** It independently reached the same four property verdicts, and the same three substantive defects: the never-settling drain (its A1, this document's F2), the shared-session teardown including when nothing was handed off (its A2, F3), and the closure that is neither one-shot nor `closed`-aware (its A4, F1). It also independently confirmed the missing activation (its (b), A1 and A2 here), the legacy preservation, and that uncertain stops are never resent.

**It added what this review missed.** The second F2 trigger — the packet limiter's `socket.destroy()` at `session.ts:157-159` while `connected` is still true — which makes the hang reachable without back-pressure; F7, the loss of the typed refusal on guarded pre-send failures; F8, the preparation-time `timestamp` and `msgid`; the post-close timer that outlives the drain in F1; the dispatcher-level test gap; and the `poisoned` assertion in `:284-299` that the dispatcher's `retain` wrapper does not reproduce. All were verified against the source before being folded in.

**Disagreements, recorded rather than smoothed over.**

- _Severity of the drain hang._ This review rates it high, the independent reviewer medium. Both agree on the mechanism and that it fails closed. The high rating stands because it stalls the journal row, the public reply, the assignment slot and `dispatcher.settled` with no error and no reason.
- _Severity of the closure gap._ This review rates F1 medium, the independent reviewer low, on the grounds that the registry's single permit is the real invalidation the acceptance criteria require. This review keeps medium because the closure itself reports success for a call that wrote nothing.
- _The fix for the drain hang._ The independent reviewer proposed settling pending publish finishers at `transportClosed` and amending test `:218-259`; this review first proposed a deadline that rejects. Corrected above: the deadline does not make `waitForDrain` reject in the dispatcher composition, because `closeDriverAttempt` poisons and deliberately never returns (`pause-dispatcher.ts:963-969`). The independent reviewer's option is the one that removes the hang in both compositions, at the cost of amending an existing test assertion. That trade-off is an owner decision.

**Also confirmed by the independent reviewer, and worth recording.** mqtt-packet corks the stream and uncorks on `nextTick`, so the TLS write of an already-buffered frame happens one tick after `handoff` returns, and the QoS-0 callback fires before the bytes reach the socket. Settling that callback is therefore not proof of a write; the drain correctly waits for the socket's `close`, and `destroy` discards the corked buffer. Bytes already in the kernel buffer may still leave after `close`; those are the handed-off bytes, already recorded as outcome `unknown`, not a new write.

## Resource cleanup

Only this document was created. Temporary work used the task-owned `$ORQ_TMP` directory, which was created empty and left empty; no container, image, volume, network, worktree, branch, commit, simulator instance or background process was created, and no other checkout, index or daemon was modified. Dependency sources in the main checkout were read only. The independent reviewer was delegated read-only: it wrote no file, created no resource and ran nothing. Baseline free disk was 229 GiB and no heavy work ran, so no disk re-check was required. No test was executed, so no test-owned resource exists to remove.
