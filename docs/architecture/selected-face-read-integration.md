# Selected-face analysis through library read authority

## Decision and current availability

Add one explicit, read-only POST for one original selected triangle of one authorized library version. The existing isolated worker returns the triangle winding normal, its tilt classification, and the connected coplanar face centre when the helper can place that centre inside the face. These facts form the preview. The operation returns no replacement geometry, face membership list, transformation, file, or persistent result.

This document specifies a future server read operation. Public analysis remains unavailable. The existing mesh display DTO and browser controller still say `analysis: 'unavailable'`. Keep that truthful until a separate browser implementation connects an explicit user action to the implemented operation. Loading geometry, changing selection, or opening a version must never start analysis automatically.

Existing library read authority already discloses original plate-frame vertices and triangle indices. Computing bounded facts from those same authorized bytes requires no new role, permission mapping, command scope, or owner policy decision. Choosing an endpoint name, limits, and response shape is engineering work. This unit does not add API-token access, Connector delivery, mutation, save, apply, export, a private writer, or a dependency. The legacy refusal spelling `unsupported-for-apply` remains a parser/source compatibility code, never evidence of apply support.

## Grounded contracts

Paths below are repository-relative source references. Symbols identify the relevant contract even when line numbers move.

| Source                                                                                                                                                                              | Observed contract and consequence                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Library routes](../../apps/farm/server/utils/library/routes.ts), `libraryRoutes`, `boundary`, `METHOD`, `MUTATIONS`, `ORIGIN_CHECKED`                                              | Mesh preview is a POST read with origin and encoding checks, session authentication, sealed session record, per-operation rate limit, farm/version UUID validation, and farm-scoped `getVersion`. Reuse this dispatch boundary.                                                                                                                                                     |
| [Library store](../../apps/farm/server/utils/library/store.ts), `scoped`, `getVersion`                                                                                              | Each read evaluates live session/account state and membership, selects a nondeleted version in the requested farm, and re-evaluates session validity before transaction completion. Read failures use existing indistinguishable access handling.                                                                                                                                   |
| [Registered route guards](../../tests/node/farm-route-authorization.test.ts), recognized guards and `checkRoute`                                                                    | Farm library route wrappers are recognized through `utils/library/routes.ts: libraryRoutes`. Keep the new wrapper on that registered path; do not add a parallel auth adapter or weaken the guard inventory.                                                                                                                                                                        |
| [Mesh preview](../../apps/farm/server/utils/library/mesh-preview-route.ts), `meshPreview`, `MESH_PREVIEW_READER_LIMITS`, `meshDisplayDTO`                                           | Existing source preconditions, lower-only display extraction budgets, one extraction slot, final live-row read, serialized response limit, and fixed pt-BR refusals are reusable patterns. Its source is disposed before returning the mesh, so its public DTO cannot be used as analysis input.                                                                                    |
| [Source constructor](../../apps/farm/server/utils/library/organizer-source.ts), `openVerifiedLibrarySource`, `verifiedSourceFacts`, `rehashVerifiedSource`, `disposeVerifiedSource` | Only exact length and digest matching a live server 3MF row register a source token in the private WeakMap. Snapshot construction uses the existing private temporary copy and disposal machinery. No new output file is created. A structural lookalike token has no authority.                                                                                                    |
| [Bound mesh reader](../../apps/farm/server/utils/library/organizer-mesh.ts), `readVerifiedLibraryMesh`                                                                              | Registered range reads, strict mesh extraction, registered facts recheck, and full snapshot rehash precede binding. Caller owns the source until awaited disposal.                                                                                                                                                                                                                  |
| [Original mesh identity](../../packages/shared/src/print-file/3mf-mesh-read-model.ts), `LibraryMeshInstanceKey`, `LibraryMeshGeometry`, `LibraryMeshInstance`                       | Root build index, object ID, occurrence, root part, and direct/component identity distinguish instances. Original XML triangle order is retained. `platePositionsMm` already includes world/component transform and plate-origin subtraction exactly once.                                                                                                                          |
| [Worker executor](../../apps/farm/server/utils/library/selected-face-executor.ts), `SelectedFaceInput`, `analyzeSelectedFace`, `selectedFaceExecutor`                               | Server-produced bound mesh plus borrowed live source, exact selection, operation-owned generation and `isCurrent` are required. Singleton admission has no queue. Candidate success is accepted only after binding checks, deadline/context checks, source facts and full rehash. Worker termination precedes slot release; uncertain termination permanently blocks that executor. |
| [Worker protocol](../../apps/farm/server/utils/library/selected-face-protocol.ts), `isSelection`, `sameInstanceKey`, `checkWorkerReply`, `LogicalLedger`                            | Identity is correlation, never authority. Hard ceilings are 10,000 triangles, edge-incidence cost 1,000,000, logical bytes 16,777,216 and executor deadline 1,000 ms. Retained mesh, transferred copies, helper graph and reply allocations are charged together.                                                                                                                   |
| [Worker entry](../../apps/farm/server/workers/selected-face.worker.ts), `executeSelectedFace`; [face helper](../../packages/shared/src/orca-embedder/face-centre.ts), `face_centre` | One message, one reply. Analysis uses plate-frame coordinates, original triangle index, rounded undirected edge keys, plane tolerance 0.001 mm and cosine tolerance `1 - 0.0001`. Centre is area-weighted for the connected qualifying face and can be null. This does not identify a printable support surface or prove mesh repair.                                               |
| [Worker build](../../scripts/build-selected-face-worker.mjs), `buildSelectedFaceWorker`; [farm build](../../apps/farm/package.json)                                                 | Existing esbuild bundles the actual entry into `.output/server/workers/selected-face.worker.mjs` and copies license/port notices. The executor resolves only a canonical packaged `server/index.mjs` entry with readable contained worker asset. Dev/source layouts do not qualify.                                                                                                 |
| [Browser selection](../../apps/farm/app/utils/library-mesh-selection.ts), `selectFace`, `faceKey`, `matchesFaceKey`, `createMeshSelectionController`                                | Selection retains full original identity and index. Render keys include a local generation but are not authentication tokens. Context, instance, view and lifecycle changes advance generation; current `selectTriangle` does not. No analysis handler exists.                                                                                                                      |

Navigation used bounded source reads because Gortex reported that this linked worktree has no bound view. No indexing or daemon changes were made.

## Minimal strict public contract

Proposed endpoint: `POST /api/farms/:farmId/library/versions/:versionId/selected-face-analysis`. Farm and version come only from validated route parameters. No item ID, generation, job ID, worker URL, geometry, limits, matrices, callback, source handle, archive path, or render key is accepted in the body.

The body has exactly these fields, derived from the displayed original mesh:

```ts
{
	sha256: string,
	plate: number,
	instanceKey: {
		root: { buildIndex: number, objectId: string, occurrence: number },
		rootPartKey: string,
		component:
			| { kind: 'direct' }
			| { kind: 'component', componentIndex: number,
				partKey: string, objectId: string }
	},
	triangleIndex: number
}
```

Use strict objects at every level and the existing schema library. Require lowercase 64-character SHA-256, plate integer 1 through 256, and nonnegative safe integers for all indices and occurrence. Identity strings must be nonempty and at most 1,024 UTF-8 bytes each. No coercion, unknown fields, sparse arrays or alternate union shapes. The request contains no arrays.

Stream at most 16,384 request bytes before JSON parsing, with `maxValues: 32` and `maxDepth: 4` in the existing bounded body reader. The byte ceiling is independent of the per-string ceiling. A schema-valid identity whose JSON escaping exceeds the total byte ceiling is refused rather than truncating identity. Reject unsupported content type with 415, bad length or streamed overflow with 413, and malformed/schema-invalid JSON with 400 before store or blob work. Retain the origin and content-encoding boundary before body parsing.

After authorized extraction, locate exactly one instance using full `sameInstanceKey`, then resolve its geometry through the server's `geometryIndex`. Require the requested triangle index to be less than that geometry's original index count divided by three. Never trust a client geometry index, array position, object ID alone, render key, nearest triangle, or cached display DTO. Build `SelectedFaceSelection` from the newly verified mesh's digest/version/plate and the matched server instance key, retaining only the validated original triangle index from the request. The request digest and plate must match this mesh. Zero or multiple identity matches refuse without launching a worker.

A success has exactly:

```ts
{
	ok: true,
	profile: 'library-selected-face-analysis-v1',
	units: 'mm',
	selection: SelectedFaceSelection,
	normal: readonly [number, number, number],
	tilt: 'flat' | 'side' | 'tilted',
	centre: readonly [number, number, number] | null
}
```

The selection fields use the existing `SelectedFaceSelection` shape, copied from the verified binding. Internal protocol, job ID and context generation are omitted. Validate the exact response shape, finite unit normal and finite centre using the worker contract semantics. `centre: null` is a valid result and never triggers a substitute centroid. Do not rotate or translate these plate-frame facts again. No extra mesh, triangle list, area, face count or boundary polygon is implied by this worker.

A refusal has exactly `{ ok: false, code, reason }`, with a finite allowlist and fixed accessible pt-BR copy. The allowlist is `MeshDisplayRefusalCode` plus the existing selected-face refusal codes; do not expose arbitrary exceptions. Measure serialized UTF-8 once before sending any bytes. At most 16,384 response bytes are allowed, inclusive. Overflow returns the fixed `response-too-large` refusal without any partial facts. Reply identity cannot amplify beyond the validated input string ceilings.

Use 200 for success, 409 for `source-changed` and `stale-selection`, 408 for `cancelled`, 503 for `analysis-unavailable` and `storage-unavailable`, and 422 for other geometric/profile/budget refusals including response overflow. Route admission contention is 429 with fixed copy. Existing authentication, access, origin and rate-limit failures keep their existing status and concealment behavior. Do not replace an access failure with a geometric refusal. Set `Cache-Control: private, no-store`, `Vary: Cookie`, JSON content type and the existing no-referrer/nosniff headers. No automatic retry or result cache.

## Lifetime, admission and budgets

1. Run the registered library route boundary and parse the bounded body. Read the version through the existing farm-scoped store and reject non-server/non-3MF, deleted/purged, mismatched digest, or invalid size before snapshot work. Keep the existing 512 MiB source ceiling and all archive/parser limits.
2. Acquire one module-owned analysis-operation lease before opening a snapshot. A second call gets 429 immediately, with no queue, snapshot or mesh allocation. Keep this lease through extraction, executor cleanup, disposal, final authorization and serialization. Use only the existing process singleton executor; never create one per request. An independently occupied executor refuses `analysis-unavailable`. The existing display extraction slot remains separate and unchanged.
3. Open the verified source and read the requested plate with exactly `MESH_PREVIEW_READER_LIMITS`. Keep display limits at 6,144 parsed/expanded vertices, 2,048 parsed/expanded triangles, 32 occurrences/components and 1,048,576 logical output bytes. Do not widen them to the worker's larger ceiling. Resolve the selection against this immutable bound mesh and call `analyzeSelectedFace` while the source is still live.
4. Await the executor result and worker termination, then always await `disposeVerifiedSource` in `finally`. Disposal failure yields 503 and discards facts. After disposal, call the same authorized `currentVersion` closure again. Require the same ID, digest, size, kind, server location and nondeleted/nonpurged state. Access revocation propagates the existing access failure. Check abort, operation generation and deadline again after every await and immediately before releasing serialized success.
5. In the outer `finally`, clear the timer and abort listeners, invalidate operation context, drop all mesh/result references and release the operation lease only after cleanup settles. Retain the executor's own broken-slot behavior if termination cannot be confirmed. Never reuse or publish a late candidate.

Use a server-owned operation generation and closure, not a client generation or global per-user replacement registry. `isCurrent(g)` is true only for this active generation while its signal is not aborted and its deadline has not expired. It is a local lifecycle check, not an asynchronous authorization substitute. Live access is checked by the store reads before work and after cleanup.

Give the whole operation a proposed 5,000 ms monotonic deadline from admission, including snapshot copy, extraction, executor, cleanup and final authorization. Link request abort and a deadline controller to every cancellable stage. Keep the executor's independent 1,000 ms deadline unchanged; it already includes worker preflight/startup and final source rehash. When the outer deadline expires, abort work, await cleanup, then return `limit-exceeded` rather than converting its deadline-triggered abort into user cancellation. A request abort returns `cancelled`; no response need be written to a disconnected caller. Timers cannot guarantee wall-clock cleanup on a stalled host or interrupt synchronous parser sections. Explicit monotonic checks exclude delayed success even when timer delivery is late.

Retain the executor's aggregate logical ledger and incidence accounting without a second geometry copy for the response. Do not send a display DTO back through analysis or retain a serialized mesh. The source snapshot and parser bounds remain separate existing limits; 16 MiB is a logical analysis ledger, not a total process RSS guarantee. The operation lease bounds one analysis extraction per process, not all processes or the independent mesh-display operation.

Missing/unreadable packaged asset, unsupported launch layout, malformed worker reply, worker crash, or broken executor returns fixed `analysis-unavailable`. There is no synchronous helper fallback, worker restart, task queue, dynamic source import, asset build during a request, or restored apply profile. Keep the actual worker entry, bundler, allowed imports and notice packaging unchanged.

## Deferred browser connection

This vertical unit ends at the public read response. Do not implement the browser handler or change the display DTO's analysis availability. A later browser unit must issue only an explicit user-requested analysis and retain the exact selected identity with its local generation. It must advance the analysis generation on triangle changes as well as farm/item/version/digest/plate/instance/view changes, cancellation, disposal and superseding requests. Current `selectTriangle` does not advance generation, so reusing its current lifecycle unchanged would admit a late result for a previous triangle.

That later consumer must abort prior work, read under the 16 KiB response bound before JSON parsing, validate the strict response and require both the saved local generation and full returned selection to match current state. A server generation cannot authenticate browser selection. Neither an abort nor a different local selection can revoke bytes already sent, so the browser must independently discard late results. No such behavior is claimed today.

## One bounded implementation unit

One implementation owner can complete the server read slice without a new policy prerequisite. Own only these proposed paths and preserve concurrent edits outside them:

- `packages/shared/src/print-file/library-selected-face-analysis.ts`: strict public response types/parser and constants, derived from existing mesh identity. No dependency on server source authority.
- `apps/farm/server/utils/library/selected-face-analysis-route.ts`: strict bounded request reader, operation lease/deadline, verified-source lifetime, server selection resolution, existing executor call and bounded serialization.
- `apps/farm/server/utils/library/routes.ts` and `apps/farm/server/api/farms/[farmId]/library/versions/[versionId]/selected-face-analysis.post.ts`: add the POST read to `METHOD`, `ORIGIN_CHECKED` and version targeting, keep it out of `MUTATIONS`, reuse `libraryRoutes` and the authorized before/after `getVersion` closure. No permission table or store change.
- `tests/unit/library-selected-face-analysis-route.test.ts` and `tests/unit/library-selected-face-analysis-dto.test.ts`: new literal synthetic unit coverage below. Existing worker, source, mesh and browser code remains unchanged.

Stop when this endpoint and strict DTO pass their exact-file unit acceptance and the three publication gates. Do not expand the unit into UI wiring or worker redesign. If existing worker packaging is absent in the runtime, that is a supported unavailable outcome, not a reason to add a new executor or request-time build.

## Literal unit acceptance and deferred checks

The route test calls the real `libraryRoutes` dispatch and new operation with synthetic blob/store fixtures and the existing test dependency-injection pattern. It uses the actual verified-source and mesh reader for authority binding. Only the executor boundary is replaced with a controlled result to hold cancellation/revocation points; unchanged real-worker tests are not replayed. Assert no worker/executor call for malformed input, failed access, source mismatch or invalid selection. Preserve every assertion in any affected existing test file.

| Literal fixture or trigger                                                                                                                                           | Required observation                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authorized direct identity, original triangle 0, positions `[0,0,0,3,0,0,0,3,0]`, indices `[0,1,2]`                                                                  | 200 with exact selection, normal `[0,0,1]`, tilt `flat`, centre `[1,1,0]`, profile and units. Executor sees the server-produced bound mesh and still-live registered source. Snapshot disposal precedes final authorized read and response. |
| Same triangle in a component whose plate-frame positions are `[10,20,0,13,20,0,10,23,0]`                                                                             | Expected centre `[11,21,0]`. No second transform. Repeated object ID with different root occurrence, part or component index never rebinds to another instance.                                                                             |
| Worker returns valid `centre: null`                                                                                                                                  | Exact successful null, with no invented centre or geometry.                                                                                                                                                                                 |
| Request has extra `positions`, `generation`, `versionId`, `faceKey`, limits, extra nested identity field, negative/fractional/unsafe index, bad SHA or invalid plate | 400 before store/blob work. Byte-stream overflow at 16,385 bytes is 413; wrong media type is 415. Valid schema exactly at 16,384 bytes is not rejected for size.                                                                            |
| Valid key but absent instance, duplicate match or triangle index 1 against one triangle                                                                              | 409 `stale-selection`, no analysis. Client key is never passed as verified authority.                                                                                                                                                       |
| Foreign farm/version, revoked membership or session on initial read                                                                                                  | Existing access status and copy, no blob work. A foreign version is indistinguishable from missing. Origin failure is 403; encoded body is 415.                                                                                             |
| Snapshot digest/length mismatch, or final live row digest/size/location/deletion changes                                                                             | 409 `source-changed`, no facts. Revocation on final read returns existing access failure, not cached success. Disposal exception gives 503 without geometry.                                                                                |
| First request held during source/executor/disposal/final read; second request arrives                                                                                | Second gets 429 before blob work. First owns lease through cleanup. Existing executor busy/missing asset/crash refusal maps to 503 `analysis-unavailable`, no fallback/retry.                                                               |
| Abort during work, executor candidate after abort, delayed final read after 5,000 ms, reply after local generation invalidation                                      | No success. User abort yields `cancelled`; expired operation yields `limit-exceeded`; stale context yields `stale-selection`. Source is disposed and lease released after cleanup, never before.                                            |
| Response serializer receives a valid envelope of exactly 16,384 UTF-8 bytes, then 16,385                                                                             | First accepted; second becomes fixed `response-too-large` with no partial write. DTO parser rejects extra fields, wrong binding, nonfinite vectors, invalid tilt and internal worker fields.                                                |
| Reader sees extraction options                                                                                                                                       | Exact lower-only display limits, never worker maxima or request-provided limits. No source bytes/handle/path in public result. No save, mutation, command, export or writer call.                                                           |

Expected vectors above are literal acceptance values, not a claim that an injected worker result proves worker arithmetic. Existing real-worker qualification remains the prerequisite evidence; this unit proves its authorized invocation and publication boundary.

Only the two new changed test files are selected, by literal paths:

```sh
npx vitest run tests/unit/library-selected-face-analysis-route.test.ts tests/unit/library-selected-face-analysis-dto.test.ts
```

Confirm that the runner reports only those two files. If implementation changes another test file, add only that exact changed path and retain its existing checks. Do not run directories, related selection, unchanged contract tests or the full unit suite. Separately require `npm run lint`, `npm run typecheck`, and `npm run build` before publication; these are gates, not unit tests. Inspect the real packaged worker and notices after that build. Record disk/resource ownership before heavy work and clean only owned disposable output.

This document changes no executable files and has no changed unit test target. Its local validation is the owned-document diff and `git diff --check`. No production, hardware, live-network, browser, Playwright, database, integration, security acceptance or final acceptance run belongs to this task. Final integration and browser acceptance remain deferred under repository policy.
