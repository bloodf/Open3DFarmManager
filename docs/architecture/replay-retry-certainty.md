# Replay retry certainty: trace of the reasonless `not-sent` branch

Status: diagnosis, not code approval. Pinned to commit `00f74788` (immutable current source). Product files are read-only for this task. Related: [command-outcome-integration-gap.md](./command-outcome-integration-gap.md) names the same retry as "addressed separately"; this document closes that question for the current code.

## Question

`sendLibraryReplay` retries when a result is `not-sent` with no `code` and no `message`. Does every such result prove that no command bytes left the browser or the Connector, or can bytes have left?

## Verdict

No counterexample found. Every path that reaches the retry branch with a reasonless `not-sent` is taken before the browser hands a command to the transport. The Connector never emits a reasonless `not-sent` for `start_library_print`, because the relay always attaches a code to it. The no-uncertain-retry rule holds for the current wiring, but it relies on two invariants that no test pins directly (see Findings).

## Send boundary and `cmd_id` creation (browser)

Source: [apps/farm/app/utils/webrtc/pause-command-client.ts](../../apps/farm/app/utils/webrtc/pause-command-client.ts)

| Step                                                        | Location              | Effect on bytes                                                                                                              |
| ----------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Admission nonce starts the admission exchange               | `phase()` L561-585    | Only issuer and phase frames. `control.capability` and `control.admission-proof` are phases, not commands.                   |
| Command gate awaited, action checked against issued actions | `runPause()` L430-437 | Any `rejected` return here is pre-send.                                                                                      |
| `cmd_id` generated with `crypto.randomUUID()`               | L453                  | Created per client, after admission and before signing. Each retry builds a new client, so each attempt gets a new `cmd_id`. |
| Signing; any failure returns `rejected`                     | L467-472              | Pre-send.                                                                                                                    |
| Re-check of `aborted`                                       | L473                  | Pre-send.                                                                                                                    |
| `command` reserved                                          | L479                  | Still pre-send.                                                                                                              |
| **`commandSent = true`**                                    | L484                  | Boundary. Set synchronously, with no `await` before the transport call.                                                      |
| Result timer armed                                          | L485-491              | No I/O.                                                                                                                      |
| `sendCommand` via `attemptSend`                             | L492-496              | `sent` keeps waiting for the result. `refused` or `faulted` settles `outcome-unknown` (L495-496), never `not-sent`.          |
| `abort()` after the boundary                                | L523                  | `commandSent ? 'outcome-unknown' : 'rejected'`. Before the boundary it is `rejected`, never `not-sent`.                      |
| `runPause` catch                                            | L498-499              | Returns `rejected`. Reachable only before the boundary, because nothing after L484 throws.                                   |

The client never produces `not-sent`. Its outcomes are `rejected` (pre-send), `outcome-unknown` (after the boundary), or the Connector's frame outcome.

Two more checks on the client:

- `issueControlCommand` returns `rejected` when `reserved` is already set (L537-538, L595), so a retry can never double-send inside one session.
- The transport adapter in [farm-pause-control.ts](../../apps/farm/app/utils/webrtc/farm-pause-control.ts) returns `false` when the generation changed (L179-180, `current()`). The client maps that to `outcome-unknown`, not `not-sent`. This is conservative: a refused send is treated as possibly sent.

## Every producer of a reasonless `not-sent` (browser)

`sendLibraryReplay` ([replay-live.ts](../../apps/farm/app/utils/replay-live.ts) L114-172) sets `result = { outcome: 'not-sent' }` as the default. A retry happens when `result.outcome === 'not-sent'`, no `code`, no `message`, and `attempt < 2` (L158-169). The producers of that state:

1. **`connect` throws with no `settled` code** (L135-137). `connect` is `controls.connectFiles`, which only opens a session. A `settled` state reject carries a code (see 2). Nothing is written. Pre-send.
2. **`connect` throws after `settled` with a code** (L136). Returns `not-sent` with that code, so no retry. Pre-send.
3. **`control.issueControlCommand` resolves `undefined`**. In [farm-pause-control.ts](../../apps/farm/app/utils/webrtc/farm-pause-control.ts) L328-331 this happens when the state is not `ready`, or when the capability expired (`fail('expired')` then `undefined`). Both return before `set({ kind: 'sending' })` (L334) and before the client is called. Pre-send. This is the path the existing test `reports a clear error after three unsent attempts` exercises.
4. **`control.issueControlCommand` resolves `not-sent` from the Connector with no code**. Not reachable for `start_library_print`, see the Connector section below.
5. **`selectionCurrent()` false before connect** (L122-123). Returns `stale-selection`, which carries a code, so no retry.

Afterwards [replay-availability.ts](../../apps/farm/app/utils/replay-availability.ts) L82-83 adds `code: failure ?? 'webrtc-unavailable'` to any `not-sent` result without a code. That is presentation, not a retry, and it adds a code only after the retry loop has finished.

Path 3 is the only one that feeds the retry loop from inside an open session. Its `undefined` return happens before the browser sends anything.

## Connector side: can a `not-sent` after bytes left reach the browser?

Source: [pause-command-relay.ts](../../packages/connector/src/control/pause-command-relay.ts), [pause-dispatcher.ts](../../packages/connector/src/control/pause-dispatcher.ts).

- The relay turns every `not-sent` or `rejected` for `start_library_print` into a coded result: `code = driverCode ?? libraryRefusalCode(reason)` (L576-578). `libraryRefusalCode` (L533) maps to `signature`, `scope`, `state`, `busy`, or `guard-denied`, so the code is never empty. A browser reasonless `not-sent` for library start therefore cannot come from the Connector. Pre-send `rejected` from the gate (L549-554) is coded too.
- Inside the dispatcher, `permitted` is set to `true` only in `beforeSend` (L846), after the write marker (`markWriteStarted`, command-journal.ts L1058) and every live check. A `not-sent` is produced with `permitted === false` in these cases:
  - `finalize('not-sent', ...)` before the claim or `beforeSend` (for example L1065-1145 denials).
  - A driver error that is a typed `DriverRefusalError` with `!permitted && !guardCalled`.
  - A driver error after `beforeSend` returned `false` (`guardCalled` true, `permitted` false). This is the one case where `not-sent` depends on the driver honoring `false` from `beforeSend`. That is a driver contract, not something the dispatcher can verify.
- Any path with `permitted` or `contractBroken` set, or with `driverCalled && !guardCalled`, ends `outcome-unknown` (L670, L1280).
- `interrupted()` during a live driver call returns `outcome-unknown` only when `permitted || contractBroken`, and otherwise `not-sent` (L669-672). Before `beforeSend` returns `true`, the driver has not been permitted to write.

## Journal contract

- `markWriteStarted` is the Connector's write marker. It is set in `beforeSend`, before the liveness check that can still refuse (command-journal.ts L1058, dispatcher L801-846).
- The restart cap ignores `not-sent` rows (command-journal.ts L137-140). A refusal before the send restarted nothing, so a later retry is not blocked by the journal.
- The browser retry always uses a new `cmd_id` and a new session. The journal treats it as a new command. This is consistent with a `not-sent` result meaning no write.
- [command-outcome-integration-gap.md](./command-outcome-integration-gap.md) L7 already notes that this retry is outside its proposal. This trace confirms it is safe for the current producers.

## Counterexample search

Each candidate that could put bytes on the wire and still feed the retry branch was checked:

- Command written, then the browser's transport throws or refuses: settles `outcome-unknown` (client L495-496). No retry.
- Abort, timeout, or session deadline after the boundary: `outcome-unknown` (client L523 and L332). No retry.
- Connector result for `start_library_print` with no code: impossible, see the relay section.
- Connector `not-sent` after `beforeSend` returned `true`: `permitted` is set, so `outcome-unknown` (dispatcher L670, L1280).
- Connect rejection after a command: connect cannot issue a command.
- Stale-selection `not-sent`: has a code, no retry.

None produced a bytes-left path that reaches the retry branch. The remaining reliance is on the Connector driver contract: a driver that returns `false` from `beforeSend` and still writes would be reported as `not-sent`. That is out of scope for the browser retry, and it would be a driver bug.

## Findings

1. **Stale-selection leak (not a send issue).** In `sendLibraryReplay` L139-141, when `selectionCurrent()` is false after `connect` succeeded, the function returns `stale-selection` without `control.close()` or `control.dispose()`. The session is left open until its own deadline. Fix in a follow-up: release the control on that branch, as the `finally` at L153-156 does.
2. **Invariant not pinned by tests.** Retry safety depends on the relay always coding library-start `not-sent`. No test asserts this. An addition in `tests/node/pause-command-relay.test.ts` would catch a regression.
3. **Over-conservative mapping.** `sendCommand` returning `false` from a stale generation becomes `outcome-unknown`. This blocks a retry that would be safe. It is acceptable because the rule is "never retry an uncertain command", but it is a known false-unknown.

## Follow-up acceptance (after the grams wiring, not now)

Owned files for the follow-up are `apps/farm/app/utils/replay-live.ts` (finding 1 only) and the two test files below. The grams wiring owns the replay files until it lands, so none of this is applied here.

- `tests/unit/replay-session-retry.test.ts`: add a case where `selectionCurrent()` turns false after `connect` resolves, and assert `dispose` and `close` were called once and `issueControlCommand` was never called. Keep all four existing cases unchanged.
- `tests/node/pause-command-relay.test.ts` (exact file, by explicit path): add a case that a `start_library_print` result of `not-sent` or `rejected` always carries a `code`. Do not change existing assertions.
- Run only those two files by explicit path, plus `git diff --check`. Lint, typecheck and build belong to the gate.

## Limitations

- Static trace only. No test was run for this document, and no code changed.
- The Connector driver contract (`beforeSend` returning `false` must not be followed by a write) is assumed, not checked here.
- The admission and capability path was read, not traced in full. It sends only phases, never a command, so it does not affect the retry question.
