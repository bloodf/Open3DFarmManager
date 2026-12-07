# Moonraker guarded send and asynchronous close

Status: read-only qualification — no implementation, test, hardware or product service. This qualifies `packages/connector/src/moonraker/pause-driver.ts` for the approved exact7faf recovery. Journal architecture stays in [guarded-journal-runtime-mount.md](guarded-journal-runtime-mount.md) and [replay-recovery-writer-fence.md](replay-recovery-writer-fence.md).

Lines are observed in this checkout at `1cf3a3d2`. The mount document's `pause-dispatcher.ts` citations are 16 lines earlier than this checkout at every anchor checked, from `beforeSend` `:802`→`:818` to the closing `closeAttempt` `:1306`→`:1322`; its `pause-driver.ts:1135` still resolves to the same statement.

## 1. One send site, and nothing sends after it

`pause-driver.ts:458` is the family's only write:

```ts
socket.send(wire, { binary: false, compress: false }, (error) => {
  if (error) stop()
})
```

`request()` (`:434`) reaches it in a fixed order: `now()` (`:442`), `readyToWrite()` (`:443`), the deadline check (`:446`), the reply slot and its timer (`:448`), the guard call (`:454`), the send (`:458`). The guard is the dispatcher's `beforeSend`, called from inside `request()`, so guard and byte write already share one stack with no await between them.

After the send the family holds only the reply promise, the `.then`/`.catch` chain (`:633`), `operationTimer` (`:619`), `lifetimeTimer` (`:370`), `pending.timer` (`:449`), the websocket `message`/`close` handlers (`:391`) and the `socket.send` completion callback (`:458`). Each resolves a promise, calls `stop()` or publishes a read-only observation; none writes to the socket. `stop()` (`:308`) sets `terminal`, clears the timers, rejects `opened` and `pending`, and calls `socket.terminate()`, after which `current()` (`:356`) refuses every later request.

## 2. Final command send per advertised action

Every advertised action except one is one websocket frame with `id: 2`.

| Action                                                                                                                           | Method                                                              | Builder                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `pause`/`resume`/`cancel`                                                                                                        | `printer.print.pause`/`.resume`/`.cancel`                           | `pause-driver.ts:170`                                                                          |
| `emergency_stop`                                                                                                                 | `printer.emergency_stop`                                            | `commands.ts:344`                                                                              |
| `home` (`G28`)                                                                                                                   | `printer.gcode.script`                                              | `commands.ts:349`                                                                              |
| `set_speed` (`M220 S<n>`)                                                                                                        | `printer.gcode.script`                                              | `commands.ts:371`                                                                              |
| `set_temperature`, `set_tool_temperature`                                                                                        | `printer.gcode.script` `SET_HEATER_TEMPERATURE`                     | `commands.ts:404`, `:212`                                                                      |
| `set_fan`/`set_led`/`set_pin`                                                                                                    | `printer.gcode.script` `SET_FAN_SPEED`/`SET_LED`/`SET_PIN`          | `commands.ts:228`, `:514`, `:310`; `control-outputs.ts:55`, `:66`, `:75`; `orca-u1-fans.ts:52` |
| `extrude`, `bed_mesh`, `gcode`, `jog`, `motors_off`, `z_babystep`, `set_factor`, `run_macro`, `load_filament`, `unload_filament` | `printer.gcode.script`                                              | `commands.ts:293`, `:272`, `:285`, `:264`, `:237`; `control-motion.ts:162`                     |
| `exclude_object`                                                                                                                 | `printer.gcode.script` `EXCLUDE_OBJECT NAME=`                       | `control-print-status.ts:39`                                                                   |
| `start_print`                                                                                                                    | `printer.print.start`                                               | `commands.ts:300`                                                                              |
| `file_op`                                                                                                                        | `server.files.delete_file`/`.post_directory`/`.move`                | `control-file-manager.ts:40`                                                                   |
| `power`                                                                                                                          | `machine.device_power.post_device`                                  | `control-power.ts:31`                                                                          |
| `queue_op`                                                                                                                       | `server.job_queue.post_job`/`.delete_job`/`.jump`/`.start`/`.pause` | `control-job-queue.ts:64`                                                                      |
| `timelapse`                                                                                                                      | `server.timelapse.render`/`server.files.delete_file`                | `control-timelapse.ts:59`                                                                      |
| `service`                                                                                                                        | `printer.restart`/`printer.firmware_restart`/`server.restart`       | `control-system-services.ts:7`                                                                 |
| `config_write`                                                                                                                   | **not the websocket** — HTTP `POST /server/files/upload`            | `control-config-editor.ts:194`                                                                 |

## 3. A prevalidated synchronous send closure is possible for the websocket actions

`guardedExecute` can return `{ send }` where `send` is exactly the `socket.send` call, without wrapping the legacy async `execute`. `request()` must be split additively into an arm step (slot, reply timer, `now()`, `readyToWrite()`) and an emit step, because `now()` and `readyToWrite()` currently sit inside the interval a handoff would enclose. Reads keep using `request()` unchanged.

`guardedPauseOnce` is unnecessary: the router always supplies `execute` (`pause-driver-router.ts:586`) and the dispatcher prefers it (`pause-dispatcher.ts:1152`), so `pauseOnce` (`pause-driver.ts:1240`) is unreachable.

`config_write` is not eligible. Its guard hook `beforeWrite` (`control-config-editor.ts:84`) is followed by a backup write (`:86`), two reads (`:87`, `:88`), the content write (`:91`), up to nine removals (`:92`), a verification read (`:96`) and an optional restart (`:102`). No single synchronous final send exists, so the action must be refused under a guard, not half-mounted.

## 4. Registration precedes the async child; identity is per binding

The attempt's async child is `prepare()`: the router opens the socket and awaits `fixed.prepare()` (`pause-driver-router.ts:490`), which awaits the open and one readiness query (`pause-driver.ts:565`). Registration must precede `driver.prepare` (`pause-dispatcher.ts:1125`) and the coroutine (`:963`).

The dispatcher prepares twice per binding: `releaseOnReadyEvidence` (`:882`) prepares at `:900` and closes at `:921`; the command path prepares at `:1125`. The router refuses a second attempt per binding (`pause-driver-router.ts:496`), so exactly one prepare wins. The writer identity must therefore bind the binding and the attempt, not the command id alone.

## 5. What close drains, and the minimal transport change

`closeAttempt` (`pause-driver-router.ts:637`) calls the driver's `close` (`pause-driver.ts:1315`), which is `stop()` plus the `closed` promise resolved on the websocket `close` event (`:389`). It drains the websocket, the reply promise, all timers, the abort listeners and the observation.

It does not drain the HTTP config transport. `configWrite` uses an editor cached per binding in the `editors` `WeakMap` (`:192`) that outlives the attempt, and its `fetch` signal (`:1128`) is `AbortSignal.any([request.signal, ownerSignal])`; `stop()` aborts nothing, so an in-flight upload can land after the attempt closed. The `fetchMoonrakerConfigfile` reads (`:664`, `:1012`) are not cancelled either.

Two changes, both inside this family: split `request()` into arm and emit; give each attempt its own abort controller that `close()` aborts, so the HTTP read and the config write are cancelled with the attempt. No payload, protocol or authority changes.

## 6. Reference match and fixtures

- `orca-u1-fans.ts:1` is a GPL-3.0-only port of `bloodf/u1control@9a3e3e0f…:src/u1control/u1.py` (`fan_command`); `mmu-gates.ts:1` a port of `bloodf/spooler@084e3da3…:plugin/spooler/moonraker.py`. Both keep `LICENSES/orca-plugins-GPL-3.0.txt`.
- `u1-audit.ts:199` pins Moonraker `b559b9a8…` (`klippy_connection.py`); `pause-driver.ts:189` pins the API contract to Moonraker `71f9e677…` (v0.9.3).
- Fixtures: `tests/fixtures/moonraker/printing.json`, `gcode-error.jsonc`, `klippy-shutdown.jsonc`, `webcams.jsonc`, `u1/{four-tools,generic-klipper,missing-fields}.jsonc` — status and telemetry snapshots.
- Missing: no vendored Moonraker source or control-endpoint fixture pins the envelope of `printer.print.pause`, `printer.emergency_stop`, `machine.device_power.post_device` or `server.files.*`. A frame-level match is provable against the local mock and these fixtures, never against hardware; no physical acceptance is inferred.

## 7. The next bounded code unit

**Moonraker enclosed-send and close barrier.** One unit, browser path only, dependent on `implement-guarded-journal-runtime-owner` for the guard seam.

Owned source: `packages/connector/src/moonraker/pause-driver.ts` only. Owned tests: `tests/node/moonraker-guarded-send-close.test.ts` (new), `tests/node/moonraker-pause-driver.test.ts` (changed, assertions preserved). No dispatcher, router, protocol, shared-interface or journal edit; no pass-through wrapper, no second transport owner, not selectable in production.

Supported under the guard: every action in section 2 except `config_write`. Refused before any write: `config_write`, `config_write` with `restart`, the unreachable `pauseOnce` entry point, and any action whose preflight read fails.

```
node --test tests/node/moonraker-guarded-send-close.test.ts
node --test tests/node/moonraker-pause-driver.test.ts
```

## 8. Acceptance

- No physical command frame reaches the socket before the guarded handoff invokes the returned closure. Read-only `printer.objects.query` preflight may reach the socket earlier, but must remain retained on the writer and drain on close before quiescence can be certified.
- The reply deadline starts when the reply slot is armed, before the command is sent. No `await` may be introduced between guarded preparation resolution and the final `guard.handoff`.
- The closure writes one frame whose method and params match the section 2 anchors and the pinned fixtures.
- A delayed child or close keeps the writer non-quiescent; a rejected close never settles.
- A revoke before the closure produces no later write.
- A close failure fails closed and poisons the writer.
- `ControlObservation` effect and status fields are unchanged.
- With no guard present, legacy `execute`/`pauseOnce` behaviour is unchanged.
- No proof from status, timestamp, timeout, absence, the public result or early promise resolution.

These F1/F2 corrections follow the integrated source reviewed in [moonraker-guarded-lifecycle-review.md](moonraker-guarded-lifecycle-review.md). In `packages/connector/src/moonraker/pause-driver.ts`, `query` uses `printer.objects.query`, `guardedExecute` retains its dispatch, `enclose` calls `armRequest` before returning the send closure, and `armRequest` starts the reply timer while arming. The dispatcher in `packages/connector/src/control/pause-dispatcher.ts` retains guarded preparation and performs the final checks and `guard.handoff` without an intervening `await`. The driver's `close()` drains retained children and send callbacks on successful close. A failed close remains fail-closed under the existing writer-poisoning requirement. The arm-to-handoff interval consumes the existing reply window. This correction records that contract without changing timer behavior, activation or authority, and makes no hardware acceptance claim.

## 9. Validation and resources

This document changes no executable file and owns no unit test; validation is Prettier on this file and `git diff --check`. Lint, typecheck and build remain owned by the native publication gate; integration, database, security and e2e acceptance stay deferred under the project completion rule. Formatting used the repository's pinned Prettier 3.10.1; nothing was installed. No container, simulator, database, printer or service was started, so no task-owned runtime resource required cleanup.

The F1/F2 wording correction was checked against the integrated source and with `git diff --check`. No formatter, test, lint, typecheck or build was run for this correction. Native independent review and qualification remain required before publication. Gortex returned no result for the bounded symbol query, so source verification used bounded text reads without creating an index. No hardware acceptance is claimed.
