# Anycubic cloud guarded send and close

Status: source qualification only. No implementation, no activation, no protocol or payload change. Qualifies the Anycubic cloud family for the enclosed send and asynchronous close the approved exact7faf recovery needs; journal architecture stays in [guarded-journal-runtime-mount.md](guarded-journal-runtime-mount.md).

Scope: `anycubic/control-driver.ts` and `control-transport.ts`. The cloud family is model `20024` only, over the `anycubicCloud` MQTT topics (`control-driver.ts:118-128`); LAN models delegate to `lan-control-driver.ts`, resin excluded.

## Advertised actions and the exact final send

Serial is `${modelId}/${deviceId}` (`control-driver.ts:168`). Control actions go to `…/printer/public/{serial}/print/request` or `…/light/request`; `start_print` goes to `…/slicer/printer/{modelId}/{deviceId}/print`. Every packet carries `timestamp` and `msgid` (`commands.ts:25`); control packets carry `data.taskid:'-1'`.

| Action          | Final packet                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------- |
| pause / resume  | `{type:'print', action:'pause'\|'resume'}`                                                    |
| cancel          | `{type:'print', action:'stop'}`                                                               |
| set_temperature | `{type:'print', action:'update', data:{settings:{target_nozzle_temp\|target_hotbed_temp:V}}}` |
| set_fan         | `{type:'print', action:'update', data:{settings:{fan_speed_pct:V}}}`                          |
| set_light       | `{type:'light', action:'control', data:{type:3, status:0\|1, brightness:0\|100}}`             |
| start_print     | `{type:'print', action:'start', data:{taskid:'-1', filename, filetype:1}}`                    |

Anchors: `commands.ts:20-66`, `control-support.ts:48-84`, `files.ts:357-391`, `control-transport.ts:228,260,287` (the write). One packet per attempt: no retry, no queue.

## What can still act after the final send

- No deferred send: `queueQoSZero:false` (`control-transport.ts:141`) plus the pinned mqtt 5.17.0 store rule drop an offline QoS-0 publish with `No connection to broker` instead of storing it.
- The reconnect timer (`control-transport.ts:209-211`) only reconnects, never sends; `maxReconnects:0` (`control-driver.ts:184`) ends it.
- After `client.end(true,…)` (`control-transport.ts:150`) the client is `disconnecting`, so a later publish fails synchronously and sends nothing: no command can follow a close. Driver timers (30 s lifetime `:162`, wait timeout `:244`) only stop the attempt.

Post-send effects are receive-side reports and the write-completion callback only; the callback proves the socket handoff, never the printer's receipt. A forced close can discard a packet already handed to the socket: the outcome stays unknown, only a report is evidence, nothing is retried.

## Can the capability return a prevalidated synchronous closure?

Yes, and not by wrapping the legacy async `execute`.

Legacy `send()` (`control-driver.ts:265-322`) cannot be the source: it awaits `transport.publish` (`:311`) then the acknowledgement `wait()` (`:313`) and latches `action`, `actionArgs`, `sentSequence`, `sentMono` before the write (`:286-289`), so wrapping it would place the send before the dispatcher's handoff, which the fence forbids.

The write is already synchronous from guard-true to `client.publish`: `beforeSend()` and the publish sit in one promise executor (`:224`/`:228`, `:256`/`:260`, `:283`/`:287`), no await between. A sibling preparation path can return a synchronous `send` closure if it re-runs the transport preflight at send time (`stopped`, `connected`, size — `:221`, `:244`, `:275`); never calls `request.beforeSend()` again, because that guard is one-use (`pause-dispatcher.ts:819-823`) and a second call breaks the contract, ending the attempt as `driver-contract` — the transport needs a guard-free send entry; captures `sentSequence`/`sentMono` at the write, since `waitForPaused` compares against them (`control-driver.ts:328-338`); and re-runs `current()` (`:144-151`) inside the closure: that binding read can change before handoff.

The mount's proposed shape (`guarded-journal-runtime-mount.md:120-133`) is insufficient here: this family acknowledges from a report the driver owns (`wait()` `:242-258`, `waitForPaused` `:326-342`), while the dispatcher demands `rpc.acknowledged === true` (`pause-dispatcher.ts:1191-1199`) first, so the capability must say which carries the acknowledgement. Without it the legacy path stays unchanged.

## Registration, cancellation and close ownership

The only child that can send is the dispatcher coroutine (`pause-dispatcher.ts:963` → `:1152`); registration must precede it. The driver has no async child.

`closeAttempt` (`pause-driver-router.ts:637-643` → `control-driver.ts:353-356` → `control-transport.ts:145-158`) drains the driver timers, the pending acknowledgement wait (through `notify` `:160`), the observation and the MQTT connection. It does not drain the in-flight socket write, the publish callback, or the dispatcher coroutine still awaiting the driver: a close resolving while the child is pending is not quiescence. The forced close discards pending writes, so the outcome is unknown, never applied; a rejected close becomes a never-settling await (`pause-dispatcher.ts:1322-1325`) and must keep the writer `revoking` or poisoned. Read preflights (`readAnycubicPrinterBinding` `:144-151`, password `:171-176`, CA `:177`) precede the attempt; a changed binding fails the send.

No completion, drain or inspection proof may come from row status, timestamps, absence, a timeout, an early promise resolution, the public result or `dispatcher.settled` — the public result resolves in the dispatcher `finally` (`:1365`), after `closeAttempt` (`:1322`).

## Reference anchors

`commands.ts:3` cites the kobra-connect MQTT document without a commit, while `files.ts:21-27` pins two upstream commits and `third_party/orca-ports/orca-kobra-direct/NOTICE.md` pins the LAN side with the rule that reconnect is transport recovery, never a command replay — the rule this family keeps.

Pinned local fixtures: `tests/node/anycubic-control-wiring.test.ts` (local TLS broker; exact packet per action `:301-333`, `:423-429`; one guard call `:412`; no send on a refused or aborted guard `:444`, `:453`) and `packages/sim-tools/src/anycubic-simulator.ts` (cloud topics `:486-509`; 20024 report shape `:290-332`). The wiring stub accepts only `printer/public/{serial}/{type}/request` (`:190-194`), so `start_print` has no stub coverage there; the sim-tools simulator covers it but needs a model-prefixed serial (`:71`, `:87-88`).

Missing reference: no pinned manufacturer document covers the `anycubicCloud` v1 request topics or the `data.state` report enum the driver parses (`control-driver.ts:29-46`); those fields match the local simulator only. No physical acceptance is inferred.

## Next unit

One unit, this family only: the Anycubic cloud enclosed send and its transport lifecycle.

- Owned files: `anycubic/control-driver.ts`, `anycubic/control-transport.ts`, new `tests/node/anycubic-cloud-guarded-send.test.ts`. No dispatcher, relay, router, protocol or shared-interface file.
- Depends on `implement-guarded-journal-runtime-owner`: this base has no `guardedExecute`, `guardedPauseOnce` or `config.guard` in `pause-dispatcher.ts`, so the seam must land first.
- Supported actions: the seven advertised actions above. Unavailable cases: heater `chamber` and a fan other than `part` (`control-support.ts:62`, `:74`: generic failure, not a typed refusal), a non-string filename (`control-driver.ts:295-299`), a filename the printer does not hold, and any model other than `20024` (`:121-128`).
- Test targets, exact paths only: `node --test --test-concurrency=1 --test-timeout=120000 --test-force-exit tests/node/anycubic-cloud-guarded-send.test.ts`, and the same for `tests/node/anycubic-control-wiring.test.ts`.
- Acceptance: zero send before the final handoff; a delayed child or close keeps the writer from becoming quiescent; a revoke before the send produces no later write; a close failure is fail-closed; packets, effect and status fields stay reference-matched; legacy behaviour is unchanged when the guard is absent. No pass-through guarded wrapper, no duplicate transport owner, no shared-interface edit, no production activation.

## Validation

No executable file changed, so no unit test is owned here. Validation is Prettier on this file and `git diff --check`; lint, typecheck, build and the deferred integration, database, security and e2e suites stay with the native publication gate.
