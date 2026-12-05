# Legacy-safe inventory negotiation

## Decision and implementation boundary

Design prerequisite only. Expanded inventory remains unmounted. The current
protocol has no extensible browser support field. A new field in `browser.begin`,
a new unsolicited server frame, or a new DCEP channel can terminate a legacy
session. A metadata GET cannot prove what the actual WebSocket backend supports.
Browser WebSocket constructors accept a URL and subprotocols, not arbitrary HTTP
headers. Do not copy the Node Connector header API into the browser.

The smallest implementable negotiation uses the actual socket's selected
subprotocol plus the existing Connector support-header convention. It requires
a bounded fresh legacy read connection after a failed opt-in upgrade. Without
that read-only reconnect, transparent new-browser/old-server compatibility is a
real blocker. This document selects that reconnect explicitly. It never retries
a command, reuses an uncertain command, or grants HTTP/TURN command fallback.
No carrier may mount until the literal matrix below passes with fake sockets.

## Source trace

| Source                                                                                                      | Current behavior and consequence                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/farm/app/utils/webrtc/authenticated-signalling-client.ts`, `browserSocket` and browser begin callback | Calls `new WebSocket(target, 'open3dfarm.signalling.v1')`; checks exact `socket.protocol`. Restricts same host, exact browser endpoint, no query/hash/credentials. Sends existing begin fields only.                                                                                                                                                  |
| `apps/farm/server/services/signalling-websocket-boundary.ts`, `inspectSignallingUpgrade`                    | Inspects original Node upgrade request and raw headers; rejects duplicate headers and requires the entire `sec-websocket-protocol` value to equal the mode's token. A comma-separated legacy/new offer fails today. Origin, cookie/session, size, connection and authentication-carrier guards remain mandatory.                                      |
| `apps/farm/server/services/signalling-runtime.ts`, `upgrade`, `open`, message dispatch                      | Records socket-specific state, authenticates browser session, waits for begin/proof. Reads Connector support hints from that exact upgrade. Decode uses strict protocol unions; failures close the connection. No generic extension envelope exists.                                                                                                  |
| `packages/farm-protocol/src/signalling-socket.ts`                                                           | `SignallingClientControl` and `SignallingServerControl` use strict objects. Baseline flow is browser.begin, browser.challenge, browser.proof; Connector begin/inbox challenge/inbox proof/inbox ready, then context request/attach/challenge/proof, rtc.ready, SDP/ICE and rtc.binding. No inventory support field exists in these baseline controls. |
| `packages/connector/src/cloud/authenticated-signalling-client.ts`, socket factory                           | Node `ws` constructor supplies API query, dispatch, spool and refusal-message support headers, each value `1`. Verifies selected protocol. This is a valid Connector seam, not a browser API.                                                                                                                                                         |
| `packages/connector/src/webrtc/signalling-client-channel.ts`                                                | Decodes server frames before dispatch. An old parser cannot safely receive new controls.                                                                                                                                                                                                                                                              |
| `packages/connector/src/webrtc/readonly-peer.ts`, `ReadonlyConnectorPeer`                                   | Creates readonly-proof-v1 and readonly-fixture-status-v1. Genuine status advertises open3dfarm.rfid-offers.v1 on the latter and inspects the channel's actual reported protocol.                                                                                                                                                                      |
| `apps/farm/app/utils/webrtc/readonly-peer.ts`, `ReadonlyBrowserPeer`                                        | Allows proof/status and the existing camera channel with duplicate/terminal checks. Unknown channels close the channel and the session. Never send a new label to an old browser.                                                                                                                                                                     |
| `packages/farm-protocol/src/rfid-read-negotiation.ts`                                                       | Existing token open3dfarm.rfid-offers.v1 and literal {"t":"rfid.offers.accept","v":1} establish parser support only. Preserve both.                                                                                                                                                                                                                   |

Existing strict RTC v1/v2 bindings and their signatures remain unchanged.
The current allowlists must stay strict; compatibility comes from suppressing
unnegotiated traffic, not teaching legacy peers to ignore arbitrary traffic.

## Exact opt-in contract

These are selected future constants, not exports already present in source.
Reuse the service header and frame names selected in
[inventory-service-provenance-seam.md](inventory-service-provenance-seam.md).

| Constant                                    | Exact value                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `EXPANDED_INVENTORY_SIGNALLING_PROTOCOL`    | `open3dfarm.inventory-signalling.v1`                                                                        |
| Legacy signalling protocol                  | `open3dfarm.signalling.v1`                                                                                  |
| `EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER` | `open3dfarm-expanded-inventory-service`, exact value `1`                                                    |
| `EXPANDED_INVENTORY_CHANNEL_LABEL`          | `readonly-inventory-v1`                                                                                     |
| `EXPANDED_INVENTORY_CHANNEL_PROTOCOL`       | `open3dfarm.inventory-read.v1`                                                                              |
| `EXPANDED_INVENTORY_ACCEPT_WIRE`            | `{"t":"inventory.read.accept","v":1}`                                                                       |
| New strict server control                   | `rtc.inventory-support` with literal `{"v":1,"t":"rtc.inventory-support","transport_id":"<admitted UUID>"}` |

Use a single offered protocol per attempt. The new server accepts exactly either
legacy or opt-in for read-only endpoints, selects/echoes that same token, and
records the selection on the native request/connection. Never weaken the pause
or configuration protocol modes. Never infer selection from an HTTP GET, a
caller-supplied boolean, another connection, or a cached successful connection.
Verify the native upgrade adapter actually echoes the chosen token.

New clients first attempt the opt-in token. On upgrade failure or wrong selected
protocol, dispose that socket and make at most one fresh legacy connection using
the existing URL, authentication and proof flow. Do not send begin until the
selected token is checked. Legacy selection permanently disables extensions for
that connection. Do not reconnect after an authenticated extension refusal,
revocation or malformed control to try to recover expanded access. Browser APIs
may hide HTTP failure reasons; fallback must not depend on reading status 403.
Keep timeout/capacity bounds and cancel both attempts on user/session teardown.

The Connector also sends the exact service support header. New protocol selection
proves server parser support to that Connector; the header proves Connector parser
support to the server. Legacy selection means no new frame in either direction,
even if an old server silently accepted the unfamiliar header. Old clients still
offer only the legacy token and receive exactly baseline controls.

Only after both authenticated endpoints are attached to the same admitted v2
transport, both selected opt-in, and the Connector header equals 1 may the server
send `rtc.inventory-support` to each endpoint. This means both peer parsers and
the server support this version; it grants no role. Reject wrong transport IDs,
duplicates and out-of-state controls. The browser's opt-in selection promises
support for this strict new control; legacy parsers never see it. All existing
first frames remain unchanged. No extra fields go into begin, ready or binding.

The service challenge/proof and purpose observation carriers are permitted only
after that mutual support control and existing admission checks. Use the strict
challenge/proof contract in the service provenance note and the authenticated
observation contract in
[inventory-authenticated-observation-adapter.md](inventory-authenticated-observation-adapter.md).
Define the remaining observation carrier in the next wire unit, with strict size,
state and correlation checks; this note does not claim that carrier exists.

## Statechart and channel lifetime

```text
fresh -> opt-in upgrade -> exact selected token -> unchanged begin/proof/binding
      -> failed upgrade -> dispose -> one legacy upgrade -> ordinary read only
admitted opt-in + both peer hints -> rtc.inventory-support -> support known
support known + current authenticated purpose observation
  + exact admitted v2 binding/assignments + exact local service -> eligible
eligible -> Connector creates readonly-inventory-v1 / open3dfarm.inventory-read.v1
  -> browser checks same local eligibility, label/protocol/ordering, sends ACK
  -> Connector checks exact ACK and current eligibility -> bounded inventory reads
any expanded invalidation -> close inventory channel/session, abort work,
  clear browser cached rows/cursors/review evidence -> ordinary read if still valid
base admission invalidation -> close whole read session using existing lifecycle
```

Do not create even an idle inventory channel before eligibility. ACK means only
that the browser parser accepts the selected protocol. It cannot populate role,
service, issuer pins, binding or authority. Check the opaque authenticated new
purpose observation before creation, on ACK, before every request and after every
await immediately before delivery. Bind the channel to exact transport, binding
digest, assignment/printer/service, provider identity and local generation.
Never use the role field of an RTC peer as farm membership.

Expiry, role downgrade, membership/session/key/credential revocation, assignment,
service/provider generation changes, purpose pin invalidation or uncertain clocks
latch expanded state closed. Cancel deadlines/subscriptions on teardown. Discard
pending responses and late callbacks, snapshots, cursors and browser cached rows.
Re-enable only through fresh authenticated observation and a newly gated channel;
never revive an old ACK. Server outage cannot extend the retained deadline.
Filter expanded RFID separately using the same authority; RFID parser support
alone must not expose expanded rows to a legacy browser.

Known inventory refusal, invalid observation or expired observation on an opted-in
session closes expanded state only and leaves ordinary status/eight-row reads
available while base admission is valid. Do not route these expected refusals to
the generic fatal decoder. Unknown signalling frames and unknown DCEP labels
retain existing fail-closed behavior and grant nothing. Thus unexpected traffic
may close the base session; expected expanded refusal must not do so.

## Literal mixed-version acceptance matrix

N means the next implementation; O means current source. Every row asserts
commands_enabled false and zero command fallback grants. Count frames and channel
creation calls, not merely successful parser results.

| Browser / server / Connector | Literal stimulus                                                               | Required result                                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| O / N / N                    | browser offers open3dfarm.signalling.v1; Connector offers opt-in plus header 1 | Baseline browser.challenge/rtc.ready/rtc.binding only; zero rtc.inventory-support, service frames or readonly-inventory-v1 creation on either context. Ordinary read succeeds. |
| N / O / O                    | opt-in upgrade rejected by exact old header guard; one fresh legacy offer      | Ordinary read succeeds; unchanged browser.begin bytes; zero extensions.                                                                                                        |
| N / N / O                    | browser selects opt-in; Connector selects legacy                               | No mutual support control or new channel; ordinary read succeeds.                                                                                                              |
| O / O / N                    | Connector opt-in fails; fresh legacy plus header 1                             | Header cannot cause old server support inference; zero new frames; ordinary read succeeds.                                                                                     |
| N / O / N                    | both opt-in attempts fail and both reconnect legacy                            | Ordinary read succeeds; zero new frames/channels.                                                                                                                              |
| N / N / N                    | both selected opt-in, header absent or value 0                                 | Ordinary read succeeds; zero mutual support/new service frames/channel creation.                                                                                               |
| N / N / N                    | both selected opt-in, header 1, same admitted transport                        | Exactly one strict support control per peer; no channel before authenticated purpose observation.                                                                              |
| N / N / N                    | valid support, viewer/missing/forged/wrong-purpose/expired observation         | Zero channel creation, no expanded rows/RFID; ordinary read continues.                                                                                                         |
| N / N / N                    | valid observation for different binding or service                             | Same bounded expanded refusal, no foreign lookup or channel; ordinary read continues.                                                                                          |
| N / N / N                    | valid exact observation, exact label/protocol and literal ACK                  | One channel; bounded projected reads only while authority remains current.                                                                                                     |
| N / N / N                    | ACK with extra role field, duplicate ACK, wrong protocol or pre-proof ACK      | Never grants; close expanded state; no rows. Preserve base session for recognized expanded refusal.                                                                            |
| N / N / N                    | revoke/expire during async projection, then late response                      | Abort/discard, close channel, clear browser rows immediately; no late delivery.                                                                                                |
| any                          | unsolicited unknown frame or unknown DCEP label                                | Existing fatal policy may close base session; never grants.                                                                                                                    |
| N / N / N, rolling backend   | metadata GET says new, actual WS selects legacy                                | Actual socket wins; zero extension frames/channel.                                                                                                                             |
| N / N / N, replacement       | new socket/transport after prior success                                       | Empty support/ACK/observation/cache state; no inherited permission.                                                                                                            |

## Minimum implementation ownership

1. Protocol and upgrade unit owns `packages/farm-protocol/src/signalling-socket.ts`,
   new `packages/farm-protocol/src/expanded-inventory-negotiation.ts`,
   `apps/farm/server/services/signalling-websocket-boundary.ts` and
   `signalling-runtime.ts`. Add exact token selection and per-transport support
   state without changing baseline strict fields or security gates. Exercise
   explicit changed files `tests/node/signalling-websocket-boundary.test.ts` and
   `tests/node/signalling-socket-protocol.test.ts` with literal legacy fixtures.
2. Socket-client unit owns browser `authenticated-signalling-client.ts`, Connector
   `cloud/authenticated-signalling-client.ts` and their shared
   `webrtc/signalling-client-channel.ts`. Implement bounded fresh read reconnect,
   cancellation and selected-protocol evidence. Use exact changed
   `tests/node/browser-signalling-client.test.ts` and
   `tests/node/connector-signalling-client.test.ts`. This depends on unit 1.
3. Carrier/channel unit owns both `webrtc/readonly-peer.ts` implementations,
   purpose service/observation adapters and inventory session dispatcher. It
   depends on the first two units and the authenticated observation foundation.
   Add exact fake-channel tests for the matrix and invalidation; leave the
   provider, projection, command gates and legacy RFID constants intact.

These are sequential contracts, not permission to mount an incomplete carrier.
No native DCEP, browser, hardware, integration or rolling deployment was exercised
by this documentation change. Native lint/typecheck/build gates remain separate;
final integration/security/e2e acceptance stays deferred under repository policy.

## Evidence and limits

Bounded source reads establish the strict legacy rejection and the available Node
header convention. Gortex symbol navigation timed out; bounded text searches were
used without indexing or changing tooling. The matrix is required future test
coverage, not a claim that tests ran. A fake handshake adds no evidence beyond
the explicit old equality check, so none was run. The opt-in protocol, support
control, reconnect behavior and channel constants above require implementation.
