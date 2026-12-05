# Plate geometry and instance identity review

Writer adoption is blocked on the two corrections below. This review changes documentation only.

Reviewed repository head: `17e796f206b1d00206657fcbe08c5cfcf13d4a26`. The reviewed artifacts are [the final application design](../roadmap/organizer-application-design.md), [the integrated reader](../../packages/shared/src/print-file/3mf-plate-model.ts), and its bed and plate-origin helpers. Findings describe that head, not a later writer implementation.

## Primary source and scope

The approved primary is `bloodf/orca_organizer`, revision `c22d4d34cf408bccfe095c7208592604d95680ac`, [shape_arrange.py](https://github.com/bloodf/orca_organizer/blob/c22d4d34cf408bccfe095c7208592604d95680ac/shape_arrange.py). The locally inspected [vendored file](../../third_party/orca-ports/organizer-shape-bounds/shape_arrange.py) has SHA-256 `cbe5b79742bc03a9c846d574bc263681c597a5dfdab47b3dfe66d09af9cc7117`. Its [notice](../../third_party/orca-ports/organizer-shape-bounds/NOTICE) records Copyright (C) 2026 Heitor Ramon and GPL-3.0-or-later; see also [source licence provenance](orca-source-ports.md). No upstream implementation was copied into this review or its proof.

The exact source symbols inspected were `_mat_from_3mf`, `Package.items`, `Package._load_settings`, `Package._collect`, `Package.bed`, `Package.clearance`, `Package._add_plate_instances`, `plate_origin` and `_plate_of`. Source matching here means those plugin semantics. It does not independently certify OrcaSlicer's C++ implementation.

Build transforms place geometry. The reader exposes the build transform separately from the component-composed bounds and reports only the presence of `<assemble>`. Assembly transform meaning is reserved for `verify-orca-assembly-semantics`; this review neither interprets assembly transforms nor clears the design's assembly refusal for apply.

## Findings required before writer adoption

### 1. Part subtype metadata is ignored

`readModelSettings` reads object names but ignores `<part id="…" subtype="…">`. `expand` consequently includes every referenced mesh. The primary's `Package._load_settings` records part subtypes, and `Package._collect` includes a mesh only when its subtype is `normal_part`, defaulting to that value when absent.

The standalone proof gives object 1 a component referencing object 2 in a production part. With `<object id="1"><part id="2" subtype="modifier"/></object>` in settings, the reader still returns a printable item with world bounds `[45,57] × [47,53]`. The primary would collect no printable mesh for that object. Mixed normal and modifier components can likewise change membership or bounds because the reader includes the modifier. This is a source-semantic discrepancy, even though larger bounds can sometimes be conservative.

Narrow correction acceptance: before apply, either refuse explicit non-normal part subtypes under a documented unsupported profile, or implement the primary's top-object/part-ID subtype selection. Cover a mixed normal/modifier production component and a modifier-only object with independently specified bounds or refusal. Preserve default normal-part behavior, occurrence numbering and build indices. Do not silently move modifier-only objects as printable parts. No arbitrary mesh collision or general printability engine is required.

### 2. Numeric zero clearance conflicts with the strict design contract

`printSequence` chooses a radius through truthiness before validating it. With `print_sequence="by object"`, numeric `extruder_clearance_radius: 0` and no maximum-radius fallback, it returns `unknown-clearance`. String `"0"` and array `[0]` pass the truthiness selection. The design says missing, non-finite or negative radii refuse, which admits a supplied finite zero.

The primary also uses truthiness, but ultimately falls back to zero instead of refusing. Thus this is a discrepancy with the final strict-reader design and an inconsistent representation of an explicitly supplied value, rather than a reversed transform or a missing positive-clearance maximum.

Narrow correction acceptance: specify zero selection consistently for numeric `0`, string `"0"` and `[0]`; explicit finite zero without a fallback must yield `clearanceMm: 0` under the current design. Define the numeric-zero plus positive fallback case explicitly, preserving the primary fallback if intended. Missing, negative, malformed and non-finite selected values must still refuse. Positive lists must still select their maximum. Downstream planning must compute `max(requestedSpacing, clearanceMm)` and enforce the short-side limit before writing; the reader alone does not prove that later gate.

## Geometry and identity results

| Concern               | Independent evidence and conclusion                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Matrix convention     | `parseTransform` maps text to row-major storage for column vectors, with translation at indices 3, 7 and 11. This agrees with `_mat_from_3mf` transposing the first nine text values.                                                                                                                                                                                                                          |
| Composition           | `expand` uses build × component, matching `Package._collect`'s `mat @ component`. The proof uses noncommuting rotation and nonuniform scale, so reversing the order would fail literal expectations.                                                                                                                                                                                                           |
| Production references | The proof resolves `/3D/Objects/part.model` through a root-model relationship. Object IDs resolve within their part; build items resolve in the root. Missing targets and nested component objects refuse in the narrow one-level profile.                                                                                                                                                                     |
| Repeated instances    | `placeItems` assigns build index and per-object occurrence in the complete root build before geometric filtering. Selecting plate 2 retains `{buildIndex: 1, objectId: "1", occurrence: 1}` even though it is the first returned item. Names remain labels, not identity. This agrees with the primary's build order and per-object instance counting. Stale `<model_instance>` lists do not drive membership. |
| Membership and origin | `plateOf` uses transformed world bounds against origin + bed. It deliberately tightens the primary's first-touch rule to full containment in exactly one plate. Off-plate items remain counted. Negative world Y on later rows is correct.                                                                                                                                                                     |
| Exclusions            | `readProject` converts the primary's single flat exclusion polygon to a conservative plate-local bounding rectangle. A list shorter than three points excludes nothing. It does not claim support for nested multiple-polygon input.                                                                                                                                                                           |
| By-object clearance   | Plate metadata overrides project sequence. Positive radius lists select their maximum through the ported helper. The proof obtains 9 mm from `[4,9]`. Zero handling remains blocked above.                                                                                                                                                                                                                     |

The reader transforms every declared vertex, including vertices unused by triangles. The primary likewise transforms the complete vertex array for a collected mesh. Exactness here means extrema over those declared vertices under the composed affine transform. It does not mean triangle intersection, mesh validity, collision-free toolhead travel or full printability.

### Literal coordinate proof

The original synthetic triangle has vertices `(1,2,0)`, `(4,2,0)` and `(1,6,0)`. Component text is `2 0 0 0 3 0 0 0 1 5 7 2`, producing `(7,13,2)`, `(13,13,2)` and `(7,25,2)`. Build text is `0 1 0 -1 0 0 0 0 1 70 40 3`, producing `(57,47,5)`, `(57,53,5)` and `(45,47,5)`. The asserted XY bounds are literally `[45,57] × [47,53]`.

A second occurrence uses build translation `(310,40,3)`, giving literal XY bounds `[317,323] × [53,65]`. On a `200 × 180` bed with two plates, it belongs to plate 2, whose origin is `(240,0)`. It retains occurrence 1 and build index 1.

With four plates and build translation `(250,-200,3)`, the same component has bounds `[257,263] × [-187,-175]` on plate 4. Its origin is `(240,-216)` and its area is `[240,440] × [-216,-36]`. A separate translation `(190,0,3)` gives bounds `[197,203] × [13,25]`, crossing the first plate's right edge at 200, and returns `item-crosses-plate`.

The exclusion triangle `(10,20)`, `(30,20)`, `(15,40)` produces the literal blocked rectangle `[10,30] × [20,40]`. These expected coordinates were derived directly, not recomputed through reader helpers.

## Verification and limits

A bounded standalone Node proof imported the actual `readPlateModel` and `bufferSource`, constructed an original stored ZIP in memory, and asserted the literal results above. It reproduced both findings. An initial crossing example was entirely off-plate and correctly returned `empty-plate`; correcting the proof's translation to `(190,0,3)` produced the intended crossing refusal. The final proof completed successfully. No existing tests were replayed, and no product files were changed.

The review also checked the primary file's SHA-256 and ran `git diff --check`. The first owned-file Prettier invocation could not run because Prettier was absent from both the assigned checkout and the project root. After the gate reported a formatting failure, an existing Prettier 3.10.1 installation in another checkout formatted and checked this document successfully. No dependencies were installed. The gate reported typecheck and build passing before this formatting-only correction; lint must be rerun by the gate owner. Gortex navigation failed because the assigned worktree had no bound view; bounded text searches and file reads supplied the evidence. No indexing or daemon changes were made.

Lint, typecheck and build belong to the gate owner and were not run here. Integration, database, security and browser acceptance remain deferred under the project completion gate. No hardware, services, simulators or containers were used. This review does not prove archive writing, preservation on save, assembly semantics or slicer round-trip compatibility.
