# Guarded journal runtime mount

Status: implementation slice only. No command activation, no recovery release, no new authority. This document specifies the single bounded unit that connects the already-committed guarded journal lifetime, attempt writer registry and original-browser provenance to the real Connector callbacks. It does not restate the exclusion argument, the probe or the atomic inspection design: those stay in [replay-recovery-writer-fence.md](replay-recovery-writer-fence.md), [recovery-journal-owner-exclusion.md](recovery-journal-owner-exclusion.md), [recovery-sqlite-error-exclusion.md](recovery-sqlite-error-exclusion.md) and [sqlite-exclusive-lifetime-contract.md](sqlite-exclusive-lifetime-contract.md).

## Current runtime trace

Everything below is observed in this checkout, not inferred from the earlier design.

### Journal ownership today

- `runPauseControl` (`packages/connector/src/runtime/pause-control.ts:229`) maps every opted-in assignment to `runAssignmentControl` (`:248-289`) and drains them with `Promise.allSettled` (`:293`).
- `runAssignmentControl` opens its **own** handle at `:330-337` with `openCommandJournal({ directory: join(input.dataDirectory, 'pause-journal'), clock: Date.now })`, and closes it in its `finally` at `:788` after `relay.close()` (`:773`) and `await Promise.all([relay.settled, ...apiWork])` (`:784`).
- Consequence: N assignments mean N `DatabaseSync` descriptors on one `pause-commands.sqlite` inode. Legacy `openJournal` permits that through `openInodes` (`packages/connector/src/control/command-journal.ts:312`), which holds a `Set<State>` per inode.
- `openGuardedJournal` (`command-journal.ts:1591`) already exists and returns `createJournalLifetime(handle, () => closeState(state), () => { state.sealed = true })`, with `state.poison = lifetime.poison`. `closeCommandJournal` throws for a guarded state (`:1570-1571`).
- The guarded open refuses **any** coexisting owner on the inode: `:665-673` (any state when `guarded`), `:694-696` (`openInodes`), `:692` (`failedStartupCloses` tombstone). **The current per-assignment open pattern therefore cannot be guarded at all.** Hoisting one owner to `runPauseControl` is mandatory, not an optimisation.

### Dispatcher callbacks

`createPauseDispatcher` (`packages/connector/src/control/pause-dispatcher.ts:339`) binds the driver at `:365-380`.

- There is no writer handle today. The work coroutine starts at `:947`; its first await is `verifyCommandV2` at `:955`.
- Claim is `claimCommand(journal, …)` at `:1029`. `originalBrowser` provenance is supplied only for `start_library_print` (`:1032-1043`).
- `beforeSend()` at `:802` is one-use (`guardCalled`), calls `markWriteStarted` at `:811`, runs the final authority, observation, generation and deadline checks, sets `permitted = true` at `:847` and returns `true` with the comment "The driver must send immediately on this stack". **The dispatcher never encloses the send; the driver performs it.**
- `clear_hold` performs journal writes with no driver send: `markWriteStarted` at `:1085`, `clearUncertainHolds` at `:1093`.
- `finalize` (`:619`), `interrupted` (`:650`), `onClose` (`:682`) and `onAbort` (`:685`) can call `resolveResult` at `:667`/`:679` **before** the coroutine's cleanup. The public result is therefore not drain evidence.
- The `finally` at `:1302` sets `boundaryClosed = true`, awaits `driver.closeAttempt(printerBinding)` at `:1306`, and on rejection awaits `new Promise<void>(() => {})` at `:1308`, so a failed close never settles. Only then does it call `finishCommand`/`finishCommandAt` (`:1322`/`:1328`), `releaseSlot`/`slotFreed` (`:1346-1347`) and `resolveResult` (`:1349`).
- `settled` (`:1354`) is the aggregate `pending.size === 0 && closed` promise; `close()` (`:1357`) stops attempts.

### Child operations that must be retained

`releaseOnReadyEvidence` (`:866`) including its internal `driver.prepare` (`:884`), `releaseHoldsOnReady` (`:900`) and `driver.closeAttempt` (`:905`); `waitForProbe` (`:970`); `driver.prepare` (`:1109`); `driver.execute` (`:1136-1137`) or `driver.pauseOnce` (`:1146`); `driver.waitForPaused` (`:1212`); and the closing `driver.closeAttempt` (`:1306`).

### Relay and API paths

- `createPauseCommandRelay` (`packages/connector/src/control/pause-command-relay.ts:231`) owns exactly one dispatcher (`:240`, `journal: config.journal` at `:249`), reaches it through `commandPeer` → `dispatcher.dispatch` (`:563`), and closes it at `:802`. Its own `settled` is documented as not proof (`:143-146`).
- `createApiCommandRunner` (`packages/connector/src/runtime/api-command.ts:204`) is a second, independent command path over the same journal handle. It uses `claimApiCommand`, which has **no** `originalBrowser` parameter (`command-journal.ts:1070-1073`). Its guard closure is at `:694` with `markWriteStarted` at `:702`.
- The API path has several distinct post-guard shapes, not one: `onSend?.(sentAt)` called synchronously inside the guarded interval (`:756-765`); `beforeSend()` followed directly by `config.driver.confirmApiCollection!(…)` with no physical send (`:784-787`); the nested `beforeResinSend` re-preflight (`:821-835`); and `capability.dispatch` with its own guard contract plus a separate `startVerifiedSdcp` route (`:853-860`) inside `withVerifiedArtifact`.
- `ApiCommandDriver` types `closeAttempt` as `Partial<Pick<PreparedPauseDriver, 'closeAttempt'>>` (`api-command.ts:90`), and its `finally` at `:1008` awaits `config.driver.closeAttempt?.(binding)` **optionally** and continues after a rejection (`:1010-1022`) instead of blocking.

### Driver close

`createPauseDriverRouter` (`packages/connector/src/runtime/pause-driver-router.ts`) refuses a second prepared attempt per binding (`:490-498`) and implements `closeAttempt` at `:637-643`: it awaits `attempt.driver.close()`, detaches, and deletes. With no registered attempt it returns immediately, which is a correct attestation only because nothing was prepared.

### Browser-path wrappers that write inside the guarded interval

Two production wrappers perform synchronous work after the dispatcher guard returns true and before the real send:

- `packages/connector/src/control/queue-collection-hold.ts:166-177` calls `config.journal.dispatched(key, wall())` inside its `beforeSend` wrapper.
- `packages/connector/src/runtime/library-print-start.ts:457-471` calls `config.remember?.(…)` inside its `beforeSend` wrapper, and `queue-collection-hold.ts:147-153` uses the guard purely as a write gate for `confirm_collection`, with no send at all.

### Process shutdown and error recovery

- `runPauseControl` is pushed into `tasks` at `packages/connector/src/runtime/agent.ts:1086` with a `.catch` at `:1134` that converts any failure into a `pause-failed` diagnostic: "A pause-path failure never stops read-only telemetry or status."
- `runConnectorAgent` awaits `Promise.all(tasks)` at `:1364` and again in its `finally` at `:1375`, after `controller.abort()` at `:1368`.
- `packages/connector/src/cli.ts:253-255` maps `SIGINT`/`SIGTERM` to `controller.abort()` only, and removes the handlers at `:316-319`. Nothing force-closes storage: a stalled drain keeps the process alive and keeps the SQLite lock. Only an external kill ends it, which destroys in-memory registry evidence and leaves the attempt unknown and unreleasable.

### Independent descriptor census

- Production contains exactly one SQLite connection site: `new DatabaseSync` at `command-journal.ts:698`, reached only from `openCommandJournal` (`:1575`) and `openGuardedJournal` (`:1591`). No other module under `apps/`, `packages/`, `scripts/`, `tools/` or `infra/` constructs a SQLite connection, and there is no `better-sqlite3` or `sqlite3` runtime dependency.
- Same-inode non-SQLite descriptors: `closeSync(openSync(path, 'wx', 0o600))` at `:678` runs only when the file is absent and before `new DatabaseSync` at `:698`. Guarded validation uses `lstatSync` only (`inode` `:317-320`, `privateStorage` `:533-535`).
- `appendPrivateAudit` (`packages/connector/src/control/private-audit.ts:29`) opens `hold-audit.jsonl` (`HOLD_AUDIT_FILE`, `command-journal.ts:121`) and a directory descriptor — different inodes, not a lock hazard for the database.
- Test helpers open the database independently, so any descriptor audit in the mount must count by resolved path, not globally.

## What the committed foundation already provides

- `createAttemptWriterRegistry` (`packages/connector/src/control/attempt-writer-registry.ts:38`): `register` keeps identities for the registry's lifetime and refuses duplicates (`:76-77`); `retain` increments `pending` and **poisons the writer on rejection** (`:113-117`); `issuePermit` allows one permit per writer (`:123`); `handoff` sets `outcome = 'unknown'` before `finalSend` and holds a `sending` reentrancy guard (`:145-151`); `revoke` seals, cancels, then awaits `close`; `inspect` throws while `sending` (`:46`).
- `createJournalLifetime` (`packages/connector/src/control/journal-lifetime.ts:11`): `register`, `retain`, `issuePermit`, `handoff`, `inspect`, `poison`, `revokeAndDrain`. `retain` **poisons the whole lifetime on rejection** (`:52-58`). `revokeAndDrain` (`:89`) inspects every writer, seals, drains cleanup plus retained tasks, requires every writer `quiescent`, and only then closes.
- The guarded open sets `PRAGMA locking_mode=EXCLUSIVE` (`:705`) and runs `BEGIN EXCLUSIVE; COMMIT` (`:717`) before schema inspection and before the prior-writer conversion.
- Provenance: `OriginalBrowserProvenance` (`command-journal.ts:188-197`) binds `ReplayAttemptRef`, `control_binding_sha256` and `library_context { kind: 'signed-content-only', args: LibraryPrintArgs, args_sha256 }`. `readOriginalBrowserProvenance` (`:1622`) is read-only evidence.

## The mount unit

One unit, browser path only, legacy preserved.

### Owned files

| File                                                    | Minimal change                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/connector/src/control/command-journal.ts`     | Add a frozen `attemptIdentity(attempt, printer)` to the `openGuardedJournal` result, returning `{ journal: state.identity, epoch: state.writerId, attempt, printer }`. `state.identity` is `dev:ino` (`:317-320`); `state.writerId` is the per-open UUID (`:697`). Nothing else changes; `closeCommandJournal` keeps throwing for guarded. |
| `packages/connector/src/control/pause-dispatcher.ts`    | Guard seam: optional `config.guard`, registration before claim, settle-only retention, enclosed handoff, writer close barrier.                                                                                                                                                                                                             |
| `packages/connector/src/control/pause-command-relay.ts` | Pass `guard` through `config` into `createPauseDispatcher` (`:240-249`).                                                                                                                                                                                                                                                                   |
| `packages/connector/src/runtime/pause-control.ts`       | Hoist one guarded owner into `runPauseControl`; delete the per-assignment open (`:330-337`) and close (`:788`); drain once in `runPauseControl`.                                                                                                                                                                                           |
| `packages/connector/src/runtime/api-command.ts`         | Refuse API-origin commands when a guard is present. No partial mount.                                                                                                                                                                                                                                                                      |

`packages/connector/src/runtime/agent.ts` is **not** touched: `runPauseControl` is already awaited through `tasks` (`agent.ts:1364`, `:1375`) and its failures are already absorbed at `:1134`. The mount adds no agent-level obligation.

### Registration

Register after the slot is taken and `sample()` succeeds, and **before** `void (async () => { … })()` at `:947`, so registration precedes claim and every await:

```
guard.register(guard.attemptIdentity(command.cmd_id, mapping.printer_key), {
  cancel: () => controller.abort(),
  close: () => closeBarrier,
})
```

`closeBarrier` is a deferred resolved in the coroutine's `finally` **after** `await driver.closeAttempt(printerBinding)` (`:1306`) and after `finishCommand`/`finishCommandAt` (`:1322`/`:1328`). The synchronous rejections that return before `:947` (`:526`, `:535`, `:541`, `:546`, `:553`, `:562`, `:581`) must not register. A duplicate-identity throw from `register` maps to `{ kind: 'rejected', reason: 'replay' }` without touching the journal or the driver; `register` throws before mutating, so nothing leaks.

### Retention: settle-only wrappers

`registry.retain` sets `writer.state = 'poisoned'` on rejection (`attempt-writer-registry.ts:113-117`) and `lifetime.retain` calls `lifetime.poison(error)` (`journal-lifetime.ts:52-58`), which seals the journal for the whole process. Ordinary refusals — `Pause attempt unavailable`, `DriverRefusalError`, RPC timeouts — would therefore permanently poison every printer's journal. The mount must not change the foundation to avoid that; it must retain children through wrappers that always settle and rethrow to the attempt afterwards:

```
const outcome = await guard.retain(handle, () => child.then(
  (value) => ({ ok: true as const, value }),
  (error: unknown) => ({ ok: false as const, error }),
))
if (!outcome.ok) throw outcome.error
```

Retain, wrapped: `verifyCommandV2` (`:955`), `waitForProbe` (`:970`), `releaseOnReadyEvidence` (`:1018`) with its internal `driver.prepare` (`:884`) and `driver.closeAttempt` (`:905`), `driver.prepare` (`:1109`), `driver.execute`/`driver.pauseOnce` (`:1136`/`:1146`), `driver.waitForPaused` (`:1212`).

The driver-close barrier is **not** retained through `retain`. It is the writer's `cleanup.close`, so a rejected or unresolved close keeps the writer `revoking` or `poisoned` exactly as the fence requires. `handoff` already keeps `outcome = 'unknown'` when `finalSend` throws.

### Enclosed send

The dispatcher cannot enclose a send it does not perform, so the guarded path needs a driver capability that returns the already-prepared synchronous send:

```ts
guardedExecute?(action, args, input: {
  binding: PrinterBinding
  signal: AbortSignal
  transportId?: string
  verifiedResinFilename?: string
}): Promise<{ send: () => undefined } | null>
guardedPauseOnce?(input: {
  args?: Record<string, unknown>
  action?: ControlAction
  binding: PrinterBinding
  signal: AbortSignal
}): Promise<{ send: () => undefined } | null>
```

`null` means the action performs no physical send, which is the `confirm_collection` case. The dispatcher then runs the existing final checks from `beforeSend` (`:802-848`) as a plain predicate, synchronously, with no await between the last check and:

```
const permit = guard.issuePermit(handle)
guard.handoff(handle, permit, prepared.send)
```

`markWriteStarted` stays first in that interval, as it is at `:811`. `stillAuthorized` (`:253`) must be evaluated before `issuePermit`; a driver must not call it inside `send()`. Absent capability means refusal before claim, with the driver never called. A missing capability must never fall back to `beforeSend()`.

### Single owner

`runPauseControl` opens one guarded owner before `tasks = ids.map(…)` (`:248`) and passes `{ journal: guard.journal, guard }` to each `runAssignmentControl`. Its `finally` awaits `guard.revokeAndDrain()` after `Promise.allSettled(tasks)` (`:293`); a rejection there propagates and the guard stays retained. The per-assignment stall diagnostic (`:775-782`) and `await Promise.all([relay.settled, ...apiWork])` (`:784`) stay, so a stalled relay never reaches `revokeAndDrain` as if drained.

A poisoned guard is process-wide by construction: `stateOf` returns `null` for every handle (`command-journal.ts:540`, `:546`), so every assignment's journal calls refuse. That is the intended fail-closed behaviour and must be reported, not worked around.

### API origin

When a guard is present, `createApiCommandRunner` refuses every command before claim and before any driver call, with an explicit diagnostic reason. The API path's post-guard shapes (`api-command.ts:756-765`, `:784-787`, `:821-835`, `:853-860`), its optional `closeAttempt` (`:90`) and its non-blocking close failure (`:1010-1022`) cannot yet present a complete guarded chain, and `claimApiCommand` carries no browser provenance, so an API attempt could be quiescent but never inspection-eligible. Refusal is total and explicit; it is not a silent partial activation.

## Legacy preservation and activation

`runPauseControl` keeps `openCommandJournal` as the production path. The guarded owner is used only when the process supplies it, and selection is all-or-nothing: with a guard present, every attempt must register, retain, hand off and close through the guard, or be refused before claim.

No production driver implements the enclosed-send capability, so guarded mode must remain unselectable in production at the end of this unit. That is not partial activation: the legacy path stays complete and unchanged, and the guarded path refuses rather than degrading. The unit must not add a pass-through `guardedSend` to any production driver to make the gate pass.

## Remaining implementation dependencies

These are real and are not in this unit.

1. **Driver-side enclosed send.** Every guard call site must be converted: `moonraker/pause-driver.ts:1135`; `bambu/control-driver.ts:305`, `bambu/control-transport.ts:303`, `bambu/transport.ts:247`; `anycubic/control-driver.ts:292`, `anycubic/control-transport.ts:224`, `:256`, `:283`, `anycubic/lan-control-driver.ts:495`; `anycubic-resin/control-driver.ts:180`; `creality/control-driver.ts:339`; `kobralink/control-driver.ts:54`; `kobra-x/control-driver.ts:158`, `:168`, `kobra-x/requests.ts:291`, `kobra-x/files.ts:173`, `kobra-x/discovery.ts:31`; `phrozen/control-driver.ts:153`; `halot/control-driver.ts:229`; `sdcp/control-driver.ts:383`; `flashforge/control-driver.ts:390`; `prusa/index.ts:65`.
2. **Post-guard synchronous writes.** `queue-collection-hold.ts:168-177` (`journal.dispatched`) and `library-print-start.ts:457-471` (`config.remember`) must move outside the enclosed interval or be revalidated after it.
3. **Library print child work.** `library-print-start.ts:443-475` runs `starter.start(…)` with `authorize()` re-reads and `started.set(binding, name)` before the send; those must be retained children.
4. **API path mount.** A separate unit must enclose `api-command.ts:756-765`, `:784-787`, `:821-835`, `:853-860`, require a real `closeAttempt`, and block on close failure.
5. **Router close binding.** `pause-driver-router.ts:637-643` must stay bound to the attempt this writer registered; `prepare` already refuses a second attempt per binding (`:496`).
6. **Provenance gap.** `LibraryPrintArgs` (`packages/farm-protocol/src/control-actions.ts:151-155`) carries `sha256`, `plate?` and `ams_mapping?` — no library item id or version. `OriginalBrowserProvenance` therefore cannot satisfy the fence's item/version requirement, and any future inspection stays unavailable. This unit must not add it; that would be a new authority.
7. **Inspection path.** `recordReplayInspection` does not exist; `inspect()` and `revokeAndDrain()` are not wired to any release. Out of scope.

## Exact regression targets

New:

- `tests/node/guarded-journal-runtime-mount.test.ts` — synthetic drivers only, no hardware, no sockets. It must cover:
  - two assignments sharing one guarded owner, with a second `openGuardedJournal` on the same directory refused and no per-assignment descriptor created;
  - registration before claim and before the first await;
  - **independent descriptor failure** — while the mounted owner lives, an independent `new DatabaseSync` on `pause-commands.sqlite` and a legacy `openCommandJournal` on the same directory both fail and the mounted attempt is unaffected, and a resolved-path-scoped `fs.openSync`/`readFileSync` counter over the journal inode stays at zero across a full mounted attempt. This is an audit assertion, not detection: the guard cannot observe POSIX lock cancellation;
  - **delayed driver completion** — a `closeAttempt` deferred past the public result keeps the writer `revoking`, keeps `revokeAndDrain()` pending and keeps the journal retained; resolving it later drains exactly once; a rejecting `closeAttempt` never settles;
  - **poison** — an unwrapped rejected child and a failed close each poison the lifetime, keep the inode owned, refuse reopen and produce no completion evidence, while a wrapped pre-handoff refusal does not poison and the attempt still reports its own refusal;
  - permit one-use, `inspect()` throwing during `handoff`, a driver without `guardedSend` refused before claim with the driver never called, and a public result delivered before drain not making the writer quiescent.

Changed, exact paths, existing assertions preserved:

- `tests/node/pause-dispatcher.test.ts`
- `tests/node/pause-control-runtime.test.ts`
- `tests/node/pause-multi-assignment.test.ts`
- `tests/node/pause-command-relay.test.ts`
- `tests/node/command-journal.test.ts`

Run only these changed files by explicit path. `tests/unit/attempt-writer-registry.test.ts`, `tests/node/guarded-journal-lifetime.test.ts` and `tests/node/replay-journal-provenance.test.ts` are unchanged by this unit and must not be replayed.

## Sequencing

- `packages/connector/src/control/pause-dispatcher.ts` is owned by the Creality CFS exact-effect unit, which also owns `packages/farm-protocol/src/control-actions.ts` and `tests/unit/cfs-exact-target-contract.test.ts`. That change is **not** in this checkout's base. This mount must start from a base that contains it and must not run concurrently against that file.
- `packages/connector/src/runtime/agent.ts` is owned by the inventory peer-channel unit. This mount needs no `agent.ts` change; any later slice that needs one must serialise after that unit.
- `packages/farm-protocol/src/control-actions.ts` is not touched here. The provenance gap is reported, not fixed.

## Stop conditions

Stop and report instead of continuing when any of these holds:

- a guarded attempt can reach a driver send without an enclosed `handoff`;
- any retained child can reject into `retain` unwrapped;
- a second journal owner per assignment reappears;
- guarded mode could be selected while any production driver lacks the capability;
- any completion or inspection proof is derived from row status, timestamps, absence, the public result, `dispatcher.settled`, peer closure or a timeout;
- `closeAttempt` can resolve while an attempt's transport callback could still send;
- the mount would require an `agent.ts` edit while the peer unit owns that file;
- the work would need an external SQLite or lock library, an operational deployment, hardware acceptance, or any new owner authority.

## Validation of this document

Bounded Gortex navigation was attempted and failed with `Error: search_symbols: context deadline exceeded`; no index or daemon configuration was changed. CodeGraph 1.6.2 was initialised for this checkout and used for symbol queries, with bounded ripgrep and exact file ranges for line-level facts. This document changes no executable file and owns no unit test; its validation is Prettier on this file and `git diff --check`. Lint, typecheck and build remain owned by the native publication gate. Integration, database, security and e2e acceptance stay deferred under the project completion rule.
