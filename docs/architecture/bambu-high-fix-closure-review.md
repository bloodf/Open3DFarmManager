# Bambu HIGH fix closure review

Read-only closure review of the accepted HIGH Bambu finding and the dependent lifecycle corrections recorded in
[bambu-guarded-lifecycle-review.md](bambu-guarded-lifecycle-review.md) (the "original review"). Each accepted finding
is checked against current source and the exact changed tests, and marked **closed** or **open**.

- **Checkout:** `orq/tpjl65/review-bambu-high-fix-closure-a1`, head `6ad69fcf`, clean at start.
- **Original review:** written against `44ad558b`, implementation `b9cdf21c`.
- **Fix commits reviewed** (all ancestors of head):
  - `c2787d79` _fix(bambu): own forced-close publish callbacks and failures_ (F1, F2, F3 first half, F10 reject)
  - `c2e5a815` _fix: preserve cancelled Bambu handoff outcome_ (F10 handoff, F11)
  - `3ad6e607` _fix(connector): settle dispatch after driver close failure_ (F3 guarded half, close-failure settlement)
  - `944c2005` _docs(architecture): close Bambu F5 as no reachable boundary violation_ (advertised guard actions)
  - `eb3c16ca` (Kobra X) touches the shared dispatcher/router `prepare` signature only; checked for Bambu impact, not
    otherwise reviewed.
- **Reviewer family:** Claude Opus 5.5. The original review records the implementation family as Codex/GPT; git does
  not record which agent family authored the fix commits, so independence of this closure from the fix authors is
  asserted from the task routing, not proven from history.
- **Scope:** source reading, `git show` of the fix commits, the exact changed test files
  `tests/node/bambu-guarded-send.test.ts` and `tests/node/pause-dispatcher.test.ts` (read, not run), and the pinned
  `mqtt@5.17.0` client source (`node_modules/mqtt/build/lib/client.js`, read from the main checkout because this
  worktree has no install). No product or test file was changed. No hardware, service, simulator, browser or suite run.
  No activation and no physical send.

## 1. Verdict summary

| Finding                                                    | Original severity | Verdict                                       |
| ---------------------------------------------------------- | ----------------- | --------------------------------------------- |
| F1 — unbounded close hang on a publish callback on `drain` | High              | **Closed**                                    |
| F2 — close failure masked behind an unsettled child        | Medium            | **Closed**                                    |
| F3 — `closeAttempt` rejection hangs the dispatch           | Medium            | **Closed**                                    |
| F10 — unsent cancel reports success; handoff poisons       | Medium            | **Closed**                                    |
| F11 — injected clock inside the handoff interval           | Medium            | **Closed**                                    |
| F5 — guarded surface wider than the advertised set         | Medium            | **Closed (no code), boundary gates verified** |

No accepted finding remains open. Limitations and residual behaviour are in §4.

## 2. Finding-by-finding evidence

### F1 — Closed: callbacks are detached and settled only after the real socket close

**What the original review required.** Close must not wait on a QoS 0 publish callback that MQTT.js parked on
`stream.once('drain', cb)` (`mqtt/build/lib/client.js:1282`) and never invokes after a forced end
(`_cleanUp` destroys the stream at `:1094`; `_flush` only covers QoS 1/2 `outgoing`). Quiescence must still require
proof that no write can follow, not a timeout or absence.

**Current mechanism** (`packages/connector/src/bambu/control-transport.ts`):

1. Every created socket is tracked with a promise that resolves only on its own `'close'` event, registered at creation
   before any destroy can run (`:187-190`).
2. Every handed-off publish is recorded in `sent` with the exact callback object it passed to `client.publish`, a
   `detach` that removes that callback from the captured stream's `'drain'` listeners, and a `cancel` that rejects the
   completion with `Bambu request outcome unknown` (`:377-399`). `removeListener` matches the `once` wrapper by its
   `.listener`, so the identity removal is exact.
3. `close()` sets `stopped` first (`:240`), cancels every unsent publish (`:242`), then `drain()` snapshots `sent`,
   detaches every parked callback, destroys every socket, and only after **all** socket `'close'` events rejects the
   remaining sent completions as outcome unknown (`:248-256`).
4. `done` resolves only from inside the `client.end` callback **and** after `drained` (`:259-270`). The `end` callback
   itself waits for the stream `'close'` (`client.js:1086`) and the store close.

**Why this is drain proof, not timeout or absence.** `done` is reachable only after each socket handle emitted
`'close'`. After that no byte can be written on that socket; reconnect is impossible (`reconnectPeriod: 0`,
`maxReconnects: 0`, and the reconnect timer requires `!stopped`), and `send()` refuses once `stopped`
(`control-transport.ts:374`). A parked callback can no longer fire because it was removed from `'drain'`. A callback
that does fire after `stopped` rejects as outcome unknown (`:381`), never as success. No timer participates in the
settlement; the 30 s driver lifetime (`control-driver.ts:111`) or an abort can _trigger_ the close, but the proof is the
socket close event.

**No unbounded wait remains.** Every term `done` waits on is a Node stream `'close'` that `destroy()` guarantees, plus
the in-memory store callbacks, which call back synchronously. `transport.pending` is no longer awaited by close; it is
only the `maxInflight` counter.

**Unknown outcome preserved.** A sent but unconfirmed publish rejects with `Bambu request outcome unknown`. In the
guarded path the registry already set `outcome = 'unknown'` before the write (`attempt-writer-registry.ts:172`); in the
legacy path the dispatcher classifies the rejected `execute` as `outcome-unknown` because `permitted` was set by
`legacyBeforeSend`.

**Test evidence (read, not executed).** `tests/node/bambu-guarded-send.test.ts` uses the real `MqttClient` and real
`_writePacket` over a `Duplex` whose `write` returns false and whose `_destroy` completes only on demand (`:16-48`):

- `:50-79` pins the counterexample: after a forced `end`, the publish callback is still on `'drain'` and never ran.
- `:301-353` proves, through the real guard: the callback is registered on `'drain'` after handoff; on
  `revokeAndDrain()` it is removed while the guard is still `revoking`; the acknowledgement settles as
  `Bambu request outcome unknown` only after `finishClose()`; the guard reaches `closed` only then; a later
  `'drain'`, socket drain and report write nothing further.
- `tests/node/pause-dispatcher.test.ts` (diff `@@ +1968`) "real Bambu self-close retains the slot until actual socket
  close", for `guarded` false and true: invoking the stale callbacks after destroy does not settle the dispatch; a
  second dispatch is `busy`; only `finishClose()` settles `outcome-unknown` and frees the slot, with one send and one
  connect.

### F2 — Closed: a transport close failure surfaces immediately

`control-driver.ts:402-403` is now `const closed = transport.close(); await Promise.all([closed, Promise.allSettled(retained)])`,
the exact form the original review adopted. A close rejection rejects `driver.close()` without waiting for retained
children. Test `bambu-guarded-send.test.ts:389-436` holds a real retained acknowledgement on an unclosed socket, makes
`client.end` throw, and asserts `fixed.close()` rejects **before** `finishClose()` while the guard is still `revoking`
and the parked callback is already detached; the guard then ends `poisoned`, never quiescent.

Dependent change in `3ad6e607`: `failClose` now cancels every `sent` completion as outcome unknown before rejecting
(`control-transport.ts:166-171`). This settles command outcomes as unknown but does not certify quiescence: the close
itself rejects, so the guard poisons and the legacy slot and router binding stay held (F3). Sockets were already
destroyed by `drain()` before `client.end`, so no new write can start.

### F3 — Closed: close failure settles the dispatch without releasing writer ownership

`pause-dispatcher.ts:974-983` `closeDriverAttempt` no longer parks forever. On rejection it sets `closeFailed`, records
`cleanupFailure`, poisons the guard if any, and rethrows. The dispatch `finally` (`:1495-1509`) converts that into
`outcome-unknown` / `rpc-unknown`, persists it, and resolves the result (`:1550`). It then:

- skips `releaseSlot()` and `slotFreed()` (`:1545-1548`), so the assignment slot stays held and later commands for it
  are refused as `busy`;
- rejects the guard's close barrier instead of resolving it (`:1551`), so a guarded writer can never be certified;
- makes `dispatcher.settled` reject with the close failure (`:453-458`).

The router keeps its failed attempt: `closeAttempt` deletes the binding only after `driver.close()` resolves
(`runtime/pause-driver-router.ts:676-682`), and `prepare` refuses while it exists (`:492-498`). No second writer can
overlap the unproven one. The pre-claim probe path (`pause-dispatcher.ts:1040-1050`) follows the same rule.

Tests (diff of `tests/node/pause-dispatcher.test.ts`): "legacy close failure terminates unknown and retains its
assignment slot"; "a rejected guarded driver close keeps ownership and seals every assignment" (now asserts the
dispatch settles `outcome-unknown`, `settled` and `revokeAndDrain()` reject); and "real Bambu
`dispatcher-finally`/`transport-self-close` rejection settles without releasing writer ownership" for both modes,
which also asserts an emergency stop is refused, `router.prepare` throws `Pause attempt unavailable`, and connects stay
at one.

### F10 — Closed: cancellation is a rejection, and a cancelled handoff is recorded as not sent

- The unsent cancel now marks `cancelled` and rejects with `Bambu request not sent` (`control-transport.ts:360-365`),
  so the driver's acknowledgement chain can never resolve `{ acknowledged: true }` for a request that was not written.
- The driver's `send()` checks `preparedSend.cancelled` before any bookkeeping or write and returns `'not-sent'`
  (`control-driver.ts:335-338`). Cancellation only happens inside `transport.close()`, which sets `stopped` in the same
  synchronous step, so `cancelled` is exact.
- The registry accepts `'not-sent'` from `finalSend`, records `outcome = 'not-handed-off'`, and returns without
  throwing (`attempt-writer-registry.ts:172-181`), so `lifetime.handoff` no longer poisons the journal lifetime for this
  benign race (`journal-lifetime.ts:126-140`). Any other non-`undefined` result still throws and poisons.
- The dispatcher finalises `not-sent` / `guard-denied` on that result (`pause-dispatcher.ts:1314-1317`).
- Legacy `send()` turns `'not-sent'` into the existing `Bambu control unavailable` error (`control-driver.ts:357`).

Tests: `bambu-guarded-send.test.ts:438-478` (acknowledgement rejects `Bambu request not sent`; handoff returns
`'not-sent'`; guard stays `active`; the attempt proof cannot be consumed as a quiescent original writer; zero frames),
`:247-261` (registry records `not-handed-off`), and `pause-dispatcher.test.ts` "guarded dispatcher records a refused
handoff as not sent" (journal outcome `not-sent`, zero writes, guard `active`).

### F11 — Closed: no external callback runs inside the handoff

The clock is sampled in preflight (`control-driver.ts:308`) and assigned in `send()` as `sentMono = capturedMono`
(`:343`). The remaining body of `send()` is local assignment, the transport's own `cancelled` getter and the transport
`send()`, which calls only `client.publish` and the transport's own callback. The reply classifier stays unarmed until
the write, as F6 required. Test `bambu-guarded-send.test.ts:211-232` injects a clock that re-enters the registry and
asserts the handoff makes zero clock calls and writes one frame.

### F5 — Advertised guard actions: closed without code, gates verified

`944c2005` closed F5 with no source change. This review re-verified the cited gates in current source:

- Dispatcher, before the claim: non-`clear_hold` actions not in `driver.controls?.(binding) ?? ['pause']` are rejected
  as `unsupported-action` (`pause-dispatcher.ts:1125-1140`).
- Router `guardedExecute` and `guardedPauseOnce` reject unadvertised actions with `DriverRefusalError` before calling
  the family driver (`pause-driver-router.ts:587-605`, `:606-624`), fix part (a) of the original review.
- The driver `preflight` stays advertisement-blind (fix part (b) not implemented), so `set_tool_temperature`, `jog`
  and `extrude` remain reachable only by calling a directly opened Bambu driver. The disposition's probe results were
  not re-run here.

## 3. Legacy behaviour and writer overlap

- Payloads, ordering (`preflight` → `current()` → `beforeSend()` → write → acknowledgement), the legacy
  `transport.publish` wrapper and its `Bambu request denied` error (`control-transport.ts:410-419`) are unchanged.
- Legacy close now destroys the socket before `client.end(true, …)` instead of inside it. Both are forced closes; the
  observable difference is that close completes on socket close rather than hanging on a parked callback.
- An in-flight legacy publish interrupted by close now ends `outcome-unknown` instead of never settling.
- `eb3c16ca` passes `guarded` into every fixed factory; `openFixedBambuControl` ignores it, and Bambu uses the same
  socket-close drain in both modes.
- Overlap: a new attempt for a binding requires the previous router attempt to be removed, which happens only after a
  successful `driver.close()`; on failure the slot and binding stay held. Within an attempt `preflight` permits one
  publish (`attempted`).

## 4. Limitations and residual behaviour

- **Tests not executed.** This worktree has no `node_modules`; running the two changed test files would need an
  install. All test statements above describe what the test source asserts.
- **Close failure is fail-closed until restart.** A rejected close leaves the assignment slot, router binding and
  (if guarded) the poisoned journal held for the life of the process. With the pinned in-memory stores the close
  rejection is still only reachable through an `end` throw or a store error, as the original F2 noted.
- **Acknowledgement timer still starts after the publish callback** (original F1 fix part (b), not implemented). A
  publish parked on `'drain'` stays unconfirmed until something closes the transport; the 30 s attempt lifetime,
  abort or a self-close triggers that close. Bounded, and settlement remains outcome unknown.
- **`_storeProcessingQueue` path not exercised.** If MQTT.js ever queues a publish behind store processing, its
  callback is not on `'drain'`; `detach` then does nothing, but the same post-socket-close `cancel` settles it as
  outcome unknown and no write can follow on a closed socket. Reasoned from source; no test covers it.
- **F4** (single `notify` slot) is untouched and was not in this closure's scope.
- No hardware acceptance, manufacturer fact or activation is claimed. Production still opens no guard.

## 5. Resource and cleanup report

- **Baseline:** branch `orq/tpjl65/review-bambu-high-fix-closure-a1`, head `6ad69fcf`, `git status` clean; 214 GB free
  of 469 GB on the worktree filesystem.
- **Created:** the task temp directory `.orq/tmp/review-bambu-high-fix-closure-a1` under the project (empty) and this
  document. No worktree, branch, install, build output, container, simulator, service or index.
- **Other agents' work:** no other file was touched.
- **Cleanup:** nothing disposable was created besides the empty temp directory, which is the harness-provided path
  and is left in place. No blocked cleanup.
