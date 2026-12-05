# Organizer application grounding

## Snapshot

This synthesis was checked against code at commit `4834610b154561e902575d0c6ee7abb1216d78b8`. It is a static source reading, not a runtime, hardware or acceptance result; no tests were executed for it.

The three explorer reports were each committed on the same base, `34e9b0f2bd3a4b20f186ca4536503e054bb39d94`:

| Report                                                            | Commit     | Base       |
| ----------------------------------------------------------------- | ---------- | ---------- |
| [Organizer 3MF inputs](organizer-3mf-inputs.md)                   | `91ab59cc` | `34e9b0f2` |
| [Organizer placement flow](organizer-placement-flow.md)           | `d33f1fed` | `34e9b0f2` |
| [Library result and version flow](library-result-version-flow.md) | `e6ba4475` | `34e9b0f2` |

Between that base and the checked snapshot, the only non-documentation changes are the new `packages/shared/src/orca-spooler/plate-supply-rows.ts`, its test and its `third_party/orca-ports/plate-supply-rows/` notices. Every file the reports cite under `apps/farm`, `packages/connector`, `packages/shared/src/print-file`, `packages/shared/src/orca-organizer` and `packages/shared/src/orca-embedder` is byte-identical across both commits. Explorer line references therefore describe the same text as the snapshot. This synthesis re-read the anchors listed under [Where things live](#where-things-live); other explorer line references were carried forward unchanged and were not individually re-read.

## Overview

The roadmap goal ([#1137](https://github.com/bloodf/Open3DFarmManager/issues/1137), [integration map](organizer-application-integration.md)) is to take a library 3MF version, arrange one plate and save the arranged project as a new library version. None of that chain exists today. The repository has three working but disconnected pieces: a bounded 3MF metadata reader used by library ingest and Connector print preflight, a raster arranger page plus unwired shared organizer ports, and a library upload that appends a version to an item. Their data types do not connect: metadata summaries carry no geometry or transforms, the arranger consumes hand-typed masks, and a library version records no parent or provenance.

## Key concepts

- **`ThreeMfProject`** (`packages/shared/src/print-file/3mf-meta.ts:60`): a parsed metadata view with plates, filaments, object names and skipped flags, thumbnails and G-code windows. It is not geometry and not an editable archive. `readThreeMf` (`:84`) checks that the model entry exists but never parses the model XML.
- **Raster `Placement`** (`apps/farm/app/utils/plate-arranger/index.ts`): zero-based input index, quarter-turn angle and absolute occupied cells on a grid of relative cells. It has no unit, object identity or source transform.
- **`OrganizerShape` and `organizerNest`** (`packages/shared/src/orca-organizer/organizer-nest.ts:327`): a millimetre-oriented port where the caller injects shape construction, placement, lattice, fill and centering. Only `organizer-params.ts` is exported through `packages/shared/src/index.ts:18`; no application code imports `organizerNest` or `organizer-progress`.
- **Embedder matrix helpers** (`packages/shared/src/orca-embedder/embedder-transforms.ts:47`, `:71`): `from_3mf` and `to_3mf` convert twelve 3MF numbers to and from a row-major `Matrix4`. The number pattern at `:8` accepts `inf` and `nan`.
- **`AddVersionInput` and `LibraryVersion`** (`apps/farm/server/utils/library/store.ts:126`, `:70`): item or title, SHA-256 digest, size, storage location, original name, kind, plate count and metadata. No parent version, source digest, transform record or provenance field exists.

## How it works

The diagram follows the intended data path and marks each transition as present or absent at the snapshot.

```mermaid
flowchart LR
  V["Library version<br/>(digest + blob)"] -->|present: ingest / preflight read| M["ThreeMfProject<br/>metadata only"]
  V -. absent: model XML, build items, transforms .-> G["Plate geometry<br/>+ identities"]
  G -. absent: footprint adapter .-> S["OrganizerShape<br/>(shared port, unwired)"]
  T["Hand-typed masks"] -->|present| R["arrangePlate<br/>raster placements"]
  R -->|present| P["SVG preview only"]
  S -. absent: grid to physical transform .-> X["Proposed transforms"]
  X -. absent: 3MF writer .-> A["Arranged archive bytes"]
  A -. absent: authorized save entrypoint .-> U["upload → ingest → addVersion"]
  U -->|present| W["New version on item"]
```

### 1. Library version to readable input: partly present

Browser upload enters `apps/farm/server/api/farms/[farmId]/library/index.post.ts` and the library routes. The route authenticates the session, `uploadContext` admits owner, admin or operator (and requires an approved Connector in Connector mode), streams at most 512 MiB, and derives the SHA-256 digest from stored bytes (`apps/farm/server/utils/library/routes.ts:362`, `apps/farm/server/utils/library/blob-store.ts:132`). `ingest` (`apps/farm/server/utils/library/ingest.ts:84`) calls `readThreeMf(source, {}, true)`; the card metadata comes from the first startable plate, else the first (`:53`). Parse failure returns 422 before a version exists (`routes.ts:469`).

The Connector reads the same stored project again at print preflight and refuses a missing or unsliced plate (`packages/connector/src/runtime/library-print-start.ts:125`). That selection proves only that the plate has G-code, not which build items belong to it.

Absent link: nothing reads the model XML, mesh, units, components, build items or transforms. `ThreeMfObject` keeps only a name and skipped flag, so duplicate names cannot identify instances.

### 2. Readable input to arrangement: absent

`apps/farm/app/pages/tools/plate-arranger.vue:15` calls `arrangePlate` (`index.ts:71`) with form text, integer bed sides 1–48 and spacing 0–4 in cells. `parseShapes` (`index.ts:10`) caps input at 12 masks of 16 × 16. The page states the cells are relative and the tool changes no file. `LibraryDetail.vue:94` captures a version and plate for replay but never passes them to the arranger.

The shared `organizerNest` flow expects caller-prepared footprints and leaves occupancy, rotation generation and translation to physical transforms to its caller. `checkOrganizerParams` (`organizer-params.ts:46`) validates without converting, so numeric strings pass through unchanged.

### 3. Arrangement to result bytes: absent

The raster page has no export, apply or cancel action. `OrganizerProgress` (`packages/shared/src/orca-organizer/organizer-progress.ts:218`) calls an injected `write(destination, plate, false)` and the injected result owns closing. Once writing starts, `cancel` (`:199`) has no branch for it. No implementation of that writer exists. The embedder page exports its own insertion-plan JSON (`apps/farm/app/pages/tools/embedder.vue:54`), which is neither an organizer placement nor a 3MF.

### 4. Result bytes to a new version: machinery present, entrypoint absent

If arranged bytes existed, the browser upload with `itemId` (`routes.ts:279`, `:475`) would re-validate them through `ingest` and call `addVersion` (`store.ts:460`). `addVersion` rechecks session, membership and writer role, serializes quota, deduplication and numbering under farm and blob locks, and appends without overwriting earlier versions. Database errors roll back, but bytes and database are not one transaction; failed requests try to discard only an unreferenced new blob (`routes.ts:516`). The browser path writes no upload audit row: the only audit inserts in `store.ts` are metadata edits (`:345`) and version deletion (`:920`). The integration API (`apps/farm/server/services/integration-library.ts:975`) requires `library:write`, deduplicates by content into a new or matched item rather than appending, and writes its audit only after `findOrCreate` returns (`:1074`, `:1095`).

Absent link: no input binds a save to a reviewed source version, digest and plate, so a stale or deleted source cannot be refused at save time.

## Where things live

| Concern                       | Path                                                                                                           |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Archive and 3MF metadata      | `packages/shared/src/print-file/zip.ts`, `packages/shared/src/print-file/3mf-meta.ts`                          |
| Library ingest, routes, store | `apps/farm/server/utils/library/ingest.ts`, `routes.ts`, `store.ts`, `blob-store.ts`                           |
| Integration upload            | `apps/farm/server/services/integration-library.ts`, `apps/farm/server/storage/integration-library-postgres.ts` |
| Connector preflight           | `packages/connector/src/runtime/library-print-start.ts`                                                        |
| Raster arranger               | `apps/farm/app/pages/tools/plate-arranger.vue`, `apps/farm/app/utils/plate-arranger/index.ts`                  |
| Shared organizer ports        | `packages/shared/src/orca-organizer/`                                                                          |
| Matrix conversion             | `packages/shared/src/orca-embedder/embedder-transforms.ts`                                                     |
| Replay selection              | `apps/farm/app/components/library/LibraryDetail.vue`, `ReplayDialog.vue`                                       |

Synthetic evidence locations, not executed here: `tests/unit/print-file-3mf-meta.test.ts`, `tests/unit/print-3mf-metadata-boundaries.test.ts`, `tests/unit/library-ingest-boundaries.test.ts`, `tests/unit/library-store-boundaries.test.ts`, `tests/unit/api-v1-library-upload-idempotency.test.ts`, `tests/unit/orca-ports/plate-arranger.test.ts`, `tests/unit/orca-ports/organizer-nest.test.ts`, `tests/unit/orca-ports/organizer-progress.test.ts`, `tests/unit/orca-ports/embedder-transforms.test.ts`.

## Gotchas

- **Reconciled: one reader, two strictness modes.** Ingest calls `readThreeMf` with negative-usage rejection on; Connector preflight (`library-print-start.ts:125`) uses the default, which omits negative usage instead. A file accepted at preflight is not proof it would pass ingest today.
- **Reconciled: "organizer" names two unrelated APIs.** The explorers agree, and the code confirms, that the page uses the raster utility in cells while the shared port works in millimetres and degrees. Neither calls the other.
- Package, model resource, build item, slicer plate and library version are distinct identities. A digest identifies bytes; an item and version identify records; neither proves that generated bytes came from the reviewed source.
- Metadata parsing is permissive: malformed settings become empty settings and incomplete XML can be skipped, so a successful ingest is not evidence of a model that can be rewritten safely.
- Appending a version does not guarantee permanent retention of the original: deletion and retention can later remove a version or its bytes.

## Unverified gaps

- Which slicer package variants, plate-membership records, units, component nesting and transform classes a first organizer reader should support.
- How grid origin, padding, resolution and rotation compose with existing build transforms, including copies and unplaced originals.
- Writer preservation of unrelated entries and plates, invalidation of stale sliced G-code, cancellation during writing, and atomic publication with audit.
- Whether several `store.ts` failure branches after item insertion roll back in every case; the library report notes that returned failures (`store.ts:587`) are not covered by a blanket rollback guarantee.

## Constraints the design must satisfy

1. Bind each arrangement and save to an explicit source version, digest and plate, and refuse a stale, deleted or changed source.
2. Never modify the original version or blob; the result is a new appended version, and failure leaves the source bytes unchanged.
3. Reuse existing authorization: library write role through `addVersion` or `library:write` for integration callers, plus the approved-Connector check. Add no bypass entrypoint.
4. Read model geometry through a separate strict input model beside the shared print-file reader, reusing bounded ZIP limits and refusing unsupported units, non-finite transforms, ambiguous identities and exceeded limits.
5. Keep arrangement pure and deterministic over identified millimetre footprints, and define the grid-to-physical transform convention explicitly.
6. Put archive writing behind a separately verified writer contract covering unrelated-entry preservation, stale G-code handling, cancellation and cleanup.
7. Re-validate generated bytes through `ingest` and define audit and failure semantics before connecting to version storage.
8. Arrangement and save must never start a print or send a printer command; Connector safety enforcement stays unchanged.
9. Keep prerequisites [#1052](https://github.com/bloodf/Open3DFarmManager/issues/1052), [#1053](https://github.com/bloodf/Open3DFarmManager/issues/1053), [#993](https://github.com/bloodf/Open3DFarmManager/issues/993) and [#996](https://github.com/bloodf/Open3DFarmManager/issues/996). Integration, database, security and end-to-end acceptance remain pending until the owner declares the project complete.
