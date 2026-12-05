# Next U1 runtime slice: feeder filament presence per toolhead

Status: prerequisite-discovery contract from source inspection. It is not an implementation, a hardware claim or an end-to-end acceptance record. No tests were run beyond the exact-file checks named in the commit that adds this document.

## Pins and evidence basis

- Checkout: `orq/tpjl65/scope-next-u1-runtime-slice-a1`, base `51fcc4fb` (`main` of this integration branch at task start).
- Reference: [u1control `9a3e3e0f612c34488e9dee7792e705d7a7335bee`](https://github.com/bloodf/u1control/tree/9a3e3e0f612c34488e9dee7792e705d7a7335bee). Read read-only through GitHub contents for `ui/src/components/HeadCard.vue`, `ui/src/core/spool-level.ts`, `ui/src/components/ToolheadsCard.vue` and `src/u1control/u1.py`. The full tree is not vendored here.
- Plan inputs read: [U1 capability map](u1-plugin-support.md), [camera transport gaps](camera-transport-support.md), [onboarding integration](onboarding-integration.md). Camera and onboarding were excluded: camera has no U1 source port, and onboarding needs the multi-step Connector setup chain, which is not one bounded read-only slice.
- Open PRs at discovery time (`gh pr list --state open`): seven, all Renovate dependency updates (#1181, #1026, #1013, #1012, #1011, #1010, #1008). None touches U1 code or this roadmap.
- Gortex was not used for navigation; claims below come from bounded `rg` and direct file reads.

## Candidate

The Connector already computes, per physical toolhead, whether filament is present at the feeder inlet (`filamentDetected`, fed from the `filament_feed left|right` channel `filament_detected`). The value is dropped before it reaches the browser, and the browser has no display for it. The reference shows that state as a feeder note on each head card.

This is read-only telemetry and display. It adds no command, no authorization change and no hardware action.

## Reference contract (u1control @ `9a3e3e0f`)

- `ui/src/core/spool-level.ts` `loadable(head, feed)`: when `feed.state` is present, a head is loadable only when `feed.detected` is true and the state is not `load_finish`. Without a feeder state, a head is loadable only when empty.
- `ui/src/components/HeadCard.vue` lines 27-39: `feed = s.status?.feed?.[i]`. A feeder note is shown only for what is not the usual state: `wait_insert` while a head has filament, or an inlet state (`preload_finish`, `wait_insert`, `unload_finish`) or `detected && state !== 'load_finish'`. Text is said in words, never a guess.
- `src/u1control/u1.py` lists `filament_feed left` and `filament_feed right` as status objects keyed `extruderN` per head.

## OpenFarm source, exact

| Step                 | File and symbol                                                                                                                                                                                                                      | What it does today                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feeder read          | [`orca-u1-observations.ts:205`](../../packages/connector/src/moonraker/orca-u1-observations.ts) `u1FeedStates`                                                                                                                       | Returns per head `{ state, detected, error }`.                                                                                                                               |
| Tool projection      | [`u1-tools.ts:116`](../../packages/connector/src/moonraker/u1-tools.ts) `mapSnapmakerU1Tools`, line 139                                                                                                                              | Computes `filamentDetected` = feeder `detected` first, generic sensor name second, else `null`. Type at line 69. Feeder `state` is not carried.                              |
| Materials projection | [`u1-tools.ts:224`](../../packages/connector/src/moonraker/u1-tools.ts) `snapmakerU1Materials`                                                                                                                                       | Builds `PrinterState` materials with `slot`, `materialType`, `colorHex`, `active` and `rfid` only. `filamentDetected` is discarded here. **This is where the wiring stops.** |
| Collector            | [`subscription.ts:320`](../../packages/connector/src/moonraker/subscription.ts) `u1Materials`, line 366                                                                                                                              | Feeds `snapmakerU1Materials(toolStatus)`. `toolStatus` already includes the feeder objects via `SNAPMAKER_U1_STATUS_OBJECTS`, so no subscription change is needed.           |
| Frame validation     | [`farm-snapshot-provider.ts:577`](../../packages/connector/src/runtime/farm-snapshot-provider.ts)                                                                                                                                    | Validates materials with `PrinterState.shape.materials.safeParse`.                                                                                                           |
| Wire schema          | [`farm-protocol/src/state.ts:210`](../../packages/farm-protocol/src/state.ts) `materials: z.array(z.strictObject({...}))`                                                                                                            | Strict object. A new key is **rejected**, so the whole materials frame would fail if the Connector emitted `filamentDetected` before the schema changes.                     |
| UI                   | [`PrinterDetailMaterials.vue:30-66`](../../apps/farm/app/components/printer-detail/PrinterDetailMaterials.vue) U1 branch; [`utils/orca-u1-materials/view.ts`](../../apps/farm/app/utils/orca-u1-materials/view.ts) `u1MaterialViews` | Shows active tray, linked spool, RFID and SKU. Nothing about inlet presence. A text search for detection or sensor wording in these files returns no match.                  |

Existing evidence that the projection is correct and must stay green: [`tests/unit/port-u1-tool-observations.test.ts`](../../tests/unit/port-u1-tool-observations.test.ts), test "feeder detection wins over the generic sensor names, fallback kept". It asserts `[true, false, null, true]` for `filamentDetected` and the exact key set of a tool, so the field is already tested at the projection level only.

## Proposed slice (contract)

1. **Protocol** (`packages/farm-protocol/src/state.ts`): add an optional `filamentInlet: z.boolean().optional()` to the materials entry. Use a name that states the observation. Do not reuse `active`. Adding it is required before step 2.
2. **Connector** (`packages/connector/src/moonraker/u1-tools.ts`, `snapmakerU1Materials`): emit the key only when the value is a boolean. Use the spread pattern already used for `active`, so the existing exact-equality fixtures at `port-u1-tool-observations.test.ts` (no feeder data, which yields `null`) keep their shape. Do not change `mapSnapmakerU1Tools`.
3. **Display** (`PrinterDetailMaterials.vue` and `utils/orca-u1-materials/view.ts`): in the U1 branch, show one line per tray when the value is `true`: **"Filamento na entrada da bandeja"** (pt-BR copy, to be checked against [`docs/UI-GLOSSARY.md`](../UI-GLOSSARY.md); the glossary grep for `alimentador|entrada|filamento|bobina` returned nothing, so the term must be confirmed). Show nothing when the value is `false`, `null` or absent. Do not infer a loaded or unloaded state from it.

Not in this slice: `feed.state` text (`wait_insert`, `preload_finish`) and the Load/Unload action gating from the reference. Those need the command path and are excluded.

## Literal mock acceptance

Use a literal `printer.objects.query`-shaped object, no hardware and no simulator.

- Input: `{ toolhead: { extruder: 'extruder0' }, extruder0: { temperature: 25, target: 0 }, 'filament_feed left': { extruder0: { filament_detected: true, channel_state: 'wait_insert' }, extruder1: { filament_detected: false, channel_state: 'idle' } } }`.
- Connector unit, exact file `tests/unit/port-u1-tool-observations.test.ts`: `snapmakerU1Materials(input)[0]` includes `filamentInlet: true`; `[1]` has `filamentInlet: false`; `[2]` and `[3]` omit the key. Existing `toEqual` assertions for inputs without feeder data stay unchanged.
- Schema, exact file `tests/unit/` file that covers `PrinterState` (to be selected by path when implementing): a materials entry with `filamentInlet: true` parses; one with `filamentInlet: 'yes'` is refused.
- UI, exact file `tests/unit/orca-ports/u1-materials-view.test.ts` (or a new exact file): rendering the input shows the pt-BR line for T0 only.
- Gates: `npm run lint`, `npm run typecheck`, `npm run build` as separate gates. Exact-file unit tests only.

## Explicit exclusions

- No command, scope, envelope or authorization change. Feeder state is read-only and does not enable Load or Unload.
- No helper reimplementation. `loadable` and `feedNote` from the reference are described, not ported.
- No shared-helper inventory, estimate or history-copy change.
- No command-outcome investigation (`moonraker-u1-command-outcomes.test.ts` is out of scope).
- No hardware, browser, RTSP, PostgreSQL or Go acceptance. The source contract is pinned, but live U1 feeder behavior is unverified on hardware.
- No edits to `package.json`, `package-lock.json`, `.github/**` or `infra/**`.

## Limitations and prerequisites

- The reference UI is read from GitHub contents, not from a local checkout. The pin is exact, but the page-level behavior was read from one component and one helper.
- Whether real U1 firmware always reports `filament_detected` on the feeder channel is not established by this repository. Hardware reports cite only read-only U1 observations. The contract therefore fails closed: absent or non-boolean values show nothing.
- Pt-BR copy needs confirmation against the UI glossary before implementation.
- No open PR or issue was found that claims this gap. Issue cross-references in the U1 capability map (#1085, #1118, #1111) are not checked here and were not read.

## Cleanup and baseline

Disk before work: `/home/cortexos/Developer` 219 GiB free of 469 GiB (54% used). Memory: 19 GiB available. Load average 24.97 at start. The task created no containers, simulators, services or worktrees. The task ledger lives outside the repository in `$ORQ_TMP`.
