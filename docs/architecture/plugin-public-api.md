# Plugin public API contracts

The shared package root exposes the following existing ports. Consumer cases are in `tests/unit/orca-ports/shared-plugin-public-api.test.ts`.

| Contract                    | Implementation                                                   | Root API                                                                                                                                                              | Consumer case                                                                                                          |
| --------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Usage application evidence  | `packages/shared/src/orca-spooler/usage-application-evidence.ts` | `classifyUsageApplication`, `describeSpoolmanError`, `UsageResponseEvidence`, `UsageApplication`, `SpoolmanErrorEvidence`, `SpoolmanErrorDescription`, `WriteFailure` | `classifies usage evidence and describes spoolman errors`                                                              |
| #1106 whole-bed mesh        | `packages/shared/src/orca-u1/u1-gcode-process-plan.ts`           | `prepareU1Gcode`, `U1GcodeRefusal`, `U1GcodePolicy`, `U1GcodeResult`, `U1GcodePurifierMode`                                                                           | `prepares U1 whole-bed mesh and probing fan policies`                                                                  |
| #1108 fan off while probing | `packages/shared/src/orca-u1/u1-gcode-process-plan.ts`           | Same U1 preparation API                                                                                                                                               | `prepares U1 whole-bed mesh and probing fan policies`                                                                  |
| #1168 RFID skip/unskip      | `packages/shared/src/orca-spooler/spooler-rfid-skips.ts`         | `rfidSkip`, `rfidUnskip`, `rfidSkipped`, `rfidSkippedCount`, `rfidKnown` and its input/result types                                                                   | `skips and clears RFID tags through the root`                                                                          |
| #1100 set dry payload       | `packages/connector/src/kobra-x/orca-ace.ts`                     | `setDryPayload` is Connector-only, not a shared root export                                                                                                           | No shared-root case. `tests/unit/orca-ports/kobra-ace-dry-plan.test.ts` imports the Connector implementation directly. |

The shared `kobra-ace-drying.ts` handles drying state and presets; it does not implement `setDryPayload`. Exposing the Connector function through the shared root would cross the package boundary and is outside this change.

The usage evidence port imports `spooler-waste.ts`. Its `parseSlice` parser port uses structural XML result types for the methods and properties it reads, so callers can supply browser DOM results or Node-compatible parser results without a global DOM type.

The root also exposes the Kobra discovery helpers `kobraDiscoverySearchPacket`,
`kobraDiscoveryLanAddress`, `kobraDiscoveryHeaders` and
`isKobraDiscoveryPrinterReply`. MQTT framing exports are
`KOBRA_MQTT_MAX_LENGTH`, `KOBRA_MQTT_MAX_PACKET`, `MqttError`, `MqttPacket`,
`encodeKobraMqttLength`, `decodeKobraMqttLength`, `splitKobraMqttPackets` and
`parseKobraMqttPublish`. Packet splitting mutates its input and retains an
incomplete packet.

These passive codecs and search packet generation do not send traffic,
authorize endpoints, or grant command or retry authority. The source-matched
`lanAddress` classification is not a security admission allow-list. Raw
runtime writes remain private and browser commands remain WebRTC-only.
