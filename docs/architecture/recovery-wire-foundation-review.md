# Recovery wire foundation review

Verdict: **PASS for the inactive wire foundation only.** This review does not qualify a recovery handler for authorization or hold release.

Reviewed base: `71e3cf29`. Scope: the exact7faf approval recorded in [the recovery design](replay-attempt-recovery-design.md), especially its approved scope and remaining implementation units.

## Implementation evidence

| Requirement | Observed implementation and boundary |
| --- | --- |
| No active handler gains authority | `packages/farm-protocol/src/replay-recovery.ts` is exported by the protocol barrel and consumed by `tests/unit/replay-recovery.test.ts`. Bounded searches found no runtime consumers of its schemas, codecs, correlation helper or digest helper. `pause-channel.ts` excludes all four recovery frame tags. `packages/connector/src/webrtc/pause-control-session.ts:371` decodes the existing channel schema before dispatch and closes invalid frames. |
| Fresh authority remains distinct from original identity | `ReplayAttemptRef` requires the original browser command, account, key, browser thumbprint, origin, farm, agent, assignment, printer, action and exact signed-wire digest. Request ID, current transport ID and sequence sit outside that reference. No role or capability assertion is accepted in these strict objects. `replayRecoveryReplyMatches` checks equality only; it neither verifies a peer nor proves capability freshness. Future reads require fresh verified `start_library_print`; inspection requires fresh verified owner/admin `clear_hold`, plus the same original browser and origin. |
| Unknown evidence stays distinct from inspection | `ReplayOutcomeEvidence` permits unknown evidence with a null finish time. A read carrying an inspection requires unknown evidence with a non-null finish time, matching attempt and inspection time at or after finish. `ReplayInspectionReceipt.original_outcome` is literally `outcome-unknown`. An inspection response is a separate receipt, not a rewritten journal outcome. |
| Active writers remain a follow-up exclusion | A non-null finish time is not proof that no writer can still dispatch. Neither the schema nor the correlation helper claims that proof. The design requires a terminal-unknown target and no active writer before a future transactional release. No new release implementation exists here. `command-journal.ts:1300` normalizes claimed/write-started rows to unknown; that local projection alone cannot qualify a target. |
| No resend or outcome mutation | The module parses, canonicalizes, correlates and hashes. It has no storage mutation, driver invocation, send callback or resend handle. `digestReplayCommandWire` hashes original signed UTF-8 bytes and requires a decoded `start_library_print`. A released receipt or `not-sent` evidence grants no send permission. |
| No foreign-existence result | Both reply variants have the same strict `{ status: 'unavailable' }` denial result. No reason, history, raw command or foreign-existence field is accepted. Actual authorization, row lookup and indistinguishable denial behavior remain unimplemented and therefore unqualified. |

The existing `clearUncertainHolds` in `command-journal.ts:1250` is printer-wide and changes held rows. The existing dispatcher calls it for ordinary verified `clear_hold` at `pause-dispatcher.ts:1070`. Recovery has no call to it. It is unsuitable for the approved future exact-attempt inspection. `controlRoleAllowed` in `control-actions.ts:297` restricts `clear_hold` to owner/admin; parsing an inspection request does not invoke that restriction.

## Literal negative cases inspected

The actual assertions in `tests/unit/replay-recovery.test.ts` cover:

- Changed original command, farm, agent, assignment, account, key, browser, origin, printer or digest; changed current request, transport or sequence; mismatched inspection ID; and crossed read/inspection reply types all fail correlation.
- `command_origin: 'api'`, missing explicit provenance, uppercase digest, unknown fields including `role`, `capability`, `wire`, `resend` and `send_allowed`, and inspection declaration `send-again` fail parsing.
- An unknown read with `finished_at: null` is accepted as unresolved evidence. Adding a receipt fails. Applied evidence with null finish, a receipt beside applied/not-sent evidence, a receipt for another attempt, inspection before finish, reversed timestamps and `original_outcome: 'applied'` fail.
- `{ status: 'unavailable', reason: 'foreign-row-exists' }` fails. All four recovery frames fail the active channel schema, and `{ action: 'clear_hold', args: { attempt } }` fails the existing command argument schema.
- Oversized UTF-8 wire, duplicate keys, invalid sequence/UUID, malformed inputs and altered signature bytes have explicit expectations. The digest is compared with Node's SHA-256 over the literal original wire, rather than the library source hash.

These are parser and correlation assertions. They do not test expired/revoked capabilities, an authenticated foreign principal, runtime origin isolation, an active writer, transactional rollback, inspection idempotence, timeout sealing or zero printer handoffs through a recovery handler. Those cases remain required in the implementation units listed in the design. No executable contract counterexample was identified in this inactive foundation.

## Verification and limitations

Source and literal assertions were inspected directly. No unit test was changed or replayed: this task owns only this document, and the checkout has no local Vitest executable. No dependencies were installed. Documentation validation is `git diff --check` and a nonempty-file check. Lint, typecheck and build belong to the native publication gate and were not run here. Integration, database, security integration, browser/e2e and final acceptance remain deferred under project rules.

Gortex reported that the linked worktree had no bound view. No reconciliation, indexing or service startup was attempted. Navigation used bounded repository text searches and bounded source reads instead.
