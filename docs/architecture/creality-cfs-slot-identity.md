# Creality CFS slot identity through generic controls

## Qualification result

Inspected commit: `36df3fa03f86eae08d509044b6f5b768e216e2d3`.
Scope: #992, existing opt-in `cfsFeed`, stock LAN controls. This is source qualification and a pure-function probe, not hardware qualification.

The current farm UI cannot supply an exact Creality CFS load target from its observed materials. Keep this UI operation unavailable. The existing Connector can build an exact wire target from a numeric tray and its freshly requested complete CFS report, but the browser does not receive the information needed to reproduce that numeric mapping safely.

This is a bounded functional gap, not evidence of a command reaching the wrong physical slot. The normal UI request has no tray and the Connector refuses it. No new security defect or physical misrouting was demonstrated. Unload does not depend on the picker and remains a separate, conditional operation.

## Producer and consumer trace

| Stage                 | Inspected source                                                                                                                   | Result                                                                                                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Material producer     | `packages/connector/src/creality/index.ts`, `decodeCrealityStatus` and `decodeCrealityFields`, lines 110–179                       | Walks `boxsInfo.materialBoxs` and emits `slot = b.id + ":" + m.id`. It checks numeric box IDs 0–4 and material IDs 0–999, duplicate pairs and bounded array sizes. It does **not** filter on or retain box `type`. |
| Status forwarding     | `packages/connector/src/runtime/creality-collection.ts`, lines 42–68                                                               | Forwards `report.materials` without adding CFS membership or a command tray. Material records contain slot, optional material type, color, remaining percentage and active state.                                  |
| Generic picker        | `apps/farm/app/utils/farm-macros.ts`, `filamentTrays`; `apps/farm/app/utils/slot-spools.ts`, `amsTrayIndex` and `stationTrayIndex` | Recognizes only `ams:unit:slot`, AMS HT and `ifs:slot`. Every Creality `box:slot` string is omitted. No conversion of these strings to numeric CFS trays occurs here.                                              |
| UI event              | `apps/farm/app/components/FarmMacrosControls.vue`, lines 32–80; `components/farm/FarmCardControls.vue`, lines 40–49                | No Creality targets survive. With no selection, load emits `{}` through `openControl`. Availability and freshness gates still apply.                                                                               |
| Shared control schema | `packages/farm-protocol/src/control-actions.ts`, lines 530–554                                                                     | `load_filament.args.tray` is optional, integer 0–15 or 128–135. Thus `{}` passes this schema. `unload_filament` requires `{}`. A `box:slot` string does not pass.                                                  |
| Driver advertisement  | `packages/connector/src/runtime/pause-driver-router.ts`, lines 245–250; `creality/commands.ts`, lines 32–36                        | Adds load and unload only when the binding enables `cfsFeed`. This is not qualification of the UI picker or a hardware model.                                                                                      |
| Driver enforcement    | `packages/connector/src/creality/control-driver.ts`, lines 244–281; `creality/filament.ts`                                         | Requires opt-in, valid args and an eligible feed state/model; requests a fresh `boxsInfo`, rechecks state, then builds from that report. Missing tray is `invalid-command`. No feed frame is built for it.         |

The `Number(tray)` at `apps/farm/app/utils/farm-control-extended.ts:41` belongs to `buildFilamentSlotArgs` for **`set_filament_slot`**, a material-record edit. It is not the load builder. `FarmExtendedControls.vue:36–53` restricts that form to station targets. Creality does not advertise `set_filament_slot`. Therefore this conversion is not the cause of the CFS load failure. No finding is justified against that conversion for CFS feed.

The printer detail page's explicit load-input form is gated on `vendorFrame.vendor === 'kobra-x'` at `apps/farm/app/pages/impressoras/[printerKey].vue:1417`. It provides no alternate Creality target picker.

## Exact mapping already implemented in the Connector

`readCrealityCfsSlots` in `packages/connector/src/creality/filament.ts:49` discards non-CFS boxes, retaining only `box.type === 0`. It accepts at most four CFS boxes, with unique integer IDs 0–4. It sorts those boxes by ascending ID. Within each retained box, material IDs must be integers 0–3 and unique.

The existing local contract is `tray = sorted CFS box index * 4 + material.id`. This describes existing code, not a proposed manufacturer numbering rule. It is **not** `boxId * 4 + slot`, an array index over every observed box, a physical position or a universal CFS address.

For this literal complete report, adapted from the existing reference-derived test fixture:

```json
{
  "materialBoxs": [
    { "id": 0, "type": 1, "materials": [{ "id": 0, "type": "PLA" }] },
    {
      "id": 2,
      "type": 0,
      "materials": [
        { "id": 0, "type": "PETG" },
        { "id": 1, "type": "PLA" }
      ]
    },
    {
      "id": 1,
      "type": 0,
      "materials": [
        { "id": 0, "type": "PLA" },
        { "id": 1, "type": "" },
        { "id": 2, "type": "ABS", "selected": 1 }
      ]
    }
  ]
}
```

The exact existing mapping is:

| Observed pair | Numeric tray | Load result from the builder                 |
| ------------- | ------------ | -------------------------------------------- |
| `0:0`         | none         | External box excluded because its type is 1. |
| `1:0`         | 0            | `boxId:1, materialId:0, isFeed:1`            |
| `1:1`         | 1            | `state`, empty filament type                 |
| `1:2`         | 2            | `boxId:1, materialId:2, isFeed:1`            |
| `2:0`         | 4            | `boxId:2, materialId:0, isFeed:1`            |
| `2:1`         | 5            | `boxId:2, materialId:1, isFeed:1`            |

These are builder results with valid state and report, not permission to send. The driver also requires idle printer state, `cfsFeed: true`, feed state 0, 3, 14 or 100, and excludes models `F022` and `F039`. It requires a fresh response to `get boxsInfo` and rechecks before building.

Literal load cases under the same report:

| Args                    | Shared schema                           | Creality check or builder                                                                        |
| ----------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `{}`                    | Accepted                                | `invalid-command`, required CFS tray absent                                                      |
| `{"tray":"2:1"}`        | Refused                                 | `invalid-command` if passed directly to the Creality check                                       |
| `{tray: Number("2:1")}` | Refused, value is `NaN`                 | `invalid-command`                                                                                |
| `{"tray":5}`            | Accepted                                | Builds exactly `{"method":"set","params":{"feedInOrOut":{"boxId":2,"materialId":1,"isFeed":1}}}` |
| `{"tray":1}`            | Accepted                                | `state`, no filament type                                                                        |
| `{"tray":15}`           | Accepted                                | `state`, no such slot                                                                            |
| `{"tray":128}`          | Accepted for the shared AMS HT contract | `invalid-command`, outside Creality 0–15                                                         |

Unload `{}` selects the single `selected === 1` CFS material in the fresh report. Here it builds `boxId:1, materialId:2, isFeed:0`. Zero or multiple selected slots are refused with `state`. Missing, malformed or timed-out reports do not authorize a feed. Unload does not establish that load targeting works.

## Why a browser-only correction is not qualified

Change only box 0's `type` in the example from 1 to 0. Both reports produce identical public material records: box type is discarded. But the Connector now maps tray 5 to `1:1`, rather than `2:1`. The pure driver probe confirmed both mappings. Thus sorting the browser's observed pair strings cannot reproduce the driver's mapping for all accepted reports. Counting only loadable or present materials is also incorrect because the existing mapping reserves four numeric positions per CFS box, including holes.

The missing reference is an authoritative, versioned identity contract connecting the **browser-visible material record** to the **fresh report used by the command driver**. It must preserve CFS membership, exact box/material IDs and freshness, and define refusal if membership changes between observation and execution. The present status contract discards membership and the numeric command contract carries no observed pair to compare with the fresh report. The manufacturer reference confirms direct pair addressing, but does not supply this application's missing browser-to-driver contract.

No arithmetic-only change is justified. A future correction must either carry and validate an exact pair through a scoped control schema or expose a qualified command-target mapping with a freshness and identity check. This report selects neither design and changes no control behavior. Existing numeric callers retain the current local contract, but their existence does not qualify a UI target.

## Approved reference and limits

The existing evidence ledger, `docs/fullfarmmanager/DRIVER-EVIDENCE.md`, pins the manufacturer reference to [CrealityOfficial/CrealityPrint, commit 6262848e302b8c0d593f2b341cd01310aa2f58a1](https://github.com/CrealityOfficial/CrealityPrint/tree/6262848e302b8c0d593f2b341cd01310aa2f58a1), AGPL-3.0. The inspected [device-manager bundle](https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/resources/web/deviceMgr/assets/D-MKTaRJ.js) contains `feedInOrOutMaterial`, `feedMaterial` and `retractMaterial`. LAN writes preserve box and material IDs in `feedInOrOut` and use `isFeed` 1 for load and 0 for retract. This supports exact pair addressing, not a physical slot remap or this application's sorted numeric convention.

`creality/commands.ts` also cites OrcaSlicer's `src/slic3r/Utils/CrealityPrint.cpp` on mutable `main` for general LAN serialization. That citation is not an immutable CFS slot-identity reference and was not used to qualify a mapping. No separate Orca claim is needed where the pinned manufacturer source supplies the wire facts.

The existing ledger also pins `ha_creality_ws` for reporting and selected-slot evidence. No hardware behavior was verified here. Existing tests are reference-derived, not captured printer reports. No upstream implementation was copied into this report. Project AGPL-3.0-or-later and existing MIT notices remain unchanged.

## Verification and file ownership

Only `docs/architecture/creality-cfs-slot-identity.md` is owned and changed by this task. Any future behavior change would need distinct ownership of the producer and status contract, `farm-macros.ts` and the picker, the shared control schema, and the Creality driver. No implementation file was edited and no send path was activated.

Commands and observed results:

- `git rev-parse HEAD`, `git status --short`, `git worktree list`, `df -h .`: recorded the immutable inspected commit, clean initial checkout, existing worktrees and 185 GiB available before probes. The supplied worktree was reused.
- `gortex query symbol cfsFeed --limit 5 --format json`: failed because this linked worktree has no bound view. Used bounded `rg -n`, `rg --files`, `sed -n` and `head` instead. No reconciliation, indexing or service start.
- Fetched the immutable manufacturer bundle over HTTPS with Python `urllib.request`; inspected bounded excerpts around the named feed functions. The web fetch attempt failed decoding its response, so the direct raw-source fetch supplied the reference.
- `node "$ORQ_TMP/probe.mjs"`: the initial producer/UI/schema probe stopped with `ERR_MODULE_NOT_FOUND` for the workspace package `@open3dfarmmanager/farm-protocol`. No install or dependency change followed. Its assertions did not run; UI and schema conclusions above are source inspection, not a passing runtime test.
- `node "$ORQ_TMP/driver-probe.mjs"`: passed assertions against the real `readCrealityCfsSlots`, `checkCrealityFeed` and `buildCrealityFilamentCommand`. Covered the literal mappings, missing/string/NaN/AMS HT refusals, empty and absent slots, unload pair and the changed mapping when box type changes. It built objects only and invoked no transport. No unit suite or simulator ran.

Lint, typecheck and build were not run or claimed. This report is a local documentation change, with no publication. Browser, e2e, journey, integration and final acceptance checks remain deferred under project policy. The result does not qualify production, hardware or UI interaction behavior beyond the inspected source.
