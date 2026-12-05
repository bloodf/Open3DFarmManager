# Moonraker guarded lifecycle review

Read-only review of the integrated Moonraker guarded send/close implementation against the
actual `PauseDriver` contract and its qualification report.

| Field                 | Value                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Reviewed HEAD         | `44ad558bfefafa1673c5db787709ac8b2cc34bdf`                                                                                            |
| Implementation commit | `cc5a9bb985f44c8d082b980581ac05605401f068` (`feat(connector): enclose Moonraker guarded sends and drain close`)                       |
| Qualification report  | `docs/architecture/moonraker-guarded-send-close.md`                                                                                   |
| Guard seam            | `packages/connector/src/control/journal-lifetime.ts`, `packages/connector/src/control/attempt-writer-registry.ts`                     |
| Consumer contract     | `packages/connector/src/control/pause-dispatcher.ts`                                                                                  |
| Reviewed source       | `packages/connector/src/moonraker/pause-driver.ts`                                                                                    |
| Method                | Read-only source inspection, bounded existing-test inspection, one bounded loopback transport probe                                   |
| Reviewer independence | Reviewed by an AI family independent from the implementation family; a second independent family was sought and not available. See §6 |

No product or test file was edited. No hardware, no printer, no production service, no browser,
no full suite was used. No hardware acceptance is claimed or inferred anywhere in this document.

## 1. Verdict

The four required properties hold in the integrated implementation. The single real defect is a
false acceptance criterion in the qualification report, not in the code. The guarded path is not
reachable in production, which is the documented staging state rather than a regression.

| #   | Property                                                                          | Result                                                                 |
| --- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| P1  | Real final send occurs only inside the guarded synchronous handoff                | Holds                                                                  |
| P2  | Asynchronous writers and callbacks are registered and drained on revocation/close | Holds                                                                  |
| P3  | Late acknowledgements cannot certify quiescence                                   | Holds                                                                  |
| P4  | Unsupported operations refuse before writing                                      | Holds for the refused set; see G1 for reference-unqualified operations |
| P5  | Legacy behavior preserved                                                         | Holds, with two intentional tightenings                                |

Findings: F1 (Medium, documentation/contract), F2 (Low, latent coupling), F3 (Low, documentation).
Gaps: G1 (reference pins, pre-activation), G2 (activation, by design).

## 2. Property verification

### P1 — The real final send occurs only inside the guarded synchronous handoff

`guardedExecute` (`packages/connector/src/moonraker/pause-driver.ts:1442`) refuses re-entry,
binds `commandSignal`, deep-copies the caller's arguments with `structuredClone` (`:1458`) and
replaces `beforeSend` with a constant `false` (`:1459`). It then runs
`dispatch(action, captured, capturedRequest, enclose)` (`:1467`), so every action handler receives
`enclose` as its only `send`.

`enclose` (`:1342`) performs no socket write. It validates binding and attempt state (`:1348`),
calls `current()` (`:1349`), computes `operationDeadline` (`:1352`), arms the reply slot through
`armRequest(2, wire, operationDeadline, cap)` (`:1357`), stores `cancelArmed = armed.cancel`
(`:1358`) and returns a frozen `{ send: armed.send, waitForAcknowledgement }` (`:1372`). The only
call site of that returned `send` is the dispatcher:

```
packages/connector/src/control/pause-dispatcher.ts:1295   const permit = guard.issuePermit(writer)
packages/connector/src/control/pause-dispatcher.ts:1296   permitted = true
packages/connector/src/control/pause-dispatcher.ts:1297   guard.handoff(writer, permit, send)
```

`armRequest`'s `send()` (`pause-driver.ts:465`) is synchronous: it rejects a second use or a
cancelled slot, then calls `socket.send(wire, …)` on the same stack with no `await`. Between
`preparedSend` resolution and `guard.handoff` the dispatcher contains no `await`
(`pause-dispatcher.ts:1277`–`:1297`): the only intervening work is `finalSendSample()` and the
synchronous `markWriteStarted(journal, receipt, finalSample.wall)` (`:1290`). One-use is asserted
at `tests/node/moonraker-guarded-send-close.test.ts:121` and `:158`.

The two delegated action modules each perform exactly one `send(...)` and route every preflight
through read-only queries: `packages/connector/src/moonraker/control-power.ts:61` and
`packages/connector/src/moonraker/control-file-manager.ts:114`.

### P2 — Asynchronous writers and callbacks are registered and drained on revocation/close

Three registration surfaces exist, all drained:

1. Driver-retained children. `retain()` adds each child to `children`; `prepare`
   (`:1501`), `execute` (`:1483`), `pauseOnce` (`:1494`), `waitForPaused` (`:1497`) and the
   `guardedExecute` body (`:1460`) all go through it.
2. Socket send-completion callbacks. `armRequest` adds a `callback` promise to `callbacks`
   (`:464`); the completion handler deletes and settles it. `cancel()` removes and settles an
   armed-but-unsent callback, and `stop()` invokes `cancelArmed?.()` (`:335`).
3. The dispatcher-side writer accounting. `retain(() => driver.guardedExecute(...))`
   (`pause-dispatcher.ts:1265`) and `retain(waitForAcknowledgement)` (`:1299`) both increment the
   writer's pending count in `attempt-writer-registry.ts`.

`close()` (`:1504`) calls `stop()`, rethrows a recorded close failure, awaits `closed`, then
`await Promise.allSettled([...children])` and `await Promise.all([...callbacks])`. `stop()` sets
`terminal`, after which `now()` and `current()` refuse any new arm, so neither set can grow
between the snapshot and the await.

Drain cannot hang on an undelivered transport callback. This was checked with a bounded loopback
probe against the already-installed `ws` 8.23.1 from the base checkout — no printer, no product
service, no repository edit:

| Variant                                             | Observation                                    |
| --------------------------------------------------- | ---------------------------------------------- |
| One frame, `terminate()` immediately after `send()` | callback delivered, argument `undefined`       |
| 8 MiB frame left buffered, then `terminate()`       | callback delivered, argument `error:ECANCELED` |

In both variants the driver's `if (error) stop()` path is reached through a delivered callback, so
`Promise.all([...callbacks])` always settles. The in-repo test
`tests/node/moonraker-guarded-send-close.test.ts:169` independently holds the barrier open with a
deliberately deferred callback.

### P3 — Late acknowledgements cannot certify quiescence

Quiescence is minted in exactly one place:

```
packages/connector/src/control/attempt-writer-registry.ts:63
  if (!writer.cleanupStarted || writer.pending !== 0 || !writer.closeSettled) return
```

Three independent conditions are required. A late reply can only settle the retained
`waitForAcknowledgement` promise and decrement `pending`; it cannot set `cleanupStarted`
(set only by `revoke`, `:189`) and cannot set `closeSettled` (set only after the real `close()`
promise settles, `:205`/`:211`). `consumeProof` additionally requires the evidence outcome and
identity to match. `journal-lifetime.ts` refuses to close while any registered writer is
non-quiescent.

On the driver side, `enclose`'s success branch re-checks authority before accepting a reply:

```
packages/connector/src/moonraker/pause-driver.ts:1361   current()
packages/connector/src/moonraker/pause-driver.ts:1362   if (now() >= operationDeadline || !accepts(result)) throw failure()
```

`current()` refuses after `terminal`, after an owner or command abort, after a printer-binding
change and when the socket is not `OPEN`. A reply that arrives after revocation therefore rejects
rather than setting `acknowledged`. The rejection path (`:1366`) calls `stop()` and awaits
`closed`, so the retained promise always settles.

Revocation before the send is covered by
`tests/node/moonraker-guarded-send-close.test.ts:149`, which asserts `handoff` throws, the closure
stays unusable (`:158`) and the remote saw no command frame (`:161`).

### P4 — Unsupported operations refuse before writing

| Operation                 | Refusal point                                                                                                                                | Evidence                                           |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `config_write`            | `pause-driver.ts:1462` inside `guardedExecute`, before `dispatch`; defensive duplicate at `:1297`                                            | `moonraker-guarded-send-close.test.ts:220`, `:240` |
| `guardedPauseOnce`        | `pause-driver.ts:1470` rejects with `DriverRefusalError('unsupported-action')`                                                               | `moonraker-guarded-send-close.test.ts:220`         |
| Preflight read failure    | handlers call `stop(); await closed; throw dispatchError(error)`; `dispatchError` yields `DriverRefusalError('state', …)` while `!attempted` | dispatcher finalizes `not-sent`                    |
| Objects unknown           | `pause-driver.ts:721` `DriverRefusalError('unsupported-action', 'Printer objects unknown')`                                                  | —                                                  |
| Re-entry / second attempt | `pause-driver.ts:1447` and `:1348`                                                                                                           | —                                                  |

`guardedPauseOnce` is unreachable from the dispatcher anyway, because `driver.guardedExecute`
exists and `pause-dispatcher.ts:1266` prefers it; the refusal is defence in depth.

### P5 — Legacy behavior preserved

`execute` still routes `config_write` to the HTTP `configWrite` path and everything else to
`dispatch(action, args, request, send)` with the legacy `send` (`:1478`–`:1487`).
`pauseOnce` (`:1489`) is unchanged. The legacy `send` still invokes the caller's `beforeSend` and
the native send on one stack (`:663`).

The implementation commit changed `tests/node/moonraker-pause-driver.test.ts` by exactly two added
lines, both assertions that the new capabilities exist; no existing oracle assertion was removed
or weakened.

Two intentional tightenings are visible in the legacy path:

- `stop()` now records a `socket.terminate()` throw as `closeFailed`/`closeFailure` and `close()`
  rethrows it (`:1505`–`:1506`), instead of letting the throw escape from timers and socket
  handlers. This is required by the fail-closed acceptance item and is strictly safer.
- `input.objects` is copied at construction, so caller mutation cannot reach a late read.

## 3. Findings

### F1 — Medium (documentation/contract): acceptance criterion §8 is false as written

**Location.** `docs/architecture/moonraker-guarded-send-close.md:87` states:

> Zero bytes reach the socket before the returned closure runs.

**Problem.** Read-only preflight queries do reach the socket before the returned closure runs, for
every guarded action that needs printer objects. The implementation permits this deliberately and
the new test suite asserts it:

- `tests/node/moonraker-guarded-send-close.test.ts:102` asserts
  `['printer.objects.query']` before `f.guard.handoff(...)` at `:105`.
- The same shape is asserted at `:161`, `:240`, `:311` and `:340`.

The safety property the criterion is aiming at does hold: no **command** frame is written before
the handoff, and the preflight reads are retained on the writer
(`pause-dispatcher.ts:1265`) and drained by `close()` (`pause-driver.ts:1508`–`:1509`). But a
governing acceptance list that is literally false is a real contract defect: the next gate reading
§8 would reject the implementation, and a reader could "fix" it by deleting the preflight reads
that make refusal-before-write possible.

**Reproduction.** Read `docs/architecture/moonraker-guarded-send-close.md:87`, then read
`tests/node/moonraker-guarded-send-close.test.ts:100`–`:105`. The two statements are
contradictory.

**Smallest bounded fix.** Amend the §8 bullet, one line, no code change:

> No command frame reaches the socket before the returned closure runs; read-only preflight
> queries may, and are retained on the writer and drained by `close()`.

### F2 — Low (latent coupling): the reply deadline is measured from arm time, not send time

**Location.** `packages/connector/src/moonraker/pause-driver.ts:1357` arms the reply slot inside
`enclose`, and `armRequest` starts `pending.timer` at arm time (`:465`). The frame is actually
written later, at `pause-dispatcher.ts:1297`.

**Problem.** The effective post-send reply window is `cap` minus the gap between arming and
sending. Today that gap is a few microtasks plus one synchronous `markWriteStarted` SQLite write
(`pause-dispatcher.ts:1290`), because `:1277`–`:1297` contains no `await`. It is therefore
negligible, and this is not a defect today. It becomes a silent window reduction if an `await` is
ever inserted between the prepared-closure resolution and `guard.handoff`.

**Reproduction.** Insert any `await` between `pause-dispatcher.ts:1276` and `:1297` and observe
that `pending.timer` still started at `:1357`.

**Smallest bounded fix.** No code change now. Add one sentence to the guard contract stating that
the reply deadline is measured from arm time and that no `await` may be introduced between
`guardedExecute` resolution and `guard.handoff`. Re-arming the timer inside `send()` would fix it
in code but changes legacy `request()` semantics and is out of scope for this review.

### F3 — Low (documentation): the close-failure path intentionally skips the drain

**Location.** `packages/connector/src/moonraker/pause-driver.ts:1504`–`:1510`. `close()` throws
`closeFailure` at `:1506`, before `Promise.allSettled([...children])` (`:1508`) and
`Promise.all([...callbacks])` (`:1509`).

**Problem.** On a `socket.terminate()` throw, retained children and send callbacks are not awaited.
This is compensated, not unsafe: `attempt-writer-registry.ts:208`–`:214` marks the writer
`poisoned` with `closeSettled = true`, `consumeProof` then refuses, and the journal lifetime never
releases. `tests/node/moonraker-guarded-send-close.test.ts:247` asserts the poisoned state
(`:257`) and that `revokeAndDrain` rejects (`:256`). The same fail-closed shape is asserted for a
throwing native send at `:321`–`:336`.

The gap is that §5/§8 do not say the drain is deliberately skipped on this path, so a reader
auditing "drained on close" could read it as an omission.

**Reproduction.** Read `pause-driver.ts:1504`–`:1510` alongside `docs/architecture/moonraker-guarded-send-close.md:89`.

**Smallest bounded fix.** Add one §8 bullet: a failed transport close intentionally skips the
child/callback drain and poisons the writer instead, so no quiescent proof is minted.

## 4. Missing activation, not a defect

### G2 — The guarded path is unreachable in production

`packages/connector/src/runtime/agent.ts:1319` calls `runPauseControl({...})` and does **not** pass
`guardedDriverFor`. With that input absent, `pause-control.ts:239` leaves `guard` undefined, so
`pause-dispatcher.ts:1260` (`if (guard && writer)`) is never true and every Moonraker command takes
the legacy `driver.execute` / `driver.pauseOnce` branch at `:1300`–`:1303`.

`guardedExecute`, `guardedPauseOnce` and `enclose` are therefore reachable only from tests. This
matches the documented staging state in
`docs/architecture/moonraker-guarded-send-close.md:76` ("not selectable in production") and the
implementation order's prohibition on adding activation flags. **No fix is proposed**; activation
is out of scope for this review.

## 5. Reference and qualification gaps

### G1 — Reference-unqualified operations are admitted, not refused

`docs/architecture/moonraker-guarded-send-close.md` §6 records that no vendored Moonraker source or
control-endpoint fixture pins the envelope of:

- `printer.print.pause`
- `printer.emergency_stop`
- `machine.device_power.post_device`
- `server.files.*`

Nothing in the implementation refuses an operation whose envelope is not reference-pinned; §7 of
the same report declares every action except `config_write` supported under the guard. So the
requirement "reference-unqualified operations refuse before writing" is **not** met — and it is not
met by design, because §7 places those actions in scope.

This is a qualification gap to close before any activation, not a code defect. It must not be read
as hardware acceptance: frame-level agreement here is provable only against the local mock and the
existing fixtures, never against a physical printer. No manufacturer fact is asserted in this
review beyond what the qualification report already records.

## 6. Reviewer-family independence

This review was performed by an AI family independent from the family that authored the
implementation, so the primary review is already family-independent.

A **second** independent reviewer family was sought and **not launched**. The order for this unit
carries no central lease, provider, model or options for one, and the project rules require a
central lease before any tooling AI call. No family was bypassed and no reservation state was
created here.

The runtime capability catalogue does list further independent families that could run a child
task should a lease be issued, and at least one of them is unauthenticated while several others are
disabled. Provider, instance and model identifiers are deliberately omitted from this committed
artifact; the exact catalogue was reported to the coordinator with this review.

## 7. Navigation tooling

Gortex is available but could not answer for this routed worktree.
`gortex repos explain-view` reports `composed: false`, `coordinator: true`, and reason
"the checkout has no route, so the base corpus answers", resolving to the base repository corpus
rather than this routed worktree. That corpus is stale relative to the reviewed HEAD, so it was
used for orientation only and **no claim in this document rests on it**. Every statement is backed
by a bounded source read or an exact file range in this checkout.

CodeGraph 1.6.2 is installed, but `codegraph status --json` reports `initialized: false` and
`lastIndexed: null` for this checkout. The order forbids new indexes, so no index was built and no
graph retrieval is claimed.

**Reported gap:** no graph navigation was usable for this checkout; bounded source search over
`pause-driver.ts`, `pause-dispatcher.ts`, `journal-lifetime.ts`, `attempt-writer-registry.ts`,
`control-power.ts`, `control-file-manager.ts`, `agent.ts`, `pause-control.ts` and the two Moonraker
test files was used instead.

## 8. Checks not run

- **No tests were executed.** This worktree has no `node_modules`; `ws` is not installed at its
  root. Installing dependencies would exceed the read-only, no-full-suite constraint. The gate
  record for the implementation unit shows `lint=0`, `typecheck=0`, `build=0` and `node=0` at
  `cc5a9bb9`, which this review did not re-verify.
- `npm run lint`, `npm run typecheck` and `npm run build` were not run; this is a read-only review.
- No Playwright, journey, e2e, Postgres, Go, RTSP or security suite was run.
- No physical printer was contacted. The only runtime activity was the bounded loopback transport
  probe described in P2.
- `git diff --check` reports no whitespace error for tracked changes, and this document has no
  trailing whitespace and no tab characters.

## 9. Cleanup

Task-owned temporary resources were created only under a task-owned temporary directory outside
this repository:

- `guard.diff` — extracted implementation diff, used for review.
- `ws-send-callback-probe.mjs` — bounded loopback probe, terminated by `process.exit(0)`.
- `ws-buffered-terminate-probe.mjs` — bounded buffered-destroy probe, terminated by `process.exit(0)`.

Both probes bound a loopback `WebSocketServer` to `127.0.0.1` on an ephemeral port, terminated every
client and exited without a lingering listener or handle. No container, image, volume, network,
simulator, worktree, branch or service was created. No pre-existing resource, dirty file or
unrelated worktree was touched; the reviewed worktree was clean before and after. The probe scripts
and diff are disposable and task-owned, and were removed at the end of this task.
