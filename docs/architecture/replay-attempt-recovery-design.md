# Durable recovery of an uncertain library replay

Status: approved exact recovery scope (exact7faf), inactive protocol foundation only.
Prerequisite: [#1133](https://github.com/bloodf/Open3DFarmManager/issues/1133), verified open on 2026-12-05, and [the current integration gap](command-outcome-integration-gap.md).
The strict schemas in `packages/farm-protocol/src/replay-recovery.ts` change no product behavior. No recovery handler, negotiation, active channel frame, issuer permission, storage migration, or hold release is activated. It designs recovery of one existing attempt after a browser reload. It does not prove that the current `not-sent` retry is safe.

## Source boundary

The inspected OpenFarm revision is `00f74788407a4e4532d1f1f9bae823aa397540ea`.
The gap document pins the earlier revision `1e7b64d6e06bcecd8580980f93605842de26bbef`; the trace below uses the inspected revision.
Source links are repository-relative and resolve against that revision when reviewing this design commit.

The primary comparison is kobracontrol at `94c76fd64d3600c7a43801a0540c799c0d6f9570`: [mqtt.py](https://github.com/bloodf/kobracontrol/blob/94c76fd64d3600c7a43801a0540c799c0d6f9570/src/kobracontrol/mqtt.py) and [connection.py](https://github.com/bloodf/kobracontrol/blob/94c76fd64d3600c7a43801a0540c799c0d6f9570/src/kobracontrol/connection.py).
Both pinned files were read through GitHub's contents API. The MQTT client delegates reconnect decisions to its owner; the connection layer restores sessions with backoff.
Neither transport restoration nor an MQTT acknowledgment establishes the result of this library attempt.
The [port notice](../../third_party/orca-ports/orca-kobra-direct/NOTICE.md) records the same transport-versus-command boundary. No upstream implementation is copied here.

## Existing owners and authorities

| Owner                                                                                                                                            | Current contract and recovery limitation                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [pause-command-client.ts](../../apps/farm/app/utils/webrtc/pause-command-client.ts), `createPauseCommandClient`                                  | `issueControlCommand(action: ExtendedControlAction, args?: Record<string, unknown>): Promise<PauseCommandOutcome>` generates `cmd_id` inside `runPause`. It signs the command, installs the pending ID, and marks handoff as potentially sent before transport invocation. Results settle only the current pending ID. The caller receives an outcome, without a durable attempt identity.                             |
| [replay-live.ts](../../apps/farm/app/utils/replay-live.ts), `sendLibraryReplay`                                                                  | Accepts a session connector, `LibraryPrintArgs`, and a selection predicate. Returns `Promise<ReplayResult>`. It may retry reasonless `not-sent` outcomes three times. Recovery must never call this function. Its retry proof is separate work.                                                                                                                                                                        |
| [ReplayDialog.vue](../../apps/farm/app/components/library/ReplayDialog.vue) and [replay-outcome.ts](../../apps/farm/app/utils/replay-outcome.ts) | `createReplayOutcomeLocks()` stores item-keyed results in a process-local map. The dialog key is `itemId ?? source.sha256`. `confirmPrinterChecked(itemId: string)` deletes that lock without a durable inspection record. Reload loses the map.                                                                                                                                                                       |
| [pause-command-relay.ts](../../packages/connector/src/control/pause-command-relay.ts), `createPauseCommandRelay`                                 | `openPeer(input: PauseRelayPeerInput): boolean` requires authenticated transport and exact local assignment binding. `admitPeer(...)` verifies the capability and admission proof. `commandPeer({ transportId, wire }): Promise<PauseRelayOutcome>` consumes the peer's single command. `admittedHandle(transportId)` exposes current authority internally; it is not a public read authorization API.                 |
| [pause-dispatcher.ts](../../packages/connector/src/control/pause-dispatcher.ts), `createPauseDispatcher`                                         | Validates command, capability, local binding, lifecycle, and safety. Calls `claimCommand`, then `markWriteStarted`, then finishes the journal receipt. Connector enforcement remains authoritative during server outages.                                                                                                                                                                                              |
| [command-journal.ts](../../packages/connector/src/control/command-journal.ts)                                                                    | `readCommandOutcome(handle: CommandJournalHandle, cmdId: string): BoundedCommandOutcome \| null` is a local function, not an authorized remote lookup. It returns command ID, assignment, farm, printer, bounded outcome, reason, and timestamps. Claimed and write-started rows read as unknown. Missing rows and storage failures both return null. It does not return library identity or the claimant's authority. |
| Same journal and dispatcher                                                                                                                      | `clearUncertainHolds(handle, claim, role): boolean` requires a marked verified claim. It audits before clearing all uncertain rows for the exact printer scope. This is too broad for releasing only one replay attempt's hold. It must not be called by recovery.                                                                                                                                                     |

The browser's existing transport uses [ControlSessionBinding](../../packages/farm-protocol/src/control-session-binding.ts), signed proofs, and [pause capabilities](../../packages/farm-protocol/src/pause-capability.ts).
The binding includes farm, agent, account, browser key, assignment, transport, and Connector identity. The capability also binds the printer and role.
[PauseChannelFrame](../../packages/farm-protocol/src/pause-channel.ts) currently supports proofs, admission, commands, results, and close frames. It has no outcome-read frame.
A fresh authenticated connection is necessary after reload. The old transport ID, capability, admission nonce, or command signature cannot authorize the new connection.

The API-originated path has different authority. [IntegrationDeliveryService](../../apps/farm/server/services/integration-delivery.ts) creates and persists issuer-signed envelopes after grant and scope checks.
Its `deliver(cmdId: string): Promise<DeliveryResult>` claims delivery and treats uncertain handoff as unknown. [createApiCommandRunner](../../packages/connector/src/runtime/api-command.ts) validates the envelope and current grant before dispatch.
`claimApiCommand(handle, { envelope, printerKey, wireSha256 })` shares journal replay protection with browser commands, but maps the app ID to account and grant ID to capability.
Shared storage does not make an API envelope a browser attempt. The browser must not query by an app ID, reuse an API scope, or treat the integration delivery store as its command result authority.
No HTTP command fallback, TURN fallback, API resend, or new API scope is proposed.

## Persist the identity before transport handoff

The minimum reload contract covers the same browser profile and origin with intact local storage. It does not promise recovery on a different device or after storage erasure.
Use a versioned IndexedDB record rather than the module map. Key every hold by the full attempt identity, with an index by farm and library item for display.
Persist these immutable fields in one transaction before `control.command` can be handed to the transport:

- `cmdId`: the exact UUID already generated for the signed command, never a second recovery UUID.
- `farmId`, `agentId`, `assignmentId`, and `printerKey`: the actual signed capability and local printer selection, all required.
- `accountId` and `keyId`: the original browser claimant, to prevent account switching from disclosing another user's attempt.
- `itemId`, `versionId`, `sha256`, and selected plate: the exact library selection. When the dialog lacks a real item ID or version, reject durable library replay preparation rather than silently substitute a hash for identity.
- `commandWireSha256`: the digest of the canonical signed command, binding the selected args to the recorded command ID. Persist neither the private key nor a reusable command wire.
- `createdAt`, schema version, and `hold: pending`: pending is already blocking, including before any result arrives.

`LibraryPrintArgs` currently carries `sha256`, optional plate, and optional AMS mapping. Library item and version identity belong to the browser attempt record; they must not be claimed as existing journal columns.
Capture all selected args in the canonical digest. Do not allow a dialog change to rewrite an existing record.
The client invokes a required asynchronous persistence callback after signing and before pending transport handoff. The callback completes only after transaction commit.
A storage exception, quota refusal, invalid selection, or callback failure prevents that handoff. No recovery operation invokes a send callback.
Once persistence succeeds, a crash at any later instruction leaves a blocking attempt, even if no journal row was ever claimed.

Load pending records before enabling replay controls. A failed or malformed store read disables replay for the affected context, rather than displaying an empty successful load.
A local record is correlation evidence, not remote authority. Browser storage can be edited and cannot grant access to the Connector.
Storage erasure cannot be distinguished from first use using this local design. Cross-device or erase-resistant item holds would require an authoritative item-to-attempt registry and a separately approved persistence contract. Do not claim that guarantee here.

## Read one attempt over the authenticated RTC session

No current endpoint is presumed. Add a negotiated, strictly parsed read request and response to the existing authenticated RTC data channel within the approved scope below, in a later implementation unit.
Legacy peers receive no new frame. Unsupported negotiation leaves the attempt blocked. A read does not consume or reserve the command slot, claim a journal receipt, refresh a command lifetime, or call a printer driver.
Use a fresh request ID and current transport sequence. Return the request ID and exact attempt identity, not merely an outcome string.

The proposed internal signatures and file owners are:

| Owner                                                      | Proposed signature or responsibility                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New `apps/farm/app/utils/replay-attempt-store.ts`          | `persistReplayAttempt(attempt: ReplayAttempt): Promise<void>`; `loadReplayAttempts(context: ReplayContext): Promise<ReplayAttemptLoad>`; `recordReplayInspection(record: ReplayInspection): Promise<void>`. Parse stored values as unknown. Load returns an explicit unavailable variant, never an empty list on failure.                             |
| `pause-command-client.ts` and its control-session adapters | Required `beforeCommandHandoff(attempt: PreparedReplayAttempt): Promise<void>` for library replay. Expose exact signed identity to the store without exposing a resend handle. Existing callers need an explicit adapter migration.                                                                                                                   |
| New `packages/farm-protocol/src/replay-recovery.ts`        | Strict schemas for `ReplayAttemptRef`, `ReplayRecoveryRequest`, `ReplayRecoveryReply`, and inspection receipt. Derive IDs and outcomes from existing schemas. One UUID command lookup per request, no history list or arbitrary account selector.                                                                                                     |
| `pause-channel.ts` and client session adapter              | Negotiated `control.recovery-read` and `control.recovery-result` frames, each bounded to 4 KiB. One outstanding read per peer, at most eight reads per session, each with a five-second client deadline. Timeout seals that request only and leaves its hold.                                                                                         |
| `pause-command-relay.ts`                                   | `readReplayAttempt(input: { transportId: string; request: ReplayRecoveryRequest }): Promise<ReplayRecoveryReply>`. Resolve authority from the live peer, never from request-supplied claims. Revalidate it at read and response time.                                                                                                                 |
| `command-journal.ts`                                       | `readReplayEvidence(handle: CommandJournalHandle, query: AuthorizedReplayRead): ReplayEvidenceRead`. Query includes a verified internal authority object. Match origin browser, original account and key, farm, agent, assignment, printer, command ID, action `start_library_print`, and wire digest. Do not expose a journal handle to the browser. |

The approved exact read mapping uses the fresh session's existing `start_library_print` capability for the exact binding and the same original browser principal. It requires no new scope.
It is deliberately narrower than farm membership. Possession of a UUID, authentication alone, an old capability, or being another operator on the same farm is insufficient.
The owner approved this exact historical self-read mapping (exact7faf), for the same original browser profile and origin only. It does not expand issuer policy or grant general history access. Current runtime handlers remain unchanged.
If the issuer cannot produce a fresh session with that existing authority, recovery remains blocked. Never bypass issuer policy because the printer is busy or the server is unavailable.

The journal adapter must check internal origin and claimant columns before returning evidence. The current `readCommandOutcome` result alone cannot enforce those checks.
Its normalized outcome can be reused after authorization. Expose only matching IDs, digest, action, normalized outcome, timestamps, and a separately committed inspection receipt when present. This foundation omits free-text reasons. Do not expose another principal's existence, raw SQL, nonce, grant, command wire, credentials, or printer file paths.
A foreign, missing, expired, malformed, or unreadable row yields a bounded blocked reply. None proves `not-sent`.
Responses are accepted only for the current request, authenticated transport, and complete stored identity. Duplicate identical replies have no additional effect. Conflicting or delayed replies never release a hold.

## Keep evidence separate from inspection

Recovery reads update displayed evidence only. An unknown outcome stays unknown after reconnect, acknowledgment, telemetry, a ready observation, or operator inspection.
A matching terminal journal outcome may display `applied` or `not-sent`; it does not automatically authorize another send. In particular, this design grants no retry permission from `not-sent`.
An unknown attempt remains blocked until a separately authorized, explicitly confirmed inspection transaction commits.

The proposed `ReplayInspection` contains `inspectionId`, exact attempt identity and digest, current inspector account and role, Connector timestamp, and a fixed printer-checked declaration.
It records what the operator inspected, not what the original command accomplished.
The owner approved fresh existing `clear_hold` authority with the owner/admin restriction from `controlRoleAllowed(role, 'clear_hold')` for this exact inspection mapping (exact7faf), in the same original browser and origin. An operator role cannot release this hold.
Do not reuse today's item-only `confirmPrinterChecked` or printer-wide `clearUncertainHolds` implementation.

A targeted inspection is a separate RTC mutation, never a side effect of `readReplayAttempt`.
The proposed journal signature is `recordReplayInspection(handle: CommandJournalHandle, input: AuthorizedReplayInspection): ReplayInspectionResult`, owned by `command-journal.ts`.
The relay must obtain fresh verified existing `clear_hold` authority and bind the inspection to one target attempt. This approved mapping authorizes only inspection of the exact original attempt and release of its terminal-unknown hold when there is no active writer. It does not authorize the existing printer-wide clearing function or a printer command.
Persist the inspection and release of that target's replay hold atomically. Leave the original journal outcome and every other attempt's hold unchanged.
An in-flight claimed or write-started command cannot be released by inspection. Reject until the original command is terminal unknown and no writer can still dispatch it.
A duplicate inspection ID with identical content returns the existing receipt; different content is refused. If storage or authority fails, no hold changes.
A lost inspection reply is recovered by reading its receipt on a new authenticated session, without repeating any printer command.
Only a matching committed inspection receipt can release the local hold. A browser's unconfirmed checkbox is insufficient.
Existing physical safety holds still apply after release. A later print requires a new explicit operator action, new command ID, and all ordinary admission and safety checks.

Suggested accessible pt-BR copy follows the [UI glossary](../UI-GLOSSARY.md):
“Não foi possível confirmar o resultado. Confira a impressora antes de continuar.”
“Recuperação indisponível. O envio continua bloqueado.”
The owner/admin inspection action is “Confirmei a inspeção desta impressora”. Its confirmation explains: “Isso libera apenas esta tentativa. O resultado original continua desconhecido.”

## Bound retention without converting absence into success

The current journal caps capacity at 10,000 entries. Terminal `not-sent` and `applied` entries have a 600,000 ms retention window and are swept during claims.
Unknown rows have no terminal expiry. Some released unconfirmed actions are stored as applied with `state-unconfirmed`, but the read normalizes them to unknown.
Do not extend terminal history to implement recovery. A read after expiry returns unavailable and retains the browser hold.

For the proposed store, cap browser attempts at 1,000 records per origin and each record at 4 KiB. Keep unresolved holds without time-based eviction.
At capacity, refuse new preparation rather than evict unresolved attempts. Remove resolved browser history after ten minutes, but retain the minimal unresolved hold marker.
Connector inspection metadata shares the journal capacity boundary. Keep a compact released-attempt tombstone while an unknown row remains, so reload cannot resurrect an already released hold.
Expire that tombstone only with its underlying retained evidence. Never delete an unknown safety record to admit more work.
This bounds storage by capacity rather than promising indefinite command history. Recovery history is not an audit export facility.

## Literal acceptance cases

Use synthetic fixtures and literal expected identities. `item-a`, `cmd-a`, and the other names below are human-readable aliases for fixed valid fixture IDs.
No case sends commands to hardware.

1. Reload: persist item `item-a`, version `version-a`, farm `farm-a`, agent `agent-a`, assignment `assignment-a`, printer `printer-a`, and `cmd-a` before first handoff. Lose the result and recreate the browser store and client. An authorized matching journal read returns unknown. The hold survives and total command handoffs remain exactly one.
2. Crash before handoff: the local record commits but the command never reaches the Connector. Missing journal evidence remains blocked. The recovery code sends zero commands. This does not label the original attempt `not-sent`.
3. Foreign ID: request `cmd-b`, or change farm, agent, assignment, printer, account, browser key, library version, digest, or command origin to an API envelope. No evidence is disclosed and `cmd-a` remains held. A response for another item with the same file hash cannot clear it.
4. Duplicate and delay: accept two identical replies for the current request idempotently. Deliver an old transport reply, another request ID, a conflicting result, or `cmd-b` after reload. None releases `cmd-a` or sends a command.
5. Unavailable: unsupported peer, expired session, denied capability, revoked assignment, corrupt storage, malformed frame, five-second timeout, missing row, retention expiry, or full capacity leaves a blocked state with pt-BR guidance. There is no HTTP fallback.
6. Inspection: an authorized owner/admin explicitly inspects `printer-a` for `cmd-a`. A durable receipt releases only that hold. Another unknown `cmd-b` on the same printer and an attempt on another printer remain held. The original `cmd-a` outcome remains unknown and total command handoffs stay one.
7. Failed inspection: operator role, wrong target, reused inspection ID with changed content, active writer, audit failure, or transaction failure leaves every hold unchanged. A lost reply followed by receipt read applies the committed release once.
8. No inferred success: publish ready telemetry, reconnect, and deliver a transport acknowledgment. None changes unknown evidence or releases the hold. A matching terminal read can update displayed evidence but cannot initiate a new attempt.
9. Account switch and store loss: a second account cannot load or query the first account's evidence. A detected unreadable or incompatible local store disables replay. Storage erasure and another device remain outside the stated reload guarantee.

## Approved scope and remaining implementation units

The owner approved both exact authority mappings (exact7faf): fresh `start_library_print` for reading only the original account/browser command and exact original wire digest in verified farm, agent, assignment and printer context; fresh owner/admin `clear_hold` for exact attempt inspection and release of only its terminal-unknown hold without an active writer. Both require the same original browser and origin. Foreign, missing, legacy, expired and unreadable evidence share `unavailable`, without disclosing foreign existence. Existing rows without explicit verified browser provenance cannot gain it through inferred account, key, UUID or digest matches.

This change implements only strict request/reply schemas, bounded codecs, inspection receipt validation, exact correlation and original-wire hashing. `ReplayAttemptRef` fields assert lookup correlation; they do not prove provenance or permission. No capability, raw stored wire, resend handle, client role, history list or new authority framework is accepted. No result grants send or retry permission, including `not-sent` and a released inspection hold. The original unknown outcome remains unknown.

The inactive request types are `control.recovery-read` and `control.recovery-inspect`; their replies are `control.recovery-result` and `control.recovery-inspection-result`. Each echoes the fresh request ID, current transport ID, request sequence and complete original attempt reference. Inspection replies also echo the inspection ID. A read returns normalized journal outcome evidence with a separate nullable inspection receipt, or the undifferentiated `unavailable` result. A recorded inspection returns only its separate receipt, whose original outcome is literally `outcome-unknown`. A receipt on a read must match the complete attempt and cannot accompany applied or not-sent evidence. An unknown read may have no finish timestamp because the existing journal normalizes claimed/write-started rows to unknown. Such evidence cannot carry an inspection receipt; a normalized unknown outcome alone never proves terminal state or absence of an active writer. All objects are strict and every wire is at most 4096 UTF-8 bytes. The correlation helper checks shape and equality only; future consumers must verify the authenticated peer, session freshness and provenance, seal requests on timeout, and handle duplicate/conflicting replies without releasing unrelated holds.

The same-profile/origin reload boundary is explicit. Cross-device or storage-erasure recovery, an authoritative item registry, API-originated recovery and broader history access remain outside this approval. No additional owner authorization question blocks this exact foundation; broader scope requires a separate decision.

The remaining implementation units have these acceptance boundaries:

1. Browser identity capture and durable preparation: add the attempt store and migrate client, control adapters, replay sender, and dialog to exact attempt references. Prove transaction-before-handoff and reload blocking in exact changed unit files. Do not change retry policy in this unit.
2. Authorized RTC read: add strict negotiated schemas, relay authorization, and the scoped journal projection. Prove foreign-ID denial, origin isolation, malformed replies, deadlines, capacity, and expired history with exact changed protocol, relay, and journal test files.
3. Separate targeted inspection: add transactional inspection records and exact hold release, preserving the existing printer-wide action's contract for other callers. Prove no outcome rewrite, no driver call, idempotence, and other holds surviving.
4. Dialog integration: replace item-only clearing with durable inspection receipts and localized blocked states. Prove delayed responses cannot update another dialog selection or release another attempt.

The coordinator selects exact changed test paths for each unit; no broad or unchanged contract suite is implied.
This design's required evidence is `git diff --check && test -s docs/architecture/replay-attempt-recovery-design.md`.
Lint, typecheck, and build belong to the publication gate and are not unit tests. Integration, database, security, browser/e2e, and final acceptance checks remain pending until the owner's whole-project completion declaration.

## Terminal read for a pending local handoff

`resolvePending` is delivered for the exact owner U1 case and stays unavailable
for everything else. It resolves only a local pending handoff whose first
transport result is still absent, and only through a fresh exact
Connector terminal `applied` or `not-sent` read of the same original command,
account, browser, origin and wire digest, in the current verified context and
authorized control scope. U1 is an owner-approved decision. It is never
automatic, never a send or a retry, and it grants no authority. The
Connector side is unchanged: `readReplayRecovery` checks the current admitted
capability and compares the requested attempt with the original browser
provenance in the journal.

The delivered composition requires all of the following, in
`apps/farm/app/utils/replay-recovery-controller.ts`,
`apps/farm/app/utils/webrtc/pause-control-peer.ts` and
`apps/farm/app/utils/replay-attempt-store.ts`:

- the reply must pass the actual opaque transport proof verifier of the admitted
  peer. `prepareAuthenticatedRecoveryRead` arms the request before delivery and
  `verifyAuthenticatedRecoveryRead` mints a local proof at reply time. The proof
  is a local `WeakMap` value, never a wire field, and only a transport created by
  that admitted peer is registered, so an injected channel, a stub transport, an
  ordinary correlated reply or a fake transport reply is not authority;
- the proof is bound to the request actually sent on that channel and to the
  reply actually received there, and it re-checks the admitted capability, the
  current authority and a five-second deadline;
- current control, current scope and expiry are re-verified before send, at reply
  time and again inside the awaited store operation, and the complete original
  attempt and context are matched again inside that transaction;
- `beginReplayRecovery` commits an exact read barrier before delivery. For a
  terminal reply, `recordAuthorizedTerminalRecovery` promotes the row to its v3
  form in a separate transaction while the first transport result stays absent.
  For an unknown reply, `recordReplayRecovery` records evidence and marks
  `unknownEvidence`, leaving the attempt for inspection. Each path consumes the
  proof once.

Historical evidence is still not authority: the ordinary `read()` path remains
evidence-only, and `resolvePending` returns `unavailable` whenever the proof, the
barrier, the store capability or the row state is missing.

Missing, stale or revoked authority, an absent or unknown Connector outcome,
mismatched provenance and historical evidence all leave the pending attempt
blocked. A recorded unknown remains eligible only for its separate exact
authorized inspection flow. Terminal pending recovery is limited to the exact
read and its local evidence write. The Connector continues to enforce its
holds.
