# Durable original-handoff gate for browser library replay

Design only. This document changes no code, mounts nothing, starts no service and runs no test suite. It names one bounded next implementation unit, its exact code ownership and its acceptance tests.

## Accepted corrected disposition

This section supersedes conflicting proposals below, which remain as historical analysis. The accepted exact7faf disposition settles D1-D5 within existing owner authority. The next unit remains unmounted; it requires no new owner decision or real-browser acceptance prerequisite.

`prepared` remains immutable. A version-2 handoff row adds immutable `handoff_sha256`, nullable write-once `originalTransportResult` (`outcome`, `recordedAt`), and sticky unknown-evidence tracking. Dedicated `prepareReplayHandoff` requires a pending original, checks all unresolved rows atomically, and returns a random opaque handle only after commit. Only its hash is persisted. Existing `persistReplayAttempt` remains idempotent correlation storage and never grants a handle or send admission. Exact context, attempt, handle and live context must match for result settlement; conflicts fail atomically.

Original unknown, recorded transport unknown, and pending without an original result remain held regardless of later history. Only an exact authorized inspection receipt releases an unknown hold. A first definitive original result can resolve its own pending row at `recordedAt` only without contradictory unknown evidence. Failed result persistence retains pending. Unresolved rows are never evicted or retargeted.

Within the account/browser/origin partition, key or identity-epoch divergence refuses access. Within the same logical printer (farm plus printer key), changed agent or assignment remains a mismatch and unresolved attempts exclude new handoffs. Different printers under the same principal coexist and recover independently. New-send exclusion belongs only to prepare; exact recovery loads and writes remain available. Identity epoch derives from account, key ID, browser thumbprint and origin, separately from volatile UI/request generations.

The optional client seam runs after signing/encoding and before `commandSent`. After commit it rechecks abort, current selection/session and capability/command expiry. The final handoff stays synchronous and settlement binds only to that command's first actual result. Recovery never invokes settlement. No UI or production caller is mounted, and no Connector registry or new library authority is added. Subsequent scoped integration must provide exact item/version identity and complete the qualified read/inspection release path before activation. The existing reasonless retry loop is not certified safe.

Qualification uses exact changed unit files and separate lint, typecheck and build gates. Real-browser durability and prohibited integration/e2e acceptance remain pending until the owner declares the whole project complete. This disposition adds no deployment or publication authorization.

## 1. Scope

The unit in section 9 makes the browser persist a `start_library_print` attempt as `pending` **before** the original transport handoff, and then record the **first original command result** as a single append-only transition bound to an opaque handoff identity created at that commit.

In scope: the browser attempt store, a new gate module, and the command client's handoff seam.

Out of scope, and deliberately not designed here:

- Any Connector, protocol, server or database change. No new server library authority and no operational key provisioning.
- The recovery read, the exact inspection receipt path and `ReplayAttemptRecovery.vue`. That component has no importer today and stays unmounted.
- Replacing the dialog's in-memory `replayOutcomeLocks`, the durable hold presentation in the dialog, and the audit correlation.
- The Connector-side authenticated item/version commitment described in [preclaim-library-replay-context.md](preclaim-library-replay-context.md). The `itemId` and `versionId` recorded by this unit are locally recorded correlation values from the authenticated session response. They are never an authority claim and never proof for the Connector.

## 2. Inspected source and caller trace

Reviewed revision `d09a15275c2c6f9b8327a477da021df465b46bac`.

| Layer                                                | Symbol                                                                                                                                                                                                                                                                                       | Current behaviour                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/farm/app/utils/webrtc/pause-command-client.ts` | `runPause` (L426-505)                                                                                                                                                                                                                                                                        | Generates `cmd_id` (L453), signs (L467-472), rechecks `aborted` (L473), reserves the command (L475-479), encodes the wire (L480), sets `commandSent = true` (L484, with its boundary comment at L481-483) and calls the transport synchronously (L492-496). A result frame settles the command with the frame's own outcome (L590). |
| same file                                            | `issueControlCommand` (L533-541)                                                                                                                                                                                                                                                             | Returns `reservedCommand`; `abort()` (L506-525) settles `commandSent ? 'outcome-unknown' : 'rejected'`.                                                                                                                                                                                                                             |
| same file                                            | options (L71-94)                                                                                                                                                                                                                                                                             | No handoff hook exists.                                                                                                                                                                                                                                                                                                             |
| `apps/farm/app/utils/webrtc/farm-pause-control.ts`   | `openFarmPauseControl`, `start` (L156), `createPauseCommandClient` (L167-192), `issueControlCommand` (L324-343)                                                                                                                                                                              | Returns `undefined` only before the client runs (state not ready, capability expired).                                                                                                                                                                                                                                              |
| `apps/farm/app/components/farm/useFarmControls.ts`   | `connectFiles` (L154-190)                                                                                                                                                                                                                                                                    | Builds the control for one farm row; also used by the pause path.                                                                                                                                                                                                                                                                   |
| `apps/farm/app/utils/replay-availability.ts`         | `replayWithFreshAvailability` (L45-84), `Connect` (L16-18)                                                                                                                                                                                                                                   | Waits for fresh availability, calls `sendLibraryReplay`, and codes a reasonless `not-sent` (L82-83).                                                                                                                                                                                                                                |
| `apps/farm/app/utils/replay-live.ts`                 | `sendLibraryReplay` (L117-175), `ReplaySend` (L94-102), `ReplayControl` (L105-114)                                                                                                                                                                                                           | Connects per attempt, maps `outcome ?? 'not-sent'`, treats an exception as `outcome-unknown` (L154-155) and retries only a reasonless `not-sent` up to three times (L161-172).                                                                                                                                                      |
| `apps/farm/app/composables/useReplayLive.ts`         | `send` (L51-97), `current()` (L68-80)                                                                                                                                                                                                                                                        | Passes `connect`, `args`, `current`, `versionId` and an audit `fetch`. It does not pass an item identity.                                                                                                                                                                                                                           |
| `apps/farm/app/utils/library-replay-audit.ts`        | `replayWithRequestedAudit` (L54-134)                                                                                                                                                                                                                                                         | Resolves the authoritative version before dispatch and runs the send once.                                                                                                                                                                                                                                                          |
| `apps/farm/app/utils/replay-view.ts`                 | `ReplaySource` (L9-21), `ReplayResult` (L63-69), `REFUSAL_TEXT` (L266-286), `replayOutcomeText` (L295-321)                                                                                                                                                                                   | `ReplaySource` carries `sha256` and `versionId` but no `itemId`. A known code renders its reason plus the standard not-sent sentence.                                                                                                                                                                                               |
| `apps/farm/app/components/library/ReplayDialog.vue`  | props (L30-39), `outcomeLockKey` (L78), `confirm` (L111-161)                                                                                                                                                                                                                                 | Calls `props.send(printer.key, args, current, versionId)` (L129-149), turns an exception into `outcome-unknown` (L150-151) and records an in-memory lock keyed by `itemId ?? sha256` (L155).                                                                                                                                        |
| `apps/farm/app/components/library/LibraryDetail.vue` | `replayItemId` (L89), `sendReplay` (L104-126), dialog (L533-551)                                                                                                                                                                                                                             | Supplies `versionId` from the captured version and passes `:item-id`.                                                                                                                                                                                                                                                               |
| `apps/farm/app/components/history/ReplayAction.vue`  | dialog (L58-66)                                                                                                                                                                                                                                                                              | Passes no `item-id`.                                                                                                                                                                                                                                                                                                                |
| `apps/farm/app/utils/library-replay.ts`              | `libraryReplaySource` (L57-71)                                                                                                                                                                                                                                                               | Builds the source from a `LibraryVersion`, which already carries `itemId` (`apps/farm/app/utils/library-view.ts` L22-39).                                                                                                                                                                                                           |
| `apps/farm/app/utils/replay-attempt-store.ts`        | `ReplayContext` (L11-23), `ReplayAttempt` (L24-41), `rowSchema` (L42-67), `samePartition` (L79-85), `resolvedAt` (L86-96), `transact` (L126-169), `persistReplayAttempt` (L171-200), `loadReplayAttempts` (L201-214), `recordReplayEvidence` (L215-243), `recordReplayInspection` (L245-260) | `originalOutcome` is caller-chosen at persist and has no update path. The guard refuses a write when an unresolved row exists in the partition with a different context (L150-159). No caller exists outside its tests.                                                                                                             |
| `apps/farm/app/utils/replay-recovery-controller.ts`  | `bindingKeys` (L123-132), `verified` (L160-185), `run` (L303-379)                                                                                                                                                                                                                            | Reads holds, refuses inspection unless the original outcome is unknown and the evidence is unknown and finished (L330-334). No caller exists outside its test.                                                                                                                                                                      |
| `packages/farm-protocol/src/pause-channel.ts`        | result frame (L89-96)                                                                                                                                                                                                                                                                        | The settled outcome is one of `rejected`, `not-sent`, `applied`, `outcome-unknown`. The client never synthesises `not-sent`; only a Connector frame can carry it.                                                                                                                                                                   |
| `packages/farm-protocol/src/replay-recovery.ts`      | `ReplayAttemptRef` (L19-33), `ReplayOutcomeEvidence` (L66-83), `ReplayInspectionReceipt` (L86-94), `digestReplayCommandWire` (L198-208)                                                                                                                                                      | The digest is taken from the signed wire and throws unless the decoded action is `start_library_print`.                                                                                                                                                                                                                             |
| `packages/farm-protocol/src/pause-capability.ts`     | `SignedPauseCapabilityV1` (L103-107)                                                                                                                                                                                                                                                         | Carries `account_id`, `key_id`, `browser_thumbprint`, `origin`, `farm_id`, `agent_id`, `assignment_id`, `printer_key`, `actions`, `issued_at` and `expires_at`.                                                                                                                                                                     |

Confirmed absences: no `beforeCommandHandoff` adapter, no importer of the store or the recovery controller outside tests, and no importer of `ReplayAttemptRecovery.vue`.

Related decisions this design must respect: [replay-attempt-recovery-design.md](replay-attempt-recovery-design.md) ("persist the identity before transport handoff"), [durable-replay-store-review.md](durable-replay-store-review.md) (the adapter does not exist; the review is not qualified for activation), [replay-store-correction-closure.md](replay-store-correction-closure.md) (the approved disposition: unresolved-only blocking inside the account/browser/origin partition, exact-context reads, receipt-only release, immutable original outcomes), [replay-recovery-writer-fence.md](replay-recovery-writer-fence.md) (the exact identity a recovery read must match), [replay-retry-certainty.md](replay-retry-certainty.md) (the synchronous handoff boundary, and the finding that a reasonless `not-sent` never follows a signed command).

## 3. First original command result versus later historical evidence

The ordering rule this unit must guarantee:

1. `pending` is the only value a new attempt may be persisted with. A row that says `pending` states only that the browser is about to hand a specific signed command to the transport. It asserts no result.
2. The **original result** is written once, by the flow that created the row, from the settled outcome of that one transport command. It is never derived from the journal, from a recovery read, from a receipt, or from any later attempt.
3. **Historical evidence** is a separate, later, read-only projection. `recordReplayEvidence` may write `evidence` on a `pending` row or on an already transitioned row. It must never read or write `prepared.originalOutcome`, `prepared.originalOutcomeAt` or `prepared.handoff_sha256`.
4. A row whose original result is `pending` or `outcome-unknown` stays unresolved. `resolvedAt` returns `null` for both before it consults evidence, so historical `applied` evidence cannot resolve it.
5. Only an exact committed inspection receipt releases such a row, and `rowSchema` already requires `evidence.outcome === 'outcome-unknown'` with a `finished_at` before a receipt is accepted. Historical `applied` evidence therefore admits no receipt, no release and no retry authority.
6. `replayOutcomeLocks` and `replayMaySend` stay in place for the dialog's own presentation. They are not an authority for transport admission; the durable guard is.

Points 4 and 5 already hold in the current store and controller. The unit must preserve them unchanged and pin them with a test that writes historical `applied` evidence onto a row whose original result is `outcome-unknown` and asserts that the row remains unresolved, that a receipt is refused, and that `recordOriginalResult` cannot be used to convert it.

The unit adds the missing half: today the original outcome is chosen by the caller before the handoff and can never be corrected. Committing `pending` and then recording the settled transport result is what makes the original result both truthful and immutable after its first value.

## 4. Append-only original transport result transition

### 4.1 The handoff identity

`persistReplayAttempt` mints the handoff secret inside the committing transaction and returns it exactly once:

- 32 random bytes from `crypto.getRandomValues`, encoded as base64url. It is opaque: not derived from `cmd_id`, arguments, file hash, context or any row field.
- Only `handoff_sha256 = sha256hex(secret)` is stored, inside `prepared`.
- `loadReplayAttempts` returns rows, and a row never contains the secret. A later session, a recovery read or a stale UI generation can read the row and still cannot present the secret.
- A persist that finds an existing row for that `cmd_id` cannot return a secret and therefore fails closed, before the retention prune runs. Today such a repeat is a silent no-op; the unit makes it a refusal, because a caller that cannot prove it created the row must not be able to transition it.

The secret is held only by the gate that created the row and is discarded after the single transition.

### 4.2 The transition

New store method, appended to the existing exact-context, exact-attempt writer family:

```
recordOriginalResult(context, attempt, handoff, outcome, now): Promise<void>
```

Rules:

- The row must exist for the exact `attempt` and the exact `context`, including the derived epoch. The existing `transact` snapshot re-parse of the caller's context still applies, so a mutated context aborts the write.
- `prepared.originalOutcome` must be `pending`. `prepared.originalOutcomeAt` must be `null`.
- `sha256hex(handoff)` must equal `prepared.handoff_sha256`.
- `outcome` is one of `not-sent`, `applied`, `outcome-unknown`. `pending` is not an accepted transition value.
- `time.parse(now)` is required.
- The write sets `prepared.originalOutcome` and `prepared.originalOutcomeAt` together and touches nothing else. Evidence and receipt are untouched, and no other row is read or written.
- Write-once: an identical repeat is a no-op; any different value fails. A wrong or missing secret fails. A transition on an already transitioned row with a different value fails.
- The transition never resolves a hold by itself. `outcome-unknown` keeps the row unresolved; `applied` and `not-sent` resolve it at `originalOutcomeAt`.

The transition writes `prepared.originalOutcome` rather than adding a second outcome field on purpose. `resolvedAt`, the controller's not-inspectable check and the receipt invariant all read that one field, so there is a single source of truth and the reviewed controller needs no change.

### 4.3 Mapping from the settled transport outcome

The gate maps the outcome it receives from `issueControlCommand`:

| Settled outcome         | Recorded original result | Why                                                                                                                                                                              |
| ----------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `applied`               | `applied`                | The Connector confirmed the start for this command.                                                                                                                              |
| `not-sent`              | `not-sent`               | A Connector result frame states that nothing was sent for this command.                                                                                                          |
| `rejected`              | `not-sent`               | Either the session aborted during the handoff hook, or the Connector refused the command. Both mean the print did not start, which is the existing dialog meaning of `rejected`. |
| `outcome-unknown`       | `outcome-unknown`        | The transport failed or timed out after the boundary; the hold must stand.                                                                                                       |
| missing or an exception | `outcome-unknown`        | Fail closed.                                                                                                                                                                     |

A `rejected` or `not-sent` result frame from the Connector is not the browser's own refusal. The browser's own refusals never create a row, so they never produce a transition.

## 5. Reload-safe identity epoch versus UI request generation

### 5.1 The epoch

`ReplayContext.epoch` is a durable browser identity label, derived and never stored as a counter:

```
epoch = 'v1-' + sha256hex(canonicalize({ account_id, key_id, browser_thumbprint, origin }))
```

Properties:

- Reload-safe: the same enrolled browser key, the same origin and the same account reproduce the byte-identical context, so a reload reads and blocks on the same rows. A persisted `pending` row is still enforced after a reload, through the store guard, without any load call.
- Identity-scoped: it changes when the account, the key, the browser key thumbprint or the origin changes. Those changes must keep blocking while an unresolved row exists.
- Deliberately excludes scope: farm, agent, assignment, printer, item, version and plate are not in the epoch. They stay bound in `ReplayAttemptRef` and `ReplayContext` itself. Putting scope in the epoch would make a scope change look like a new identity, which is the wrong signal for a hold.
- Length is 67 characters, inside the schema bound of 1 to 128.

### 5.2 What must never become the epoch

These are volatile UI or request generations. They change per render, per click, per session or per reconnect, so using any of them as the epoch would make a reload look like a new identity and silently lose or duplicate holds.

| Volatile generation                                     | Location                             |
| ------------------------------------------------------- | ------------------------------------ |
| Farm view epoch and the `current()` staleness predicate | `useReplayLive.ts` L68-80            |
| Re-admission `generation` counter                       | `farm-pause-control.ts` state        |
| Retry `attempt` counter                                 | `replay-live.ts` L117-175            |
| Audit snapshot `current()`                              | `library-replay-audit.ts` L54-134    |
| Dialog open reset, `selectedKey`, `plate`, `mapping`    | `ReplayDialog.vue` L80-161           |
| Detail reload counters                                  | `LibraryDetail.vue`                  |
| The controller's own `epoch` invalidation counter       | `replay-recovery-controller.ts` L153 |

The last row is a naming collision, not a shared concept. The controller's local `epoch` is a request generation for its own stale-read fence. It must never be written into `ReplayContext.epoch`, and the gate must never read it.

## 6. Storage failure refuses the handoff

### 6.1 The seam

New optional option on the command client, forwarded by `openFarmPauseControl` to every client it creates in `start()`:

```
beforeCommandHandoff?(attempt: { issued, signed, wire }): Promise<void>
```

Insertion point: immediately after `const wire = encodeCommandV2(signed)` (L480) and before `commandSent = true` (L481-484). A rejection returns `'rejected'` with `commandSent` still false, so `abort()` settles `rejected` and nothing reaches the transport.

Invariants this placement preserves:

- The handoff boundary stays synchronous. The hook awaits before the boundary; there is still no `await` between `commandSent = true` and the transport call.
- The hook runs only after admission, after `issued.actions.includes(action)`, after the expiry checks and after signing. Freshness is therefore the client's, not the gate's, and the gate must not re-derive it.
- The hook is invoked for every action when configured. The gate must therefore no-op unless the decoded wire action is `start_library_print`, so the pause path can never create a library attempt row.
- `cmd_id` and the wire digest exist only inside `runPause`, which is why the seam must be inside the client and not in the replay layer.

### 6.2 What a refusal means

- No row exists, so no hold is created and nothing is recorded.
- The gate records its own refusal reason and the replay layer returns a coded `not-sent`. A coded `not-sent` stops the retry loop, so a refusal can never be retried automatically.
- The replay layer must not let the client's `rejected` reach the operator unchanged for a local refusal, because `replayOutcomeText` presents `rejected` as a Connector refusal.
- A failure to record the original result must not throw into the send path. The row then stays `pending`, which keeps the hold and blocks the next attempt. That is the fail-closed direction.

### 6.3 Refusal codes

The gate defines three browser-local codes. None of them is a Connector code.

| Code                              | Cause                                                                                        | Required pt-BR reason text                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `replay-attempt-unavailable`      | Storage is unavailable, corrupt, or the transaction aborts.                                  | Could not record this attempt in this browser.                                                     |
| `replay-attempt-blocked`          | An unresolved attempt in the same principal partition refuses the new attempt.               | A previous attempt has no confirmed result in this browser; check the printer before trying again. |
| `replay-attempt-identity-missing` | `itemId` or `versionId` is not a UUID, or the requested scope does not match the capability. | The library version of this attempt could not be identified.                                       |

The reason entries must stay short, because `replayOutcomeText` already appends the standard sentence that the print did not start and nothing will be repeated automatically. The outcome box already switches to `role="alert"` for every non-applied result (`ReplayDialog.vue` L307-312), so no dialog template change is needed. The copy belongs to the caller unit in section 10, because no code can surface while the gate is unmounted.

## 7. Preserved invariants

**Multiple printer holds.** Holds are per exact attempt identity, and unresolved rows are never evicted. Each attempt keeps its own row, its own digest and its own resolution. Nothing in this unit may clear, collapse or shorten a hold because of another printer, another item or another attempt, and the 1000-row capacity still refuses rather than evicting. Consequence that must be stated plainly: with the approved partition-wide blocking and decision D2, at most one unresolved attempt can exist per account/browser/origin partition, so while one attempt is unresolved this browser cannot start a print on another printer. Without D2 the current guard still admits a second unresolved attempt in an identical context, which is the two-attempts-on-one-printer hole. Section 11, decision D3, is the only place that can change the per-printer behaviour.

**Exact principal and digest binding.** `rowSchema` already binds the context, minus the epoch, to the attempt by canonical comparison. The attempt's `command_wire_sha256` must be `digestReplayCommandWire(wire)` computed from the signed wire bytes the client is about to send, never from arguments or from the file hash, and `cmd_id` must come from the signed command. Every identity field must come from `issued`, not from the dialog's view of the farm. The gate must refuse when `issued.printer_key` or `issued.assignment_id` differs from the requested scope. `contextCommitment` should be defined as `sha256hex(canonicalize(context))` and verified once in `persistReplayAttempt`, so a wrong commitment fails closed instead of storing a decorative digest; load-time verification is impossible because row parsing is synchronous, and that limitation stays documented.

**Same browser and origin.** `origin` and `browser_thumbprint` come from the capability, the partition keeps foreign principals isolated, and the derived epoch keeps key rotation blocking. A recovery read stays in the original browser profile and origin, as the writer fence requires.

**Fresh capabilities.** The gate runs only at the client's handoff point, after admission and expiry checks, inside a session that `replayWithFreshAvailability` and `coversLibraryStart` already gated. The gate adds no freshness logic and must not weaken any of it. A re-admitted session creates a new client and must receive the same hook.

**No automatic retry or send.** The gate adds no retry. Every attempt that reaches signing persists its own row and its own handoff identity, so a retry is always a new durable attempt and never a resend of the same command. An `outcome-unknown` result keeps the hold, so the next user attempt is refused at persist and never reaches the transport. A refused handoff is coded, so the loop stops. The loop's existing condition still retries only a reasonless `not-sent`; the client never synthesises one, so that case requires a Connector frame, and each such retry is a separate row. The dialog adds no automatic repetition either: the confirm button stays disabled while a result exists (`ReplayDialog.vue` L334-340) and reopening resets the result, so a new attempt is always an explicit operator action.

## 8. Store contract changes

Additions to `ReplayAttempt` in `apps/farm/app/utils/replay-attempt-store.ts`:

- `originalOutcomeAt: time.nullable()`, with the invariant that it is `null` exactly when `originalOutcome === 'pending'`. Add it to `rowSchema`'s existing refinement.
- `handoff_sha256: digest`. `persistReplayAttempt` accepts an input without it and fills it from the minted secret.

Behaviour changes:

- `persistReplayAttempt` accepts only `originalOutcome: 'pending'`, refuses an existing row for the same `cmd_id`, returns `{ handoff }`, and additionally refuses when an unresolved row exists with the **same** context. The last rule closes a real hole: the current guard only blocks mismatched contexts, so two attempts for the same printer could otherwise both be admitted while one is unresolved. It must be scoped to persist only, so evidence, receipt, load and the new transition keep working on an unresolved row.
- The partition guard for mismatched contexts stays exactly as approved.
- `resolvedAt` becomes: receipt, then `null` for a `pending` or `outcome-unknown` original, then `null` when evidence says `outcome-unknown`, then `evidence.finished_at ?? originalOutcomeAt`. Without this, a terminal original result with no evidence stays unresolved forever, never prunes and permanently blocks the browser after one successful print.
- `recordOriginalResult` is added as in section 4.2.
- The guard refusal should throw a distinct exported error, for example `ReplayAttemptBlockedError`, while every other failure keeps the existing opaque rejection. `loadReplayAttempts` keeps mapping everything to `unavailable`.
- Recommended and separable: require `receipt.original_outcome === 'outcome-unknown'` and `prepared.originalOutcome` to be `pending` or `outcome-unknown` before a receipt is accepted, so a receipt cannot contradict a definitive original result.

Existing seeded fixtures stay valid because the schema still accepts all four original outcomes; only persist is restricted. Tests that need a terminal or unknown original should seed the row and then use the transition.

## 9. Next implementation unit

**Unit A1: durable original-handoff gate.** Four source files, one author, no caller or UI change, nothing mounted.

| File                                                 | Ownership and change                                                                                                                                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/farm/app/utils/replay-attempt-store.ts`        | Schema additions, pending-only persist, handoff mint and return, same-context unresolved refusal, distinct blocked error, `resolvedAt` extension, `recordOriginalResult`, context commitment verification at persist. |
| `apps/farm/app/utils/replay-attempt-gate.ts` (new)   | Epoch derivation, attempt and context construction from `issued` plus the wire digest, scope and identity checks, persist, settle mapping, refusal codes, one-unsettled-row rule, no-op for non-library actions.      |
| `apps/farm/app/utils/webrtc/pause-command-client.ts` | `beforeCommandHandoff` option and its single call site before the handoff boundary.                                                                                                                                   |
| `apps/farm/app/utils/webrtc/farm-pause-control.ts`   | Optional input field forwarded to every client created in `start()`.                                                                                                                                                  |

Acceptance tests, by exact path. Run only these files; lint, typecheck and build are separate gates and are not unit tests.

`tests/unit/replay-attempt-store.test.ts`

- Persist rejects any original outcome other than `pending`.
- Persist returns a distinct handoff secret per commit, stores only its digest, and rejects a second persist for the same `cmd_id`.
- Persist rejects a new attempt while an unresolved row exists with the same context, and accepts it once that row is resolved.
- `recordOriginalResult` transitions a `pending` row once for each accepted value, treats an identical repeat as a no-op, and rejects a different value, a wrong secret, a missing secret, a different context and a different attempt.
- Historical `applied` evidence on a row whose original result is `outcome-unknown` leaves it unresolved, refuses a receipt, and cannot be converted by `recordOriginalResult`.
- A terminal original result resolves the row at `originalOutcomeAt` and prunes ten minutes later.
- A context mutated during the transition aborts the write.
- A `contextCommitment` that does not match the captured context rejects.
- Existing fail-closed assertions for stale epochs and foreign partitions still hold.

`tests/unit/replay-attempt-store-liveness.test.ts`

- Pending and unknown originals stay unresolved through evidence writes; the existing receipt-only release assertions hold unchanged.
- A terminal original result resolves without evidence and prunes.
- The same-context unresolved refusal does not affect evidence, receipt, load or the transition on that row.

`tests/unit/replay-attempt-store-snapshot-boundaries.test.ts`

- The transition respects the existing snapshot boundary: a late context or attempt mutation during the write aborts it, and the row is unchanged.

`tests/unit/replay-attempt-gate.test.ts` (new)

- The epoch is identical across two gate instances for the same account, key, thumbprint and origin, differs when any of those four change, and does not change with printer, assignment, farm, item, version or any UI generation.
- The attempt is built from the issued capability and the signed wire digest, with `cmd_id` from the signed command and the exact `command_wire_sha256` of the wire bytes.
- A capability whose `printer_key` or `assignment_id` differs from the requested scope is refused.
- A non-UUID `itemId` or `versionId` is refused with `replay-attempt-identity-missing`.
- A store rejection is refused with `replay-attempt-unavailable`; a blocked partition is refused with `replay-attempt-blocked`; neither creates a row.
- A second handoff while a prepared row is unsettled is refused.
- `settle` records exactly one transition and maps `applied`, `rejected` and `outcome-unknown` as in section 4.3; `settle` with no prepared row does nothing.
- A store failure inside `settle` leaves the row `pending` and does not throw to the caller.
- A non-library wire action is a no-op.

`tests/node/pause-command-client.test.ts`

- A rejecting hook never calls the transport, leaves `commandSent` false, settles `rejected` and reports it through `onOutcome`.
- A resolving hook receives the exact wire and issued capability, runs after signing and before the transport call, and does not change result-frame settlement.
- The hook is not called for admission failure, an unadmitted action or a signing failure.
- Ordering is preserved: nothing awaits between `commandSent = true` and the transport call.

`tests/node/farm-pause-control.test.ts` only if its input construction must change for the new optional field; if it needs no edit, do not run it.

Not in this unit: any change to `ReplayDialog.vue`, `ReplayAction.vue`, `LibraryDetail.vue`, `library-replay.ts`, `replay-view.ts`, `replay-availability.ts`, `replay-live.ts`, `useReplayLive.ts`, `useFarmControls.ts` or the recovery controller, and any mount.

## 10. Following units

**Unit A2: caller plumbing, still unmounted.** `ReplaySend` gains an `itemId`; `ReplaySource` gains `itemId` and `libraryReplaySource` fills it from `LibraryVersion.itemId`; `ReplayDialog` passes both identities to `send`; `LibraryDetail.sendReplay` already captures `itemId` (L110) and only has to forward it; `Connect` and `sendLibraryReplay` carry the gate and map a refusal to a coded `not-sent`; `useFarmControls.connectFiles` forwards the hook; `REFUSAL_TEXT` gains the three reasons. This is what makes the history path able to supply a real item identity without inventing any server authority.

**Mount preconditions.** The gate must not be supplied by any production caller until all of the following hold:

1. A release path exists. An unresolved row has no expiry and no release without the recovery read and an exact inspection receipt, so a persisted `pending` row that outlives the tab would block this browser's replays permanently.
2. Decisions D1 to D4 in section 11 are settled.
3. The store's own activation blockers are closed, including a real-browser durability check; the controlled adapters do not prove it.

## 11. Decisions the owner must take

- **D1. Approve the single write-once original-result transition.** The approved disposition requires immutable original outcomes and the store review records that `originalOutcome` has no update path. This design keeps both by making `pending` the only persistable value and allowing exactly one transition from the flow that holds the handoff secret, with evidence and receipts never able to write it. It also adds `originalOutcomeAt` and lets a terminal original result resolve its own row.
- **D2. Approve the same-context unresolved refusal.** It is stricter than the approved mismatched-context blocking and closes the two-attempts-on-one-printer hole.
- **D3. Concurrent per-printer holds.** Keep partition-wide blocking, which with D2 yields at most one unresolved attempt per browser partition and refuses another printer while one is unresolved, or narrow the blocking predicate to identity divergence or same scope. Narrowing would change the assertions in `tests/unit/replay-attempt-store.test.ts` around L179-181 and `tests/unit/replay-attempt-store-liveness.test.ts` around L283-293, and needs a new disposition because the current one approved partition-wide blocking.
- **D4. History-path identity.** Require `itemId` from the existing `LibraryVersion.itemId` for the history path, or refuse durable preparation there. A file hash must never be substituted for identity.
- **D5. Mount precondition.** Accept that the gate stays unmounted until a release path exists.

## 12. Limitations

- Static review only. No code changed, so no unit test is meaningful for this commit, and lint, typecheck and build were not run because this checkout has no installed dependencies.
- Caller sets were established by exact-symbol search over `apps`, `packages` and `tests` together with symbol-index queries for caller lists. Index retrieval is not runtime proof.
- The store's controlled IndexedDB adapters do not establish real-browser durability, as the correction closure already records.
- The two findings recorded in [replay-retry-certainty.md](replay-retry-certainty.md) for `sendLibraryReplay` and the relay's reasonless library-start code invariant remain open. Neither is in scope here, and this unit must not silently change either.
- The Connector journal, the recovery transport and the exact item/version commitment remain separate prerequisites.

## 13. Evidence of this review

Read in full: the command client, farm pause control, `useFarmControls`, replay availability, replay live, `useReplayLive`, the library replay audit, replay view, replay outcome, the replay dialog, the history replay action, the library detail wiring, library replay and library view, the attempt store, the recovery controller, the replay recovery protocol module, the pause capability and control session binding schemas, the existing replay design and review documents, and the existing replay store, dialog, live, retry and controller tests. No service, container, simulator, browser or hardware was started, and no dependency was installed.
