# Recovery read and inspection on the browser-to-Connector RTC carrier

This note defines one implementation slice: mounting the approved exact-7faf recovery read and inspection compositions on the real browser-to-Connector RTC control transport. It does not revisit the journal, store or gate architecture, and it does not reopen the five design questions already answered. Item and version correlation from the browser is not Connector authority, and no registry or pre-claim redesign is required here.

## Trusted producers, traced end to end

The Connector's only authority source for a recovery frame is the capability the relay already admitted for the current transport. `relay.admittedHandle(transportId)?.current` returns the verified snapshot or `undefined`, and the runtime already supplies it as `getAdmittedHandle` in `packages/connector/src/runtime/pause-control.ts`. The handle is re-inspected on every read, so revocation, expiry and peer close all yield `undefined`.

Read authority maps one to one from that snapshot: `account_id`, `key_id`, `browser_thumbprint`, `origin`, `farm_id`, `agent_id`, `assignment_id`, `printer_key`, `transport_id`, and `start_library_print` taken from whether the verified action list contains it. Inspection authority adds `role`, `clear_hold` from the same action list, `issued_at` and `expires_at`. Nothing is derived from an acknowledgement, a parsed frame or a caller-supplied browser label.

The fresh capability itself comes from the real issuer chain: `apps/farm/server/api/pause-authority/capabilities.post.ts`, then `apps/farm/server/services/pause-authority-http.ts`, then `PostgresPauseAuthority.issueCapability`. Its actions are computed from the database membership role and the Connector-advertised control list, and stale telemetry narrows the result to stop-only actions. `start_library_print` is advertised only when the library print starter is present, and `clear_hold` only while the journal holds an uncertain hold. A missing required action therefore stays a refusal; no override or inferred grant is added.

`origin` must be the capability's own `origin` claim on both sides, not the session binding origin. The dispatcher persists `original_browser_provenance` from `capability.origin`, and the browser gate requires the attempt scope to equal the issued capability. Using the binding origin would make every read compare unequal.

The original attempt transport differs from the current one by construction: `ReplayAttemptRef` carries no `transport_id`, while the request correlation carries the current transport, which the reader requires to equal the authority's.

On the browser side the controller's verified control is built from the same live session and never stored: `role` and the action list from the issued capability, the eight attempt fields and `connector_fingerprint` from the current session, `transport_id` from the channel, `issued_at` and `expires_at` from the capability, and the view label from the caller. A session without a mounted controller, or without the required action, keeps the unsupported transport or refuses, so unsupported or missing scope stays unavailable.

## Negotiation and channel

Pause signalling cannot carry a second subprotocol token. `apps/farm/server/services/signalling-websocket-boundary.ts` gives pause exactly one strict token, and the inventory opt-in token belongs to read-only mode with a Connector-only support header the browser cannot send. `apps/farm/server/api/signalling/pause-metadata.get.ts` is advisory and is not support proof.

The existing pause-path opt-in is the SDP offer and answer line pair in `packages/farm-protocol/src/pause-channel.ts`, already used for refusal messages and already covered by the signed session binding. The slice adds `RECOVERY_CHANNEL_OFFER_LINE`, `RECOVERY_CHANNEL_ANSWER_LINE` and `RECOVERY_CHANNEL_LABEL = 'recovery-v1'`. The Connector adds the offer line only when a recovery responder is configured. The browser adds the differently named answer line only when it read the offer. The Connector creates the channel only after the answer carries that line. Older peers ignore both lines, the control-only check still sees one `m=application` section, and no legacy parser sees them because they are SDP, not frames. Nothing optional is added to a strict legacy frame.

The channel is Connector-created and ordered, like `pause-control-v1`. It must be created after the answer is verified, because the Connector closes the session on any browser-created channel and the browser closes the session on any unrecognised label. Mutual opt-in is therefore a precondition, not a courtesy. Its own close and error handlers must not close the pause peer, and its messages must never reach the pause session receiver, so the existing parser keeps rejecting recovery frames and the single physical command slot stays untouched. It keeps its own sequence counter. Correlation, the 4 KiB bound, one pending request, eight reads per session, the five-second deadline and the close rules all stay in the approved wire and controller; no second authority or matching engine is added.

No HTTP, TURN or command fallback and no print retry is added. Pause commands, file listing and file upload keep their current channels, labels and parsers; only an opted-in session gains a fourth channel.

The responder answers `unavailable` when a composition refuses, and stays silent when a composition returns nothing, which covers an undecodable or non-recovery frame. It never closes the channel for a refusal, so one refused read neither ends the session nor blocks later reads.

## Mount unit

One unit owns these files, because negotiation and channel overlap in both peers:

1. `packages/farm-protocol/src/pause-channel.ts` — the two line constants and the label.
2. `packages/connector/src/webrtc/pause-control-peer.ts` — the offer line when recovery is configured, then post-answer channel creation and wiring.
3. `packages/connector/src/webrtc/replay-recovery-responder.ts`, new — decodes with `decodeReplayRecoveryRequest`, calls `readReplayRecovery` or `inspectReplayRecovery`, and replies with `encodeReplayRecoveryReply`. Dependencies: the journal handle, `admittedHandle`, and an optional guard proof.
4. `packages/connector/src/cloud/pause-signalling-client.ts` — a `recovery` option shaped like the existing `files` option.
5. `packages/connector/src/runtime/pause-control.ts` — supplies the journal and `relay.admittedHandle`, with no guard proof.
6. `apps/farm/app/utils/webrtc/pause-control-peer.ts` — the answer line and the `recovery-v1` branch in the inbound channel handler.
7. `apps/farm/app/utils/webrtc/replay-recovery-transport.ts`, new — the real `RecoveryTransport` over that channel, replacing `unsupportedRecoveryTransport`.

The responder must not open its own SQLite descriptor, must not sign or fabricate a provider, and must not dispatch a command to manufacture authority.

## Truthful disabled path

The production journal is opened unguarded, and the guarded journal opener, the attempt-writer registry and the quiescent-writer proof have no production caller. The inspection composition therefore records nothing and the mounted inspection answers `{ status: 'unavailable' }` with no hold release. That is the correct outcome, not a stub.

The precise missing producer is a production guarded-journal owner: one that opens the guarded journal, registers each attempt before claim, and exposes a drained writer proof after the driver close barrier. Until that exists, inspection stays unavailable on the wire, while the read path can still answer from admitted authority and persisted provenance.

## Tests

New files: `tests/node/replay-recovery-rtc-negotiation.test.ts`, `tests/node/replay-recovery-responder.test.ts`, `tests/unit/replay-recovery-transport.test.ts`.

They assert literally: both lines ignored by a legacy peer; no channel without the answer line; recovery frames still rejected by the pause parser; no command-slot consumption; refusal when `start_library_print` or `clear_hold` is absent; refusal on transport mismatch; `unavailable` on an unguarded journal; correlation echoed and unmatched replies dropped; no reply beyond the approved shape and no provenance or account detail in an `unavailable` answer; no retry after close.

Changed-file re-runs by exact path only: `tests/node/rv-911.test.ts`, `tests/node/pause-control-peer.test.ts`, `tests/node/pause-browser-signalling-client.test.ts`, `tests/node/pause-connector-signalling-client.test.ts`, `tests/node/pause-command-transport.test.ts`, `tests/node/pause-transport-contract.test.ts`, `tests/node/pause-control-session.test.ts`, `tests/unit/replay-recovery.test.ts`, `tests/unit/protocol-pause-signalling-boundaries.test.ts`, `tests/unit/protocol-string-bounds-boundaries.test.ts`, `tests/node/files-list-channel.test.ts`, `tests/node/upload-wiring.test.ts`, `tests/node/files-wiring-more.test.ts`, `tests/node/connector-rtc-bind-address.test.ts`.

## Deferred

Real browser durability, end-to-end and hardware checks stay deferred by owner decision and are not new code approval gates. One runtime behaviour cannot be proven by unit tests: creating a data channel after negotiation on an association opened with automatic negotiation disabled. That belongs to the deferred real-RTC acceptance gate, not to this slice.
