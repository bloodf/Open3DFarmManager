# Recovery journal writer ownership

Status: qualification only. No recovery release is enabled. The owner-approved narrow mapping remains approved: fresh existing `start_library_print` authority for exact historical self-read, and fresh owner/admin `clear_hold` authority for exact inspection. No new approval is needed for that mapping.

## Decision

The existing writer epoch and SQLite transactions do not prove absence of a writer. The smallest available dependency-free candidate for lifetime exclusion is the existing `node:sqlite` `DatabaseSync` connection with `PRAGMA locking_mode=EXCLUSIVE`, acquired by an actual database transaction and retained across commits until close. This is materially different from holding a short `BEGIN IMMEDIATE` transaction. It needs no new package or separate lock file. It does not yet satisfy the whole writer-lifetime proof.

Do not enable abandoned-attempt recovery from lock acquisition alone. The candidate excludes another open SQLite connection in the measured cases, including an older NORMAL connection. It cannot exclude a callback in a process that already closed its database. The current exported close function does not itself drain or revoke physical handoff work. Storage error behavior and supported platform coverage also remain unproved. These are technical blockers, not authorization questions.

A restricted set of newly qualified original attempts can eventually be released while abandoned or unproved attempts remain unavailable. Each selected attempt needs immutable original browser/context provenance and a durable completion record written by its own original writer only after its entire send chain has drained. That record must be inseparable from the exact row, epoch and terminal completion. Inspection must also exclude active, revoking or poisoned handles for that attempt and retain the writer ownership guard through its transaction. Other unknown attempts remain held. This is a conditional implementation contract, not evidence that any existing row qualifies. Current storage has no such completion/provenance records.

## Source evidence

Inspected the committed fence at `3862233ee2cce37f1ea02f6969b0ed6b3e0a0c5d`, using `git show 3862233:docs/architecture/replay-recovery-writer-fence.md`. That object is available locally even though its document is absent from this checkout. Its executable evidence gate checks only whitespace/document presence. This qualification does not replace its provenance, authority, exact-release or no-retry requirements.

| Source                                                                                                             | Observed behavior                                                                                                                                                              | Ownership consequence                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/connector/src/control/command-journal.ts`, `openCommandJournal`                                          | Creates the file with `wx`, opens `DatabaseSync`, enables WAL/FULL, uses `BEGIN IMMEDIATE`, assigns a random writer ID, and converts other epochs' unfinished rows to unknown. | File creation protects initialization only. Another NORMAL connection can coexist after commit. Startup's unknown conversion is not proof of death or drain.  |
| Same file, `receiptOf`, `markWriteStarted`, `closeCommandJournal`                                                  | WeakMaps bind opaque claims to one state. Mark/finish have writer predicates. Close marks the state closed and closes SQLite.                                                  | A new handle cannot reconstruct a claim. This does not revoke a boolean send permission already returned to a driver. Closing SQLite is not a driver barrier. |
| `packages/connector/src/control/pause-dispatcher.ts`, `beforeSend` and dispatch cleanup                            | Marks before final checks, returns a one-use guard result, then cleanup seals the boundary and awaits `driver.closeAttempt`. Failed close deliberately never settles.          | The public unknown result can precede cleanup. A journal outcome or timestamp cannot stand in for the retained internal work.                                 |
| `packages/connector/src/runtime/pause-control.ts`, shutdown                                                        | Closes relay, awaits relay settlement and API work, then closes journal.                                                                                                       | This path preserves storage during drain. Every alternate close/error/reopen path must enforce the same rule structurally.                                    |
| `packages/connector/src/runtime/library-print-start.ts`, wrapped `beforeSend`                                      | Calls `config.remember` after the dispatcher guard returns true.                                                                                                               | Synchronous reentrancy can occur before native send. A recovery operation must not certify quiescence from inside that callback.                              |
| `packages/connector/src/moonraker/pause-driver.ts`, request send; `runtime/pause-driver-router.ts`, `closeAttempt` | Native `socket.send` follows the supplied guard. Router awaits driver close before detach/delete.                                                                              | The wrapper's callback is part of the actual boundary. Every supported adapter and retained upload/start/child task needs its own drain proof.                |

Gortex navigation was attempted with `gortex query symbol openCommandJournal --index primary --limit 5 --format json`; it returned `Error: search_symbols: context deadline exceeded`. No indexing or daemon configuration was changed. Bounded `rg -n`, `sed -n` and `git show` supplied the source trace. The literal `primary` index selector was not resolved to a verified graph, so this establishes a navigation gap rather than index freshness.

## Necessary lifetime rules

Acquire exclusion before migration, abandonment updates, claim admission or creation of a handoff-capable task. SQLite must open a connection to acquire its own locks; opening that connection is not permission to migrate or dispatch. Set EXCLUSIVE before first WAL access, perform a real bounded acquisition transaction, and fail closed on contention. A pragma response reporting `exclusive` alone is insufficient. Never downgrade to NORMAL or temporarily close/reopen to allow another owner. Use the same guarded connection for journal transactions. No connection pool or unguarded alternative writer is permitted.

Bind the guard to the canonical, private journal storage identity. A per-process registry must reject reopening that identity and retain a tombstone while any associated writer is active, revoking or poisoned. It must cover browser and API paths. Path strings alone are insufficient under aliases; qualify canonicalization and reject unsupported symlink/hardlink/storage replacement cases. No actor may unlink or replace the database under a live owner. Network filesystems and shared storage across hosts are outside this proposed local-storage contract.

Register an opaque original-attempt handle before claim and asynchronous preparation. Retain it through upload, execute, observation, cancellation, driver close and all child work. Seal permission before requesting cancellation. A public reply, abort request, slot release, timeout, row status, PID or epoch change never creates completion evidence. Failed close stays blocked indefinitely; do not force-close active storage to acquire ownership elsewhere.

The final native handoff must consume a one-use live permit with no external callback or await between validation and send. Move `remember` outside that interval or revalidate after it. Keep a synchronous send-stack/reentrancy guard until the stack unwinds. Reentrant inspection, close or reopen must refuse while that stack can still send. A completion record written before that point is unsound even if the database commits synchronously.

A receipt is durable evidence of exact completion/inspection, not a writable command claim or a new permission. Invalidate executable claim/permit state on sealing; never reconstruct it from stored rows or receipt reads. Persist completion only after drain, with exact provenance, in the completion transaction. Persist the inspection receipt and exact hold marker atomically. On uncertain commit acknowledgment, retain the browser hold and read the same receipt under fresh matching authority. Retain unresolved rows and their required receipts together; expiration or missing evidence means unavailable. Never turn absence into success.

## Other owners, crash and old-process handoff

The probe below shows a second NORMAL writer can transact while an older NORMAL process remains open. Existing startup updates can therefore label live work unknown. It also shows EXCLUSIVE acquisition fails while that older connection remains open, but succeeds once it closes even while its process remains alive. The latter is a concrete limit on treating database exclusion as writer exclusion.

For participating new writers, forbid connection close until every associated task and send stack drains. A same-process registry must survive handle closure until that condition is true. For an older process without this contract, a newly acquired SQLite lock cannot establish whether it closed early and retained work. Neither observing a PID nor waiting a timeout repairs that missing provenance. A suspended writer must continue excluding successors, not lose ownership through a lease.

Process termination releases the tested SQLite lock. It destroys that process's callbacks but cannot undo bytes already handed to a transport or delayed effects at a printer. A crash also loses in-memory completion evidence. Accordingly, a crash-unfinished attempt stays unknown and unreleasable in the restricted path. Future abandoned recovery needs verified takeover provenance and complete lifetime participation, including rollout compatibility with older versions. Do not backfill a normal completion record on startup.

Other open writers cannot simply be ignored because they target another row. They can mutate shared admission/hold state and can own work on the same printer. Qualified inspection must run under the guarded synchronous coordinator and only release one exact attempt's recovery hold. Another attempt's uncertainty, collection hold, restart rule or safety hold still blocks admission. Already handed-off work remains unknown even after quiescence. No receipt permits retry or another handoff.

## Available capabilities and limits

The runtime measured here is Node `v24.22.2`, Linux x64, SQLite `3.53.4`. The manifest allows Node `^22.22.3 || >=24.22.2 <25`; the Node 22 branch was not executed. The journal already imports `node:sqlite`. No `fs-ext`, `proper-lockfile` or dedicated flock package was found in the lockfile. The `better-sqlite3` entries are optional peer metadata, not a Connector dependency or an available locking API. Node `fs.flockSync` measured `undefined`.

SQLite EXCLUSIVE locking uses SQLite's platform VFS locking and avoids a new native addon. Node is MIT-licensed with bundled third-party notices; SQLite is public domain. Using the already required runtime introduces no npm dependency or addon ABI/build step. Preserve Node distribution notices, repository AGPL-3.0-or-later and the previous MIT notice. The Connector build already targets Node with the journal's built-in import; do not bundle an invented flock binding or substitute an optional peer package. No packaging build was run here.

SQLite documents EXCLUSIVE WAL operation and has Unix/Windows VFS implementations, but this probe qualifies only the measured Linux runtime and local filesystem behavior. macOS, Windows, Node 22, alternate filesystems, inherited descriptors, worker-thread/process lifecycle and packaging remain untested. The use of SIGKILL in the disposable probe is Linux-specific. No cross-platform writer-safety claim follows from it.

Before selecting this candidate as the production lifetime guard, prove that every SQLite error path retains exclusion until all physical work drains. In particular, qualify automatic rollback, I/O failure, failed commit, database-close failure and exceptional startup cleanup. A database transaction failure must not silently release ownership while callbacks survive. No fault-injection result for those cases exists here. If SQLite cannot retain that lifetime guarantee, the project needs a separate OS lifetime-lock binding. No suitable installed cross-platform binding has been established; selecting one would require a separately authorized dependency/package review. Atomic creation, stale-file deletion and timeout-based lock packages are not replacements.

Documentation references for follow-up are SQLite's `PRAGMA locking_mode`, WAL's exclusive-locking section, Node's `node:sqlite`, and the runtime's bundled license notices. Online retrieval failed with `network error: error decoding response body`; no unverified online text is treated as an executed platform proof.

## Disposable probe evidence

The following command was run after recording clean Git status, existing worktrees and disk availability outside the repository. Every shell exported `T3CODE_HOME`, and `ORQ_TMP`, `TMPDIR`, `TMP`, `TEMP` pointed at the assigned task directory. No project database, transport, service or physical command was used.

```sh
node "$ORQ_TMP/probe.cjs" > "$ORQ_TMP/probe-results.txt" 2>&1
```

Final literal result, exit status 0:

```text
{"node":"v24.22.2","platform":"linux","arch":"x64","sqlite":"3.53.4","flock":"undefined"}
same-process second handle after commit: database is locked
owner subsequent transaction: committed
same-process after close: acquired
EXCLUSIVE other process still alive after commit: database is locked
EXCLUSIVE after process exit: acquired
NORMAL second NORMAL writer after commit: acquired
NORMAL other process still alive after commit: database is locked
NORMAL closed database but process still alive: acquired
NORMAL after process exit: acquired
```

The probe source below is included so the result does not depend on a retained private evidence path. It opens only `ownership-probe.sqlite` under `ORQ_TMP`. Children exchange IPC messages, perform SQLite operations, and exit. There are no socket sends. Each failed open explicitly closes its connection; otherwise a leaked connection would contaminate later observations.

```js
const { DatabaseSync } = require('node:sqlite')
const { fork } = require('node:child_process')
const { once } = require('node:events')
const { join } = require('node:path')
const fs = require('node:fs')
const root = process.env.ORQ_TMP
const file = join(root, 'ownership-probe.sqlite')
function open(mode) {
  const db = new DatabaseSync(file, { timeout: 0 })
  try {
    db.exec(
      `PRAGMA locking_mode=${mode}; PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS probe(n); COMMIT`,
    )
  } catch (e) {
    db.close()
    throw e
  }
  return db
}
function contender(label, mode = 'EXCLUSIVE') {
  let db
  try {
    db = open(mode)
    console.log(label + ': acquired')
  } catch (e) {
    console.log(label + ': ' + e.message)
  } finally {
    db?.close()
  }
}
if (process.argv[2]) {
  const db = open(process.argv[2])
  process.send('ready')
  process.on('message', () => {
    db.close()
    process.send('closed-but-process-live')
  })
} else
  (async () => {
    console.log(
      JSON.stringify({
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        sqlite: process.versions.sqlite,
        flock: typeof fs.flockSync,
      }),
    )
    let db = open('EXCLUSIVE')
    contender('same-process second handle after commit')
    db.exec('BEGIN IMMEDIATE; INSERT INTO probe VALUES(1); COMMIT')
    console.log('owner subsequent transaction: committed')
    db.close()
    contender('same-process after close')
    for (const mode of ['EXCLUSIVE', 'NORMAL']) {
      const child = fork(__filename, [mode], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
      await once(child, 'message')
      if (mode === 'NORMAL')
        contender('NORMAL second NORMAL writer after commit', 'NORMAL')
      contender(mode + ' other process still alive after commit')
      if (mode === 'NORMAL') {
        const closed = once(child, 'message')
        child.send('close')
        await closed
        contender('NORMAL closed database but process still alive')
      }
      const exited = once(child, 'exit')
      child.kill('SIGKILL')
      await exited
      contender(mode + ' after process exit')
    }
    for (const suffix of ['', '-wal', '-shm'])
      fs.rmSync(file + suffix, { force: true })
  })().catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
```

## Bounded implementation ownership and gates

These are follow-up units, not permission to activate recovery in this documentation task.

| Unit                        | Owned implementation and exact tests                                                                                                                                                                                   | Acceptance                                                                                                                                                                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lifetime owner              | New `packages/connector/src/control/command-writer-fence.ts`; `command-journal.ts`; `runtime/pause-control.ts`. New `tests/node/command-writer-fence.test.ts`; changed `tests/node/command-journal.test.ts`.           | Same-process reopen refused through drain/poison; close/error cannot release ownership early; no migration or claim before actual acquisition; older-process and platform/error coverage explicitly qualified before abandoned recovery.                               |
| Original attempt completion | `pause-dispatcher.ts`; `runtime/library-print-start.ts`; `runtime/pause-driver-router.ts`; `moonraker/pause-driver.ts`. Changed `tests/node/pause-dispatcher.test.ts`; new `tests/node/replay-writer-handoff.test.ts`. | Deferred upload/send/close and reentrant remember yield zero later sends after completion; permit one-use; public unknown precedes drain; failed close never creates completion evidence. Fake transports only.                                                        |
| Restricted exact release    | `command-journal.ts`; new `packages/farm-protocol/src/replay-recovery.ts`. New `tests/node/replay-recovery-journal.test.ts`.                                                                                           | Only qualified original terminal unknown A can release; abandoned/unproved B remains unavailable and held. Preserve original rows, principal/context checks, idempotent exact receipt, transactional failure behavior and capacity retention. No driver call or retry. |

Do not schedule these units concurrently against shared files. The exact test paths name future changed tests, not commands run in this task. The approved fence retains ownership of fresh RTC authority and browser receipt application in subsequent units.

This document-only task has no meaningful changed unit test. Validation is the disposable probe above, formatting this exact document and `git diff --check`. Native publication owns separate lint, typecheck and build. No acceptance suite was run. Integration, database, security and e2e acceptance remain deferred under the project completion rule; these temporary capability probes do not waive those gates.

All probe children exited and the probe removed its own SQLite database/WAL/SHM files. Only bounded source/results and baseline/resource evidence remain outside the repository for the unresolved platform/error/old-writer qualification. No dependency, lock file, production source, service or generated build output was created in the repository.
