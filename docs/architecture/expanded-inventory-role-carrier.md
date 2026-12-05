# Current farm role for expanded inventory reads

## Decision and scope

Design only. The owner decision at7722 permits expanded RFID delivery, inventory
pages, search, and current-row reads for current operators, admins, and owners.
Viewers retain the existing eight-row inventory summary. This supersedes the
pending visibility decision in [the picker proposal](full-spoolman-read-picker.md),
but does not activate its unmounted handler. `commands_enabled` remains false.

The minimum addition is a purpose-specific, server-signed current-role attestation
beside the existing RTC binding. It is neither a command grant nor a general
capability system. Keep the existing read session, assignment references, provider,
projection, and bounded selector. No arbitrary URLs, extra Spoolman fields,
history, writes, commands, HTTP browser fallback, or hardware activity are added.

## Actual authority and transport path

`PostgresSignallingAuthorization` in
`apps/farm/server/storage/postgres-signalling-authorization.ts` reads the current
account session, browser key, farm membership, Connector credential and active
assignment set. Its membership query selects `role` and `revoked_at`, but accepts
owner, admin, operator, and viewer for ordinary signalling. That acceptance cannot
prove expanded inventory eligibility. Extend this trusted read to return the
current role and a bounded observation budget for the dedicated attestation.
Never accept role, account, service, or session authority from a browser request.

`SignallingCoordinator` in `apps/farm/server/services/signalling-coordinator.ts`
revalidates after SDP hashing, constructs `RtcSessionBindingV2`, and invokes both
endpoints' `bindReadOnly`. `signalling-runtime.ts` carries this admitted context.
This server construction is not an issuer signature over farm role. The existing
RTC signatures are browser and Connector proofs of possession over the binding.
`role: browser` and `role: connector` identify RTC peers, not farm membership.

`packages/farm-protocol/src/rtc-session-binding.ts` defines strict v1/v2 objects.
They bind account, key, browser public key/thumbprint, farm, agent, credential,
nonces, origin/audience, SDP hashes and DTLS fingerprints; v2 adds assignment
count/digest. Neither includes farm role or service. Both expire within 30 seconds.
Adding fields to either existing strict version breaks peers and does not create
server authority. Preserve both versions and their proof encodings unchanged.

`ReadonlyConnectorPeer` in `packages/connector/src/webrtc/readonly-peer.ts` creates
`readonly-proof-v1` and `readonly-fixture-status-v1`. `ReadonlyBrowserPeer` in
`apps/farm/app/utils/webrtc/readonly-peer.ts` accepts those channels and closes
unexpected ones. `ReadonlyRtcSession` in
`packages/connector/src/webrtc/readonly-session.ts` verifies identity/binding,
checks the admitted assignments and closes on binding expiry. Its application
receive path does not currently dispatch `spool.read`. `RfidOfferNegotiation`
only consumes an exact acceptance literal on the actual RFID protocol after
verification. That ACK proves parser support, never farm role or read authority.

## Separate attestation, narrowly bound

Define one new strict, versioned canonical signed object with a domain separator
for expanded inventory current role. Use the project's Ed25519 canonical signing,
bounded JSON and independently pinned issuer-key patterns. The server signing key
must be provisioned and authenticated to the Connector for this explicit purpose.
A key received from the browser, or a key trusted only for API commands,
configuration, pairing, or `clear_hold`, is insufficient. Existing API envelope
and configuration issuer code are implementation patterns, not reusable grants
or implicit trust in this new purpose. Signing and pin distribution remain an
implementation prerequisite; this document creates no key or trust configuration.

The closed payload contains only these claims:

- Version, fixed purpose, issuer, bounded key ID, random attestation ID,
  issue time and expiry, with `commands_enabled: false`.
- Current `farm_role`, restricted to `operator`, `admin`, or `owner`, derived
  from the same fresh authoritative session/membership read as admission.
- Exact account ID, browser key ID and thumbprint, farm ID, agent ID,
  Connector credential JTI/fingerprint, and RTC transport ID.
- Hash of the complete canonical admitted v2 binding. This pins both public
  keys, nonces, origin/audience, SDP and DTLS identities and assignment digest.
- One assignment ID and printer key from that current assignment set, one
  configured service ID, and a server-owned authorization observation generation.

The envelope adds only the signature. Use existing primitive ID, digest and
signature constraints. Bound its complete UTF-8 wire form to 2048 bytes before
JSON parsing or key import, reject unknown/duplicate fields, and sign all claims
with the purpose-specific domain separator. Do not include cookies, bearer
credentials, source addresses, printer commands or raw upstream rows. One object
authorizes only that assignment/service on that RTC session. The browser cannot
substitute another assignment in the same digest or choose a source by service ID.

The server must resolve the service from authoritative assignment/configuration
state and bind it explicitly. If that resolution is absent, ambiguous or not
available to the current signalling reader, issue nothing. The Connector must
also compare the service against its own active configuration. This is a required
new integration seam, not a claim that today's reader already returns service.

Issue only after the final current-authority check and binding construction.
Expiry is at most the minimum of binding expiry, credential/session validity,
current-role observation budget and issue time plus 30 seconds. Never refresh a
role proof solely from cached peer state. The Connector validates signature,
issuer pin/purpose, all exact bindings, local assignment and service, issue time,
expiry and current session state before opening inventory access. Derive a
monotonic deadline on receipt and also reject wall-clock expiry or future issue
time. Clock uncertainty denies expanded access; it must not enlarge the window.

## Compatible delivery and negotiation

Add an explicit optional signalling extension with strict new message schemas
and positive support on both signalling endpoints. Deliver the signed object
through that extension to the admitted Connector and browser. Do not append it
to old bindings, old proof envelopes, existing status frames or RFID ACKs. Bound
pending extension frames and reject unsolicited/duplicate replacements. Until
both endpoints advertise support, emit only today's messages.

After verified v2 admission, upgraded peers may use one explicitly negotiated
inventory protocol on a dedicated ordered RTC application channel. Add its label
to both peer allowlists only after signalling support and valid attestation are
established. A new channel on an old browser would otherwise close its session.
The exact new support token, channel label and ACK must have a separate strict
protocol definition and compatibility tests before activation. A browser ACK
only establishes support. Each request still passes Connector authority checks.
RFID's current protocol token and ACK remain unchanged and confer no expanded
access. Gate expanded RFID delivery on this same verified role state separately
from RFID parser support, including the existing delivery path.

| Browser / Connector                                  | Result                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------ |
| Legacy / legacy                                      | Existing status and eight-row summary only.                              |
| Upgraded / legacy                                    | No extension/channel sent without peer support; legacy reads continue.   |
| Legacy / upgraded                                    | Preserve legacy protocol; strip expanded RFID and reject expanded reads. |
| Upgraded / upgraded, viewer or missing/invalid proof | Eight-row summary; no expanded rows or RFID.                             |
| Upgraded / upgraded, current eligible proof          | Bounded reads for the exact attested assignment/service.                 |

A v1 binding remains usable for existing reads but cannot authorize expanded
inventory. An upgraded Connector must filter expanded RFID even if an old peer
accepts the RFID parser protocol. Malformed extension handling must neither
silently authorize nor downgrade an expanded request into an unrestricted read.

## Provider provenance and prepared session

`createSpoolInventoryReadSession` in
`packages/connector/src/spoolman/inventory-read-session.ts` is callable locally
but explicitly unmounted. Its injected `context`, `currentContext`, `observation`
and `project` are trusted integration inputs, not remote authority. After the
checks above, a dispatcher may construct one session per exact authorized scope,
using the admitted peer identity and current view generation. Recheck authority
before dispatch and after asynchronous work, immediately before sending.

Use `createSpoolmanProvider` in
`packages/connector/src/runtime/spoolman-provider.ts`, specifically
`consumeCurrent({ farmId, serviceId }, consumer)`. It requires current
`observed-exhaustive` qualification and returns source-owned rows while checking
`isCurrent()` after consumption. A serialized snapshot, summary clone, descriptor,
or injected array cannot establish completeness. The existing
`runtime/rfid-offer-provider.ts` demonstrates qualification lifecycle/generation
checks, but its RFID output is not inventory authority. Keep the provider identity,
lifecycle, generation and observation interval with the local session; none is a
browser-supplied claim. Use `projectSpoolSummary` from
`packages/connector/src/runtime/spool-inventory.ts` and the existing strict
`SpoolSummary` projection. Never fetch upstream in response to a page request.

The prepared selector binds farm/agent/assignment/printer/service, peer identity,
view generation and provider identity. It does not itself check signed role,
provider generation or immediate idle revocation. The dispatcher must supply
those checks and close/abort on invalidation. No provider adapter is mounted by
this design. Missing exhaustive provenance returns unavailable without exposing
partial rows as complete inventory.

## Lifetimes and invalidation

Revoked membership, downgrade to viewer, session/key/credential revocation,
assignment changes or issuer-pin invalidation revoke expanded reads and RFID.
The server's current-authority revalidation must invalidate the attestation and
notify the Connector through the authenticated signalling lifecycle. Close the
inventory session, abort pending work, discard its snapshot and cursors, and
invalidate outstanding RFID offers and browser current-row review evidence.
Never let the old proof restore access after a reconnect or later role upgrade.

A signed observation cannot guarantee instantaneous revocation during a server
outage. Expanded access must stop when current-authority revalidation is lost
or its budget expires, at latest at the original attestation/binding deadline.
No offline renewal or grace period is permitted. Legacy read-only degraded
behavior follows its existing lifetime rules. Safety remains in the Connector.

Service/configuration replacement, provider lifecycle/generation change or loss
of exhaustive freshness invalidates the local read session even if service ID
is unchanged. Farm/view/assignment changes do likewise. New service observations
must not inherit cursors, offers or reviewed spool IDs from the old generation.
Expiry cannot be extended by browsing, cursor use, an ACK, or a current-row read.
A fresh proof requires a new authorized session; no in-place proof replacement
may revive consumed cursors. Late replies and offers are discarded by peer,
view, scope, service and generation checks on both sides.

Preserve `spool-inventory-read.ts` bounds: 2048 UTF-8 bytes for each request and
reply, strict page/row variants, one or two rows per page, existing `SpoolSummary`
with required positive safe `spoolId`, NFC trimmed search of at most 64 UTF-16
units and 256 UTF-8 bytes without controls/surrogates, and 43-character opaque
cursors. The selector retains at most 10000 rows and 4 MiB of projected JSON,
one pending read and a two-second pending deadline. Its snapshot freshness is
30 seconds from the original observation, further shortened by authorization
expiry. Cursor state is local, single-use, query/limit-bound and peer/scope-bound.
Pagination retains frozen browse rows; current-row reads obtain current evidence.
A changed or missing row invalidates review, never authorizes a write. Do not
replace these bounds with the larger proof-channel or API-query limits.

## Implementation proof required before activation

Existing exact test files identify the relevant seams. They are evidence targets,
not claims that current tests cover the proposed carrier:

- `tests/unit/protocol-rtc-session-binding-boundaries.test.ts`: unchanged strict
  v1/v2 wire compatibility; new carrier needs its own exact schema/signature file.
- `tests/node/signalling-reader-policy.test.ts` and
  `tests/node/signalling-coordinator.test.ts`: current role, service resolution,
  final revalidation and delivery. Add eligible roles, viewer/downgrade, stale
  observation, unsupported peer and cross-binding denial cases locally.
- `tests/node/readonly-rtc-session.test.ts` and
  `tests/unit/rfid-offer-protocol.test.ts`: preserve peer proofs and legacy ACK;
  prove ACK alone cannot enable expanded inventory. Add exact transport tests
  for all four mixed-version combinations and independent channel negotiation.
- `tests/unit/spool-inventory-read-contract.test.ts` and
  `tests/unit/spool-inventory-read-session.test.ts`: preserve byte/search/page,
  cursor, timeout and current-row behavior; add authority expiry/revocation,
  wrong account/browser/farm/agent/assignment/service and post-await invalidation.
- `tests/unit/spoolman-provider.test.ts` and
  `tests/unit/rfid-offer-provider.test.ts`: preserve exhaustive provenance and
  lifecycle invalidation; prove same-ID service replacement and provider generation
  changes discard cursors, offers and pending current-row evidence.

No executable change or owned unit test accompanies this document. No tests were
run, and unchanged contract tests were not replayed. Gortex status failed to
provide usable navigation within its deadline; bounded source searches and reads
supplied the trace. No index, daemon or hook settings changed. Formatting/diff
checks apply to this document only. Native lint, typecheck and build are separate
publication gates. Browser, integration, database, security, simulator, hardware
and final acceptance suites remain deferred under repository policy. This design
neither activates the feature nor satisfies those future checks.

## Runnable document evidence

The task gate executes its evidence field as a shell command. Use the following
command from the checkout root. It checks this owned document only, starts no
services and runs no unit or integration suite. It verifies whitespace and the
presence of the traced boundaries and design sections; it does not prove the
future carrier implementation or replace the test matrix above.

```sh
git diff --check && python3 -c 'from pathlib import Path; p=Path('"'"'docs/architecture/expanded-inventory-role-carrier.md'"'"'); s=p.read_text(); assert s.endswith(chr(10)); assert all(x == x.rstrip() for x in s.splitlines()); assert all(x in s for x in ['"'"'PostgresSignallingAuthorization'"'"', '"'"'RtcSessionBindingV2'"'"', '"'"'consumeCurrent'"'"', '"'"'commands_enabled'"'"', '"'"'2048'"'"', '"'"'operator'"'"', '"'"'admin'"'"', '"'"'owner'"'"', '"'"'viewer'"'"', '"'"'## Compatible delivery and negotiation'"'"', '"'"'## Lifetimes and invalidation'"'"']); print('"'"'Owned architecture document checks passed'"'"')'
```
