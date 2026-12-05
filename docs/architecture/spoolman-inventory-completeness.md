# Spoolman inventory completeness for RFID offers

The current Connector produces a bounded, successfully exhausted observation of
Spoolman inventory. It does not prove that all returned rows coexisted at one
instant, or that no current row was missed during concurrent changes. Therefore
`SpoolmanSnapshot.kind === 'observed'` alone cannot establish a strict
`complete-current` premise for RFID uniqueness.

This qualifies the producer premise in
[RFID offer product binding](rfid-offer-product-binding.md). It does not change
matching, offer delivery, assignment persistence, or command authorization.

## Paging contract and actual read

The primary contract is Spoolman v0.27.1
[`api/v1/spool.py`, `find`](https://github.com/Donkie/Spoolman/blob/v0.27.1/spoolman/api/v1/spool.py)
and [`database/spool.py`, `find`](https://github.com/Donkie/Spoolman/blob/v0.27.1/spoolman/database/spool.py).
The endpoint accepts `sort`, `limit`, `offset`, and `allow_archived`, returns an
array, and reports `x-total-count`. The database applies ordering and SQL offset
and limit per request. These sources provide no traversal snapshot token or
cross-request revision guarantee. Even equal total counts cannot prove unchanged
membership or unchanged RFID fields.

[`createBoundedSpoolmanReader`](../../packages/connector/src/spoolman/bounded-read.ts)
requests `GET /api/v1/spool?limit=L&offset=O&sort=id:asc&allow_archived=true`,
starting at zero. Configuration permits `1 <= L <= 200`. A full page advances by
its length; a short page, including an empty page, ends the traversal. Exact
multiples require a final empty page. The reader ignores `x-total-count`.
Consequently, exhaustion assumes the upstream honors its requested limit and
returns the complete slice. A silently capped short response is not independently
detectable by the current reader.

The reader requires status 200, JSON content type, a body, valid UTF-8, and a valid
bounded JSON array. Redirects fail; credentials are omitted except for the
configured Authorization header. HTTP caching is disabled. No inventory is
returned after a failed page.

[`read.ts`](../../packages/connector/src/spoolman/read.ts) validates every row,
including nested filament/vendor data, archived state, IDs, and bounded string
extras. Invalid rows reject the inventory rather than disappear from it. The
transport requires strictly increasing spool IDs across pages. The inventory
parser independently rejects duplicate IDs, offset discontinuities, decreasing
page observation times, missing terminal pages, and pages after termination.
Archived rows remain in the full inventory and count toward all limits; matching
can exclude them only after completeness has been assessed.

The limits apply together:

- Each page is at most 256 KiB and at most the requested row count.
- The traversal is at most 4 MiB, 256 pages including the terminal page, and
  10,000 rows. The next offset cannot exceed 10,000.
- JSON depth is at most 12, with at most 20,000 values and 4,096 characters per
  string, subject to stricter field schemas.
- The provider gives the whole traversal 10 seconds, including response bodies.
  Abort and elapsed time are checked around awaited transport operations.

These are rejection bounds, not truncation permissions. For example, limit 1
cannot exhaust 256 rows because it needs a 257th, empty page. A conforming fetch
honors abort. An injected transport that never settles despite abort can delay
`done`; the timer does not race an uncooperative promise into settlement.

## Cache admission and freshness

[`createSpoolmanProvider`](../../packages/connector/src/runtime/spoolman-provider.ts)
opens the Spoolman WebSocket before scheduling its initial traversal. It owns one
active traversal and coalesces invalidations. A result replaces the cache only
while the provider is open and connected, its connection generation is unchanged,
and no recognized spool, filament, or vendor event invalidated that traversal.
The cache is replaced as a whole. Events trigger a reread; payloads never patch
individual rows into the cache.

| Condition                                                                   | Result at the provider                                                                               |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| No successful traversal yet                                                 | `unavailable`, null inventory                                                                        |
| Successful admitted traversal                                               | `observed` while connected, not invalidated, and age below 30 seconds                                |
| Recognized event during a traversal                                         | Result discarded; old cache remains stale, or inventory remains unavailable                          |
| Failed, oversized, limited, malformed, unauthorized, or timed-out traversal | No partial promotion; old cache becomes stale, or inventory remains unavailable                      |
| Disconnect or malformed/binary socket frame                                 | Generation changes; old cache is stale; in-flight success cannot promote                             |
| Abort or close                                                              | Controller aborts, timers/listeners detach, retained inventory is stale; late success cannot promote |

A successful read normally schedules another after 15 seconds. Recognized events
mark stale immediately. Failed reads back off up to 30 seconds. Heartbeats run
every 5 seconds and disconnect after 15 seconds without a pong. A pending periodic
refresh does not itself mark the previous cache stale. `snapshot()` computes age
on demand and returns stale at age **at least** 30 seconds, even if no new callback
has fired. Consumers must advance age or resample; a saved `observed` callback is
not a durable freshness assertion. Valid JSON messages outside the recognized
event schema do not invalidate the cache.

Freshness uses the provider's monotonic time since successful cache admission.
Inventory `observedFrom` and `observedThrough` are wall-clock times recorded after
each page body is read, not server transaction times. The first request starts
before `observedFrom`; the last page completes at `observedThrough`. Cache admission
occurs later. If an adapter needs one as-of value, `observedThrough` means only
“last page observed at”, with the interval retained. It must not become “all rows
current at this instant”. A wall-clock reversal across pages rejects the sequence.

## Changes that a successful traversal cannot exclude

With limit 2, page zero can return IDs `[1, 2]` from `[1, 2, 3]`. If ID 1 is deleted
before the next request, the current rows become `[2, 3]`. Offset 2 returns `[]`.
The reader accepts `[1, 2]`: IDs increase, the terminal page is valid, yet current
ID 3 is absent. Duplicate-ID checks cannot detect that omission. An insertion
behind an already-read offset can instead cause a repeated ID, which is rejected.
Updates to RFID extras or archived state can mix values from different times
without changing IDs or counts.

A recognized event received before admission prevents promotion. An event delayed
until after admission leaves a window in which the provider reports `observed`.
Connecting first and receiving pongs establishes neither an event barrier nor a
replay cursor. It cannot exclude changes before connection, missed events, or
changes concurrent with page reads. Periodic refresh repairs observations later;
it does not prove earlier observations were complete.

[`SpoolmanConfig`](../../packages/connector/src/spoolman/config.ts) supplies the farm
and service UUIDs to every page. These are local configuration context, not
upstream database identity. [`commitSpoolman`](../../packages/connector/src/provisioning/spoolman.ts)
uses an explicit service ID when supplied, otherwise retains the previous ID for
the same origin and generates one when needed. A database replacement behind the
same origin is not automatically detected. A provider captures its configuration
at creation; it does not hot-swap services. A replacement provider needs a fresh
traversal under the new context. Never reuse an old cache by numeric spool ID or
origin, and never infer historical service continuity.

## Exact adapter qualification and one correction unit

Under **observed-traversal semantics**, an adapter may receive `complete-current`
only when all of the following hold at the point of use:

1. The full normalized inventory comes from a successful reader traversal,
   including its terminal page and all archived rows. It has not passed through
   [`summarizeSpoolman`](../../packages/connector/src/runtime/spool-inventory.ts),
   which discards extras and caps the display list at eight rows.
2. A current provider snapshot is `observed`, has non-null inventory and age below
   30 seconds, and belongs to the active, uncancelled provider lifecycle. The
   configured farm and service match the adapter's current scope exactly.
3. The consumer accepts the explicit meaning “successfully exhausted observation,
   no locally known invalidation, fresh by provider policy”, together with the
   observation interval and upstream paging-conformance assumption.

Condition 3 is essential. If `complete-current` means “all currently existing rows
at one coherent instant”, **the current producer cannot supply it**. Strict RFID
uniqueness must remain unresolved; the provider's `observed` flag is insufficient.
No existing configuration bit, count header, second identical traversal, or
WebSocket pong supplies the missing atomicity proof.

The single bounded correction unit is to make that producer qualification
explicit before joining RFID inputs: carry the full traversal's observation
interval, current provider freshness, and exact farm/service lifecycle context,
and admit only the observed-traversal meaning above. If the adapter retains the
strict meaning, map this evidence to unresolved inventory instead. Acceptance
requires rejecting stale saved callbacks, replaced or cancelled providers, and
partial traversals, while preserving archived rows until matching. The offset
shift example must never be described as an atomic snapshot. This is a producer
contract correction; it adds no endpoint, permission, inventory write, assignment,
or stable-history inference. It is specified here, not implemented by this audit.

## Verification limits

This audit follows the actual client, parser, provider, collection callback, and
service provisioning sources. The collection callback forwards the full provider
snapshot through `onInventory` before the display summary is used elsewhere.
Existing provider test source covers event invalidation, close/abort suppression,
and timer/listener cleanup; those unchanged tests were not replayed.

Task-owned fake-transport probes ran through the actual provider source. They
confirmed admission of the offset-deletion counterexample, preservation of archived
rows, rejection of cross-page duplicates, and rejection of a failed later page.
Every provider was aborted and awaited, and message listeners were removed. The
initial import failed because this checkout lacks `zod`; the successful run used
existing installed dependencies through a task-local Node resolution hook, without
installing packages or changing repository resolution. The probe supplied all
fetch and socket transports, so no real service, database, browser, or hardware
was contacted. These probes do not prove upstream event timing or atomicity.

Only this document changed, so no changed-file unit tests apply. Native lint,
typecheck, and build gates remain pending; integration and final acceptance remain
deferred under repository policy.
