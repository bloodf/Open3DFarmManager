# U1 feeder inlet review

Reviewed integrated code at `58b46a46337a50cb2530dcaa38e9b2618fe09a78`, including inlet change `7b0f9b7721ad35b31e526a6596ff2ba4c4ab1a31`. The five product files below have no subsequent diff between that change and the reviewed head. This is a read-only source review with a small pure probe, not hardware qualification or final acceptance.

## Provenance and evidence boundary

The approved reference is [u1control `9a3e3e0f612c34488e9dee7792e705d7a7335bee`, `src/u1control/u1.py`, lines 446–456](https://github.com/bloodf/u1control/blob/9a3e3e0f612c34488e9dee7792e705d7a7335bee/src/u1control/u1.py#L446-L456), pinned in [orca source-port provenance](orca-source-ports.md) and [third-party notices](../../THIRD_PARTY_NOTICES.md). The immutable raw source was retrieved and inspected during this review.

Its `feed_states` merges `filament_feed left`, then `filament_feed right`, and reads `extruder0` through `extruder3`. The local [observation reader](../../packages/connector/src/moonraker/orca-u1-observations.ts) preserves that order and right-object precedence. It deliberately narrows detection to actual booleans and returns null for absent or malformed data. This proves the source mapping, not physical sensor placement, freshness, or firmware qualification. Duplicate head keys retain the reference's right-object precedence; no new conflict policy is claimed.

## Integrated behavior

[snapmakerU1Materials](../../packages/connector/src/moonraker/u1-tools.ts) calls `u1FeedStates` directly and pairs its fixed four entries with T0 through T3. It emits `filamentInlet` only for a boolean. The separate `mapSnapmakerU1Tools` projection still uses `feed[index]?.detected ?? filament.get(index) ?? null`; its generic sensor fallback must never become inlet evidence.

A concrete distinguishing input is a true `filament_switch_sensor e0_filament` with no feeder object. Tool detection may be true, but inlet detection remains unknown and the material row has no inlet field. A false feeder value remains false even if a generic sensor says true. Missing channels do not shift later heads into earlier slots.

| Feeder channel value                       | Material observation              | Detail note |
| ------------------------------------------ | --------------------------------- | ----------- |
| Boolean true                               | Same head, `filamentInlet: true`  | Shown       |
| Boolean false                              | Same head, `filamentInlet: false` | Hidden      |
| Missing or null                            | Same head, field absent           | Hidden      |
| String, number, array or malformed channel | Same head, field absent           | Hidden      |
| Generic sensor only                        | Field absent                      | Hidden      |

The [view](../../apps/farm/app/utils/orca-u1-materials/view.ts) matches observations by slot key and uses `observation?.filamentInlet === true`. The [component](../../apps/farm/app/components/printer-detail/PrinterDetailMaterials.vue) renders only the resulting true value as “Filamento na entrada da bandeja”. Historical data keeps the existing unavailable message, and other models keep the generic materials component. This is source verification of rendering conditions; no browser rendering or accessibility qualification was performed.

The inlet diff leaves the existing loaded-head type/color calculation, RFID/SKU extraction, active state, linked-spool calculation and slot identity intact. It adds one observation and one conditional paragraph. It changes no command handlers, role, scope, protocol version, command eligibility or defaults. An inlet observation proves neither loaded material nor permission to load, unload or print.

## Strict wire compatibility finding

The [material schema](../../packages/farm-protocol/src/state.ts) remains `z.strictObject` and adds `filamentInlet: z.boolean().optional()`. Old rows without the field remain valid in the new schema. Both booleans are valid; null, strings and numbers are invalid wire values. Malformed source observations are omitted before serialization rather than serialized as null.

Compatibility is directional. A pre-change strict parser lacks this key and can reject a new row such as `{ slot: 'T0', filamentInlet: false }` as an unknown-key error. The same applies to true. Optionality does not make an unknown field acceptable to an older strict peer. No legacy-peer compatibility, negotiation or coordinated rollout is established here. Narrow acceptance is the new parser accepting old rows and correctly typed new observations; any requirement to support older strict receivers needs separate compatibility work before relying on such receivers.

## Verification and limitations

Four literal Node probes imported the actual `u1FeedStates` implementation and passed assertions for mixed true/false/malformed/missing channels, generic-only sensors, isolated T3 identity and malformed feeder objects. Expected detections were respectively `[true, false, null, null]`, four nulls, `[null, null, null, true]` and four nulls. The probes execute no printer or command path. Schema and final-view conclusions above come from inspected source and the inlet diff, not runtime parser or browser tests.

No blocking defect was found within this observation slice. Gortex navigation returned no usable result, so bounded text reads and Git history supplied navigation. No index or daemon changes were made. No unchanged tests were replayed. No dependencies were installed. Lint, typecheck and build belong to the integration gate and were not run here. Browser, hardware, database, security integration and final acceptance checks remain pending under project policy.

The document check is `git diff --check && test -s docs/architecture/u1-feeder-status-review.md`. Only this review document is changed by this task.
