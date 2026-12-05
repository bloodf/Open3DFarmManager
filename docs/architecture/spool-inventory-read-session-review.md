# Inactive inventory selector review

Inspected commit: `01cba46f2d7737cb7c11dd86de3a0677e96dd3e5`.
The worktree was clean before review. Only this report was added.

No actionable defect was reproduced in the inspected inactive selector. This is
not approval to expose full inventory. The owner visibility decision in
[the proposed read contract](full-spoolman-read-picker.md) remains pending.
No handler, capability negotiation, registration, UI, or permission was added.

## Inspected boundaries

The review inspected `packages/farm-protocol/src/spool-inventory-read.ts` and
`packages/connector/src/spoolman/inventory-read-session.ts`, plus their JSON,
row, assignment-key, and UUID constraints. It checked the existing application
receive paths in `packages/connector/src/webrtc/readonly-session.ts` and
`packages/connector/src/webrtc/readonly-peer.ts`.

The session factory has no runtime caller in the inspected application and
package TypeScript or Vue sources. The protocol barrel exports the DTOs, which
makes them importable but does not register an application message. The existing
Connector application receive path handles existing extensions and then forwards
to the read-only session. It does not dispatch `spool.read`.

This matters to severity: these exports currently receive injected observations
and trusted context from a local caller. They are not an exposed browser handler.
A future dispatcher must establish authority independently. A valid DTO, matching
service ID, or opaque cursor does not grant visibility or confirmation rights.

## Bounds and lifecycle evidence

Direct probes imported the real exported functions with Node 24.22.2 and existing
Zod 4.6.7. They used synthetic observations and injected clocks. No source or test
file was changed. A temporary module loader resolved the pre-existing Zod package
because this worktree had no dependency installation. No dependency was installed.

| Check                     | Observed result                                                                                                                                                                                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Strict requests           | Thirteen malformed, unknown-field, duplicate-key, noncanonical-search, invalid-Unicode, cursor, and limit inputs were rejected.                                                                                                                          |
| Raw request bytes         | A 2048-byte padded valid request parsed. Adding one ASCII byte failed. A request with 2048 UTF-16 units but 2176 UTF-8 bytes failed.                                                                                                                     |
| Strict replies            | Unknown envelope, result, and row fields, three rows, and reversed observation timestamps failed schema validation.                                                                                                                                      |
| Raw reply bytes           | A 2048-byte padded reply parsed. Adding one byte failed. A reply with 2048 UTF-16 units but 2368 UTF-8 bytes failed.                                                                                                                                     |
| Whole-row packing         | A 128-control-character printer key and maximally escaped text fields produced one-row pages of 1784, 1784, and 1743 UTF-8 bytes. IDs were exactly `[1,2,3]`. Every reply passed the real wire parser.                                                   |
| Whole inventory           | Nine rows produced `[[1,2],[3,4],[5,6],[7,8],[9]]` from one observation. Decimal search `9` returned ID 9. Literal `.*` matched nothing.                                                                                                                 |
| Inventory resource limits | A 10000-row observation found ID 10000. A 10001-row observation returned `too-large`. Duplicate IDs returned `unavailable`. A 10000-row escaped projection above 4 MiB returned `too-large`.                                                             |
| Cursor binding            | Changed search or limit, cross-peer reuse, and consumed-token replay returned `invalid-cursor`.                                                                                                                                                          |
| Context invalidation      | Changed farm returned `scope-changed`. Changed session identity or view generation returned `scope-changed`. Changed provider identity or service returned `service-changed`. Restoring context after that rejected read did not restore the old cursor. |
| Stale and close           | At the original observation's remaining 29000 ms monotonic deadline, continuation returned `expired`. After close it returned `scope-changed`.                                                                                                           |
| Pending work              | A second read returned `busy`. Caller cancellation returned `expired`; a late observation did not become a reply. Closing pending work returned `scope-changed`. An unresolved observation returned `expired` after the real two-second timer.           |
| Current-row review        | A changed current observation returned `changed` through `compareSpoolReadReview`, while continuation still returned frozen browse IDs `[3,4]`.                                                                                                          |

The request schema uses strict variant objects, a page limit of 1..2, positive safe
row IDs, canonical search, and a 43-character cursor. Both wire parsers call
`parseBoundedJson` before DTO parsing. That parser checks actual UTF-8 byte length,
depth, value count, duplicate keys, Unicode, and finite numbers. Schema refinements
also bound the serialized envelope, including escaping, to 2048 bytes.

The session validates and copies every projected row before sorting and searching.
It counts the serialized projection as an array, including brackets and commas.
It rejects the whole observation on malformed rows, duplicate IDs, more than
10000 rows, or more than 4 MiB. It does not silently cap the inventory at the
status summary's eight rows. Pagination advances only after a whole candidate row
fits. A short page's continuation preserves the next unreturned index.

The random continuation token is held in one closure-local slot. Its query,
limit, and next index belong to the retained snapshot. Scope, session identity,
view generation, and provider identity are checked against the captured context.
A failed scope check releases the snapshot and continuation. Refresh replaces
them. Close releases them and aborts pending work. Browsing does not extend the
snapshot's monotonic freshness deadline.

## Reproduction

From the inspected checkout with its normal dependencies available, this bounded
command exercises exported functions directly. It starts no transport or service.
It is a standalone probe, not a unit-suite command.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { createSpoolInventoryReadSession } from './packages/connector/src/spoolman/inventory-read-session.ts'
import { parseSpoolInventoryReadRequest, parseSpoolInventoryReadReply } from './packages/farm-protocol/src/spool-inventory-read.ts'
const id = '11111111-1111-4111-8111-111111111111'
const context = { farmId: id, agentId: id, assignmentId: id,
	printerKey: 'printer', serviceId: id, sessionIdentity: 'peer',
	viewGeneration: 1, providerIdentity: {} }
const items = Array.from({ length: 9 }, (_, i) => ({ spoolId: i + 1,
	name: `Bobina ${i + 1}`, material: 'PLA', colorHex: null,
	remainingGrams: -2, location: null, archived: false }))
let mono = 0
const session = createSpoolInventoryReadSession({ context,
	currentContext: () => context,
	observation: () => ({ observedFrom: 9000, observedTo: 9500, items }),
	project: value => value, clock: { wall: () => 10000, monotonic: () => mono } })
const request = (cursor = null, search = '') => JSON.stringify({
	v: 1, t: 'spool.read', requestId: id, farmId: id, agentId: id,
	assignmentId: id, printerKey: 'printer', serviceId: id,
	kind: 'page', search, cursor, limit: 2 })
try {
	const wire = request(null, '界'.repeat(64))
	const exact = wire + ' '.repeat(2048 - Buffer.byteLength(wire))
	parseSpoolInventoryReadRequest(exact)
	assert.throws(() => parseSpoolInventoryReadRequest(exact + ' '))
	const inflated = wire + ' '.repeat(2048 - wire.length)
	assert.throws(() => parseSpoolInventoryReadRequest(inflated))
	console.log('request units/bytes', inflated.length, Buffer.byteLength(inflated))
	let cursor = null
	const pages = []
	do {
		const reply = await session.read(request(cursor))
		parseSpoolInventoryReadReply(JSON.stringify(reply))
		assert.equal(reply.result.kind, 'page')
		pages.push(reply.result.rows.map(row => row.spoolId))
		cursor = reply.result.nextCursor
	} while (cursor)
	assert.deepEqual(pages, [[1,2],[3,4],[5,6],[7,8],[9]])
	console.log('pages', JSON.stringify(pages))
	const first = await session.read(request())
	const changed = await session.read(request(first.result.nextCursor, '9'))
	assert.equal(changed.result.reason, 'invalid-cursor')
	console.log('query change', changed.result.reason)
	const fresh = await session.read(request())
	mono = 29000
	const stale = await session.read(request(fresh.result.nextCursor))
	assert.equal(stale.result.reason, 'expired')
	console.log('deadline', stale.result.reason)
} finally { session.close() }
JS
```

Observed output:

```text
request units/bytes 2048 2176
pages [[1,2],[3,4],[5,6],[7,8],[9]]
query change invalid-cursor
deadline expired
```

The additional bounded probes produced these outputs:

```text
escaped-short-pages {"sizes":[1784,1784,1743],"ids":[1,2,3]}
inventory-10000 [10000]
inventory-10001 {"kind":"error","reason":"too-large"}
inventory-duplicate {"kind":"error","reason":"unavailable"}
inventory-projection-overflow {"kind":"error","reason":"too-large"}
pending-cancel "busy; expired; late observation ignored"
pending-close "scope-changed"
pending-lifetime "expired after real 2000ms timer"
```

## Limits and deferred checks

The observation callback must return the complete validated local inventory.
The selector has no upstream total or traversal proof and cannot detect an
already truncated input. The nine-row probe proves local exhaustion of supplied
rows, not source traversal completeness or an atomic upstream snapshot.

The injected context callback supplies trusted identity. Context changes are
noticed when checked during a read. Immediate invalidation while idle requires
the owner to close or abort the session. The two-second timer cannot preempt
synchronous callback code. The selector checks elapsed monotonic time after
projection, but callback scheduling and prompt cancellation remain integration
responsibilities. These are not claims of remotely exploitable defects in the
currently unmounted module.

Only one pending read per selector is enforced here. Connector-wide and global
admission limits, positive capability negotiation, authenticated transport,
revocation wiring, and browser confirmation are outside this module and remain
unverified. The current-row comparison grants no write authority.

Gortex symbol navigation timed out with `context deadline exceeded`. Bounded
`rg` searches and direct file reads supplied the evidence. No index or daemon
configuration changed.

No unit tests were run because no test or implementation file changed. Lint,
typecheck, and build were not run or represented as behavioral evidence. They
remain separate gates before publication. Browser, e2e, database, security
integration, hardware, and final acceptance checks remain deferred under the
project completion policy. This review does not satisfy or waive those gates.
