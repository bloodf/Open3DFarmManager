# Anycubic LAN: guarded send and asynchronous close

Status: source qualification for the Anycubic LAN family only. It activates
nothing, adds no authority and changes no executable file. The core guarded
runtime is a separate queued unit (`implement-guarded-journal-runtime-owner`);
the journal lifetime, the writer registry and the dispatcher seam stay in
[guarded-journal-runtime-mount.md](guarded-journal-runtime-mount.md). Cloud and
resin are separate families and are not qualified here.

## The actual final send, per advertised action

The family advertises `pause`, `resume`, `cancel`, `set_temperature` (extruder
and bed), `set_fan` (part) and, on the S1 Max only, `set_light`
(`anycubic/control-support.ts:18`; `start_print` is not advertised here). Each
ends in one MQTT QoS 0 publish on
`anycubic/anycubicCloud/v1/web/printer/{modelId}/{deviceId}/{type}`
(`anycubic/control-transport.ts:287`):

| Action                     | Packet                                                               |
| -------------------------- | -------------------------------------------------------------------- |
| `pause`                    | `print` / `pause`, `data:{taskid:'-1'}`                              |
| `resume`                   | `print` / `resume`, same shape                                       |
| `cancel`                   | `print` / `stop` (`control-support.ts:59`)                           |
| `set_temperature` extruder | `print` / `update`, `settings.target_nozzle_temp`                    |
| `set_temperature` bed      | `print` / `update`, `settings.target_hotbed_temp`                    |
| `set_fan`                  | `print` / `update`, `settings.fan_speed_pct`                         |
| `set_light` (S1 Max)       | `light` / `control`, `data:{type:2, status:0\|1, brightness:0\|100}` |

Shapes come from `anycubic/commands.ts:20`; payloads also carry `timestamp` and
`msgid` minted at build time (`commands.ts:25`). A bed target above the model
maximum is refused before the write (100 °C for 20028, 120 °C for 20029;
`anycubic/models.ts:15`).

All pre-send work in `send()` (`anycubic/lan-control-driver.ts:448`) is
synchronous: `current()` (`:298`), the attempt gate (`:454`), the qualification
and print-state checks, and the payload build. `publishWeb`'s executor runs
synchronously, so the legacy gate `beforeSend()` (`control-transport.ts:283`)
and the write (`:287`) happen in one tick.

## What can still write after it

- The 500 ms read poll (`lan-control-driver.ts:351`) publishes `info/query` and
  `light/query` through its own gate, not the journal guard, until `stop()`;
  the MQTT keepalive (60 s default) writes PINGREQ frames, and close destroys
  both.
- No deferred-send queue exists: `queueQoSZero: false`
  (`control-transport.ts:142`) with QoS 0 means a publish while disconnected is
  not queued; its callback gets `Error('No connection to broker')`.
- `client.end(true, …)` (`control-transport.ts:150`) destroys the socket:
  buffered bytes are discarded, not flushed, and bytes already handed to the
  kernel may still arrive. Neither is observable, so the outcome stays unknown
  and is never resent.
- A backpressured publish waits for `drain`; a destroyed socket never drains,
  so that publish promise can stay pending forever.

## Can the guarded capability return a prevalidated synchronous send closure?

For the write, yes; for the whole command, no.

`publishWeb` cannot be that closure: it calls the legacy `beforeSend()` gate
itself and re-runs its own pre-checks (`control-transport.ts:275`), which
inside the guarded interval would be a second authority call and a stale
re-check; it also returns a promise, while the handoff takes `() => undefined`
(`control/attempt-writer-registry.ts:158`). The family needs one new transport
primitive: bytes prepared before the handoff, a synchronous write, and the
write-completion promise returned for later awaiting. `publish`, `publishFile`
and `publishWeb` keep their exact behavior, because the Kobra 3 cloud path
shares this module; no wire shape changes.

`attempted`, `action`, `actionArgs`, `sentFilename` and `sentSequence`
(`lan-control-driver.ts:487`) move into the closure, since they describe a send
that happened. `sentMono` is a clock read; the sequence filter dominates, so it
may be stamped before the handoff. The confirmation `wait()` (`:497`) is after
the write by nature and cannot be inside the closure, and `guardedExecute` /
`guardedPauseOnce` must not join the shared `PauseDriver` interface, which the
queued core unit owns.

## Registration, close and the drain gap

The transport connects eagerly at open time (`lan-control-driver.ts:95` →
`control-transport.ts:215`) and the read poll starts on connect (`:349`). The
router opens the driver inside `prepare`, and the dispatcher calls
`driver.prepare` after `guard.register`, so registration already precedes the
connect and the first poll; the guarded capability must keep that order.

No file or read preflight exists in the send window: the client certificate,
password and CA files are read once in `openReader`
(`lan-control-driver.ts:88`), before `prepare()`, and `current()`'s binding
re-check is an in-memory lookup.

`close()` (`:536`) drains the confirmation wait, through `stop()`'s `notify`
(`:287`), clears the poll and the 30 s lifetime timer, and destroys the
socket. It does **not** drain a pending publish promise, so a backpressured
send can leave the attempt's promise pending and the writer never quiescent.
The minimal transport lifecycle change is to track in-flight publishes and
settle them on close, so `close()` resolving implies no publish promise is
pending. A failing close is fail-closed: `stop()` runs first, no further write
can start, the outcome stays unknown and is not retried.

## References and fixtures

Reference: `rvanderp3/kobra-connect@3edba24` (`commands.ts:3`), owner
reference `bloodf/kobracontrol@1cd140a`, hardware validation
`chrisfore/anycubic_ha_local@8ef65af`; evidence record
`docs/fullfarmmanager/evidence/anycubic-fdm-models.md`. Fixtures:
`packages/sim-tools/src/anycubic-simulator.ts` implements the same web-topic
requests and exposes `writes` and `queries`;
`tests/node/anycubic-lan-commands.test.ts` pins the packet shapes;
`tests/node/fix-963.test.ts` already asserts an empty `sim.writes` on refusal.

Missing: no supervised hardware run for 20028/20029, so
`ANYCUBIC_QUALIFIED_WRITES` ships empty (`anycubic/models.ts:48`); the Kobra 4
command shapes are inferred from the shared protocol, not observed per field;
the simulator's periodic reports, the one-client limit and the client
certificate are simulator liberties or open gaps. No physical acceptance is
inferred.

## One bounded next code unit

`implement-anycubic-lan-guarded-send-close`, dependent on
`implement-guarded-journal-runtime-owner`.

Owned: `packages/connector/src/anycubic/lan-control-driver.ts`,
`packages/connector/src/anycubic/control-transport.ts`, new
`tests/node/anycubic-lan-guarded-send.test.ts`. Not owned:
`control/pause-dispatcher.ts`, `runtime/pause-driver-router.ts`,
`control/command-journal.ts`, `control/attempt-writer-registry.ts`,
`control/journal-lifetime.ts`, `anycubic/control-driver.ts` (cloud),
`anycubic-resin/*`, `packages/farm-protocol/*`.

Supported: pause, resume, cancel, extruder and bed temperature, part fan, light
on the S1 Max, with a qualified pair. Really unavailable: an unqualified model
or firmware refuses before any write; `set_light` on the Kobra 4 is refused;
temperature or fan while idle is refused; a bed target above the model maximum
and a chamber heater are refused.

Literal target: `node --test --test-concurrency=1 --test-timeout=120000
--test-force-exit tests/node/anycubic-lan-guarded-send.test.ts`.

Acceptance: no write reaches the simulator before the final handoff
(`sim.writes` empty, only reads in `sim.queries`); a delayed child or close
keeps the attempt from reaching quiescence; a revoke before the send leaves
`sim.writes` empty; a failing close is fail-closed, with no later write and no
resend; recorded packet, effect and status fields match the existing reference
shapes; with no guard present the legacy path is unchanged. Proof is never a
status, timestamp, timeout, absence or an early promise resolution. No
pass-through guarded wrapper, no second transport owner, no shared-interface
edit, no production activation.

## Validation

Bounded ripgrep and exact file ranges over this family; no navigation index was
initialized and no daemon was changed. No test was executed: this document
changes no executable file and owns no unit test. Lint, typecheck, build and
the deferred integration suites stay with the native publication gate.
