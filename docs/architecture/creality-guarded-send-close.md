# Creality enclosed send and asynchronous close

Status: source qualification for the approved exact7faf recovery scope. Read-only: no implementation, test change, activation, hardware, printer command or protocol change. Lines refer to this checkout. Scope: `packages/connector/src/creality/control-driver.ts`, its transport helper (`control-driver.ts:112-127`) and the frame builders it calls.

## The actual final command send

Every advertised action leaves through one write site, `for (const payload of payloads) socket.send(JSON.stringify(payload))` (`control-driver.ts:117`). The loop has no `await`, so every frame of one command leaves on one synchronous stack. Advertised: `CREALITY_ACTIONS` (`commands.ts:20-30`) plus `CREALITY_CFS_ACTIONS` (`commands.ts:33-36`), the latter only with `cfsFeed: true` (`config/creality.ts:22-26`, `pause-driver-router.ts:246-250`).

| Action                          | Final frame(s), `method: 'set'`                                                                                      | Source            |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------- |
| pause / resume / cancel         | `{pause:1}` / `{pause:0}` / `{stop:1}`                                                                               | `commands.ts:136` |
| set_temperature                 | `{nozzleTempControl:c}` / `{bedTempControl:{num:0,val:c}}` / `{boxTempControl:c}`                                    | `commands.ts:160` |
| set_fan                         | `{fan:on}` / `{fanAuxiliary:on}` / `{fanCase:on}`                                                                    | `commands.ts:206` |
| home                            | `{autohome:'X Y Z'}`                                                                                                 | `commands.ts:260` |
| set_light                       | `{lightSw:on?1:0}`                                                                                                   | `commands.ts:249` |
| start_print                     | `{opGcodeFile:'printprt:<path>'}`                                                                                    | `commands.ts:124` |
| set_speed                       | `{setFeedratePct:25\|100\|125}`, preceded by `{speedMode:1}` or `{speedMode:0}` when the printer reports `speedMode` | `commands.ts:83`  |
| load_filament / unload_filament | `{feedInOrOut:{boxId,materialId,isFeed:1\|0}}`                                                                       | `filament.ts:120` |

Only `set_speed` emits two frames. `start_print` uses `crealityGcodePath` (`gcode-path.ts:13-19`), a local name check with no filesystem read. The only other write is the CFS slot read `socket.send(JSON.stringify(CREALITY_BOXES_REQUEST))` (`control-driver.ts:259`), `{"method":"get","params":{"boxsInfo":1}}`, inside `plan()`.

## What can send after the final frame

`plan()` (`:227-287`) is pre-send; `transport.publish` (`:114-118`) is async with no `await` inside, so its sends are synchronous within the call; `wait()` (`:291-307`) rejects only on timeout; the 30 s lifetime timer (`:110`); the abort listeners (`:128`, `:289`); `void connect()` (`:288`), no socket once stopped; `socket.on('message')` (`:147`), reads only.

After the final frame no timer, queue, retry or callback in this driver can emit another frame, and the CFS read is strictly before the command. The socket's TCP buffer stays uncertain: `terminate()` discards unsent frames, so a frame accepted by `socket.send` may never arrive, the post-send wait times out, and the outcome is unknown and never retried.

## Can the guarded capability return a prevalidated synchronous closure

Yes; the split already exists. Phase A is asynchronous preflight — `current()` (`:320`), one-shot checks (`:321-327`), `attempted = true` (`:328`), `await plan(next, args)` (`:329`) — with no command send. Phase B is the payload loop (`:117`), synchronous. `transport.publish` already evaluates the guard and sends on the same stack (`:115-118`); that guard is `current()` plus `!signal.aborted` plus `request.beforeSend()` (`:338-339`), so no `await` sits between a true guard and the last `socket.send`.

A guarded entry point can therefore return a closure that re-checks stopped state, socket readiness and binding identity synchronously, then runs the same loop, with the dispatcher owning the authority check, `markWriteStarted` and the permit and handoff. The driver must not call `request.beforeSend()` there: the dispatcher's guard is one-use (`pause-dispatcher.ts:818-823`), so a second call breaks the contract. Legacy `execute` and `pauseOnce` (`:351-352`) keep calling `beforeSend()` inside `publish` and stay byte-identical; the guarded path is a sibling over the same internal phase helpers, not a wrapper around the legacy async execute. The send-time capture (`:332-336`) moves inside the closure on the guarded path; legacy capture points stay put. `stillAuthorized` is never read here, so the closure adds no re-authorization read and no extra `await`.

## Registration, close ownership, minimal transport change

The dispatcher coroutine starts at `pause-dispatcher.ts:963`, first await `verifyCommandV2` (`:971`); registration must precede it. Creality children to retain: the CFS read (`control-driver.ts:259-265`), the post-send wait (`:341-347`), the readiness wait in `prepare()` (`:376`).

`router.closeAttempt` (`pause-driver-router.ts:637-643`) calls `close()` (`:380-383`), which is `stop()` (`:100-109`) plus `transport.close()` (`:119-126`). Close drains: the lifetime timer; the pending `wait()` timer and promise, woken via `notify?.()` (`:108` → `:297-303`), clearing the timer and rejecting; the socket, terminated and awaited on its `close` event; `latest`, cleared with a null publication. The only file/read preflight is `crealityGcodePath`, a pure local check.

Close does not drain, so cannot prove: the in-flight `plan()` child, which settles only because `stop()` makes it reject while `transport.close()` resolves on the socket event; the `connect()` race, whose endpoint promise nobody awaits; and close failure itself, impossible today because `transport.close()` never rejects and returns immediately on an already closed socket (`:120-121`). A close that cannot fail cannot fail closed.

Minimal transport change, three additions in this driver only: a closed latch checked at both write sites (`:117`, `:259`), so a post-close write throws; a tracked promise for the CFS read, awaited by `transport.close()` before it resolves, so `closeAttempt` cannot resolve while that child unwinds; an explicit close failure path that leaves the latch set, so failure is fail-closed. No packet, parameter, frame or protocol change.

## Reference match

`docs/protocols/creality-commands.md` is the pinned local reference: OrcaSlicer `CrealityPrint.cpp` @ `07f38df2a4fd3439cffbf991ee41ee99ec71fbee` (446-505 set frames, 150-181 upload); printer-protocol-orchard `protocols/creality.md` @ `fd5026ef9ec8b6b0f7b22884a2f2389e614c8fdf` 153-176; ha_creality_ws @ `58c00818e8303a0d636bd05929cad215aed9ccb3` (`ws_client.py` 551, `const.py` 86-87); AccessSlice @ `620e023e5425137c58353ffa6974c260b103d134` (`app/creality_lan.py` 764-768, 771-795); Erinell K2 @ `c1bf222017c8fcfd40415649be46ba9369225fc4` (`src/Requests.ts` 32-33, 58-59; `src/Printer.ts` 261-267). Also cited in `commands.ts:1-15` and `filament.ts:1-17`; the state trace is pinned in `docs/compatibility/status-reference-creality.md`; the maker UI is `CrealityOfficial/CrealityPrint` @ `6262848e302b8c0d593f2b341cd01310aa2f58a1`, `D-MKTaRJ.js`.

Pinned local fixtures: `packages/sim-tools/src/creality-simulator.ts` (reference-derived, never captured); `tests/node/creality-speed-cfs.test.ts` (`boxsInfo` fixture 23-33, frames 126-136, CFS request order 186-189); `tests/node/creality-commands.test.ts` (frames 29-164); `tests/node/creality-control-wiring.test.ts` (one guard call, one `set` frame, 52-67).

Missing references: no source for a named Creality macro or a dedicated emergency stop (`docs/protocols/creality-commands.md:29,31`); neither is advertised, so neither blocks this unit. No source says whether terminating after `socket.send` can leave a command unexecuted, so "sent but unacknowledged" stays unknown and is never retried. `set_speed` and CFS have no hardware capture (`:38`), so no physical acceptance is inferred from a simulator.

## The one next code unit

Creality guarded enclosed send and close barrier. Depends on `implement-guarded-journal-runtime-owner`, which must land the dispatcher guard seam and the guarded capability type first. It changes no dispatcher, router, protocol or farm-protocol file.

Owned source: `packages/connector/src/creality/control-driver.ts` only — the phase split, the guarded entry points and the three transport changes above. `commands.ts` and `filament.ts` keep the packets and are not edited. Owned test: new `tests/node/creality-guarded-send-close.test.ts`, simulator-driven, no hardware, no printer command.

Literal targets: `node --test --test-concurrency=1 --test-timeout=120000 --test-force-exit tests/node/creality-guarded-send-close.test.ts`, plus the unchanged oracles `creality-speed-cfs.test.ts`, `creality-commands.test.ts` and `creality-control-wiring.test.ts` under the same runner.

Acceptance:

1. No command frame is written before the final handoff for any advertised action; the CFS read is the declared preflight.
2. A delayed child or close keeps the writer from reaching quiescence.
3. A revoke before the send produces no later write.
4. A failed close fails closed: latch set, no write follows.
5. Packets, effect fields and status fields match the pinned fixtures.
6. Guard absent: legacy unchanged, one guard call and one `set` frame per action.

Prohibited: pass-through guarded wrappers, a second transport owner, generic shared-interface edits, production activation.

Still unknown, and not settled by status, timestamp, timeout, absence, early promise resolution or public result: whether a buffered command frame reaches the printer before termination; whether the printer reports `speedMode` on the sending connection; the physical behaviour of CFS feed.
