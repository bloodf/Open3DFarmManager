# KobraLink guarded lifecycle review

Status: read-only review of the integrated KobraLink guarded implementation against the actual `PauseDriver` contract and against its qualification report ([kobralink-guarded-send-close.md](kobralink-guarded-send-close.md)). This document changes no executable file, owns no test, adds no authority and claims no hardware acceptance. It reviews the unit landed by `878f8b75 feat(connector): guard KobraLink sends and drain close` on top of the qualified design.

Reviewed head: `44ad558b` on `orq/tpjl65/review-kobralink-guarded-lifecycle-a1`.

## Outcome

The guarded implementation satisfies all four required properties, and legacy behaviour is preserved. There is **no unsafe-write defect**. The one high-severity finding is an **availability** regression, **F0**: this commit made `close()` able to reject, which makes a pre-existing fail-closed hang in `closeDriverAttempt` reachable on the production legacy path, wedging a printer assignment until restart. It is triggered by an ordinary abort during a body read and is verified here by a bounded probe. The remaining findings are two medium latent hardening gaps in the send closure (**F1**, **F2**), one low diagnostic issue (**F3**), three informational notes (**F4**, **F5**, **F7**, **F8**) and one residual qualification gap (**F6**).

The guarded path is **not reachable in production**. That is a prerequisite that has not landed, not a defect of this unit, and it is separated out as **A1**–**A3**.

An independent reviewer family (`claudeAgent` / `claude-opus-5-5`) was obtained through native routing and agrees on the four properties, on legacy preservation and on the reachability classification. It contributed **F0**, which this review then verified.

## Scope and method

Reviewed files: `packages/connector/src/kobralink/{control-driver,client,extended-control,bridge-control}.ts`, `packages/connector/src/control/{pause-dispatcher,attempt-writer-registry}.ts`, `packages/connector/src/runtime/{pause-driver-router,pause-control}.ts`, `tests/node/kobralink-guarded-send.test.ts`, `tests/unit/kobralink-control.test.ts`, and the qualification report.

Navigation used CodeGraph 1.6.2 in this checkout (`codegraph init -y`, 6,925 files, 220,933 nodes, 487,403 edges) for `guardedExecute`/`guardedPauseOnce` definition and caller enumeration, then bounded exact-range reads for every claim below. Graph retrieval was used only to locate symbols; every finding rests on read source.

**Verification gap, stated up front:** the existing tests were **not executed**. `node --test tests/node/kobralink-guarded-send.test.ts` fails at import with `ERR_MODULE_NOT_FOUND: Cannot find package 'zod'` because this worktree has no `node_modules`. Installing dependencies is heavy work outside this task's bounds, so no install was performed. Every behavioural claim below is source-derived and cross-checked against the 10 cases in `tests/node/kobralink-guarded-send.test.ts` and the cases in `tests/unit/kobralink-control.test.ts`, not against a green run.

## Property 1 — the real final send occurs only inside the guarded synchronous handoff

**Holds.**

The guarded path performs no printer write before the handoff:

- `guardedExecute`/`guardedPauseOnce` (`control-driver.ts:219-226`) wrap `prepareGuarded` in the driver-local `retain` (`:57-66`) and return `client.prepareGuardedControl(...)`'s frozen result (`client.ts:635-638`).
- `prepareGuarded` (`control-driver.ts:132-187`) validates, then awaits `prepareGuardedControl`, which issues exactly one **GET** preflight (`client.ts:619` → `preflightPrinter`, `:548-569`) and then calls `prepareRequest` (`client.ts:622-630`). `prepareRequest` builds `init` and a `send` closure but dispatches nothing (`client.ts:212-380`).
- `send` is `prepared.send` (`client.ts:636`), whose body is `responseReady.resolve(transport(url, init))` (`client.ts:247-255`). `transport` is invoked **synchronously inside `send()`**, before any await, and `send()` returns `undefined`. This matches `GuardedSend.send(): undefined` (`pause-dispatcher.ts:265-269`, "The prepared transport handoff runs synchronously and starts no detached work").
- The dispatcher calls it only at `pause-dispatcher.ts:1297`, `guard.handoff(writer, permit, send)`, and `registry.handoff` invokes `finalSend()` exactly once inside `sending = true` (`attempt-writer-registry.ts:173-178`).

`prepareRequest` has exactly two callers (`client.ts:390` in `request()`, `client.ts:622` in `prepareGuardedControl`), so no third dispatch path exists. The guarded POST deliberately bypasses `options.beforeRequest`, which is called only from `request()` (`client.ts:400`); that is necessary, because `request` is unset on the guarded path and the legacy gate at `control-driver.ts:79-80` would otherwise refuse it.

Writes outside the permit, all pre-existing and all recorded in the qualification report (`:21-23`): `prepare()`'s sign-in POST to `/api/auth/sign-in/email`, exempt by `!path.startsWith('/api/auth/')` (`control-driver.ts:78`); the telemetry reconnect POST and the file-target upload POST, owned by other components. `waitForPaused` is GET-only (`control-driver.ts:242-291`). No file read occurs on the attempt path.

Two hardening gaps in the send closure itself are recorded as F1 and F2.

## Property 2 — asynchronous writers and callbacks are registered and drained on revocation and close

**Holds, with two hardening gaps (F1, F2) and two informational notes (F4, F5).**

Two independent retention sets cover the attempt:

- **Driver-level** `children` (`control-driver.ts:50`, `retain` at `:57-66`) wraps `prepare` (`:294`), `guardedExecute` (`:220`), `guardedPauseOnce` (`:223`), `execute` (`:228`), `pauseOnce` (`:231`) and `waitForPaused` (`:243`). `closeAttempt` awaits `Promise.all(children)` (`control-driver.ts:346`).
- **Client-level** `pending` (`client.ts:182`, `retain` at `:184-194`) retains every `operation` at `client.ts:368`, including a prepared request that is never sent, plus every `retainCleanup` (`:195-207`) for reader and body cancellation. `drainRequests` loops `while (pending.size) await Promise.all(pending)` and rethrows a sticky `cleanupFailure` (`client.ts:208-211`).

The in-flight guarded write is covered by the **client** set, not the driver set: `waitForAcknowledgement` is not a driver child, but its `operation` is retained at `client.ts:368`, so `closeAttempt`'s `client.drainRequests()` (`control-driver.ts:344`) joins it. `tests/node/kobralink-guarded-send.test.ts:295-350` pins this for both a delayed body and a delayed transport.

Close ordering is deliberate and fail-closed: `controller.abort()` then `client.clearSession()` then the three concurrent tasks (`control-driver.ts:341-347`). `clearSession` bumps the generation (`client.ts:667-670`), so an in-flight response is rejected as `unauthorized` at `client.ts:271` — intentional, and pinned as `{ acknowledged: false }` at `tests/node/kobralink-guarded-send.test.ts:315`. `Promise.allSettled` converts any task rejection into `completion.reject` (`control-driver.ts:348-352`), `closing` is memoised (`:338`), and the registry poisons on a rejecting close and never settles quiescent (`attempt-writer-registry.ts:208-215`, `settle` at `:62-86`). `tests/node/kobralink-guarded-send.test.ts:353-411` pins stickiness, single cleanup invocation and `released === false`.

The qualification report's open concern that `waitForPaused` can outlive `close()` and publish after it (report `:21`, `:37`) is **resolved**: `waitForPaused` now runs inside driver `retain`, and its `pollSignal` is `AbortSignal.any([signal, request.signal])` (`control-driver.ts:245`) where `signal` includes the driver `controller` aborted by `closeAttempt`. `tests/node/kobralink-guarded-send.test.ts:413-440` pins that close stops polling **without** a caller abort and that no further traffic occurs.

## Property 3 — a late acknowledgement cannot certify quiescence

**Holds.**

- The dispatcher retains the acknowledgement **before** awaiting it: `rpc = await retain(waitForAcknowledgement)` (`pause-dispatcher.ts:1299`). `registry.retain` increments `pending` synchronously (`attempt-writer-registry.ts:125`) and requires state `active` (`:124`).
- Quiescence requires `cleanupStarted && pending === 0 && closeSettled` and state `revoking` (`attempt-writer-registry.ts:63`, `:70-74`). A pending acknowledgement therefore blocks it.
- The close barrier resolves only at `pause-dispatcher.ts:1517`, **after** `resolveResult(terminal)` at `:1516`, and `completeAttempt` runs only after the coroutine settles (`:1520-1522`). A delivered public result never makes the writer quiescent.
- `registry.handoff` sets `outcome = 'unknown'` **before** calling `finalSend` (`attempt-writer-registry.ts:172-175`) and holds `sending = true` for the interval, during which `writerOf` refuses `inspect`, `retain` and `revoke` (`:55-60`). A throwing `send` still leaves `unknown`.
- `acknowledgement` is a single promise created at preparation (`client.ts:631-634`); a late settlement cannot be un-awaited, and `consumeProof` requires `evidence.outcome === 'unknown'` (`attempt-writer-registry.ts:240-249`).

One ordering deserves explicit note. If a revoke lands between `handoff` (`:1297`) and `retain(waitForAcknowledgement)` (`:1299`), the registry `retain` throws `'writer sealed'` and the acknowledgement is never counted in `pending`. Quiescence then rests solely on `cleanup.close()` → `closeAttempt` → `client.drainRequests()`, which does join the `operation`. The driver-level drain is therefore load-bearing, not redundant.

## Property 4 — unsupported and reference-unqualified operations refuse before writing

**Holds for unsupported operations. One documented residual remains for reference-unqualified ones (F6).**

Refusal order inside `prepareGuarded` (`control-driver.ts:132-187`), all before any request:

1. `begin` (`:137`) — liveness, single-use and binding checks, no I/O.
2. `!KOBRALINK_CONTROLS.includes(action)` → `DriverRefusalError('unsupported-action')` (`:138-142`).
3. Library id outside `^[A-Za-z0-9_-]{1,128}$` → `DriverRefusalError('invalid-command')` (`:154-155`).
4. `KobraLinkExtendedCommand.safeParse` failure → `DriverRefusalError('invalid-command')` (`:158-163`). The strict schema rejects `set_light` with `brightness` (`extended-control.ts:45-48`), matching the report's unreachable-`brightness` note (report `:43`).
5. `home` with exactly two axes → `DriverRefusalError('unsupported-action')` (`:164-168`), before `prepareGuardedControl`. `client.ts:618` (`if (!wire || extra) return fail('invalid')`) is a second, unreachable defence.

Preflight refusal maps to a typed refusal: `KobraLinkError` → `DriverRefusalError('state', 'KobraLink preflight refused', { cause })` (`control-driver.ts:180-186`). The dispatcher maps a typed refusal to `finalize('not-sent', error.refusal, 'guard-denied', ...)` only when `!permitted && !guardCalled` (`pause-dispatcher.ts:1448-1461`); `guardCalled` is set at `:1285`, after `guardedExecute` resolves, so every driver refusal is correctly `not-sent`. `tests/node/kobralink-guarded-send.test.ts:455-475` pins four refusals with zero writes and only the prepare GET.

Unadvertised bridge controls (`axis_off`, `ams_slot`, `ams_feed`, `ace_auto_feed`, `ace_dry`) are absent from `KOBRALINK_CONTROLS` (`extended-control.ts:12-23`) and the guarded path never reaches `controlBridgePrinter`, so they refuse. The dispatcher's own pre-claim gate (`pause-dispatcher.ts:596-611`) is the outer layer.

## Legacy behaviour preserved

**Holds.** The diff of `control-driver.ts` against its parent (`878f8b75^`) shows `begin()` is a pure extraction of the pre-existing guard block in `send()`: the same four conditions (`!prepared || attempted || next.binding !== input.binding || next.signal.aborted`) and the same `attempted = true`. `sendLegacy` keeps `request = next` and the same four dispatch branches. The guard moved from a `fetch` wrapper to `options.beforeRequest`, which preserves both ordering (immediately before dispatch, synchronous) and the failure surface: a guard throw previously propagated out of `send()`'s `try` into `responseReady.reject`, and now propagates out of `request()`'s `try` into `prepared.reject` (`client.ts:399-404`) — the same settlement.

The one-shot `authorized` latch is unchanged, so legacy two-axis `home` still dispatches its second `/axis` POST with no second guard call — the unguarded write the report flags (report `:17`). That is preserved legacy behaviour, not a regression, and `tests/node/kobralink-guarded-send.test.ts:477-527` pins `guards === 1` with the exact `GET/POST/GET/POST` sequence.

Wire equivalence on the guarded path: `set_light` legacy goes through `controlBridgePrinter` → `KOBRALINK_BRIDGE_PATHS.light === 'light'` (`bridge-control.ts:100`) with body `{ on }`; guarded goes through `kobraLinkRequests` → `{ path: 'light', body: { on } }` (`extended-control.ts:92-93`). Identical path and body. Acceptance is identical too: lifecycle and extended require 204 (`client.ts:632`, `acceptsJson` false), matching legacy `if (response !== null) fail('invalid')` (`client.ts:661`, `:827`).

## Findings

### F0 — an abort during a body read makes close reject, which wedges the assignment on the production legacy path (high, availability)

Location: `packages/connector/src/kobralink/client.ts:195-211` (`retainCleanup`, `cleanupFailure`), `:324-330` (reader cancel on abort), `:363` (`body.cancel`), `:369-378` (`result` finally), consumed by `packages/connector/src/kobralink/control-driver.ts:344-352` and `packages/connector/src/control/pause-dispatcher.ts:963-969` with `:1473-1517`.

This finding came from the independent reviewer and was then verified here.

What changed. Before `878f8b75`, body cleanup was fire-and-forget and could not fail:

```ts
- void response.body?.cancel().catch(() => {})
- void reader.cancel().catch(() => {})
+ retainCleanup(() => reader.cancel())
+ if (body && !response.bodyUsed) retainCleanup(() => body.cancel())
```

`retainCleanup` records the first rejection in a sticky `cleanupFailure` (`client.ts:198-200`), and `drainRequests` rethrows it (`client.ts:210`). So `close()` — which previously could not reject — now rejects whenever a retained cancel rejects.

Trigger, verified. `client.ts:330` registers `cancel` on the request controller's abort. When `controller.abort()` fires while `readResponse` is inside `await reader.read()`, the body stream is already errored by fetch's own abort listener, so `reader.cancel()` returns a promise **rejected with the stored error**. A bounded probe on Node v24.22.2 (task-owned, in `$ORQ_TMP`) confirms it:

```json
{
  "node": "v24.22.2",
  "readOutcome": { "ok": true, "done": false },
  "cancelRejected": true,
  "cancelNote": "AbortError: This operation was aborted"
}
```

`controller.abort()` runs on every per-request deadline (`client.ts:267`) and on every `closeAttempt` (`control-driver.ts:341`), so a single slow body read — a preflight GET or a `waitForPaused` poll — is enough.

Consequence. `closeAttempt` rejects, and `closeDriverAttempt` hangs:

```ts
async function closeDriverAttempt(): Promise<void> {
  try {
    await driver.closeAttempt(printerBinding)
  } catch (error) {
    guard?.poison(error)
    await new Promise<void>(() => {})
  }
}
```

`pause-dispatcher.ts:963-969`. In production `guard` is `undefined` (see A2), so `guard?.poison(error)` is a no-op and the hang is pure loss: the `finally` at `:1473-1517` never completes, so `releaseSlot()` (`:1513`), `slotFreed()` (`:1514`), `clearTimeout(timer)` (`:1515`) and `resolveResult(terminal)` (`:1516`) never run. The printer's assignment stays busy until the process restarts. `closeDriverAttempt` is called whenever `!guard || command.action !== 'clear_hold'` (`:1475-1476`), so the production legacy path is affected, not only the guarded one.

Provenance. `878f8b75` touched only `kobralink/client.ts`, `kobralink/control-driver.ts` and two test files; it did not touch `pause-dispatcher.ts`. The hang is pre-existing mount code (introduced by `189273df` / `87a46ee6`) that was previously unreachable from this driver because `close()` could not reject. This commit makes it reachable. The mount's fail-closed intent is correct for a guarded writer; the defect is that the same branch is unconditional when no guard exists.

Why the existing tests miss it: `tests/node/kobralink-guarded-send.test.ts:295-410` uses synthetic `ReadableStream`s whose `cancel()` never observes an errored stream, so the sticky path is only exercised for a deliberately thrown failure.

Smallest bounded fix, in `client.ts` — do not record a rejection for a cancel that our own abort already settled, while keeping genuinely independent cleanup failures sticky:

```ts
function retainCleanup(start: () => Promise<void>, aborted = false) {
  const work = Promise.withResolvers<void>()
  retain(
    work.promise.catch((error: unknown) => {
      if (!aborted) cleanupFailure ??= { error }
    }),
  )
  try {
    work.resolve(start())
  } catch (error) {
    work.reject(error)
  }
}
```

Call it as `retainCleanup(() => reader.cancel(), controller.signal.aborted)` at `:327` and `retainCleanup(() => body.cancel(), controller.signal.aborted)` at `:363`. This preserves the sticky behaviour that `tests/node/kobralink-guarded-send.test.ts:353-411` pins for a transport-close failure and for a non-aborted body-cancel failure.

The mount-side half — making `closeDriverAttempt` distinguish "no guard" from "guarded writer poisoned" — belongs to the mount owner, since this unit must not edit `pause-dispatcher.ts`.

### F1 — `send()` is not one-shot at the transport (medium, latent)

Location: `packages/connector/src/kobralink/client.ts:246-255`.

`started` is set but never consulted to refuse a second dispatch:

```ts
let started = false
function send(): undefined {
  started = true
  try {
    responseReady.resolve(transport(url, init))
  } catch (error) {
    responseReady.reject(error)
  }
  return undefined
}
```

`started` is read only at `client.ts:261` (`if (!started) responseReady.reject(error)`), to decide whether the deadline may reject `responseReady`. A second `send()` call still evaluates `transport(url, init)`, so a second POST leaves the process; `responseReady.resolve` is then a no-op and the second response is silently dropped. Nothing in the driver or the transport enforces "one write per prepared request" — the registry is the sole enforcement, and the frozen `send` closure stays callable after `handoff` has consumed the permit.

Reproduction: not reachable through the integrated path today. The dispatcher binds `send` once (`pause-dispatcher.ts:1282`) and passes it only to `guard.handoff` (`:1297`), which calls `finalSend()` exactly once and deletes the permit (`attempt-writer-registry.ts:171-175`). Reachability requires a new caller, a retry wrapper, or a replay path that reuses a prepared closure.

Smallest bounded fix, inside the existing closure:

```ts
function send(): undefined {
  if (started) throw new KobraLinkError('unavailable')
  started = true
  ...
}
```

Throwing is preferable to a silent `return undefined`: `registry.handoff` already tolerates a throwing `finalSend` and keeps `outcome = 'unknown'` (`attempt-writer-registry.ts:172-178`), whereas a silent no-op would report a write that never happened.

### F2 — the prepared-request deadline starts at preparation and `send()` does not re-check abort or generation (medium, latent)

Location: `packages/connector/src/kobralink/client.ts:256-268` with `send()` at `:247-255`.

`prepareRequest` starts `timer = setTimeout(() => abort('timeout'), deadlineMs)` at **preparation** time. On the guarded path, preparation happens at `client.ts:622`, and `send()` runs later inside `guard.handoff`. If the deadline elapses first, `abort('timeout')` rejects `responseReady` (because `!started`) and calls `controller.abort()`; a later `send()` still calls `transport(url, init)` with an already-aborted signal. `KobraLinkOwnedFetch` is typed `(url: string, init: RequestInit) => Promise<Response>` (`client.ts:115-119`) with **no requirement to honour `init.signal`**, so an owned fetch that ignores it can still issue the POST after the deadline. The same applies to a post-close `send()`: `closeAttempt` aborts `controller` (`control-driver.ts:341`), but `send()` re-checks nothing.

Safety consequence is bounded: the registry records `outcome = 'unknown'` **before** calling `finalSend` (`attempt-writer-registry.ts:172`), so the journal outcome stays fail-safe even if bytes leave. And in production `kobraLinkFetch` is optional with no production caller setting it (`pause-driver-router.ts:145`, `:541`; `file-targets.ts:44`, `:135`), so `transport` is the platform `fetch` (`client.ts:176`), which does honour the signal.

Smallest bounded fix, in `send()`:

```ts
function send(): undefined {
  if (started || controller.signal.aborted || expectedGeneration !== generation)
    throw new KobraLinkError('unavailable')
  started = true
  ...
}
```

This also closes F1's double-dispatch and the post-close window in one guard. Alternatively start the deadline timer lazily inside `send()`; that changes drain timing for never-sent prepared requests, so the re-check is the smaller change.

### F3 — post-preparation liveness failures are untyped (low)

Location: `packages/connector/src/kobralink/control-driver.ts:177-178`, consumed at `packages/connector/src/control/pause-dispatcher.ts:1462-1471`.

Inside `prepareGuarded`'s `try`, `current()` throws a plain `Error('KobraLink control unavailable')` (`:67-70`) and `commandSignal.throwIfAborted()` throws an `AbortError`. Neither is a `KobraLinkError`, so the `catch` at `:180-186` rethrows them unchanged. The dispatcher's typed-refusal branch requires `error instanceof DriverRefusalError` (`:1453`), so these fall to the `else if (!terminal)` branch: with `permitted === false`, `contractBroken === false` and `driverCalled === false` (only set in the legacy branch, `:1301`), and a `receipt` present, the result is `finalize('not-sent', 'rpc-unknown', 'rpc-unknown')`.

The outcome is correct — nothing was written — but the reason is `rpc-unknown` rather than a typed reason, so the journal and the operator see an opaque cause for an attempt that provably wrote nothing.

Smallest bounded fix: widen the `catch` in `prepareGuarded` to convert a non-`KobraLinkError` liveness failure into `DriverRefusalError('state', 'KobraLink control unavailable')`, leaving genuine programming errors to propagate:

```ts
} catch (error) {
  if (error instanceof KobraLinkError)
    throw new DriverRefusalError('state', 'KobraLink preflight refused', { cause: error })
  if (signal.aborted || readKobraLinkPrinterBinding(binding) !== local)
    throw new DriverRefusalError('state', 'KobraLink control unavailable', { cause: error })
  throw error
}
```

### F4 — `closeAttempt` snapshots the driver child set once (informational)

Location: `packages/connector/src/kobralink/control-driver.ts:343-347`.

`Promise.all(children)` iterates the `Set` at call time, and `publish(null)` is chained to that snapshot. A driver child started after `closeAttempt()` begins would be neither drained by the driver barrier nor able to delay `publish(null)`.

Not reachable in the integrated path, for two independent reasons: the registry seals the writer before calling `cleanup.close()` (`attempt-writer-registry.ts:187-190`), after which `registry.retain` throws `'writer sealed'` (`:124`); and `controller.abort()` at `control-driver.ts:341` makes `current()` throw and aborts `waitForPaused`'s `pollSignal` for any later entry. The router's `closeAttempt(binding)` (`pause-driver-router.ts:637-643`) is a second caller outside a registry revoke, which is why the abort mitigation matters.

No fix recommended; the abort already makes it safe. Noted so the ordering assumption is explicit if a future caller adds a post-close driver entry.

### F5 — `begin()` latches the single-use attempt before validation (informational)

Location: `packages/connector/src/kobralink/control-driver.ts:88-99`, called at `:137`.

`begin` sets `attempted = true` and `sent = action` before the action is validated, so a refusal consumes the single-use attempt and leaves `sent` pointing at an action that was never written. `waitForPaused` reads `sent` (`control-driver.ts:244`) to pick its confirmation target.

No consequence today: on a typed refusal the dispatcher `finalize`s and returns at `pause-dispatcher.ts:1455-1461`, well before `waitForPaused` at `:1380`. A second `guardedExecute` on the same attempt is refused by `attempted`. This is the correct single-use shape; noted only because the latch and the validation order are coupled.

### F6 — `start_print` by library id is enabled with an unanchored body and loose acceptance (residual qualification gap, not a defect)

Location: `packages/connector/src/kobralink/client.ts:594-596`, `:606`, `:631-634`; `packages/connector/src/kobralink/control-driver.ts:148-156`.

The guarded path enables library print with body `{ fileId, excludedObjects: [] }`, and treats **any** JSON response as acknowledged (`acknowledged: acceptsJson || response === null`, with `acceptsJson` true only for `kind === 'library'`). The qualification report records that this body "has no upstream anchor, while the pinned print body is `{filename, sizeBytes}`", and that `kobralink-library:<id>` is "a local convention" (report `:43`). The report nonetheless lists library print under **Supported** (report `:49`), and legacy `startLibraryFile` likewise does not require a null body (`client.ts:752-759`).

So the implementation matches its qualification report and preserves legacy behaviour. It is recorded here because it is the one place where "reference-unqualified operations refuse before writing" is not literally satisfied: an unanchored request body is enabled, and its acceptance criterion is looser than every other guarded command. The library id is still bounded by `^[A-Za-z0-9_-]{1,128}$` (`control-driver.ts:26`, enforced at `:154-155`).

No code fix proposed. This needs a reference decision, not a patch: either pin an upstream anchor for the body and tighten acceptance to 204, or keep it and record it as an accepted local convention.

## Missing activation — not defects

These are prerequisites that have not landed. They are separated from the findings above because the implementation is correct and unreachable, not broken.

### A1 — the production router does not forward the guarded methods

`createPauseDriverRouter` returns an object whose members are exactly `controls`, `detect`, `prepare`, `execute`, `pauseOnce`, `waitForPaused`, `closeAttempt` (`pause-driver-router.ts:488-644`). It does **not** forward `guardedExecute` or `guardedPauseOnce`, although `openFixedKobraLinkControl` implements both (`control-driver.ts:219-226`) and the router is the only production source of a `PreparedPauseDriver`.

Consequence: if a guard were opened with the router as the driver, `driver.guardedExecute` and `driver.guardedPauseOnce` would both be `undefined`, and the dispatcher's pre-claim gate would refuse **every** action except `clear_hold` as `unsupported-action` (`pause-dispatcher.ts:596-611`). Fail-closed, but the capability would be unusable.

This is by design of the bounded unit: the qualification report states the unit "must not edit `pause-dispatcher.ts`, `pause-driver-router.ts` or `pause-control.ts`" because "the mount owns the shared `PauseDriver` extension and the permit call site" (report `:47`). The router forwarding belongs to the guarded journal runtime mount owner.

The same gap applies family-wide: `openFixedAnycubicControl` (`anycubic/control-driver.ts:351`) and `openFixedCrealityControl` (`creality/control-driver.ts:459`) implement `guardedExecute` and are equally unreachable through the router. `docs/architecture/guarded-runtime-inspection-family-review.md:35-36` still records that no production driver implements either name; that statement is now stale for anycubic, creality and kobralink.

### A2 — no production caller supplies `guardedDriverFor`

`runPauseControl` opens a guarded journal only when `input.guardedDriverFor` is set (`pause-control.ts:239-246`), and the field is optional with no production caller (`pause-control.ts:156-159`). The only production call site is `packages/connector/src/runtime/agent.ts:1319`, and `agent.ts` contains **zero** occurrences of `guardedDriverFor`. The only occurrences outside the declaration are in `tests/node/pause-multi-assignment.test.ts:386`, `:412`, `:653`, `:773`. `guard` is therefore `undefined` in production and every guarded branch is skipped; `docs/architecture/guarded-api-command-chain.md:56` records this as a known dormant seam.

This is also what makes **F0** bite in production: with no guard, `guard?.poison(error)` in `closeDriverAttempt` does nothing and the unconditional hang is pure loss.

### A3 — a future activation supplies its own driver

When `guardedDriverFor` **is** supplied, `browserDriver` comes from it rather than from the router (`pause-control.ts:508-510`); the API path uses `apiDriver = hold(speedDriver, true)` (`pause-control.ts:490`, `:580`), which spreads the router and therefore also lacks the guarded methods. Any activation must forward `guardedExecute`/`guardedPauseOnce` itself, or route through a mount that does.

Two further gates an activation must satisfy, both outside this unit:

- The dispatcher has a second, independent refusal gate at `pause-dispatcher.ts:1109-1117` that does **not** mention the guarded methods: it requires `driver.execute` for any action other than `pause`/`resume`/`cancel`, and requires `command.action` to be in `driver.controls?.(printerBinding) ?? ['pause']`. A guarded driver must therefore still advertise `controls` and expose `execute`, or only `pause` survives.
- The router's `controls()` and `controlWithinLimits` checks (`pause-driver-router.ts:595-619`) currently guard only `execute`. Equivalent gating must be placed in front of any guarded forwarding, or the guarded path would bypass the advertised-action and control-limit checks.

## Independent reviewer

An independent reviewer family was sought through native routing. `orchestrator_capabilities` reports cross-provider child tasks available for `codex`, `claudeAgent`, `antigravity` and `kimi`; `cursor`, `opencode`, `fx`, `kiro`, `grok`, `muse` and `pi` are disabled, and `claudeAgent-2` is unauthenticated. This review's own family is MiniMax M4, so a `claudeAgent` child (`claude-opus-5-5`, effort high) was selected as independent of both this session and the implementation.

**Verdict: obtained, and it agrees on the four properties and on legacy preservation.**

The `claudeAgent` child (`claude-opus-5-5`, effort high) reviewed the same files read-only, ran no tests, and modified nothing. It independently concluded:

- All four properties hold. It reached the same mechanism-level conclusions on the single `send()` inside `handoff`, on the client `pending` set covering the in-flight write, on the acknowledgement being retained in the same synchronous turn as `handoff` (`pause-dispatcher.ts:1297-1299`, with `sending` blocking any interleaved revoke), and on refusals preceding the preflight GET.
- Legacy behaviour is preserved, including the auth wrapper's move from inside `fetch` to `beforeRequest` and the two-axis `home` sequence with one guard call.
- The guarded path is not reachable in production, classified as prerequisite-not-landed rather than a defect, for the same two reasons found here.
- It found **no unsafe-write defect**.

It contributed one finding this review had missed — the close-rejection wedge, recorded and independently verified above as **F0** — plus two informational items recorded below as **F7** and **F8**. It rated the `send()` re-entrancy (F1 here) as low/defence-in-depth rather than medium, on the grounds that it is reachable only by bypassing the one-use permit; the medium rating here is retained because the closure stays callable after `handoff` and nothing below the registry enforces the invariant.

It also listed what it could not verify: undici's exact behaviour on an aborted locked body (settled here by the probe in F0), a custom `KobraLinkOwnedFetch`'s handling of an already-aborted signal (still open, and production sets none), `createJournalLifetime` internals beyond the registry calls it wraps, bridge-side POST ownership and the unanchored library body, and any hardware effect. It ran no lint, typecheck, build or test.

### F7 — every `KobraLinkError` is reported as refusal `state` (informational)

Location: `packages/connector/src/kobralink/control-driver.ts:180-185`.

`unauthorized`, `identity_changed`, `timeout` and `unavailable` all collapse to `DriverRefusalError('state', ...)`. The `not-sent` outcome is accurate; only the diagnostic detail is lost. No fix recommended without a product decision on which reasons the operator should see.

### F8 — the qualification report is stale after implementation (informational)

Location: `docs/architecture/kobralink-guarded-send-close.md:3`, `:7`, `:15`, `:17`, `:21`, `:37`.

It states "No implementation" and cites pre-change line numbers (`control-driver.ts:19`, `:45-59`, `:245-249`). Its `close()` description at `:37` — that close "drains less than it appears to" and "does not stop the `waitForPaused` poll timers" — no longer matches the code: `waitForPaused` now runs inside driver `retain` and its poll signal includes the driver controller. The report is a historical qualification of the pre-implementation state and should be read as such; it is not wrong about the design, only about the current code.

## What this review does not establish

- No repository test was executed (see the verification gap above), so no claim about this codebase's own suites is backed by a green run. The only executable check was the dependency-free probe described under Validation, which exercises Node's `fetch`/`ReadableStream` behaviour and not this repository's code.
- No hardware, printer, bridge or physical effect was observed or claimed. The reference anchors named in the qualification report (`:41`) were not re-fetched; the report's own "missing, and therefore unknown" list (`:43`) stands unchanged, including the unvendored bridge and its unverified child ownership of the POST, and the unanchored library body.
- What a custom `KobraLinkOwnedFetch` does with an already-aborted signal remains unverified, and is the open half of **F1**/**F2**. Production sets none, so `transport` is the platform `fetch`.
- `createJournalLifetime` internals beyond the registry calls it wraps were not reviewed.
- Lint, typecheck and build were not run. Integration, database, security and e2e acceptance remain deferred under the project completion rule.
- The activation analysis covers `pause-driver-router.ts`, `pause-control.ts` and `agent.ts` as they exist at `44ad558b`; a mount landing later changes A1-A3.

## Validation

This document changes no executable file and owns no unit test. Its validation is Prettier on this file and `git diff --check`, both run and both clean.

One bounded executable check was run: `probe-cancel.mjs` in `$ORQ_TMP`, a dependency-free Node script using only built-in `http`, `fetch` and `ReadableStream`, which starts a loopback server, aborts mid-body-read and reports whether `reader.cancel()` rejects. It created no file beyond itself, opened no external socket and touched no printer. Its output is quoted in F0. It is a probe, not a test of this repository, and it does not substitute for the unexecuted suites.

## Resource and cleanup report

Baseline before work: 229 GiB available on `/dev/nvme1n1p1` (52% used); `git status` clean on `orq/tpjl65/review-kobralink-guarded-lifecycle-a1`; no pre-existing untracked files in this worktree.

Task-owned resources created:

- `$ORQ_TMP` = `/home/cortexos/Developer/t3-cortexos/projects/Open3DFarmManager/.orq/tmp/review-kobralink-guarded-lifecycle-a1`, exported as `TMPDIR`/`TMP`/`TEMP` for every shell. It holds one file, `probe-cancel.mjs` (1.6 KiB), retained as diagnostic evidence for F0 because F0 is the one finding whose trigger rests on runtime behaviour rather than on read source.
- `.codegraph/` in this checkout, 598 MiB — created by `codegraph init -y` in **this** checkout only, which owns its own index. `codegraph sync` exits 0 without initializing an absent index, so `init` is required; that is the gap worth knowing.

Removed: a transient `node-compile-cache/` directory that Node created inside `$ORQ_TMP` while running the probe — task-owned, disposable, no evidence value. Nothing else was removed. No worktree, simulator, container, volume, network, service or generated build output was created. No dependencies were installed. The probe's loopback server was closed by the script. No other agent's edits or dirty files were touched; no pre-existing `dist`, cache or output was removed. The temporary `git add -N` used to run `git diff --check` on the untracked report was reset, leaving the index as found.

Remaining: `.codegraph/` (598 MiB) is task-owned and safely disposable, but it is also this checkout's index and removing it is not required by the task. Final availability: 228 GiB free (52% used), a 1 GiB change attributable to the index.
