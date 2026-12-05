# Recovery RTC carrier boundary review

Scope: the integrated commit `f05bff64` ("mount the recovery RTC carrier on the control peer"), reviewed on the integration head `ca681515`. Only four questions are in scope: channel negotiation, peer lifetime, the exact admitted-handle scope used by the responder, and reply binding. The review also checks two negative claims: the carrier must not disclose whether a foreign attempt exists, and it must not fabricate a drain proof. It does not revisit the journal, the reader and inspection compositions, the browser controller or the wire schema. Earlier reviews cover those (`recovery-wire-foundation-review.md`, `recovery-reader-fence-family-review.md`, `browser-recovery-controller-family-review.md`), and this note certifies nothing beyond the carrier.

## Verdict

No blocking defect was found on the enabled path. One low-severity defect was accepted: the Connector enforces no request or outbound-buffer bound of its own on the recovery channel. There is also one nit (defense in depth), and the limitations below apply.

- Negotiation is mutual and fails closed.
- Channel lifetime is bounded by the pause peer.
- Authority is the capability the relay admitted for this exact transport, re-inspected on every frame.
- Replies echo only fields of the request.
- Foreign or unauthorized attempts all receive the same `unavailable` reply, and no journal row is read for them.
- No drain proof is produced, so inspection cannot record anything in production.

Enabled vs inactive:

| Surface                                                       | State in production                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connector offer line and `recovery-v1` channel plus responder | **Enabled.** `runAssignmentControl` always passes `recovery` (`packages/connector/src/runtime/pause-control.ts:688-691,725`), and the production browser always answers the line.                                                                                                                                  |
| Connector read path                                           | **Enabled**, for admitted capabilities carrying `start_library_print`.                                                                                                                                                                                                                                             |
| Connector inspection path                                     | **Inactive.** No `proofFor` is supplied and the production journal is unguarded.                                                                                                                                                                                                                                   |
| Browser `RecoveryTransport`                                   | **Inactive.** It is exposed through `farm-pause-control.ts:400-408` but has no production consumer. `createReplayRecoveryController` has no caller outside its own module and tests, so the controller still defaults to `unsupportedRecoveryTransport` (`apps/farm/app/utils/replay-recovery-controller.ts:151`). |

## Traced evidence

### Negotiation

- The Connector appends `RECOVERY_CHANNEL_OFFER_LINE` only when `options.recovery` is set (`packages/connector/src/webrtc/pause-control-peer.ts:316-317`). It records `#recoveryAnswered` only from the differently named answer line (`:340`), so an echoed offer does not enable the channel.
- The browser adds the answer line only when the offer carried the offer line. It derives `#recoveryOptIn` from the answer it actually transmitted, so a line that `withSdpLine` dropped for size leaves the browser opted out (`apps/farm/app/utils/webrtc/pause-control-peer.ts:387-395`). Both sides derive opt-in from the same transmitted answer, so they cannot disagree.
- The line constants are distinct SDP attributes (`packages/farm-protocol/src/pause-channel.ts:49-53`). They are not frames, so no strict legacy frame parser sees them.
- The channel is Connector-created and is created only once. `openRecoveryChannel` requires all of these: `recovery`, `#recoveryAnswered`, no existing channel, `#binding`, `#certificateMatched`, `current()` and `#peer` (`pause-control-peer.ts:392-403`). It is called only from the session's `onProofsReady` (`:138-142`), and that callback fires exactly once because of the `#remoteReady` guard (`packages/connector/src/webrtc/pause-control-session.ts:396-426`).
- Browser-created channels still close the Connector session (`pause-control-peer.ts:193-201`). The browser accepts `recovery-v1` only when it opted in, has no recovery channel yet, is `current()`, and the channel is ordered with an empty protocol and default reliability (`apps/farm/app/utils/webrtc/pause-control-peer.ts:243-266`). Any other `recovery-v1` channel falls through to the generic branch and closes the pause session as `unexpected-channel` (`:281-296`). That is fail-closed and cannot be reached when both sides agree.

### Peer lifetime

- On the Connector, inbound frames are dropped unless `this.current()` holds (`pause-control-peer.ts:413-415`). Peer `close()` replaces the handler with `noop` and closes the channel before closing the pause channel (`:490-491`). The recovery channel's `onClosed` and `onError` handlers clear only `#recoveryChannel` and never call `close()` on the peer (`:423-433`).
- When `relay.openPeer` refuses the transport, the runtime throws inside `onProofsReady` (`packages/connector/src/runtime/pause-control.ts:733-744`). `pauseSynchronous` propagates the throw (`pause-control-session.ts:120-128`) and the session closes. The channel created a moment earlier is closed synchronously, before any inbound frame can be delivered.
- On the browser, the transport ends on channel close or error. Its error handler closes only the recovery channel (`apps/farm/app/utils/webrtc/replay-recovery-transport.ts:40-48`). `negotiated()` re-evaluates opt-in, the certificate match, the binding, `current()` and `proofsReady` on every use (`apps/farm/app/utils/webrtc/pause-control-peer.ts:256-262`). Peer close detaches the handlers and closes the channel (`:668-675`). `recoveryTransport()` is gated again by the peer (`:645-650`), the signalling client (`apps/farm/app/utils/webrtc/pause-signalling-client.ts:454-457`) and `ready` state on the control (`apps/farm/app/utils/webrtc/farm-pause-control.ts:400-408`).

### Admitted handle scope

- The responder is bound to `this.#binding.transport_id` when the channel is created (`pause-control-peer.ts:409-412`). It resolves `admittedHandle(transportId)?.current` again on every frame (`packages/connector/src/webrtc/replay-recovery-responder.ts:47`). The runtime supplies `relay.admittedHandle` (`runtime/pause-control.ts:688-691`). That function returns the handle only for a live, unsealed relay peer whose snapshot is still current (`packages/connector/src/control/pause-command-relay.ts:786-790`).
- The snapshot is recomputed from a fresh clock sample each time, so expiry and revocation yield `undefined` (`packages/connector/src/auth/pause-capability.ts:526-530`).
- The relay peer for that transport id can only be the peer that opened the channel. `openPeer` refuses a live duplicate id (`pause-command-relay.ts:653,719`), a refusal closes the opening peer (see Peer lifetime), and admission checks the capability's `control_binding_sha256` against the binding challenge (`pause-capability.ts:443-444`).
- Authority fields come one to one from the snapshot. `origin` is the capability's own claim, and the two booleans come from the verified action list (`replay-recovery-responder.ts:48-82`). Nothing is taken from the frame.

### Reply binding and existence disclosure

- A read reply echoes only `request_id`, `transport_id`, `seq` and `attempt` from the decoded request (`packages/connector/src/control/replay-recovery-reader.ts:42-55`). The read is authorized only when the authority's `transport_id` equals the request's and all eight principal fields equal the attempt's (`:56-76`).
- The journal is not read until authorization passes, and every failure path returns the same `unavailable` shape: authorization, missing provenance, provenance mismatch, outcome mismatch and any thrown error (`:77-109`). A foreign, absent or unauthorized attempt therefore cannot be told apart from another, either by the reply or by journal access.
- The responder stays silent only on non-string input or a decode failure (`replay-recovery-responder.ts:85-92`), and both depend on the request alone. The 4 KiB, depth and value bounds are enforced on input by `readWire` (`packages/farm-protocol/src/replay-recovery.ts:150-158`).
- Correlation matching belongs to the browser controller. The transport adds no matching or retry of its own (`replay-recovery-transport.ts:29-38,49-72`).

### Drain proof

- The runtime passes no `proofFor` (`runtime/pause-control.ts:688-691`), so the responder omits `proof` (`replay-recovery-responder.ts:101-108`).
- `recordReplayInspection` returns `null` for an unguarded journal or a journal without `consumeProof` (`packages/connector/src/control/command-journal.ts:1815-1823`). For a fresh record it also requires `input.proof` (`:1889`). The production journal is unguarded because `guardedDriverFor` has no production caller (only its declaration in `runtime/pause-control.ts:156,239,508`). The mounted inspection therefore answers `unavailable` without writing anything and releases no hold.
- The responder neither registers nor synthesizes a proof.

## Accepted findings

### F1 (Low, enabled): no Connector-side bound on the recovery channel

`openRecoveryChannel` (`packages/connector/src/webrtc/pause-control-peer.ts:413-422`) runs the responder synchronously for every inbound frame and sends every reply. It keeps no frame counter, has no pending or rate limit and does not check `bufferedAmount()`. The pause channel's `sendWire` does check the buffer (`:439-463`).

The only request budgets are browser-side: eight reads, one pending request and the five-second deadline (`replay-recovery-controller.ts`), plus the browser transport's 256-value sequence space (`replay-recovery-transport.ts:52-57`). The project rule keeps safety enforcement in the Connector, and nothing on the Connector stops a peer that skips the browser controller.

Reproduction (source-level):

1. Complete the pause handshake with a verified peer that answered the recovery line. No admitted capability is needed.
2. Send N well-formed `control.recovery-read` frames on `recovery-v1` and do not drain the replies.
3. Each frame yields one `unavailable` reply (`replay-recovery-reader.ts:78`).
4. For an admitted capability with `start_library_print` and matching scope, each frame also runs up to four synchronous journal reads (`:79-104`) on the Connector event loop.
5. N is limited only by the session lifetime and SCTP flow control.

Impact: resource pressure on the Connector process that shares the event loop with the pause path. No command is dispatched, nothing is disclosed across scopes and no hold is changed. Severity is Low because a peer must already hold a verified, current control session.

Smallest responsible fix, in `pause-control-peer.ts` only:

- Count inbound recovery frames per channel, and close only the recovery channel once the count exceeds `MAX_PAUSE_CHANNEL_SEQUENCE + 1`, the same sequence space the browser uses.
- Before `sendMessage`, drop the reply and close only the recovery channel when `bufferedAmount() + byteLength(reply)` would exceed a small multiple of `MAX_REPLAY_RECOVERY_WIRE_BYTES`, mirroring `sendWire`.
- Add one node test asserting that the pause channel stays open when the recovery channel is closed by either limit.

### N1 (Nit, defense in depth): authority via the relay, not the session gate

The responder calls `relay.admittedHandle(transportId)` directly (`runtime/pause-control.ts:690`, `replay-recovery-responder.ts:47`). The file path uses the session getter instead (`pause-control-peer.ts:227-235`). That getter also requires `#notified` and session `current()`, and it re-checks `capability.transport_id` and `capability.control_binding_sha256` against this peer's binding (`pause-control-session.ts:241-249`).

Today the two are equivalent, for the uniqueness reasons given under Admitted handle scope, so this is not a defect. Passing `admittedHandle: () => this.#session.admittedHandle` into the responder would make the binding-hash check local instead of depending on relay map invariants.

## Rejected candidates

- _The recovery channel could re-open after closing._ It cannot: `onProofsReady` fires once (`pause-control-session.ts:396-426`).
- _Browser and Connector could disagree on opt-in after the SDP size limit drops the answer line._ They cannot: both read the same transmitted answer (`apps/farm/app/utils/webrtc/pause-control-peer.ts:392-395`, `packages/connector/src/webrtc/pause-control-peer.ts:340`).
- _Recovery frames could reach the pause parser or a command slot._ They cannot: the separate channel has its own `onMessage`, and nothing calls `#session.receive` or `onData` from it (`pause-control-peer.ts:413-422`).
- _An idempotent replay returns a previously recorded inspection receipt without a proof_ (`command-journal.ts:1863-1887`). This needs a guarded journal, which is test-only today. It is the approved existing behaviour of the composition and was not introduced by this commit.

## Limitations

- Tests were not executed. This worktree has no `node_modules`: `node --test tests/node/replay-recovery-responder.test.ts tests/node/replay-recovery-rtc-negotiation.test.ts` failed at module load, and `vitest` is absent. A dependency install was not performed for a source-only review. The three new test files were not read for adequacy. Lint, typecheck and build were not run.
- Real RTC behaviour is deferred to the owner's final acceptance gate: creating a data channel after negotiation on a `node-datachannel` peer with `disableAutoNegotiation: true` (`pause-control-peer.ts:179`), and browser `ondatachannel` delivery of that channel. Browser, E2E and hardware checks are prohibited until the project is declared complete.
- The browser transport gives the controller no close signal. A request pending when the channel closes ends only at the controller's five-second deadline. That path is inactive because nothing consumes the transport.
- Navigation used bounded `grep` and `sed` over the cited files. Gortex was not available in this session, so references outside the traced call chains were not exhaustively enumerated.
- Reviewer family: this review was produced by a single Claude (Anthropic) Opus reviewer. No other reviewer family was invoked or substituted, so independence from the authoring family is not established by this note alone.
