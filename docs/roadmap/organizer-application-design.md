# Organizer application design

Final design for [#1137](https://github.com/bloodf/Open3DFarmManager/issues/1137), synthesized from [candidate A](organizer-design-a.md), [candidate B](organizer-design-b.md), their [comparison](organizer-design-comparison.md) and the [grounding](organizer-application-grounding.md). Static design only: nothing is implemented or tested here, and integration, database, security and end-to-end acceptance stay pending until the owner declares the project complete. Snippets are contracts, not production code.

## Problem

Arrange one plate of a live library 3MF version and append the result as a new version of the same item, never writing the source bytes and never dropping an object, plate or metadata entry. Nothing in the chain exists: `readThreeMf` never parses `3D/3dmodel.model`; `organizerNest` (exported from the package root) delegates placement to injected operations; `ZipArchive` only reads; `addVersion` has no source binding and, after inserting a version, can _return_ `storage-unavailable` (the final SELECT branch) inside a transaction that only rolls back on a _throw_. Grounding constraints 1–9 bind this design.

Primary evidence added in synthesis: the vendored, pinned plugin source `third_party/orca-ports/organizer-shape-bounds/shape_arrange.py` (GPL-3.0-or-later, upstream commit `c22d4d34`) documents that Orca assigns an instance to a plate **by position** (`_plate_of`, citing `PartPlateList::reload_all_objects`), that `<model_instance>` lists go stale for multi-instance objects, that `instance_id` is the object's occurrence in build order, that a project with no `<plate>` list puts everything on plate 1, that plates read `print_sequence` per plate, and that Orca writes undeclared `slic3rpe:` prefixes in `model_settings.config`. It also shows the plugin never touches `<assemble>`, which is not evidence that leaving it alone is correct. Membership therefore comes from geometry, not from A's record-based rule.

## Usage (caller's view)

One route, two modes. The browser sends only choices and, to save, the digest it reviewed; the server recomputes everything.

```text
POST /api/farms/{farmId}/library/versions/{versionId}/organize
{ "sourceSha256": "<hex64>", "plate": 2, "params": { "spacingMm": 6, "quarterTurns": true } }
→ 200 { "proposal": { "planDigest": "<hex64>", "plate": 2, "items": [{ "key": …, "beforeMm": …, "afterMm": …, "quarterTurns": 1 }] } }
→ 422 { "refusal": "item-crosses-plate", "message": "<pt-BR>" }
same body + { "save": { "planDigest": "<hex64>", "notes": "…" } }
→ 201 { "item": …, "version": …, "reused": false }   → 409 { "refusal": "plan-changed" | "source-changed" }
```

```ts
// apps/farm/app/composables/useOrganizePlate.ts (UI unit)
const organizer = useOrganizePlate(farmId)
const request = {
  versionId: v.id,
  sourceSha256: v.sha256,
  plate,
  params: { spacingMm: 6, quarterTurns: true },
}
const preview = await organizer.preview(request)
if (!preview.ok) showRefusal(preview.message)
else if (await confirmDrawn(preview.proposal.items)) {
  const saved = await organizer.save(request, preview.proposal.planDigest) // never retried automatically
}
```

```ts
// shared, from a synthetic unit test (no server)
const verified = await verifySource(bufferSource(bytes), sha256Hex(bytes))
assert(verified.ok)
const choices: ArrangeChoices = { plate: 2, spacingMm: 6, quarterTurns: true }
const planned = await planArrangement(verified.source, choices)
assert(planned.ok)
const built = await buildArrangement(
  verified.source,
  choices,
  planned.proposal.planDigest,
)
assert(built.ok)
const result = await collect(built.archive)
assert((await built.check(bufferSource(result))).ok) // compares against the verified original, not counts
```

## Shape

### Domain types (public surface, `packages/shared/src/print-file/3mf-arrange.ts`)

```ts
export interface ArrangeChoices {
  readonly plate: number
  readonly spacingMm: number
  readonly quarterTurns: boolean
}
export interface ItemKey {
  readonly buildIndex: number
  readonly objectId: string
  readonly occurrence: number
  readonly name: string
}
export interface RectMm {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}
export interface ArrangementProposal {
  readonly planDigest: string // opaque; inputs are private (see Plan digest)
  readonly plate: number
  readonly plateCount: number
  readonly bedMm: RectMm // plate frame
  readonly effectiveSpacingMm: number
  readonly items: readonly {
    key: ItemKey
    quarterTurns: 0 | 1 | 2 | 3
    beforeMm: RectMm
    afterMm: RectMm
  }[]
}
declare const verified: unique symbol
export type VerifiedSource = { readonly [verified]: true } // registered in a module-private WeakSet
export type ArrangeRefusal = {
  ok: false
  code: ArrangeRefusalCode
  reason: string
} // pt-BR reason
export function verifySource(
  source: ZipSource,
  expectedSha256: string,
  signal?: AbortSignal,
): Promise<
  { ok: true; source: VerifiedSource; sha256: string } | ArrangeRefusal
>
export function planArrangement(
  source: VerifiedSource,
  choices: ArrangeChoices,
  signal?: AbortSignal,
): Promise<{ ok: true; proposal: ArrangementProposal } | ArrangeRefusal>
export function buildArrangement(
  source: VerifiedSource,
  choices: ArrangeChoices,
  reviewedPlanDigest: string,
  signal?: AbortSignal,
): Promise<
  | {
      ok: true
      proposal: ArrangementProposal
      archive: AsyncIterable<Uint8Array>
      check(
        result: ZipSource,
        signal?: AbortSignal,
      ): Promise<{ ok: true } | ArrangeRefusal>
    }
  | ArrangeRefusal
>
```

`ArrangeRefusalCode` is a domain union (reader codes below plus `source-changed`, `plan-changed`, `does-not-fit`, `no-change`, `unsupported-for-apply`, `write-verification-failed`, `cancelled`). ZIP error codes collapse into `unreadable-archive`; the precise `ZipErrorCode` is logged server-side only. No transform text, byte span or edit list is public: `buildArrangement` recomputes the plan from the verified source and choices, refuses `plan-changed` unless the digest matches, and holds the computed edits privately. `check` is a closure over the verified original and those edits, so a caller cannot pair a result with a forged proposal (per encode-lessons-in-structure).

### Source identity

`verifySource` streams every byte through SHA-256 and compares with `expectedSha256`; only then registers the source. A caller string is never proof. The server passes the version row's digest, which the blob store derived from stored bytes, and the request's `sourceSha256` must equal it (else `source-changed`). Server blobs are content-addressed and never rewritten, so later random reads see the hashed bytes; ZIP CRC checks on every entry read add a second guard. Connector-relay sources are refused in the first apply profile until relay reads are digest-bound.

### Plan digest (private)

`planDigest = SHA-256("o3dfm-organizer-plan/v1\n" + canonicalJson(x))`, where `x` = verified source SHA, profile `organizer-apply-v1`, algorithm `bbox-quarter-v1`, plate, plate count, normalized choices (spacing as a finite number in [0, 20], boolean turns), validated bed rectangle, plate origin, grid resolution, effective spacing and its source (`requested` | `by-object-clearance`), blocked rectangles, and per selected item `{ buildIndex, quarterTurns, transformText }`. Canonical JSON: sorted keys, no whitespace, ECMAScript shortest number text, `-0` as `0`.

### Strict reader profile `plate-model-v1` (first unit)

Read over `ZipArchive` with `DEFAULT_ZIP_LIMITS`; a bounded strict byte tokenizer reports UTF-8 byte offsets. Accepted, otherwise refused with a code and pt-BR reason:

- `_rels/.rels` with exactly one 3dmodel start-part relationship; only start-part and thumbnail relationship types; `3D/_rels/3dmodel.model.rels` only 3dmodel targets that exist under `3D/Objects/` (`unsupported-relationship`, `missing-model`).
- Well-formed UTF-8 XML (fatal decoder); no DOCTYPE, entity declarations, CDATA or processing instructions besides the declaration (`malformed-xml`, `unsupported-xml`). Undeclared prefixes refused, except the `slic3rpe:` elements in `model_settings.config` documented by the plugin source, which are skipped and never interpreted.
- Model `unit` absent or `millimeter` in every model part (`unsupported-unit`). `requiredextensions` may name only production; elements from any non-core namespace inside `resources` or `build` and attributes outside one per-element allow-list constant (production `UUID`/`path` included) are refused (`unsupported-extension`, `unsupported-attribute`). `<metadata>` values are preserved, never interpreted.
- Objects of type `model` with a mesh, or components that each reference a mesh object (same part or a production `path`); one component level (`unsupported-object`, `unsupported-component`). Unique object IDs per part, unique UUIDs, resolvable references (`duplicate-identity`, `missing-reference`).
- Every transform: absent (identity) or exactly twelve finite decimals; every vertex coordinate finite (`non-finite-number`). Validation precedes `from_3mf`, which accepts `inf`/`nan`.
- Bed: `Metadata/project_settings.config` JSON with `printable_area` of four finite points forming an axis-aligned rectangle with positive extents, checked through `checkBed`, not `organizerBed` (which admits NaN). Missing file or key: `missing-bed`; other shapes: `unsupported-bed`. No 256 mm default. Each `bed_exclude_area` polygon becomes its bounding rectangle.
- Plates: `<plate>` records with `plater_id` exactly 1..n, n ≤ 256; no `model_settings.config` or no `<plate>` means one plate (`invalid-plates`, `plate-not-found`).
- Clearance: plate `print_sequence` overrides the project value (existing `clearance`). For `by object`, a missing, non-finite or negative radius is `unknown-clearance`; otherwise effective spacing is `max(spacingMm, clearance)`, refused at or above half the bed's short side (`usableBedSpacing`).
- Membership: each item's exact world XY bounds (every vertex through composed transforms) contained in exactly one plate area `plateOrigin(p, n, W, H) + bed`. Touching an area without containment: `item-crosses-plate`. Off-plate items are counted, not moved. No printable item on the plate: `empty-plate`.
- Budgets (defaults, overridable downward): 64 MiB model entry (ZIP cap), 64 object parts, 10,000 objects, 1,000 build items, 64 items on the selected plate, 2,000,000 transformed vertices including component expansion, XML depth 32, 32 attributes per element, 64 KiB per attribute value; the signal is checked every 65,536 tokens (`limit-exceeded`, `cancelled`).

The reader also reports facts the apply profile judges: `sliced` (`Metadata/plate_<n>.gcode` present), `assemble` (`<assemble>` present), `primeTower` (`disabled` | `possible`), `printable="0"` items and the archive's entry names.

### Coordinate and grid convention

- World: 3MF build millimetres, +X right, +Y away from the viewer in top view, +Z up, column vectors `p' = M·p`. Text `a0…a11` maps to `M = [[a0,a3,a6,a9],[a1,a4,a7,a10],[a2,a5,a8,a11],[0,0,0,1]]` (plugin `_mat_from_3mf`, `from_3mf` row-major storage).
- Plate frame: `q = p − O`, `O = plateOrigin(plate, plateCount, W, H)`; the bed `[bx0,bx1]×[by0,by1]` comes from `printable_area`.
- Grid: `r = max(1, ceil(max(W, H) / 512))` mm. Cell `(col i, row j)`, stored as `grid[j][i]`, covers `[bx0+i·r, bx0+(i+1)·r) × [by0+j·r, by0+(j+1)·r)`; row index grows with +Y, no display flip; `floor(W/r) × floor(H/r)` cells, partial edge cells unusable. Blocked rectangles stamp every cell they touch.
- Footprint: raw cells `ceil(w/r) × ceil(h/r)` anchored at the item's rotated bounds minimum; `pad = ceil(s/r)` for effective spacing `s`; kernel = raw grown by `pad`. A spot `(x, y)` is the kernel's minimum cell; it fits when the kernel lies inside the grid and hits no occupied raw cell (the `organizerPatternFits` rule), so parts end ≥ `s` apart and ≥ `s` from the bed edge.
- Transform: pivot `c` = centre of the item's current world XY bounds; `k` quarter turns counter-clockwise viewed from +Z using exact `cos/sin ∈ {0, ±1}`; `M' = T(d)·T(c)·Rz(k·90°)·T(−c)·M`, `d = O + (bx0 + (x+pad)·r, by0 + (y+pad)·r) − (c − (w'/2, h'/2))`, `d.z = 0`. Only XY translation and Z rotation change; scale, tilt and Z are kept.
- Fixture (exact): bed `0x0,200x0,200x180,0x180`, four plates, plate 4 (origin `(240, −216)`); object bounds `[0,30]×[0,10]`, `M = T(250, −200, 2)`; spacing 6 (r = 1, pad = 6); `k = 1`, spot `(0, 0)`. Expected `c = (265, −195)`, after bounds world `[246,256]×[−210,−180]`, text `0 1 0 -1 0 0 0 0 1 256 -210 2`.

Placement: `organizerNest` orchestrates (largest first, failed-first retry) with `fill: false`, lattice `null`, identity centring, and one injected `place` scanning rows then columns for the first fitting spot over turns `[0]` or `[0,1,2,3]`. Any unplaced item refuses the whole plan (`does-not-fit`); a plan that moves nothing is `no-change`.

### Apply profile `organizer-apply-v1` and writer

Apply additionally refuses (`unsupported-for-apply`): sliced selected plate; any `<assemble>` record; possible prime tower; `printable="0"` on the plate; Connector storage; `Metadata/plate_<n>.json` or a `slice_info.config` record for the selected plate; any entry outside an allow-list (content types, rels, model parts, `Metadata/{model_settings,project_settings,slice_info}.config`, `Metadata/plate_<m>.*` for other plates, selected-plate thumbnails, `Auxiliaries/**`). Assembly or plate-JSON variants become supported only after their semantics are pinned from approved Orca or plugin source, with notices, and covered by a fixture whose provenance is recorded. The selected plate's thumbnails remain the source's and the UI labels them.

`zip-rewrite.ts` (private): copies each other entry's local header, data and data descriptor bytes verbatim and its central record with only the offset changed; rewrites only the root model, stored with method 0 so output does not depend on zlib; the replaced entry keeps its name, timestamp and extra fields, gets fresh CRC and sizes, and must stay within ZIP32 and 512 MiB. Root model bytes equal the source except at the selected items' transform value spans (UTF-8 byte offsets) or one inserted ` transform="…"` before the tag end. `check` re-reads the result strictly and proves: identical raw bytes and central metadata for every copied entry; root model equal to source plus exactly the private edits; selected transforms equal the plan; same build-item set. Source and result are not both trusted from a metadata-only reader or a mocked round trip.

### Server and storage (deferred phases)

`organize.ts` parses the body with zod strict, calls `uploadContext` (writer role, approved Connector rules unchanged), loads the live version, refuses `source-changed` on digest mismatch, verifies, plans and returns the proposal. Save: `buildArrangement` → shared `appendStoredVersion` (extracted from the upload tail and reused by upload) → put → `ingest('3mf')` → `check` → **final cancellation point** → `store.addDerivedVersion`. After that point the abort is ignored and the outcome reported.

`addDerivedVersion` runs one farm-locked transaction: lock the source row `FOR SHARE` (same farm and item, live, unpurged, digest equal, else `stale-revision`); a live version on the item with the result digest returns `reused: true`; otherwise insert the version, a provenance row (`version_id`, `source_version_id`, `source_sha256`, plate, plan digest, profile) and an audit row (actor, action `library-version-arranged`, time). Every failure after the first insert **throws**, so the driver rolls back; no returned failure follows an insert. This needs a migration, which belongs to that phase.

| Failure or cancel                    | Source    | Result blob                 | Rows                         | Caller                   |
| ------------------------------------ | --------- | --------------------------- | ---------------------------- | ------------------------ |
| Refusal or preview                   | untouched | none                        | none                         | 422                      |
| Before or during put                 | untouched | temp removed by put         | none                         | aborted / 503            |
| ingest, check or abort before commit | untouched | best-effort `discardUnused` | none                         | 422 / aborted            |
| Source changed at commit             | untouched | best-effort discard         | none (rolled back)           | 409                      |
| Commit then response lost            | untouched | kept                        | version + provenance + audit | unknown; client re-lists |

Bytes and database are not one transaction: a failed discard leaves an orphan for the retention sweep. No automatic retry after an unknown save; a manual repeat is idempotent by digest. No route issues a print or printer command.

## Synthesis decision

Base **A** (parent and judge agree, 12/20 versus 10/20): narrow quarter-turn request, same item, fixed build-item set, refusal of sliced plates and unplaced items, raw-copy writer, original-source reopen check, explicit grid formula. Grafted from **B**: recompute-on-build with domain summaries (A's public transform text, spans and `ZipErrorCode` union removed; edits private); throw-on-post-insert rollback with atomic provenance and audit; refusal of missing bed geometry. Corrections: unforgeable verified-source identity; geometric membership from the plugin source instead of `<model_instance>` records; clearance-aware spacing; stored-method rewrite for determinism; assembly and plate-JSON variants refused. Rejected from B: copies, fill, arbitrary angles, centring, resolution and bed overrides, new-item target, partial saves, G-code stripping, count-only verifier and the PostgreSQL test replay. Rejected from A: record-based membership, audit as an owner question, upload-test replay.

## Tradeoffs accepted

- We accept bounding-box packing and quarter turns in exchange for exact bounds, no mesh re-reads and conservative non-overlap.
- We accept recomputing on save in exchange for never accepting client transforms.
- We accept refusing assembly records, possible prime towers, sliced or crossing items and unknown entries in exchange for an apply path whose preservation can be proved.
- We accept a full hash pass per request in exchange for source identity that is evidence, not a claim.
- We accept an uncompressed root model in exchange for byte-deterministic results across zlib builds.

## Alternatives considered

- Browser arranges and uploads: exposes a writer to the client and cannot prove derivation. Rejected.
- Client edit list applied by the server: wide surface, duplicate validation. Deferred.
- Persistent organizer job: schema and shared state for a bounded synchronous operation. Rejected.
- Parse and re-serialize the whole 3MF: loses unknown content. Rejected for span splicing.

## Open questions and risks

- If real Orca exports always carry `<assemble>`, apply refuses them until assembly semantics are pinned from approved source. The reader still serves preview.
- Strict containment is stricter than Orca's first-touch rule; overhanging items refuse.
- The fixture is hand-built from the plugin source and the 3MF core specification, not a slicer round trip; a slicer-exported fixture with recorded licence is required before apply ships.
- Prerequisites remain: #1053 and #1052 are met by code evidence from units 1–3, not by issue state; metadata authorization (#993) and file workflow gates (#996) need code evidence before unit 6.

## Next implementation step

Unit 1: `packages/shared/src/print-file/xml-strict.ts` and `3mf-plate-model.ts`, exposing `readPlateModel(source: ZipSource, request: { plate: number }, options?: { limits?: Partial<PlateModelLimits>; signal?: AbortSignal }): Promise<{ ok: true; model: PlateModel } | { ok: false; code: PlateModelRefusalCode; reason: string }>`, not re-exported from the package root. `PlateModel` carries profile, plate, plate count, bed rectangle, plate origin, blocked rectangles, print sequence, effective clearance, reported facts and selected items (`ItemKey`, printable flag, validated `Matrix4`, world bounds). Transform spans stay in a module-private map for unit 2. Test: `tests/unit/print-file-3mf-plate-model.test.ts`, with a fixture built in-test by the existing ZIP-builder pattern; its header records provenance (plugin path, commit, file SHA-256, GPL-3.0-or-later; 3MF core 2015/02 and production 2015/06) and copies no upstream code. Acceptance: a two-plate fixture with a production component, a repeated object (distinct occurrences) and an undeclared `slic3rpe:` element yields exact keys, bounds and plate assignment; the asymmetric four-plate fixture reports plate origin `(240, −216)`, world bounds `[250,280]×[−200,−190]` and plate 4; each refusal code has one case; the source buffer is byte-identical afterwards.

| Unit | Files                                     | New exact test                                                      |
| ---- | ----------------------------------------- | ------------------------------------------------------------------- |
| 2    | `print-file/zip-rewrite.ts`               | `tests/unit/print-file-zip-rewrite.test.ts`                         |
| 3    | `orca-organizer/organizer-plate-place.ts` | `tests/unit/organizer-plate-place.test.ts` (exact fixture above)    |
| 4    | `print-file/3mf-arrange.ts`, root export  | `tests/unit/print-file-3mf-arrange.test.ts`                         |
| 5    | store `addDerivedVersion`, migration      | `tests/unit/library-derived-version-store.test.ts` (SQL shape only) |
| 6    | `append.ts`, `organize.ts`, route         | `tests/unit/library-organize-route.test.ts`                         |
| 7    | composable and detail view                | `tests/unit/library-organize-composable.test.ts`                    |

Deferred to the owner completion gate: real PostgreSQL rollback and migration proof, database, security, integration and end-to-end suites. Mocked unit tests do not prove SQL rollback, and unchanged upload tests are not replayed.
