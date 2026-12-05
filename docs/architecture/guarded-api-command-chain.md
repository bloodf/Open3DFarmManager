# Guarded API-origin command chain

Status: qualification only. No implementation, no test change, no new authority. This document specifies the single bounded unit that lets the API-origin command path run the guarded journal chain instead of refusing every API command. It does not restate the exclusion argument, the probe or the atomic inspection design: those stay in [guarded-journal-runtime-mount.md](guarded-journal-runtime-mount.md), [guarded-runtime-inspection-family-review.md](guarded-runtime-inspection-family-review.md) and [replay-recovery-writer-fence.md](replay-recovery-writer-fence.md).

## Current integrated core

- `runPauseControl` (`packages/connector/src/runtime/pause-control.ts:236`) opens a guarded journal only when `input.guardedDriverFor` is set (`:239-246`). `runAssignmentControl` passes it to the API runner (`:572-580`), `...(guard ? { guard } : {})` at `:578`, with `driver: apiDriver` (`:580`), where `apiDriver = hold(speedDriver, true)` (`:490`) is the driver router plus the collection hold.
- `createApiCommandRunner` (`packages/connector/src/runtime/api-command.ts:205`) refuses every API command as soon as a guard is present: `api-command.ts:507-512` returns `refuse(envelope, 'unsupported', 'guarded API dispatch unavailable')`. That is after envelope verification (`:506`) and **before** `authorityRefusal` (`:513`), before `config.printer(...)` (`:515`) and before `claimApiCommand` (`:540`). No claim, no journal row, no driver call.
- `tests/node/api-command-refusals.test.ts:206-247` pins that refusal. The slice replaces that expectation, it does not keep it.
- The browser path already runs the guarded chain: `createPauseDispatcher` binds `guardedExecute`/`guardedPauseOnce` (`packages/connector/src/control/pause-dispatcher.ts:409-412`), registers the writer before the claim (`:924-945`), retains every async descendant (`:947-961`), and closes through the real driver close (`:963-970`).

## Why the API path cannot copy that verbatim

The API driver contract cannot own the send. `ApiCommandDriver` (`api-command.ts:81-97`) picks `execute` from `PreparedPauseDriver`; `execute` takes a `beforeSend()` callback (`:759-778`), so the driver publishes after the callback returns true and the caller never receives a send value. The guarded handoff needs one: `guard.handoff(writer, permit, send)` (`packages/connector/src/control/journal-lifetime.ts:125-139`) invokes `send` synchronously on the caller's stack. The browser path obtains it from `driver.guardedExecute`, which returns `{ send, waitForAcknowledgement }` (`pause-dispatcher.ts:265-284`, used at `:1265-1299`).

That is the interface prerequisite, and it is genuinely required: without an enclosed-send value the runner cannot take a permit and hand off the send itself, so a guarded API chain would be unreachable outside a test.

The six production families already implement the seam: anycubic `packages/connector/src/anycubic/control-driver.ts:351`, anycubic-resin `:237`, bambu `:359`, creality `:459`, kobralink `:219`, moonraker `packages/connector/src/moonraker/pause-driver.ts:1442`. The router does not surface it. `createPauseDriverRouter` returns `execute`, `pauseOnce`, `waitForPaused`, `closeAttempt` and `prepare` but no guarded variant (`packages/connector/src/runtime/pause-driver-router.ts:334`, `:586-643`), and its `execute` delegates to the prepared attempt's family driver only after its own advertised and limits preflight (`:594-620`).

## The chain the slice must implement

1. **Registration before claim.** `guard.registerCommandAttempt(cmd_id, printer_key, { cancel, close })` (`packages/connector/src/control/command-journal.ts:1660-1666`), which validates the attempt as `BrowserDeviceUuid` and the printer key (`:1647-1656`). `BrowserDeviceUuid` is a lowercase uuid (`packages/farm-protocol/src/browser-device-proof.ts:7-10`) while the envelope's `cmd_id` is a plain `uuid` (`packages/farm-protocol/src/api-envelope.ts:229`), so registration must normalise the case or the writer identity diverges from the claimed row.
2. **Retention of every async descendant.** Envelope verification, file download, `config.driver.prepare` (`api-command.ts:740`), artifact validation and dispatch, and the driver call itself, all through the settle-only wrapper (`pause-dispatcher.ts:947-961`), because `journal-lifetime.retain` poisons the lifetime on a rejected child (`journal-lifetime.ts:98-104`).
3. **Final synchronous interval.** Re-authorise, `markWriteStarted`, `guard.issuePermit(writer)`, `guard.handoff(writer, permit, send)` — the browser order (`pause-dispatcher.ts:1285-1297`). The re-authorisation already exists at `api-command.ts:711-721` (write deadline, issuer trust as `grant-revoked`, `authorityRefusal`, `safetyRefusal`, `commandStateRefusal`) and must stay inside that interval; a permit taken before it would outlive the authority.
4. **Real close and drain.** `ApiCommandDriver` types `closeAttempt` as optional (`api-command.ts:91`) and the current `finally` awaits it optionally and continues after a rejection (`:1016-1023`). The guarded branch must require it and block on failure as `closeDriverAttempt` does (`pause-dispatcher.ts:963-970`: poison, then never settle), then await `guard.completeAttempt(writer)` (`journal-lifetime.ts:111-113`) for the quiescence proof.
5. **Unknown outcome bookkeeping.** `finishCommand` with `outcome-unknown` and reasons `rpc-unknown`, `state-unconfirmed` or `driver-contract` (`api-command.ts:1031-1067`; reasons at `command-journal.ts:79-93`). An absent row, an idle status or a quiet clock is not evidence that no writer is active; only the drain proof and the registry state are.

## Duplicate delivery and live races

- Duplicate signed delivery is already idempotent. `claimApiCommand` claims on `cmd_id` and on `(key_id, nonce)` and reports `replay` (`command-journal.ts:1111-1148`, `claimRow` `:1149`), which the runner turns into a dropped frame (`api-command.ts:548-550`).
- Expiry, context and permission changes are re-checked at the last possible moment, in `beforeSend` (`:711-721`) and again in `executeDriver` (`:753-754`). A guarded API chain must keep both inside the guarded interval.

## Boundaries

- Absent guard: the legacy `beforeSend`/`execute` path stays unchanged; only the guarded branch is new.
- An unsupported driver or action stays an explicit early refusal before claim. A driver without the seam refuses as `unsupported`; `environmentDriverRequest` (`api-command.ts:126-135`) keeps refusing unqualified environment controls.
- `clear_hold` is not an API action and must not be enabled through it. The browser-only `clear_hold` mapping (`pause-control.ts:526-532`) must not be reused, and no broad inspection may ride on the browser recovery scope.
- API rows never acquire original-browser provenance or recovery authority. `claimApiCommand` has no provenance parameter (`command-journal.ts:1111-1128`), and `readOriginalBrowserProvenance` (`command-journal.ts:1688`) stays browser-only.

## Ownership

Owned unit: `packages/connector/src/runtime/api-command.ts`, plus the exact Node targets below. Owned isolated interface prerequisite, kept separate from the unit: `packages/connector/src/runtime/pause-driver-router.ts`, which delegates to the prepared attempt's family driver after its own advertised and limits preflight, so the API driver can supply the same seam the browser driver already does.

Dependencies, not owned and unchanged: `packages/connector/src/control/command-journal.ts`, `packages/connector/src/control/attempt-writer-registry.ts`, `packages/connector/src/control/journal-lifetime.ts`, `packages/connector/src/control/queue-collection-hold.ts`, `packages/farm-protocol/src/api-envelope.ts` and the six driver families. Their contracts already supply the claim, the writer registry, the lifetime, the permit and handoff, and the enclosed send.

## Literal Node targets

- `tests/node/api-command-refusals.test.ts` — the guard refusal expectation the slice replaces.
- `tests/node/connector-api-envelope.test.ts`, `tests/node/rv-911.test.ts`, `tests/node/rv-929.test.ts`, `tests/node/tool-heater-ceiling.test.ts`, `tests/node/connector-idle-gate-parity.test.ts`, `tests/node/rv-moonraker-refusals.test.ts` — API runner behaviour that must stay unchanged when no guard is present.
- Chain references: `tests/node/guarded-journal-lifetime.test.ts`, `tests/node/pause-dispatcher.test.ts`, `tests/node/pause-multi-assignment.test.ts`, `tests/node/anycubic-cloud-guarded-send.test.ts`, `tests/node/bambu-guarded-send.test.ts`, `tests/node/kobralink-guarded-send.test.ts`, `tests/node/creality-guarded-send-close.test.ts`, `tests/node/moonraker-guarded-send-close.test.ts`, `tests/node/anycubic-resin-prepared-send.test.ts`.

## Remaining unavailable policy cases

- Browser recovery scope grants no API history and no API inspection. `inspectReplayRecovery` (`packages/connector/src/control/replay-recovery-inspection.ts:16-43`) is inactive composition and needs the guarded owner's drain proof.
- API `clear_hold` and broad inspection stay unavailable; the slice grants neither.
- The guard remains unselectable in production. `guardedDriverFor` has no production caller (`pause-control.ts:156`, `:239`, `:508`), so `guard` is undefined in production and the guarded API branch stays dormant until that seam is decided separately.
- The API scope itself is already approved under a standing owner rule. This slice adds no new authority: it reuses the existing envelope verifier, credential, assignment, expiry and claim chain, and adds no grant issuer.
