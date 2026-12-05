# Organizer design candidate A: server-recomputed plan, splice-only result version

## Snapshot and status

Candidate design for [#1137](https://github.com/bloodf/Open3DFarmManager/issues/1137), grounded on the [organizer application grounding](organizer-application-grounding.md) and its three source reports ([3MF inputs](organizer-3mf-inputs.md), [placement flow](organizer-placement-flow.md), [library result and version flow](library-result-version-flow.md)). Code anchors were re-read at commit `5cb9193da45fb66afe0845b4e9907b3835e96508`. This is a design sketch: nothing here is implemented, no test was run, and it makes no runtime, hardware or completion claim. Signatures and pseudocode live only in this file. Integration, database, security and end-to-end acceptance remain pending until the owner declares the project complete.

Facts re-verified for this candidate:

- No ZIP or 3MF writer exists anywhere under `packages/` or `apps/`. `ZipArchive` (`packages/shared/src/print-file/zip.ts:135`) is read-only, exposes `entries` (`:136`) with `method`, `crc32`, sizes and `localOffset` (`:68`), and refuses ZIP64 (`:38`).
- No XML parser dependency exists. `3mf-meta.ts` uses its own attribute scanner (`:404`) and never parses `3D/3dmodel.model` (`:16`, `:95`).
- `addVersion` (`apps/farm/server/utils/library/store.ts:460`) always inserts a new version row; deduplication reuses only the blob row. `LibraryFailure` already has `stale-revision` (`store.ts:51`) mapped by the route (`routes.ts:163`).
- The upload tail (`routes.ts:362`–`:530`) owns put, `ingest` (`:469`), `addVersion` and guarded discard (`:514`) as one private function; a second caller cannot reuse it today.
- `organizerNest` orchestrates only; placement, lattice, fill and centering are injected (`organizer-nest.ts:273`). `organizerNextSpot` (`:171`) and `organizerPatternFits` (`:107`) are the reusable placement primitives. `plateOrigin` (`organizer-plate-origin.ts:8`) and `organizerBed` (`organizer-prime-tower.ts:165`) supply plate geometry.

## Problem

Take one live library 3MF version, arrange the build items of one selected plate, and append the arranged project as a new version on the same item, without ever writing the source bytes and without losing any object, plate or metadata. The shape is non-obvious because every link is absent and the existing pieces lie about what they can do: the metadata reader looks like a project reader but never sees geometry; `organizerNest` looks like an arranger but delegates placement to its caller; the upload route looks reusable but is one private function; and `addVersion` has no notion of a source, so a stale or retried save silently appends. Binding constraints from the grounding: bind to source version, digest and plate and refuse stale input (1); never touch the original (2); reuse existing authorization with no bypass (3); strict separate reader beside the print-file reader (4); pure deterministic arrangement with an explicit grid-to-physical convention (5); a verified writer contract (6); re-validate through `ingest` (7); no printer command (8).

## Usage (caller's view)

The feature is one operation with two modes on one route. The browser never sends transforms; it sends what the user chose (source, plate, parameters) and, to save, the digest of the plan it reviewed. The server recomputes the plan from the source bytes and saves only if the recomputed plan is the reviewed one.

```text
POST /api/farms/{farmId}/library/versions/{versionId}/organize
{ "sourceSha256": "…", "plate": 2, "params": { "spacingMm": 6, "rotate": true } }
→ 200 { "proposal": { "planDigest": "…", "plate": 2, "items": [ … before/after … ] } }
→ 422 { "refusal": "ambiguous-plate-membership", "message": "…pt-BR…" }

POST same path, same body plus { "save": { "planDigest": "…", "notes": "…" } }
→ 201 { "item": …, "version": …, "reused": false }
→ 409 { "refusal": "plan-changed" | "source-changed" }
```

Call site 1, library detail page (`apps/farm/app/components/library/LibraryDetail.vue`, new composable owned by the UI slice):

```ts
const organizer = useOrganizePlate(farmId)
const preview = await organizer.preview({
  versionId: version.id,
  sourceSha256: version.sha256,
  plate: selectedPlate,
  params: { spacingMm: 6, rotate: true },
})
if (!preview.ok)
  showRefusal(preview.message) // pt-BR reason, nothing written
else {
  draw(preview.proposal.items) // before/after rectangles in millimetres
  // user confirms
  const saved = await organizer.save(
    preview.request,
    preview.proposal.planDigest,
  )
  // saved.version is a new version; the reviewed source version is unchanged
}
```

Call site 2, server route (`apps/farm/server/api/farms/[farmId]/library/versions/[versionId]/organize.post.ts`, thin like its siblings):

```ts
export default defineEventHandler((event) =>
  libraryRoutes(event, 'organize', {
    farmId: getRouterParam(event, 'farmId')!,
    versionId: getRouterParam(event, 'versionId')!,
  }),
)
// libraryRoutes: if (operation === 'organize') return organize(event, runtime, authority, versionId)
```

Call site 3, shared library from a synthetic unit test (no server):

```ts
const source = bufferSource(fixtureBytes)
const proposed = await proposeArrangement(source, { plate: 2, params })
assert(proposed.ok)
const chunks = writeArrangement(source, proposed.proposal) // AsyncIterable<Uint8Array>
const result = await collect(chunks)
const reopened = await readArrangedCheck(
  bufferSource(result),
  proposed.proposal,
)
assert(reopened.ok) // other plates byte-identical, selected items at planned transforms
assert(equalBytes(fixtureBytes, originalCopy)) // source untouched
```

## Shape

### Data structures first

```ts
// packages/shared/src/print-file/3mf-plate-model.ts (module-private types except where exported)

/** Stable identity of one build item inside one archive: its ordinal in <build>. */
type BuildItemKey = `item:${number}`

interface PlateItem {
  readonly key: BuildItemKey
  readonly objectId: string // 3MF resource id, not unique per instance
  readonly instance: number // Orca/Bambu instance ordinal for this object
  readonly name: string
  readonly transform: Matrix4 // validated finite, row-major (embedder Matrix4)
  /** XY bounds in millimetres of every mesh vertex under the composed transform. */
  readonly bounds: { minX: number; minY: number; maxX: number; maxY: number }
  /** Byte span of the transform attribute value, or insertion point, in the root model entry. */
  readonly span: { start: number; end: number; present: boolean }
}

interface PlateModel {
  readonly sourceSha256: string
  readonly plate: number
  readonly plateCount: number
  readonly bed: { width: number; height: number; origin: [number, number] } // millimetres
  readonly blocked: readonly Rect[] // exclude areas and estimated prime tower, millimetres
  readonly items: readonly PlateItem[] // selected plate only, build order
  /** Transforms of every build item on every plate, for the reopen check. */
  readonly allTransforms: ReadonlyMap<BuildItemKey, string>
}

// packages/shared/src/print-file/3mf-arrange.ts (exported public surface)

export interface ArrangeParams {
  readonly spacingMm: number // 0–20, finite
  readonly rotate: boolean // quarter turns about Z only
}

export interface ArrangementProposal {
  readonly sourceSha256: string
  readonly plate: number
  readonly params: ArrangeParams
  readonly algorithm: 'bbox-quarter-v1'
  readonly items: readonly {
    readonly key: BuildItemKey
    readonly name: string
    readonly before: Rect
    readonly after: Rect
    readonly quarterTurns: 0 | 1 | 2 | 3
    readonly transform: string // new 3MF transform text, twelve numbers
  }[]
  /** SHA-256 of the canonical JSON of every field above. */
  readonly planDigest: string
}

export type ArrangeRefusalCode =
  | ZipErrorCode
  | 'not-3mf'
  | 'malformed-model'
  | 'unsupported-unit'
  | 'unsupported-extension'
  | 'unsupported-component'
  | 'non-finite-transform'
  | 'missing-plate-membership'
  | 'ambiguous-plate-membership'
  | 'plate-not-found'
  | 'empty-plate'
  | 'selected-plate-sliced'
  | 'unsupported-bed'
  | 'limit-exceeded'
  | 'does-not-fit'
  | 'no-change'

export type ArrangeResult =
  | { ok: true; proposal: ArrangementProposal }
  | { ok: false; code: ArrangeRefusalCode; reason: string } // reason is pt-BR
```

`BuildItemKey` is the identity that survives arrangement. Neither object name nor object id is used as identity, because both repeat across instances. The proposal carries transforms as text precisely so the writer copies them verbatim and the digest covers exactly the bytes that will be written.

### Public surface and module ownership

| Module (new unless noted)                                     | Exports                                                              | Owns                                                                                                          |
| ------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/print-file/3mf-arrange.ts`               | `proposeArrangement`, `writeArrangement`, `readArrangedCheck`, types | The only public shared surface. Composes the three private modules below.                                     |
| `packages/shared/src/print-file/3mf-plate-model.ts`           | none outside `print-file`                                            | Strict reader: root model, components, units, membership, bed, spans, limits.                                 |
| `packages/shared/src/print-file/zip-rewrite.ts`               | none outside `print-file`                                            | Raw-copy ZIP writer: unchanged entries byte-copied, one entry replaced, new central directory.                |
| `packages/shared/src/orca-organizer/organizer-plate-place.ts` | `placeRects` (used only by `3mf-arrange.ts`)                         | Pure rectangle placement: supplies `organizerNest` ops from `organizerNextSpot`/`organizerPatternFits`.       |
| `apps/farm/server/utils/library/organize.ts`                  | `organize(event, runtime, authority, versionId)`                     | Request parsing, source binding, abort checks, calling shared surface, append via `appendStoredVersion`.      |
| `apps/farm/server/utils/library/append.ts`                    | `appendStoredVersion`                                                | Extracted from `upload` (`routes.ts:362`): put → `ingest` → `addVersion` → guarded discard. Upload reuses it. |
| `apps/farm/server/utils/library/store.ts` (changed)           | `AddVersionInput.derivedFrom?`                                       | In-transaction source check and same-item content reuse.                                                      |
| `apps/farm/app/composables/useOrganizePlate.ts` + detail view | `useOrganizePlate`                                                   | Selection, preview drawing, save confirmation, refusal display. No geometry logic.                            |

Three shared functions and one server function are the entire public surface. A reader traces the flow through three files: route → `organize.ts` → `3mf-arrange.ts`.

```ts
/** Reads the source, selects the plate, and proposes a deterministic arrangement. Never writes. */
export function proposeArrangement(
  source: ZipSource,
  request: { plate: number; params: ArrangeParams; sourceSha256: string },
  limits?: Partial<ArrangeLimits>,
  signal?: AbortSignal,
): Promise<ArrangeResult>

/**
 * Streams the arranged archive. Every entry except 3D/3dmodel.model is copied with its
 * original local header and compressed bytes; the root model differs from the source only
 * inside the proposal's transform spans. Re-reads the source spans and throws if they moved.
 */
export function writeArrangement(
  source: ZipSource,
  proposal: ArrangementProposal,
  signal?: AbortSignal,
): AsyncIterable<Uint8Array>

/** Reopens result bytes strictly and checks them against the proposal and the source. */
export function readArrangedCheck(
  result: ZipSource,
  proposal: ArrangementProposal,
  source: ZipSource,
): Promise<
  | { ok: true }
  | { ok: false; code: 'write-verification-failed'; reason: string }
>
```

```ts
// apps/farm/server/utils/library/append.ts
export async function appendStoredVersion(
  runtime: LibraryRuntime,
  authority: Authority,
  input: {
    body: AsyncIterable<Uint8Array>
    mode: StorageMode
    agentId?: string
    version: Omit<
      AddVersionInput,
      | 'sha256'
      | 'sizeBytes'
      | 'location'
      | 'agentId'
      | 'plateCount'
      | 'metadata'
    >
    /** Extra check on the stored bytes before addVersion; failing it discards them. */
    verify?: (
      stored: RangeSource,
    ) => Promise<{ ok: true } | { ok: false; reason: string }>
    signal?: AbortSignal
  },
): Promise<
  | AddVersionResult
  | LibraryFailure
  | { ok: false; reason: 'invalid-file'; message: string }
>
```

`store.ts` gains one optional field, no schema change:

```ts
interface AddVersionInput {
  // …existing fields
  /** Refuses with stale-revision unless this version is live, unpurged, on itemId, with this digest. */
  derivedFrom?: { versionId: string; sha256: string }
}
```

### Data flow (pseudocode, design only)

```text
organize(event, runtime, authority, versionId):
  body ← zod strict { sourceSha256: hex64, plate: int 1..256, params: {spacingMm 0..20, rotate bool},
                      save?: { planDigest: hex64, notes?: ≤2000 } }      // validate at boundary
  ctx ← store.uploadContext(authority + source agentId)                  // writer role, approved Connector
  src ← store.getVersion(authority, versionId)                            // live only (store.ts:811)
  refuse source-changed unless src.kind = '3mf' and src.sha256 = body.sourceSha256 and src not purged
  refuse mode-mismatch unless src.storageLocation = ctx.settings.storageMode
  reader ← blobSource(...) | relay range source                           // read-only
  abortIfSignalled
  proposed ← proposeArrangement(reader, body, limits, signal)
  if !proposed.ok → 422 { refusal, message }
  if !body.save → 200 { proposal }                                        // preview ends; nothing stored
  refuse plan-changed (409) unless proposed.planDigest = body.save.planDigest
  return appendStoredVersion(runtime, authority, {
    body: writeArrangement(reader, proposal, signal),
    mode, agentId: src.agentId,
    version: { itemId: src.itemId, originalName: src.originalName,
               notes: body.save.notes ?? defaultNotes(src.versionNumber, plate),
               derivedFrom: { versionId, sha256: src.sha256 } },
    verify: (stored) => readArrangedCheck(stored, proposal, reader),
    signal,
  })

appendStoredVersion:
  stored ← put(body)                          // content-addressed; never the source sha (see no-change)
  try:
    abortIfSignalled
    ing ← ingest('3mf', stored)                // same strict ingest as upload
    v   ← verify(stored)                       // reopen check
    abortIfSignalled                           // last cancellation point
    added ← store.addVersion({... derivedFrom, confirmFile})
    keep ← added.ok and version points at stored bytes
  finally: if stored.created and not keep → discardUnused (existing guard)

store.addVersion with derivedFrom, inside the existing farm-locked transaction:
  source row ← SELECT … FOR SHARE where id, farm, item = v.itemId, deleted_at IS NULL, blob not purged
  if missing or sha differs → stale-revision
  existing ← live version on v.itemId with sha256 = v.sha256
  if existing → return it with reused = true (no new row)
  else existing insert path
```

### Strict reader subset (`bbox-quarter-v1`)

Accepted, everything else refused with a code and a pt-BR reason:

- Root entry `3D/3dmodel.model`, UTF-8, `unit` absent or `millimeter`. Any other unit → `unsupported-unit`. `requiredextensions` limited to the 3MF production extension and the Orca/Bambu namespace → otherwise `unsupported-extension`.
- Objects are a mesh, or components that each reference a mesh object, either in the root model or through a production-extension path to `3D/Objects/*.model`. One component level only → deeper nesting `unsupported-component`.
- Every transform (build and component) has exactly twelve finite numbers → otherwise `non-finite-transform`. The embedder `from_3mf` is not used for validation because it accepts `inf`/`nan` and treats missing text as identity; the reader validates text first, then converts with `from_3mf`.
- Plate membership from `Metadata/model_settings.config` `<plate>`/`<model_instance>` records. Each build item belongs to exactly one plate; an item on no plate or on two plates → `ambiguous-plate-membership`; file absent → `missing-plate-membership`. Plain single-plate 3MF files are therefore refused in v1 (see tradeoffs).
- Bed from `organizerBed` over `Metadata/project_settings.config`; it must be an axis-aligned rectangle → otherwise `unsupported-bed`. Plate origin from `plateOrigin(plate, plateCount, width, height)`. `bed_exclude_area` rectangles and the estimated prime tower (`primeTower`, `organizer-prime-tower.ts:79`) become blocked rectangles.
- Selected plate has a `Metadata/plate_<n>.gcode` entry → `selected-plate-sliced`. v1 never produces a project whose G-code disagrees with its geometry; it neither deletes nor keeps stale G-code.
- Limits on top of `DEFAULT_ZIP_LIMITS`: at most 64 items on the plate, 2,000,000 vertices read across the plate's meshes, 512 × 512 placement cells. Exceeding any → `limit-exceeded`. Mesh entries are read with the existing `ZipArchive.read` cap.

### Grid-to-physical convention

Millimetres, +X right, +Y up (no display flip on the server). Cell `(i, j)` at resolution `r = max(1, ceil(max(width, height) / 512))` mm covers `[ox + i·r, ox + (i+1)·r) × [oy + j·r, oy + (j+1)·r)` relative to the plate origin `(ox, oy)`. An item's footprint is the outward-rounded rectangle of its XY bounds, dilated by `ceil(spacingMm / 2r)` cells as the kernel pad. A quarter turn rotates about the bounds centre `c`, so the rotated bounds are exact (width and height swap) and no mesh is re-read. For a placement whose raw footprint's minimum cell is `(i, j)`, the new transform is

`M' = T(target − rotatedMin) · T(c) · Rz(k·90°) · T(−c) · M`,

where `target = (ox + i·r, oy + j·r)`. Only X and Y translation and a Z rotation change; Z translation, scale and any existing tilt are preserved by composition. The first test pins this against `organizerPatternFits`' raw-offset convention with an asymmetric footprint and a nonzero original transform.

### Atomicity, cancellation and idempotency

| Moment of failure or cancel                      | Source bytes | Result bytes                       | Version rows      | Caller sees                             |
| ------------------------------------------------ | ------------ | ---------------------------------- | ----------------- | --------------------------------------- |
| Any refusal during preview                       | untouched    | none                               | none              | 422 with code and pt-BR reason          |
| Abort or error before put completes              | untouched    | partial temp file removed by put   | none              | request aborted / 503                   |
| `ingest`, reopen check or abort after put        | untouched    | discarded via `discardUnused`      | none              | 422 `write-verification-failed`/abort   |
| Source deleted, purged or replaced before commit | untouched    | discarded                          | none              | 409 `source-changed` (`stale-revision`) |
| Commit succeeded, response lost                  | untouched    | kept                               | one new version   | unknown; client re-lists versions       |
| Same save repeated after unknown outcome         | untouched    | identical bytes, deduplicated blob | existing returned | 201 `reused: true`                      |

Cancellation is honoured at phase boundaries up to and including the moment before `addVersion`; once the store transaction starts, the operation completes or fails as a unit and is not cancellable. The client never retries automatically. The source is never opened for writing in any branch: the writer reads it through `ZipSource.read`, and put writes a new content-addressed blob. `no-change` refuses a plan that moves nothing, so the result digest cannot equal the source digest in practice, and `derivedFrom` plus the digest check refuses a result that is the source. Repeat saves are idempotent by content because the writer is deterministic for a given source, proposal and zlib build, and `addVersion` reuses a live version on the same item with the same digest instead of appending a duplicate. Bytes and database are still not one transaction; an orphaned blob after a failed discard is left to the retention sweep, as today.

### Interface depth

The public surface is one route with an optional `save` member and three shared functions. Behind it sit a strict XML/geometry reader, membership resolution, bed and exclusion geometry, raster placement through the existing nest primitives, matrix composition, byte-span splicing, a ZIP writer, a reopen verifier, deterministic plan hashing and a store-level compare-and-set. The caller supplies only choices a user can make (plate, spacing, rotation) and the digest of what it saw. It cannot express a transform, an entry to drop, or a source other than the one it named, so the hard-to-misuse path is the only path (per encode-lessons-in-structure). The wire body is parsed by zod in `organize.ts` into domain types before anything else runs (per boundary-discipline).

## Synthesis decision

_Left for the parent and judge._

## Tradeoffs accepted

- We accept arranging rectangular bounding boxes, not true outlines, in exchange for exact quarter-turn geometry, no mesh re-reads and a conservative result that cannot overlap. Packing is looser for L-shaped or round parts.
- We accept that the server recomputes the arrangement on save (CPU twice) in exchange for never accepting a client-built transform and getting stale-source detection for free from the digest.
- We accept refusing projects whose selected plate is sliced, plain single-plate 3MF files without plate records, non-millimetre units, deep component trees and non-rectangular beds, in exchange for a reader whose every accepted input is one the writer can preserve. Each refusal names its reason; none drops data.
- We accept that plate thumbnails (`Metadata/plate_<n>.png`) and `slice_info` estimates in the result still describe the source layout, in exchange for byte-for-byte preservation of every entry except the root model. The preview UI labels the thumbnail as the source's.
- We accept no copies, fill, lattice or centring in v1 (`organizerNest` runs with `fill: false`, `latticeLayout` returning `null`, identity `centerLayout`), in exchange for a result whose build-item set equals the source's.
- We accept refusing a plan with any unplaced item (`does-not-fit`) instead of leaving it in place or moving it off the plate.
- We accept recording provenance only as default version notes plus the in-transaction `derivedFrom` check, in exchange for no migration in the first slice (see owner questions).
- We accept a hand-written ZIP writer limited to the reader's own subset (no ZIP64, methods 0 and 8), in exchange for raw entry copying that no general ZIP library offers without re-encoding.

## Alternatives considered

- **Browser arranges and uploads a new file through the existing upload with `itemId`.** Smallest server change, but the browser would hold a 3MF writer, the upload cannot bind to a reviewed source, and the server cannot prove the bytes came from that source. Shallow interface: exposes the whole archive to the caller. Rejected.
- **Server applies a client-supplied edit list (`key → transform`).** Allows manual nudging later, but the public surface becomes arbitrary transforms the server must validate against geometry it would recompute anyway, and stale detection needs a separate mechanism. Kept as a later extension that can reuse the same writer; rejected for v1.
- **Persistent organizer job (table, worker, states, explicit cancel).** Gives long-running progress and cancellation during writing through `OrganizerProgress`, but adds schema, a worker and shared mutable job state for a bounded synchronous operation. Rejected until limits prove insufficient.
- **Parse the whole 3MF into a model and re-serialize it.** Natural for an editor, but loses unknown extensions, attribute order, comments and vendor metadata, which is exactly what must be preserved. Rejected in favour of byte-span splicing.

## Open questions and risks

Owner decisions (the rest are reversible engineering defaults recorded above):

1. Must a durable parent-version link (new column and migration on `farm.library_versions`) exist before saving arranged versions is enabled, or are default notes plus the save-time `derivedFrom` check enough for the first release?
2. Should saving an arranged version write an audit row (new action type), given that browser uploads write none today (`store.ts` audits only metadata edits and deletion)?
3. May the shared-only first slice land before prerequisites [#1052](https://github.com/bloodf/Open3DFarmManager/issues/1052), [#1053](https://github.com/bloodf/Open3DFarmManager/issues/1053), [#993](https://github.com/bloodf/Open3DFarmManager/issues/993) and [#996](https://github.com/bloodf/Open3DFarmManager/issues/996) close, with the server and UI slices waiting for them?

Risks:

- Orca/Bambu plate membership and instance numbering in `model_settings.config` are taken from the slicer's file format, not verified against repository fixtures. The first reader test must use a fixture exported by the slicer, not only a hand-written one.
- Whether `model_settings.config` `<assemble>` transforms must change with build-item transforms is unverified; v1 leaves them byte-identical and the risk is a slicer reopening the result with a stale assembly view.
- Determinism across zlib versions is not guaranteed; a re-save after an upgrade could append a second version with different bytes.
- Whether `addVersion`'s returned-failure branches after item insertion roll back (`store.ts:587`) remains unverified; `derivedFrom` always targets an existing item, so the item-insert path is not exercised.

## Next implementation step

Write `packages/shared/src/print-file/3mf-plate-model.ts` with `tests/unit/print-file-3mf-plate-model.test.ts`: a strict reader that returns the selected plate's identified, millimetre-bounded build items with transform spans, and refuses every code in the reader subset above.

### Slice plan and test ownership

Each slice is one PR with new exact test files only; no existing test is changed.

| Slice | Files                                                                        | Exact test file (new)                                 | Asserts                                                                                                                                                                                                                          |
| ----- | ---------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `3mf-plate-model.ts`                                                         | `tests/unit/print-file-3mf-plate-model.test.ts`       | Two-plate fixture, two instances of one object get distinct keys; composed component transform bounds; every refusal code; source buffer unchanged.                                                                              |
| 2     | `zip-rewrite.ts`                                                             | `tests/unit/print-file-zip-rewrite.test.ts`           | Unchanged entries byte-identical (local header and data); replaced entry CRC and sizes; `ZipArchive.open` reopens; entry order kept; refusal on ZIP64 source.                                                                    |
| 3     | `organizer-plate-place.ts`                                                   | `tests/unit/orca-ports/organizer-plate-place.test.ts` | Determinism; asymmetric footprint with nonzero original transform and a quarter turn lands at exact millimetres; blocked rectangle respected; `does-not-fit`.                                                                    |
| 4     | `3mf-arrange.ts`                                                             | `tests/unit/print-file-3mf-arrange.test.ts`           | Propose → write → `readArrangedCheck`; other plate's transforms and every other entry identical; `planDigest` stable; `no-change`; `selected-plate-sliced`; `ingest` accepts the result.                                         |
| 5     | `append.ts` (extracted), `organize.ts`, `store.ts` `derivedFrom`, route file | `tests/unit/library-organize-route.test.ts`           | Source digest mismatch, deleted source, non-writer role, mode mismatch, `plan-changed`, abort before commit discards the blob, repeat save returns `reused`. Store compare-and-set needing Postgres waits for the database gate. |
| 6     | `useOrganizePlate.ts`, detail view                                           | `tests/unit/library-organize-composable.test.ts`      | Save sends only the reviewed digest; refusal text shown; no automatic retry after an unknown outcome.                                                                                                                            |

Upload behaviour after the slice-5 extraction is covered by the existing upload test files, selected by exact path by the independent gate; they are not modified.
