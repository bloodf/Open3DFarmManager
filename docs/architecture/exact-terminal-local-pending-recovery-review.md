# Cross-family review — exact terminal local pending recovery (owner U1)

Reviewed head: `1bdf9d18` (`orq/tpjl65/integration`), reviewed unit commit `3fd2e126`
(`fix: keep unverified pending recovery unavailable`), parent `ca681515`.

Verdict: **bounded PASS for the new unit as a refusal**, with two high-severity findings that are
latent because the composition is unmounted (F1 decision gap, F2 chain dead end), two
medium-severity findings (F3 seam rationale, F4 missing store representation), and three
low-severity findings (F5, F6, F7). The unit does not fake proof, does not resolve any pending
attempt, does not send or retry, and does not release any hold. It does **not** deliver the owner U1
behaviour; that requires an owner or coordinator decision recorded in the plan.

This review covers only the new `resolvePending` unit and the actual controller, transport and store
chain it composes with. It does not re-review the journal registry, the recovery reader, the
inspection fence or the earlier snapshot fixes, which have their own family reviews. It does not
replace the pending broader periodic review. It certifies no hardware, no physical printer
completion, no remote completion and no production activation.

## Scope

Reviewed files at `3fd2e126`:

- `apps/farm/app/utils/replay-recovery-controller.ts` (+13 lines, `resolvePending` only)
- `docs/architecture/replay-attempt-recovery-design.md` (+26 lines, new closing section)
- `tests/unit/replay-recovery-controller.test.ts` (+82 lines, one added `it.each` block, no existing
  assertion changed or removed)

Chain inspected for this review, unchanged by the unit:

- `apps/farm/app/utils/webrtc/replay-recovery-transport.ts`
- `apps/farm/app/utils/webrtc/pause-control-peer.ts` (`recovery-v1` accept branch, `recoveryTransport()`)
- `apps/farm/app/utils/replay-attempt-store.ts`
- `packages/farm-protocol/src/replay-recovery.ts`
- `packages/connector/src/control/replay-recovery-reader.ts`
- `packages/connector/src/control/replay-recovery-inspection.ts`
- `packages/connector/src/webrtc/replay-recovery-responder.ts`
- `packages/connector/src/control/command-journal.ts` (`readCommandOutcome`,
  `readOriginalBrowserProvenance`, `recordReplayInspection`)

## Method and evidence

- `git diff --check 3fd2e126^ 3fd2e126` — clean, exit 0.
- Exact changed unit test file only: `npx vitest run tests/unit/replay-recovery-controller.test.ts`
  — 1 file, 15 tests, all passed. No directory, suite, related, name-only or unchanged-contract run.
- Two independent scratch reproductions, written only under the task temp directory and never in the
  repository, executed with a scratch Vitest config whose root is that directory. Both compose the
  real store, the real controller and the real `createRecoveryChannelTransport`, with the same
  controlled IndexedDB boundary and a stub `RTCDataChannel` that the repository's own test file uses.
- No product or test file was edited. No browser, e2e, Postgres, Go or RTSP suite was run.
- Lint, typecheck and build were not re-run here; the unit's own gate recorded `lint=0`,
  `typecheck=0`, `build=0`, `vitest=0` at `3fd2e126`.

## What the unit gets right

Verified by inspection and by the reproductions:

- **No fake proof.** `resolvePending` returns `{ status: 'unavailable' }` for the only admitted
  trigger, and `{ status: 'refused' }` for a disposed controller
  ([replay-recovery-controller.ts:381](../../apps/farm/app/utils/replay-recovery-controller.ts:381)).
  It never touches the store, the transport or the request counter.
- **No send, retry or resend.** Reproduction 1 observed `sent === []` and `requestsSent === 0` after
  a forged terminal reply was injected into the channel. The controller imports no send path;
  `sendLibraryReplay` is reached only from `replay-availability.ts`, which recovery does not import.
- **No hold release.** `holdReleased` reflects only an already committed authorized receipt
  (`committedRelease`, [replay-recovery-controller.ts:212](../../apps/farm/app/utils/replay-recovery-controller.ts:212)).
  Connector inspection is scoped to one `cmd_id` with a normalized unknown row, a drained guarded
  proof, owner or admin role, `clear_hold`, and a full binding match
  ([command-journal.ts:1818](../../packages/connector/src/control/command-journal.ts:1818)).
  The broad `clearUncertainHolds` is not called anywhere in the recovery chain.
- **No rewriting of the first transport result.** In reproduction 1 the row kept
  `prepared.originalOutcome: 'pending'` and `originalTransportResult: null` after a terminal
  evidence write. `recordOriginalTransportResult` is write-once, idempotent for an identical value
  and refuses a different one, gated by the handoff handle hash
  ([replay-attempt-store.ts:307](../../apps/farm/app/utils/replay-attempt-store.ts:307)).
- **No stale-history authorization.** `verified()` re-reads `currentControl()` and re-checks the
  validity window, role, action, negotiated transport, transport id and all eight binding fields
  against both the stored attempt and the controller context, at send time and again at response
  time; `identityOf` must be unchanged between the two
  ([replay-recovery-controller.ts:160](../../apps/farm/app/utils/replay-recovery-controller.ts:160)).
  Nothing stored is ever used as authority.
- **Unknown still requires inspection.** A read that returns `outcome-unknown` leaves the exact
  authorized inspection available; reproduction 1's control case sent the inspection request.
  Terminal evidence never releases a pending or recorded-unknown row; the store's own test
  `historical applied cannot release pending or a recorded unknown, even after retention` covers it.
- **Same command, account, browser, origin and digest.** The request attempt is the stored attempt;
  the reply attempt must equal it
  ([replay-recovery.ts:180](../../packages/farm-protocol/src/replay-recovery.ts:180));
  the Connector compares the canonical original browser provenance, including
  `command_wire_sha256`, against the requested attempt and re-checks current authority before and
  after each journal read
  ([replay-recovery-reader.ts:56](../../packages/connector/src/control/replay-recovery-reader.ts:56)).
- **Existing test coverage was not weakened.** The unit's test diff is additive only.

## Findings

### F1 — High (decision gap, not a code defect): owner U1 is not delivered

Source: [replay-recovery-controller.ts:381](../../apps/farm/app/utils/replay-recovery-controller.ts:381),
[replay-attempt-store.ts:135](../../apps/farm/app/utils/replay-attempt-store.ts:135).

`resolvePending` is unconditionally `unavailable`, so no local pending attempt can ever be resolved.
`resolvedAt` returns `null` for a pending row whose `originalTransportResult` is `null`, so such a
row blocks its printer partition in `prepareReplayHandoff` and blocks mismatched contexts in
`transact`, with no expiry: rows are only pruned when `resolvedAt !== null`.

Reproduction: reproduction 1, step 5 — `resolvePending(id, 'user-read')` resolves to
`{ status: 'unavailable' }` while the row is still blocking, and `prepareReplayHandoff` for a second
command on the same printer rejects with `blocked`.

The order permits exactly this outcome ("report precise seam and keep unavailable, never fake
proof"), so this is not a deviation. It is reported because the owner decision U1 is recorded as
approved and is not implemented, and because F2 shows the blocked state can become permanent through
another path. Resolution needs a plan decision: accept the seam and keep pending attempts blocked,
or authorize the provenance work in F3 and F4.

Limitations: the composition is unmounted, so no user is blocked today. Severity is about the
recorded decision, not about live behaviour.

### F2 — High (latent): a terminal read wedges a local pending attempt permanently

Source: [replay-recovery-controller.ts:324](../../apps/farm/app/utils/replay-recovery-controller.ts:324)
(only `inspect` guards on the row's outcome state), [replay-recovery-controller.ts:242](../../apps/farm/app/utils/replay-recovery-controller.ts:242),
[replay-attempt-store.ts:384](../../apps/farm/app/utils/replay-attempt-store.ts:384),
[replay-attempt-store.ts:83](../../apps/farm/app/utils/replay-attempt-store.ts:83),
[replay-recovery-reader.ts:89](../../packages/connector/src/control/replay-recovery-reader.ts:89).

`read()` has no guard on the stored row's state. For a local pending attempt whose command did reach
the Connector and finished, `readReplayRecovery` returns terminal `applied` or `not-sent` evidence
derived from the journal, and the controller writes it into the row's `evidence` field. After that
write the row is unresolvable and no longer inspectable:

- `resolvedAt` still returns `null`, because a pending row resolves only through
  `originalTransportResult.recordedAt` or a receipt;
- the controller refuses inspection with `not-inspectable`, because `row.evidence.outcome` is no
  longer `outcome-unknown`;
- the store refuses an exact authorized receipt, because the receipt refine requires unknown
  evidence, an unknown original outcome, or an unknown original transport result;
- `recordReplayEvidence` refuses to go back to unknown, because its only monotonic exception is
  `previous.outcome === 'outcome-unknown' && previous.finished_at === null`;
- `resolvePending` offers no way out (F1).

Reproduction (scratch, real store + real controller + real channel transport, pending v2 row, valid
owner control, correlated `control.recovery-result` with `applied` evidence):

```
read outcome: {"status":"evidence","evidence":{"outcome":"applied","claimed_at":10,"finished_at":20},"holdReleased":false}
row after read: prepared.originalOutcome="pending", originalTransportResult=null,
                evidence={"outcome":"applied","claimed_at":10,"finished_at":20}, receipt=null
inspect outcome: {"status":"refused","reason":"not-inspectable"}
store receipt: rejected
evidence revert to unknown: rejected
next handoff: blocked
```

The same dead end is reachable from the safer starting point: a pending row that already holds
unknown evidence with `finished_at: null` accepts the monotonic upgrade to terminal evidence and
then loses its inspection path.

This is the concrete counterexample for "pending+unknown and absent reply remain held": they do
remain held, but they also become unrecoverable. The write is Connector-authorized and the first
transport result stays absent, so no authority or rewrite boundary is crossed; the defect is that
historical journal evidence is accepted into a pending row with no representation of what
authorized it, and the resulting state has no exit.

Limitations: latent, because no production code constructs the controller. The injected reply was
produced by the test, not by a live Connector; Connector-side reachability of terminal evidence for
such a row is established by reading `readCommandOutcome` and `readReplayRecovery`, not by executing
the Connector.

### F3 — Medium: the stated seam reason is inaccurate; the real gap is reply provenance and transport enforcement

Source: [replay-attempt-recovery-design.md:161](../../docs/architecture/replay-attempt-recovery-design.md:161),
[replay-recovery-transport.ts:13](../../apps/farm/app/utils/webrtc/replay-recovery-transport.ts:13),
[pause-control-peer.ts:240](../../apps/farm/app/utils/webrtc/pause-control-peer.ts:240),
[replay-recovery.ts:180](../../packages/farm-protocol/src/replay-recovery.ts:180).

The new doc section justifies unavailability with "A correlated reply through that interface cannot
prove it came from the authenticated peer after the Connector authorized the read." The real mount
does authenticate the peer: the channel is accepted only for label `recovery-v1`, after the
browser's own opt-in answer, with a strict channel configuration, and `available()` re-checks
`#recoveryOptIn`, `#certificateMatched`, the current binding, `current()` and `proofsReady`.

What is actually missing is narrower and should be stated precisely:

1. the reply wire is unsigned and carries no authority snapshot, and
   `replayRecoveryReplyMatches` documents itself as "Shape correlation only. Caller must still
   verify the current authenticated peer"; the controller verifies only its own fresh control, never
   the reply's provenance;
2. `createRecoveryChannelTransport` enforces nothing about channel identity — it accepts any
   caller-supplied `RTCDataChannel` and any `available()` — so a composition that passes a different
   channel, or a stub, yields a fully forgeable terminal reply that the controller accepts and
   writes. Reproduction 1 and 2 are exactly that shape.

Recommendation before any future enablement: bind the reply to authenticated provenance (a signed
reply, or an enforced channel-identity check inside the transport plus an authority snapshot in the
reply), and keep the controller's refusal as the default until then. Correct the doc sentence so the
recorded reason matches the code.

Limitations: no live WebRTC peer was exercised; the peer gating was verified by reading
`pause-control-peer.ts`. This finding does not establish an exploitable remote path, because no
production caller constructs the controller or the transport.

### F4 — Medium: the store cannot represent an authorized recovery terminal read

Source: [replay-attempt-store.ts:47](../../apps/farm/app/utils/replay-attempt-store.ts:47),
[replay-attempt-store.ts:135](../../apps/farm/app/utils/replay-attempt-store.ts:135),
[replay-attempt-recovery-design.md:174](../../docs/architecture/replay-attempt-recovery-design.md:174).

The design requires persisting "an authorized `applied` or `not-sent` read with its recovery
provenance in a separate record" while leaving the first transport result absent. The row schema has
no such record: `prepared`, `evidence`, `receipt`, plus v2 `handoff_sha256`, `unknownEvidence` and
`originalTransportResult`. `evidence` is deliberately non-resolving for a pending row, and `receipt`
is reserved for an unknown original outcome.

Consequence: enabling `resolvePending` later is not a transport-only change. It needs a store schema
version, a `resolvedAt` rule that distinguishes an authorized recovery read from historical
evidence, and a receipt or provenance invariant that keeps the first result absent. The doc's
closing section presents the remaining work as correlation and re-checks; the store work should be
named as well, otherwise a future unit will be scoped too narrowly.

Limitations: this is a scope and design-accuracy finding, not a defect in current behaviour.

### F5 — Low: a durable write can land after invalidation while the caller is told `aborted`

Source: [replay-recovery-controller.ts:227](../../apps/farm/app/utils/replay-recovery-controller.ts:227).

`commit` performs `recordReplayEvidence` before re-checking `epoch`, and only then writes a receipt.
An invalidation that arrives while the first store write is in flight therefore cannot prevent it.

Reproduction (scratch, same real composition; `invalidate()` called immediately after the reply is
delivered):

```
outcome after invalidate: {"status":"aborted"}
persisted evidence: [{"originalOutcome":"pending","originalTransportResult":null,
                      "evidence":{"outcome":"applied","claimed_at":10,"finished_at":20}}]
```

The reported outcome and the durable state disagree, and through F2 the persisted terminal evidence
can wedge a pending attempt that the caller believes was aborted. The evidence is Connector
authorized and the first result stays absent, so no authority boundary is crossed.

This is adjacent to, and not a duplicate of, the earlier family review's medium finding about
`cancel` losing authority once persistence begins
(`docs/architecture/browser-recovery-controller-family-review.md`); that finding covers
cancellation, this one covers the `invalidate` path and its interaction with F2. Both remain open.

Limitations: the write is authorized at reply time; the finding concerns reported state and
recoverability, not unauthorized persistence. The combined terminal-evidence-plus-receipt reply shape
is not reachable, because `ReplayRecoveryReply` refuses to encode it ("Inspection must match the
original unknown attempt"), so the partial-write variant through a refused receipt does not occur.

### F6 — Low: inaccurate revalidation comment and missing refusal coverage

Source: [replay-recovery-controller.ts:159](../../apps/farm/app/utils/replay-recovery-controller.ts:159),
[replay-recovery-controller.ts:318](../../apps/farm/app/utils/replay-recovery-controller.ts:318),
[replay-recovery-controller.test.ts:267](../../tests/unit/replay-recovery-controller.test.ts:267).

The comment says control is "Revalidated before load, before send and at response time". `run`
loads the attempt first and verifies afterwards, so there is no check before load. Authorization is
still verified before send and again at response, which is what matters, and the load uses only the
frozen context, so no authority is exercised earlier. Correct the comment or add the check.

The added test covers the `unavailable` result, the absence of any send, the untouched rows and the
still-blocked next handoff. It does not cover the disposed refusal or a non-`user-read` trigger. The
trigger branch is unreachable in TypeScript, so only the disposed branch is worth a test.

### F7 — Low: declared unit paths were not used

Source: `.orq/plan.json` unit `implement-exact-terminal-local-pending-recovery`; gate record
`units/implement-exact-terminal-local-pending-recovery/gate-1.json`.

The unit declares `tests/unit/replay-terminal-local-pending-recovery.test.ts`, which was not created.
Coverage went into the pre-existing `tests/unit/replay-recovery-controller.test.ts`, and
`docs/architecture/replay-attempt-recovery-design.md` was edited; both are outside the declared
paths and the gate recorded an `outside-paths` flag with verdict `pass`.

The order's test requirement — accepted `applied`/`not-sent` plus every identity, digest,
assignment, generation and stale-authority mismatch — cannot be met while the operation is
unavailable, and no test asserts an accepted resolution. That gap follows from F1 and should be
closed or explicitly re-scoped by the plan, not left implicit.

## Carried forward, not introduced here

Still present in the reviewed head, already reported in
`docs/architecture/browser-recovery-controller-family-review.md`: the session request cap is checked
before `await findAttempt(cmdId)` and not re-checked after it, so two overlapping reads can exceed
`MAX_RECOVERY_REQUESTS_PER_SESSION`. Unchanged by this unit; not re-adjudicated here.

## Limitations of this review

- The composition is unmounted. A bounded search under `apps/farm` found no production caller of
  `createReplayRecoveryController`; `recoveryTransport()` is exposed by `pause-control-peer.ts`,
  `pause-signalling-client.ts` and `farm-pause-control.ts`, but no controller consumes it. Every
  chain finding is therefore latent until a unit mounts it.
- Connector behaviour was verified by reading code only. No Postgres, SQLite, Go, RTSP, browser or
  e2e suite was run, per the current policy.
- The reproductions use the repository's own controlled IndexedDB boundary and a stub
  `RTCDataChannel`, not a real browser, real IndexedDB or a real WebRTC peer.
- The injected replies were produced by the test. The review establishes what the browser side
  accepts and writes; it does not establish that a live Connector would emit those replies in a
  given deployment.
- CodeGraph 1.6.2 reported `initialized: false` for this checkout and no view was bound. Navigation
  used bounded searches and exact file ranges instead of graph retrieval. No index was created.
- Only the exact changed unit test file was executed. Lint, typecheck and build were not re-run in
  this checkout; the unit gate recorded them as passing at `3fd2e126`.
- This review does not authorize activation, deployment, publication or any authority beyond the
  recorded owner decision.

## Resource and cleanup report

- Inspected before any heavy work: `git status` (clean), branch and head, `git worktree list`,
  free disk (218 GiB available on the worktree filesystem).
- Task-owned resources created: `node_modules` in this review worktree (absent at baseline, created
  by `npm ci` for the single exact test run) and scratch files under the task temp directory
  (`ledger.tsv`, `repro/dead-end.test.ts`, `repro/abort-write.test.ts`,
  `repro/vitest.config.ts`, and a `node_modules` symlink inside `repro`).
- No worktree, service, simulator, container, image or hardware resource was created, and no other
  task's checkout, dirty manifest or gate artifact was touched.
- Removed at the end of this review: the `node_modules` tree created here and the scratch symlink.
  The scratch reproduction sources are retained in the task temp directory as diagnostic evidence
  for F2 and F5. No pre-existing dependency tree, cache, `dist` or output was removed.
- Only this document was written in the repository.

## Disposition (2026-12-05)

The findings above are retained exactly as recorded at reviewed head `1bdf9d18` and unit `3fd2e126`.
Their line anchors refer to that reviewed snapshot, not to the current head. No finding, reproduction or
evidence block was removed, and no private host or worktree path ships in this document.

- F1 — addressed. `fee6c017`, merged by `fef26779`, added the recovery store and proof components, but did not connect terminal replies to the v3 terminal recovery transaction. The subsequent controller correction connects them under the current verified authorized control scope, as permitted by the owner-approved U1 decision.
  `resolvePending` now performs the exact pending read with authenticated peer provenance in
  `apps/farm/app/utils/replay-recovery-controller.ts`, and
  `apps/farm/app/utils/replay-attempt-store.ts` gained `beginReplayRecovery`, `recordReplayRecovery`
  and `recordAuthorizedTerminalRecovery`. Evidence: `tests/unit/replay-recovery-provenance.test.ts`.
- F2 — partially addressed. A pending row that already holds terminal historical evidence now has an
  exit: the `resolvePending` guard and `beginReplayRecovery` both admit a v2 pending row whose
  `originalTransportResult` is still `null` and whose evidence is not unknown, so an authenticated exact
  read can still resolve it. The unknown-upgrade variant remains open: a row whose `unknownEvidence` is
  already true and whose evidence was monotonically upgraded to terminal is refused by `resolvePending`,
  refuses inspection as `not-inspectable` and still blocks its printer partition. Unknown remains
  inspection-only by owner decision, so that variant needs a separate decision and was not changed here.
- F3 — addressed. The recorded reason is corrected in
  `docs/architecture/replay-attempt-recovery-design.md`, and the reply is now bound to authenticated peer
  provenance: only a transport registered by the admitted peer can arm or verify a proof, so a
  caller-supplied channel, a stub transport or an ordinary correlated reply cannot forge a terminal reply.
- F4 — addressed. The store represents the authorized recovery read separately (`recoveryRead` barrier,
  `recoveryResult`, and the v3 `authorizedTerminalRecovery` record), and `resolvedAt` distinguishes it from
  historical evidence while the first transport result stays absent.
- F5 — open. `commit` still performs its durable write before re-checking the epoch, so an `invalidate()`
  during an in-flight write can leave a persisted result while the caller is told `aborted`. In the
  delivered recovery path the proof freshness re-check inside the store transaction still requires the
  admitted peer, its current authority and the five-second deadline, so no unauthorized write occurs; the
  reported-state mismatch itself is unchanged.
- F6 — partially addressed. The disposed refusal is now covered in
  `tests/unit/replay-recovery-provenance.test.ts`. The controller comment that claims revalidation
  "before load" remains inaccurate after the subsequent controller correction; that correction did not
  change the comment.
- F7 — historical. Coverage for the delivered recovery lives in
  `tests/unit/replay-recovery-provenance.test.ts`; the declared-path question is not re-adjudicated here.

This disposition records delivery and remaining findings only. It authorizes no activation, no API or
Connector authority change, no send or retry, and no release of any unrelated hold.
