# Bambu guarded send and asynchronous close

Read-only source qualification: no implementation, test, protocol, payload or status-field change. It qualifies the Bambu family (`packages/connector/src/bambu/control-driver.ts`, `control-transport.ts`, `transport.ts`) against the enclosed-send and close requirements of the approved exact7faf recovery scope, per [guarded-journal-runtime-mount.md](guarded-journal-runtime-mount.md) and [replay-recovery-writer-fence.md](replay-recovery-writer-fence.md). The core guard owner is a separate queued unit.

## 1. The actual final command send

The control transport has one publish path: `createBambuControlTransport` only subscribes on connect ([control-transport.ts:235](../../packages/connector/src/bambu/control-transport.ts)), and no timer, interval, reconnect handler or callback publishes a control command. Bytes leave only through `client.publish` at [control-transport.ts:307](../../packages/connector/src/bambu/control-transport.ts), reaching `mqttPacket.writeToStream` inside MQTT.js `_writePacket` (pinned client 5.17.0). For QoS 0 on a connected client that path fires the publish callback synchronously unless `writeToStream` reports backpressure, so the write already runs on the guard's synchronous stack. The gap is ownership, not adjacency: the driver sends inside its own async `execute`, so the dispatcher cannot hold the handoff.

Advertised actions come from `bambuControls` ([control-support.ts:17](../../packages/connector/src/bambu/control-support.ts)): `supportedBambuActions` minus `jog`, `extrude`, and `gcode` unless the console is enabled. Wire shapes are fixed by `buildBambuCommand` ([commands.ts:66](../../packages/connector/src/bambu/commands.ts)).

| action                              | final command send                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `pause` / `resume`                  | `print.command` `pause` / `resume`                                                       |
| `cancel`                            | `print.command` `stop`                                                                   |
| `set_temperature`                   | `set_ctt` (chamber), `set_bed_temp` (bed, `fun` bit 39), else `gcode_line` `M104`/`M140` |
| `set_fan`                           | `set_fan` when `device.airduct` is reported, else `gcode_line` `M106 P1..P3`             |
| `home`                              | `gcode_line` `G28`                                                                       |
| `set_light`                         | `system.command` `ledctrl`                                                               |
| `set_speed`                         | `print.command` `print_speed`, param `1`–`4`                                             |
| `start_print`                       | `project_file` with `file:///sdcard/...`                                                 |
| `load_filament` / `unload_filament` | `ams_change_filament` ([filament.ts:15](../../packages/connector/src/bambu/filament.ts)) |
| `gcode` (console only)              | `gcode_line`                                                                             |

`set_tool_temperature` is built but never advertised; `jog` and `extrude` are detail-page only.

## 2. What can act after that send

Nothing inside the control attempt publishes again. The transport sets `reconnectPeriod: 0` and `queueQoSZero: false` ([control-transport.ts:212](../../packages/connector/src/bambu/control-transport.ts), [control-transport.ts:215](../../packages/connector/src/bambu/control-transport.ts)); the driver sets `maxReconnects: 0` ([control-driver.ts:124](../../packages/connector/src/bambu/control-driver.ts)), so the first connection loss closes the transport permanently and the reconnect timer at [control-transport.ts:282](../../packages/connector/src/bambu/control-transport.ts) is unreachable for this driver. With `queueQoSZero: false`, a QoS 0 publish made while disconnected is dropped by MQTT.js with `No connection to broker` — never queued, never retried.

The telemetry transport is a separate owner: `createBambuTransport` publishes `pushall` and `get_version` on every connect and re-arms a 600 s version interval ([transport.ts:166](../../packages/connector/src/bambu/transport.ts)), with `maxReconnects: 5` in its runtime callers. Those are read-only queries on another connection, outside any guarded attempt, so a guarded writer must be scoped to control commands only, never to the whole request topic.

## 3. A prevalidated synchronous send closure

Yes, without wrapping the legacy async `execute`. Every input to the send is already synchronous: `ControlRequest.parse` and serialisation, the 1024-byte cap, the `stopped` and `client.connected` checks ([control-transport.ts:289](../../packages/connector/src/bambu/control-transport.ts)), and the payload build ([control-driver.ts:274](../../packages/connector/src/bambu/control-driver.ts)). Splitting `prepare(request)` returning `{ payload, send }` out of `publish` lets legacy `publish` call the same primitives in the same order, so legacy behaviour is unchanged.

The closure holds only the write. The dispatcher's final checks, the permit and the handoff stay with the dispatcher, and `stillAuthorized` must not be evaluated inside `send`. Driver bookkeeping — `action`, `sent`, `reply`, `sentSequence`, `sentMono` ([control-driver.ts:298](../../packages/connector/src/bambu/control-driver.ts)) — belongs in the preflight, in the legacy order, so the reply classifier is armed exactly as today.

One contract gap: legacy `execute` resolves `{ acknowledged: true }` only after the printer report wait ([control-driver.ts:307](../../packages/connector/src/bambu/control-driver.ts)), while the mount document's `guardedExecute` returns only `{ send }`, with no acknowledgement channel. The core owner unit must fix where that wait is awaited; this family must not invent a second one.

## 4. Registration, cancellation, drain ownership

Registration precedes `driver.prepare`, which awaits the first report ([control-driver.ts:341](../../packages/connector/src/bambu/control-driver.ts)), and every later child: the publish await, the report wait, `waitForPaused`. Each is a retained child of the writer.

There is no file or read preflight here. `start_print` validates only the file-name shape; the upload is a separate FTPS owner outside the control attempt, and the driver never verifies it.

`closeAttempt` reaches `driver.close` through the router ([pause-driver-router.ts:637](../../packages/connector/src/runtime/pause-driver-router.ts)), awaits the transport close, then detaches and deletes the attempt. The dispatcher turns a rejection into a deliberate wait ([pause-dispatcher.ts:1322](../../packages/connector/src/control/pause-dispatcher.ts)); a pending close is equally fail-closed but holds the journal.

## 5. What close drains, and the minimal change

`driver.close` calls `stop` then `transport.close`: `stop` clears the 30 s lifetime timer, aborts the transport, clears the observation and wakes the report waiter; `transport.close` clears the reconnect timer and ends the client.

It does not drain the in-flight publish: no registry of pending publishes exists, and `stop` does not settle the publish promise. If the write was deferred by backpressure, MQTT.js waits for `drain`; a forced end destroys the stream, so `drain` never fires, the callback never runs and the publish promise never settles. `driver.execute` never settles, the dispatcher's coroutine never reaches its `finally`, `closeAttempt` is never called and the socket stays open — a hang, not a refusal, that blocks the writer from quiescence. Whether MQTT.js delivers that callback after a forced end is not asserted anywhere in this codebase and stays unknown.

Close failure is invisible too: `client.end` reports through its callback argument, which [control-transport.ts:223](../../packages/connector/src/bambu/control-transport.ts) discards, so `done` always resolves and a failed close is marked closed.

Minimal change, confined to the control transport: track in-flight publishes, settle them on close so no send outlives its attempt, and surface a close failure instead of discarding it. The driver change exposes a preflight returning the closure and leaves `execute` and `pauseOnce` as they are.

## 6. Reference and fixture anchors

`commands.ts` cites bambulab/BambuStudio (AGPL-3.0) at commit `23a33758933e712c6041e1f8f135f7d6b50004aa`, `src/slic3r/GUI/` (`DeviceManager.cpp`, `DevChamberCtrl.cpp`, `DevFan.cpp`) and `resources/printers/*.json`; `filament.ts` cites `DeviceManager.cpp` `command_ams_change_filament`. `control-authorization.ts` cites the Bambu Lab firmware announcement, the third-party integration wiki page and the community MQTT notes for the echo contract. The pinned local fixture is `tests/fixtures/bambu-reference-derived.ts`, whose values are invented and never captured from a printer. The synthetic broker is `packages/sim-tools/src/bambu-simulator.ts`, keeping control requests and read-only queries in separate logs (`requests`, `queries`). No reference covers close-drain behaviour; it is unspecified upstream. No statement here infers physical acceptance, and no status, timestamp, timeout or absence is used as proof.

## 7. The one next code unit

**Bambu driver-side enclosed send with a draining control transport.** Owned source: `packages/connector/src/bambu/control-driver.ts`, `packages/connector/src/bambu/control-transport.ts`. Owned tests: `tests/node/bambu-guarded-send.test.ts` (new), `tests/node/bambu-control.test.ts`, `tests/node/bambu-command-payloads.test.ts`, `tests/unit/bambu-control-extended.test.ts`. It depends on the core owner unit for the guard interface and acknowledgement channel, and touches neither router, dispatcher, journal nor telemetry transport.

Supported actions are the advertised set above, through the simulator only; unavailable for real: every action, because the capability stays unselectable in production until the core unit lands.

Exact test targets: `node --test tests/node/bambu-guarded-send.test.ts`, `node --test tests/node/bambu-control.test.ts`, `node --test tests/node/bambu-command-payloads.test.ts`, `npx vitest run tests/unit/bambu-control-extended.test.ts`.

Acceptance: zero control requests before the final handoff; a delayed child or delayed close prevents quiescence; a revoke before the send produces no later write; a close failure fails closed and never marks the writer quiescent; packets, effects and status fields stay reference-matched; the legacy path is unchanged without a guard. No pass-through guarded wrapper, no second transport owner, no shared-interface edit, no production activation.

This document changes no executable file and owns no meaningful unit test; native publication gates own lint, typecheck and build.
