# Review: confirmed spool amount provenance in replay

Independent, bounded code review of the replay wiring at `073a5a57` (feature commit `889f95c4`) and the confirmed projection and renderers it consumes. The reviewed product files had no later changes on the review branch (base `4d0d1ea1`). This is not publication authorization or project acceptance. No product file changed.

## Verdict

**Grams: narrowly acceptable, with one staleness gap (F4). End-to-end provenance: not acceptable.** Confirmed grams require the full farm, printer, assignment, agent, service and spool match. Percentage and color from the same inventory row require none of the service, uniqueness or archive checks, and that color reaches the signed `ams_mapping`.

Contract used: [spool-service-binding-design.md](spool-service-binding-design.md).

## Findings

### F1 (high): percentage and color are projected from a mismatched binding

[slot-spools.ts](../../apps/farm/app/utils/slot-spools.ts) gates only `remainingGrams` (line 124). `colorHex` and `remainingPercent` (lines 136-137) come from whatever row `byId` holds for the numeric ID.

Setup: printer reports red PLA, no printer percentage. The file asks for red PLA. Inventory row 11 is blue, 25%, 500 g.

| Stored selection and inventory                        | Replay shows                                   |
| ----------------------------------------------------- | ---------------------------------------------- |
| Confirmed for service S1, current service is S2       | `25%, informado pelo Spoolman`, blue, mismatch |
| Confirmed, row 11 archived                            | same                                           |
| Confirmed, two rows with ID 11 (green 90%, then blue) | same: the last row wins                        |
| Confirmed, `remainingGrams: null`                     | same                                           |
| Legacy `{"0":11}`, never confirmed                    | same                                           |

All grams fields are absent in the first three and the last case, as intended. The percentage is still an inventory-derived amount, drawn as the reel level and attributed to Spoolman with no "unconfirmed" mark.

The design says a service switch invalidates entries "immediately for projection", a mismatched record "supplies no inventory-derived amount", duplicates are "never last-write-wins", and null grams show unknown "even with a known percentage". The first four rows contradict it. The legacy row is different: the design allows legacy percentage and color "for compatibility", but it does not meet this review's requirement that a legacy selection be unknown. The ungated fields predate `889f95c4`.

### F2 (high): unconfirmed or wrong-service color changes the signed arguments

Setup: Bambu 3MF wanting blue PLA; slot 0 reports red PLA, slot 1 green PLA; a blue row 11 is selected for slot 1.

| Selection for slot 1              | `buildArgs(...).ams_mapping` |
| --------------------------------- | ---------------------------- |
| None                              | `[0]`                        |
| Confirmed for a different service | `[1]`                        |
| Legacy, unconfirmed               | `[1]`                        |

`suggestMapping` and `groupPrinters` use `spoolmanColorHex` ahead of the printer's color. A row that cannot be trusted for grams therefore picks the physical filament the command names. The user can change the select and must still confirm.

### F3 (high, predates this change): non-numeric slot IDs map by array position

`slotValue` ([replay-view.ts](../../apps/farm/app/utils/replay-view.ts), line 164) returns the array index unless the slot is numeric. The Bambu connector reports `ams:<unit>:<tray>` and `external`, and passes `ams_mapping` through unchanged.

- Materials `[ams:1:0]` (blue PLA): mapping is `[0]`. The global tray index of `ams:1:0` is 4.
- Materials `[ams:0:0 (PETG), external (PLA)]`: choosing the external spool sends `[1]`, which is the index of `ams:0:1`.

The dialog's label and amount follow the chosen row consistently, so the screen looks right while the argument names another tray. Verified by the pure functions and source reading; not verified on a simulator or printer. The new test uses only slot `'0'`.

### F4 (medium): grams survive a source-stale printer observation

`activeSlotSpools` rejects `historical` observations (line 74) but not stale ones. With a freshly received snapshot whose printer `observedAt` is 40 s old, `liveReplayInfo` returns `stale: true` and the slot still shows `500 g restantes; 25%, informado pelo Spoolman`. This is reachable for a printer already selected in an open dialog.

The "stale" assertion in [replay-spool-amount.test.ts](../../tests/unit/replay-spool-amount.test.ts) advances the clock past both limits, so inventory staleness alone satisfies it.

### F5 (medium): the dialog lost an import it still uses

`889f95c4` removed `effectiveSlotColour` from the imports of [ReplayDialog.vue](../../apps/farm/app/components/library/ReplayDialog.vue); the template still calls it (lines 278-279).

- Server render after plain `compileScript`: `TypeError: _ctx.effectiveSlotColour is not a function` as soon as the AMS section renders.
- The same render after applying `unimport` with `vueTemplate`, which Nuxt enables with auto-import: renders.

So a Nuxt build is expected to resolve it (no Nuxt build was run). [replay-dialog.test.ts](../../tests/unit/replay-dialog.test.ts) compiles the component with plain `compileScript` and defines a Bambu 3MF case, so its AMS path is expected to fail; that browser test was not run. Fix: restore the import.

### F6 (low): zero grams can be drawn as a mostly full reel

Confirmed `remainingGrams: 0`, no Spoolman percentage, printer percentage 80: `0 g restantes; 80%, informado pela impressora`, with the reel level at 80%. Both numbers are reported values, but they contradict each other on screen.

### F7 (low): other limits

- One spool confirmed in slots 0 and 1 shows 500 g in both. Whether the picker prevents that state was not reviewed.
- Negative grams stay `-5` in the data. With a percentage, the text shows only `25%, informado pelo Spoolman`; without one, `Quantidade desconhecida`.
- Predates this change: `libraryReplayPrinters` merges live data into the fetched assignment list by `printerKey` only. An outdated list keeps the old `agentId` next to the new assignment's materials and grams. Grams themselves are bound to the live assignment.

## What holds

| Claim                                            | Result                                                                                                                                                                            | Basis                  |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Identity before grams                            | Stored farm, printer, assignment and agent must match the live row; binding spool and service must match one inventory of that agent; duplicates and archived rows give no grams. | Source reading, probes |
| Invalid v2 value, stale inventory                | No spool data at all; printer color and unknown amount.                                                                                                                           | Probes                 |
| Historical observation or inventory, farm switch | No grams. The replay index is empty until the view scope matches the selected farm, and the storage key and envelope are farm-scoped.                                             | Source reading only    |
| Zero                                             | Stays literal `0`.                                                                                                                                                                | Probe                  |
| No fabricated initial weight                     | `chosenReplaySlot` never sets `spoolmanInitialWeight`.                                                                                                                            | Source reading         |
| Required versus selected color                   | The file's color and the slot's effective color are separate inputs and separately shown. Which slot color is trustworthy is F1.                                                  | Source reading, probes |
| Chosen slot uses the tested projection           | The template passes `chosenReplaySlot(selected, mapping, index)` to `FilamentMatch`.                                                                                              | Source reading         |
| Grams do not affect eligibility or arguments     | For 500, 0, -5 and null, the mapping, `buildArgs` result, confirmation error and compatibility group were identical.                                                              | Probe                  |
| Outcome locks and send path                      | `889f95c4` does not touch `confirm()`, the outcome locks or `buildArgs`.                                                                                                          | Diff                   |

## Suggested follow-ups

1. Apply one eligibility predicate to grams, percentage and color for confirmed bindings, including printer staleness. Decide explicitly whether legacy percentage and color may still appear, and whether they may drive the suggested mapping.
2. Map slot IDs to tray indexes (`amsTrayIndex` exists) and define the external spool's value.
3. Restore the import.
4. Add assertions for percentage and color in the legacy and wrong-service cases, a stale printer with fresh inventory, and `ams:<unit>:<tray>` slots.

## Evidence and limits

- Probes were temporary scripts outside the repository, bundling the real `activeSlotSpools`, `liveReplayIndex`, replay view, amount view and match functions with synthetic rows and in-memory storage. The dialog probe stubbed `Dialog`, `Button` and `FilamentMatch`. Dependencies came from an existing install whose lockfile differs from this branch.
- No repository test, browser, build, lint, typecheck, database, simulator or hardware run. Assertions in existing tests were read, not executed.
- Gortex returned no output; navigation used git and bounded `rg`.
- In-progress storage and picker edits were not reviewed.
