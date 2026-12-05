# Read-only source-bound mesh selection

## Decision and inspected source

Specify an original-geometry inspector in the library version detail, using native SVG orthographic projections and HTML face cards. It selects one printable instance and one original triangle without editing the file. This is a specification, not a shipped inspector or an embedding workflow.

Inspected head: `cee3593500943655e8e627223b8e331db1cfe051`. Integrated prerequisites `634f1fe0579151f43568b3a2d45248b67d5805ba` and `0dd3dc5e02178518dd088d3ce818e57c10d4a5cd` are ancestors. They replace the missing extraction/source-binding premise in [the earlier readiness check](../roadmap/next-library-embedding-slice.md). They do not implement the [selected-face executor](selected-face-worker-executor.md).

| Actual source                                                                                               | Consequence                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/print-file/3mf-mesh-read-model.ts`                                                     | `readLibraryMeshModel(source: ZipSource, request: { readonly plate: number }, options: LibraryMeshOptions = {}): Promise<LibraryMeshResult>` returns local indices and already transformed `platePositionsMm`. Instance identity is `LibraryMeshInstanceKey`; object IDs are strings. |
| `apps/farm/server/utils/library/organizer-mesh.ts`                                                          | `readVerifiedLibraryMesh(source: VerifiedSource, request: { readonly plate: number }, options: LibraryMeshBindingOptions = {}): Promise<LibraryMeshBindingResult>` attaches registered version/digest only after rehash. Caller owns source disposal.                                 |
| `apps/farm/server/utils/library/routes.ts`                                                                  | `libraryRoutes` authenticates, checks origin/rate limits, constructs `Authority` and uses farm-scoped `store.getVersion`. The `organize-preview` branch is the read-only POST precedent.                                                                                              |
| `apps/farm/app/components/library/LibraryDetail.vue`                                                        | Existing dialog, current version, plate selector and version history provide the consumer context. Its current fallback to the first version is not a mesh-selection identity. A new explicit inspect action must set the exact selected version.                                     |
| `apps/farm/app/components/library/OrganizerPreview.vue`, `apps/farm/app/utils/library-organizer-preview.ts` | Existing SVG and generation/abort controller patterns are reusable. Organizer rectangles are bounds, not mesh geometry; do not reuse them as face data.                                                                                                                               |
| `apps/farm/package.json`, root `package.json`                                                               | Vue/Nuxt and native SVG are available; no Three.js, Babylon or mesh viewer is declared. No dependency or renderer installation is needed.                                                                                                                                             |

Navigation used bounded `rg` and direct reads after Gortex reported an unbound worktree view. No indexing or daemon changes were made. The existing worker design contains an obsolete illustrative `RootKey`/`InstanceKey` shape, including numeric object IDs. The actual mesh exports above govern this inspector and any eventual worker bridge. Do not cast one shape to the other. The executor files and build wiring are absent at the inspected head.

## Product workflow and renderer

1. In the version history, choose **Inspecionar geometria** on a live server-hosted 3MF. Bind that exact version, digest, farm and item; choose its plate using `Field` and the existing plate control. Show **Geometria original do arquivo. Nada será alterado.** Loading is explicit, with `aria-busy` and **Carregando geometria…**. No fetch occurs merely from hovering a row.
2. Choose **Objeto na placa** from a native select listing each printable instance in returned order. Labels such as **Objeto 1, cópia 2, componente 1** are navigation labels, not IDs. Render only that instance, using its returned plate-frame vertices and unchanged index triples. The other instances remain selectable through the list.
3. Choose **Vista superior**, **Vista frontal** or **Vista lateral** using ordinary buttons. SVG shows all triangles in that orthographic projection as outlined polygons, with a separate selected outline and textual status. The renderer is a wireframe projection, not a hidden-surface or physically shaded preview. It makes no collision, clearance or printability claim. Top projects `(x,-y)`, front `(x,-z)`, side `(y,-z)`. Fit the projected vertex extents with a finite padded viewBox; no model transform is inferred from that fit. A zero projected span gets a 1 mm display span only, without changing geometry.
4. A pointer or touch activates a location in the SVG. Convert client coordinates through the inverse SVG screen matrix into projection coordinates. Collect every triangle containing that point with a fixed `1e-6` mm edge tolerance. Never use nearest-centre picking. If one candidate exists, select it. If several overlap, show **Há superfícies sobrepostas. Escolha uma face abaixo.** with candidate cards; do not let SVG paint order silently select a hidden triangle. A zero-area projection is not pickable in that view; prompt another view or use the cards. A miss clears the candidate list and says **Nenhuma face neste ponto.**, preserving the prior explicit selection.
5. Each card has an isolated SVG triangle thumbnail and text describing plate-frame centre, area and winding direction, with a **Selecionar face** button. The accessible name includes those facts and a display ordinal to distinguish equal geometry. The card retains its original triangle index internally. Confirmation shows the same facts and highlights that exact triangle. It never asks a user to type an index or coordinate.

The equivalent keyboard, screen-reader and phone path is the instance select followed by **Explorar faces**, a paged list of 12 cards in original order. Previous/next page buttons expose every triangle, including occluded and edge-on ones. The pointer candidate list uses the same pagination. Each button has a contextual accessible name, visible focus and at least a 44 CSS px touch target. Each thumbnail is decorative because adjacent text describes it. Native buttons work with Enter/Space; no thousands of focusable SVG polygons. Announce page range, total and selected face through a polite status region. Moving pages focuses the list heading; selecting keeps focus on its button. Closing restores focus to the inspect action. At phone width the controls and cards form one column, SVG fits available width and coordinate text wraps. SVG failure leaves the complete HTML card path usable. Spatial and geometric descriptions assist selection but do not claim that a screen reader can reproduce visual shape perception.

Reuse `Dialog`, `Button`, `Field`, `ErrorState`, existing CSS tokens and the version detail layout. Do not open a nested modal for every candidate. Bounds only set the viewport; every polygon comes from actual mesh indices. Do not weld vertices, simplify, reorder indices, merge instances or reverse winding. Shared local geometry stays shared server-side; the network DTO expands positions once per instance so the browser applies no build/component/plate matrix. Selecting a card uses its stored original triangle number, never its filtered list position.

## Exact boundary and limits

All following symbols and paths are proposed except the APIs identified above. No public source token, pathname, raw ZIP, client mesh or user-supplied transform is accepted.

```ts
type MeshSelection = {
  readonly sourceSHA: string
  readonly versionId: string
  readonly plate: number
  readonly instanceKey: LibraryMeshInstanceKey
  readonly triangleIndex: number
}
type MeshDisplayDTO = {
  readonly profile: 'library-mesh-selection-v1'
  readonly units: 'mm'
  readonly sourceSHA: string
  readonly versionId: string
  readonly plate: number
  readonly bedMm: BoundLibraryMesh['bedMm']
  readonly plateOriginMm: BoundLibraryMesh['plateOriginMm']
  readonly analysis: 'unavailable'
  readonly instances: readonly {
    readonly key: LibraryMeshInstanceKey
    readonly geometry: { readonly partKey: string; readonly objectId: string }
    readonly platePositionsMm: readonly number[]
    readonly indices: readonly number[]
  }[]
}
type MeshDisplayResponse =
  | { readonly ok: true; readonly mesh: MeshDisplayDTO }
  | {
      readonly ok: false
      readonly code: LibraryMeshBindingRefusalCode | 'response-too-large'
      readonly reason: string
    }
```

Derive identity types from the actual shared export, not a parallel schema with numeric IDs. The refusal code schema is the closed union shown above. Only fixed pt-BR reasons leave the boundary. Success has exactly the fields shown; no matrices, local vertices, credentials or snapshot handles. `analysis: 'unavailable'` is literal in these two units, independent of successful geometry display.

POST `/api/farms/:farmId/library/versions/:versionId/mesh-preview` accepts only `{ "sha256": "<64 lowercase hex>", "plate": 1 }`. Require JSON, a streaming 1,024-byte body cap, strict Zod fields, plate integer 1..256 and existing UUID path validation. Register `mesh-preview` in `LibraryOperation`, method map, `needsVersion` and `ORIGIN_CHECKED`, but not `MUTATIONS`. Preserve authentication, session limit, origin, no-referrer, nosniff and Cookie variation. Add `Cache-Control: private, no-store`. Use the same `Authority` and `store.getVersion({ ...authority, versionId })` failure mapping as organizer preview. Authorization precedes geometry membership or source reads; foreign and missing versions remain indistinguishable. This read needs library read authority, not manage/upload/print authority.

Precheck the authorized row for live server 3MF, valid matching digest and the existing 512 MiB source ceiling. Open with `openVerifiedLibrarySource`, then call `readVerifiedLibraryMesh` with the request signal and lower-only limits: `maxParsedVertices: 6144`, `maxTriangles: 2048`, `maxExpandedVertices: 6144`, `maxExpandedTriangles: 2048`, `maxOccurrences: 32`, `maxComponents: 32`, `maxOutputBytes: 1048576`. Other existing parser/source limits remain unchanged. These are conservative whole-read budgets, not a promise to ignore oversized unused source objects. Refuse rather than truncate or paginate mesh extraction.

Before DTO allocation, verify at most 32 returned instances, total expanded vertex count at most 6,144 and total expanded triangle count at most 2,048. Charge repeated geometry per displayed instance. Cap each identity string at 1,024 UTF-8 bytes. Send each instance's actual `platePositionsMm` and its referenced geometry's unchanged `indices`. Validate all DTO relations and numeric finiteness. Serialize once and require `Buffer.byteLength(json, 'utf8') <= 1048576` for the complete success envelope before any response bytes. Exactly 1,048,576 accepts, 1,048,577 refuses `response-too-large`. Count logical reader output separately from serialized JSON; neither ceiling substitutes for the other. Refusal envelopes are at most 1,024 bytes. No partial streaming success.

Re-read authorized version access after extraction and compare live digest, storage location and deletion/purge state before publishing. Access loss uses existing access refusal; changed source uses `source-changed`. Always await `disposeVerifiedSource` in `finally` before returning. Cleanup failure becomes 503 with no geometry. Admit one mesh extraction per process, no queue; 429 on contention, release only after cleanup. This is an application-local limit, not a machine/provider capacity change. Preserve organizer admission behavior.

The browser reads the response stream with the same byte ceiling before JSON parsing, regardless of Content-Length, and validates the strict schema/counts/identity/ranges before rendering. Use `$fetch` with an equivalent bounded response reader, `retry: 0` and `AbortController`; do not trust a type annotation on parsed JSON. Reject unknown profile or malformed success as **Não foi possível carregar a geometria.** No automatic retry.

## Identity, cancellation and honest states

The exact face binding is digest, version, plate, root build index/object ID/occurrence, root part key, discriminated component key and original triangle index. Direct keys have no component index. Components retain their original list index and target part/object ID. Two component references to the same geometry are distinct. Geometry identity does not replace instance identity.

A local generation covers open state, farm, item, exact version/digest, plate and selected instance. Changing any of these or closing the inspector aborts the fetch, increments generation and immediately discards geometry, candidates, selection and readout. Late responses cannot publish even if abort is delivered late. A face change discards its prior readout. **Cancelar carregamento** hides pending output immediately; it does not claim server execution has stopped. Existing synchronous geometry/helper work cannot be interrupted by wrapping it in a signal. No polling, resume, retry or nearest-face rebinding occurs after cancellation, refresh, deletion or stale selection.

| State                                                             | Product behavior                                                                                                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server 3MF accepted                                               | Show original transformed geometry and **Análise de face indisponível nesta versão.** Selection remains useful for inspection.                    |
| G-code, resin, Connector-only file or unsupported project profile | Fixed explanation that geometry inspection is unavailable for this file; no fake bounds mesh or blob download fallback.                           |
| Empty plate                                                       | Explain no printable object is available; preserve plate selection control.                                                                       |
| `limit-exceeded` or `response-too-large`                          | **Este arquivo excede o limite de visualização.** No decimation, omitted objects or automatic partial preview.                                    |
| `degenerate-geometry` or `non-finite-number`                      | **A geometria não pode ser exibida com segurança.** No dropped triangles, repaired transforms or success.                                         |
| `source-changed` or stale context                                 | **O arquivo mudou. Abra a versão novamente.** Clear binding; a new explicit load is required.                                                     |
| Access/storage/network failure                                    | Existing safe access copy or **Não foi possível carregar a geometria.** Explicit retry reloads from authorization. No stale mesh remains visible. |

The selected-face worker contract proposes `createSelectedFaceExecutor({ workerURL, now })`, `run(input, signal): Promise<AnalysisResult>`, `close(): Promise<void>` and facade `analyzeSelectedFace(input, signal)`. Its disposable Node worker, 10,000-triangle/16 MiB/edge-incidence/deadline limits, verified-source rehash and termination cleanup remain required before analysis can be advertised. They are not implemented here. Do not import the synchronous `face_centre` into this consumer or endpoint. A future authorized analysis operation must re-open and re-extract the bound source, validate every selection field, use the actual shared identity type and publish only the worker's matched result. Missing packaged worker stays `analysis-unavailable`. A normal/tilt/centre readout, including legitimate `centre: null`, must be labeled as analysis; a card's ordinary triangle centroid is only a geometric description. No third endpoint or executor redesign is authorized by these units.

There is no Apply action, insertion, result save, archive mutation, physical command or pending RTC recovery authority. Selection and geometry live only in the current inspector session; they are not persisted to local storage or a database.

## Two bounded implementation units

### 1. Authorized original-geometry endpoint

Own `apps/farm/server/api/farms/[farmId]/library/versions/[versionId]/mesh-preview.post.ts` as the ordinary `defineEventHandler` delegate to `libraryRoutes(event, 'mesh-preview', target)`. Extend only the maps and branch in `apps/farm/server/utils/library/routes.ts`. Add `apps/farm/server/utils/library/mesh-preview-route.ts` with these signatures:

```ts
readMeshPreviewBody(request: Request): Promise<{ sha256: string; plate: number }>
meshPreview(input: {
  signal: AbortSignal
  blobs: Pick<BlobStore, 'read'> | undefined
  version: LiveServerVersion
  body: { sha256: string; plate: number }
  currentVersion: () => Promise<LiveServerVersion>
}): Promise<MeshDisplayResponse>
```

The route supplies `currentVersion` through the same authorized store read, throwing the existing indistinguishable access failure on denial. Put the strict DTO schemas and inferred types in `packages/shared/src/print-file/library-mesh-selection.ts`. No parser or executor changes. Acceptance owns exact new test files `tests/unit/library-mesh-preview-route.test.ts` and `tests/unit/library-mesh-selection-dto.test.ts`. Use fake stores and in-memory BlobStore fixtures, not a database/server. Prove foreign-version denial causes zero blob reads; digest mismatch, deleted/purged row, unsupported storage, changed second access, rehash failure, abort and disposal failure yield no success. Prove admission releases after disposal, capped body streaming, both exact serialized-byte boundaries, every geometry budget and no source handle leaks. Test the actual `libraryRoutes` branch with injected auth/runtime, including origin and read-authority behavior.

### 2. Library geometry selection consumer

Own `apps/farm/app/components/library/LibraryMeshSelection.vue`, `apps/farm/app/utils/library-mesh-selection.ts` and the explicit inspect action/context integration in `apps/farm/app/components/library/LibraryDetail.vue`. Reuse the shared DTO schema. Export these pure/controller signatures:

```ts
projectTriangle(mesh: MeshDisplayDTO, instance: number, triangle: number,
  view: 'top' | 'front' | 'side'): readonly [Point2, Point2, Point2]
pickFaces(mesh: MeshDisplayDTO, instance: number,
  view: 'top' | 'front' | 'side', pointMm: Point2): readonly number[]
selectFace(mesh: MeshDisplayDTO, instance: number, triangle: number): MeshSelection
createMeshSelectionController(options: {
  fetcher: MeshPreviewFetch
  changed: () => void
}): MeshSelectionController
```

`Point2` is a readonly numeric pair. `MeshPreviewFetch` takes the exact URL, body and AbortSignal and returns the bounded validated response. `MeshSelectionController` exposes `setContext(context: MeshContext | null): void`, `load(): Promise<void>`, `cancel(): void`, `selectInstance(index: number): void`, `selectTriangle(index: number): void`, `state(): MeshSelectionState`, `dispose(): void`. `MeshContext` holds farm/item/version/digest/plate; state is a discriminated idle/loading/ready/refused union, with ready-only DTO/selection and literal unavailable analysis. Local indices must be validated before geometry access. These signatures do not grant server authority.

Acceptance owns exact new `tests/unit/library-mesh-selection.test.ts`. Exercise the controller and pure projection/picking/card-page data through their exported API. Keep component markup semantics reviewable in the diff; browser behavior remains unverified until permitted acceptance. No browser simulator or component screenshot test is implied.

## Literal transformation and selection fixture

Use a synthetic geometry at `3d/3dmodel.model`, object ID `7`, positions `[0,0,0, 3,0,0, 0,3,0]`, indices `[0,1,2]`. Its root key is `{ buildIndex: 2, objectId: '20', occurrence: 1 }`, `rootPartKey: '3d/3dmodel.model'`, component `{ kind: 'component', componentIndex: 1, partKey: '3d/3dmodel.model', objectId: '7' }`. The literal row-major matrices are:

```text
build     = [1,0,0,10, 0,1,0,20, 0,0,1,5, 0,0,0,1]
component = [-2,0,0,4, 0,3,0,6, 0,0,1,0, 0,0,0,1]
world     = [-2,0,0,14, 0,3,0,26, 0,0,1,5, 0,0,0,1]
origin    = [10,20]
plate     = [-2,0,0,4, 0,3,0,6, 0,0,1,5, 0,0,0,1]
positions = [4,6,5, -2,6,5, 4,15,5]
```

Expected top polygon is `[[4,-6],[-2,-6],[4,-15]]`; front is `[[4,-5],[-2,-5],[4,-5]]` and has no area. Top point `[3,-7]` selects original triangle 0. Its card centre is `[2,9,5]`, area `27` mm², winding normal `[0,0,-1]`. These expectations are literals, not calculated by the function under test. Reflection and nonuniform scale are intentional. They distinguish source geometry from guessed build-only transforms and prove that plate positions must not be transformed twice.

Bind sourceSHA to exactly 64 lowercase `a` characters, versionId to `11111111-1111-4111-8111-111111111111`, plate to 1 and the complete instance key above. Selection must echo all fields and triangleIndex 0. Add a second instance with componentIndex 2 and identical positions/indices; choosing its card must retain index 2, never collapse it into component 1. Within one instance, indices `[0,1,2,0,1,2]` produce two overlapping candidates `[0,1]`; choosing the second card gives triangleIndex 1 with identical geometric text. Page/filter order cannot change that result. A point `[20,-20]` gives `[]`, not the closest face. Front picking gives `[]`, while the card can still select the triangle.

Also assert rejection for out-of-range triangle, changed digest/version/plate, root occurrence, root part and component target; every identity field is significant. For network race tests, resolve the old promise after cancel, context change, instance change or dispose and assert no ready state or selection publishes. An oversized or malformed stream never becomes ready. Assert every one of 2,048 triangles is reachable through card pages with no duplication or omission. Analysis remains unavailable even on successful selection; no helper or physical-command callback exists.

Future code-only acceptance commands, run only when those exact test files have been added or changed:

```sh
npx vitest run tests/unit/library-mesh-preview-route.test.ts tests/unit/library-mesh-selection-dto.test.ts
npx vitest run tests/unit/library-mesh-selection.test.ts
```

Confirm the runner reports only the named files. Preserve assertions in any affected existing test and add only its exact path if changed. Do not replay unchanged parser or worker contract tests. Native gates own separate lint, typecheck and build. Browser, integration, database, security, hardware and full acceptance remain deferred under repository policy. This document runs no prototype and claims no rendered accessibility or runtime cancellation proof.
