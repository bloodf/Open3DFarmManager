# Bounded browser inventory client review

## Verdict and revision

Two correctness findings remain open in the inactive browser inventory reader.
This is a bounded source review, not approval to mount the client or qualify a
live transport.

The reviewed revision is `d9ee2d213246`. The reviewed files are
[`spool-inventory-read-client.ts`](../../apps/farm/app/utils/spool-inventory-read-client.ts)
and its [own tests](../../tests/unit/spool-inventory-read-client.test.ts).
The imported [read protocol](../../packages/farm-protocol/src/spool-inventory-read.ts)
was read to establish parser limits. Connector dispatch, issuer behavior, and
the future peer integration are outside this review.

## Findings

### Cached actions reuse evidence across context replacement

`requestNextPage()` captures the previous search and cursor before `#start()`
checks the current context. `requestCurrentRow()` similarly captures the old
selection's spool ID. When the context changes, `#start()` clears local results
but still sends those captured values with the replacement scope.

The reproduction used the actual exported client. It loaded a page with cursor
`c` repeated 43 times and selected spool ID `7`. After replacing `serviceId`,
`requestNextPage()` sent that old cursor and search under the new service ID.
A separate run of `requestCurrentRow()` sent spool ID `7` under the new service
ID. Both observations used literal expected values and a recording transport,
not a substitute client implementation.

This violates the association between cached review evidence and its context.
It does not demonstrate an unauthorized Connector operation. A correction must
validate the current context before deriving an action from cached state and
must refuse to transfer cached inputs to another context.

### Context invalidation leaves visible rows and pending work

The `state` getter returns cached results without revalidating the context.
After the send promise settles, the client checks context again only when a
reply or another checked operation arrives. `#start()` returns `busy` before
checking context when a request remains pending. The timeout callback finishes
with `timeout` without clearing results or checking authority expiry.

Direct calls to the exported client confirmed these cases:

- After loading spool ID `1`, replacing `localGeneration` left that row in
  `state.rows`.
- After a send settled, removing the context left the request pending. A new
  explicit page request returned `busy` until the deadline callback ran.
- After loading a row and starting another request, advancing time beyond
  authority expiry and firing the deadline returned `timeout` and retained the
  old row.

A correction needs an explicit parent invalidation contract, validation before
exposing cached results, and context-aware closure of pending requests. The
future integration must deliver revocation and context changes even when no
reply arrives.

## Bounded checks

The reviewed code compares request ID, all five scope fields, transport
identity, transport generation, local generation, peer, provider, authority
handle identity, role, and authority expiry. Only one request can be pending.
Wrong request IDs and wrong transports do not apply results. A matching request
ID with a foreign scope resets results. Reply kinds and requested row IDs are
checked before applying data. Replies without a pending request are ignored.

The imported strict schemas limit pages to two rows and frames to 2,048 UTF-8
bytes. The receive path checks both string length and encoded byte length.
Searches have a 64-character and 256-byte bound, normalization and control
character checks. Cursors have exactly 43 URL-safe characters. The client uses
a 5,000 ms deadline, does not retry, and clears its cursor on `invalid-cursor`.
The cursor's server-side lifetime is outside this review.

The client exposes page, next-page, current-row, selection, and local lifecycle
operations. Source inspection found no URL navigation, browser history, HTTP
fallback, write, or printer-command path. Parsed replies do not establish role
authority. The client requires a separate parent-provided authority handle and
checks it against the current context. Issuance and authenticity of that opaque
handle remain the parent's responsibility and are not proven by this client.

## Validation and limitations

The exact command `vitest run tests/unit/spool-inventory-read-client.test.ts`
reported one test file and 42 passing tests for the reviewed revision. Existing
dependencies were reused through temporary resolution configuration. The
reproductions above imported the real TypeScript client and its real parsers.

The existing tests cover malformed and oversized replies, excess rows, wrong
request and transport, foreign scope, timeout and late replies, reconnects,
send failures, and context changes during send settlement or reply delivery.
They miss the idle getter, post-settlement invalidation, and cached-action
cases reported above. Source inspection of duplicate and unsolicited reply
handling is not evidence of a live WebRTC path or an exhaustive sequence test.

No browser, service, hardware, integration, or broad unit suite was run for
this review. Protocol enforcement at the Connector and the not-yet-mounted
integration remain unqualified here. This report does not replace the pending
failed broad periodic review or change existing review provenance evidence.
