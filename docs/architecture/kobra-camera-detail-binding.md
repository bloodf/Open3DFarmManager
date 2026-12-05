# Configured Kobra camera visibility in read-only detail

## Decision

The bounded read-only wiring correction is qualified at revision `80ab96762690197c34ffba75b293e062d27b65e9`. No implementation changes are included here. Native Kobra detail can advertise the ID of an already explicitly configured local camera assigned to that printer through the existing `webcams` contract. Advertising an ID describes a configured camera; it does not establish that a stream is live or grant access to one.

Without that explicit configuration and exact assignment match, retain unavailable. Native camera activation, source discovery, a default endpoint, arbitrary URLs, capture commands, new permissions and transport fallbacks are outside this qualification. A printer having a camera does not establish a usable source.

## Current source and assignment chain

| Stage | Current behavior and constraint |
| --- | --- |
| Local configuration | `readAgentRuntimeConfig` reads the optional `camera` section and validates it against current local assignment IDs. KobraLink assignments are excluded. `parseCameraRuntimeConfig` rejects foreign assignments and multiple cameras for one assignment. Camera IDs are explicit opaque strings. |
| Native Kobra assignment | The separate onboarded Kobra store validates farm, agent, printer keys and a complete one-to-one assignment mapping. Runtime provisioning adds those assignments and native bindings before camera parsing. Match `binding.printerKey` to `config.assignments[].printer_key`, then match that assignment's `assignment_id` to `config.camera.cameras[].assignmentId`. Never match address, model, array position or a reported camera flag. |
| Native detail registration | `createPrinterDetailSources` currently registers `kobraXPrinterDetail` directly for `config.kobraX`. Its third `cameraId` argument is therefore absent. The version-5 Anycubic branch already resolves an assignment camera ID and passes it for model `20030`. |
| Detail contract | `kobraXPrinterDetail` delegates to `anycubicPrinterDetail`. An explicit camera ID produces a webcam row with that `uid` and the `webcams` capability. No ID produces neither. The row contains no endpoint. Subscription admission still requires an assigned printer and an existing detail source. |
| Media and browser | The separate camera factory builds scoped registry entries from explicit local configuration. The browser accepts media through camera-purpose proof verification and admitted assignment membership. The detail page calls `cameraFor(row.assignment.assignmentId, uid)`; `useFarmView` requires the camera ID to match before returning a stream. A configured row with no admitted matching stream remains unavailable. |

## Exact lifetime and permissible correction

Resolve the optional ID from the validated `AgentRuntimeConfig` when `createPrinterDetailSources` constructs the native registration. Close over that ID in the frame callback, as the existing Anycubic branch does. This is a snapshot for that detail-source instance, not a dynamically discovered camera. Collection observations update printer state and sequence numbers; they must not change the configured camera ID. Unsubscribing removes a listener; it does not resolve a new assignment or authorize a camera.

Reassignment, camera removal or camera replacement requires constructing sources from the replacement validated runtime configuration. Do not retain an old camera ID across that boundary or claim hot reload. The read-only session independently checks assignment membership. Media has its own peer, proof, lease, current-binding and expiry checks; neither a detail row nor its `enabled` flag extends those lifetimes. Existing offline detail can still describe configured webcams, but this does not prove media availability.

Use only the matching validated camera entry. The passive `kobra-x-flv` source already exists: its operator-selected literal local IPv4 address, port and restricted `/flv` or `/live/<name>` path are parsed locally. The camera runtime maps it to the existing Anycubic media opener. That opener calls `startCapture` only for `stock`, not for `kobra-x-flv`. This qualification does not authorize opening either source. Other already-valid explicit local camera configurations describe their configured device, not an inferred native Kobra camera. Preserve their existing source policies and media admission.

The missing capability for an unconfigured native camera remains an explicitly selected, validated source and any separately authorized activation needed to make it available. There is no basis here to infer an endpoint from MQTT, printer IP, firmware or hardware presence.

## Required bounded fixtures for a later correction

1. Construct native Kobra detail sources with a minimal synthetic printer observation and no camera configuration. Assert no webcam row or capability. Repeat with a camera assigned only to another local printer and with no assignment for the native binding.
2. Supply one validated explicit camera for the native assignment. Observe the printer through the real vendor source and assert the exact configured `uid`, vendor and `webcams` capability. Verify multiple observations retain the ID and preserve existing job, heater and output behavior. Do not create an adapter or media factory.
3. Reconstruct sources after assignment replacement, camera removal and camera-ID replacement. Assert old IDs disappear and only the new exact match can be advertised. Include an offline observation and subscription removal to distinguish description from live media.
4. Exercise the real config parser with a foreign assignment and duplicate cameras for one assignment. Assert rejection. Retain existing local-source and endpoint restrictions. Exercise the browser's existing assignment-plus-ID lookup with a mismatched ID and absent stream; both must return unavailable.

Add these as exact-file unit fixtures. The existing `tests/unit/kobrax-detail.test.ts` starts a simulator and is not the bounded fixture to run for this audit. No capture, encoder, printer command or network fixture is needed for the proposed registration correction.

## Evidence and validation limits

Sources are pinned to the audited revision:

- [Runtime config and camera assignment validation](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/packages/connector/src/config/runtime.ts#L462), [camera schema](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/packages/connector/src/config/camera.ts#L78), and [native assignment store](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/packages/connector/src/config/kobra-x.ts#L68).
- [Native and Anycubic detail registration](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/packages/connector/src/runtime/printer-detail-session.ts#L107) and [webcam frame construction](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/packages/connector/src/anycubic/printer-detail.ts#L34).
- [Configured media mapping](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/packages/connector/src/camera/camera-runtime.ts#L255), [passive versus capture source opening](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/packages/connector/src/anycubic/camera-media.ts#L65), and [runtime media prerequisites](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/packages/connector/src/runtime/agent.ts#L590).
- [Browser media proof verification](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/apps/farm/app/utils/webrtc/camera-media.ts#L105), [stream lookup](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/apps/farm/app/composables/useFarmView.ts#L129), and [webcam selection](https://github.com/bloodf/Open3DFarmManager/blob/80ab96762690197c34ffba75b293e062d27b65e9/apps/farm/app/components/printer-detail/WebcamsPanel.vue#L28).

Navigation used bounded text reads after Gortex reported that this worktree has no bound view. No index, daemon or hooks were changed. A direct synthetic probe importing the real parser and detail-source functions stopped during module loading because `zod` is absent in this checkout. None of its assertions executed. The qualification above is source-based; the proposed fixtures remain pending. No dependencies were installed and no suites or publication gates were run. Integration and final acceptance remain deferred under project policy.
