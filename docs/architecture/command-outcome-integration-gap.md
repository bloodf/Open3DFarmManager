# Recovering an uncertain library replay

Tracking: [#1133](https://github.com/bloodf/Open3DFarmManager/issues/1133), open at the time of this audit. OpenFarm source revision: `1e7b64d6e06bcecd8580980f93605842de26bbef`. This is a proposed integration contract, not a claim that recovery exists. The primary comparison source is [kobracontrol `mqtt.py` and `connection.py` at `94c76fd64d3600c7a43801a0540c799c0d6f9570`](https://github.com/bloodf/kobracontrol/tree/94c76fd64d3600c7a43801a0540c799c0d6f9570/src/kobracontrol); the [port notice](../../third_party/orca-ports/orca-kobra-direct/NOTICE.md) records its command correlation and reconnect boundary. Reconnection is not evidence that a command succeeded.

## Implemented boundary

- [pause-command-client.ts](../../apps/farm/app/utils/webrtc/pause-command-client.ts) generates `cmd_id` and accepts a result only for its current pending ID, but returns an outcome rather than that identity to its caller. [replay-live.ts](../../apps/farm/app/utils/replay-live.ts) returns a `ReplayResult`; it also currently retries a `not-sent` result without a reason. That separate behavior is not addressed by this proposal.
- [pause-command-relay.ts](../../packages/connector/src/control/pause-command-relay.ts) makes admission single-use per peer. [pause-dispatcher.ts](../../packages/connector/src/control/pause-dispatcher.ts) claims and finishes entries in [command-journal.ts](../../packages/connector/src/control/command-journal.ts), preserving unknown outcomes when evidence is insufficient. [pause-dispatcher.test.ts](../../tests/node/pause-dispatcher.test.ts) covers dispatcher outcomes; it does not prove browser recovery.
- [ReplayDialog.vue](../../apps/farm/app/components/library/ReplayDialog.vue) uses [replay-outcome.ts](../../apps/farm/app/utils/replay-outcome.ts) to hold an unknown result by item until the operator confirms the printer was checked. The hold is an in-memory map and disappears on reload. [replay-outcome.test.ts](../../tests/unit/replay-outcome.test.ts) and [replay-dialog.test.ts](../../tests/unit/replay-dialog.test.ts) are existing coverage, not proof of durable recovery.
- API-originated commands use a separate path: [integration-delivery.ts](../../apps/farm/server/services/integration-delivery.ts) issues scoped envelopes and tracks outcomes; [api-command.ts](../../packages/connector/src/runtime/api-command.ts) checks authorization and Connector safety. Its store is not evidence of browser replay recovery. See [integration-outcomes.test.ts](../../tests/node/integration-outcomes.test.ts).

## Proposed bounded slice

Recover one unresolved browser library replay after reload. The implementation must first define an authorized read-only recovery contract that durably binds the attempt ID, library item, printer and assignment before a result can be lost. Candidate owners are `pause-command-client.ts` and `replay-live.ts` for attempt identity, `command-journal.ts` and `pause-command-relay.ts` for Connector-side evidence and recovery, and `replay-outcome.ts` and `ReplayDialog.vue` for the item hold and operator reconciliation. The precise persistence and authorization mechanism remains a design prerequisite; no existing recovery endpoint is asserted here. Connector assignment exclusion and the browser's item hold have different scopes and cannot be treated as interchangeable.

An unknown outcome remains unknown after acknowledgement, unrelated telemetry or later printer state. An authorized operator may record that the printer was checked separately from the original outcome; this does not prove success. Failure to recover or bind the attempt must leave the item blocked with an accessible pt-BR instruction to inspect the printer. Browser commands remain WebRTC-only, degraded mode remains read-only, and Connector authorization and safety remain effective during server outages. No uncertain command is automatically retried.

Literal acceptance with synthetic unit fixtures:

1. Given item `item-a`, assignment `printer-a`, attempt `cmd-a`, and an unknown result, recreate client state as after reload. Recovery returns `cmd-a` unknown, the dialog blocks another send, and the send count remains `1`.
2. A result for `cmd-b` or another assignment, including duplicate and delayed results, neither clears the `cmd-a` hold nor sends a command.
3. Authorized confirmation that the printer was checked releases only the intended hold, records the check separately, keeps `cmd-a` unknown, and sends no command. A later command requires a new explicit operator decision.
4. Unavailable, malformed, unauthorized or unbound recovery leaves the item blocked and provides the pt-BR instruction. No result is inferred from missing evidence.

Final integration, database, security and browser/e2e verification remains pending until the owner declares the whole project complete. Automated tests must never command physical printers.
