# Plugin public API contracts

The shared package root exposes the following existing ports. Consumer cases are in `tests/unit/orca-ports/shared-plugin-public-api.test.ts`.

| Contract                    | Implementation                                                   | Root API                                                                                            | Consumer case                                                                                                          |
| --------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Usage application evidence  | `packages/shared/src/orca-spooler/usage-application-evidence.ts` | Not exported from the shared root                                                                   | `classifies usage evidence and describes spoolman errors` imports the leaf directly                                    |
| #1106 whole-bed mesh        | `packages/shared/src/orca-u1/u1-gcode-process-plan.ts`           | `prepareU1Gcode`, `U1GcodeRefusal`, `U1GcodePolicy`, `U1GcodeResult`, `U1GcodePurifierMode`         | `prepares U1 whole-bed mesh and probing fan policies`                                                                  |
| #1108 fan off while probing | `packages/shared/src/orca-u1/u1-gcode-process-plan.ts`           | Same U1 preparation API                                                                             | `prepares U1 whole-bed mesh and probing fan policies`                                                                  |
| #1168 RFID skip/unskip      | `packages/shared/src/orca-spooler/spooler-rfid-skips.ts`         | `rfidSkip`, `rfidUnskip`, `rfidSkipped`, `rfidSkippedCount`, `rfidKnown` and its input/result types | `skips and clears RFID tags through the root`                                                                          |
| #1100 set dry payload       | `packages/connector/src/kobra-x/orca-ace.ts`                     | `setDryPayload` is Connector-only, not a shared root export                                         | No shared-root case. `tests/unit/orca-ports/kobra-ace-dry-plan.test.ts` imports the Connector implementation directly. |

The shared `kobra-ace-drying.ts` handles drying state and presets; it does not implement `setDryPayload`. Exposing the Connector function through the shared root would cross the package boundary and is outside this change.

The usage evidence leaf imports `spooler-waste.ts`, whose `parseSlice` signature requires the DOM `Document` type. Exporting that leaf from the shared root fails the server typecheck, which does not provide DOM types. Root exposure remains pending a server-compatible implementation boundary.
