# Mounted library mesh source and request lifetime review

Inspected commit: `01cba46f2d7737cb7c11dd86de3a0677e96dd3e5`.
The checkout was clean before this report. No implementation or test files changed.

## Result

No actionable finding was reproduced in the mounted source and request lifetime scope. This conclusion covers the source trace below and the actual exported-function probes. It does not certify browser scheduling, rendering, focus, or network cancellation in a running Nuxt application. Projection math and gesture identity are outside this review.

## Caller and mount trace

- `apps/farm/app/pages/biblioteca.vue:353` captures the selected item and opens the detail. At line 646 the page mounts `LibraryDetail` under the farm template and `v-if="settings"`, passing the current farm, captured item, and dialog model. Removing the page, farm template, or settings branch removes its descendants. The page's own unmount abort at line 359 concerns its list request; mesh cancellation belongs to the child.
- `apps/farm/app/components/library/LibraryDetail.vue:128` resolves the selected version from the loaded history. Lines 131–164 permit mesh context only for the current item's undeleted, unpurged, server-stored 3MF and a safe plate in both the version's plate count and 1–256. Context includes farm, item, version, SHA-256 and plate.
- The synchronous selected-version watcher at line 166 resets plate to one. The synchronous watcher at line 173 closes inspection for changes to open state, farm, item, version, digest, storage, kind, deleted/purged state, plate count, or plate. The synchronous history watcher at line 271 clears old history and selection when open state, farm or item changes. History replies are guarded by request number, captured item and farm at line 224; closing invalidates the request number.
- Inspection at line 455 is behind availability and an explicit button. Opening inspection mounts the child but does not fetch. Closing inspection removes the child. A context change clears `inspecting`; modal close also makes `meshContext` null. These conditions remove `LibraryMeshSelection` at line 464 on the Vue render cycle.
- `apps/farm/app/components/ui/Dialog.vue:50` propagates native dialog close back to its model. The dialog slot itself stays mounted when the native dialog closes, so the parent context and inspection guards are necessary. Both explicit close and native close eventually invalidate the mesh child through that model.
- `apps/farm/app/components/library/LibraryMeshSelection.vue:79` synchronously forwards supported context changes to the controller. At line 94 its unmount hook disposes the controller. The load button alone calls `load`; mounting does not. Requests use `$fetch.raw` with stream response, retry zero, and error-status bodies available for schema validation at lines 65–73.

The page's `refreshAll` refreshes the list and settings, not an already open detail's version history. `detailItem` is a captured row, not a live lookup into refreshed items. Therefore the watches above invalidate changes actually delivered to detail state; they are not a subscription to external edits. A matching historical mesh can remain visible until close, history reload, or another observed context change. This does not reproduce cross-source publication: mesh load requests bind the selected version and digest, and the server checks the live source. Immediate external-change notification was not established as a contract here.

## Request and response trace

`apps/farm/app/utils/library-mesh-selection.ts:417` compares all five context fields and copies accepted context. `advance` at line 442 aborts the previous request and increments generation. Context changes clear ready geometry. `load` captures its context and generation, suppresses concurrent loads, and checks generation plus abort state after either resolution or rejection. A fetcher that ignores abort still cannot publish its late reply after context change, cancellation, disposal, or a newer load.

The URL binds farm and version. The body binds digest and plate. After canonical schema parsing, lines 490–496 compare response digest, version and plate exactly before publishing ready state. Item and farm are controller-generation bindings, not fields claimed by the DTO. At the actual HTTP boundary, `apps/farm/server/utils/library/routes.ts:764` reads the version through the authorized store and reuses that read after extraction. `mesh-preview-route.ts:350` checks source preconditions, opens the verified source, disposes it, checks mesh digest/version/plate, re-reads the live row, and checks abort before returning. No finding is inferred merely because item and farm are absent from the mesh DTO. This review traced those caller checks but did not independently re-audit authentication or database behavior.

`apps/farm/app/utils/library-mesh-response.ts:6` reads the actual stream. It rejects an already aborted signal or absent body, races pending reads against abort, counts incoming bytes before decoding, and limits decoded UTF-16 units. Fatal streaming UTF-8 decoding includes a final flush, so split valid characters work and malformed or truncated sequences fail. The 1,048,576-byte limit does not trust Content-Length. JSON parsing has depth 32, value count 100,000 and string length limits. Failure removes the abort listener, requests cancellation, and releases the lock. Cancellation is requested without awaiting an untrusted stream's cancel promise. Successful reads release the lock without canceling the completed body. No elapsed-time deadline exists in this reader; close/cancel/context change/disposal are the cancellation mechanisms examined here.

## Deterministic reproduction

No unchanged unit test files were replayed. The following command runs the actual exported controller, adapter and reader from the repository root with Node 24.22.2. It uses only in-memory responses, with no application services. The first loop deliberately resolves success after abort to test late-response exclusion independently of transport cooperation.

```sh
node --input-type=module <<'EOF'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const root = pathToFileURL(process.cwd() + '/')
const { createMeshSelectionController, createMeshPreviewFetch } = await import(new URL('apps/farm/app/utils/library-mesh-selection.ts', root))
const { readBoundedMeshResponse } = await import(new URL('apps/farm/app/utils/library-mesh-response.ts', root))
const context = { farmId: 'farm-1', itemId: 'item-1', versionId: '11111111-1111-4111-8111-111111111111', sourceSHA: 'a'.repeat(64), plate: 1 }
const mesh = { profile: 'library-mesh-selection-v1', units: 'mm', sourceSHA: context.sourceSHA, versionId: context.versionId, plate: 1, bedMm: { minX: 0, minY: 0, maxX: 256, maxY: 256 }, plateOriginMm: [10, 20], analysis: 'unavailable', instances: [{ key: { root: { buildIndex: 2, objectId: '20', occurrence: 1 }, rootPartKey: '3d/3dmodel.model', component: { kind: 'component', componentIndex: 1, partKey: '3d/3dmodel.model', objectId: '7' } }, geometry: { partKey: '3d/3dmodel.model', objectId: '7' }, platePositionsMm: [4, 6, 5, -2, 6, 5, 4, 15, 5], indices: [0, 1, 2] }] }
function harness() {
  let resolve, signal, call
  const controller = createMeshSelectionController({ changed() {}, fetcher(url, body, s) { signal = s; call = { url, body }; return new Promise(r => { resolve = r }) } })
  controller.setContext(context)
  return { controller, reply: value => resolve(value), signal: () => signal, call: () => call }
}
for (const field of ['farmId', 'itemId', 'versionId', 'sourceSHA', 'plate', 'close', 'cancel', 'dispose']) {
  const h = harness(); const pending = h.controller.load()
  if (field === 'close') h.controller.setContext(null)
  else if (field === 'cancel') h.controller.cancel()
  else if (field === 'dispose') h.controller.dispose()
  else h.controller.setContext({ ...context, [field]: field === 'plate' ? 2 : field === 'sourceSHA' ? 'b'.repeat(64) : field === 'versionId' ? '22222222-2222-4222-8222-222222222222' : 'other' })
  assert.equal(h.signal().aborted, true)
  h.reply({ ok: true, mesh }); await pending
  assert.notEqual(h.controller.state().status, 'ready')
  h.controller.dispose()
}
console.log('PASS: five identity changes, close, cancel and dispose abort and exclude late success')
for (const field of ['sourceSHA', 'versionId', 'plate']) {
  const h = harness(); const pending = h.controller.load()
  h.reply({ ok: true, mesh: { ...mesh, [field]: field === 'plate' ? 2 : field === 'sourceSHA' ? 'b'.repeat(64) : '22222222-2222-4222-8222-222222222222' } }); await pending
  assert.equal(h.controller.state().kind, 'changed'); h.controller.dispose()
}
const h = harness(); const pending = h.controller.load()
assert.deepEqual(h.call(), { url: `/api/farms/farm-1/library/versions/${context.versionId}/mesh-preview`, body: { sha256: context.sourceSHA, plate: 1 } })
h.reply({ ok: true, mesh }); await pending; assert.equal(h.controller.state().status, 'ready'); h.controller.dispose()
console.log('PASS: exact request binding, matching success and three mismatched response identities')
const signal = () => new AbortController().signal
const bytes = new TextEncoder().encode('{"x":"😀"}')
const split = new Response(new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 8)); c.enqueue(bytes.slice(8)); c.close() } }))
assert.deepEqual(await readBoundedMeshResponse(split, signal()), { x: '😀' })
for (const body of [new Uint8Array([0x22, 0xff, 0x22]), new Uint8Array([0x22, 0xe2, 0x82]), '{"x":1,"x":2}', ' '.repeat(1_048_577), '['.repeat(33) + '0' + ']'.repeat(33)]) await assert.rejects(readBoundedMeshResponse(new Response(body), signal()))
assert.equal((await readBoundedMeshResponse(new Response('"' + 'a'.repeat(1_048_574) + '"'), signal())).length, 1_048_574)
let cancelled = false
const body = new ReadableStream({ cancel() { cancelled = true } })
const abort = new AbortController(); const reading = readBoundedMeshResponse(new Response(body), abort.signal); abort.abort(); await assert.rejects(reading)
assert.equal(cancelled, true); assert.equal(body.locked, false)
const fetcher = createMeshPreviewFetch(async () => new Response(JSON.stringify({ ok: true, mesh })))
assert.equal((await fetcher('/mesh', { sha256: context.sourceSHA, plate: 1 }, signal())).ok, true)
console.log('PASS: bounded adapter, split UTF-8, malformed/truncated UTF-8, duplicate keys, depth, byte boundary and hanging-stream abort cleanup')
EOF
```

Observed output, exit status 0:

```text
PASS: five identity changes, close, cancel and dispose abort and exclude late success
PASS: exact request binding, matching success and three mismatched response identities
PASS: bounded adapter, split UTF-8, malformed/truncated UTF-8, duplicate keys, depth, byte boundary and hanging-stream abort cleanup
```

## Limits and checks left pending

Component mounting and modal close were traced in source, not executed in a DOM. The controller close probe uses `setContext(null)` and the unmount probe uses `dispose`; neither is a mounted Vue component test. The adapter probe uses native `Response`, not a running `$fetch.raw` transport. No browser, journey, e2e, hardware, simulator, database, security integration, or final acceptance suites ran. Their project-wide acceptance remains deferred. No lint, typecheck or build ran, and no publication or merge was attempted. Passing these probes does not stand in for those gates.

Gortex reported the existing base index stale, so navigation used bounded current-checkout text searches and reads. No index, service, hook or machine configuration changed. Resource baselines and the task's resource ledger remain outside the repository. No services, containers, worktrees, dependencies or build output were created by this review.
