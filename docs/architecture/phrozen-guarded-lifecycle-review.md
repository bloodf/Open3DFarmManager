# Phrozen guarded CANCEL lifecycle review

Status: bounded source review of the newly integrated Phrozen guarded final-send, transport drain, legacy command parity and unsupported-operation refusal. Read-only. No product, test, configuration or authority change. Reviewer family: one (MiniMax-M4 through T3 Code); no independent second family was available or bypassed.

Reviewed commit: `708f2055` — `feat(connector): prepare guarded Phrozen stop and drain transport` (`packages/connector/src/phrozen/{control-driver,operations,transport,index,session}.ts`, `tests/node/phrozen-prepared-send.test.ts`), as integrated at `ca681515`.

## Verdict

**Accept with four latent defects, none reachable in the shipped configuration.**

The prepared final send is real, single-use and synchronous; the drain now owns every WebSocket the family opens; unsupported actions refuse before any transport work. The defects are in the _refusal and close_ edges, not in the send.

Two independent gates keep the whole reviewed path dormant today:

1. `PHROZEN_QUALIFIED_WRITES` ships empty (`packages/connector/src/phrozen/qualification.ts:14-15`) and the only override is a test seam (`packages/connector/src/runtime/agent.ts:242-245`, `:1348`; `packages/connector/src/config/runtime.ts:229-237` keeps an unqualified pair read-only). No Phrozen write is reachable.
2. The guarded branch needs `guard`, which exists only when `guardedDriverFor` is supplied (`packages/connector/src/runtime/pause-control.ts:239-246`); production never supplies it (`packages/connector/src/runtime/agent.ts:1319-1365`; already recorded at `docs/architecture/guarded-api-command-chain.md:56`). `guardedExecute`/`guardedPauseOnce` are therefore never called in production.

So: **F1 becomes enabled the moment one Phrozen pair is qualified** (legacy path, no guard needed). **F2, F3 and F4 additionally need a guarded composition.** Nothing here is an active production defect, and nothing here certifies any surface outside this commit.

## Method and scope

Read: the five changed Phrozen files at `ca681515`, the dispatcher contract and its guarded branch, the router's Phrozen selection/registration/close, the qualification lists, the sibling HALOT driver as the family reference, and the pre-implementation prescription in [resin-guarded-send-close.md](resin-guarded-send-close.md). That document is not repeated here; it is used only as the contract this implementation had to meet.

**Navigation gap:** Gortex was preferred but unusable for this checkout. `gortex status` returned `daemon unresponsive: "status" got no response within 30s`, and `gortex repos` reports `Open3DFarmManager` indexed at `53397c9a` on 2026-12-01 (`stale`) against this worktree's `ca681515`. No index was created, no daemon or store was touched. Navigation fell back to bounded `ripgrep` plus exact file ranges; every citation below is a line of this checkout.

## What the integration actually does

| Concern             | Exported code                                                                                                                                                                                                  | Caller                                                                                                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guarded final send  | `preparePhrozenExchange` (`phrozen/transport.ts:239-253`) returns `{ send, reply }`; the closure at `transport.ts:190-196` throws when already used, settled or aborted, then calls `send()` on the same stack | `prepareStop` (`phrozen/operations.ts:333-391`) → `prepareSend` (`phrozen/control-driver.ts:176-232`) → `driver.guardedExecute` / `guardedPauseOnce` (`:235-237`) → dispatcher `pause-dispatcher.ts:1265-1299` |
| Transport drain     | `createPhrozenTransportOwner` (`phrozen/transport.ts:30-83`) tracks every socket, closes them on abort and awaits their `close` events                                                                         | `connectPhrozen` (`phrozen/index.ts:84-86`, `:169-176`), inherited by every exchange (`transport.ts:128`, `:136`)                                                                                              |
| Legacy parity       | `send` / `pause` / `resume` / `stop` unchanged (`phrozen/operations.ts:399-450`, `control-driver.ts:124-174`)                                                                                                  | router `execute` / `pauseOnce` (`runtime/pause-driver-router.ts:586-627`)                                                                                                                                      |
| Unsupported refusal | `prepareSend` refuses everything but `cancel` (`control-driver.ts:181-185`)                                                                                                                                    | dispatcher, which calls `guardedExecute` for **every** action under a guard (`pause-dispatcher.ts:1265-1276`)                                                                                                  |

The late-send hazard recorded in `resin-guarded-send-close.md` ("a socket can still open and call the transport guard after `close()` resolved") is closed: a command exchange now inherits `endpoint.owner.signal` (`transport.ts:128`) and the owner aborts tracked sockets (`transport.ts:70`). `openPhrozenSession` also closes the adapter on identity mismatch (`phrozen/session.ts:35-43`), which the previous code leaked.

## Accepted findings

| #   | Severity   | State                             | Summary                                                                                                                                                        |
| --- | ---------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | High       | Latent — needs one qualified pair | `close()` re-throws a rejected `prepare()`; the dispatcher treats that as a failed transport close, poisons the journal and never releases the assignment slot |
| F2  | Medium     | Latent — needs a guard            | Guarded pre-write refusals are uncoded `Error`s, so they are journalled `rpc-unknown` with no operator message; the legacy path returns a typed pt-BR refusal  |
| F3  | Medium     | Latent — needs a guard            | A prepared send that provably never left the process is classified `uncertain` and holds the printer's operation lock                                          |
| F4  | Low/Medium | Latent — needs a guard            | Guarded refusals carry no pt-BR `userMessage`, and the advertised controls exceed what the guarded path supports                                               |

### F1 — a failed prepare becomes a failed close (High)

`close()` awaits `opening` before anything else (`phrozen/control-driver.ts:273-280`):

```ts
stop()
await opening // :275 — rejects whenever prepare() rejected
await adapter?.close() // :276 — never reached
await reading // :277 — never reached
await Promise.allSettled([...children]) // :278 — never reached
```

The dispatcher cannot distinguish that from a genuine transport-close failure. `closeDriverAttempt` (`control/pause-dispatcher.ts:963-970`) catches it, poisons the guard and then never settles; it is awaited from the `finally` (`pause-dispatcher.ts:1476`), so `releaseSlot()` (`:1513`) and `closeBarrier?.resolve()` (`:1517`) never run. The router registers the attempt before preparing (`runtime/pause-driver-router.ts:576-577`), so `closeAttempt` (`:637-643`) does reach this `close()`.

Consequences, by composition:

- **Production (no guard):** the command's own result still resolves at the deadline timer (`pause-dispatcher.ts:715-745`), but the assignment's slot is never released, so every later command for that printer is rejected `busy` (`pause-dispatcher.ts:626`) for the life of the dispatcher, and `pending` never drains, so `settled` never resolves.
- **Guarded:** additionally `guard.poison`, so every later command is rejected `storage` (`pause-dispatcher.ts:578`).

A routine condition triggers it: printer offline, discovery timeout, identity mismatch, status timeout. The sibling family does not do this — HALOT's `close()` (`halot/control-driver.ts:423-428`) has no prepare await and reserves a rejected close for a real `HalotCloseError` (`:406-411`).

**Reproduced** (probe P3): with the simulator dropping the status frame, `fixed.prepare()` rejects with `Phrozen disconnected` and `fixed.close()` then rejects with the same error object, while the printer had already received the status request.

**Smallest responsible fix:** in `phrozen/control-driver.ts:275`, await the prepare outcome without re-throwing it — `await opening?.catch(() => {})` — so a preparation failure can no longer become a close failure. Keep `adapter?.close()` as the only rejection source (it is the one that means "the transport could not be closed", which is what `connectPhrozen.close()` already signals by setting `lock.held` at `phrozen/index.ts:169-176`).

### F2 — guarded pre-write refusals lose their type and their message (Medium)

`prepareStop` raises every pre-write refusal as a plain `Error` (`phrozen/operations.ts:334-344`, `:387-390`) — `uncertain-result-unacknowledged`, `operation-in-progress`, `attributes-unavailable`, `identity-changed`, `capability-not-reported`, `status-unavailable`, `status-incomplete`, `task-mismatch`, `not-printing`. `prepareSend` awaits it (`control-driver.ts:209`) and propagates the plain error.

The dispatcher trusts only `DriverRefusalError` before the write guard (`pause-dispatcher.ts:1448-1461`); anything else falls to `:1462-1471` and is finalized as `not-sent` with reason `rpc-unknown`. The legacy path instead returns the `refused()` result and the driver converts it with `refuse('state', message)` plus the pt-BR `NOT_SENT` (`control-driver.ts:130-134`, `:167-171`).

Safety is preserved — nothing is written and the outcome is still `not-sent` — but the journal reason degrades from `state` to `rpc-unknown` and the operator loses the pt-BR explanation for every refusal that is not raised by the driver itself.

**Reproduced** (probe P1, same idle printer, same binding):

```
guarded refusal: { isDriverRefusal: false, message: 'task-mismatch',
                   refusal: undefined, userMessage: undefined }
legacy  refusal: { isDriverRefusal: true,  message: 'Phrozen cancel refused: task-mismatch',
                   refusal: 'state', userMessage: 'O comando não foi enviado: …' }
```

**Smallest responsible fix:** in `phrozen/operations.ts:334-344` and `:387-390`, throw `DriverRefusalError('state', reason, { userMessage: NOT_SENT })` instead of `new Error(reason)` — or return the existing `refused()` values and let `prepareSend` map them, which keeps `operations.ts` free of a dispatcher import. Do **not** type the post-handoff `uncertain` outcomes; those must stay plain errors (`control/driver-refusal.ts:6-10`).

### F3 — an unsent prepared command still holds the operation lock (Medium)

`prepareStop.send()` marks the command as sent _before_ handing off (`phrozen/operations.ts:374-382`):

```ts
send() {
  sent = true                    // :375 — optimistic
  try { operation.send() }       // :377 — may throw with zero bytes written
  catch (error) { lock.held = true; throw error }   // :378-381
}
```

The transport closure proves when nothing can be written: it throws `Phrozen prepared request unavailable` when the exchange is already used, settled or aborted (`phrozen/transport.ts:190-196`). The legacy path has exactly the discrimination this loses — `exchange` sets its own `sent` only immediately before `socket.send` (`transport.ts:185`) and `requestMayHaveArrived` (`transport.ts:86-88`) turns that into `refused('not-sent')` rather than `uncertain('response-lost')`.

Consequence: no unsafe write, but the printer's shared operation lock is held (`lock.held`) after an attempt in which nothing left the process. Per `phrozen/session.ts:8-11` that hold blocks every later write on that printer until a person checks it and the Connector restarts.

**Reproduced** (probe P2): after the attempt is retired, `operation.send()` throws, **zero** SDCP 130 frames reached the simulator, and a later legacy stop on the same binding is refused `Phrozen cancel refused: uncertain-result-unacknowledged`.

**Smallest responsible fix:** decide by the transport's own flag, not the driver's. Have `preparePhrozenExchange` expose whether the frame left (`transport.ts:185` already computes it) and, in `operations.ts:374-382`, set `lock.held` only in that case; a throw raised before the frame left becomes `refused('not-sent')` with no hold.

### F4 — guarded refusals have no operator message, and the advertisement is wider than the support (Low/Medium)

Two parts, one unit.

1. The three guarded `DriverRefusalError`s are constructed without `userMessage` (`control-driver.ts:181-185`, `:186-193`, `:194-199`), while the legacy equivalents pass `NOT_SENT`, `phrozenUnqualifiedMessage(...)` and `PHROZEN_START_MESSAGE` (`:130-134`, `:145-149`, `:150-155`). The dispatcher forwards `error.userMessage` as the result message (`pause-dispatcher.ts:1455-1461`). **Reproduced** (probe P4): `pause`, `resume` and `start_print` all refuse with `refusal: 'unsupported-action'`, `userMessage: undefined`.
2. The router advertises `PHROZEN_CONTROL_ACTIONS` — `pause`, `resume`, `cancel`, `start_print` — for any qualified pair (`runtime/pause-driver-router.ts:296-305`), but the guarded path supports `cancel` only. Under a guard every advertised action reaches `guardedExecute` (`pause-dispatcher.ts:1265-1276`), so Pause, Resume and Start are offered and always refused. The sibling family derives advertisement per operation (`halot/qualification.ts:25-34`) and passes `userMessage` on its guarded refusal (`halot/control-driver.ts:310-318`). The cancel-only narrowing itself matches the plan in `resin-guarded-send-close.md`; the advertisement was not narrowed with it.

**Smallest responsible fix:** add the pt-BR `userMessage` to the three guarded refusals in `control-driver.ts:181-199` (one argument each). The advertisement narrowing belongs to the router and is outside this unit — record it, do not widen `prepareSend`.

## Inactive or unqualified behaviour (not defects)

- `if (guardedAttempt && !adapter) throw failure()` (`control-driver.ts:279`) is unreachable. `guardedAttempt` is set only at `:201`, after `prepared` (`:189`), which is set only at `:268` after `adapter` is assigned (`:264`); `adapter` is never reassigned. Dead defensive branch — no behaviour depends on it.
- `prepare()` is not re-entrant: two concurrent calls would both pass `if (stopped || prepared)` and open two sessions. The router registers one attempt per binding (`pause-driver-router.ts:496`, `:576`), so this is unreachable in practice.
- `close()`'s single `Promise.allSettled([...children])` (`:278`) does not re-snapshot children added during the drain, and `prepareSend` itself is not tracked. HALOT loops (`halot/control-driver.ts:425`). In the reviewed flows nothing is added after `stop()`, and the transport abort still blocks any later send, so this is a completeness note, not a hole.
- The prepared frame's `TimeStamp` is frozen at prepare time (`transport.ts:179`). The dispatcher's ≤5 s window bounds the staleness; whether a real printer tolerates it is unknown.
- The drain covers WebSocket sockets only. `postChunk` uses `AbortSignal.timeout(uploadTimeoutMs)` and never consults `endpoint.owner.signal` (`operations.ts:305-330`), so `close()` cannot abort or await an in-flight HTTP upload. FILE_TRANSFER is unreachable in the shipped configuration; noted as a residual gap, not part of the CANCEL path.

## Limitations

- No physical Phrozen printer was contacted; all evidence is the in-process simulator (`packages/sim-tools/src/phrozen-simulator.ts`) and source reading.
- The dispatcher half of F1 (poison, slot leak, `settled`) is established by reading `pause-dispatcher.ts:963-970`, `:1476`, `:1513`, `:626`, `:578`; only the Phrozen half (`close()` rejecting after a failed prepare) was executed. No dispatcher-level integration was run.
- No browser, e2e, journey, Postgres, Go, RTSP or hardware suite was run, and none is suggested; the owner's prohibition stands.
- Single-family review. No independent second reviewer family was used, and no unavailable family was bypassed.
- HALOT is cited only as the family reference for the same contract; this review makes no claim about HALOT's own correctness.
- Findings F2–F4 describe behaviour that cannot be observed until both gates (qualification list, guarded composition) are opened by separate owner decisions.

## Validation

Commands run in this worktree. Dependencies were absent at baseline and were installed locally with `npm ci --offline --no-audit --no-fund` (572 packages, shared npm cache, no lifecycle scripts):

- `node --test --test-concurrency=1 --test-timeout=120000 --test-force-exit tests/node/phrozen-prepared-send.test.ts` — **7 passed, 0 failed** (the commit's own changed test file, exact path).
- `npm run typecheck` — **exit 0**.
- Review probe (temporary, outside the repository): `node --test --test-concurrency=1 --test-timeout=60000 --test-force-exit "$ORQ_TMP/probe-phrozen-guarded.ts"` — **4 passed**, printing the P1–P4 evidence quoted above.

Not run: `npm run lint`, `npm run build`, any unit suite beyond the one changed file, any integration suite. No lint or build result is claimed.

## Resource cleanup

Created by this task and removed at completion: the worktree-local `node_modules` (absent at baseline; recreate with `npm ci --offline --no-audit --no-fund`). Retained as bounded diagnostic evidence for the accepted findings, outside the repository: `$ORQ_TMP/probe-phrozen-guarded.ts`, `$ORQ_TMP/typecheck.log`, `$ORQ_TMP/ledger.md`. No container, image, volume, network, simulator instance, service, worktree or Git object was created; no branch was pushed; no other agent's files, untracked data or shared daemon/index was modified. Disk before and after: 227 GiB available on `/dev/nvme1n1p1`.
