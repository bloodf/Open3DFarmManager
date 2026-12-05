# Assignment status withdrawal review

Inspected commit: `36df3fa03f86eae08d509044b6f5b768e216e2d3`.

## Result

No finding in the generic assignment replacement path within the inspected source lifetimes. This is a read publication review. It does not establish command authorization, physical printer behavior, or freshness guarantees for every vendor detail stream.

A changed valid runtime configuration replaces the runtime rather than mutating a shared status source. `createRuntimeActivator` serializes reloads, aborts the previous runtime and awaits its completion before starting the next runtime. Invalid, absent and unconfirmed configurations have different behavior and do not constitute a successful replacement.

## Source lifetime evidence

- `packages/connector/src/runtime/configuration-activation.ts` creates a new controller for each accepted runtime and waits in `halt()` before starting its replacement.
- `packages/connector/src/runtime/agent.ts` constructs assignment refs, the farm snapshot source and detail sources within that runtime. Collection callbacks capture those runtime-local objects. Its finalizer aborts the controller and closes the snapshot source before runtime completion. An old callback cannot resolve a replacement runtime's source through these closures.
- `packages/connector/src/runtime/farm-snapshot-provider.ts` copies assignment refs through `snapshotAssignmentRefs`. Opening requires the exact assignment ID, agent ID and printer key set. The source retires invalidated epochs, ignores older or retired observations, and ignores observations after close. Closing clears observations and notifies subscribers of unavailability. A new source begins without printer evidence, even if its printer key matches the previous source.
- `packages/connector/src/webrtc/farm-status-sender.ts` checks its terminal state before accepting provider callbacks. Admission replacement closes the sender. Completion validates assignment refs against its admitted scope. Close aborts and releases its provider and client.
- `packages/connector/src/webrtc/readonly-peer.ts` closes the detail session with the peer. Its detail send callback checks the peer lifetime and application channel before sending.
- `packages/connector/src/runtime/printer-detail-session.ts` releases subscriptions and aborts pending query controllers on close. A query that resolves afterward cannot emit its reply. The vendor detail registry belongs to one runtime; it does not transfer cached frames into the next runtime. The generic detail session relies on source unsubscribe behavior for stream callbacks. The inspected Moonraker stream removes listeners and aborts its connection when the final listener leaves.

Missing farm evidence produces no complete snapshot. Expired sole-printer evidence withdraws the provider. For supported read-only vendors in a mixed snapshot with remaining current evidence, an expired member becomes `unknown` without readings or controls. The source does not label an entirely stale farm as a fresh successful snapshot. Provider withdrawal closes the sender; this review does not claim that closing a transport actively erases every browser display cache.

## Executed verification

Navigation first attempted:

```sh
~/.local/bin/gortex query symbol createCurrentFarmSnapshotProvider --index primary --limit 5 --format json
```

Gortex returned an unresolved worktree-view error. Bounded `rg -n`, `rg --files` and `sed -n` reads inspected the files above and `packages/farm-protocol/src/printer-detail-stream.ts`, `packages/connector/src/moonraker/detail-stream.ts` and the existing farm snapshot unit fixtures. No index or daemon configuration changed.

A temporary JavaScript probe imported the actual exported `createFarmSnapshotSource`, `createVendorDetailSources` and `createPrinterDetailSession` functions. It used generated assignment IDs, a fake monotonic clock, captured timeout callbacks and an in-memory deferred query transport. It created no peer, socket, service or hardware connection.

```sh
node "$ORQ_TMP/assignment-probe.mjs"
node --import "$ORQ_TMP/resolver.mjs" "$ORQ_TMP/assignment-probe.mjs"
```

The first command could not resolve the workspace package because the checkout had no dependencies installed. The second used a temporary import resolver with this checkout's farm-protocol source and the existing dependency installation. It required no install or repository dependency changes. During probe development, callbacks initially returned counter values instead of the required `undefined`; correcting the probe resolved that contract rejection. An initial assertion expected an unknown row for an entirely expired farm. Inspection showed the documented unavailable result, and the corrected probe asserted withdrawal rather than a new publication.

The final probe exited 0 and reported:

```text
PASS sole read-only observation expiry withdraws the provider without a new success
PASS snapshot scope replacement, close, missing evidence, retired epoch, expiry
PASS detail unsubscribe and delayed query completion after close
```

Assertions covered exact-scope mismatch, same-key replacement beginning without evidence, observations ignored after old-source close, retired epochs unable to revive a provider, no fresh publication after expiry, vendor listener removal and a deferred query resolving after its controller was aborted. Runtime activation sequencing and peer/sender wiring were inspected rather than exercised with native RTC. The probe did not simulate an in-place mutation of assignment refs inside a live detail registry, because that is not the inspected replacement mechanism.

## Limits and cleanup

No implementation or test files changed. No whole-suite tests or lint/typecheck/build gates were rerun for this documentation review. Browser, integration, database, security, native RTC, simulator and final acceptance checks remain deferred under the project rules. The separately fixed Kobra setup/read revocation path was not repeated.

The working tree was initially clean. Disk, Git and worktree baselines and a resource ledger were recorded outside the repository. Only the report and task-local probe files were created. Temporary probe/resolver/result files were removed after verification; the local baseline and cleanup ledger remain for coordination. No services, containers, images, volumes, networks or worktrees were created or removed. Existing dependencies and other worktrees were preserved.
