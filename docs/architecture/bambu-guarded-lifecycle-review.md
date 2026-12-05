# Bambu guarded lifecycle review

Read-only review of the integrated Bambu guarded control implementation against the actual
`PauseDriver` contract and against its own qualification report.

- **Checkout:** `orq/tpjl65/review-bambu-guarded-lifecycle-a1`, head `44ad558b`
- **Implementation under review:** `b9cdf21c` — _fix(bambu): enclose guarded sends and drain attempt close_
  (confirmed ancestor of head)
- **Qualification report reviewed against:** `docs/architecture/bambu-guarded-send-close.md`
- **Contract:** `PreparedPauseDriver` / `GuardedSend` in `packages/connector/src/control/pause-dispatcher.ts`,
  `packages/connector/src/control/attempt-writer-registry.ts`, `packages/connector/src/control/journal-lifetime.ts`
- **Scope:** read-only source inspection and bounded inspection of existing tests. No product or test file was
  edited. No hardware, service, browser, simulator or suite run was performed. No manufacturer fact is asserted
  and no hardware acceptance is claimed anywhere in this document.

## 1. Method and verification gaps

Navigation was bounded to exact file paths and exact line ranges. Three navigation aids were checked and two
were unusable; this is recorded rather than papered over.

| Aid                   | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gortex                | **Unavailable for this checkout.** `gortex status` returned `daemon unresponsive: "status" got no response within 30s`. `gortex repos` shows only the base checkout `Open3DFarmManager`, indexed at `53397c9a40bb`, last indexed `2026-12-01`, freshness `stale`. `gortex repos explain-view <worktree>` reported `the checkout has no route, so the base corpus answers`, i.e. a different, stale head would answer. `gortex query symbol openFixedBambuControl --index <worktree>` returned `Error: search_symbols: context deadline exceeded`. The worktree was deliberately **not** added with `gortex track`: that mutates the shared daemon's tracked set and starts an index writer, which is out of scope for a read-only review. |
| CodeGraph 1.6.2       | **Present but not initialised.** `codegraph status --json` returned `{"initialized":false}`. `.codegraph` is not covered by an ignore rule (`git check-ignore .codegraph` matched nothing), so building an index would add untracked files to this worktree. Bounded exact-file reads were sufficient, so no index was built.                                                                                                                                                                                                                                                                                                                                                                                                             |
| Bounded source search | **Used.** `grep` for the contract symbols plus exact-range reads of the eight in-scope source files, the two contract files, the qualification report and the bounded test file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

**Tests were inspected, not executed.** This worktree has no installed dependencies
(`node_modules` absent at the root and at `packages/connector`). Running
`tests/node/bambu-guarded-send.test.ts` would require an install, which is outside a read-only review.
Every statement below about test coverage is therefore a statement about what the test source asserts,
not about an observed pass.

**One read outside the worktree.** `mqtt` is pinned to `5.17.0`
(`packages/connector/package.json:16`, `package-lock.json:6604-6607`) but is not installed here. The
installed copy in the main project checkout
(`node_modules/mqtt/dist/mqtt.js`, version confirmed `5.17.0`) was read to establish publish, write,
disconnect and forced-end semantics. That is dependency-source reading, not a product edit.

## 2. Activation status: missing activation, not a defect

Two independent gates keep the guarded Bambu path out of production. Neither is a defect.

**A1 — The router does not forward the guarded surface.**
`packages/connector/src/runtime/pause-driver-router.ts` returns `prepare`, `controls`, `execute`,
`pauseOnce`, `waitForPaused` and `closeAttempt`. The file contains no occurrence of `guarded`, so
`guardedExecute` and `guardedPauseOnce` are never forwarded even though both are optional members of
`PreparedPauseDriver` (`pause-dispatcher.ts:271-284`). With a guard present, the dispatcher therefore
refuses every non-`clear_hold` action as `unsupported-action` (`pause-dispatcher.ts:601-611`).

**A2 — Production does not open a guard at all.**
`runPauseControl` opens the guarded journal only when `input.guardedDriverFor` is supplied
(`packages/connector/src/runtime/pause-control.ts:239-246`) and selects `browserDriver` accordingly
(`pause-control.ts:508-510`). The source comment at `pause-control.ts:155` states
`Optional guarded composition. Production uses the existing router.` No production caller supplies
`guardedDriverFor`; only `tests/node/pause-multi-assignment.test.ts` does. Production Bambu control
therefore runs the legacy `execute` path (`pause-dispatcher.ts:1300-1319`).

**Consequence.** The Bambu guarded implementation is reachable only by calling
`openFixedBambuControl(...).driver.guardedExecute` directly, which is what
`tests/node/bambu-guarded-send.test.ts` does. This matches the qualification report's own scope note
(`bambu-guarded-send-close.md` §7): every action is unavailable for real because the capability stays
unselectable in production. Finding **F5** below is latent _because of_ A1 and A2, but it is a defect in
the driver contract, not part of the activation.

## 3. Requirement-by-requirement verdict

| #   | Requirement                                                                               | Verdict                                                                                                      |
| --- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1   | Real final send occurs only inside the guarded synchronous handoff                        | **Holds** (§4, V1–V3)                                                                                        |
| 2   | All asynchronous writers and callbacks are registered and drained on revocation and close | **Holds with gaps** — F1, F2, F3, F4, F10, F11                                                               |
| 3   | Late acknowledgements cannot certify quiescence                                           | **Holds** (V5, V6)                                                                                           |
| 4   | Unsupported and reference-unqualified operations refuse before writing                    | **Holds at the dispatcher and router; the driver itself is wider** — F5                                      |
| 5   | Legacy behaviour preserved                                                                | **Preserved except the intentional close changes and two error/strictness differences** — §5, F6, F7, F8, F9 |

## 4. What was verified as correct

**V1 — There is exactly one write site.**
`client.publish` appears once in the Bambu control transport, inside the prepared `send()` closure
(`bambu/control-transport.ts:345-354`). `preparePublish` validates, serialises, size-checks and
registers without writing (`control-transport.ts:309-337`). The legacy `publish()` wrapper
(`control-transport.ts:364-373`) drives the same closure, so there is no second write path.

**V2 — The production write happens inside the guarded synchronous interval.**
The dispatcher's only use of the prepared `send` is `guard.handoff(writer, permit, send)`
(`pause-dispatcher.ts:1282-1297`). `handoff` requires an active writer and a matching permit, sets
`outcome = 'unknown'` _before_ invoking the send, and holds `sending = true` across it
(`attempt-writer-registry.ts:163-179`), which makes `writerOf` throw so no register, retain,
`issuePermit`, inspect or revoke can interleave. `lifetime.handoff` additionally refuses a non-active
writer (`journal-lifetime.ts:126-140`).

**V3 — No write can follow stop or close.**
`preparePublish` refuses when `stopped` or `!client.connected` (`control-transport.ts:316-322`). A
`send()` issued after `client.end` began is caught by MQTT.js `_checkDisconnecting`
(`mqtt/dist/mqtt.js:16092-16101`); a `send()` issued after a disconnect is caught by `_storePacket`,
which for QoS 0 with `queueQoSZero: false` — set at `control-transport.ts:220` — calls back with
`No connection to broker` (`mqtt.js:16391-16404`). Both reject through the registered callback at
`control-transport.ts:349-353` without writing bytes. The transport's `stopped` flag is set at the top
of `close()` (`control-transport.ts:224-225`) and `stop()` in the driver always aborts the controller
that the transport listens on (`control-driver.ts:106`, `control-transport.ts:303-307`), so `stopped`
implies a close has begun.

**V4 — Registration precedes every child, and every child is drained.**
The dispatcher retains `driver.prepare` (`pause-dispatcher.ts:1231`), `guardedExecute` (`:1265`) and
`waitForAcknowledgement` (`:1299`); `retain` increments `pending` synchronously before starting the work
(`attempt-writer-registry.ts:119-146`). The driver registers each `wait()` child
(`control-driver.ts:255`) and the acknowledgement `completion` (`control-driver.ts:326`) in `children`,
and drains a snapshot in `close()` (`control-driver.ts:397-401`). The transport registers each prepared
completion in `pending` before exposing `send()`, and cancels the unsent ones on close
(`control-transport.ts:329-337`, `:227-228`). The claim (`claimCommand`,
`pause-dispatcher.ts:1148-1194`) precedes both `prepare` and `guardedExecute`, so the dispatcher's
`finally` always reaches `closeDriverAttempt` and no prepared publish can outlive its attempt.

**V5 — A late acknowledgement cannot certify quiescence.**
`settle()` requires `cleanupStarted && pending === 0 && closeSettled`
(`attempt-writer-registry.ts:62-86`). `handoff` sets `outcome = 'unknown'` before the write, and
`consumeProof` requires `evidence.outcome === 'unknown'` (`:233-250`). The acknowledgement is itself a
retained child, so quiescence needs the publish callback, the report wait and the transport close to
have all settled. Three independent barriers: the guard's `pending`, the driver's `children`, and the
transport's `pending`.

**V6 — There is no revocation window between the handoff and retaining the acknowledgement.**
`guard.handoff(...)` (`pause-dispatcher.ts:1297`), `extendResultWait(finalSample)` (`:1298`) and
`retain(waitForAcknowledgement)` (`:1299`) run on one synchronous stack with no `await` between them,
so `pending` cannot be observed at zero while an acknowledgement is outstanding.

**V7 — Unsupported and reference-unqualified operations refuse before any write, at the boundaries.**
The dispatcher refuses unadvertised actions _before the claim_ using `driver.controls`
(`pause-dispatcher.ts:1109-1128`); the router re-checks in `execute`
(`pause-driver-router.ts:595-619`). `buildBambuCommand` throws for an unknown action
(`bambu/commands.ts:262`) and `preflight` converts that into a refusal before
`transport.preparePublish` is reached (`control-driver.ts:283-306`). A chamber setpoint on a model with
no known chamber limit refuses because `bambuChamberMaxC` returns `undefined` and `buildBambuCommand`
falls back to `max = -1` (`commands.ts:41-44`, `:117-126`).
`tests/node/bambu-guarded-send.test.ts:223-233` asserts that no frame is produced for `config_write`.

**V8 — Legacy ordering is preserved.**
Legacy `send()` is `preflight` → `current()` → `beforeSend()` → `preparedSend.send()` →
`waitForAcknowledgement()` (`control-driver.ts:347-357`). That matches the pre-commit order, where
`publish(request, () => { current(); return !request.signal.aborted && request.beforeSend() })` ran
`preparePublish` → `current()` → `request.beforeSend()` → write. The `||` at `control-driver.ts:354`
short-circuits exactly as the legacy `&&` did, so `beforeSend` is not consulted once the signal is
aborted.

## 5. Legacy behaviour: what changed

Diffing `b9cdf21c` against its parent, the only behavioural changes on the legacy path are:

1. `transport.close()` now waits for retained children and for in-flight publish callbacks before
   settling (`control-transport.ts:236-242`), where the legacy version settled as soon as the
   `client.end` callback fired. This is required by the guard's contract and by the qualification
   report's own acceptance criterion that a delayed close must prevent quiescence.
2. `transport.close()` now rejects on a close failure instead of discarding it
   (`failClose`, `control-transport.ts:232-235`, `:241`, `:245`). Also required: the guard must poison
   on a real close failure. See **F3** for the consequence in the unguarded production path.
3. Driver bookkeeping (`action`, `sent`, `reply`, `sentSequence`, `sentMono`) moved from before the
   transport prepare into the `send()` closure (`control-driver.ts:337-341`). See **F6** — this
   deviation from the report's literal wording is correct and should be recorded, not reverted.
4. `preparePublish` gained the `pending.size >= limits.maxInflight` refusal
   (`control-transport.ts:320`). See **F7**.
5. **A denied legacy attempt now fails with a different error.** The pre-commit `publish` threw
   `'Bambu request denied'` when `beforeSend()` was not `true`
   (`control-transport.ts:367`, retained in the legacy wrapper); the new `send()` throws
   `failure()`, i.e. `'Bambu control unavailable'` (`control-driver.ts:354`). Nothing in the dispatcher
   classifies on that message — it classifies on outcome — so this is observable only in logs and in any
   caller that matches the string.
6. **The `beforeSend` check relaxed from `=== true` to truthy.** Pre-commit:
   `if (beforeSend() !== true) throw …`. Now: `if (request.signal.aborted || !request.beforeSend())`
   (`control-driver.ts:354`). A truthy non-`true` value was denied before and is accepted now. The only
   production `beforeSend` is `legacyBeforeSend` (`pause-dispatcher.ts:905-924`), which returns a
   boolean, so this is unreachable in practice.

No legacy payload shape, timeout classification, reply classification or `waitForPaused` behaviour
changed.

## 6. Findings

### F1 — High — Unbounded close hang when a sent publish callback was deferred to `drain`

- **Locations:** `bambu/control-transport.ts:239` (`void Promise.all([...pending]).then(settle, failClose)`),
  `control-transport.ts:345-354` (publish callback), `bambu/control-driver.ts:398-403` (`close()`).
- **Mechanism.** MQTT.js `_writePacket` registers `this.stream.once('drain', cb)` when `writeToStream`
  returns false (`mqtt/dist/mqtt.js:16320-16333`). A forced `client.end(true, …)` runs
  `_cleanUp(true, …)`, which calls `this.stream.destroy()` (`mqtt.js:16139-16174`). `drain` never fires
  on a destroyed stream, so that publish callback is never invoked. The transport's `pending` set keeps
  the completion, so `Promise.all([...pending])` never settles and `done` never settles.
- **Consequence.** `transport.close()` and `driver.close()` never settle; the guard's close hook never
  settles; `waitForDrain` never resolves; `revokeAndDrain()` hangs. The journal is neither closed nor
  poisoned. This is fail-closed in the narrow sense that quiescence is never certified, but it is an
  unbounded hang rather than a refusal. Every other wait in this path is bounded — `timeoutMs` is at most
  5000 ms for this driver and the attempt lifetime is 30 s (`control-driver.ts:111`). The acknowledgement
  timer does not bound it either: `wait()` is only created _after_ `await preparedSend.completion`
  (`control-driver.ts:309-310`), so nothing is armed while the publish callback is outstanding.
- **Wedge, not just a slow close.** The dispatch coroutine stays at `await retain(waitForAcknowledgement)`
  (guarded) or `await driver.execute` (legacy), so its `finally` never runs: no `releaseSlot`, no
  `closeDriverAttempt`, no `closeBarrier.resolve` (`pause-dispatcher.ts:1472-1517`). The router's
  `attempts` map keeps the binding, so the next `prepare` for that printer throws
  `Pause attempt unavailable`. Control for that printer is wedged until restart, even though the caller
  still receives a deadline `outcome-unknown`.
- **Resolves a report unknown.** `bambu-guarded-send-close.md` §5 left open whether MQTT.js delivers a
  delayed write callback after a forced end. The pinned source answers it: it does not. `_flush` only
  flushes `this.outgoing`, which holds QoS 1 and QoS 2 messages, so it never calls this callback either.
- **Also contradicts the report's own acceptance criterion.** Report §5 asked to "settle them on close so
  no send outlives its attempt". The implementation tracks in-flight publishes but _waits_ for them
  instead of settling them, so §7's acceptance item "no send outlives its attempt" is not met in the
  backpressure case. `tests/node/bambu-guarded-send.test.ts:145-153` asserts the wait, not a bound.
- **Reproduction.** A prepared and sent publish on a stream whose `write` returns false — the printer
  stops reading, so the socket buffer passes its high-water mark and the 1 KB publish is deferred —
  followed by `close()`, which the mqtt keepalive or the 30 s lifetime timer forces. This is **not**
  reproducible with the current harness: `tests/node/bambu-guarded-send.test.ts:23-29` replaces
  `MqttClient.prototype.publish` and `end` and drives the callback by hand, so `_writePacket` is never
  reached; `tests/node/bambu-command-payloads.test.ts` uses the real client against the simulator but
  never induces backpressure. A reproduction needs a real `MqttClient` whose stream returns false from
  `write`, or a mock that mimics the `drain` deferral.
- **Smallest bounded fix.** Two parts, both inside the existing ownership. (a) In `transport.close()`,
  keep each sent completion's `reject` and, in the `end` callback — after the stream is destroyed or
  closed, so no further write is possible on that socket — reject every remaining sent completion with a
  distinct "outcome unknown" error before settling `done`; or bound the drain with a timer reusing
  `limits.connectTimeoutMs` that calls `failClose`. (b) In the driver, start the acknowledgement timeout
  at `send()` time rather than after `preparedSend.completion`, for example by racing `completion` against
  `timeoutMs`. (a) alone removes the unbounded hang; (b) alone bounds the acknowledgement but not close.
  No change to `pending`, `unsent` or the guard's handoff.

### F2 — Medium — `driver.close()` can mask a transport close failure behind an unsettled retained child

- **Location:** `bambu/control-driver.ts:398-403`.
- **Mechanism.** `const closed = transport.close()` is created, then
  `await Promise.allSettled(retained)` runs, and only then `await closed`. The rejection of `closed` is
  therefore observed only after every retained child has settled. If any retained child never settles —
  the F1 case — `closing` never settles and the close failure is never surfaced. The guard's writer ends
  up neither quiescent nor poisoned.
- **Reachability: latent, not live.** The close rejection itself is currently hard to reach with the
  pinned client. `end`'s callback error originates in the stores, and the default in-memory store's
  `close(cb)` calls `cb()` with no error (`mqtt.js:11698-11705`); the control transport passes no custom
  stores. `onConnection('closed')` cannot throw: the driver's `stop()` early-returns once stopped
  (`control-driver.ts:102`), and `input.publish(null)` reaches `dispatcher.observe`, which handles `null`
  without throwing (`pause-dispatcher.ts:525`). This becomes live together with F1, or with any future
  custom store.
- **Coverage gap.** `tests/node/bambu-guarded-send.test.ts:207-221` proves that a close failure poisons
  the guard, but only with no send outstanding, so `retained` is empty and the ordering bug is invisible.
- **Smallest bounded fix.** Await both concurrently so a close rejection surfaces immediately instead of
  queueing behind the drain:

  ```ts
  const closed = transport.close()
  await Promise.all([closed, Promise.allSettled(retained)])
  ```

  `Promise.all` rejects as soon as `closed` rejects, which is the required behaviour. The existing call
  order is already correct — `transport.close()` is invoked before the `await`, so cancelled unsent
  publishes cannot deadlock against the drain.

### F3 — Medium — A `closeAttempt` rejection in the unguarded production path hangs the dispatch

- **Locations:** `pause-dispatcher.ts:963-970` (`closeDriverAttempt`),
  `bambu/control-transport.ts:232-235` (`failClose`).
- **Mechanism.** `closeDriverAttempt` catches a `closeAttempt` rejection, calls `guard?.poison(error)` and
  then `await new Promise<void>(() => {})`. With no guard — which is production today, see A2 —
  `guard?.poison` is a no-op and the promise never resolves. The dispatch coroutine's `finally` therefore
  never reaches `clearTimeout(timer)`, `slotFreed()`, `releaseSlot()` or `resolveResult(terminal)`: the
  dispatch result never resolves and the assignment slot stays held, so every later command for that
  assignment is refused as busy.
- **Why this is new.** Before `b9cdf21c`, `transport.close()` always resolved, so `closeAttempt` could not
  reject and this branch was unreachable. The commit made the rejection possible. It is currently
  unreachable in practice for the reason given in F2, so this is a latent hazard rather than a live bug.
- **Reproduction.** Any transport close failure with no guard configured. Not reachable today; becomes
  reachable with F1's fix, with a custom store, or if production ever opens a guard without a
  `guardedExecute`-capable driver.
- **Smallest bounded fix.** In `closeDriverAttempt`, only park forever when a guard exists; otherwise
  rethrow so the dispatch rejects with the close failure. One conditional, no other change.

### F4 — Medium — `wait()` shares a single `notify` slot, so concurrent waits silently lose notifications

- **Locations:** `bambu/control-driver.ts:88` (`let notify`), `:109` (`notify?.()` in `stop`),
  `:189` and `:216` (`notify?.()` in the report handler), `:231` and `:247`
  (`notify = undefined` on settle), `:252` (`notify = check`).
- **Mechanism.** `notify` is a single slot, not a set. Each `wait()` overwrites it, and a wait that
  settles clears it — including another wait's `check`. If two waits are ever live at once, `stop()` and
  later reports wake only the last one; the earlier wait can then settle only through its `timeoutMs`
  timer. The effect is bounded by `timeoutMs` and cannot produce a false acknowledgement, but it loses
  immediate cancellation and can delay close.
- **Reachability: latent.** `preflight` requires `prepared` (`control-driver.ts:274-280`) and `prepare()`
  awaits its own `wait()` before setting `prepared` (`:387-393`), so the normal flow has at most one live
  wait. The dispatcher's `releaseOnReadyEvidence` prepares a separate attempt that it closes itself
  (`pause-dispatcher.ts:1006-1039`), and the router refuses a second attempt while one exists
  (`pause-driver-router.ts:496`).
- **Smallest bounded fix.** Make `notify` a `Set<() => void>`; `wait()` adds its own `check` and removes it
  when it settles; `stop()` and the report handler iterate the set. Behaviour for the single-wait case is
  unchanged.

### F5 — Medium — The Bambu guarded surface is wider than the advertised set

- **Locations:** `bambu/control-driver.ts:359-364` (`guardedExecute` / `guardedPauseOnce` → `preflight`);
  `bambu/commands.ts:138-155` (`set_tool_temperature`), `:189-199` (`jog`, `extrude`),
  `:200-204` (`gcode`); `bambu/control-support.ts:11` and `:28` (`UNADVERTISED`, console gate).
- **Mechanism.** `preflight` accepts any action `buildBambuCommand` supports and performs no
  advertisement check. `bambuControls` never advertises `jog`, `extrude` or `set_tool_temperature`, and
  advertises `gcode` only when the console is enabled. `set_tool_temperature` is not in
  `supportedBambuActions` at all (`commands.ts:46-65`) yet `buildBambuCommand` builds it. So
  `driver.guardedExecute('set_tool_temperature', { tool: 0, target_c: 200 }, …)` builds a
  `set_nozzle_temp` payload and, after a handoff, writes it.
- **Mitigation today.** The dispatcher refuses unadvertised actions before the claim
  (`pause-dispatcher.ts:1109-1128`) and the router re-checks in `execute`
  (`pause-driver-router.ts:595-619`). Because of A1 and A2 the gap is unreachable in production.
- **Why the driver cannot close this alone.** `openFixedBambuControl` receives neither `gcodeConsole` nor
  the `bambuModel` override (`control-driver.ts:55-62`), while the router's advertisement uses
  `config.bambuModel?.(binding) ?? bambu.model` and `config.gcodeConsole?.(binding) === true`
  (`pause-driver-router.ts:314-319`). The driver cannot reproduce the router's advertised set.
- **Coverage gap.** `tests/node/bambu-guarded-send.test.ts:223-233` only proves refusal for
  `config_write`, which `buildBambuCommand` rejects outright (`commands.ts:262`). It does not cover an
  action that builds successfully but is unadvertised.
- **Smallest bounded fix.** Two parts, both needed. (a) When the router eventually forwards
  `guardedExecute` / `guardedPauseOnce`, apply the same `controls(input.binding).includes(action)` gate
  that `execute` already uses at `pause-driver-router.ts:595-619`. (b) Add a driver-side guard in
  `preflight` that rejects any action outside `supportedBambuActions(local.model)` before
  `transport.preparePublish`. Do not rely on the dispatcher gate alone for a driver that exposes a public
  guarded surface.

### F6 — Informational — Bookkeeping placement deviates from the report, and the deviation is correct

- **Locations:** `bambu/control-driver.ts:337-341`; report `bambu-guarded-send-close.md` §3.
- **Report says** driver bookkeeping (`action`, `sent`, `reply`, `sentSequence`, `sentMono`) belongs in the
  preflight, in the legacy order, so the reply classifier is armed exactly as today.
- **Implementation** sets it inside the `send()` closure, i.e. after `transport.preparePublish` and after
  the guard's final checks.
- **Assessment: the code is safer than the report.** The reply classifier runs only while `sent` is set
  (`control-driver.ts:187-190`). Arming `sent` at preflight would let a report arriving between preflight
  and handoff be classified against a command that was never written. With bookkeeping in `send()`, a
  revoked or never-handed-off attempt leaves `sent === null`, so no reply can be misclassified. Legacy
  order is preserved in effect because legacy `send()` calls `preflight` then `send()` on one synchronous
  stack (`control-driver.ts:347-357`).
- **One observable difference from legacy.** If `preparePublish` throws — transport stopped, not connected,
  over 1024 bytes, or `pending.size >= maxInflight` — legacy had already set the bookkeeping; now it stays
  unset. `attempted` is set either way (`control-driver.ts:281`), so no second attempt is possible, and
  `action` only affects the `printState` mapping for later reports and the timeout classification of an
  attempt that is already failing.
- **Action.** Record the deviation in the qualification report. Do not change the code.

### F7 — Low — New `pending.size >= limits.maxInflight` refusal on the legacy path

- **Location:** `bambu/control-transport.ts:320`.
- The legacy `publish` had no such check. `pending` also counts _unsent_ prepared publishes, so an
  abandoned prepared publish holds a slot until close. With one publish per attempt transport — the
  `attempted` guard at `control-driver.ts:274-281` — the set holds at most one entry, so
  `maxInflight: 16` (`control-driver.ts:124`) is unreachable in practice. No fix needed; note that
  `pending` now mixes sent and unsent entries.

### F8 — Informational — Legacy `transport.publish()` is retained and still exercised

- **Locations:** `bambu/control-transport.ts:364-373`; `tests/node/bambu-ams-and-states.test.ts:45`.
- It has no production caller — the driver uses `preparePublish` (`control-driver.ts:306`) — but one
  existing test calls it. It is therefore not dead code. Keep it or delete it deliberately.

### F9 — Informational — Guarded and legacy pause argument handling are equivalent for signed commands

- **Locations:** `bambu/control-driver.ts:363` (`request.args ?? {}`) versus `:366` (`{}`).
- For signed lifecycle commands the two are equivalent: the protocol fixes `args: z.strictObject({})` for
  `pause`, `resume` and `cancel` (`farm-protocol/src/control-actions.ts:552-563`). No divergence today. If
  lifecycle commands ever gain arguments, the paths will diverge and `buildBambuCommand`'s `keys([])`
  (`commands.ts:84-87`) will refuse the guarded one while the legacy one still succeeds. The independent
  reviewer flagged this as unverified; it is verified here.

### F10 — Medium — Cancelling an unsent publish reports success, and a handoff after cancellation poisons the whole journal lifetime

- **Locations:** `bambu/control-transport.ts:332-336` (unsent cancel `resolve()`),
  `bambu/control-driver.ts:308-316` (acknowledgement chain), `:337-341` (`sentSequence` assigned only in
  `send()`), `control/journal-lifetime.ts:134-139` (`lifetime.poison`).
- **Mechanism.** The unsent cancel **resolves** the transport completion
  (`control-transport.ts:332-336`), so the driver's acknowledgement chain moves on to `wait()`
  (`control-driver.ts:309-310`). `sentSequence` is assigned only inside `send()` (`:340`), so before a
  send it is still `0`, while `latest.sequence` is at least `1` for any report already received during
  `prepare()`. For a **non-lifecycle** action the predicate
  `!!latest && latest.sequence > sentSequence && (!lifecycle(next) || …)` (`:311-315`) is therefore already
  true, so `wait()` resolves immediately and `completion` resolves `{ acknowledged: true }` for a request
  that was never sent.
- **Why it is latent today.** The dispatcher reads `waitForAcknowledgement()` only after a handoff, and a
  handoff after cancellation throws: the transport's `used` is already true, so `preparedSend.send()`
  throws `'Bambu request already sent'` inside the handoff interval. That throw propagates through
  `lifetime.handoff`, which calls `lifetime.poison(error)` (`journal-lifetime.ts:134-139`) — poisoning the
  **entire guarded journal lifetime**, not just this writer, for a benign race. The window between
  preflight resolving and the handoff contains only microtasks, so no socket event can land in it today.
  The false acknowledgement is therefore never consumed. The independent reviewer reached the same
  conclusion.
- **Why it still matters.** `waitForAcknowledgement()` is part of the driver's public guarded surface.
  Any future consumer that reads it without a successful send — a router forwarder, or a test asserting
  the acknowledgement — receives `{ acknowledged: true }` for a command that never left the process. And
  the cancel-resolves-as-success choice is precisely what converts a benign cancel into a journal-wide
  poison.
- **Smallest bounded fix.** In the unsent cancel, `reject` with a distinct "not sent" error instead of
  `resolve()`. `done` is unaffected, because the cancel already deletes the completion from `pending`
  before `client.end` (`control-transport.ts:227-228`, `:334`), and `close()`'s
  `Promise.allSettled(retained)` tolerates the rejection.

### F11 — Medium — An injected external callback runs inside the guard's handoff interval, which the registry forbids

- **Locations:** `bambu/control-driver.ts:341`; `control/attempt-writer-registry.ts:158-162`.
- **The registry's own contract** reads: _"finalSend must be the actual synchronous send, with bytes
  prepared already. No authorization, logging hooks, external callbacks or await belong inside this
  interval. Unknown is retained even when finalSend throws."_ (`attempt-writer-registry.ts:158-162`).
- **Mechanism.** The driver's `send()` closure assigns `sentMono = input.clock.monotonicNow()`
  (`control-driver.ts:341`) _before_ calling `preparedSend.send()`, so a caller-supplied external callback
  runs inside that interval. `input.clock` is injected by the caller.
- **Consequence.** If the clock throws, no bytes are written, but `outcome` is already `'unknown'` and the
  throw propagates through `lifetime.handoff`, which poisons the entire guarded journal lifetime
  (`journal-lifetime.ts:134-139`). The least consequential dependency in the attempt would take down
  every writer in the lifetime.
- **Scope of the violation.** The rest of the bookkeeping block — `action`, `sent`, `reply`,
  `sentSequence` (`:337-340`) — is local assignment and cannot throw, so only the clock call violates the
  rule. Placing the block in `send()` rather than in the preflight is otherwise correct; see **F6**.
- **Smallest bounded fix.** Sample the clock in `preflight`, next to `capturedSent` at
  `control-driver.ts:307`, as `const capturedMono = input.clock.monotonicNow()`, and assign
  `sentMono = capturedMono` in `send()`. This keeps the reply classifier unarmed until the write (F6)
  while removing the external callback from the interval.

### F12 — Low — The qualification report's line references are stale and two of its statements are now false

- **Location:** `docs/architecture/bambu-guarded-send-close.md:7`, `:28`, `:34`, `:36`, `:38`, `:42`,
  `:52`, `:54`.
- The report was written against the pre-`b9cdf21c` code and was not refreshed when the implementation
  landed. Verified stale references:

  | Report says                                                   | Actual                         |
  | ------------------------------------------------------------- | ------------------------------ |
  | `client.publish` at `control-transport.ts:307`                | `:345`                         |
  | subscribe at `control-transport.ts:235`                       | `:253`                         |
  | `reconnectPeriod` / `queueQoSZero` at `:212`, `:215`          | `:217`, `:220`                 |
  | reconnect timer at `control-transport.ts:282`                 | `:299`                         |
  | `stopped` / `connected` checks at `control-transport.ts:289`  | `:316-322`                     |
  | `client.end` discards its error at `control-transport.ts:223` | `:231-235`, no longer discards |
  | `maxReconnects: 0` at `control-driver.ts:124`                 | `:126`                         |
  | payload build at `control-driver.ts:274`                      | `:284`                         |
  | bookkeeping at `control-driver.ts:298`                        | `:337-341`                     |
  | acknowledgement wait at `control-driver.ts:307`               | `:310`                         |
  | `driver.prepare` at `control-driver.ts:341`                   | `:390`                         |

- **Two statements are now false.** §5's _"Close failure is invisible too: `client.end` reports through its
  callback argument, which control-transport.ts:223 discards, so `done` always resolves and a failed close
  is marked closed"_ is no longer true — `failClose` now rejects `done` (`control-transport.ts:232-235`).
  §5's _"Whether MQTT.js delivers that callback after a forced end … stays unknown"_ is answered by the
  pinned source: it does not (**F1**).
- **One acceptance item is unmet.** §5 asked to _"settle them on close so no send outlives its attempt"_;
  the implementation waits instead of settling, so §7's item is not met in the backpressure case (**F1**).
- **Smallest bounded fix.** Refresh the references and the two false statements, and record **F6**'s
  deviation. Documentation only; no code change.

## 7. Independent review

An independent reviewer family was sought through native routing rather than by self-review. The
implementation family is Codex/GPT; the reviewer was routed to **Claude Opus 5.5** via `delegate_task`
on `providerInstanceId: claudeAgent`, role `review`, in shared isolation — no worktree was created, and
the brief was read-only with no installs, builds, suites, simulators, services or browsers. The review
completed. It changed no files, ran nothing, and returned eight findings plus a legacy-path diff and a
resource-by-resource drain audit.

Its findings were re-checked against source before adoption. Two were defects this review had missed
(**F10**, **F11**) and one was a documentation defect it had also missed (**F12**); one was a real
disagreement about severity, recorded rather than smoothed over. See §9 for the full disposition.

## 8. Resource and cleanup report

- **Baseline before work:** branch `orq/tpjl65/review-bambu-guarded-lifecycle-a1`, head `44ad558b`,
  `git status --porcelain` clean. Disk `230G` available of `469G` on the worktree filesystem.
- **Task-owned resources created:** the temporary directory
  `…/Open3DFarmManager/.orq/tmp/review-bambu-guarded-lifecycle-a1` (created empty, exported as
  `ORQ_TMP`/`TMPDIR`/`TMP`/`TEMP`), and the single deliverable
  `docs/architecture/bambu-guarded-lifecycle-review.md`.
- **Not created:** no worktree, no branch, no simulator, no container, no volume, no network, no
  dependency install, no build output, no CodeGraph index, no Gortex tracking entry, no delegated
  worktree. No heavy work was started, so no second disk check was required.
- **Other agents' work:** no file outside the deliverable was created, modified or deleted. Dirty files
  belonging to others were not touched; none were present in this worktree.
- **Cleanup:** the deliverable is the only file added to the repository. The `ORQ_TMP` directory is
  outside the repository and holds no task output; it is left in place because it is the harness-provided
  path for this task and removing it is not required. No disposable container, image, volume, network or
  temporary file was created, so nothing else is queued for removal.
- **Blocked cleanup:** none.

## 9. Independent reviewer findings and disposition

The reviewer changed no files and ran no builds, tests or services. It read the in-scope files,
`git show b9cdf21c`, and the pinned mqtt 5.17.0 sources. Its findings were re-checked against source
before adoption; nothing was adopted on trust.

**Adopted — the reviewer found two defects this review had missed.**

| Reviewer finding                                                                     | Disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Close and acknowledgement can wait forever on a QoS 0 publish deferred to `drain` | **Adopted as F1.** Independently confirmed. The reviewer added three details now folded into F1: `_flush` only flushes `this.outgoing` (QoS 1/2), so it never calls this callback either; the acknowledgement timer only starts after `preparedSend.completion`, so nothing bounds the acknowledgement; and the consequence is a wedge, because the dispatcher `finally` never runs and the router keeps the binding.                                                                                                                                 |
| 4. Cancelling an unsent publish reports success                                      | **Adopted as F10 — new.** Confirmed: `sentSequence` is assigned only in `send()`, so the non-lifecycle predicate is already true, and `completion` resolves `{ acknowledged: true }` for a never-sent request. The reviewer also established _why_ it is latent — a handoff after cancellation throws and poisons the whole journal lifetime — and that the preflight-to-handoff window contains only microtasks.                                                                                                                                     |
| 6. Bookkeeping in the handoff violates the registry contract                         | **Adopted as F11 — new, and corrected.** The reviewer's claim that `input.clock.monotonicNow()` runs inside the interval is confirmed, and the registry comment at `attempt-writer-registry.ts:158-162` does forbid external callbacks there. The reviewer's framing — "against the report and the registry contract" — is split here: the _placement_ of the bookkeeping block is correct and beneficial (**F6**); only the _clock call_ violates the registry. The fix samples the clock in preflight and keeps the block in `send()`.              |
| 2. `driver.close()` hides a transport close failure behind retained children         | **Adopted as F2**, with the reviewer's simpler `Promise.all` fix preferred over this review's original `Promise.race` form. Both are behaviourally equivalent; the reviewer's is shorter.                                                                                                                                                                                                                                                                                                                                                             |
| 3. Legacy production path: a close rejection now hangs the dispatcher                | **Adopted as F3.** Independently confirmed. The reviewer additionally identified a second trigger — a self-initiated transport close (packet flood at `control-transport.ts:271-277`, report-handler throw at `:284`) followed by `onConnection('closed')` → `stop()` → `input.publish(null)` — and correctly marked it unverified whether `config.observe` can throw. This review verified it: `dispatcher.observe` handles `null` by calling `invalidate()` and returning `false` (`pause-dispatcher.ts:525`), so that trigger does not fire today. |
| 5. Driver preflight accepts actions `bambuControls` never advertises                 | **Adopted as F5.** Independently confirmed, including that the existing "unsupported" test only covers `config_write`. The reviewer named two further gates this review had not listed: `controlWithinLimits` at `pause-dispatcher.ts:593` and the router `execute` gate at `pause-driver-router.ts:595-601`.                                                                                                                                                                                                                                         |
| 7. Guarded and legacy pause handle lifecycle args differently                        | **Adopted as F9.** The reviewer marked it unverified; this review verified it — the protocol fixes `args: z.strictObject({})` for lifecycle actions.                                                                                                                                                                                                                                                                                                                                                                                                  |
| 8. Report line references are stale                                                  | **Adopted as F12 — new.** Independently spot-checked and confirmed; the table in F12 was built by this review.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Q5 legacy differences                                                                | **Adopted into §5** as items 5 and 6: the denial error changed from `'Bambu request denied'` to `'Bambu control unavailable'`, and the `beforeSend` check relaxed from `=== true` to truthy.                                                                                                                                                                                                                                                                                                                                                          |

**Agreed without change.** The reviewer independently reached the same verdicts on the load-bearing
questions: exactly one `client.publish` call site at `control-transport.ts:345`, with no timer,
interval, reconnect handler or callback publishing; only two callers of the send closure, legacy `send()`
at `control-driver.ts:355` and `guard.handoff` at `pause-dispatcher.ts:1297`; revoke-before-send means no
write; a late acknowledgement cannot certify quiescence; and the resource-by-resource drain audit
(30 s lifetime timer, both abort listeners, `wait()` timers, driver `children`, unsent publishes) matches
this review's. It also independently confirmed that the reconnect timer at `control-transport.ts:299` is
unreachable because `maxReconnects: 0` makes `retries++ >= 0` true at `:295` — which agrees with the
qualification report's own §2 claim.

**Missing activation.** The reviewer reached the same conclusion, and added one detail this review had
not traced: `agent.ts:1319` calls `runPauseControl` without `guardedDriverFor`, and with a guard the API
path would still receive `hold(speedDriver)` — the router, which has no guarded methods — while the relay
receives only `guard`. It marked the API-command guarded path as not traced, and so does this review.

**Left unverified by both.** The reviewer listed four items; the first two are now resolved by this
review, the last two remain open:

- ~~Whether `drain` never fires on a destroyed TLS socket in this Node version~~ — **resolved**: Node
  Writable semantics, plus mqtt's `_cleanUp` calling `stream.destroy()`; no repo test exercises it.
- ~~Whether router `config.observe` can throw~~ — **resolved**: it does not, for `null`
  (`pause-dispatcher.ts:525`).
- The API-command guarded path — **still not traced** by either review.
- Anything about hardware — **not attempted by either review, and no hardware acceptance is claimed.**

**One disagreement, recorded rather than smoothed over.** The reviewer rated its finding 1
"medium-high"; this review rates F1 **high**. The mechanism and evidence are identical; the difference is
the weight given to the fact that it wedges control for a printer until restart rather than merely
delaying a close. The severity split is a judgement call and both readings are defensible.
