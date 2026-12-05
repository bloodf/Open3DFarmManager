# Kobra file read authority review

Reviewed change: `6662a193`, against checkout head `4d0d1ea1825bb8c853962ea094878413dd5ba7a9`.
Product files were read-only. This is a bounded source review, not publication authorization or final acceptance.

## Finding requiring follow-up

**P2: revocation during connection does not guard bootstrap reads.**
[`listKobraXFiles`](../../packages/connector/src/kobra-x/file-list.ts#L78) checks authority before `connect`, but passes only the caller's abort signal. It does not pass `current` or subscribe connection cancellation to binding/capability revocation. The next authority check runs after connection returns, at line 101.

Counterexample: start an authorized listing, pause the `/info` response, revoke the admitted capability or binding without closing the channel, then finish the response. The parent signal remains active. [`connectKobraX`](../../packages/connector/src/kobra-x/index.ts#L74) proceeds to credential recovery and, after MQTT subscription, sends six bootstrap queries at lines 240-248 without checking current authority. Credential recovery itself sends `POST /ctrl` in [`discovery.ts`](../../packages/connector/src/kobra-x/discovery.ts#L147). The wrapper eventually rejects and closes the returned session before `listLocal`, but those intervening reads already occurred. This does not demonstrate upload or print execution.

Narrow fix: expose a connection read guard and check it immediately before each bootstrap HTTP request, MQTT subscription and bootstrap query. Connect binding/capability revocation to a task-owned abort signal, including while connection is pending, and dispose the revocation subscription on every exit. A listing-specific connection option can omit unrelated telemetry queries. Preserve pinning, exact expected identity, no reconnect and no retry. Add a fully mocked test that pauses setup, revokes authority, resumes setup and asserts no later network operation and one transport cleanup. Do not repair this by granting broader capabilities.

The counterexample is source-traced, not dynamically reproduced. An isolated mock probe failed during module loading because `zod` is absent; it never reached assertions or a transport.

## Authority and lifetime trace

- [`createFileTargets`](../../packages/connector/src/runtime/file-targets.ts#L63) selects only `bindingFor(assignmentId)`, matching the controlled printer key and assignment mapping. Its Kobra result contains `list` only. No request-supplied host, certificate or identity selects the endpoint. [`readKobraXPrinterBinding`](../../packages/connector/src/control/printer-binding.ts#L511) returns nothing for an inactive binding; provisioning freezes the local binding and requires model `20030`.
- [`listKobraXFiles`](../../packages/connector/src/kobra-x/file-list.ts#L52) captures that exact local object, re-reads it by reference and checks authority before certificate access and connection. It loads the binding's client certificate, passes its host, pin, device/model identity and optional report identity to the adapter, and compares returned identity again. The adapter checks recovered identity and uses pinned TLS with client identity held back until trust succeeds. This review traces that integration, without re-auditing the shared TLS implementation.
- Every `listLocal` and `fileDetails` publish receives a synchronous `beforeSend` guard through [`runGated`](../../packages/connector/src/kobra-x/context.ts#L43) and [`requests.send`](../../packages/connector/src/kobra-x/requests.ts#L289). It requires a live signal, the same binding and current authority. RTC listing requires the admitted handle's `start_print` scope; that prerequisite does not add upload or print methods to this target. Config, download, timelapse and directory operations refuse before a Kobra connection.
- Once a session returns, the wrapper calls `close` in `finally`, including identity mismatch, list failure, parent abort and detected revocation. Request abort settles the pending request; enrichment combines parent, disconnect and budget signals. `reconnectMs: 0` disables adapter reconnect, and neither list nor details is retried. Close errors are swallowed, so the wrapper guarantees a close attempt, not successful physical teardown for a broken adapter. Disconnect during the initial list is not its abort signal; the request's default five-second timeout still bounds settlement. Revocation is checked at send/return boundaries, not continuously while an already-sent read waits. Setup failures close inside the adapter after MQTT client creation. The finding above limits any stronger claim about revocation during setup.

## Payload and protocol trace

[`parseFiles`](../../packages/connector/src/kobra-x/files.ts#L65) retains raw names and drops overlong names instead of truncating them. It examines at most 500 records. [`kobraXFileRows`](../../packages/connector/src/kobra-x/file-list.ts#L130) counts duplicates across that parsed input, omits every occurrence of an ambiguous exact name, validates without rewriting and returns at most 200 rows in order. It also requires the strict generic schema to preserve the exact name. Duplicate detection is bounded to the parsed input, not a claim about unseen pages or records beyond that cap.

Only `confirmed` list payloads become rows. Details require both the leaf's report filename correlation and the wrapper's exact returned filename match. Unconfirmed, mismatched or failed details stop enrichment and preserve the base rows. A single five-second timer covers the whole serial details loop; it is not restarted per file. Known finite nonnegative duration and safe integer layer values are added; unknown estimates remain absent.

[`api-query.ts`](../../packages/connector/src/runtime/api-query.ts#L236) calls `readPrinterFiles` with `previews: false`. The Kobra branch forwards that flag, so API listing sends no per-file details or thumbnails. The estimates selector is Moonraker-only. The shared adapter still performs its connection bootstrap queries; “no fanout” here means no per-file enrichment.

Size maps from bytes, with zero as the generic unknown-size placeholder. Modification time maps from `modifiedAtMs / 1000` to generic Unix seconds, with zero for unknown time. The existing [timestamp qualification](kobra-file-time-units.md) pins `bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570` and records producer capture, protocol and consumer evidence for milliseconds. This review inspected that qualification but did not independently retrieve its upstream blobs. No numeric-magnitude guess or threshold is introduced.

[`PrinterFile`](../../packages/farm-protocol/src/file-list.ts#L47) remains strict. Optional `layers` accepts safe nonnegative integers; old rows without it remain valid. An old strict reader cannot accept a new row containing `layers`, so the producer and consuming schema must ship together. Existing unknown-field checks must remain. Tests inspected for intended coverage were `kobra-x-file-list.test.ts`, `kobra-x-file-targets.test.ts` and `kobra-file-list-wire.test.ts`; none was replayed.

## Evidence and limits

Bounded Gortex navigation did not return usable results; a bounded retry timed out with exit 124. Navigation used bounded `rg`, `sed` and source reads, without indexing or daemon changes.

Required document evidence: `git diff --check && test -s docs/architecture/kobra-file-read-review.md` passed before commit. No dependencies were installed. The isolated mock attempt failed with `ERR_MODULE_NOT_FOUND` for `zod`; there is no passing dynamic claim. The checkout has no local Prettier executable, so no formatter was run.

Lint, typecheck and build belong to the gate owner and were not run. No unchanged suite, browser/e2e, integration, database, simulator, container, service or hardware operation ran. Final integration and acceptance checks remain deferred under project policy. Only this review document is committed.
