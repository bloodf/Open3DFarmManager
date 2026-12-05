# Source-bound 3MF mesh read model

## Decision and source pin

This is a design contract for read-only library analysis. It does not implement a mesh loader or make an embedding workflow ready. It resolves the geometry and placement prerequisite identified in [the embedding readiness analysis](../roadmap/next-library-embedding-slice.md). Implementation and its exact-file unit evidence remain required before product wiring.

The inspected repository revision is `58b46a46337a50cb2530dcaa38e9b2618fe09a78`. All current symbols below refer to that revision. The approved embedder reference is `bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee`.

Extend the existing strict reader in place. Retain validated triangle indices beside its existing local vertices, and carry mesh identity through its existing expansion. Use the same parse and validation pass for plate facts and mesh extraction. A second XML parser, relaxed geometry-only loader, or reconstruction from bounding rectangles would create a different acceptance path.

The first contract accepts exactly the current `plate-model-v1` project profile, with additional mesh safety limits and geometric checks. It requires the real project bed and selected plate. A bare 3MF without the required project settings still refuses. There is no arbitrary default bed and no STL promise.

## Current source and future owners

Paths are relative to the repository root. Proposed symbols are explicitly marked; they are not current exports.

| Owner module | Current evidence and proposed responsibility |
| --- | --- |
| `packages/shared/src/print-file/3mf-plate-model.ts` | `readPlateModel`, `PLATE_MODEL_PROFILE`, `PlateItemKey`, `Matrix4`, `parseModelPart`, `ObjectBuilder`, `MeshObject`, `finishObject`, `expand`, `placeItems`, `Run`. Add proposed `readPlateMeshModel` here, sharing the parser and all profile validation. Retain indices in source triangle order. Carry part and component identity through expansion. Keep the existing bounds-only API and writer behavior unchanged. |
| `packages/shared/src/print-file/xml-strict.ts` | `StrictXmlReader` owns XML acceptance and cancellation. No parallel tokenizer. |
| `packages/shared/src/print-file/zip.ts` | `ZipArchive`, `ZipSource`, `DEFAULT_ZIP_LIMITS` own archive validation, entry limits, CRC checks, and bounded random access. |
| `apps/farm/server/utils/library/organizer-source.ts` | Existing `VerifiedSource`, `openVerifiedLibrarySource`, `verifiedSourceFacts`, `readVerifiedRange`, `rehashVerifiedSource`, `disposeVerifiedSource` remain the sole source authority. Do not invent a public raw-source accessor. |
| `apps/farm/server/utils/library/library-mesh-analysis.ts` | Proposed internal facade `readLibraryMeshAnalysis`. Adapt a live verified token to `ZipSource`, attach registered digest and version identity, rehash before success, and release only resources it owns. No route or database design is included. |
| `packages/shared/src/orca-embedder/library-mesh-analysis.ts` | Proposed pure adapter for plate-frame positions, existing `Mesh`, and selected-face inputs. Own geometry validation and bounded helper execution. It cannot issue source authority. |

Today `parseModelPart` validates each `v1`, `v2`, and `v3`, rejects repeated indices, then increments a count and discards the indices. `MeshObject` retains flat vertices only. `expand` returns vertex-array and composed-matrix pairs without object or component identity. `placeItems` computes finite world bounds and vertex counts, then the public result drops the geometry. These are the exact missing facts, not an archive-format blocker.

The existing profile permits a root mesh or root component object whose targets are meshes. Nested component objects, including targets that are component objects, refuse. Preserve relationship allowlists, part resolution, namespace and attribute checks, required-extension restrictions, subtype checks, unused-reference validation, plate membership, print-sequence, and clearance checks. Only normal parts are accepted where the current subtype check applies. Do not silently omit modifiers or unsupported resources.

The original reader declares AGPL-3.0-or-later and cites organizer semantics from `bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac`. Embedder `surface-tilt.ts`, `face-centre.ts`, `embedder-frames.ts`, and `embedder-bottom-snap.ts` declare GPL-3.0-only. `embedder-proximity.ts`, which owns `Mesh`, declares GPL-3.0-or-later. Preserve their SPDX headers and corresponding `third_party/orca-ports` licenses and notices. The project remains AGPL-3.0-or-later with its retained previous MIT notice. This design adds no dependency, copied upstream implementation, private model, or source dump.

## Input, authority, and result

The proposed shared reader takes `ZipSource`, `{ plate }`, lower-only mesh limits, and an optional `AbortSignal`. It returns a discriminated success or refusal. It does not accept a client-supplied digest as proof. Its geometry result is unbound until the server facade attaches registered source facts.

The proposed server facade takes a live `VerifiedSource`, selected plate, limits, and signal. Its caller owns disposal of the supplied token. If a higher-level caller opens a token for this operation, that caller disposes it in `finally` on success, refusal, cancellation, or exception.

1. Obtain `{ versionId, sha256, size }` from `verifiedSourceFacts(token)`. Fabricated or disposed tokens refuse through the existing API.
2. Supply `size` and an internal `read(offset, length)` adapter backed by `readVerifiedRange(token, offset, length, signal)`. Split any larger reader request into ranges of at most `ORGANIZER_SOURCE_MAX_READ_BYTES`, currently 4 MiB. Retain cancellation between ranges and bound the aggregate allocation.
3. Run the shared strict reader against that snapshot. Never reopen the blob pathname or use unrelated preview bytes.
4. Call `rehashVerifiedSource(token, signal)` before releasing success. Propagate failure and publish no partial geometry. Attach `sourceSHA = facts.sha256` and `versionId` only after success.

`openVerifiedLibrarySource(blobs, liveServerVersion, requestSha256, options)` already copies and hashes a selected live server 3MF into a private snapshot. Its 512 MiB source ceiling, lower-only limit, exact size checks, and digest comparison remain in force. A row digest, client digest, or content-addressed filename alone is insufficient. Its existing refusal names include `source-changed`, `unsupported-for-apply`, `cancelled`, and `storage-unavailable`; retain them at the internal boundary rather than treating them as successful mesh reads. This contract grants no apply or save authority.

A successful bound result contains:

| Field | Meaning |
| --- | --- |
| `profile` and `units` | Extraction discriminator `library-mesh-v1`, validated base profile `plate-model-v1`, and literal `mm`. The reader already treats absent 3MF unit as millimeters and refuses explicit units other than `millimeter`. No rescaling heuristic. |
| `sourceSHA`, `versionId`, `plate` | Registered lowercase SHA-256, selected server version, and existing 1-based plate number. |
| `bedMm`, `plateOriginMm` | Actual validated plate facts, never inferred from mesh bounds. |
| `geometries` | One immutable local geometry per `(partKey, objectId)`, in first selected-instance reference order. `partKey` is the reader's canonical lowercase resolved model part key. Local `positionsMm` are flat xyz numbers; `indices` are flat nonnegative integer triples in XML triangle order. |
| `instances` | Selected printable mesh instances in build order, then component order. Each refers to one geometry and carries the root key, component discriminator, and matrices defined below. |

Output contains no private snapshot path, XML span, archive mutation handle, or writable view of parser-owned storage. Readonly TypeScript annotations alone do not prevent mutation; freeze ordinary arrays and records or transfer exclusive immutable ownership at the internal boundary. Refusals contain a stable code and accessible pt-BR reason, without raw XML or private paths.

## Identity and coordinate contract

A root key is the existing `PlateItemKey` identity `(buildIndex, objectId, occurrence)`. Indices and occurrence are 0-based in the complete root build order, before plate or printable filtering. Names are labels and never identity. `objectId` in this key refers to the root build target.

An instance key adds `rootPartKey` and a discriminated component value:

- `direct`: the root target itself is a mesh; no component index exists.
- `component`: `componentIndex` is the 0-based position in that root object's original component list, and the target carries `(partKey, objectId)` for its mesh.

The component target object ID must not overwrite the root object ID. Two component references to the same mesh remain separate instances. Identical object IDs in different parts remain distinct geometries. Do not weld, reorder, deduplicate triangles, or concatenate separate instances into a single selected-face mesh.

All matrices use the reader's row-major 4 by 4 layout and column vectors. Translation occupies indices 3, 7, and 11. Retain `buildTransform` and `componentTransform`, with identity for a direct mesh. Define `worldTransform = buildTransform * componentTransform`. Local geometry remains in the mesh object's millimeter coordinates. The composed world frame is the project frame used by `placeItems`.

For analysis, define `plateTransform = T(-plateOriginMm.x, -plateOriginMm.y, 0) * worldTransform`. Apply it once to local vertices to obtain plate-frame positions. Translation to the plate changes neither normals nor triangle ordering. Keep world and plate names explicit; `PlateModelItem.transform` is only the build transform and cannot substitute for composition.

Preserve the original affine transforms, including reflection and nonuniform scale, if finite. Compute normals from transformed triangle corners with their original winding. Do not transform a normal as a position or blindly apply the linear matrix to it. Reflection reverses the winding normal. A transform that collapses a triangle refuses analysis. No transform repair or mesh rewrite occurs.

A selected face is `(sourceSHA, versionId, plate, instanceKey, triangleIndex)`. `triangleIndex` is the original 0-based triangle in that instance's referenced geometry. Validate every field against the current bound result, including integer range and printable membership. A different digest or unresolved key yields `stale-selection` with `A seleção não corresponde ao arquivo analisado.` No nearest-face substitution is allowed. A connected coplanar patch is a derived analysis result, not a replacement persistent face identity.

## Helper inputs and actual semantics

The adapter produces flat plate-frame positions and the unchanged flat indices for one selected instance. It can group triples into the existing `Mesh` from `embedder-proximity.ts`, whose `vertices` are `Point3[]` and `triangles` are index triples. That conversion adds no geometry and spends the output budget. Helpers expecting flat arrays must not receive that grouped form by accident.

| Helper | Required inputs and limits of its answer |
| --- | --- |
| `triangle_normal` in `surface-tilt.ts` | Three finite, nondegenerate plate-frame corners. Returns the right-hand unit normal. Its `normalize` dependency throws below length `1e-12` but does not establish finite input safety. Validate cross products and their squared sum before calling it. |
| `tilt` in `surface-tilt.ts` | A validated nonzero finite normal. Uses absolute normalized Z and inclusive five-degree thresholds. Returns `flat`, `side`, or `tilted`. `flat` does not distinguish top from bottom or prove support, clearance, or insert feasibility. |
| `face_centre` in `face-centre.ts` | Flat plate-frame positions, indices, selected triangle, and the matching winding normal. Default plane distance is `1e-3` mm and cosine tolerance is `1 - 1e-4`. It joins edge coordinates rounded to four decimals, follows connected same-facing coplanar triangles, and computes their area-weighted center. It returns `null` if that center is not inside a member triangle. It does not return a generic triangle centroid, click point, or exact topological face. |
| `bottomTriangles` in `embedder-bottom-snap.ts` | `MeshPart = [number, flatPositions, flatIndices]`. It scans minimum Z and has tolerance-based fallback scans. Its numeric part tag needs an explicit map back to instance identity. It cannot recover source identity or placement from bounds. It is outside the smallest selected-face workflow. |
| `instancesRigid` in `embedder-instance-transforms.ts` | Groups solely by object ID and compares relative transforms using `rigid_z` and equal Z translation. No instances returns true. It is not a part-aware identity validator, a general affine acceptance check, or source authority. Do not use it to admit this read model. |

Validate all local and selected transformed triangles before helper use. Repeated indices already refuse in the parser; distinct collinear vertices need an additional mesh check. Refuse nonfinite cross components, nonfinite squared length, or length below `1e-12`, matching the normal helper's cutoff. Never drop bad triangles because that changes face identity. Open or nonmanifold geometry is not a watertightness guarantee; these checks do not authorize boolean operations or insertion.

`face_centre` is synchronous, has no cancellation parameter, and can perform quadratic edge work for many coincident edges. A surrounding signal check alone cannot make it interruptible. Future helper execution therefore uses a terminable worker with bounded input and output. Pre-count rounded-edge incidence and charge `sum(edgeIncidence²)` against the work ceiling before invoking it. Check cancellation during that preflight. Terminate on cancellation or deadline and publish no stale worker result. If that execution boundary is unavailable, return `analysis-unavailable`; do not invoke the helper on the request event loop and claim cancellation works.

## Resource and refusal contract

The following are proposed hard ceilings for this first read model, not current reader defaults or performance measurements. A caller may only lower positive safe-integer limits. Count the whole parsed archive where stated, including unused resources, so selecting a small mesh cannot bypass parsing budgets.

| Budget | Proposed ceiling and accounting |
| --- | --- |
| Existing archive and XML limits | Preserve `DEFAULT_ZIP_LIMITS` and `PlateModelLimits`. Current defaults include 64 MiB per inflated part, 64 model parts, 10,000 objects, 1,000 build items, 64 selected plate items, 2,000,000 vertices, XML depth 32, and 32 attributes. Add a 128 MiB cumulative XML and settings byte cap for this extraction, charged before reads. |
| Geometry | At most 100,000 parsed vertices and 100,000 parsed triangles across all parts. Charge a triangle before storing its three validated indices. Separately cap expanded vertices and expanded triangles at 100,000 each across all root build instances, before allocating instance outputs. Shared geometry does not waive expanded work accounting. |
| Components and output records | At most 4,096 parsed component references across all resources and 4,096 expanded mesh occurrences across all build items. Charge before insertion or expansion, including repeated references. Enforce existing object and selected-item limits too. |
| Retained and derived output | At most 16 MiB of logical result payload, including local geometry, matrices, keys, derived plate positions, and any `Mesh` conversion. Charge each number as 8 bytes, strings by UTF-8 length, and each array or record as 64 bytes plus its contents. Count copies separately and reject before allocation. This is a conservative logical budget, not a JavaScript heap-size claim. No unbounded serialization. |
| Selected-face analysis | At most 10,000 triangles for the selected instance, 1,000,000 charged edge-work units, one selected face per job, 16 MiB input/output payload, and a 1,000 ms worker deadline. Each concurrent caller owns its own bounded job; this document does not introduce a queue or service. |

Use checked addition and multiplication before buffer allocation. Count both source and derived geometry; many repeated builds or many triangles over three vertices must hit independent limits. Check the signal before and after source reads, at entry and result release, and yield during parsing, triangle validation, component traversal, conversion, and output accounting at most every 4,096 work items. This tightens the current reader's 65,536-item checkpoint for this mode. It must not weaken archive or XML checks. No partial success survives cancellation.

Preserve existing parser refusal codes. Additional mesh failures use `degenerate-geometry`, `stale-selection`, or `analysis-unavailable`; budget failure uses `limit-exceeded`, nonfinite arithmetic uses `non-finite-number`, and cancellation uses `cancelled`. Deadline exhaustion is `limit-exceeded`. A missing bed remains `missing-bed`. Unsupported units, extensions, objects, subtypes, nested components, relationships, attributes, and malformed XML retain their existing refusals. Do not repair or skip them. Example added reason for `degenerate-geometry`: `A geometria contém um triângulo sem área válida.`

## Original literal acceptance cases

These are future implementation acceptance expectations, not tests run for this document. All geometry below is synthetic. Each successful archive fixture must also contain the strict profile's required relationship and project settings, a real printable rectangle containing the vertices, and valid print-sequence facts.

1. **Direct triangle.** Root part `3d/3dmodel.model`, mesh object `7`, positions `[0,0,0, 3,0,0, 0,3,0]`, indices `[0,1,2]`, one identity build. Plate 1 has origin `[0,0]` and bed `[0,0]` through `[100,100]`. Expected root key is `(0,"7",0)`, component is `direct`, selected triangle is `0`, and local, world, and plate positions match literally. Normal is `[0,0,1]`, tilt is `flat`, and `face_centre` is `[1,1,0]`. A registered synthetic digest of 64 lowercase `a` characters is retained literally as `sourceSHA`; that digest is a contract fixture, never byte-verification evidence.
2. **Composed component placement.** Root object `10` has component index `0` targeting object `7` in `3d/objects/part.model`, with the same triangle. Component 3MF transform text is `1 0 0 0 1 0 0 0 1 2 0 0`. Build transform text is `0 1 0 -1 0 0 0 0 1 10 20 0`. Expected row-major world matrix is `[0,-1,0,10, 1,0,0,22, 0,0,1,0, 0,0,0,1]`. Expected transformed positions are `[10,22,0, 10,25,0, 7,22,0]` and face center `[9,23,0]`. Root identity remains `(0,"10",0)` and mesh identity remains `(partKey,"7")`. Reversing multiplication would fail these literals.
3. **Repeated identity and plate frame.** A second build of root object `10` is `(1,"10",1)`. A second reference to mesh `7` within either root is component index `1`, even if its matrix equals component `0`. A mesh `7` in another part is a separate geometry. For a validated `plateOriginMm` of `[100,0]` and world positions `[110,22,0, 110,25,0, 107,22,0]`, expected plate positions are `[10,22,0, 10,25,0, 7,22,0]`. Selection of the second build must never resolve to the first. This coordinate case is conditional on the existing plate-origin computation returning that literal origin; it does not override that computation.
4. **Normal and winding.** Positions `[0,0,0, 3,0,0, 0,0,3]` yield normal `[0,-1,0]`, tilt `side`, and center `[1,0,1]`. Reflect the direct triangle with `diag(-1,1,1,1)` to get normal `[0,0,-1]` and tilt `flat`, not an inferred top face. A nonuniform scale must recompute the normal from corners. A Z collapse of the side triangle yields `degenerate-geometry`.
5. **Literal refusals and immutability.** `[0,0,0, 1,0,0, 2,0,0]` with `[0,1,2]` yields `degenerate-geometry`. `[0,0,1]` indices yield current `unsupported-object`. Index `3` for three vertices yields current `unsupported-object`. Vertex text `1e309` yields `non-finite-number`. Explicit `unit="inch"` yields `unsupported-unit`. Missing project bed yields `missing-bed`. A component target that is itself a component object yields `unsupported-component`. With `maxTriangles=1`, two copies of `[0,1,2]` yield `limit-exceeded` despite only three vertices. With `maxExpandedTriangles=1`, two builds of the one-triangle mesh yield `limit-exceeded`. With `maxComponents=1`, two references refuse before expansion. With `maxOutputBytes=1`, even the minimal success record refuses before allocation. An already aborted signal yields `cancelled`; cancellation during helper work terminates the worker. A selected digest of 64 `b` characters against the `a` fixture yields `stale-selection`. Rehash failure yields `source-changed` and no result. For every outcome, source bytes compare exactly equal before and after, and no blob or library version is written.

## Boundary and remaining work

The reader can be extended safely at the identified storage and expansion points. Its public result cannot provide the missing geometry today. Returning that current result under a new name, supplying empty indices, or assuming an identity component transform would leave the prerequisite unresolved.

If retaining indices and identity in the shared strict pass is not possible without widening profile acceptance, stop implementation. The bounded alternative is the same reader with an internal validated geometry collector invoked during its existing pass, after full validation and before success. It must retain the same limits and refusals. A permissive mesh parser is not an alternative.

This contract covers reading and selected-face analysis only. It does not define object insertion, pocket generation, mesh writes, organizer writes, result saving, routes, database changes, public edit spans, or authority to command a printer. Source bytes and unsupported-profile restrictions remain unchanged.

Validation for this document is `git diff --check` and `test -s docs/architecture/library-mesh-read-model.md`. No unit, integration, hardware, browser, or service checks were run. Lint, typecheck, and build belong to the publication gate. Final integration and acceptance checks remain deferred under repository policy. Source navigation used bounded text search after Gortex failed to return a usable result within a bounded attempt; no indexing or daemon changes were made.
