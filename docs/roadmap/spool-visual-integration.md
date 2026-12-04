# Spool presentation integration

[Issue #1135](https://github.com/bloodf/Open3DFarmManager/issues/1135) tracks what an operator can see when finding a spool, checking a printer slot, and reviewing material before printing. OpenFarm renders reels on all three paths today. The remaining work is to carry the same supported presentation data across those paths and close specific gaps in selection and review. [Slot and RFID runtime wiring (#1134)](https://github.com/bloodf/Open3DFarmManager/issues/1134) and the [broader source-to-runtime audit (#1126)](https://github.com/bloodf/Open3DFarmManager/issues/1126) cover upstream identity and booking behavior.

## Pinned reference behavior

| Reference                       | Role in the spool workflow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orca-ui-foundation`            | `OuiSpool` draws the reel from its color and fraction. `OuiSlot` combines the reel with slot information, and `OuiLevel` displays the amount. The [OpenFarm notices][notices] identify the MIT component and WebP provenance. The [FarmSpool source header][reel] records a separate revision for multicolor rendering. [OuiSpool][oui-spool], [OuiSlot][oui-slot], [OuiLevel][oui-level], [multicolor revision][oui-multi].                                                                                            |
| `spooler`                       | `SpoolTable` and `SpoolDetail` pass `spoolPaint` and `spoolDirection` to their reels. `SpoolSlot` uses `spoolFraction` for a bound spool. `SpoolPicker` feeds `pickSpools` results to `OuiSpoolPick` and emits the selected ID. The reel can show the same spool in a stock row, its details, and a slot flow. [SpoolTable][spool-table], [SpoolDetail][spool-detail], [SpoolSlot][spool-slot], [SpoolPicker][spool-picker], [spool logic][spool-logic].                                                                |
| `kobracontrol`                  | `SlotTile` passes the live slot state to `OuiSlot`, uses `slotFraction` for linked weight with a printer-percentage fallback, and opens `OuiSpoolPick` for linking. Print setup’s `SlotPicker` uses `left` and draws a reel for each offered slot, including an unpainted reel when the slot is unusable. [SlotTile][kobra-tile], [slotFraction][kobra-level], [SlotPicker][kobra-picker].                                                                                                                              |
| `u1control`                     | `HeadCard` takes the loaded head and linked spool through `headFraction` and `headColours` to `OuiSlot` and `OuiLevel`. The linked-spool line opens `OuiSpoolPick`. `StockView` also uses those helpers for head summaries and `spoolFraction` for stock rows. [HeadCard][u1-head], [StockView][u1-stock], [head level and color helpers][u1-level].                                                                                                                                                                    |
| `embedder` and `orca_organizer` | Embedder’s `frame` and `rigid_z` describe insertion geometry. Organizer’s `_best_position` and `_try_place` describe placement. The OpenFarm [insertion planner][embedder-ui] and [plate arranger][organizer-ui] call their own planning utilities. Their [frame tests][embedder-test] and [placement tests][organizer-test] cover geometry. The spool workflow gets its inputs from inventory, printer observations, and file metadata. [Embedder geometry][embedder-source], [Organizer placement][organizer-source]. |

## Where OpenFarm draws the reel today

### Find a spool

- **Built-in library.** `bobinas/index.vue` loads the farm spool list and gives each `SpoolItem` to `SpoolArt`. `bobinas/localizar.vue` takes the finder results to the same component and adds `ColorSwatch` for a readable color name. `SpoolArt` passes filament color, `multi_color_hexes`, winding direction, and the fraction derived from remaining and initial weight to `FarmSpool`. Library rows and finder results already show reels with an unknown level when weight data is missing. [List route and renderer][library-page], [finder route][finder-page], [SpoolArt][spool-art], [inventory component tests][inventory-test], [finder reel and accessible level test][finder-test].
- **External Spoolman on the farm wall.** The Connector’s `summarizeSpoolman` and `inventoryAt` project inventory into the WebRTC status snapshot. `createFarmView` tracks the observations and their freshness. `farm.vue` gives them to `SpoolInventory`, which displays a reel and level from each mirrored row and exposes stale or historical status. The projection carries a single `colorHex`. That field limits the live mirror reel to one color. [Connector projection][inventory], [snapshot provider][snapshot], [channel schema][channel], [view][farm-view], [farm page][farm-page], [SpoolInventory][inventory-ui], [inventory rendering][inventory-test], [stock freshness tests][stock-test].

### Check the reel on a printer

- **Slot observations.** `anycubicBoxMaterials` turns ACE reports into material entries, and the Moonraker subscription produces tool materials. `useFarmSlotBindings` and `activeSlotSpools` supply binding and active spool observations for display. `farmSlotViews` joins by slot, projects one color, and calls `resolveSpoolLevel` with bound weights, active Spoolman percentage, and printer percentage in that order. An invalid or absent reading falls through to the next source. A true zero is a known empty _spool_. An empty _slot_ has no level announcement. [ACE mapper][ace], [Moonraker subscription][moonraker], [bindings][binding-ui], [slot projection][slot-view], [level resolver][level], [binding tests][binding-test], [level and accessibility regression][level-a11y-test].
- **Printer wall and detail.** The farm page uses `PrinterWallCard`, `PrinterWallTable`, and `FarmMaterials`. The printer detail page uses `PrinterDetailMaterials`, which selects `u1MaterialViews` for a U1 and the shared material panel for other printers. These routes draw live reels, distinguish unknown amount and missing color from empty, and suppress stale nonhistorical slots. The historical path has a stale state. [Farm page][farm-page], [wall card][wall-card], [wall table][wall-table], [FarmMaterials][farm-materials], [printer page][printer-page], [detail materials][detail-materials], [U1 view][u1-view], [printer render tests][printer-test], [freshness tests][fresh-test], [U1 renderer tests][u1-test].
- **Assignment.** `ActiveSpoolAssign` shows the current tool reel through `farmSlotViews`. Its assignment UI offers a native list with inventory text and an ID input. The current-reel illustration and inventory choices meet at this component. The reference color-first candidate reel flow ends at the OpenFarm list and ID controls. Moonraker-managed sources disable manual assignment. [Assignment UI][assignment], [farm caller][farm-page], [stock and slot renderer tests][stock-test], [assignment regression][level-a11y-test].

### Review a print

- **Library replay.** `LibraryMetadata` uses a full reel as a swatch for the file’s requested material. `LibraryDetail` mounts `ReplayDialog`, where `chosen` projects the selected slot to `FilamentMatch`. The comparison shows a text match result and the selected spool’s amount and source alongside both reels. `FilamentMatch` accepts weight inputs, but `chosen` passes the Spoolman and printer percentages. Existing component cases with synthetic grams prove the renderer, while the replay caller establishes what an operator can see. [File metadata renderer][file-metadata], [library caller][library-detail], [replay mapping][replay], [comparison renderer][match], [comparison rendering tests][match-test], [replay tests][replay-test].
- **Kobra stored-file setup.** `startStoredFile` submits the selected `ams_mapping` through the existing control path. The selector displays a reel for the selected input. The reference shows a reel and status for each candidate inside its picker before selection. Track the spool-link and setup-data contract in [#1095](https://github.com/bloodf/Open3DFarmManager/issues/1095). [Printer page][printer-page], [reference SlotPicker][kobra-picker], [Kobra input mapping tests][kobra-input-test].
- **Render rules.** `FarmSpool` uses an illustrated bare reel at zero and a full reel with an unknown badge for missing amount. `FarmSlot` and `FarmLevel` carry the text and meter semantics. Test evidence covers known, empty, and unknown amounts, missing color, and multicolor paint. Previous regressions are [#876](https://github.com/bloodf/Open3DFarmManager/issues/876), [#877](https://github.com/bloodf/Open3DFarmManager/issues/877), and [#887](https://github.com/bloodf/Open3DFarmManager/issues/887). [FarmSpool][reel], [FarmSlot][slot], [FarmLevel][meter], [spool-art tests][art-test], [level source tests][level-test], [freshness regression][fresh-test].

## Implementation and acceptance

1. **Carry filament appearance from the source to every reel that represents a physical spool.** Start at the live inventory and slot projections, where the current rendering data narrows to one color. If a source provides multiple colors and winding direction, verify a synthetic spool can show them on the live inventory, on its matching slot, and in the corresponding review. Add cases for old single-color payloads, missing color, disabled or stale bindings, and two sources with the same numeric spool ID. Verify the readable color label as well as the image. Keep the library’s current multicolor rendering and the source-identity requirement from [#780](https://github.com/bloodf/Open3DFarmManager/issues/780). [Projection][inventory], [slot projection][slot-view], [SpoolArt][spool-art], [source binding tests][binding-test].
2. **Use the resolved slot data in the assignment and stored-file choices.** Show candidate status, material, color, and level before choosing a spool or input. Verify keyboard selection, readable unknown and unavailable states, preservation of the exact selected spool and slot, and that refreshing a stale candidate list clears or disables obsolete choices. Keep the existing assignment and print actions behind their respective gates. [Assignment][assignment], [Kobra setup][printer-page], [reference SpoolPicker][spool-picker], [reference SlotPicker][kobra-picker], [#1134](https://github.com/bloodf/Open3DFarmManager/issues/1134), [#1095](https://github.com/bloodf/Open3DFarmManager/issues/1095).
3. **Project the selected spool’s weighed amount into replay when fresh scoped data is available.** Wire the existing comparison inputs through the replay caller. Use a fixture where the weight-derived fraction, Spoolman percentage, and printer percentage disagree. Verify displayed grams and fraction use weights, fall back in source order when data is unavailable, and become unknown when nothing usable remains. Verify the file’s full swatch stays separate from the selected spool’s amount. [Replay mapping][replay], [comparison renderer][match], [slot level precedence][level], [comparison render tests][match-test].
4. **Give stock and finder rows an accessible route to a selected spool’s detail.** Use the selected farm and spool identity to carry the existing illustration, remaining quantity or unknown state, and location from each entry point. Verify that opening an item with the same number in another farm cannot reuse the previous data, and that an unavailable or archived item is identified before any operation. The built-in list and finder already draw individual reels. The reference’s selected detail also includes a dedicated reel and amount panel. Source-matched detail statistics are tracked in [#1063](https://github.com/bloodf/Open3DFarmManager/issues/1063). [OpenFarm list][library-page], [OpenFarm finder][finder-page], [Spooler detail][spool-detail], [farm-switch regression #752](https://github.com/bloodf/Open3DFarmManager/issues/752).

## Safety and verification

Browser commands use only the WebRTC command channel. The Connector enforces safety independently of the server, and degraded mode is read-only. The reel, match result, and candidate selection are display state. They cannot authorize actuation. An uncertain acknowledgement requires the operator to check the printer before a new explicit attempt. Preserve the existing outcome lock and never retry automatically. [Project development rules][rules], [printer control entry point][printer-page], [replay acknowledgement handling][replay].

The cited tests are existing coverage examined for this audit. For implementation, use synthetic data and simulator fixtures, and run affected unit tests by exact changed file. Run lint, typecheck, and build as separate gates. Document links are a separate check for this roadmap. Full integration and end-to-end verification remain pending until the owner declares the whole project complete. Automated tests must never send commands to physical printers. [Project development rules][rules], [deferred gallery visual checks][gallery-test].

[oui-spool]: https://github.com/bloodf/orca-ui-foundation/blob/e4d93af0cf576660ad4b80ac5d5a1cdef4a5c795/src/components/OuiSpool.vue
[oui-slot]: https://github.com/bloodf/orca-ui-foundation/blob/e4d93af0cf576660ad4b80ac5d5a1cdef4a5c795/src/components/OuiSlot.vue
[oui-level]: https://github.com/bloodf/orca-ui-foundation/blob/e4d93af0cf576660ad4b80ac5d5a1cdef4a5c795/src/components/OuiLevel.vue
[oui-multi]: https://github.com/bloodf/orca-ui-foundation/blob/f665bded26366b1ca5b23906f5d4b7ba83570723/src/components/OuiSpool.vue
[spool-table]: https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/ui/src/components/SpoolTable.vue
[spool-detail]: https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/ui/src/components/SpoolDetail.vue
[spool-slot]: https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/ui/src/components/SpoolSlot.vue
[spool-picker]: https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/ui/src/components/SpoolPicker.vue
[spool-logic]: https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/ui/src/logic/spools.ts
[kobra-tile]: https://github.com/bloodf/kobracontrol/blob/94c76fd64d3600c7a43801a0540c799c0d6f9570/ui/src/components/SlotTile.vue
[kobra-level]: https://github.com/bloodf/kobracontrol/blob/94c76fd64d3600c7a43801a0540c799c0d6f9570/ui/src/core/spool-level.ts
[kobra-picker]: https://github.com/bloodf/kobracontrol/blob/94c76fd64d3600c7a43801a0540c799c0d6f9570/ui/src/print/SlotPicker.vue
[u1-head]: https://github.com/bloodf/u1control/blob/9a3e3e0f612c34488e9dee7792e705d7a7335bee/ui/src/components/HeadCard.vue
[u1-stock]: https://github.com/bloodf/u1control/blob/9a3e3e0f612c34488e9dee7792e705d7a7335bee/ui/src/components/StockView.vue
[u1-level]: https://github.com/bloodf/u1control/blob/9a3e3e0f612c34488e9dee7792e705d7a7335bee/ui/src/core/spool-level.ts
[embedder-source]: https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/geometry.py
[organizer-source]: https://github.com/bloodf/orca_organizer/blob/c22d4d34cf408bccfe095c7208592604d95680ac/shape_arrange.py
[notices]: ../../THIRD_PARTY_NOTICES.md
[rules]: ../../AGENTS.md
[reel]: ../../apps/farm/app/components/spool-art/FarmSpool.vue
[slot]: ../../apps/farm/app/components/spool-art/FarmSlot.vue
[meter]: ../../apps/farm/app/components/spool-art/FarmLevel.vue
[inventory-ui]: ../../apps/farm/app/components/SpoolInventory.vue
[wall-card]: ../../apps/farm/app/components/farm/PrinterWallCard.vue
[wall-table]: ../../apps/farm/app/components/farm/PrinterWallTable.vue
[farm-materials]: ../../apps/farm/app/components/FarmMaterials.vue
[detail-materials]: ../../apps/farm/app/components/printer-detail/PrinterDetailMaterials.vue
[assignment]: ../../apps/farm/app/components/farm/ActiveSpoolAssign.vue
[file-metadata]: ../../apps/farm/app/components/library/LibraryMetadata.vue
[library-detail]: ../../apps/farm/app/components/library/LibraryDetail.vue
[replay]: ../../apps/farm/app/components/library/ReplayDialog.vue
[match]: ../../apps/farm/app/components/library/FilamentMatch.vue
[spool-art]: ../../apps/farm/app/components/spool-library/SpoolArt.vue
[embedder-ui]: ../../apps/farm/app/pages/tools/embedder.vue
[organizer-ui]: ../../apps/farm/app/pages/tools/plate-arranger.vue
[farm-page]: ../../apps/farm/app/pages/farm.vue
[printer-page]: ../../apps/farm/app/pages/impressoras/%5BprinterKey%5D.vue
[library-page]: ../../apps/farm/app/pages/bobinas/index.vue
[finder-page]: ../../apps/farm/app/pages/bobinas/localizar.vue
[farm-view]: ../../apps/farm/app/utils/farm-view.ts
[slot-view]: ../../apps/farm/app/utils/slot-spools.ts
[level]: ../../apps/farm/app/utils/spool-level.ts
[u1-view]: ../../apps/farm/app/utils/orca-u1-materials/view.ts
[binding-ui]: ../../apps/farm/app/composables/useFarmSlotBindings.ts
[inventory]: ../../packages/connector/src/runtime/spool-inventory.ts
[snapshot]: ../../packages/connector/src/runtime/farm-snapshot-provider.ts
[ace]: ../../packages/connector/src/anycubic/ace.ts
[moonraker]: ../../packages/connector/src/moonraker/subscription.ts
[channel]: ../../packages/farm-protocol/src/channel.ts
[embedder-test]: ../../tests/unit/orca-ports/embedder-frames.test.ts
[organizer-test]: ../../tests/unit/orca-ports/plate-arranger.test.ts
[inventory-test]: ../../tests/unit/spool-art-inventory.test.ts
[stock-test]: ../../tests/unit/orca-ports/stock-browser.test.ts
[binding-test]: ../../tests/unit/slot-spools.test.ts
[level-a11y-test]: ../../tests/unit/rv-spool-level-a11y.test.ts
[printer-test]: ../../tests/unit/spool-art-printers.test.ts
[fresh-test]: ../../tests/unit/rv-freshness.test.ts
[u1-test]: ../../tests/unit/orca-ports/u1-materials-view.test.ts
[match-test]: ../../tests/unit/spool-illustration.test.ts
[replay-test]: ../../tests/unit/replay-live.test.ts
[art-test]: ../../tests/unit/spool-art.test.ts
[level-test]: ../../tests/unit/spool-level.test.ts
[finder-test]: ../../tests/unit/rv-887.test.ts
[gallery-test]: ../../tests/e2e/spool-art.spec.ts
[kobra-input-test]: ../../tests/unit/kobra-x-inputs-ui.test.ts
