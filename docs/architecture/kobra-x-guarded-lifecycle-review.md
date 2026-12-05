# Kobra X guarded lifecycle review

Status: source review of the integrated Kobra X guarded send and close (`42600051`, integrated through `44ad558b`) against the `PauseDriver` contract and its qualification report, [kobra-x-guarded-send-close.md](kobra-x-guarded-send-close.md). Read-only. No product or test file was changed, no test, suite, service, browser or printer was run, and nothing here is hardware acceptance.

Reviewer family: the implementation unit ran on the MiniMax family; this review ran on the Anthropic family through the native ORQ routing, so the families are independent. No family was bypassed.

## Verdict

The guarded path meets the contract where it is reachable: the only command publish runs inside the registry's synchronous handoff, every child the attempt starts is retained before its first await and drained on close, and a late acknowledgement cannot produce quiescence. Two findings need fixing before activation. One is a legacy regression (F1): the shared transport close now waits for every QoS 0 write callback, which can hold legacy, telemetry and file-list connections open indefinitely. The other is a latent refusal gap (F2): the guarded preparation accepts `home` and `set_speed`, which the signed action list does not advertise. Guarded mode is still not activated (see "Missing activation"). That is a separate gap from the defects below.

## Contract traced

- Driver contract: `GuardedSend.send(): undefined` runs synchronously and starts no detached work; `waitForAcknowledgement()` reports the result (`packages/connector/src/control/pause-dispatcher.ts:260-284`).
- Registry: `handoff` sets `outcome = 'unknown'` before `finalSend` and forbids registry calls during it; quiescence needs `pending === 0` **and** a settled close (`packages/connector/src/control/attempt-writer-registry.ts:62-86`, `:163-179`).
- Dispatcher guarded block: `retain(guardedExecute | guardedPauseOnce)`, then `finalSendSample`, `markWriteStarted`, `issuePermit`, `handoff(writer, permit, send)` with no await between them, then `retain(waitForAcknowledgement)` (`pause-dispatcher.ts:1262-1299`). `retain` turns a rejection into a value inside `guard.retain`, so a typed refusal does not poison the writer (`:947-961`). The close barrier resolves only in `finally`, after `closeDriverAttempt` (`:963-970`, `:1517`). A failing driver close poisons the guard and never settles (`:966-969`).

## Requirements checked

**Final send only inside the guarded synchronous handoff: holds.** `prepareCommand` (`packages/connector/src/kobra-x/control-driver.ts:398-457`) prepares through `adapter.control.prepare` (`control.ts:187-259`), then `prepareGated` (`context.ts:96-148`), then `requests.prepareSend` (`requests.ts:390-407`), which fixes topic, msgid, timestamp and payload at preparation. Before handoff, no path publishes: `open` (`requests.ts:208-346`) registers listeners and an ack route but starts no timer and writes nothing. The closure's `send` (`control-driver.ts:431-454`) re-asserts only what the dispatcher's final block does not (stopped/transport, adapter, Kobra X binding identity) and cancels instead of writing. `request.publish` (`requests.ts:327-339`) then calls `index.ts:185-194`, which then calls `client.publish`. In mqtt 5.17.0 a connected QoS 0 publish writes on the same stack (`_sendPacket` then `_writePacket`, `node_modules/mqtt/build/lib/client.js:1273-1330`). The client is built with `queueQoSZero: false` and `reconnectPeriod: 0` (`index.ts` connect options), and `publish` throws before writing when disconnected (`index.ts:186-187`). A second `send()` is a no-op (`control-driver.ts:432`, `requests.ts:328`).

**Asynchronous writers and callbacks are registered and drained: holds, with F1 and F4.** Every driver entry point is wrapped by `retain` before it can await (`control-driver.ts:120-133`, `:462-473`, `:495`). The acknowledgement and read-back child is retained synchronously inside `prepareCommand` before it returns (`:422-426`). `stop()` cancels a prepared, unsent request, aborts the owner signal used by the setup fetches, and starts `adapter.close()` (`:136-149`, `:515`). `close()` awaits every retained child and then the transport close (`:564-572`). The transport close settles every request (`requests.ts:410-418`) and waits for every tracked publish, query and subscribe callback before `endAsync(true)` (`index.ts:156-182`, `:225-244`). A child cannot be created after the close snapshot: `prepareCommand` re-checks `stopped` after its only await (`:414`), and the dispatcher calls `closeAttempt` only from `finally`.

**Late acknowledgements cannot certify quiescence: holds.** Quiescence comes only from the registry's pending count and the settled close barrier. The value of `waitForAcknowledgement` never sets either. After close, `handleAck` and `handleReport` return early (`requests.ts:182`, `:194`), and `afterOutcome` returns `{ acknowledged: false }` once `stopped` is set (`control-driver.ts:214-215`, `:254`, waits rejected by `notify` at `:158-164`). An ack value that resolves after revocation reaches the dispatcher only through `retain`, which keeps the writer pending until it settles.

**Unsupported or reference-unqualified operations refuse before writing: partly; see F2 and F3.** `start_print` is refused during preparation (`control.ts:230-235`), and so is every action outside `KOBRA_X_CONTROLS` (`control.ts:194-195`). `open` returns `undefined` before it registers anything when the signal is aborted or the requests are closed (`requests.ts:213`). Refusals are thrown as `DriverRefusalError` before any registration (`control-driver.ts:418`), which the dispatcher records as `not-sent` only while `!permitted && !guardCalled` (`pause-dispatcher.ts:1448-1460`).

**Legacy behaviour: packets preserved, close changed (F1).** `send` keeps the same `beforeSend` gate and builders (`control-driver.ts:342-389`). The shared `afterOutcome` keeps the legacy refusal mapping because `authorized` defaults to `false` (`:198-209`). The pinned test asserts that the guarded and legacy frames are identical apart from msgid and timestamp.

## Findings

### F1 — Medium, legacy regression (liveness): a stalled write callback keeps every Kobra X connection close pending

- Location: `packages/connector/src/kobra-x/index.ts:236-242` (`await Promise.allSettled([...pendingWrites])` before `client.endAsync(true)`), fed by `trackWrite` at `:164-182`, `:188-193`, `:257-268`.
- Cause: in mqtt 5.17.0, `_writePacket` defers a QoS 0 callback to the stream's `drain` event when `writeToStream` returns `false` (`client.js:1273-1288`). QoS 0 callbacks are not kept in `outgoing`, so `_flush` and `_flushVolatile` (`client.js:986-1008`) never call them. The forced end that used to release such a write now runs only after the callback. If a socket is backpressured or torn down before `drain`, the close never settles.
- Reach: `connectKobraX` is shared. The legacy control close (`control-driver.ts:571`) feeds the router's `closeAttempt` (`pause-driver-router.ts:637-643`) and the dispatcher's `closeDriverAttempt`, so `releaseSlot()` (`pause-dispatcher.ts:1513`) is never reached and the printer's control slot stays held until restart. The same close is used by telemetry collection (`packages/connector/src/runtime/kobra-x-collection.ts`) and the file list (`packages/connector/src/kobra-x/file-list.ts`), and neither runs guarded.
- Reproduction (simulator only): use the `holdWrites` fixture pattern from `tests/node/kobra-x-guarded-send.test.ts:79-101`. Call the legacy `driver.execute('set_light', { on: true }, { beforeSend: () => true, … })`, keep the held callback unreleased, then call `fixed.close()` with no guard present. It stays pending. Before `42600051` the same close ran `endAsync(true)` at once.
- For guarded attempts this is the intended fail-closed behaviour; for legacy and non-control connections it is not.
- Smallest fix: make the drain opt-in: `close(drainWrites = false)` in `index.ts`. Legacy and non-control callers keep the earlier order (`requests.close()`, `usage.close()`, `endAsync(true)`, `state.disconnect()`). `openFixedKobraXControl` passes `true` only after `prepareCommand` has run. Add one legacy-close test next to the existing guarded drain test.

### F2 — Medium, latent: the guarded preparation accepts actions the signed list does not advertise

- Location: `packages/connector/src/kobra-x/control-driver.ts:398-418` calls `adapter.control.prepare`, which accepts all of `KOBRA_X_CONTROLS`, including `home` (`actions.ts:179-186`) and `set_speed` (`actions.ts:157-167`). Neither is in `KOBRA_X_SIGNED_ACTIONS` (`control-support.ts:18-29`). It also ignores the accessory evidence and the `printer-assigned` withdrawal of `set_fan` and `set_light` (`pause-driver-router.ts:251-262`).
- Why latent: legacy `execute` gets this refusal only from the router (`pause-driver-router.ts:586-620`, advertised check at `:596`). The router forwards no guarded method today (see "Missing activation"), so the dispatcher's capability check (`pause-dispatcher.ts:771-775`) is the only filter, and that list comes from the issuer, not from the Connector's driver. `set_speed`'s `print_speed_mode` has no row in `docs/compatibility/kobra-x-lan.md`. `home` (`axis/move`) is listed as observed there (`:477`).
- Reproduction (simulator only): with the existing fixture, `fixed.driver.guardedExecute('home', { axes: ['x', 'y', 'z'] }, { binding, signal })` returns a `GuardedSend` instead of rejecting with `DriverRefusalError('unsupported-action')`. A handoff would publish `axis/move`.
- Smallest fix: at the top of `prepareCommand`, throw `new DriverRefusalError('unsupported-action', …)` when `!KOBRA_X_SIGNED_ACTIONS.includes(action)`, before setting `attempted`. When guarded delegation is added to the router, it must repeat `execute`'s `controls(binding)` and `controlWithinLimits` check before calling the driver. Add one refusal assertion to the existing "cannot enclose" test.

### F3 — Low, reference gap: guarded enclosure of unreferenced packets

- `print/pause`, `print/resume`, `print/stop` and `multiColorBox/feedFilament` have no field table in the reference. They are pinned only by the mock (`packages/sim-tools/src/mocks/kobra-x-mock.ts`) and the ported helper, as the qualification report already records. The guarded preparation encloses them (`control.ts:200-205`, `:238-254`).
- This is not a source defect: no contract rule requires refusing them, and legacy sends the same bytes. It is an activation precondition. Guarded activation for these four packets must wait for reference evidence. No manufacturer behaviour is inferred here.

### F4 — Low, residual assumption: synchronous write depends on mqtt store state

- `MqttClient.publish` queues the write in `_storeProcessingQueue` while `_storeProcessing` is set or the queue is non-empty (`client.js:610-618`), which would run it after `handoff` returns. In the traced paths that cannot happen: there is no reconnect (`reconnectPeriod: 0`), the outgoing store is fresh and in-memory, and commands are prepared only after setup replies. The driver does not assert it, though.
- Smallest fix: none needed before activation. Keep the `reconnectMs: 0` binding (`control-driver.ts:513`) covered by a guarded test, and do not enable reconnect on a control connection.

### F5 — Nit: guarded `send()` marks a send before knowing a write happened

- `control-driver.ts:447-453` sets `sent`, `commandSent` and clears the effect caches before `prepared.send()`. If the request already finished (signal aborted between preparation and handoff), `publish` is a no-op (`requests.ts:328`). The outcome stays `unknown`, which is fail-closed. The only side effect is that a later contradiction no longer withdraws the observation (`control-driver.ts:551`). No change is required.

### F6 — Low, test coverage gaps (exact file `tests/node/kobra-x-guarded-send.test.ts`)

- No case covers an MQTT `response` ack or a command report arriving after revocation (`requests.ts:182`, `:194`).
- No case covers legacy close liveness (F1) or the refusal of `home`, `set_speed` or a withdrawn accessory action (F2).
- The qualification listed `kobra-x-control-contract`, `kobra-x-command-evidence`, `kobra-x-upload-wire` and `kobra-x-file-list` as changed tests. None was changed. Legacy packet identity is covered only for `set_light`.

## Missing activation (not defects)

- The router exposes no `guardedExecute` or `guardedPauseOnce` (`pause-driver-router.ts:586-645`). With a guard present, the dispatcher therefore refuses every guarded command as `unsupported-action` (`pause-dispatcher.ts:596-609`), for every family, not only Kobra X.
- `guardedDriverFor` has no production supplier (`packages/connector/src/runtime/pause-control.ts:156`, `:239`, `:508`), so no guarded journal is opened at runtime.
- No dispatcher-level guarded test can exist for Kobra X until the router delegation exists. The current tests drive the factory and the guard owner directly.

## Validation and gaps

- Bounded `grep`/`sed` over exact files and ranges, plus a read-only look at the installed `mqtt` 5.17.0 (`package-lock.json` pins 5.17.0). Gortex is installed but was not used: its daemon and index state were not touched, to avoid creating index data.
- No test was run. This worktree has no `node_modules`, and the task allowed inspection only. The reproductions above are not executed.
- This document changes no executable file. Its validation is `git diff --check`.
