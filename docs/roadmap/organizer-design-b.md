# Organizer result application design (Candidate B)

Snapshot: designed against commit `5cb9193da45fb66afe0845b4e9907b3835e96508` (building on grounding commit `4834610b154561e902575d0c6ee7abb1216d78b8`). This is a static architecture and type sketch, not an implemented feature, runtime test result, or completion claim.

## Problem

We want the smallest real vertical slice that arranges one plate of a library `.3mf` project and explicitly saves the result as a new, validated library version—preserving source bytes on cancellation, failure, or success, retaining plate/object identities and metadata, and emitting zero printer commands. Today the repository's pieces do not connect: [`readThreeMf`](../../packages/shared/src/print-file/3mf-meta.ts) extracts permissive slicer metadata without reading `3D/3dmodel.model` geometry, units, or build-item identities; [`organizerNest`](../../packages/shared/src/orca-organizer/organizer-nest.ts) expects caller-supplied millimetre footprints and has no 3MF caller; [`from_3mf`](../../packages/shared/src/orca-embedder/embedder-transforms.ts) accepts `inf` and `nan`; [`plate-arranger.vue`](../../apps/farm/app/pages/tools/plate-arranger.vue) arranges hand-typed relative cells; and [`PostgresLibrary.addVersion`](../../apps/farm/server/utils/library/store.ts) appends versions with no source compare-and-set binding, no lineage/audit row, and no guarantee that post-insert failures roll back SQL writes.

## Usage (caller's view)

Callers interact with two deep entrypoints: a pure shared 3MF organizer module (`@open3dfarmmanager/shared`) and a server library-arrangement service (`apps/farm/server/utils/library/arrange.ts`) wired into `libraryRoutes`. Callers never touch XML tags, 4x4 matrices, raster grids, or ZIP entries.

### 1. Preview route (`POST /api/farms/:farmId/library/arrange/preview`)

```ts
// apps/farm/server/utils/library/routes.ts (new operation: 'arrange-preview')
const body = arrangePreviewBody.safeParse(await readBoundedJson(event.req))
if (!body.success) throw invalid()

const ac = new AbortController()
event.req.signal?.addEventListener('abort', () => ac.abort(), { once: true })

const outcome = await previewLibraryPlateArrangement(
  runtime,
  authority,
  body.data, // { sourceVersionId, sourceSha256, plate, params }
  ac.signal,
)
if (!outcome.ok) return arrangeFailure(outcome, false)
return { proposal: outcome.proposal }
```

### 2. Explicit apply route (`POST /api/farms/:farmId/library/arrange/apply`)

```ts
// apps/farm/server/utils/library/routes.ts (new operation: 'arrange-apply')
const body = arrangeApplyBody.safeParse(await readBoundedJson(event.req))
if (!body.success) throw invalid()

const ac = new AbortController()
event.req.signal?.addEventListener('abort', () => ac.abort(), { once: true })

const outcome = await applyLibraryPlateArrangement(
  runtime,
  authority,
  body.data, // { sourceVersionId, sourceSha256, plate, params, expectedProposalDigest, target, originalName?, notes? }
  ac.signal,
)
if (!outcome.ok) return arrangeFailure(outcome, true)
event.res.status = 201
return {
  item: outcome.item,
  version: publicVersion(outcome.version),
  deduplicated: outcome.deduplicated,
  proposal: outcome.proposal,
}
```

### 3. Pure unit & synthetic fixture harness

```ts
// tests/unit/print-file-3mf-arrange.test.ts
import {
  planThreeMfArrangement,
  buildArrangedThreeMf,
  verifyArrangedThreeMf,
} from '@open3dfarmmanager/shared'
import { bufferSource } from '../../packages/shared/src/print-file/zip.ts'

const source = bufferSource(fixture3mfBytes)
const planned = await planThreeMfArrangement(source, {
  plate: 1,
  spacingMm: 2,
  rotation: 'quarter-turn', // 'keep' | 'quarter-turn' | { stepDeg: number }
  resolutionMm: 0.5,
  center: true,
  fill: false,
  copies: 1,
})
if (!planned.ok) throw new Error(planned.reason)

const chunks: Uint8Array[] = []
const built = await buildArrangedThreeMf(source, {
  ...planned.request,
  expectedProposalDigest: planned.proposal.proposalDigest,
})
if (!built.ok) throw new Error(built.reason)
for await (const chunk of built.archiveStream) chunks.push(chunk)

const outBytes = Buffer.concat(chunks)
const verified = await verifyArrangedThreeMf(
  bufferSource(outBytes),
  built.proposal,
)
// verified.ok === true; source bytes untouched; plate 1 G-code stripped; plate 2 preserved
```

## Shape

### Module ownership map

| Module                                                   | Responsibility                                                                                                                           | Visibility                                                |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `packages/shared/src/print-file/zip.ts`                  | Add bounded non-ZIP64 `writeZipStream` reusing `DEFAULT_ZIP_LIMITS`, `validateName`, `crc32`, and `node:zlib`                            | Internal to `packages/shared` + existing `zip.ts` exports |
| `packages/shared/src/print-file/3mf-package.ts`          | Strict 3MF package reader/patcher/verifier: XML parsing, unit & finite-matrix validation, plate membership, byte-preserving build patch  | Private to `packages/shared` (never re-exported)          |
| `packages/shared/src/orca-organizer/plate-arrange.ts`    | Pure deep facade: `planThreeMfArrangement`, `buildArrangedThreeMf`, `verifyArrangedThreeMf` bridging validated meshes to `organizerNest` | Public via `packages/shared/src/index.ts`                 |
| `apps/farm/server/utils/library/arrange.ts`              | Server orchestration: source `ZipSource` (server blob or Connector relay), stream-to-storage, `ingest` + reopen verification, cleanup    | Server-only (`routes.ts`)                                 |
| `apps/farm/server/utils/library/store.ts` + `0137_*.sql` | `getArrangeSource` + CAS `addArrangedVersion` checking live source `(versionId, sha256)`, recording lineage & audit atomically           | Server-only (`arrange.ts`)                                |
| `apps/farm/server/api/farms/[farmId]/library/arrange/*`  | Thin Nuxt handlers delegating `arrange-preview` and `arrange-apply` to `libraryRoutes`                                                   | HTTP boundary                                             |

### Core domain types and signatures

```ts
// packages/shared/src/orca-organizer/plate-arrange.ts
// Node type-stripping compatible (no parameter properties, no enums).

export type ArrangeRotationPolicy =
  'keep' | 'quarter-turn' | { readonly stepDeg: number }

export interface ArrangePlateRequest {
  readonly plate: number // integer 1..256
  readonly spacingMm: number // finite >= 0
  readonly rotation: ArrangeRotationPolicy
  readonly resolutionMm: number // finite > 0
  readonly center: boolean
  readonly fill: boolean
  readonly copies: number // integer 1..ORGANIZER_MAX_COPIES (300)
  /** Optional explicit bed polygon (mm) when project_settings.config omits printable_area. */
  readonly bedPolygonMm?: readonly (readonly [number, number])[]
}

/** Stable identity of a <build><item> instance across multi-instance objects and plates. */
export interface ThreeMfItemIdentity {
  readonly buildIndex: number // 0-based position in <build><item>
  readonly objectId: string
  readonly instanceIndex: number // 0-based occurrence of objectId in <build>
  readonly name: string
  readonly uuid?: string // present when 3MF Production extension is active
}

export interface PlacedItemSummary {
  readonly identity: ThreeMfItemIdentity
  readonly angleDeg: number
  readonly boundsMm: readonly [
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ]
  readonly deltaMm: readonly [dx: number, dy: number]
}

export interface AddedCopySummary {
  readonly source: ThreeMfItemIdentity
  readonly copyNumber: number
  readonly angleDeg: number
  readonly boundsMm: readonly [
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ]
}

export interface ArrangementProposal {
  readonly proposalDigest: string // canonical SHA-256 over params + bed + transforms + unplaced + invalidated
  readonly plate: number
  readonly totalPlates: number
  readonly bedBoundsMm: readonly [
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ]
  readonly effectiveSpacingMm: number // max(spacingMm, by-object extruder clearance)
  readonly placed: readonly PlacedItemSummary[]
  readonly unplaced: readonly ThreeMfItemIdentity[]
  readonly addedCopies: readonly AddedCopySummary[]
  readonly invalidatedGcodePaths: readonly string[] // e.g. ['Metadata/plate_1.gcode']
}

export type ArrangeRefusalCode =
  | 'cancelled'
  | 'not-zip-or-3mf'
  | 'zip-limit-exceeded'
  | 'invalid-xml'
  | 'bad-unit'
  | 'non-finite-transform'
  | 'ambiguous-identity'
  | 'ambiguous-plate-membership'
  | 'plate-missing'
  | 'plate-empty'
  | 'missing-bed-geometry'
  | 'bad-params'
  | 'spacing-exceeds-bed'
  | 'grid-budget-exceeded'
  | 'proposal-mismatch'
  | 'verification-failed'

export type ArrangePlanResult =
  | {
      readonly ok: true
      readonly request: ArrangePlateRequest
      readonly proposal: ArrangementProposal
    }
  | {
      readonly ok: false
      readonly code: ArrangeRefusalCode
      readonly reason: string
    }

export type ArrangeBuildResult =
  | {
      readonly ok: true
      readonly proposal: ArrangementProposal
      /** Single-use lazy stream; source is only read as chunks are pulled. */
      readonly archiveStream: AsyncIterable<Uint8Array>
    }
  | {
      readonly ok: false
      readonly code: ArrangeRefusalCode
      readonly reason: string
    }

export async function planThreeMfArrangement(
  source: ZipSource,
  request: ArrangePlateRequest,
  options?: { readonly signal?: AbortSignal },
): Promise<ArrangePlanResult> {
  // TODO:
  // 1. Validate request via checkOrganizerParams; normalize rotation -> stepDeg.
  // 2. Throw/return 'cancelled' immediately if options?.signal?.aborted.
  // 3. Load strict 3MF subset via private `loadArrangeableThreeMf(source, request.plate, request.bedPolygonMm, signal)`.
  // 4. Compute pure arrangement via private `computePlateArrangement(loaded, request, signal)`.
  // 5. Return sealed { ok: true, request, proposal } (no matrices, no XML, no meshes leaked).
  throw new Error('not implemented')
}

export async function buildArrangedThreeMf(
  source: ZipSource,
  request: ArrangePlateRequest & { readonly expectedProposalDigest?: string },
  options?: { readonly signal?: AbortSignal },
): Promise<ArrangeBuildResult> {
  // TODO:
  // 1. Load strict 3MF + compute arrangement identically to planThreeMfArrangement.
  // 2. If expectedProposalDigest is provided and differs from computed proposalDigest,
  //    refuse with { ok: false, code: 'proposal-mismatch', reason }.
  // 3. Return { ok: true, proposal, archiveStream } where archiveStream lazily:
  //    a) checks signal?.aborted before every entry,
  //    b) streams untouched ZIP entries from `source` byte-verified by CRC,
  //    c) writes patched `3D/3dmodel.model` (only selected plate placed items + added copies),
  //    d) writes patched `Metadata/model_settings.config` (only if addedCopies > 0),
  //    e) omits `Metadata/plate_<plate>.gcode*` and removes plate_<plate>'s stale <plate> block
  //       from `Metadata/slice_info.config` (preserving all other plates intact).
  throw new Error('not implemented')
}

export async function verifyArrangedThreeMf(
  source: ZipSource,
  expected: ArrangementProposal,
  options?: { readonly signal?: AbortSignal },
): Promise<
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: ArrangeRefusalCode
      readonly reason: string
    }
> {
  // TODO:
  // Reopen written archive via ZipArchive.open, verify unit='millimeter', finite transforms,
  // selected plate has expected.placed.length + expected.addedCopies.length + expected.unplaced.length
  // items with matching identities, no invalidated G-code path remains for expected.plate, and
  // untouched plates' item counts and G-code entries match.
  throw new Error('not implemented')
}
```

```ts
// apps/farm/server/utils/library/arrange.ts

export interface ArrangePreviewInput {
  readonly sourceVersionId: string
  readonly sourceSha256: string
  readonly plate: number
  readonly params: Omit<ArrangePlateRequest, 'plate'>
}

export type ArrangeTargetInput =
  | { readonly mode: 'append-to-source-item' }
  | {
      readonly mode: 'new-item'
      readonly title: string
      readonly tags?: readonly string[]
    }

export interface ArrangeApplyInput extends ArrangePreviewInput {
  readonly expectedProposalDigest: string
  readonly target: ArrangeTargetInput
  readonly originalName?: string
  readonly notes?: string
}

export async function previewLibraryPlateArrangement(
  runtime: LibraryRuntime,
  authority: Authority,
  input: ArrangePreviewInput,
  signal?: AbortSignal,
): Promise<
  | { ok: true; proposal: ArrangementProposal }
  | LibraryFailure
  | {
      ok: false
      reason: 'arrange-refused'
      message: string
      code: ArrangeRefusalCode
    }
> {
  // TODO:
  // 1. Validate UUID/sha256/plate/params at boundary.
  // 2. Call runtime.store.getArrangeSource({ ...authority, sourceVersionId, sourceSha256 }) (checks writer role,
  //    live unpurged 3MF source matching sha256, and approved Connector if source lives on Connector).
  // 3. Construct ZipSource via blobSource (server) or relay.read (connector).
  // 4. Call planThreeMfArrangement(source, { plate: input.plate, ...input.params }, { signal }).
  // 5. Return proposal without writing any blob or DB row.
  throw new Error('not implemented')
}

export async function applyLibraryPlateArrangement(
  runtime: LibraryRuntime,
  authority: Authority,
  input: ArrangeApplyInput,
  signal?: AbortSignal,
): Promise<
  | (AddVersionResult & { proposal: ArrangementProposal })
  | LibraryFailure
  | {
      ok: false
      reason: 'arrange-refused' | 'validation-failed'
      message: string
      code?: ArrangeRefusalCode
    }
> {
  // TODO:
  // 1. Check runtime.store.uploadContext(...) and runtime.store.getArrangeSource(...) before moving bytes.
  // 2. Call buildArrangedThreeMf(sourceZip, { plate, ...params, expectedProposalDigest }, { signal }).
  // 3. Stream built.archiveStream into blobs.put(..., { maxBytes: LIBRARY_MAX_UPLOAD_BYTES }) or relay.put(...).
  //    (On signal abort or mid-stream throw, put() cleans up temp file; return aborted/failed cleanly.)
  // 4. In try { ... } finally { if (stored.created && !keep) discardUnused(...) }:
  //    a) Construct storedRangeSource from stored.sha256 + stored.size.
  //    b) Run ingest('3mf', storedRangeSource) -> reject 422 if invalid.
  //    c) Run verifyArrangedThreeMf(storedRangeSource, built.proposal, { signal }) -> reject if mismatch.
  //    d) Call runtime.store.addArrangedVersion({ ...authority, source: { versionId, sha256, plate, proposalDigest },
  //       target: input.target, confirmFile, version: { ... } }).
  //    e) Set keep = !added.orphanedServerCopy && storedLocationMatches.
  throw new Error('not implemented')
}
```

### Load-bearing decisions, interface depth, and invariants

- **Data structures & identity (`per encode-lessons-in-structure`):** `ThreeMfItemIdentity` (`buildIndex`, `objectId`, `instanceIndex`, `uuid?`) anchors every item across `3D/3dmodel.model` and `Metadata/model_settings.config`, preventing name collisions or post-sort index confusion. `ArrangementProposal.proposalDigest` binds the reviewed geometry/transforms/plate/source hash into one opaque compare-and-set token.
- **Interface depth (`per boundary-discipline`, `minimize-reader-load`):** The public boundary exposes three pure functions (`planThreeMfArrangement`, `buildArrangedThreeMf`, `verifyArrangedThreeMf`) and two server actions (`previewLibraryPlateArrangement`, `applyLibraryPlateArrangement`). Callers never see XML DOM/spans, coordinate-frame math, footprint grids, or ZIP central directories; all strictness rules live inside `3mf-package.ts`.
- **Single source of truth (`per single-owner`):** `zip.ts` owns ZIP binary reading and writing (no second ZIP parser/writer); `3mf-package.ts` owns strict XML/Orca package parsing and patching; `PostgresLibrary` owns all version, quota, CAS, lineage, and audit persistence.
- **Explicit transform & plate conventions:**
  - World-to-plate-local uses `plateOrigin(plate, totalPlates, bedW, bedH)` (`organizer-plate-origin.ts`).
  - Placement composes `T_world(ox, oy, 0) * T_plate(dx, dy, 0) * R_z(angleDeg, pivotWorld) * M_orig` (preserving original Z height and non-XY orientation).
  - Unplaced originals remain in `<build>` at `M_orig`, are listed in `proposal.unplaced`, and are never silently dropped.
  - Modified `plate` strips `Metadata/plate_<plate>.gcode*` and removes `<plate>` index `plate` from `Metadata/slice_info.config` so `readThreeMf` / Connector preflight cannot treat rearranged geometry as startable without re-slicing. Untouched plates and unrelated ZIP entries pass through byte-verified.
- **Refusal, failure, cancellation, and atomicity semantics:**
  - _Refused inputs (fail closed with pt-BR reason):_ non-`millimeter` unit on main or component model; non-finite transform (`inf`/`nan`/malformed) parsed via a strict finite parser (never `embedder-transforms.ts`'s `inf`/`nan`-accepting parser); cyclic or >16-deep component graphs; duplicate object IDs; missing `model_settings.config` when `plate > 1` or multi-plate; conflicting plate claims; empty/missing plate; missing `printable_area` without explicit `bedPolygonMm`; grid budget (>2048x2048 cells or `organizerNest` work cap) exceeded.
  - _Cancellation:_ `AbortSignal` aborts preview immediately with zero writes; aborting during `buildArrangedThreeMf` stream stops `blobs.put`/`relay.put` before rename (`blob-store.ts:173` unlinks temp file), or if already renamed, `finally` invokes `discardUnused` (`routes.ts:516`).
  - _Atomicity:_ Preview writes nothing. Apply re-checks live source `(sourceVersionId, sourceSha256)` under `pg_advisory_xact_lock('library:' + farmId)` and `lockLibraryBlob(tx, sha256)`, writes `library_versions` + `library_version_arrangements` (provenance + audit) in one SQL transaction, and throws `AbortTransaction` on any post-insert error so `this.scoped` rolls back SQL cleanly (`store.ts:255`). Source bytes and source version row are never mutated or overwritten.
- **Deliberately out of scope:** No printer commands, no Connector safety changes, no replay auto-selection/auto-start, no automatic retry, no client-side 3MF rewriting, and no edits to the existing manual raster tool [`plate-arranger.vue`](../../apps/farm/app/pages/tools/plate-arranger.vue).

## Synthesis decision

_Left for parent synthesis and judge._

## Tradeoffs accepted

- We accept **streaming recomputation during `apply`** (re-opening `source` and verifying `proposalDigest`) in exchange for **zero server-side mutable job/draft tables and zero orphan staged blobs** when users preview and abandon or cancel.
- We accept **requiring `printable_area` or an explicit `bedPolygonMm`** (refusing otherwise) in exchange for **never silently assuming a 256 mm bed** on unknown farm printers.
- We accept **adding one small lineage/audit table (`farm.library_version_arrangements`)** in exchange for **leaving all existing `farm.library_versions` queries and deduplication indexes untouched** while making browser arrange-save provenance and audit atomic in one transaction.
- We accept **in-memory parsing of `3D/3dmodel.model` up to bounded `ZipLimits.maxEntryBytes` (64 MiB)** in exchange for **deterministic XML/DOM verification before patching**, while streaming untouched ZIP entries (e.g. large G-codes/thumbnails) directly from `ZipSource`.

## Alternatives considered

1. **Client-orchestrated pipeline (`prepare` JSON -> browser arrange -> upload via `POST /library`):**
   - _Complexity exposed vs hidden:_ Exposes mesh footprints, 3MF transforms, and source-binding proofs across HTTP; forces callers to coordinate 3+ calls and re-upload up to 512 MiB from the browser (especially wasteful in Connector storage mode).
   - _Why it lost:_ Split ownership and weak trust boundary—the existing `POST /library` route cannot prove uploaded bytes actually derived from a reviewed `(sourceVersionId, sourceSha256, plate)` without re-running or trusting client assertions.
2. **Server-side stateful `OrganizerProgressJob` + staged temp-file draft store:**
   - _Complexity exposed vs hidden:_ Exposes job IDs, polling state (`running`/`ready`/`writing`), and staged file cleanup/GC across requests.
   - _Why it lost:_ Temporal decomposition and shared mutable state (`per separate-before-serializing-shared-state`) that duplicates `BlobStore` / `ConnectorLibraryRelay` lifecycles around local filesystem paths (`destination: string`) incompatible with Connector-mode storage.

## Open questions and risks

1. **Target item default on save:** Should the first UI action default to appending a new version onto the source `LibraryItem` (`append-to-source-item`), creating a new `LibraryItem` (`new-item`), or requiring an explicit user choice when unplaced parts exist?
2. **Missing `printable_area` fallback:** When a `.3mf` lacks `Metadata/project_settings.config` `printable_area`, should the server refuse with `missing-bed-geometry` unless the caller supplies a bed polygon, or fall back to upstream's 256 × 256 mm default?
3. **Unplaced parts save policy:** When `proposal.unplaced.length > 0`, is explicit user confirmation sufficient to save (keeping unplaced originals at original coordinates), or should partial-placement saves be blocked in the first slice?
4. **Risk — Orca XML namespace quirks:** As noted in the vendored reference (`shape_arrange.py`), OrcaSlicer can emit unbound `slic3rpe:` prefixes in `Metadata/model_settings.config`; strict XML parsing in `3mf-package.ts` must handle declared/known Orca extensions cleanly without corrupting unrelated XML on rewrite, verified by synthetic multi-plate fixtures.

## Next implementation step

Implement `writeZipStream` in `packages/shared/src/print-file/zip.ts` alongside the strict `3mf-package.ts` reader/patcher/verifier and `plate-arrange.ts` pure facade, backed by synthetic unit fixtures before wiring DB/HTTP routes.

### Exact first implementation slice & test ownership

1. **Slice 1A — ZIP stream writer + Strict 3MF & Pure Arrangement (`packages/shared`):**
   - Files: `packages/shared/src/print-file/zip.ts`, `packages/shared/src/print-file/3mf-package.ts` (new), `packages/shared/src/orca-organizer/plate-arrange.ts` (new), `packages/shared/src/index.ts`.
   - Test ownership (exact files):
     - `tests/unit/print-file-zip.test.ts` (extend with `writeZipStream` round-trip, CRC verification, ZIP64/limit refusal).
     - `tests/unit/print-file-3mf-arrange.test.ts` (new: multi-plate fixture with distinct `objectId`/`instanceIndex`, `millimeter` vs `inch` refusal, `inf`/`nan` matrix refusal, cyclic component refusal, missing/ambiguous `model_settings.config` refusal, quarter-turn & non-zero original transform composition, `fill` copy identity, unplaced original preservation, stale `plate_<n>.gcode` invalidation vs untouched plate preservation, reopen verification via `verifyArrangedThreeMf`, unchanged source buffer).
     - Re-run existing `tests/unit/print-file-3mf-meta.test.ts` only if `3mf-meta.ts` is touched (Slice 1A leaves `3mf-meta.ts` untouched).
2. **Slice 1B — Library CAS provenance migration, store & routes (`apps/farm/server`):**
   - Files: `infra/db/migrations/0137_library_version_arrangements.{up,down}.sql`, `apps/farm/server/utils/library/store.ts`, `apps/farm/server/utils/library/arrange.ts` (new), `apps/farm/server/utils/library/routes.ts`, `apps/farm/server/api/farms/[farmId]/library/arrange/{preview,apply}.post.ts` (new).
   - Test ownership (exact files):
     - `tests/unit/library-arrange-store.test.ts` (new: source CAS mismatch/deleted/purged refusal, role denial, unapproved Connector refusal, atomic lineage+audit+SQL rollback on post-insert failure).
     - `tests/unit/library-arrange-routes.test.ts` (new: preview writes zero blobs, `expectedProposalDigest` mismatch 409, mid-stream `AbortSignal` cleanup via `discardUnused`, `ingest` + `verifyArrangedThreeMf` gate, source bytes unchanged on cancel/fail/success, zero printer commands).
     - Existing `tests/unit/library-migration-boundaries.test.ts` and `tests/unit/library-migration-upgrade.test.ts` (for migration `0137` registration/upgrade check).
