# Next library embedding slice: readiness check

Status: analysis, read-only. Tracking issue: [#1127](https://github.com/bloodf/Open3DFarmManager/issues/1127) (document embedding and organizing capability gaps). Capability map: [library-plugin-support.md](library-plugin-support.md).

Pinned revisions:

- OpenFarm source: `00f74788407a4e4532d1f1f9bae823aa397540ea` (checkout head when this analysis was taken).
- Embedder reference: `bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee` (cited in the headers of `packages/shared/src/orca-embedder/*.ts`).

## Outcome

No bounded embedding slice is ready to implement from current source. The only connected embedding workflow is the manual insertion planner. Every model-aware helper that could be wired next needs geometry or placement identity that OpenFarm does not yet produce or load. This document records where wiring stops; it does not select a slice that would need invented inputs.

## Current connected surface

| Source capability                                                  | Reference                                                                                                | Product caller                                                                                                                                   | Related test                                       | Status                                                                                                       |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pocket.py` `fit`, `plan` (flat cavity) → `planInsertion`          | `apps/farm/app/utils/insertion-planner/plan.ts:23`                                                       | `apps/farm/app/pages/tools/embedder.vue:3,21` (`planInsertion(input)` over manual dimensions; JSON export at `exportPlan`)                       | `tests/unit/orca-ports/insertion-planner.test.ts`  | Connected, numerical only. No model geometry check, no pause, no project write.                              |
| `proximity_warnings`, `breaks_surface` (`Pocket`, `Mesh`)          | `packages/shared/src/orca-embedder/embedder-proximity.ts:81,152`                                         | None. The page has no `Pocket` (no transform, no placement) and no `Mesh`. Only `tests/unit/orca-ports/embedder-proximity.test.ts` imports them. | `tests/unit/orca-ports/embedder-proximity.test.ts` | Helper only. Not evidence of a user workflow.                                                                |
| `face_centre` / `faceCentre`, `bottom_triangles`, `snap_to_bottom` | `packages/shared/src/orca-embedder/face-centre.ts:57`, `embedder-bottom-snap.ts:182`, `bottom-facets.ts` | None outside exports and tests (`tests/unit/orca-ports/face-centre.test.ts`, `embedder-bottom-snap.test.ts`).                                    | Same files                                         | Helper only. Needs triangle positions and indices.                                                           |
| `default_shape`, `hexagon_turned` (fit)                            | `packages/shared/src/orca-embedder/embedder-fit.ts`                                                      | None outside the package index export (`packages/shared/src/index.ts:60`).                                                                       | `tests/unit/orca-ports/embedder-fit.test.ts`       | Helper only.                                                                                                 |
| Frames, transforms, `rigid_z`                                      | `embedder-frames.ts`, `embedder-transforms.ts`                                                           | None in product code.                                                                                                                            | `tests/unit/orca-ports/embedder-frames.test.ts`    | Helper only. 3MF affine conversion remains [#1030](https://github.com/bloodf/Open3DFarmManager/issues/1030). |

The embedder page is the only product caller of any embedder helper found in `apps/` and `packages/`. The helper exports in `packages/shared/src/index.ts` have no other app caller.

## Why the model-aware candidates stop

1. **Mesh inspection (`breaksSurface`, open edges, mass, tilt, face centre).** These take a `Mesh` built from positions and indices. OpenFarm has no mesh import in the app: the plate arranger states that it performs no mesh import (`apps/farm/app/utils/plate-arranger/index.ts:69`), and the library upload accepts only `.gcode` and `.3mf` files (`apps/farm/app/components/library/LibraryUpload.vue:100`). Connecting this needs mesh loading and a reviewed source contract first. Tracked by [#1138](https://github.com/bloodf/Open3DFarmManager/issues/1138), [#1139](https://github.com/bloodf/Open3DFarmManager/issues/1139), [#1141](https://github.com/bloodf/Open3DFarmManager/issues/1141), [#1140](https://github.com/bloodf/Open3DFarmManager/issues/1140).
2. **Proximity warnings.** `proximityWarnings` needs at least two `Pocket` values with a 4×4 `transform`, `shape`, `size`, `turned` and insert kind. The page produces one manual pocket with no placement. Inventing a transform (for example from a typed X/Y pair) would create a placement identity that no source defines. Wiring needs a placement model for multiple inserts first.
3. **Model-aware placement and 3MF project workflow.** Connecting a reviewed project workflow needs instance identity and cut-connector qualification ([#1046](https://github.com/bloodf/Open3DFarmManager/issues/1046)). Output application must stay explicit and must preserve original files. Not a read-only slice.
4. **Magnet and preset workflows.** Magnet holding estimate, target generation and preset management are unconnected ([#1042](https://github.com/bloodf/Open3DFarmManager/issues/1042), [#1043](https://github.com/bloodf/Open3DFarmManager/issues/1043), [#1044](https://github.com/bloodf/Open3DFarmManager/issues/1044), [#1045](https://github.com/bloodf/Open3DFarmManager/issues/1045)). Preset edits are writes and are out of scope here.

## Candidate evaluated and not selected

| Candidate                                                                   | Result                                                                                                                                                                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wire `proximityWarnings` into the embedder page with a second manual insert | Rejected. The page has no placement identity for a second insert; the warning would be computed from invented transforms and would not reflect the plate or the model.                                  |
| Wire `faceCentre` as a read-only face readout on the page                   | Rejected. Needs a triangle mesh; the page has none.                                                                                                                                                     |
| Read-only "validate plan inputs" panel on the page                          | Rejected. `planInsertion` already throws for invalid values and the page already displays the message (`embedder.vue` `result.error`, `role="alert"`). Adding a parallel validator duplicates behavior. |

## Prerequisites before a ready slice

- A mesh loader for library models with a reviewed contract for positions, indices and units (mm, plate frame), with its own tests. Prerequisite for every mesh-based check.
- A placement model for one or more inserts (transform, face, instance identity) that is read-only and does not write to the model or project.
- Mock acceptance cases for either of the above, written against the pinned embedder revision, before any UI wiring.

## Limitations

- This is a source analysis. No tests were run for this document and no behavior was changed.
- Caller search used repository text search only; Gortex navigation was not available in this session. The caller list may miss dynamic imports.
- No hardware, simulator, database or end-to-end evidence is claimed.
