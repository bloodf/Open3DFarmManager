# Independent delivery closure review — Owner U1 recovery, KobraLink F0, and Phrozen F1

Source-only independent closure review of:

1. Owner U1 exact terminal local pending recovery (`F1`–`F4` plus relevant `F5`/`F6` races) against [exact-terminal-local-pending-recovery-review.md](exact-terminal-local-pending-recovery-review.md).
2. Driver HIGH fixes **KobraLink F0** and **Phrozen F1** against [remaining-high-fix-closure-review.md](remaining-high-fix-closure-review.md) (and original lifecycle reviews [kobralink-guarded-lifecycle-review.md](kobralink-guarded-lifecycle-review.md), [phrozen-guarded-lifecycle-review.md](phrozen-guarded-lifecycle-review.md)).

Nothing is certified on a blanket basis. No product code or test file was edited, no test or build was executed in this review worktree, and no hardware, drain proof, manufacturer qualification, or production activation is claimed.

- **Reviewed checkout:** branch `orq/tpjl65/review-u1-delivery-closure-a1`, head `a376da20` (clean at baseline).
- **Dependency commits verified** (all ancestors of `a376da20`):
  - `ef6f3e4a` _feat(store): represent an authorized terminal recovery read_ (U1 store v3 record)
  - `fee6c017` / merge `fef26779` _fix(recovery): authenticate exact peer read provenance_ (U1 peer/transport/store provenance)
  - `54856458`, `f91a9f0b`, `7c4d2939`, `b4211f14`, `ffab7ff2`, `ace1c900`, `481468af` (U1 controller v3 transaction composition, refusal/race tests, and design/review docs)
  - `6eb13805` / merge `23237113` _fix(kobralink): drain owned abort cancellation without quarantine_ (KobraLink F0)
  - `bed0cd6c` _fix(connector): separate Phrozen opening and close failures_ (Phrozen F1)
- **Reviewer family:** Gemini 4 Neon (Google family, independent-family review). Git commit metadata does not attest authoring model families, so family independence from implementation authors rests on task routing rather than commit provenance.
- **Execution scope:** Source-only review. No tests, lint, typecheck, or build were executed in this worktree (`node_modules` absent at baseline); every behavioral statement about tests comes from reading current source at `a376da20` and citing the recorded dependency unit gate receipts below.

## 1. Verdict summary

| Scope     | Finding                                                                     | Original severity | Verdict at `a376da20`                                                                                |
| --------- | --------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------- |
| U1        | F1 — owner U1 is not delivered                                              | High              | **Closed** in source (unmounted by design; no production activation)                                 |
| U1        | F2 — terminal read wedges a local pending attempt permanently               | High (latent)     | **Open (partially addressed)** — direct terminal read closed; unknown-upgrade variant remains open   |
| U1        | F3 — inaccurate seam reason; missing reply provenance/transport enforcement | Medium            | **Closed** in source                                                                                 |
| U1        | F4 — store cannot represent an authorized recovery terminal read            | Medium            | **Closed** in source                                                                                 |
| U1        | F5 — durable write can land after invalidation while caller is told aborted | Low               | **Open** — narrowed on `resolvePending` pre-`put` window; unchanged on `read()` and post-`put` races |
| U1        | F6 — inaccurate revalidation comment, missing refusal test, session-cap     | Low               | **Open (partially addressed)** — disposal/refusal tests added; comment and session-cap race remain   |
| KobraLink | F0 — abort during body read makes close reject, wedging the slot            | High              | **Closed** in source                                                                                 |
| Phrozen   | F1 — failed prepare becomes a failed close                                  | High (latent)     | **Closed** in source (`PHROZEN_QUALIFIED_WRITES` remains empty)                                      |

**Accepted HIGH closure blockers at `a376da20`:**

- **U1 F2 (High, latent)** cannot be marked closed because its recorded unknown-upgrade variant (`exact-terminal-local-pending-recovery-review.md:155-157`, `:336-342`) still permanently wedges a v2 pending row in current source. Closing it requires a separate owner decision or guard on `recordReplayEvidence` / `inspect` because unknown rows remain inspection-only under owner U1.
- **Current-head qualification (`a376da20`):** each dependency branch recorded passing unit gates (`lint=0`, `typecheck=0`, `build=0`, exact changed Vitest/Node test file pass) before integration, but no combined post-merge qualification run on `a376da20` was executed during this source-only review.

## 2. Owner U1 chain verification (`F1`–`F4` and `F5`/`F6` races)

### End-to-end chain invariants verified in source

1. **Real peer/transport/controller/store composition (no caller/stub forged proof):**
   - `apps/farm/app/utils/webrtc/pause-control-peer.ts:345-374` accepts `recovery-v1` only after the browser's own opt-in answer (`#recoveryOptIn`), strict ordered/reliable channel configuration, single recovery channel, and `this.current()`.
   - `pause-control-peer.ts:38-116, 372, 613-773` binds proof arming (`prepareAuthenticatedRecoveryRead`) and verification (`verifyAuthenticatedRecoveryRead`) exclusively to transports created by that admitted `PauseBrowserPeer` via module-private `WeakMap`s (`authenticatedRecoveryPeers`, `authenticatedReads`).
   - `apps/farm/app/utils/webrtc/replay-recovery-transport.ts:19-20, 34, 69` invokes the peer observer's `onSent` only on `channel.send(wire)` and `onReceived` only on `channel.onmessage` before listener fan-out. A caller-supplied `RTCDataChannel`, stub transport, unadmitted peer, wrong-binding capability, or reply injected on another channel cannot arm or mint a proof (`pause-control-peer.ts:570-673, 685-771`).
   - `apps/farm/app/utils/replay-attempt-store.ts:463-478` requires an active `recoveryRead` barrier and a live opaque `proof` (`authenticatedRecoveryEvidence`) for the v2-to-v3 transition; `consumeAuthenticatedRecoveryRead(proof)` (`:487`, `:610`, `:618`) enforces single use.
2. **Exact fresh current authority, provenance, and wire digest:**
   - Peer admission re-verifies `#certificateMatched`, `#session.diagnostics().proofsReady`, `#recoveryAdmitted`, `#recoveryBindingHash`, capability/binding validity windows against wall-clock `Date.now()`, `browser_public_key`, `credential_jti`, `audience`, `printer_key`, `role`, `actions` equality including `start_library_print`, and all nine shared binding fields across `authority === capability === binding` (`pause-control-peer.ts:618-673`).
   - Peer `verify` re-checks the 5-second deadline, `admitted(authority)`, unchanged `#recoveryCapability`, exact sent request, exact received reply, and `canonicalize(currentAuthority()) === entry.authority` (`pause-control-peer.ts:722-754`).
   - Controller `verified()` re-checks `currentControl()`, validity window, `start_library_print`, role allowance, negotiated transport, `transport_id`, and all eight binding fields before send, at reply receipt, and inside the `currentAuthority` callback invoked inside the store transaction (`apps/farm/app/utils/replay-recovery-controller.ts:174-202, 249-264, 375-394, 450, 511-520`).
   - Connector `readReplayRecovery` (`packages/connector/src/control/replay-recovery-reader.ts:56-109`) and `createReplayRecoveryResponder` (`packages/connector/src/webrtc/replay-recovery-responder.ts:41-116`) pull `admittedHandle(transportId)?.current` per frame, re-verify current authority before and after journal reads, compare canonical `readOriginalBrowserProvenance` (including `command_origin: 'browser-v2'`, account, key, `browser_thumbprint`, `origin`, farm, agent, assignment, printer, `cmd_id`, `action`, and `command_wire_sha256`), and collapse foreign, missing, expired, or mismatched rows to `unavailable` without disclosing foreign existence.
3. **Original first transport result stays absent; original unknown stays held:**
   - `replay-recovery-controller.ts:434-447` and `replay-attempt-store.ts:447-458, 549-560` reject any row whose `originalTransportResult !== null`, `prepared.originalOutcome !== 'pending'`, `unknownEvidence === true`, `receipt !== null`, or `evidence?.outcome === 'outcome-unknown'`.
   - `recordAuthorizedTerminalRecovery` (`replay-attempt-store.ts:479-486`) promotes v2 to v3 with `authorizedTerminalRecovery` while leaving `originalTransportResult: null` untouched.
   - An authenticated `outcome-unknown` reply routes to `recordReplayRecovery` (`replay-recovery-controller.ts:280-286`), which records `evidence` and `unknownEvidence: true`, retains `recoveryRead`, and leaves `resolvedAt(row) === null` (`replay-attempt-store.ts:211-219, 608-611`).
   - If a late actual first transport result arrives as `outcome-unknown` via `recordOriginalTransportResult` (`replay-attempt-store.ts:390-422`) after v3 recovery, `resolvedAt(row)` checks `result?.outcome === 'outcome-unknown'` (`:216`) before `'authorizedTerminalRecovery' in row` (`:221`), re-holding the attempt until authorized inspection.
4. **No unrelated hold release, send, or retry:**
   - `replay-recovery-controller.ts` imports no send/retry module and never invokes `sendLibraryReplay` or `clearUncertainHolds`.
   - `holdReleased` reflects only an already committed exact inspection receipt (`committedRelease`, `replay-recovery-controller.ts:226-239, 346`).
   - `createReplayRecoveryController` has zero production callers under `apps/` or `packages/` (verified by bounded `rg`); `recoveryTransport()` is exposed on `pause-control-peer.ts`, `pause-signalling-client.ts`, and `farm-pause-control.ts`, so the composition remains unmounted/inactive with no scope expansion.

### Finding-by-finding disposition

#### U1 F1 (High — decision gap) — Closed

- **Source evidence:** `apps/farm/app/utils/replay-recovery-controller.ts:275-340, 384-399, 434-548`, `apps/farm/app/utils/webrtc/pause-control-peer.ts:38-116, 345-374, 570-773`, `apps/farm/app/utils/webrtc/replay-recovery-transport.ts:13-77`, `apps/farm/app/utils/replay-attempt-store.ts:63-156, 209-231, 431-491, 537-620`.
- **Changed-test evidence:**
  - `tests/unit/replay-recovery-provenance.test.ts:25-57` (exact `applied` and `not-sent` resolution through real `PauseBrowserPeer`, `createRecoveryChannelTransport`, `createReplayRecoveryController`, and `createReplayAttemptStore`; asserts v3 `authorizedTerminalRecovery`, `originalTransportResult: null`, `receipt: null`, `holdReleased: false`, single wire frame, and unblocked subsequent handoff).
  - `tests/unit/replay-recovery-provenance.test.ts:294-323, 428-658` (authenticated unknown held, foreign account indistinguishable from unknown command with zero sends, existing first result refused, expired/revoked refused pre-barrier, mid-flight view/assignment/role abort, disposed refusal, original unknown inspection-only, authority/unknown races during and after awaited store transaction).
  - `tests/unit/replay-attempt-store-authorized-terminal-recovery.test.ts:165-609` (v3 persistence, all attempt/context/digest/time mismatches, pending-only and unknown-held guards, idempotence and conflict refusal, rollback on abort, in-place v2 upgrade, barrier preservation).
- **Coverage audit:** The single-line replacement in `ace1c900` (`tests/unit/replay-recovery-provenance.test.ts:45-46`) strengthened the assertion from v2 `recoveryResult` to v3 `authorizedTerminalRecovery`. The update in `fef26779` (`tests/unit/replay-attempt-store-authorized-terminal-recovery.test.ts:195-211`) replaced an unconditional rejection of late `recordOriginalTransportResult` on a v3 row so that an actual late first result (importantly including `outcome-unknown`) can still be recorded distinctly and re-hold the attempt (`tests/unit/replay-recovery-provenance.test.ts:386-427, 623-658`). No security or data-loss check was weakened.

#### U1 F2 (High, latent) — Open (partially addressed)

- **Closed path (Path A — direct terminal historical evidence):** A v2 pending row holding historical terminal `evidence` (from plain `read()`, with `unknownEvidence: false`, `originalTransportResult: null`, no `recoveryRead`) is now admitted by `resolvePending` (`replay-recovery-controller.ts:434-447`), `beginReplayRecovery` (`replay-attempt-store.ts:549-560`), and `recordAuthorizedTerminalRecovery` (`replay-attempt-store.ts:447-458`), promoting to v3 and unblocking the printer partition (`tests/unit/replay-attempt-store-authorized-terminal-recovery.test.ts:367-385, 456-499`).
- **Open path (Path B — unknown-upgrade variant from original F2):** A v2 pending row whose plain `read()` first recorded in-flight `{ outcome: 'outcome-unknown', finished_at: null }` sets `unknownEvidence: true` (`replay-attempt-store.ts:653-655`). A subsequent plain `read()` returning terminal `{ outcome: 'applied' | 'not-sent', finished_at !== null }` is admitted by `recordReplayEvidence`'s monotonic upgrade (`replay-attempt-store.ts:639-645`) while leaving `unknownEvidence: true`. The resulting row still has no exit:
  - `resolvedAt(row)` returns `null` (`replay-attempt-store.ts:214`);
  - `resolvePending` returns `{ status: 'unavailable' }` (`replay-recovery-controller.ts:443`);
  - `inspect` refuses `not-inspectable` because `row.evidence.outcome !== 'outcome-unknown'` and `recoveryRead` is absent (`replay-recovery-controller.ts:457-459`);
  - `recordReplayInspection` rejects with `Receipt mismatch` (`replay-attempt-store.ts:161-166`), and the Connector only inspects `outcome-unknown` rows;
  - `recordReplayEvidence` refuses reversion to unknown because `previous.finished_at !== null` (`replay-attempt-store.ts:639-645`).
- **Fail-closed barrier note (non-defect boundary):** An interrupted `resolvePending` after `beginReplayRecovery` leaves `row.recoveryRead` set (`resolvedAt === null` at `replay-attempt-store.ts:211`, even if a late `originalTransportResult` arrives) and refuses subsequent `resolvePending` calls (`replay-recovery-controller.ts:440`). Where the Connector outcome is terminal rather than `outcome-unknown`, Connector inspection is also unavailable. This matches the documented fail-closed barrier (`replay-attempt-store.ts:536`, `tests/unit/replay-recovery-provenance.test.ts:259-293`), recorded here for completeness.
- **Impact:** Remains latent because `createReplayRecoveryController` is unmounted.

#### U1 F3 (Medium) — Closed

- **Source evidence:** `docs/architecture/replay-attempt-recovery-design.md:165-211` states the actual peer-authenticated provenance boundary. `apps/farm/app/utils/webrtc/pause-control-peer.ts:38-116, 356-373, 570-773` and `apps/farm/app/utils/webrtc/replay-recovery-transport.ts:19-20, 34, 69` bind arming, transmission, receipt, and single-use proof minting to the admitted peer's `recovery-v1` channel.
- **Changed-test evidence:** `tests/unit/replay-recovery-provenance.test.ts:58-236` covers arbitrary injected channels, unadmitted peers, expired/revoked/context/digest/stale/reconnect invalidations, wrong-binding capability rejection, cross-channel reply rejection, pre-persistence invalidation, and single-use consumption.

#### U1 F4 (Medium) — Closed

- **Source evidence:** `apps/farm/app/utils/replay-attempt-store.ts:63-74, 103-110, 144-156, 209-231, 431-491, 537-620` defines v3 `AuthorizedTerminalRecovery`, durable `recoveryRead` barrier, proof-gated `recordAuthorizedTerminalRecovery`, and `resolvedAt` precedence over historical `evidence` while preserving `originalTransportResult: null` and unknown-always-held precedence.
- **Changed-test evidence:** `tests/unit/replay-attempt-store-authorized-terminal-recovery.test.ts:165-609`, `tests/unit/replay-recovery-provenance.test.ts:324-427`.
- **Minor non-blocking observation:** The store still retains the v2 `recoveryResult` write path in `recordReplayRecovery` (`replay-attempt-store.ts:613-618`, where line 604 allows `originalTransportResult.outcome === evidence.outcome`). The controller never calls `recordReplayRecovery` for terminal outcomes (`replay-recovery-controller.ts:280-303`), routing all terminal outcomes through `recordAuthorizedTerminalRecovery`, which strictly rejects any non-null `originalTransportResult` (`replay-attempt-store.ts:451`).

#### U1 F5 (Low — invalidation and concurrency races) — Open (narrowed on `resolvePending`)

- **Protected window on `resolvePending`:** Revocation, expiry, disposal, `invalidate()`, or authority/view changes occurring _before_ `transact`'s `request.onsuccess` runs cause `authenticatedRecoveryEvidence` -> `value.current()` -> `currentAuthority()` (`pause-control-peer.ts:98-108, 725-730`, `replay-recovery-controller.ts:390-393`) to return `null`, aborting the IndexedDB transaction with zero persisted resolution (controller returns `{ status: 'commit-failed' }`; covered at `tests/unit/replay-recovery-provenance.test.ts:547-582`).
- **Remaining open races:**
  1. **Plain `read()` invalidation race:** `commit()` (`replay-recovery-controller.ts:305-311`) still awaits `store.recordReplayEvidence(...)` without an in-transaction epoch check before re-checking `stillAuthorized()`, so `invalidate()` during the write can persist `evidence` while reporting `{ status: 'aborted' }`.
  2. **Post-`put` / post-commit `resolvePending` race:** If `invalidate()` (or a late `originalTransportResult`) lands _after_ `store.put(...)` queues inside `request.onsuccess` and _before_ `commit()` finishes post-commit verification (`replay-recovery-controller.ts:311-347`), `commit()` returns `{ status: 'aborted' }` while the v3 row is durably committed. (A late `outcome-unknown` first result still re-holds via `resolvedAt`, tested at `tests/unit/replay-recovery-provenance.test.ts:623-658`.)
  3. **Pre-send `beginReplayRecovery` race:** If `cancel()`, `invalidate()`, `dispose()`, or `deadline` fires while `store.beginReplayRecovery(context, request)` (`replay-recovery-controller.ts:527-530`) is awaiting transaction commit, `recoveryRead` still commits even though `send()` aborts with zero frames transmitted (fail-closed; no unauthorized resolution or send).
  4. **Carried-forward `cancel()` after `receive()`:** `receive()` clears `pending = null` before `commit()` (`replay-recovery-controller.ts:401`), so `cancel()` during persistence remains a no-op.
- None of these races crosses an authority, provenance, send, retry, or unrelated-hold boundary.

#### U1 F6 (Low — revalidation comment, refusal coverage, and session-cap race) — Open (partially addressed)

- **Closed part:** Disposal refusal and authority/state refusals are now covered (`tests/unit/replay-recovery-provenance.test.ts:428-546`).
- **Open parts:**
  - `apps/farm/app/utils/replay-recovery-controller.ts:173` still comments `Revalidated before load, before send and at response time`, while `run()` calls `await findAttempt(cmdId)` (`:429`) before `verified(attempt, action)` (`:450`).
  - Carried-forward session-cap race (`replay-recovery-controller.ts:426-432`): `sent >= MAX_RECOVERY_REQUESTS_PER_SESSION` is checked before `await findAttempt(cmdId)` and not re-checked afterward (for `resolvePending`, the peer's own `usedRequests.size >= 8` check at `pause-control-peer.ts:692` independently caps authenticated arms at 8).

## 3. Driver HIGH fix verification (KobraLink F0 and Phrozen F1)

### KobraLink F0 (High) — Closed

- **Original open finding evidence:** [remaining-high-fix-closure-review.md](remaining-high-fix-closure-review.md) and [kobralink-guarded-lifecycle-review.md](kobralink-guarded-lifecycle-review.md) — aborting an active KobraLink request during response body reading caused `reader.cancel()` / `body.cancel()` to reject with the request's own `AbortError`, which `retainCleanup` stored in sticky `cleanupFailure`, causing `drainRequests()` and `closeAttempt()` to reject and permanently wedge the assignment slot / poison the journal guard.
- **Fix verified in current source (`6eb13805`, merged via `23237113` -> `a376da20`):**
  - `packages/connector/src/kobralink/client.ts:195-211`: `retainCleanup(start, signal)` snapshots `const ownedAbort = signal.aborted ? { reason: signal.reason } : undefined` _before_ calling `start()`. Its rejection handler ignores an error **only** when `ownedAbort` was captured prior to cancellation **and** `error === ownedAbort.reason` (exact object identity). Any unrelated error, arbitrary `AbortError` from a non-aborted signal, or abort triggered after cleanup began still populates sticky `cleanupFailure`.
  - Both body-cleanup call sites pass the request's own `controller.signal`: active stream reader abort/finally at `client.ts:331` and untouched response body cleanup at `client.ts:368`.
  - `drainRequests()` (`client.ts:212-215`) still joins every retained `pending` promise before returning or throwing `cleanupFailure.error`. `packages/connector/src/kobralink/control-driver.ts:337-354` (`closeAttempt`) still awaits `client.drainRequests()`, `client.closeTransport`, and all `children`. No retry, command effect, or legacy control semantics changed.
- **Changed-test evidence (`tests/node/kobralink-guarded-send.test.ts`):**
  - `:352-460` — exercises owned abort rejection in both `reading` (`reader.cancel()`) and `late response` (`body.cancel()`) phases; confirms zero writes, journal ownership retained until real transport close and retained writer finish, clean `closeAttempt()` and `revokeAndDrain()` (`closed`, not `poisoned`), followed by reopening the same journal and completing a real guarded `pause` send.
  - `:462-502` — confirms an unrelated body failure after the owned signal aborts remains sticky, rejects `revokeAndDrain()` with the exact failure, poisons the guard, retains journal ownership, and writes nothing.
  - `:504-570` — preserves both prior `transport` and `response body` sticky-failure cases and expands the loop with `non-aborted AbortError`, verifying all three poison the guard and refuse to release journal ownership.
  - `:614-687` — legacy two-axis sequential home assertions remain intact.
- **Recorded unit gate receipt (`fix-kobralink-owned-abort-close`, head `23237113`):** `verdict=pass`, `lint=0`, `typecheck=0`, `build=0`, `node=0` (exact changed Node test file only; no Vitest suite started). The `test-weakened` diff flag (`2 lines removed`) reflects expanding the sticky-failure `for` loop header from 2 cases to 3; no assertion was weakened.

### Phrozen F1 (High, latent) — Closed

- **Original open finding evidence:** [remaining-high-fix-closure-review.md](remaining-high-fix-closure-review.md) (§1 row 6 and §3 _Phrozen F1 — open (latent)_) — `openFixedPhrozenControl().close()` began with `await opening`, rethrowing any rejected `prepare()` (offline printer, timeout, identity mismatch) as a transport-close failure, which after `3ad6e607` terminated unsent commands as `outcome-unknown`/`rpc-unknown`, retained the assignment slot until restart, and poisoned guarded journals.
- **Fix verified in current source (`bed0cd6c`, merged via `0b566d5d` -> `a376da20`):**
  - `packages/connector/src/phrozen/control-driver.ts:273-280`: `close()` line 275 now runs `await opening?.catch(() => {})`. It still waits for `opening` to settle (whether rejected before `close()` or aborted by `stop()` while in flight) without treating the already-reported preparation error as a close failure.
  - Lines `:276-279` remain intact: `await adapter?.close()` still closes any opened adapter and propagates genuine transport-close rejections; `await reading` and `await Promise.allSettled([...children])` still drain in-flight reads and tracked children; `if (guardedAttempt && !adapter) throw failure()` still guards inconsistent guarded state.
  - `packages/connector/src/phrozen/qualification.ts:14-15`: `PHROZEN_QUALIFIED_WRITES` remains the frozen empty list (`Object.freeze([])`). No write pair is activated or qualified.
- **Changed-test evidence (`tests/node/phrozen-prepared-send.test.ts`):**
  - `:73-129` — tests (1) rejected `prepare()` on identity mismatch followed by clean `close()`, (2) concurrent `close()` during a pending `prepare()` confirming `opening` settles before `close()` resolves, and (3) a subsequent `prepare()` + `close()` succeeding on the same simulator with zero SDCP write commands (`128`–`131`).
  - `:234-271` and `:273-360` — existing transport-close failure and retained preflight drain failure tests remain intact and unmodified.
- **Recorded unit gate receipt (`fix-phrozen-prepare-close-separation`, head `bed0cd6c`):** `verdict=pass`, `lint=0`, `typecheck=0`, `build=0`, `node=0` (exact changed Node test file only; no Vitest suite started).

## 4. Dependency gate receipts, checks, and limitations

### Recorded dependency unit gate receipts (not re-executed here)

| Unit                                         | Recorded head | Verdict | Lint | Typecheck | Build | Exact test runner confirmation                        |
| -------------------------------------------- | ------------- | ------- | ---- | --------- | ----- | ----------------------------------------------------- |
| `implement-u1-terminal-recovery-record`      | `ef6f3e4a`    | `pass`  | `0`  | `0`       | `0`   | `vitest=0`, exact Vitest files confirmed: 1; no Node  |
| `implement-u1-authenticated-read-provenance` | `fef26779`    | `pass`  | `0`  | `0`       | `0`   | `vitest=0`, exact Vitest files confirmed: 2; no Node  |
| `complete-u1-exact-recovery-controller`      | `481468af`    | `pass`  | `0`  | `0`       | `0`   | `vitest=0`, exact Vitest files confirmed: 1; no Node  |
| `fix-kobralink-owned-abort-close`            | `23237113`    | `pass`  | `0`  | `0`       | `0`   | `node=0` (exact changed Node file); no Vitest started |
| `fix-phrozen-prepare-close-separation`       | `bed0cd6c`    | `pass`  | `0`  | `0`       | `0`   | `node=0` (exact changed Node file); no Vitest started |

### Limitations and deferred checks

- **Source-only review; no tests/lint/typecheck/build run on `a376da20`:** Per source-only review scope and baseline host load (15 GiB available RAM, 27 GiB/27 GiB swap used, load average 12.23/17.02/23.25, no `node_modules` in this worktree), no dependency install, test runner, linter, typecheck, or build was started. Separate current-head qualification (`npm run lint`, `npm run typecheck`, `npm run build`, and exact changed test files if required on the combined merge head `a376da20`) remains separate from this review.
- **Navigation gap:** `codegraph status --json` reported `initialized: false`, and `gortex version` / `gortex query` timed out after 3 seconds with no running view/daemon. No index or service was created; navigation used bounded `git show`, `rg`, and exact file range reads.
- **Unmounted / inactive boundaries:** `createReplayRecoveryController` has no production caller; `PHROZEN_QUALIFIED_WRITES` is empty. No production activation, deployment, API scope expansion, or retry policy change is authorized by this report.
- **Deferred acceptance suites:** Integration, Postgres, Go, RTSP, security integration, browser/Playwright/e2e, hardware, and manufacturer qualification suites remain deferred under the project's whole-project completion rule and were not executed.

## 5. Resource and cleanup report

- **Baseline recorded (private ledger outside repository):** `git status` clean at `a376da20`, 219 GiB free disk (54% used), 15 GiB available memory, `node_modules` absent, no task-created worktrees, services, simulators, containers, or hardware sessions.
- **Task-owned resources created:** one private ledger file under the task temp directory and this report (`docs/architecture/u1-delivery-closure-review.md`). No code or test files were modified, no `node_modules`, index, worktree, container, image, volume, network, or background service was created.
- **Cleanup:** private temporary ledger removed on completion; zero disposable artifacts remain in the repository. No pre-existing files, worktrees, caches, or other tasks' outputs were altered.
