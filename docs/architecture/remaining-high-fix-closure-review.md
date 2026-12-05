# Remaining HIGH fix closure review

Read-only closure check of the accepted HIGH findings for the Anycubic resin, HALOT and inventory browser-grant units,
plus a check of whether the shared dispatcher close fix resolves the KobraLink F0 and Phrozen F1 HIGH findings. Each
finding is traced through current source and the exact changed tests and marked **closed** or **open**. Nothing is
marked closed on a blanket basis, and no hardware, drain or manufacturer qualification is claimed.

- **Checkout:** `orq/tpjl65/review-remaining-high-delivery-closure-a1`, head `63dfbe25`, clean at start.
- **Fix commits checked** (all ancestors of head):
  - `f2aa2dad` _fix(connector): settle resin publish callbacks on transport close_ (resin F2)
  - `8462b81c` _fix(connector): require a distinct transition to confirm HALOT cancel_ (HALOT F1)
  - `75f77e1e` _fix(inventory): authenticate Connector read mount_ (inventory F1, F2)
  - `3ad6e607` _fix(connector): settle dispatch after driver close failure_ (shared dispatcher close path)
- **Original reviews:** [anycubic-resin-guarded-lifecycle-review.md](anycubic-resin-guarded-lifecycle-review.md),
  [halot-guarded-lifecycle-review.md](halot-guarded-lifecycle-review.md),
  [inventory-browser-grant-boundary-review.md](inventory-browser-grant-boundary-review.md),
  [kobralink-guarded-lifecycle-review.md](kobralink-guarded-lifecycle-review.md),
  [phrozen-guarded-lifecycle-review.md](phrozen-guarded-lifecycle-review.md). Their findings, severities and evidence
  are not changed by this document.
- **Reviewer family:** Claude Opus 5.5. Git does not record which agent family authored the fix commits, so independence
  from the fix authors is asserted from task routing, not proven from history.
- **Not run:** no test file was executed (see §4). Every behavioural statement about tests below is from reading the
  test source at head.

## 1. Verdict summary

| Unit      | Finding                                                          | Original severity | Verdict at `63dfbe25`                                                       |
| --------- | ---------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------- |
| Resin     | F2 — publish callback deferred to `drain` hangs close            | High              | **Closed** in source                                                        |
| HALOT     | F1 — cancel confirmed with no observable transition              | High (latent)     | **Closed** in source; one qualification precondition                        |
| Inventory | F1 — Connector never answers the service challenge               | High              | **Closed** in source                                                        |
| Inventory | F2 — dispatcher mount can never authenticate an observation      | High              | **Closed** in source                                                        |
| KobraLink | F0 — abort during body read makes close reject, wedging the slot | High              | **Closed** — owned abort cancellation is distinguished from cleanup failure |
| Phrozen   | F1 — failed prepare becomes a failed close                       | High (latent)     | **Open** — `3ad6e607` changes the symptom only                              |

Two HIGH findings remain open. Both need a driver-side change; the shared dispatcher fix cannot close them because it
deliberately retains the assignment slot after any close failure.

## 2. Closed findings

### Resin F2 — closed

Original cause: a QoS 0 publish callback deferred by mqtt 5.17.0 to `stream.once('drain')` is never called after a
forced `end()` destroys the stream, so the session's `pending` count never reaches zero and `session.close()`, the
registry drain and the dispatcher result hang.

Fix in current source:

- `packages/connector/src/anycubic-resin/session.ts:104` keeps every publish in a `publishes` set with a `detach` that
  removes the `drain` listener from the captured stream and a `finish` that settles the tracked callback.
- `session.ts:219-223`: on close, every retained publish is detached first, and its finisher runs only after
  `transportClosed`, i.e. after the real socket close. The close promise is resolved from that `drained` chain, and an
  mqtt end error still rejects close.
- `session.ts:601`: a STOP that was prepared but never sent now resolves `refused` instead of `uncertain`.

No timeout, missing callback or forced exit supplies proof; the callback is released only after the transport
actually closed, which is the option the original review identified as the one that removes the hang in both the
registry and dispatcher compositions.

Changed test evidence in `tests/node/anycubic-resin-prepared-send.test.ts`:

- `:222` _acknowledged STOP cancels a delayed callback after actual close_ — the former assertion that a held callback
  keeps the drain pending was changed to `drained === true` and `quiescent`. The original review recorded this
  assertion change as an owner decision; the resolution note in the original review states the owner authorized it.
- `:468-518` _actual resin QoS0 drain cancellation waits for stream close_ — runs the real session over a controlled
  Duplex, asserts the `drain` listener is removed, that settlement waits for the delayed stream close, and that an
  end error still rejects close.
- `:520+` _controlled resin close preserves sent unknown / unsent refusal without retry_ — asserts `uncertain` versus
  `refused` and exactly one or zero STOP frames.

Still open and outside this closure: resin F1 and F3 (medium), F4–F8, and activation gaps A1/A2.

### HALOT F1 — closed, with one qualification precondition

Original cause: `PRINT_STOP` is both a legal starting state and a legal confirming state for cancel, and
`acknowledge()` never compared the confirming observation with the state read before the frame, so a cancel from
`PRINT_STOP` could confirm itself and publish `printState: 'cancelled'`.

Fix in current source (`packages/connector/src/halot/control-driver.ts`):

- Legacy send captures `beforeSend = { wire, filename }` from the preflight read at `:256` and passes it to the shared
  `acknowledge` at `:269`.
- Guarded send captures the same observation inside the synchronous `send()` closure at `:367`, immediately before the
  frame; `waitForAcknowledgement` refuses when no send happened (`:372-373`).
- The one shared `acknowledge` (`:272`) now breaks only when the state is reached **and**
  `wire !== before.wire || filename !== before.filename` (`:287`). Legacy and guarded callers cannot diverge.

Changed test evidence in `tests/node/halot-prepared-send.test.ts`:

- `:405` guarded cancel from an already-present `PRINT_STOP` rejects `uncertain`, one `PRINT_STOP` write, no
  `cancelled`.
- `:426` a distinct transition out of `PRINT_STOP` confirms.
- `:467` legacy cancel cannot claim `cancelled` without a distinct transition.
- `:446` a lost job name under an unchanged `PRINT_STOP` status confirms.

Qualification precondition, not a defect: the fix is wider than the original proposal (`wire !== wireBeforeSend`). It
also accepts a job name that disappears while the status word stays the same (`:446`). Whether a HALOT model clears the
job name on stop, and only on stop, is not established by any repository reference. HALOT writes remain unreachable
(`HALOT_QUALIFIED_WRITES` is the frozen empty list, `packages/connector/src/halot/qualification.ts:21-22`), so this must
be verified by the qualification run that adds a cancel pair, not assumed. HALOT F2 (medium: no model gate on
`cancelReached`, no `cancelFrom`) is unchanged and still open.

### Inventory F1 — closed

Original cause: the Connector control adapter treated `connector.inventory-service-challenge` like any non-support
control, cleared `inventorySupportedTransport`, and nothing called the responder or sent a proof.

Fix in current source:

- `packages/connector/src/webrtc/inventory-mount.ts:70-87` handles the challenge explicitly: once per mount, after
  admission, it calls `responder.respond(control.wire)` and the purpose key source, retains the record handle and sends
  `connector.inventory-service-proof`. Support is withdrawn only on `rtc.inventory-unavailable` (`:65-68`).
- `packages/connector/src/webrtc/signalling-client-channel.ts:164-170` now awaits the adapter and hands it a bound
  sender that accepts only `connector.inventory-service-proof`.
- `packages/connector/src/cloud/authenticated-signalling-client.ts` mounts the peer channel only on
  `connector.inventory-role-observation` and closes it only on `rtc.inventory-unavailable`.
- `packages/connector/src/runtime/agent.ts:996-1031` creates one mount per signalling session and passes both the
  adapter and the mount; `:1165` admits it from the verified admission.

### Inventory F2 — closed

Original cause: `localCurrent: () => null` meant `authenticateExpandedInventoryObservation` could never succeed.

Fix in current source: `inventory-mount.ts:89-160` builds the local state from the responder's retained, re-checked
pending record (`packages/connector/src/webrtc/inventory-service-responder.ts:327-331`) and the current purpose key
lease, with a single-use `consumeChallenge` (`inventory-mount.ts:140-146`), and calls the unchanged authenticator at
`:151`. The authenticator was not relaxed. `mount.open` (`:174`) creates the dispatcher only for the exact attestation
wire that authenticated, and only once. The server side delivers `connector.inventory-role-observation` from
`apps/farm/server/services/signalling-coordinator.ts:625`.

Deviation, recorded rather than smoothed over: the original review proposed delivering a server-signed challenge record
over the socket; the fix instead reconstructs the challenge from the Connector's own verified pending record. The
attestation is still authenticated against that record, so no authority is added.

Changed test evidence: `tests/node/inventory-server-carrier.test.ts:1307` _authenticated Connector mounts only its
signed observation and reads the exact second assignment_. The same commit also scopes dispatcher service lookups to
the authenticated claims (`packages/connector/src/webrtc/inventory-read-dispatcher.ts`), which addresses the original
medium F3; that is noted, not certified here.

Not re-reviewed: `75f77e1e` also lets an API-capable Connector negotiate the expanded inventory protocol when an
inventory mount is supplied (`authenticated-signalling-client.ts`, `connectorSocket`). That protocol change is outside
the two HIGH findings and was not reviewed by this closure.

## 3. Open findings

### Shared dispatcher fix `3ad6e607` — what it does

`packages/connector/src/control/pause-dispatcher.ts:974-982`: `closeDriverAttempt` no longer waits forever. It records
`closeFailed` and the cleanup failure, poisons a guard if one exists, and rethrows. The caller at `:1494-1506` turns
that into a terminal `outcome-unknown` / `rpc-unknown` result. The slot is released only when `!closeFailed`
(`:1545-1548`), the close barrier is rejected (`:1551-1552`), and `settled` rejects with the close error (`:453-456`).

The retained slot is intentional and pinned by `tests/node/pause-dispatcher.test.ts:1913` _legacy close failure
terminates unknown and retains its assignment slot_, which expects the next dispatch to be rejected `busy` (`:1926-1929`)
and `settled` to reject. Any later command for that assignment is refused `busy` at `pause-dispatcher.ts:635-636` until
the process restarts.

### KobraLink F0 — closed

The request client now snapshots its own request signal before starting `reader.cancel()` or untouched
`body.cancel()`. A rejection is expected only when that signal was already aborted and the rejection is
identical to its abort reason. An unrelated error, including an arbitrary `AbortError`, remains sticky;
a later abort cannot retroactively excuse a cleanup failure.

`drainRequests()` still awaits the real request operation and every body cleanup promise. The driver's
`closeAttempt()` still joins transport close and retained children. No result, effect, retry, or legacy
control semantics changed.

`tests/node/kobralink-guarded-send.test.ts` reproduces abort during active body reading and an errored late
response. Both failed before the fix with the owned `AbortError`. The cases now prove successful close,
no late write, journal ownership while transport or a retained writer callback remains pending, then a
real guarded pause send after reopening the same journal. An unrelated body error after abort and the
existing non-aborted body/transport failures still poison cleanup and retain ownership. Existing legacy
sequential home assertions remain intact.

### Phrozen F1 — open (latent)

What `3ad6e607` changed: no hang. The dispatcher claims the receipt (`pause-dispatcher.ts:1210`) before
`driver.prepare` (`:1248`), so a rejected prepare still reaches `closeDriverAttempt` (`:1497`), and the ready-hold
probe path does the same (`:1019-1049`).

What remains: `packages/connector/src/phrozen/control-driver.ts:273-279` is unchanged — `close()` still begins with
`await opening`, which rethrows a rejected `prepare()`. A routine preparation failure (printer offline, discovery or
status timeout, identity mismatch) is therefore still treated as a failed transport close. After `3ad6e607` that
means:

- the command is terminated `outcome-unknown` / `rpc-unknown`, although nothing was sent (it would otherwise be
  `not-sent`);
- the assignment slot is retained and later commands are rejected `busy` until restart;
- under a guard, the journal is poisoned.

It is still latent: `PHROZEN_QUALIFIED_WRITES` is the frozen empty list
(`packages/connector/src/phrozen/qualification.ts:14-15`), so no Phrozen write is reachable in production. It becomes
enabled with the first qualified pair.

Required fix (driver side, as originally proposed): `await opening?.catch(() => {})` at `control-driver.ts:275`, so
only `adapter?.close()` can make close reject.

## 4. Checks and limitations

- **Tests not executed.** This worktree has no `node_modules`, and host capacity at the check was 11 GiB available
  memory with load average about 19 on 20 CPUs, below the threshold for admitting an install plus build. The changed
  test files cited above (`tests/node/anycubic-resin-prepared-send.test.ts`, `tests/node/halot-prepared-send.test.ts`,
  `tests/node/inventory-server-carrier.test.ts`, `tests/node/pause-dispatcher.test.ts`) were read, not run. No green
  run is claimed for any of them.
- **Lint** ran on this unit's changed Markdown files only, with the repository-pinned Prettier 3.10.1. Typecheck and
  build were not run: this unit changes Markdown only, and those gates need the install that capacity did not admit.
- **Navigation:** bounded `git grep`, `git show` and exact file ranges. No code graph index was built.
- No hardware, simulator, service, browser, integration, security or e2e run. No activation, no physical send, no
  retry. No drain proof or manufacturer qualification is claimed for any family.

### KobraLink F0 follow-up validation

The follow-up runs only the changed `tests/node/kobralink-guarded-send.test.ts` by explicit path. Repository
lint, typecheck, and build are separate gates. Hardware, integration, security, browser, journey, and e2e
acceptance remain deferred under the project completion rule. Bounded Gortex navigation was attempted;
the query did not provide usable navigation, so work used bounded text searches without indexing.

## 5. Phrozen F1 follow-up

The follow-up fix waits for opening to settle without treating its already reported failure as a close failure. It still awaits adapter close and preserves adapter-close and retained writer/drain failures. The changed `tests/node/phrozen-prepared-send.test.ts` covers a rejected identity check followed by a successful close and a later successful preparation, alongside the existing transport-close and retained-drain failure cases. The qualification list remains empty and no manufacturer qualification or activation is claimed. The Phrozen verdict above describes the earlier reviewed commit; the KobraLink F0 follow-up closure is recorded above.
