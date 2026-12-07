# Cross-family review — HALOT guarded CANCEL lifecycle

Reviewed head: `ca681515`. Integrated unit: `c17764d4` "feat(connector): prepare guarded HALOT cancel
and drain close". Verdict: **bounded PASS for the integrated lifecycle as staged code, with no
enabled defect on any live HALOT surface**, plus one high-severity latent defect (F1), one
medium-severity latent gap (F2) and two low-severity observations (F3, F4) that only become
reachable if an owner qualifies HALOT `cancel`.

The decisive fact is in [Activation status](#activation-status--the-exact-source-fact): the new
`guardedExecute` / `guardedPauseOnce` pair on the HALOT driver is **not reachable from production
composition**, and no HALOT write of any kind is reachable in production. F1 and F2 are therefore
_dormant_, not live: they are properties of the newly integrated code that would activate on the
day `cancel` is qualified, and they should be fixed before that day rather than after.

This review covers only the HALOT CANCEL guarded lifecycle, its concrete manufacturer-reference
gaps and its fail-closed unsupported paths. It does not re-review the dispatcher, the router, the
guarded journal, or any other printer family; those were read only far enough to establish
reachability. It does not repeat the existing broad reviews. It certifies no hardware, no physical
printer, no production activation, and no browser or end-to-end surface.

## Scope

| Unit                              | Commit     | Source                                                                                                                   | Contract test                            |
| --------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| HALOT guarded CANCEL prepare/send | `c17764d4` | `openFixedHalotControl`, `prepareCancel`, `acknowledge` in `packages/connector/src/halot/control-driver.ts`              | `tests/node/halot-prepared-send.test.ts` |
| HALOT transport drain barrier     | `c17764d4` | `openHalotSession`, `sendFrame`, `drain`, `prepareWrite`, `HalotCloseError` in `packages/connector/src/halot/session.ts` | `tests/node/halot-prepared-send.test.ts` |

Direct real interfaces read to establish reachability, none of them new in this series:

- `packages/connector/src/halot/qualification.ts` — `HALOT_QUALIFIED_WRITES`, `halotControls`,
  `HalotQualification`.
- `packages/connector/src/halot/collection.ts`, `packages/connector/src/halot/status.ts` — the
  only HALOT surface that runs in production.
- `packages/connector/src/runtime/pause-driver-router.ts` — the driver factory and the router's
  exported surface.
- `packages/connector/src/runtime/pause-control.ts` — `guardedDriverFor`, `guard`, `browserDriver`.
- `packages/connector/src/control/pause-dispatcher.ts` — the unsupported-action gate, the guarded
  branch, `closeDriverAttempt`, `controlEffectMatches`.
- `packages/farm-protocol/src/control-actions.ts` — `controlTargetState`.
- `packages/connector/src/control/printer-binding.ts` — `provisionHalotPrinter`,
  `readHalotPrinterBinding`.
- `docs/protocols/halot.md`, `docs/fullfarmmanager/evidence/halot.md` — the cited sources H1–H9,
  M1–M5 and the stated qualification requirements.

## Activation status — the exact source fact

No HALOT write is reachable in production, and the newly added guarded pair is unreachable from
production composition.

1. `packages/connector/src/halot/qualification.ts:21-22` — `HALOT_QUALIFIED_WRITES` is
   `Object.freeze([])`, documented as empty on purpose. `halotControls` therefore returns `[]` for
   every model.
2. `packages/connector/src/runtime/pause-driver-router.ts:264-266` — the router's `controls(binding)`
   is `halotControls(halot.expect.model, config.halotQualifiedWrites)`, so it is `[]` in production.
   `config.halotQualifiedWrites` is declared "Tests only" at `pause-driver-router.ts:186-187` and
   "Test override only" at `pause-control.ts:197-200`.
3. `packages/connector/src/control/pause-dispatcher.ts:1109-1120` — an action outside
   `driver.controls(printerBinding)` is finalized `rejected` / `unsupported-action` **before**
   `driver.prepare()` at `pause-dispatcher.ts:1231`. So the HALOT control driver never opens a
   session for a production command, and neither `prepare()` nor `close()` of
   `openFixedHalotControl` runs in production.
4. `packages/connector/src/runtime/pause-driver-router.ts:334-643` — the object returned by
   `createPauseDriverRouter` exposes `controls`, `startUnavailableMessage`, `allowsExtendedResult`,
   `resultWindowMs`, `prepare`, `execute`, `pauseOnce`, `waitForPaused` and `closeAttempt`. It
   exposes **no** `guardedExecute` and **no** `guardedPauseOnce`. `withCollectionHold`
   (`packages/connector/src/control/queue-collection-hold.ts:48`) wraps a `PauseDriver` and cannot
   introduce them.
5. `packages/connector/src/runtime/pause-control.ts:156-159`, `:239`, `:508-510` — the only way a
   guarded driver reaches the dispatcher is `input.guardedDriverFor`. A repository-wide bounded
   search finds that name only in `pause-control.ts` and in
   `tests/node/pause-multi-assignment.test.ts:386-413`, `:653`, `:773`. No production caller
   supplies it, so `guard` is `undefined` at `pause-control.ts:239` and every guarded branch is
   skipped.

Consequence: `packages/connector/src/halot/control-driver.ts:367-370` is reached only by
`tests/node/halot-prepared-send.test.ts:98`, `:297` and `:324`, which call the driver directly. The
live HALOT surface is read-only status through `packages/connector/src/halot/collection.ts`.

This restates, for HALOT at this head, the activation fact already recorded for the guarded
runtime in `docs/architecture/guarded-runtime-inspection-family-review.md`; it is not a new claim
about that unit.

## Enabled-surface check — the session changes

The `session.ts` half of `c17764d4` does touch the live read-only path, so it was checked
separately. No enabled defect was found.

- `packages/connector/src/halot/collection.ts:91-98` uses `openHalotSession`, `readStatus` and
  `close()`. It never calls `closeAndDrain`.
- The two new internal `await drain()` calls at `packages/connector/src/halot/session.ts:177` and
  `:242` can replace the original open or version error with a `HalotCloseError`.
  `collection.ts:101-109` treats every error identically, and its only special case is
  `HalotTokenError`, which is thrown by `readStatus` at `session.ts:229-230` — outside both drain
  paths. The 30-second refused-token backoff (`collection.ts:26`, `:103-104`) is unaffected. This
  is a diagnostics-only change.
- The new `transportClosed` barrier cannot hang on the pinned transport. `ws` is pinned to `8.23.1`
  at `package.json:69` and `packages/connector/package.json:18`. In that version `terminate()`
  calls `abortHandshake` when `CONNECTING`, which reaches
  `process.nextTick(emitErrorAndClose, …)` and therefore `emitClose()`; when `OPEN` or `CLOSING` it
  calls `_socket.destroy()`, which reaches `socketOnClose` and then `emitClose()`; and
  `sendAfterClose` always invokes the send callback, so no entry of the `writes` set can stay
  pending. Verified by reading the installed `node_modules/ws/lib/websocket.js` of the pinned
  version, read-only.
- `close()` on the control driver can now reject where it previously could not
  (`control-driver.ts:423-428` awaits `transportClose`). The dispatcher already contains that:
  `closeDriverAttempt` at `pause-dispatcher.ts:963-970` catches, poisons the guard and parks. That
  is designed fail-closed behaviour, not a new hole.

## Fail-closed unsupported paths — verified, not defects

Each of these was read in source and, where a test exists, confirmed by the exact test file run
listed in [Verification](#verification).

| Path                                                           | Source                                                     | Result                                                                    |
| -------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------- |
| Non-`cancel` action through the guarded pair                   | `control-driver.ts:311-318`                                | Refuses `unsupported-action` before any frame; test asserts no writes     |
| `cancel` without a qualification entry                         | `control-driver.ts:295-297`, `:311-318`                    | Refuses `unsupported-action`; `halotUnqualifiedMessage(model)`            |
| Natural completion as stop evidence                            | `control-driver.ts:303-308`, `:232-238`                    | `PRINT_END`, `PRINT_GENERAL`, `PRINT_COMPLETE` excluded; yields uncertain |
| Non-simulated printer                                          | `control-driver.ts:319-323`                                | Refuses `state`: identity cannot be verified                              |
| `prepareWrite` on a closed, unauthenticated or non-open socket | `session.ts:256-268`                                       | Throws; the captured frame is single-use                                  |
| One frame per attempt, never retried                           | `control-driver.ts:344-353`, `session.ts:261-267`          | `sent` and `used` latches; `attempted` latch at `control-driver.ts:183`   |
| Unconfirmed effect                                             | `control-driver.ts:276-277`                                | Throws "uncertain"; the dispatcher maps it to `outcome-unknown`           |
| `close()` failure                                              | `control-driver.ts:423-428`, `pause-dispatcher.ts:963-970` | Guard poisoned, no quiescence proof                                       |

## Findings

### F1 — High (latent; activates when `cancel` is qualified) — a guarded HALOT cancel can be confirmed with no observable printer transition

`PRINT_STOP` is simultaneously a legal **starting** state for a cancel and a legal **confirming**
state, and `acknowledge()` never compares the two.

- `packages/connector/src/halot/control-driver.ts:61-65` — `OPERATIONS.cancel.from` is
  `['PRINT_PROCESSING', 'PRINT_PAUSE', 'PRINT_STOP']`.
- `packages/connector/src/halot/control-driver.ts:298-309` — the new `prepareCancel` builds
  `reached` from `qualification.cancelReached`, excluding only `PRINT_END`, `PRINT_GENERAL` and
  `PRINT_COMPLETE`. `PRINT_STOP` is not excluded. The pre-existing legacy path builds the same list
  at `control-driver.ts:231-238`.
- `packages/connector/src/halot/control-driver.ts:264-285` — `acknowledge()` refreshes and breaks
  on the first iteration as soon as `reached.includes(wire)` and the filename still matches. It
  never records the wire word observed immediately before the send, so a state that was already
  present confirms itself.
- `packages/connector/src/halot/control-driver.ts:149-154` — once `confirmed === 'cancel'`,
  `read()` publishes `printState: 'cancelled'`.
- `packages/connector/src/control/pause-dispatcher.ts:162-169` and
  `packages/farm-protocol/src/control-actions.ts:369-377` — `controlEffectMatches('cancel', …)` is
  `printState === controlTargetState('cancel')`, and `controlTargetState('cancel')` is
  `'cancelled'`. The dispatcher therefore reaches `finalize('applied', …)` at
  `pause-dispatcher.ts:1441`.

Reproduced on the loopback simulator with the reviewed sources unmodified, using the documented
`pauseWord: 'PRINT_STOP'` reading (H9's stand-in enters `PRINT_STOP` on pause,
`docs/protocols/halot.md:111`) and an owner entry `cancelReached: ['PRINT_STOP']`:

```
=== A: cancel from PRINT_STOP, cancelReached=["PRINT_STOP"] ===
printStatus before send : PRINT_STOP
printStatus after  send : PRINT_STOP
state changed by cancel : false
waitForAcknowledgement  : {"acknowledged":true}
published printState    : cancelled (ready=true)
print commands received : ["PRINT_PAUSE","PRINT_STOP"]

=== B: control, cancelReached=["TEST_CANCELLED"] ===
printStatus before send : PRINT_STOP
printStatus after  send : TEST_CANCELLED
state changed by cancel : true
waitForAcknowledgement  : {"acknowledged":true}
```

Scenario A sent one `PRINT_STOP`, the printer's reported status never changed, and the driver still
answered `acknowledged: true` and published `cancelled` with `ready: true`. Scenario B is the same
code path with a genuine transition; the code cannot tell them apart.

This is a manufacturer-reference gap, not only a logic slip. `docs/protocols/halot.md:104` and
`:111` record `PRINT_STOP` in H1, H2, H4 and H5 and state the conflict: paused on the MAGE PRO
(H3), stopped on the R6 (H4). `docs/fullfarmmanager/evidence/halot.md:63` requires "stop-specific
confirmation states" in `cancelReached` and excludes only the three natural-completion words. So
`cancelReached: ['PRINT_STOP']` is the natural owner entry for a model whose stop lands on
`PRINT_STOP`, and `from` already admits `PRINT_STOP` as a start.

The code is internally inconsistent about this word. For pause and resume it already treats
`PRINT_STOP` as model-dependent: `control-driver.ts:239-241` keeps `PRINT_STOP` in `reached` only
for `HALOT-MAGE PRO`, and `control-driver.ts:246` blocks resume from `PRINT_STOP` on other models.
`read()` at `control-driver.ts:152-153` refuses to interpret `PRINT_STOP` as a known state on
non-MAGE-PRO models. The cancel path applies **no** model gate to `PRINT_STOP` in `cancelReached`.

Smallest responsible fix: in `acknowledge()` require a transition rather than a state — capture the
wire word already read by the preflight `refresh()` in `prepareCancel` (`control-driver.ts:334`)
and in `send` (`control-driver.ts:220`), and break only when `reached.includes(wire)` **and**
`wire !== wireBeforeSend`. Apply it in the one shared `acknowledge` so the legacy and guarded
callers cannot diverge. Removing `PRINT_STOP` from `OPERATIONS.cancel.from` would also stop the
self-confirmation, but it would remove a legitimate stop of a paused job, so it is the larger and
worse change.

### F2 — Medium (latent) — `cancelReached` has no model gate and there is no `cancelFrom`, unlike `resumeFrom`

- `packages/connector/src/halot/qualification.ts:11-18` — `HalotQualification` offers `resumeFrom`
  and `cancelReached`, but no `cancelFrom`.
- `packages/connector/src/halot/control-driver.ts:227-230` — a qualification can override `from`
  for `resume` only. Cancel always uses the hardcoded three-word list at
  `control-driver.ts:61-65`, in both `send` and the new `prepareCancel`.

An owner whose hardware shows `PRINT_STOP` means _stopped_ (H4, HALOT-R6) therefore cannot express
"do not send `PRINT_STOP` from `PRINT_STOP`", and cannot express a model gate on `PRINT_STOP` as
stop evidence. The evidence note asks for hardware-qualified stop evidence
(`docs/fullfarmmanager/evidence/halot.md:60-67`) but the type cannot carry the whole answer.

Smallest responsible fix: add an optional `cancelFrom` to `HalotQualification` and consume it in
both `send` and `prepareCancel`, mirroring `resumeFrom`. If that is deferred, the minimum is to
state in `docs/fullfarmmanager/evidence/halot.md:60-67` that `cancelReached` must not contain any
word of `OPERATIONS.cancel.from`, and to enforce that in code. F1's fix removes the
self-confirmation on its own; this finding removes the un-expressible configuration.

### F3 — Low (inactive) — HALOT `guardedPauseOnce` can never be selected by the dispatcher

`packages/connector/src/control/pause-dispatcher.ts:1266-1275` prefers `driver.guardedExecute`
whenever it exists; `guardedPause` is computed at `pause-dispatcher.ts:596-600` and used only when
`guardedExecute` is absent. HALOT now defines both at `control-driver.ts:367-370`, so
`guardedPauseOnce` is unreachable through the dispatcher and is exercised only by
`tests/node/halot-prepared-send.test.ts:324`.

This is not a defect — both delegate to the same `prepareCancel` — but the staged wiring should not
be read as two live entry points.

### F4 — Low (inactive) — the guarded path consumes the single-attempt latch before it validates applicability

`packages/connector/src/halot/control-driver.ts:333-342` sets `attempted = true` before the
post-`refresh()` applicability check, so a "HALOT cancel does not apply" refusal latches that driver
instance even though nothing was sent. The latch is bounded: the router builds a fresh driver per
command at `pause-driver-router.ts:507-577` and the dispatcher closes it in `finally` at
`pause-dispatcher.ts:1474-1476`, so it cannot leak across commands. The legacy path has the same
shape at `control-driver.ts:218`.

No fix required. Recorded so it is not later mistaken for a cross-command lockout.

## Verification

- Ran the exact changed test file only:
  `node --test --test-concurrency=1 --test-timeout=120000 --test-force-exit tests/node/halot-prepared-send.test.ts`
  — 11 tests, 11 passed, 0 failed. The runner reported only that file.
- Ran one scratch reproduction for F1 against the reviewed sources, on the in-process loopback
  simulator only. No physical printer was contacted; no command left the loopback interface.
- `prettier --check` passes on this document with the pinned `prettier@3.10.1`, which is the first
  half of the `lint` script. The rest of `npm run lint`, and `npm run typecheck` and `npm run build`,
  were **not** run and are not claimed: they need the full workspace toolchain, and this review
  deliberately avoided a workspace install. This commit adds one Markdown file and no code.
- Not run, per the project rules and the task's prohibitions: the whole unit suite,
  `npm run check:all`, any other test directory, Playwright, journey and e2e suites, Postgres, Go,
  RTSP and security suites.

## Limitations

- No product or test file was changed. The only repository artifact is this document.
- CodeGraph 1.6.2 was **not** initialised in this checkout (`codegraph status --json` reported
  `"initialized": false`). `codegraph sync` was not run, to avoid creating an index writer in a
  shared checkout, so bounded `grep` and `read` on exact files were used instead. Navigation gap
  reported as required.
- Reviewer-family policy: this review was performed by the single assigned family (MiniMax-M4
  through T3 Code). No delegation to another reviewer family was attempted, and no unavailable
  family was bypassed or substituted. It is therefore **not** an independent second-family review,
  and no family-level independence is claimed.
- No hardware evidence exists for HALOT: `docs/fullfarmmanager/evidence/halot.md:3` states that
  OpenFarm has run nothing on a printer and that every catalog row stays unqualified. F1's
  reproduction proves the Connector's confirmation logic, not any printer's behaviour. The
  simulator's transitions are synthetic (`packages/sim-tools/src/halot-simulator.ts:2-4`).
- F1 and F2 are dormant by the activation facts above. They are reported as latent defects in
  newly integrated code, not as live production faults, and no production impact is claimed.
- The dispatcher, the router, the guarded journal, `withCollectionHold` and the other printer
  families' guarded paths were read only to establish reachability. None of them is certified here.
- Browser and end-to-end verification was not performed and is prohibited for this project state.
  No UI surface was reviewed, so the senior-frontend skill was not applicable.

## Resource and cleanup report

- Baseline before any command: 226 GiB available on the worktree filesystem; `git status` clean; no
  dirty or untracked files in this worktree; the worktree list was read and no worktree was created,
  removed or modified by this task.
- Task-owned resources created: one scratch reproduction
  `repro-cancel-selfconfirm.ts` under the task's `ORQ_TMP` directory, and one `node_modules`
  symlink in this worktree pointing at the main checkout's installed dependencies, needed to run the
  Node tests without a workspace install.
- Removed at completion: the `node_modules` symlink. `git status --porcelain` is empty again.
- Retained as bounded evidence for F1: the scratch reproduction under `ORQ_TMP`, outside the
  repository.
- Not created: no worktrees, services, long-lived simulators, containers, images, volumes or
  networks. The only simulator instances were in-process loopback WebSocket servers that exited with
  their script.
- Nothing belonging to another task was modified. The main checkout's `node_modules` and its `ws`
  sources were read only. No branch was pushed and no pull request was opened, so no PR link
  applies.
