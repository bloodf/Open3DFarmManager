# Organizer source authority review

## Decision and pinned source

The byte-ownership implementation meets the reviewed server-boundary contract. Resource cleanup has one confirmed failure described below. Accept the source authority design for facade composition, but keep cleanup acceptance open until that failure has a bounded recovery path. This review does not accept the separately owned preview facade.

Reviewed checkout HEAD `2dcab5bc6b470bf4ca4c39e32e20d7e1965dcce8`. The integrated `apps/farm/server/utils/library/organizer-source.ts` has Git blob `281bab2cfd07b44731bffcd31c912d779c10d0ab`, identical to the file at commit `7908415e3911218bae4bdbfb92a889c83ffc40cd`. Its last change in checkout history is `0aed0820525e84861ef2cda99c07672d87099155`. The review also checks [the source-verification contract](organizer-source-verification.md). Product code remained read-only.

A digest and registered token prove byte identity inside the trusted server process, configured storage, and platform file-isolation boundary. They do not prove authorization, printable geometry, ZIP validity, derivation correctness, or successful save. Same-process arbitrary mutation and administrator access are outside this contract. Route binding, admission, and request lifetime remain composition obligations.

## Confirmed finding: disposal forgets failed cleanup

**P2, resource retention.** In `organizer-source.ts:465`, disposal closes authority immediately, awaits serialized I/O, closes the handle, clears `state.paths`, and calls `removeOwnedPaths`. That helper reports failure as `false`, but disposal ignores the result. The cached disposal promise makes every subsequent disposal return without another removal attempt. The constructor's failure cleanup at line 298 also ignores removal failure and has no retained token through which to retry.

A bounded real-file probe made snapshot `unlink` return `EBUSY` during constructor pathname removal and disposal. Construction still issued a valid token, as permitted when the platform cannot unlink an open file. Disposal resolved while the snapshot and private directory remained. After the injected failure cleared, repeated disposal still left the file present. The probe then removed its own file and directory with the original filesystem functions. This finding does not demonstrate substituted bytes or escaped authority. Repeated cleanup failures can retain private disk resources beyond request disposal.

Narrow acceptance: preserve failed cleanup ownership until removal succeeds, or transfer it to a bounded server-owned cleanup mechanism with observable failure. Keep token closure immediate and disposal idempotent. Demonstrate with one tiny snapshot that transient unlink failure followed by recovery leaves neither snapshot nor directory. Cover constructor refusal cleanup through the same mechanism. Never broaden deletion beyond the recorded file and empty directory, reopen the original, or add an automatic command/save retry.

## Authority and I/O assessment

| Concern | Evidence and result |
| --- | --- |
| Exclusive private ownership | Source at lines 237–241 uses `mkdtemp`, exclusive `wx`, and mode `0600`. The real-file probe observed directory `0700` and file `0600` on this platform. Writer sync and closure precede read-only snapshot opening. Device, inode, and size checks precede token registration. The original blob pathname is never reopened by later operations. |
| Copy and hash ordering | `copyAndHash` copies each stream chunk into its own 64 KiB scratch buffer, completes `writeAll`, checks cancellation, then hashes that same private slice. No caller-owned buffer or hasher enters the registry. The probe forced writes of at most two bytes and mutated input memory after issuance. Reads still returned the literal original bytes. |
| Exact byte identity | Prechecks require live server 3MF metadata, lowercase SHA equality, positive safe size, and a lower-only 512 MiB ceiling. Actual chunk sizes are counted before writing. EOF, exact total size, and the computed SHA must match before issuance. Tiny probes refused truncated input, extra bytes, declared-size disagreement, oversized chunks, and an increased limit. Zero-progress writes refused with `storage-unavailable`. |
| Runtime membership | The frozen empty token has a null prototype and enters a module-private WeakMap. `stateOf` checks membership rather than a TypeScript cast or public shape. A fabricated object refused in the probe. There is no exported registration function, handle, snapshot pathname, token deserializer, or injected hash implementation. These export and membership conclusions also follow from source inspection. |
| Ranges and rehash | Range reads validate safe integral bounds and the 4 MiB allocation ceiling, check snapshot size, loop over short reads, and return fresh arrays. Two-byte reads completed correctly, an excessive range refused, and changing returned bytes did not affect later reads. Full rehash checks size before and after bounded reads. A probe changed its own retained snapshot to different bytes of equal length. Rehash refused `source-changed`, and later reads refused the invalid token. |
| Abort and serialization | The owned input stream is destroyed on abort and in `finally`. Partial resources close on normal error paths. Pre-abort, active-stream abort, stream error, and successful disposal left no snapshot in the probe. Disposing before a queued read began made that read refuse `cancelled`. Repeated disposal returned the same promise and closed facts refused. Source inspection shows active I/O settles through `state.tail` before handle closure. |

## Evidence limits and composition obligations

The probes imported the actual TypeScript module through Node 24.22.2, used tiny fake storage streams and real task-owned snapshot files, and wrapped filesystem operations only to force partial writes, short reads, zero write progress, and transient unlink failure. The final run passed all assertions and explicitly confirmed the cleanup finding. The probe restored filesystem functions and removed all owned snapshot files and directories in `finally`.

Source-only evidence covers exclusive-create collision handling, device/inode mismatch refusal, every exported operation's membership guard, and active-read settlement before disposal closes its handle. The probes did not emulate every filesystem exception, zero-progress snapshot read, operating system, or maximum-size input. The observed permission modes apply to this platform. Rehash detects damage but cannot make arbitrary concurrent writes safe.

Cancellation cannot interrupt an unresolved configured `blobs.read` promise before that API returns its stream. Likewise, file I/O already in flight must settle before the next cancellation check. The constructor checks cancellation before issuing authority. Trusted storage composition must bound pending work and concurrency. This is a liveness limitation, not evidence that an aborted prefix can acquire authority.

The facade must retain this same token through planning and any lazy output/check lifetime, dispose in `finally`, and perform the contract's full rehashes before output and successful checking. A range read checks size and ownership, not the full digest on every call. Nothing here grants permission to replace the snapshot with `bufferSource`, reopen storage per range, accept client-provided source objects, or treat a token as save authorization.

## Validation and cleanup

Ran only the bounded probe described above and the documentation acceptance command `git diff --check && test -s docs/architecture/organizer-source-authority-review.md`. No unit file changed and no unchanged unit suite ran. Lint, typecheck, and build remain with the gate owner. Browser, database, security integration, Go/RTSP, and final acceptance checks remain deferred under repository policy. No formatter executable was present in this checkout, and no dependency was installed for this review.

Gortex symbol navigation failed because this linked worktree had no bound view. Bounded file reads and text searches supplied the evidence. No index, daemon, hook, or machine configuration changed.

The baseline recorded clean Git status, existing worktrees, and approximately 192 GiB available disk outside the repository. No service, container, simulator, worktree, or production resource was created. All probe snapshots and handles were cleaned. A bounded external evidence directory retains the probe, its final log, baseline, and cleanup audit for the unresolved finding. Its location is reported in the task handoff, not committed here.
