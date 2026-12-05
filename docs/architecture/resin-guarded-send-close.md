# Resin guarded send and close qualification

Status: source qualification, read-only. No implementation, no test change, no activation. It qualifies the resin family — Anycubic Photon P1 Max, Phrozen Revo 14K, HALOT — for the queued guarded-journal runtime owner unit (`implement-guarded-journal-runtime-owner`), by tracing the actual final command send and the actual close/drain ownership. The journal architecture is not restated ([guarded-journal-runtime-mount.md](guarded-journal-runtime-mount.md)).

## Method and scope

Read: the three drivers, their transports (`anycubic-resin/session.ts`, `phrozen/transport.ts`, `phrozen/operations.ts`, `halot/session.ts`), the qualification lists, the dispatcher contract, the guard foundation and the router.

Navigation was bounded ripgrep with exact file ranges; no index was created, no daemon configured, no other repository state changed. Line numbers are this checkout's.

## What each family can actually send today

- **Photon P1 Max** — `cancel` only (`runtime/pause-driver-router.ts:267-280`), behind `PHOTON_RESIN_QUALIFIED_WRITES`, which ships empty (`anycubic-resin/qualification.ts:22`). Unavailable: the router refuses before the driver; also no stoppable job, or a closed session.
- **Phrozen Revo 14K** — `pause`, `resume`, `cancel`, plus `start_print` advertised but always refused (`phrozen/control-driver.ts:139-144`), behind `PHROZEN_QUALIFIED_WRITES`, empty (`phrozen/qualification.ts:14`). Unavailable: the router refuses before the driver.
- **HALOT** — `pause`, `resume`, `cancel` (`halot/qualification.ts:25-34`), behind `HALOT_QUALIFIED_WRITES`, empty (`halot/qualification.ts:21`). Unavailable: also every non-simulated binding (`halot/control-driver.ts:181-182`).

No resin write is reachable in production; only tests inject a qualification list (`tests/node/anycubic-resin-runtime.test.ts:26-32`). HALOT has no real-hardware write path at all (`docs/protocols/halot.md:70-71`).

## The exact final command send

**Photon P1 Max — `cancel`.** The last write is the MQTT publish at `anycubic-resin/session.ts:206`, reached from `exchange('print','stop',{taskid})` (`session.ts:492`) through the synchronous `send()` (`session.ts:228`). The packet is `{type:'print',action:'stop',timestamp:Date.now(),msgid:randomUUID(),data:{taskid}}` on `anycubic/anycubicCloud/v1/web/printer/132/<deviceId>/print`, qos 0.

The driver path is `control-driver.ts:178` → `session.stopPrint` → `control()` (`session.ts:352`) → `await read('status','query')` (`session.ts:481`, itself a publish) → job checks → `authorize()` (`session.ts:490`), which calls `request.beforeSend()` (`control-driver.ts:180`) → publish. Between `authorize()` returning true and the publish there is **no await**: guard and send share one stack, so the `PauseDriver` contract holds. After it the adapter awaits the printer's `stoped` report, bounded by the 2 s reply limit (`anycubic-resin/collection.ts:19`); on expiry the stop is uncertain and never resent (`session.ts:503-505`). No later command send exists: `control()` refuses a concurrent command instead of queueing it (`session.ts:356-358`), the `waitFor` timer only resolves a waiter, and the poll interval only publishes a local observation (`control-driver.ts:225`).

**Phrozen — pause/resume/cancel.** The last write is the SDCP frame at `phrozen/transport.ts:110`, inside `exchange`'s `send()` (`transport.ts:105-124`); Cmds are 129 pause, 131 resume, 130 stop (`phrozen/operations.ts:338-389`).

The guard runs at the instant of the send (`transport.ts:107`) and the send follows on the same stack, but that stack is **not** the driver's: `socket.onopen = send` (`transport.ts:125`) fires guard and write one or more event-loop turns after the driver awaited the adapter. Each command opens its own socket — the command exchange passes neither `session` nor `signal` (`phrozen/operations.ts:250`) and `openPhrozenSession` creates no `PhrozenSession` (`phrozen/session.ts:14-32`) — so the preflight `readAttributes()` and `currentJob()` reads each open their own socket too. After the send only reads remain (`observe()`, `operations.ts:227-241`). Late-send hazard: a socket opening after `close()` still runs its `onopen`, because the controller abort does not reach the signal-less command exchange, and still calls the driver's guard.

**HALOT — pause/resume/cancel.** The last write is `socket.send(JSON.stringify({cmd: command, token}))` at `halot/session.ts:185`, inside `write(command, guard)` after the open/authenticated checks (`session.ts:182`) and after `guard()` returns true (`session.ts:184`). The driver's guard calls `request.beforeSend()` (`halot/control-driver.ts:229`), so guard and send share one stack, as on the P1 Max. Before it: `await refresh()` (`control-driver.ts:195`) and the qualification/state checks. After it: the confirm loop (`control-driver.ts:239-252`) reads only, and `delay` is aborted by the controller signal. HALOT alone stops the transport at close (`socket.terminate()`, `session.ts:84`).

## Can a driver return a prepared synchronous send closure?

- **Photon P1 Max — yes.** The publish is already synchronous, adjacent to the guard. Split `stopPrint` into `prepareStop(filename)` (async: fresh status plus job checks) and `sendStop(taskId)` (sync: install the reply waiter, publish); `stopPrint` stays their composition in today's order.
- **HALOT — yes.** `write` is synchronous. Expose the prepared write so the driver can hand out the closure; keep `write(command, guard)` for the legacy path.
- **Phrozen — no, not as written.** The socket must be open when the closure runs: a two-phase exchange that opens the socket, builds the envelope and returns `{send, reply}`, `exchange` kept as the legacy wrapper, plus the abort signal plumbed into the command exchange.

Wrapping the legacy asynchronous `execute` is unacceptable in every family: the registry requires `finalSend` to be the actual synchronous send with bytes prepared already (`attempt-writer-registry.ts:157-161`), and a wrapper would let the transport reach the wire outside the enclosed interval.

## Registration, close and drain ownership

The router registers the attempt before the driver's asynchronous preparation (`runtime/pause-driver-router.ts:576` before `:577`), so the driver is owned before its first socket or read; a rejected `fixed.prepare()` leaves that registration behind, and only `closeAttempt` clears it. `closeAttempt` (`:637-643`) awaits `attempt.driver.close()` and nothing else.

What `close()` drains today: the P1 Max clears its timers and stops publishing, but its broker session is shared with the collection and never closed, and the in-flight command operation and reply waiter are not awaited; Phrozen aborts the discovery and status sockets but not the command socket, so a socket can still open and call the transport guard after `close()` resolved; HALOT terminates its socket synchronously and alone prevents a later send. None of the three can fail today, so the dispatcher's fail-closed branch (`pause-dispatcher.ts:1322-1325`) is unreachable here.

Under the guard the ordering already protects the journal: `boundaryClosed = true` precedes `closeAttempt` (`pause-dispatcher.ts:1319-1322`), so a late transport guard call cannot mark a write. Quiescence still needs the real barrier: `revoke` seals the writer, requests cancellation, and settles only after the close resolves and every retained child has settled (`attempt-writer-registry.ts:180-215`); a close rejection poisons writer and lifetime, so the drain never settles.

Admissible evidence is only the transport's own send record and the writer's `quiescent` state. Row status, timestamps, absence, the public result, `dispatcher.settled` and timeouts prove nothing (`journal-lifetime.ts:9-10`, `attempt-writer-registry.ts:5-8`).

## Reference match

P1 Max packets match the cited `anycubic-cloud-api` LAN command map and print capture (`anycubic-resin/models.ts:16-21`) and the stop evidence rows (`docs/fullfarmmanager/evidence/anycubic-resin.md:66,86`). Phrozen frames match the CBD SDCP V3.0.0 envelope (`phrozen/transport.ts:5`, `phrozen/operations.ts:14`). HALOT frames match `docs/protocols/halot.md:64-78`. The effect and status fields (`photonResinStatus`, `phrozenPrintState`, `halotStatus`) stay untouched. Pinned fixtures exist for the P1 Max (`tests/fixtures/anycubic-resin/p1-max-handshake.json`) and Phrozen (`tests/fixtures/phrozen/synthetic-revo-14k-v153.json`); **HALOT has no pinned fixture**, only protocol and evidence documents. No OrcaSlicer source covers these commands: the repository's OrcaSlicer-derived ports (`third_party/orca-ports/`) are spooler and UI only. No physical acceptance follows from this qualification.

## The one bounded next code unit

**P1 Max prepared stop send and close barrier.** Owned files: `packages/connector/src/anycubic-resin/session.ts` and `packages/connector/src/anycubic-resin/control-driver.ts`. Nothing else — not the dispatcher, router, journal, Phrozen or HALOT.

It depends on `implement-guarded-journal-runtime-owner`, which owns the dispatcher seam, the guard configuration, registration, retention and handoff; until that lands the capability is inert and unselectable.

It returns a prepared `send` closure for `cancel` only; `pause`, `resume`, `start_print` and `start_library_print` keep their existing refusals, and the unavailable cases above stay unavailable, including the uncertain stop that is never resent.

Literal test targets, by explicit path only: `node --test tests/node/anycubic-resin-prepared-send.test.ts` (new), `node --test tests/node/anycubic-resin-session.test.ts`, `node --test tests/node/anycubic-resin-runtime.test.ts`, against the loopback simulator `packages/sim-tools/src/anycubic-resin-simulator.ts` and the pinned fixture.

Acceptance: no `print/stop` publish before the final handoff, proven by the simulator's received-operation record and not by status or absence; a revoked writer leaves no later write, so the closure must be invalidated by the guard and not by the driver's own `stopped` flag; a delayed command operation keeps the close barrier pending; a close failure fails closed; the published packet, topic, qos and effect/status fields are unchanged; the legacy `execute`/`pauseOnce` path is untouched and still publishes exactly one stop after `beforeSend()` returns true; no second transport owner, no pass-through guarded wrapper. The fence's own delayed-child and close-failure criteria stay with the dependency unit and must not be weakened here.

## Resource cleanup

Only this document was created. Temporary work used the task-owned `$ORQ_TMP` directory; no container, image, volume, worktree, simulator instance or background process was created, and no shared daemon or index was modified.
