# Positive negotiation for advisory RFID offers

## Decision

This design closes the negotiation prerequisite in `d34257b4db40a0e25373912cdfc6e6fa26cbd3ab`, [RFID offer delivery](rfid-offer-delivery.md). It does not implement negotiation. Source inspected at `383c4efcc2debce76c609283dd1e0d5d1ea82123`.

No existing RFID negotiation exists. Add one bounded handshake on the existing read-only status channel: the Connector advertises an exact DCEP protocol token; a supporting browser acknowledges it after both RTC proofs. Absence means off. Keep the channel label, signed session binding, signalling JSON, registration JSON, and legacy status serialization unchanged. This is a proposed code addition, not an existing supported flag.

## Source evidence and excluded routes

- `packages/farm-protocol/src/rtc-session-binding.ts`: `RtcSessionBindingV1` and `V2` are strict. Both bind transport, farm, agent, account, browser key, credential, nonces, SDP hashes and DTLS fingerprints with `commands_enabled: false`; V2 adds assignment-set metadata. Neither has an RFID feature. Do not extend these signed objects for negotiation.
- `packages/farm-protocol/src/pairing.ts`: `PairingStartRequest` is strict; version and platform describe enrollment, not browser support. `agent.ts` exports strict `AgentSync`/`AgentSyncResponse`, with no advisory offer capability. Printer detail capabilities in `printer-detail-stream.ts` describe printer reads, not this extension. Registration and heartbeat metadata cannot establish this browser session's consent.
- `packages/farm-protocol/src/signalling-socket.ts`: `SignallingClientControl` has strict `browser.begin`, `connector.begin`, attach and proof variants. `rtc.binding` carries the existing binding. `authenticated-signalling.ts` has strict offer/answer/ICE/close payloads. Browser `authenticated-signalling-client.ts` opens `open3dfarm.signalling.v1`. No guessed hello or extra join field is safe.
- Connector `webrtc/readonly-peer.ts` creates `readonly-proof-v1` and `readonly-fixture-status-v1`; application input is bounded before detail dispatch or `ReadonlyRtcSession.receiveApplication`. Browser `apps/farm/app/utils/webrtc/readonly-peer.ts` accepts the status channel by label and absence of an existing application channel; it does not inspect its protocol. Unknown channels close the peer as `unexpected-channel`. The optional `camera-purpose-v3` exception owns camera proofs and is not an RFID transport.
- `channel.ts` permits optional numeric `protocolRevision`; `version.ts` currently defines revision 1, and the browser displays compatibility metadata. No revision establishes mutual support. Changing it would also change legacy JSON. Do not infer support from `connectorVersion`.

## Exact proposed wire contract

Connector channel creation retains label `readonly-fixture-status-v1`, reliable ordered delivery and the existing stream allocation. Add DCEP protocol UTF-8 string `open3dfarm.rfid-offers.v1` (25 ASCII bytes). This token means the Connector implements this entire handshake, the reviewed offer DTO and per-session legacy projection. It is unrelated to the WebSocket subprotocol or SDP binding version. Reserve the channel before the offer, as today; no renegotiation.

The old browser's label branch ignores DCEP protocol and consumes ordinary status. Thus advertising this token changes transport metadata, but sends no unknown JSON field or message to an old strict parser. Do not create an additional channel. The installed native dependency is pinned to `node-datachannel` 0.33.7; its declarations are absent in this checkout. Implementation must first verify that its channel initialization exposes the standard DCEP protocol string and passes it unchanged. Do not guess an option, cast around missing types, upgrade the dependency, or substitute SDP munging. If that check fails, this design remains blocked and offers stay off.

After `ReadonlyRtcSession` is verified, the new browser checks the actual application channel's `protocol` for exact equality. Only on this token does it send the following exact string once on that same channel:

```json
{ "t": "rfid.offers.accept", "v": 1 }
```

This is 32 ASCII/UTF-8 bytes including braces, with no newline. Proposed DTO `RfidOffersAccept = z.strictObject({ t: z.literal('rfid.offers.accept'), v: z.literal(1) })`; recognition additionally requires exact wire equality. No arbitrary JSON parsing or permissive field stripping. No acknowledgment is sent on empty, unknown or future protocol tokens, before proofs, or to an old Connector.

Connector `ReadonlyConnectorPeer` recognizes this literal after `boundRtcApplicationFrame`, before printer-detail dispatch, only when its channel advertised the token and `ReadonlyRtcSession.snapshot().state === 'verified'`. Store acceptance in that peer instance, initially false. A duplicate exact acknowledgment is idempotent; it neither extends any deadline nor consumes a printer query. Wrong literals follow existing application rejection rules. No response message, timeout retry or periodic negotiation is added. The first extended snapshot itself confirms delivery; a browser may receive ordinary snapshots indefinitely.

The browser retains an instance-local record that it sent acceptance after verification. It exposes offers only with that record and the exact protocol token on its current verified channel. It resets on close, proof failure, transport replacement, view teardown or admission invalidation. Existing binding and assignment checks still apply before status is consumed. A new session always starts off; consent is never stored with enrollment or browser spool assignments.

## Delivery ownership and byte preservation

Current call path is `FarmStatusSender` in `webrtc/farm-status-sender.ts` → authenticated signalling client's `sendStatus` → `ReadonlyConnectorPeer.sendStatus` → `ReadonlyStatusQueue` → `ReadonlyRtcSession.sendGenuineStatus` → application channel. Browser channel handler → `ReadonlyRtcSession.receiveApplication` → status callback → `farm-status-feed.ts`/farm view. Keep this route.

The Connector peer is the final per-session negotiation owner. Before validation, sizing, coalescing or serialization, derive a fresh projection: always remove each material's raw `rfidEvidence`; remove inventory `rfidOffers` unless this peer accepted. Never mutate a shared runtime snapshot. Never let the global provider choose support for all subscribers. Recheck acceptance at the final queue write and discard queued extended frames on terminal state. The snapshot provider must expose enough data for separate legacy and accepted sizing; a frame already sized with offers is not a legacy fallback.

For equal inputs, sequence and metadata, the off projection must produce the exact pre-extension `JSON.stringify` bytes, including omission and property order. Preserve the existing legacy inventory fitting algorithm. No empty `rfidOffers`, false support flag, revision bump or raw evidence may appear. Raw evidence stays Connector-local even for accepted browsers; only the parent design's qualified offer projection is transmitted.

Accepted snapshots add only optional `SpoolInventory.rfidOffers: RfidDeliveryOffer[]` as defined in the parent design (0–16 strict offers, exact assignment/printer/slot, observation time and actual row). No new top-level or printer fields. Retain the 2048 UTF-8 byte and string-unit caps, worst-case sequence sizing, printer/safety priority, complete-offer omission and existing bounded backpressure. Browser parsing requires the reviewed inventory schema. Negotiation grants no farm membership, assignment, principal, printer scope or provisioning permission. Offers remain advisory; existing explicit selection and confirmation guards retain authority. Degraded mode stays read-only. No journal outcome read/release, HTTP printer fallback or automatic command retry is introduced.

## Literal compatibility and rollback

| Connector                   | Browser                            | Result                                                                       |
| --------------------------- | ---------------------------------- | ---------------------------------------------------------------------------- |
| Old, empty protocol         | Old                                | Existing status bytes and behavior.                                          |
| Old, empty protocol         | New                                | Browser sends no acceptance; legacy bytes; offers off.                       |
| New, token advertised       | Old                                | Old label handler ignores protocol; no acceptance; legacy bytes; offers off. |
| New, token advertised       | New, acceptance omitted            | Legacy bytes indefinitely; offers off.                                       |
| New, token advertised       | New, exact acceptance after proofs | Offers permitted only for this verified session and assignment set.          |
| New, unknown protocol token | New                                | No acceptance; offers off.                                                   |
| Connector rolled back       | New                                | New connection has empty protocol; no acceptance; legacy bytes.              |
| Browser rolled back         | New Connector                      | New connection receives token but sends no acceptance; legacy bytes.         |

Rollback closes existing sessions before replacement. Never reuse acceptance across processes or channels. A live session does not downgrade by silently switching parsers; close it and join again. Closing a session is not retrying a printer command.

## At most two implementation units

1. **Connector and shared protocol.** Own new `packages/farm-protocol/src/rfid-read-negotiation.ts`, Connector `webrtc/{readonly-peer,readonly-session,farm-status-sender}.ts`, the narrow authenticated client's peer adapter if needed, and the parent's inventory/snapshot projection. Verify pinned native protocol support before authoring the handshake. Export only the token, literal and strict DTO; keep signed binding and registration schemas unchanged. Add `tests/unit/rfid-read-negotiation.test.ts` and `tests/unit/rfid-read-negotiation-connector.test.ts`. Use code-only fake channels and literal legacy golden bytes: exact UTF-8 lengths, token creation, before-proof rejection, wrong/extra fields, duplicate acceptance, old-browser silence, two simultaneous peers with opposite support, raw evidence removal, queue invalidation, 2048-byte escaping boundaries and legacy inventory fitting. No native peer, service or hardware startup.
2. **Browser.** Own `apps/farm/app/utils/webrtc/readonly-peer.ts` and a narrow session-local helper if needed. Depend on unit 1's reviewed contract; wire the verified callback and farm observation gate without changing authority or storage. Add `tests/unit/rfid-read-negotiation-browser.test.ts` using fake channels and proof callbacks. Prove every compatibility/rollback row, exact one-time acknowledgment, unknown-token silence, no before-proof send, no carryover after replacement and suppression of unsolicited offers. Preserve existing rejection of unknown channels. Run only these exact changed test paths; any additionally changed existing test file must be selected explicitly and retain all assertions.

Native gates own lint, typecheck and build. This design-only change runs no unit tests because it changes no executable code. Browser, e2e, integration, database, hardware and final acceptance checks remain deferred. Existing parent matching, freshness and confirmation requirements remain prerequisites, not outcomes of negotiation.

## Inspection limits

Gortex symbol navigation failed with `search_symbols: context deadline exceeded`; bounded `rg`, source reads and immutable Git reads supplied the evidence. No index, daemon, service, simulator or host setting changed. This proves old browser source ignores protocol; it does not claim native DCEP interoperability was exercised. Pinned-library option verification is an explicit first implementation gate, and failure leaves delivery disabled.
