# Bambu guarded advertisement disposition

Status: read-only qualification of finding **F5** in [bambu-guarded-lifecycle-review.md](bambu-guarded-lifecycle-review.md), which asks whether a guarded Bambu preparation for an action outside the reference-qualified advertised signed set can reach a command write. This document records the actual limits, binding and router checks, the concrete excluded actions and the supported-command parity, and closes F5 as **no code needed**. No implementation, test, protocol, payload, status-field, advertised set or manufacturer claim was changed.

## 1. The advertised set that is actually bound

The router is the one source of what a printer advertises, and for Bambu it is computed as:

- `controls(binding)` Bambu branch: `bambu.control ? bambuControls(config.bambuModel?.(binding) ?? bambu.model, config.gcodeConsole?.(binding) === true) : []` ([pause-driver-router.ts:314](../../packages/connector/src/runtime/pause-driver-router.ts)).
- `bambuControls` filters `ExtendedControlAction.options` by `supportedBambuActions(model)`, excludes `UNADVERTISED = ['jog', 'extrude']`, and admits `gcode` only when the console switch is on ([control-support.ts:11](../../packages/connector/src/bambu/control-support.ts), [control-support.ts:17](../../packages/connector/src/bambu/control-support.ts)). Without a provisioned model it returns `MOONRAKER_CONTROLS`, which is lifecycle only ([control-actions.ts:107](../../packages/farm-protocol/src/control-actions.ts)).
- `supportedBambuActions` returns fourteen actions and **does not contain** `set_tool_temperature`, while `buildBambuCommand` still builds it ([commands.ts:46](../../packages/connector/src/bambu/commands.ts), [commands.ts:138](../../packages/connector/src/bambu/commands.ts)).

Observed advertised sets for a control-enabled binding:

| Scope                    | Advertised actions                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| model `X1C`, console off | `pause`, `resume`, `cancel`, `set_temperature`, `set_fan`, `home`, `set_light`, `set_speed`, `start_print`, `load_filament`, `unload_filament` |
| model `X1C`, console on  | the same eleven plus `gcode`                                                                                                                   |
| no provisioned model     | `pause`, `resume`, `cancel`                                                                                                                    |

`set_tool_temperature`, `jog` and `extrude` are never advertised in any scope. `gcode` is advertised only with the local console switch on. Nothing on the wire can widen any of these: the model is a local provisioning fact and the console is a local admin switch.

## 2. The three rejection anchors

Every authority path that can reach a guarded Bambu preparation passes an advertisement gate that refuses **before** the family driver is called, and therefore before any command write.

1. **Dispatcher, before the claim.** An action other than `clear_hold` that is not in `driver.controls?.(printerBinding) ?? ['pause']` is finalised as `unsupported-action` and returns ([pause-dispatcher.ts:1125](../../packages/connector/src/control/pause-dispatcher.ts)). This precedes `releaseOnReadyEvidence`, `claimCommand`, `driver.prepare` and the single `guard.handoff`. The default `?? ['pause']` is fail-closed when a driver exposes no `controls`. Two earlier gates sit in the same coroutine: `controlWithinLimits` ([pause-dispatcher.ts:601](../../packages/connector/src/control/pause-dispatcher.ts)) and the guarded-surface refusal for a driver that exposes neither guarded member ([pause-dispatcher.ts:610](../../packages/connector/src/control/pause-dispatcher.ts)).
2. **Router `guardedExecute`.** `advertised = controls(input.binding).includes(action) && !!execute`, plus `controlWithinLimits`; a refusal returns a `DriverRefusalError` **before** the family driver call ([pause-driver-router.ts:587](../../packages/connector/src/runtime/pause-driver-router.ts)).
3. **Router `guardedPauseOnce`.** `action = input.action ?? 'pause'`, then the same `controls(input.binding).includes(action) && !!pause` gate, refusing before the family driver call ([pause-driver-router.ts:606](../../packages/connector/src/runtime/pause-driver-router.ts)).

The legacy `execute` gate is unchanged and still refuses an unadvertised action before the driver ([pause-driver-router.ts:625](../../packages/connector/src/runtime/pause-driver-router.ts)).

## 3. Reachability of the guarded path

- Production opens no guard. The only non-test caller of `runPauseControl` supplies no `guardedDriverFor` ([agent.ts:1319](../../packages/connector/src/runtime/agent.ts)), so the guard stays undefined and `browserDriver` falls back to the router composition ([pause-control.ts:239](../../packages/connector/src/runtime/pause-control.ts), [pause-control.ts:508](../../packages/connector/src/runtime/pause-control.ts)).
- The API path refuses guarded dispatch outright when a guard is configured, and never calls a guarded member ([api-command.ts:507](../../packages/connector/src/runtime/api-command.ts)).
- A Bambu `PreparedPauseDriver` can only be built inside `router.prepare`, which also refuses a binding without `control` ([pause-driver-router.ts:490](../../packages/connector/src/runtime/pause-driver-router.ts)). The composition wrappers spread the router and override only `controls` and `execute`, never the guarded members ([queue-collection-hold.ts](../../packages/connector/src/control/queue-collection-hold.ts), [library-print-start.ts](../../packages/connector/src/runtime/library-print-start.ts)).

## 4. Evidence

Disposable probes ran against the real router with a mocked transport: no network, no simulator service, no printer, and no `send()` call, so no frame ever left the process. They were not added to the repository and no existing test was replayed.

**Excluded actions refuse before any write.** For each scope, every protocol action outside the advertised set was submitted to `router.guardedExecute` on a fresh prepared attempt. All were refused with `DriverRefusalError` `refusal=unsupported-action`, with zero publish frames written.

| Scope                    | Protocol actions | Excluded | Refused as `unsupported-action` | Frames written |
| ------------------------ | ---------------- | -------- | ------------------------------- | -------------- |
| model `X1C`, console off | 36               | 25       | 25 / 25                         | 0              |
| model `X1C`, console on  | 36               | 24       | 24 / 24                         | 0              |
| no provisioned model     | 36               | 33       | 33 / 33                         | 0              |

The concrete excluded actions named in F5 behaved as follows, each on its own attempt:

- `guardedExecute('set_tool_temperature', { tool: 0, target_c: 200 })` — refused `unsupported-action`, 0 frames.
- `guardedExecute('jog', …)` — refused `unsupported-action`, 0 frames.
- `guardedExecute('extrude', …)` — refused `unsupported-action`, 0 frames.
- `guardedExecute('gcode', …)` with the console switch off — refused `unsupported-action`, 0 frames; with the switch on it is advertised and passes the gate.
- `guardedPauseOnce({ action: 'set_tool_temperature', … })` — refused `unsupported-action`, 0 frames.
- Legacy `execute('set_tool_temperature', …)` — refused `unsupported-action`, 0 frames.

**Supported-command parity is preserved.** No advertised action was refused as `unsupported-action` in any scope (11/11, 12/12 and 3/3). With protocol-valid arguments on a fresh attempt each, ten of the twelve advertised actions produced a prepared send with zero frames written: `pause`, `resume`, `cancel`, `set_temperature`, `set_fan`, `home`, `set_light`, `set_speed`, `start_print` and `gcode` (console on). `load_filament` and `unload_filament` were refused inside the driver because the synthetic report carries no target temperature, which is a report dependency and not a gate; both refused before any write. Payload shapes for the advertised actions remain the reference-matched ones built by `buildBambuCommand`.

An independent read-only qualification of the same claim, performed separately from the probes, reached the same conclusion and is the basis for this disposition: no reachable boundary violation.

## 5. Counterexample to the F5 framing

F5's mechanism is accurate at the driver level: `preflight` performs no advertisement check and the guarded members are thin wrappers over it ([control-driver.ts:268](../../packages/connector/src/bambu/control-driver.ts), [control-driver.ts:361](../../packages/connector/src/bambu/control-driver.ts)), so a direct call can build a `set_nozzle_temp` payload and, after a handoff, write it.

That surface is an intentional broader internal API, not a boundary defect:

- `buildBambuCommand` builds `set_tool_temperature` deliberately, with the source comment that it is built but not advertised on the signed path ([commands.ts:138](../../packages/connector/src/bambu/commands.ts)).
- `jog` and `extrude` are detail-page motion commands, excluded from the signed catalogue by design ([control-support.ts:7](../../packages/connector/src/bambu/control-support.ts)).
- No signed envelope, browser command or API command reaches it: each passes the dispatcher gate and then the router's guarded gate first.

Treating that internal surface as a defect without a reachable boundary violation would manufacture a change. The correct disposition is to leave the source unchanged.

## 6. Stale statements in the review document, recorded without editing it

- **A1 no longer holds.** The router does forward the guarded surface, gated ([pause-driver-router.ts:587](../../packages/connector/src/runtime/pause-driver-router.ts), [pause-driver-router.ts:606](../../packages/connector/src/runtime/pause-driver-router.ts)).
- **F5's "mitigation today" understates the current state.** Unreachability now rests on the absence of a production guard **and** on the two guarded router gates, not on A1.
- **F5's fix part (a) is already implemented.** Only part (b), a driver-side `preflight` advertisement guard, is unimplemented, and it is unreachable.
- **Anchor drift.** The review's dispatcher pre-claim anchor is now [pause-dispatcher.ts:1125](../../packages/connector/src/control/pause-dispatcher.ts), its guarded-surface anchor [pause-dispatcher.ts:610](../../packages/connector/src/control/pause-dispatcher.ts), its router `execute` anchor [pause-driver-router.ts:625](../../packages/connector/src/runtime/pause-driver-router.ts), and its driver guarded members [control-driver.ts:361](../../packages/connector/src/bambu/control-driver.ts).

## 7. Limitations

- Production opens no guard, so the guarded branch is not entered at all today; the gates were exercised directly rather than through a live guarded dispatch.
- The driver `preflight` remains advertisement-blind. If a future composition supplies `guardedDriverFor` with a driver that is not the router, or hands a directly opened Bambu driver to a dispatcher or guard, the wider surface becomes live. The dispatcher's `?? ['pause']` default keeps that case fail-closed.
- `controlWithinLimits` permits `set_tool_temperature` up to the extruder ceiling, so limits are not a second barrier; advertisement is the only one.
- The guarded path is narrower than the legacy path for `start_library_print` and `confirm_collection`: the composition wrappers widen `controls` for the dispatcher, and the router's guarded gate then refuses them. That is a refusal, not a violation.
- CodeGraph 1.6.2 reported no index for this checkout even after a sync attempt, so navigation used bounded exact-range reads and narrow searches instead of graph retrieval.
- No hardware acceptance is claimed, no physical printer was contacted, and no activation, configuration or deployment was performed.

## 8. Disposition

F5 is closed as **no code needed**: there is no reachable boundary violation, the advertised set and manufacturer claims are unchanged, and legacy supported behaviour is preserved. This document changes no executable file and owns no unit test; the native publication gates own lint, typecheck and build.
