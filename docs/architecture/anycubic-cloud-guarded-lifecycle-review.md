# Anycubic cloud guarded lifecycle review

Status: read-only review. No implementation, test, product, protocol or shared-interface file changed. This document reviews the integrated Anycubic cloud guarded implementation against the actual `PauseDriver` contract and against its own qualification report.

Scope reviewed: commit `ba739d0f` ("feat(connector): enclose Anycubic cloud sends and drain attempts"), which touches `packages/connector/src/anycubic/control-driver.ts`, `packages/connector/src/anycubic/control-transport.ts` and `tests/node/anycubic-cloud-guarded-send.test.ts`. Contract sources: `packages/connector/src/control/pause-dispatcher.ts`, `packages/connector/src/control/attempt-writer-registry.ts`, `packages/connector/src/control/journal-lifetime.ts`, `packages/connector/src/runtime/pause-driver-router.ts`, `packages/connector/src/runtime/pause-control.ts`. Qualification source: [anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md). Sibling qualification for the shared transport: [anycubic-lan-guarded-send-close.md](anycubic-lan-guarded-send-close.md).

No manufacturer fact is inferred and no hardware acceptance is claimed anywhere in this document.

## Method and its limits

- No test was executed. `node_modules` is absent in this worktree, so `tests/node/anycubic-cloud-guarded-send.test.ts` and `tests/node/anycubic-control-wiring.test.ts` were read, not run. The project rule also restricts unit runs to exact changed test files, and this review changes none.
- Bounded graph navigation was unavailable and is reported as a gap. `gortex status` returned `daemon unresponsive: "status" got no response within 30s`. `gortex repos` shows one tracked repository at `/home/cortexos/Developer/t3-cortexos/projects/Open3DFarmManager`, head `ed9091a221db`, indexed `53397c9a40bb`, freshness `stale` — a different checkout from this worktree's head `44ad558b`, so its graph could not answer questions about these files. `codegraph` 1.6.2 is installed but not initialized in this checkout (`{"initialized":false,"lastIndexed":null}`). Bounded `grep`, `glob`, `read` and exact `git show <commit> -- <path>` ranges were used instead.
- mqtt 5.17.0 internals were not read, because the dependency is not installed here. Two findings below depend on that behaviour and are marked accordingly. The independent review listed the same open questions: that a QoS-0 publish callback is always either called synchronously or attached unchanged as a `once('drain')` listener; that pending SUBSCRIBE callbacks are cleared on a forced `end`; that `publish` on a disconnecting or disconnected client with `queueQoSZero: false` fails without writing; and that `end(true, …, cb)` always calls `cb` and destroys the stream so `'close'` fires. None of these was verifiable, and A2 and A3 are scoped to them.
- No hardware, service, simulator, container, browser, full suite, lint, typecheck or build was run.

## Activation status: dormant, not defective

The guarded path is not reachable in production. This is missing activation, not a defect.

- `packages/connector/src/runtime/pause-driver-router.ts` forwards only `execute` (`:586-621`), `pauseOnce` (`:622-627`), `waitForPaused` (`:628-636`) and `closeAttempt` (`:637-643`). A bounded search of that file finds no occurrence of `guarded`, so it never forwards `guardedExecute` or `guardedPauseOnce` from the family driver it opens at `:517-539`.
- `guardedDriverFor` is declared at `packages/connector/src/runtime/pause-control.ts:156-159` and consumed at `:239-246`. It has no production caller: the production `runPauseControl` call at `packages/connector/src/runtime/agent.ts:1319-1325` does not pass it, and it appears elsewhere only in `tests/node/pause-multi-assignment.test.ts:386-414`, `:653` and `:773`. This matches the standing findings in [guarded-runtime-inspection-family-review.md](guarded-runtime-inspection-family-review.md):35-40 and [guarded-api-command-chain.md](guarded-api-command-chain.md):56.
- Therefore `guard` is undefined in production, `createPauseDispatcher` binds `guardedExecute`/`guardedPauseOnce` to `undefined` (`pause-dispatcher.ts:409-412`), and every command takes the legacy branch (`pause-dispatcher.ts:1300-1318`). The new guarded code is reached only by calling `openFixedAnycubicControl` directly, as the new test does (`tests/node/anycubic-cloud-guarded-send.test.ts:192-205`).

One latent hazard follows from that, and should be recorded before anyone wires the seam:

- If a guard is ever mounted with the production router as the driver, `pause-dispatcher.ts:601-611` rejects every action other than `clear_hold` with `unsupported-action`, because the router exposes neither guarded seam. For this family that is a total silent refusal, not a partial one. It is a property of the router, not of the Anycubic implementation.

Two further prerequisites block activation, and neither is a defect in the reviewed commit:

- The family driver cannot be handed to `createPauseDispatcher` directly. Its `prepare()` takes no argument and returns nothing (`control-driver.ts:464-473`), and it exposes `close()`, not `closeAttempt(binding)`; `PreparedPauseDriver` requires `prepare({binding, signal}): Promise<{connectionGeneration: number}>` and `closeAttempt(binding)` (`pause-dispatcher.ts:329-335`). A router-level forwarder is required, which is what `pause-driver-router.ts:577` and `:637-643` already do for the legacy seam.
- The family driver exposes no `controls()`. `pause-dispatcher.ts:1109-1121` falls back to `['pause']` when a driver has none, so a directly mounted guarded driver would refuse every extended action with `unsupported-action`. This applies only to direct use: the router already exposes `controls` (`pause-driver-router.ts:335`), so a router-level forwarder would not hit it.

## Findings

### A1 — The send closure does not re-run `current()`; a binding retired between preflight and handoff does not stop the write

Severity: medium. Deviation from the family qualification; shared with the reference family.

Location: `packages/connector/src/anycubic/control-driver.ts:420-426`.

The qualification requires the closure to re-run the local liveness read: "re-runs `current()` (`:144-151`) inside the closure: that binding read can change before handoff" ([anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md):36). The implemented closure checks only `written || stopped`:

```ts
send() {
  if (written || stopped) throw failure()
  latch(next, captured)
  sentMono = preflightMono
  written = handoff()
  return undefined
}
```

`stopped` covers the owner abort and the transport close, because `stop()` is wired to `input.signal` (`control-driver.ts:260`) and to any connection state other than `connected` (`:206-208`). It does not cover binding retirement. `current()` (`:158-165`) also compares `readAnycubicPrinterBinding(input.binding) !== local`, and that comparison flips once `retire(binding)` sets `row.active = false` (`packages/connector/src/control/printer-binding.ts:109-113`, read at `:119-124`, anycubic read at `:484-488`).

The window is real. The dispatcher checks `live()` at `pause-dispatcher.ts:1249`, then `await retain(() => driver.guardedExecute(...))` at `:1265`, then issues the permit and hands off at `:1295-1297`. There is no `live()` or `postSendCurrent()` re-check between `:1277` and `:1298`. Retirement mid-dispatch is an explicitly modelled mutation in the existing dispatcher suite (`tests/node/pause-dispatcher.test.ts:1277`, `tests/node/pause-execution-rtc.test.ts:542`), and `live()`'s scope refusal on a changed binding is at `pause-dispatcher.ts:807`.

Consequence is bounded: at most one QoS-0 packet, no retry and no queue, the registry still records `outcome: 'unknown'` before calling the closure (`attempt-writer-registry.ts:172`), and the dispatcher finalizes `outcome-unknown` rather than `applied`.

Calibration matters here. The Moonraker reference family has the same shape: `armRequest`'s `send()` checks only `sent || cancelled` (`packages/connector/src/moonraker/pause-driver.ts:488-490`) and runs its readiness check at arm time (`:472`), not at send time. So this is a deviation from the Anycubic qualification's letter that the reference implementation also does not satisfy. It should be resolved as a contract question, not treated as a defect unique to this family.

Smallest bounded fix: make `current()` the first statement of `send()` at `control-driver.ts:421`. Caveat to weigh: `attempt-writer-registry.ts:158-162` states that no authorization belongs inside the handoff interval. `current()` is a pure in-memory read with no callback and no await, and this same file's legacy `guard()` already calls `current()` on the same synchronous stack as the write (`control-driver.ts:324-327`), so the precedent exists in-family. If the registry reading is preferred instead, the alternative is to amend the qualification, because a dispatcher-side re-check lies outside this unit's file ownership.

### A2 — The prepared closure does not re-run the transport preflight; "nothing is sent after a close" is delegated to the pinned mqtt version

Severity: medium. Deviation from the family qualification; consequence not verifiable here.

Location: `packages/connector/src/anycubic/control-transport.ts:299-304` (`prepareWrite`), `:265-289` (`write`).

The qualification requires the closure to "re-run the transport preflight at send time (`stopped`, `connected`, size — `:221`, `:244`, `:275`)" ([anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md):36). `prepareWrite` checks `subscribed` and `requestAvailable(payload, maxBytes)` at prepare time and then returns a bare `() => write(topic, payload)`. The closure re-checks nothing.

Only `stopped` is covered, and only indirectly and asynchronously: transport `close()` sets its own `stopped` at `:163`, but the driver learns about it only when `onConnection('closed')` fires, which happens after `Promise.allSettled([ended, socketClosed, ...pending])` at `:178-182`. A handoff that lands after the transport stopped but before that callback reaches the driver calls `client.publish` on an ended client.

The qualification asserts that this sends nothing, because after `client.end(true, …)` the client is disconnecting and a later publish fails synchronously ([anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md):26). That assertion depends on mqtt 5.17.0 behaviour together with `queueQoSZero: false` (`control-transport.ts:158`) and could not be verified in this worktree, because the pinned dependency (`packages/connector/package.json:16`) is not installed. The design currently delegates a fence property to a library version rather than enforcing it in the driver.

Smallest bounded fix: in `prepareWrite`, return a closure that re-checks before writing, for example `() => { if (!subscribed || !requestAvailable(payload, maxBytes)) throw unavailable(); return write(topic, payload) }`. A throwing `finalSend` is already the fail-closed path: the registry sets `outcome = 'unknown'` before invoking it (`attempt-writer-registry.ts:172-178`), and the dispatcher finalizes `outcome-unknown` because `permitted` is already true (`pause-dispatcher.ts:1296`, `:1462-1471`). The alternative, if the delegation is deliberate, is to record in the qualification that the no-bytes-after-close property is owned by the pinned mqtt version.

### A3 — `close()` can hang on retained promises whose settlement depends on mqtt callbacks

Severity: medium. Fail-closed: no false certification and no write, but the exclusive journal stays owned.

Locations: `control-transport.ts:194-197` (retained subscription), `:178` (close awaits `...pending`), `:273-279` (`discard` early return), `control-driver.ts:477` (driver close awaits `transport.close()` and `...pending`).

Two retained promises can fail to settle:

- The subscription. `client.on('connect')` retains `subscription.promise` (`:195`) and settles it only from the `client.subscribe` callback (`:197`). The client runs with `clean: true` and `resubscribe: false` (`:156-157`). If mqtt drops a pending SUBSCRIBE callback on a clean-session disconnect, `subscription.promise` never settles, so `closed.promise` never settles.
- A write. `write()` retains `result.promise` (`:280`) and settles it from the publish callback or from `discard`. `discard` returns early when mqtt registered no `drain` listener for `finish` (`:276`). If the publish callback is neither called nor registered as a drain listener, `result.promise` never settles.

Either case propagates as a hang, not as a wrong answer: `driver.close()` (`control-driver.ts:474-485`) awaits `transport.close()` and `...pending`; `closeAttempt` (`pause-driver-router.ts:637-643`) awaits it; `closeDriverAttempt` (`pause-dispatcher.ts:963-970`) awaits that; `closeBarrier.resolve()` (`pause-dispatcher.ts:1517`) never runs; `closeSettled` never becomes true (`journal-lifetime.ts:203-207`); and `revokeAndDrain` (`journal-lifetime.ts:152-178`) never completes, so the journal stays exclusively owned.

Coverage stops short of this. The new test pins the drain-listener variant only (`tests/node/anycubic-cloud-guarded-send.test.ts:544-560`) and uses a broker that always SUBACKs (`:91-100`). Whether mqtt 5.17.0 actually drops those callbacks was not verifiable here.

Smallest bounded fix: in `control-transport.ts:161-185`, settle any outstanding subscription resolver inside `close()` before the `allSettled` — which requires keeping the resolver in a variable rather than only inside the `connect` handler — and at `:273-279` settle unconditionally whenever the write promise is still unsettled instead of returning early.

### A4 — The shared LAN path gains a new refusal condition and new close semantics, contradicting the LAN qualification

Severity: low. Hardening rather than a safety regression, but it contradicts a stated promise.

Locations: `control-transport.ts:257-264` (`requestAvailable`), `:280` (retain), `:282` (stream `close` listener), `:316-345` (`legacyWrite`, `publish`, `publishFile`, `publishWeb`).

The LAN qualification states that "`publish`, `publishFile` and `publishWeb` keep their exact behavior, because the Kobra 3 cloud path shares this module; no wire shape changes" ([anycubic-lan-guarded-send-close.md](anycubic-lan-guarded-send-close.md):66-68). The wire shape is indeed unchanged, and the legacy gate still runs `beforeSend()` and then writes on the same stack. But the legacy pre-checks changed:

- Before: `stopped || !client.connected || size`. Now: `requestAvailable`, which additionally requires `pending.size < limits.maxInflight` (`:261`). `pending` also counts the retained subscription promise. With `maxInflight: 16` in both drivers (`control-driver.ts:201`, `lan-control-driver.ts:118`), up to fifteen concurrent legacy writes can now be refused with `Anycubic request unavailable` where none was refused before.
- Every legacy write is now retained (`:280`) and now attaches a stream `close` listener (`:282`), so the LAN path's close also waits for in-flight writes.
- `close()` now waits for the socket to close and for all pending work, and it rejects when `client.end` reports an error, because `onConnection('closed')` runs only on success (`:178-183`). That newly reaches `readAnycubicFirmware`'s `finally` (`lan-control-driver.ts:185`) and `packages/connector/src/anycubic/files.ts`, which share this transport.
- Each write adds one stream `close` listener while it is outstanding. With `maxInflight: 16`, more than ten simultaneously backed-up writes would exceed Node's default listener ceiling and warn.

Two legacy changes in the driver are improvements rather than regressions, and are recorded here only for completeness. Before `ba739d0f`, a throwing `input.publish(null)` propagated out of `stop()` and skipped `transport.close()`, leaking the MQTT connection; it is now captured and rethrown from `close()` (`control-driver.ts:172-179`, `:474-485`). And legacy `prepare()` now refuses while another wait is in flight (`:466`), where it previously clobbered the single `notify` slot.

Reproduction: a LAN attempt issuing sixteen concurrent `publishWeb` calls; the sixteenth is refused, and `lan-control-driver.ts:342` turns that refusal into `stop()`. No existing test covers it — `tests/node/fix-963.test.ts:196-212` exercises the type allow-list and a single publish, not the concurrency bound.

Smallest bounded fix: none required for safety. Either record the added bound in the LAN qualification, or give `legacyWrite` the pre-change predicate so the cap applies only to the prepared guarded path.

### A5 — `guardedPauseOnce` is unreachable through the dispatcher and forwards arguments the legacy path drops

Severity: informational. No fix needed.

Location: `control-driver.ts:439-440`.

The dispatcher prefers `driver.guardedExecute` whenever it exists (`pause-dispatcher.ts:1266-1270`), so `guardedPauseOnce` is consulted only when `guardedExecute` is absent (`:596-611`). It also forwards `request.args ?? {}` while the legacy `pauseOnce` passes `{}` (`:442-443`). That divergence is unreachable in practice: the wire schema forbids args on lifecycle actions (`packages/farm-protocol/src/control-actions.ts:551-563`, `args: z.strictObject({})`) and `decodeCommandV2` validates before the driver is called (`pause-dispatcher.ts:588-591`). For contrast, the Moonraker reference family makes its `guardedPauseOnce` an explicit typed refusal (`moonraker/pause-driver.ts:1470-1477`).

### A6 — `applied` still rests on a report enum with no pinned manufacturer reference

Severity: informational, carried forward from the qualification. Not introduced by `ba739d0f`.

Locations: `control-driver.ts:30-47` (report schema), `:279-289` (`acknowledge`), `:444-460` (`waitForPaused`).

The driver parses `data.state` from `['printing', 'paused', 'idle', 'finished', 'error']` and acknowledges from it. The qualification records that no pinned manufacturer document covers the `anycubicCloud` v1 request topics or this `data.state` enum, and that those fields match the local simulator only ([anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md):54). So `acknowledged: true` and the resulting `applied` outcome rest on a locally simulated enum. No manufacturer fact is inferred here and no hardware acceptance is claimed.

The qualification is internally inconsistent on this point, and the inconsistency is worth stating plainly rather than resolving it here. Its "Missing reference" section says the request topics and the report enum are reference-unqualified, while its "Next unit" section approves exactly those seven actions ([anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md):54 against `:62`). The guarded gate at `control-driver.ts:367-376` checks only `anycubicControls(modelId)`, and unlike the LAN models there is no cloud qualification list to check against (`control-support.ts:18-46`). Before activation, either a cloud qualification gate or a recorded owner acceptance of simulator-only evidence is needed. This is a documentation and policy decision, not a code defect.

### A7 — A synchronous throw from `send()` poisons the whole journal lifetime, not just this attempt

Severity: low to medium. Fail-closed, but the blast radius is the shared guarded journal.

Locations: `control-driver.ts:421` (throws `failure()` when `stopped` or already `written`), `packages/connector/src/control/journal-lifetime.ts:134-139`.

`journal-lifetime.ts:handoff` wraps the registry call and calls `lifetime.poison(error)` on any throw from `finalSend`:

```ts
try {
  registry.handoff(handle, permit, send)
} catch (error) {
  lifetime.poison(error)
  throw error
}
```

So a `send()` that throws because the driver stopped between preparation and handoff seals and poisons the guarded journal for every assignment on that owner, when the attempt should only end as `outcome-unknown`. The path is reachable in principle: `stopped` is set by the 30 s lifetime timer (`control-driver.ts:181`), by any connection state other than `connected` (`:206-208`), by an unparsable report (`:250-252`) and by `close()` (`:476`). The double-send branch is unreachable from the dispatcher, which calls `send` exactly once through `guard.handoff` (`pause-dispatcher.ts:1297`).

By contrast, a `DriverRefusalError` thrown from `guardedExecute` is safe: the dispatcher's `retain` wraps the error into a value (`pause-dispatcher.ts:947-961`), so the registry never sees a rejection.

Smallest bounded fix: in `send()`, replace the synchronous throw with a settled rejection — set `written = Promise.reject(failure())` and return `undefined`. The registry still records `outcome = 'unknown'` before invoking the closure (`attempt-writer-registry.ts:172`), `waitForAcknowledgement()` returns the rejection, the dispatcher finalizes `outcome-unknown` (`pause-dispatcher.ts:1462-1471`), and the journal is not poisoned.

### A8 — Guarded `start_print` does not refuse a file the printer does not hold

Severity: medium against the qualification's own refusal list. Not a regression: the legacy path behaves the same.

Locations: `control-driver.ts:383-402`; `packages/connector/src/anycubic/files.ts:357-391`.

The qualification lists "a filename the printer does not hold" among the unavailable cases ([anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md):62). Neither path checks it. `startAnycubicPrint` validates only the model, the device id and the filename syntax (`files.ts:364-379`), so the guarded path prepares and sends a start for any well-formed name, and the outcome is decided afterwards by whether a report carries `data.filename` (`control-driver.ts:94-97`, `:279-289`). Nothing is written for a file the printer does not hold beyond that one start packet, and the dispatcher reports `outcome-unknown` rather than `applied` when the effect does not match (`pause-dispatcher.ts:1414-1440`).

Smallest bounded fix: refuse guarded `start_print` with `DriverRefusalError('unsupported-action')` until a read-only check that the printer holds the file is qualified, or narrow the qualification's unavailable-case list. The first is safer; the second is a policy decision.

### A9 — Fan refusal reasons are inconsistent across unsupported fan names

Severity: low. Both variants refuse before any write; only the reason differs.

Locations: `control-driver.ts:370-371` against `packages/connector/src/anycubic/control-support.ts:73-75`.

The guarded gate names only `aux` and `chamber` for `unsupported-action`. Any other fan name that is not `part` falls through to `buildAnycubicControlCommand`, which breaks out of the switch and throws (`control-support.ts:74`, `:83`); the driver converts that to `DriverRefusalError('invalid-command')` (`control-driver.ts:404-412`). So `fan: 'aux'` refuses as `unsupported-action` while `fan: 'controller_fan'` refuses as `invalid-command`.

Smallest bounded fix: refuse `captured.fan !== 'part'` as `unsupported-action` at `control-driver.ts:370-371`.

### A10 — Guarded `sentMono` is captured at preparation, not at the write

Severity: informational. The ordering is still enforced elsewhere.

Locations: `control-driver.ts:380` (`preflightMono`), `:423` (`sentMono = preflightMono`), `:456` (`latest.receivedMono < sentMono`).

The qualification asks the closure to capture `sentSequence` and `sentMono` at the write ([anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md):36). `sentSequence` is latched at the write through `latch()` (`:290-294`, `:422`), but `sentMono` keeps the earlier preparation clock, so the driver's own `waitForPaused` check at `:456` is weaker than intended. The real ordering is still enforced twice: the dispatcher's cursor comes from `finalSendSample()` taken immediately before the handoff (`pause-dispatcher.ts:1286`) and is re-checked at `:1424-1425`, and `latch` fixes `sentSequence` at the write so `acknowledge` requires a strictly newer report (`:283`). The in-code comment at `:378-379` documents the choice.

### A11 — The qualification report is stale against the integrated code

Severity: low. Documentation only.

`docs/architecture/anycubic-cloud-guarded-send-close.md` still states "No implementation, no activation" (`:3`) and "this base has no `guardedExecute`, `guardedPauseOnce` or `config.guard` in `pause-dispatcher.ts`" (`:61`). Both are false after `ba739d0f`. Its line anchors have also drifted: `queueQoSZero` is at `control-transport.ts:158` (report says `:141`), `client.end` at `:172` (report says `:150`), and `maxReconnects` at `control-driver.ts:203` (report says `:184`).

Smallest bounded fix: update the status line, the dependency note and the anchors in that document. It is outside this review's authoring scope, so it is recorded rather than applied.

## Verified properties

### The real final send happens only inside the guarded synchronous handoff

- `guardedExecute` (`control-driver.ts:351-436`) prepares bytes and never writes. `transport.preparePublish` (`:413`) and `transport.prepareFile` (`:396`) return a closure; `prepareWrite` (`control-transport.ts:299-304`) checks and returns `() => write(...)`.
- `send()` (`:420-426`) invokes that closure synchronously, and `write()` (`control-transport.ts:265-289`) calls `client.publish` synchronously on the same stack, inside the interval where the registry holds `sending = true` (`attempt-writer-registry.ts:173-178`).
- Pinned by test: zero frames after preflight and across a `setImmediate` (`tests/node/anycubic-cloud-guarded-send.test.ts:355-359`); `guard.inspect()` throws `/stack active/` from inside `MqttClient.prototype.publish` (`:366-374`); a second `send()` throws (`:377`).
- No other write path exists in the guarded flow. `publish`, `publishFile` and `publishWeb` are the legacy gate path, reached only from legacy `send()` (`control-driver.ts:340`, `:345`) and from the LAN driver.

### Asynchronous writers and callbacks are registered, and revocation before the send forbids the write

- The writer is registered before the claim, before `prepare` and before `guardedExecute` (`pause-dispatcher.ts:924-945`, `:1231`, `:1265`).
- Retained work: `guardedExecute` (`control-driver.ts:363`), `waitForAcknowledgement` (`:429` and `pause-dispatcher.ts:1299`), legacy `execute`/`pauseOnce` (`:441-443`), `prepare` (`:467`), each transport write (`control-transport.ts:280`) and the transport subscription (`:195`).
- The publish callback holds journal ownership: `tests/node/anycubic-cloud-guarded-send.test.ts:423-500` keeps the guard `revoking` while the callback is outstanding and recovers `outcome-unknown` with `writeStartedAt` set.
- Revocation before the handoff forbids the write: `:521-532` (permit issued, then revoked, `send` throws `/sealed/`, zero frames) and `:534-542` (revoke while preflight is retained, zero frames). This is the registry's `handoff` state check at `attempt-writer-registry.ts:169` and `journal-lifetime.ts:132`.
- A failing MQTT close poisons the guard and keeps the exclusive journal (`tests/node/anycubic-cloud-guarded-send.test.ts:579-598`), matching `pause-dispatcher.ts:963-970` and `journal-lifetime.ts:208-214`.

### A late acknowledgement cannot certify quiescence

- Driver `stop()` (`control-driver.ts:166-180`) sets `stopped`, clears `latest` and calls `notify?.()`; `wait()`'s `check` rejects when `stopped` (`:268-274`); `onReport` returns early when `stopped` (`:210`). A report arriving after stop cannot resolve an outstanding acknowledgement.
- The registry requires `cleanupStarted && pending === 0 && closeSettled` (`attempt-writer-registry.ts:62-86`). `closeSettled` comes only from the dispatcher's `closeBarrier.resolve()` at `pause-dispatcher.ts:1517`, which runs after `closeDriverAttempt()` at `:1476`.
- Pinned: an already-delivered `{ acknowledged: true }` leaves the guard `revoking` until the real socket close (`tests/node/anycubic-cloud-guarded-send.test.ts:502-519`).
- The public result resolves at `pause-dispatcher.ts:1516`, before `closeBarrier.resolve()` at `:1517`, so a delivered public result never makes the writer quiescent. This matches the qualification's exclusion list ([anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md):46).

### Unsupported operations refuse before any write

- `guardedExecute` refuses an action outside `anycubicControls(modelId)`, `set_temperature` with `heater: 'chamber'`, and `set_fan` with `fan: 'aux' | 'chamber'`, with `DriverRefusalError('unsupported-action')` at `control-driver.ts:367-376` — before `preparePublish` or `prepareFile` is called.
- A `buildAnycubicControlCommand` failure becomes `DriverRefusalError('invalid-command')` at `:404-412`, before any write.
- `start_print` with a non-string filename is refused at `:383-388`, and `startAnycubicPrint` refuses an unsupported model, a malformed device id and an unsafe filename at `packages/connector/src/anycubic/files.ts:364-379` — all before `prepareFile` runs. `startAnycubicPrint` issues exactly one `publish` call (`files.ts:380-390`), so the single captured `write` is the whole command.
- The model gate is `supportedAnycubicActions(model)`, which returns actions for model `20024` only (`packages/connector/src/anycubic/commands.ts:16-18`); `openFixedAnycubicControl` throws for anything else at `control-driver.ts:126-132`.
- Pinned: `set_temperature` with `chamber`, `set_fan` with `aux`, `start_print` with `../fixture.gcode` and `emergency_stop` all reject with the exact refusal and leave zero frames (`tests/node/anycubic-cloud-guarded-send.test.ts:562-577`).
- A typed refusal thrown before the handoff maps to `not-sent` with the driver's own reason, because `guardCalled` and `permitted` are still false (`pause-dispatcher.ts:1448-1461`).

### Legacy behaviour is preserved, except for A4

- Legacy `send()` keeps its order: `current()`, the attempt gate, `latch`, `sentMono`, then `transport.publish(payload, guard)` and `acknowledge` (`control-driver.ts:301-348`). The legacy `guard()` closure still calls `current()` and `request.beforeSend()` once, on the same synchronous stack as the write (`:324-327`).
- The dispatcher's one-use gate still holds (`pause-dispatcher.ts:905-922`); pinned by `legacyGuardCalls` being `1` for legacy and `0` for guarded (`tests/node/anycubic-cloud-guarded-send.test.ts:397`).
- All seven advertised packets are byte-identical to the qualification's table ([anycubic-cloud-guarded-send-close.md](anycubic-cloud-guarded-send-close.md):11-18), pinned by `assertFrame` (`tests/node/anycubic-cloud-guarded-send.test.ts:316-338`) for both the guarded and the legacy run of each case (`:340-421`).
- `publish`, `publishFile` and `publishWeb` still gate on `beforeSend()` and still write on the same stack, via `legacyWrite` (`control-transport.ts:316-328`). A4 is the only legacy change found.
- `prepare()` gained a `|| notify` guard (`control-driver.ts:466`) and `close()` became memoized and rethrows a captured `stopFailure` (`:474-485`). Both are behaviour-preserving for the single caller: the router calls `prepare()` once (`pause-driver-router.ts:577`) and `closeAttempt` awaits `close()` (`pause-driver-router.ts:640`).

## Independent review

An independent second opinion was sought through native routing and obtained from a different provider family than the one that wrote this document: Claude Opus 5.5 on provider instance `claudeAgent`, in a delegated child thread, read-only, with no test, build or install. No family was bypassed and no fallback was used.

It agrees on the four contract properties and on the activation verdict, and its wording is adopted above where it was sharper:

- Agreed: no defect lets a write go out before the guarded handoff or after a close, as far as the source shows; the guarded path is unreachable in production and that is missing activation, not a defect.
- Agreed and adopted: the send-time re-check gap (A1, A2), the LAN/legacy behaviour changes (A4), the stale qualification (A11).
- Contributed and adopted here: the journal-poisoning blast radius (A7), the unheld-file gap in `start_print` (A8), the fan refusal inconsistency (A9), the `sentMono` capture point (A10), the `controls()` and `prepare`/`close` activation prerequisites, and the internal inconsistency in the qualification between its "Missing reference" and "Next unit" sections (A6).
- Its framing that the Anycubic driver "would refuse every extended action" for lack of `controls()` is adopted with a correction: the router already exposes `controls` (`pause-driver-router.ts:335`), so that applies only to mounting the family driver directly.

One difference is recorded rather than resolved. It rated the unheld-file gap (A8) as medium on the qualification's own refusal list, while this review treats the qualification's "Next unit" approval of the same seven actions as the conflicting statement. Both readings point at the same defect: the qualification does not say which of its two sections governs.

## Validation

No executable file changed, so no unit test is owned here. Validation is Prettier-compatible Markdown and `git diff --check` on this file. Lint, typecheck, build and the deferred integration, database, security and e2e suites stay with the native publication gate and were not run.
