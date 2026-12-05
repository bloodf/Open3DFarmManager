# Cross-family review — replay recovery reader and journal attempt completion fence

Reviewed head: `b6aa09f8`. Verdict: **PASS (contracts only)**, with three P3 observations and the
limitations named in [Limitations](#limitations).

This review covers only the two new dependency units and the direct real journal and protocol
interfaces they read. It does not certify the wider Connector runtime, the whole journal store,
the legacy role-attestation path, or any unit outside the list below. It does not replace the
separate operational-trust-configuration review, which remains unperformed.

## Scope

| Unit                             | Commit(s)  | Source                                                                                                            | Contract test                                   |
| -------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Replay recovery reader (new)     | `8eeef32a` | `packages/connector/src/control/replay-recovery-reader.ts`                                                        | `tests/node/replay-recovery-reader.test.ts`     |
| Journal attempt completion fence | `ce0fd8c2` | `packages/connector/src/control/attempt-writer-registry.ts`, `packages/connector/src/control/journal-lifetime.ts` | `tests/node/journal-attempt-completion.test.ts` |

Direct real journal and protocol interfaces read, none of them new in this series:

- `packages/connector/src/control/command-journal.ts` — `claimCommand`, `claimApiCommand`,
  `readOriginalBrowserProvenance`, `readCommandOutcome`.
- `packages/farm-protocol/src/replay-recovery.ts` — `ReplayAttemptRef`, `ReplayRecoveryRequest`,
  `ReplayRecoveryReply`, `ReplayOutcomeEvidence`.
- `packages/farm-protocol/src/canonical.ts` — `canonicalize`.

Adjacent surfaces changed by the same series and read for the cross-family contract, because the
recovery reader's authority fields and the challenge manager's admission check draw on the same
signalling authority shape:

- `packages/farm-protocol/src/expanded-inventory-negotiation.ts` (`95e5655d`).
- `apps/farm/server/storage/postgres-signalling-authorization.ts`,
  `apps/farm/server/utils/spool-read-authorization.ts` (`95e5655d`).
- `apps/farm/server/utils/inventory-service-challenge-manager.ts` (`95e5655d`, `905afbac`).

The change set under review is `d09a1527..b6aa09f8`: twelve files, one thousand forty-six inserted
lines and forty-one deleted lines. No source or test file was modified by this review.

## What was checked and what holds

### Exact original principal, browser, origin, context and raw digest

The reader binds a request to one exact original attempt, and every step of that binding is
value-based rather than nominal.

- **Principal and context.** `authorized()` compares the caller's current authority against the
  request's attempt over `account_id`, `key_id`, `farm_id`, `agent_id`, `assignment_id` and
  `printer_key` (`replay-recovery-reader.ts:63-74`). These are the same field names the journal
  cross-checks against the stored command row, so the comparison is against a server-owned
  principal, not against a browser selector.
- **Browser and origin.** `browser_thumbprint` and `origin` are in the same comparison set
  (`replay-recovery-reader.ts:66-67`), so the live session must present the _original_ browser
  key and origin, not merely a current one.
- **Raw digest.** The attempt carries `command_wire_sha256`, which the journal computes at claim
  time as `sha256(original.wire)` over the raw signed wire bytes
  (`command-journal.ts:1037`), not over reconstructed arguments. The reader compares the whole
  attempt by canonical form against the stored provenance
  (`replay-recovery-reader.ts:85`), so the digest is bound to the original bytes.
- **Stored provenance is the original.** `readOriginalBrowserProvenance` re-parses the stored
  blob, re-checks that `args_sha256` matches the canonicalised library arguments, and then
  compares eight attempt fields against the `pause_commands` and `control_command_actions` rows
  for the same `cmd_id` (`command-journal.ts:1640-1659`). A blob whose row does not agree is
  dropped.

### Fresh trusted capability

`currentAuthority()` is called at three separate checkpoints — before the provenance read, after
it, and after the outcome read (`replay-recovery-reader.ts:77`, `83`, `90`) — and it is the only
source of authority. The authority type is documented as caller-supplied and never decoded from
the request (`replay-recovery-reader.ts:14`), and the request frame carries no authority field of
any kind: `ReplayAttemptRef` holds assertions only, never a permission
(`replay-recovery.ts:18`). The contract test proves the re-read by returning a different
authority on the second call and asserting `unavailable`
(`tests/node/replay-recovery-reader.test.ts:268-276`).

### No foreign existence disclosure, no legacy or API provenance inference

Every denial, absence, storage failure and provenance failure returns the identical
`{ status: 'unavailable' }` result (`replay-recovery-reader.ts:54`, `104-106`). The reply echoes
only the caller's own request fields, so no outcome, row, timing or existence signal about
another attempt reaches the wire. The protocol states the same rule for the frame itself
(`replay-recovery.ts:114`).

Provenance is not inferred from any other path:

- **API envelopes.** `claimApiCommand` writes no `original_browser_provenance` row
  (`command-journal.ts:1070-1103`), so an API-originated command has no browser provenance and the
  reader returns `unavailable`. The contract test claims an API envelope and asserts the same
  `unavailable` result (`tests/node/replay-recovery-reader.test.ts:339-350`).
- **Legacy rows.** `original_browser_provenance` is written only for `start_library_print`
  claims that carry an original browser wire (`command-journal.ts:1012-1048`), and the reader's
  provenance lookup additionally requires the stored action to equal the attempt's literal
  `start_library_print` (`command-journal.ts:1648-1659`). A row from the legacy action schema
  cannot produce provenance. The contract test claims without an original browser input and
  asserts `unavailable` (`tests/node/replay-recovery-reader.test.ts:282-320`).
- **Unknown commands.** A missing command id yields no provenance and no outcome, and both map
  to `unavailable` rather than to a distinct answer
  (`tests/node/replay-recovery-reader.test.ts:351-355`).

### No library item or version authority ceiling

The signed library print carries content only: `LibraryPrintArgs` is
`{ sha256, plate?, ams_mapping? }` (`packages/farm-protocol/src/control-actions.ts:151-156`),
and the journal stores it under `library_context.kind: 'signed-content-only'` with a matching
`args_sha256` (`command-journal.ts:192-196`, `1039-1043`). There is no item identifier and no
version in the signed command, and the journal says so at the boundary
(`command-journal.ts:179`, `1619-1621`).

The reader therefore cannot widen an authority by item or version: it never reads
`library_context` at all, and its reply carries only the outcome, the claim time and the finish
time (`replay-recovery-reader.ts:98-103`). On the inventory side the authority ceiling is the
server-observed farm role plus the bound assignment set and the selected assignment
(`apps/farm/server/utils/spool-read-attestation-issuer.ts:118-134`), never a library item or
version.

### No send, no retry, no hold release

The reader calls only `readOriginalBrowserProvenance` and `readCommandOutcome`. It claims
nothing, signs nothing, sends nothing, retries nothing, and issues no inspection receipt — the
reply's `inspection` is always `null` (`replay-recovery-reader.ts:103`). The inspection frame
`control.recovery-inspect`, which the protocol reserves for owner and admin `clear_hold`
(`replay-recovery.ts:47-57`), is not handled by the reader at all.

### Completion proof waits for callbacks and for the async driver close

The fence derives quiescence from explicit state, never from an absent record.

- `settle` requires all three of: cleanup started, no retained work pending, and the close
  promise settled (`attempt-writer-registry.ts:61`). Only then does a writer become quiescent and
  mint its proof (`attempt-writer-registry.ts:73-79`).
- The close is the real driver close: `complete()` awaits `hooks.close()` before the registry
  records `closeSettled` (`journal-lifetime.ts:39-60`, `attempt-writer-registry.ts:194-204`). The
  completion promise resolves only after that promise settles _and_ after every retained child
  has drained (`journal-lifetime.ts:64-75`).
- Retained work is counted, not inferred: `retain` increments before the work starts and
  decrements in both the fulfilment and the rejection path
  (`attempt-writer-registry.ts:122-142`).
- The contract test proves the ordering directly: the driver close is resolved first and the
  completion is still unsettled while a retained child is outstanding, and it settles only after
  the child resolves (`tests/node/journal-attempt-completion.test.ts:50-60`). A second test
  proves the reverse order, that a delayed close still holds the proof back
  (`tests/node/journal-attempt-completion.test.ts:68-85`).
- No status or time absence is read as proof. Quiescence comes from the writer's own state
  machine; the journal's `readCommandOutcome` maps an absent row to `null`, and the reader maps
  that to `unavailable` rather than to `not-sent` (`replay-recovery-reader.ts:88-97`).

### Late retains and handoffs are refused

- A retain against a writer that is no longer active throws `writer sealed`
  (`attempt-writer-registry.ts:121`), and a handoff against a writer that is no longer active
  throws `handoff unavailable` (`attempt-writer-registry.ts:166`).
- The lifetime adds a second, earlier guard before delegating to the registry: a handoff for a
  writer that is not `active` is refused before the registry call
  (`journal-lifetime.ts:120-121`). This is also a behaviour change worth recording: the refusal
  happens outside the `try`, so a late handoff no longer poisons the journal lifetime, while a
  permit mismatch still does (`journal-lifetime.ts:122-127`).
- The contract test asserts both refusals after completion (`tests/node/journal-attempt-completion.test.ts:45-49`).

### Poison and failure never quiesce

Every failure path leaves the writer non-quiescent and the completion promise rejected.

- A retained child that fails sets the writer to `poisoned` with the failure recorded
  (`attempt-writer-registry.ts:135-141`); a failing close does the same
  (`attempt-writer-registry.ts:205-211`); a failing cancellation hook does the same
  (`attempt-writer-registry.ts:190-193`).
- `settle` rejects every waiter with the recorded failure when the writer is poisoned, and never
  mints a proof (`attempt-writer-registry.ts:63-67`).
- The lifetime additionally refuses a proof when the lifetime itself is poisoned, even if the
  writer drained cleanly (`journal-lifetime.ts:66-70`), and it poisons the lifetime when the
  completion fails (`journal-lifetime.ts:71-74`).
- The journal close is not called on any failure path: `close()` runs only inside the fulfilment
  branch after the quiescence check (`journal-lifetime.ts:151-160`).
- The contract tests assert the three shapes: a failed close with a pending callback rejects and
  leaves the journal open (`tests/node/journal-attempt-completion.test.ts:87-113`), a poisoned
  retained child produces no proof and leaves the lifetime poisoned
  (`tests/node/journal-attempt-completion.test.ts:115-128`), and the global drain keeps the
  journal open when a callback is still pending (`tests/node/journal-attempt-completion.test.ts:130-156`).
- One improvement over the previous code is worth recording: the previous drain swallowed a
  failing cancellation hook into a local variable and then reported the generic
  `Journal writer did not drain`, discarding the original error. The new close path awaits the
  driver close first and then rethrows the cancellation failure, so the original cause survives
  into the poisoned record (`journal-lifetime.ts:40-59`).

### An unrelated attempt stays independent

Completing one attempt does not close the journal, does not seal another writer, and does not
disturb an unrelated writer's permit. `complete()` is memoised per handle, so a second call
returns the same promise rather than re-revoking (`journal-lifetime.ts:36`, `111-113`), and the
global drain still requires every writer to be quiescent before the journal closes
(`journal-lifetime.ts:148-154`). The contract test covers exactly this: one attempt completes
while a second writer remains open and usable, and the journal closes only after the full drain
(`tests/node/journal-attempt-completion.test.ts:26-66`).

### The cross-family inventory follow-ups

These are the same-series changes that the two new units' authority fields depend on.

- **The previous P2 is closed.** The challenge manager's admission cross-check compared
  `browser_public_key` by reference, which failed closed for the natural wiring where the
  authority and the binding are parsed separately. It now compares that one object field by
  canonical form and excludes it from the identity comparison
  (`inventory-service-challenge-manager.ts:111-118`). `browser_public_key` is the only
  object-valued field in the authority shape
  (`apps/farm/server/services/signalling-coordinator.ts:43-58`), so the whole comparison is now
  value-based. A new contract test proves that independently parsed but identical keys are
  admitted, and that a differing `kty`, `crv`, `x` or `y` is refused before admission
  (`tests/unit/inventory-service-challenge-jwk-value.test.ts:167-205`).
- **The selector's agent binding moved earlier, without weakening.** The selected assignment is
  now rejected before any database work when its agent differs from the scope's agent
  (`postgres-signalling-authorization.ts:237-239`), and the agent term was dropped from the
  membership lookup (`postgres-signalling-authorization.ts:267-271`). This is equivalent: the
  assignment query is filtered by the scope's farm and agent and each returned row is
  re-checked against the scope (`postgres-signalling-authorization.ts:437-445`), so every
  candidate row already carries the scope's agent. The refusal reason is the same
  `{ ok: false, reason: 'denied' }` in both orders, so no existence signal is introduced.
- **The complete bound set is returned.** `observeInventoryIssuance` now returns the full
  admitted assignment set in the authoritative read order
  (`postgres-signalling-authorization.ts:277`), with the contract test asserting both the set
  and the recomputed digest, and asserting that a selector with the right assignment id but the
  wrong printer key is refused
  (`tests/unit/inventory-server-observation.test.ts:239-271`).
- **The request frame now carries bounded selectors.** `browser.inventory-request` requires an
  `assignment_id` and a `printer_key` (`expanded-inventory-negotiation.ts:124-130`), with the
  printer key constrained to the same contract the server uses
  (`packages/farm-protocol/src/rtc-assignment-set.ts:13-21`). The contract test asserts that
  either selector missing, a non-uuid assignment id, an empty, over-long or NUL-bearing printer
  key, an extra field and a duplicated JSON key are all refused
  (`tests/node/inventory-signalling-negotiation.test.ts:215-243`).

## Observations

These are documented design differences and scope notes, not defects.

1. **The inventory request selectors are protocol-declarative only.** The server decodes the
   negotiated client frame (`apps/farm/server/services/signalling-runtime.ts:899`), but the only
   consumer, `#receiveExpandedInventory`, latches a refusal and grants nothing; it never reads
   `assignment_id` or `printer_key` (`apps/farm/server/services/signalling-runtime.ts:856-891`).
   The binding is therefore enforced in the schema and not yet in a server decision. This is
   consistent with the unit's inactive status and it is not a weakening, because the carrier
   path refuses every recognised carrier. It should not be read as a live authorisation binding.
   No browser in this repository produces the frame, so making the two selectors required breaks
   no live wire.

2. **The reader answers only the read frame.** `control.recovery-inspect` returns `null` rather
   than an `unavailable` result (`replay-recovery-reader.ts:40`), because the reply builder can
   only produce a read result. That is the correct fail-closed posture — the reader issues no
   inspection receipt and releases no hold — but a future transport must treat `null` as "this
   unit did not answer", not as "the peer answered that nothing exists".

3. **A pre-existing dead module-level set in an edited file.**
   `packages/connector/src/control/journal-lifetime.ts:11` declares `retained`, adds every
   lifetime to it (`journal-lifetime.ts:169`) and deletes on a successful drain
   (`journal-lifetime.ts:159`), but never reads it. It therefore pins each lifetime object for
   the process lifetime unless a drain completes. This is identical at the base commit
   `d09a1527` and is **not** introduced by this series; it is recorded because this change edits
   the file and adds a second route by which a lifetime can be created and left open.

4. **The completion fence has no timeout and no stall report.** A driver close that never
   resolves leaves `completeAttempt` pending forever, because quiescence is never inferred from
   elapsed time (`attempt-writer-registry.ts:61`). This matches the stated contract that a
   stalled drain retains ownership rather than unlocking, and it is why the fence cannot be
   read as a liveness certificate.

## Inactive status

Both new units are inactive, and no carrier is mounted:

- `readReplayRecovery` is called only by `tests/node/replay-recovery-reader.test.ts`. No route,
  socket handler or Connector module calls it.
- `completeAttempt` and `waitForDrain` are called only by
  `tests/node/journal-attempt-completion.test.ts`. `createJournalLifetime` and
  `createAttemptWriterRegistry` are reached in production only through `openGuardedJournal`,
  which is called only by `tests/node/guarded-journal-lifetime.test.ts`.
- `openGuardedJournal` itself is not adopted by the runtime, and the guarded journal is documented
  as not yet qualified for recovery activation
  (`packages/connector/src/control/command-journal.ts:1582-1590`).
- The inventory surfaces read for the cross-family contract are equally unmounted:
  `observeInventoryIssuance` is called only by
  `apps/farm/server/utils/spool-read-attestation-issuer.ts`, which has no production caller, and
  by its contract test.

Nothing in this change set grants an authority, releases a hold, commands a printer or certifies
a store or a runtime.

## Limitations

- Scope is the two units above and the interfaces listed in [Scope](#scope). The wider Connector
  runtime, the whole journal store, the older role-attestation path and the guarded-journal
  adoption were read only far enough to confirm the in-scope contracts and their real producers
  and consumers; they are not certified here.
- The exact changed test files and the exact existing test files that cover the changed sources
  were run at this head; see [Execution evidence](#execution-evidence). No whole-suite, browser,
  hardware, integration, Postgres, security, journey or acceptance run was performed. Those
  remain held.
- `npm run typecheck` and a scoped Prettier check over the twelve changed files passed. No build
  was run; the native gate owns it.
- Graph retrieval was not used: each unit was read directly in bounded ranges, which was
  sufficient. No index was written or copied.

## Execution evidence

Only exact changed test files and the exact existing test files that import a changed source were
run. Every runner reported only the files named.

| Command                                                              | Files | Result                                           |
| -------------------------------------------------------------------- | ----- | ------------------------------------------------ |
| `node --test` on the three changed node test files                   | 3     | 19 passed, 0 failed                              |
| `npx vitest run` on the two changed unit test files                  | 2     | 58 passed, 0 failed                              |
| `node --test` on the unchanged files covering the changed sources    | 3     | 12 passed, 1 file failed for an unrelated reason |
| `npx vitest run` on the unchanged files covering the changed sources | 5     | 90 passed, 0 failed                              |

The one failing file is `tests/node/authority-transient.test.ts`. It fails while loading
`packages/shared/src/orca-organizer/organizer-params.ts`, which uses a TypeScript parameter
property that Node's strip-only TypeScript mode does not support
(`SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]`). Neither that module nor that test file is
touched by this change set, so the failure is pre-existing and unrelated to the reviewed units.

## Method

Each in-scope source file was read in full, together with the real journal and protocol
interfaces it reads (`command-journal.ts`, `replay-recovery.ts`, `canonical.ts`) and the two
adjacent consumers needed for the cross-family contract
(`apps/farm/server/utils/spool-read-attestation-issuer.ts`,
`apps/farm/server/services/signalling-runtime.ts`). The changed contract tests were read in full
and treated as the literal contract, then executed by explicit path. The maximum canonical size
of a recovery request and of its two reply shapes was measured against the wire bound to confirm
that the reply's size refinement cannot fail. No source or test file was modified.
