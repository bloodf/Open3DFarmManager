# Original journal and writer registry cross-family review

Verdict: **bounded PASS for the original guarded journal and writer-registry source diffs only, with five non-blocking findings.** No reviewed path physically closes the SQLite handle before retained work and every writer close settle, and every revoke, close or transaction error fails closed while retaining ownership and the EXCLUSIVE lock. This is a source-only review. It does **not** certify mounts, the SQLite platform build, filesystem locking or hardware, does **not** replace the pending failed broad periodic review, and does **not** change author-family evidence. No source, test or assertion was modified and no test was run.

## Scope and reviewed revisions

| Item                        | Value                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------- |
| Original writer registry    | `ea515dd5420df20e53b93d91f59cd1587db48ad5` (`attempt-writer-registry.ts`)                   |
| Original guarded journal    | `d49f17c4ccdc301ca855c7c296d62ff0782a04fa` (`journal-lifetime.ts`, `command-journal.ts`)    |
| Inspected HEAD              | `b6aa09f8d2104f0f7280940136d965aefaeca68a`                                                  |
| Excluded                    | `ce0fd8c2` per-attempt completion (`completeAttempt`, `waitForDrain`), reviewed elsewhere   |
| Literal tests read, not run | `tests/node/guarded-journal-lifetime.test.ts`, `tests/unit/attempt-writer-registry.test.ts` |

Line numbers below refer to the files as of `d49f17c4`.

## Findings

All findings are below high. None allows a premature physical close or a lock release.

### F1 — Legacy startup close failure now tombstones the inode (legacy isolation)

`command-journal.ts:990-993` applies to non-guarded `openCommandJournal` too. Before the diff, a startup failure followed by a throwing `database.close()` propagated the close error. Now the close error is swallowed, the original error is thrown, and the inode is recorded in `failedStartupCloses`, so `:692` refuses every later legacy or guarded open of that inode for the process lifetime. Safer, but not exact original legacy behaviour.

### F2 — Legacy states are strongly retained (legacy isolation)

`openInodes` (`:312`, `:986`) registers every legacy state unconditionally. A legacy handle dropped without `closeCommandJournal` can no longer be garbage-collected and closed; its connection persists until process exit and blocks guarded opens of that inode. The only runtime caller, `runtime/pause-control.ts:331`, closes at `:632` and `:788`, so there is no current impact.

### F3 — `poison()` can throw synchronously

`journal-lifetime.ts:83-87` calls `revokeAndDrain()`, whose first `registry.inspect` loop throws `handoff stack active` synchronously inside a send stack. The `.catch(() => {})` only handles rejections, so the throw escapes: the lifetime is left `poisoned` and sealed with no drain scheduled, the throw escapes `stateOf()` (`command-journal.ts:545`, called outside `try` in callers such as `claimRow` at `:1115`), and it replaces the original error in `transaction` (`:620`). Fails closed — the owner can still call `revokeAndDrain` later — and needs a journal call from inside `finalSend`, which the contract forbids but nothing enforces.

### F4 — Lifetime task tracking is registered after `start()` runs

The registry increments `pending` before `start()` (`attempt-writer-registry.ts:100`), but `journal-lifetime.ts:50-51` adds the task to `tasks` only after `registry.retain` returns. If `start()` synchronously calls `revokeAndDrain()`, the drain snapshot omits that task. The quiescence check at `journal-lifetime.ts:114-116` still prevents close, so the lifetime poisons instead of draining. Liveness only, not safety.

### F5 — Writer identity uniqueness is per lifetime only

Each lifetime constructs its own registry (`journal-lifetime.ts:16`), so the same `{journal, epoch, attempt, printer}` identity can be registered again after drain and reopen, and `identity.journal` is never bound to the owning journal. Informational while the registry is inactive.

## Bounded PASS items

- **Opaque handles and one-use permits.** Handles and permits are frozen objects valid only through private `WeakMap` membership, so forged look-alikes are refused. One permit per writer; it is deleted before `finalSend` (registry `:123-144`). A mismatched permit is refused, and the lifetime then poisons the journal.
- **Retention before execution (registry).** `pending++` precedes `start()`; synchronous or asynchronous failure poisons the writer; `quiescent` requires `revoking`, `pending === 0` and a settled close (registry `:52-63`).
- **Revoke and close error poison.** Every writer is sealed before any cancel hook runs, because hooks are deferred to a microtask (`journal-lifetime.ts:97-111`). A throwing cancel poisons and close still runs; a rejected close poisons the writer. Physical close runs only after `Promise.all`, all writers quiescent and no poison (`:112-123`), never on a deadline. A failing SQLite close keeps inode ownership and the connection.
- **SQL handle lifetime and EXCLUSIVE mode.** `PRAGMA locking_mode=EXCLUSIVE` precedes any prepare, followed by exact SQLite version and source-id checks and `BEGIN EXCLUSIVE; COMMIT` (`command-journal.ts:703-718`). Ownership checks and registration are synchronous around `new DatabaseSync`. Guarded transactions re-validate storage inside `try` and roll back on error; domain outcomes are returned, not thrown, so ordinary rejections do not poison.
- **Independent same-inode descriptors.** Guarded validation uses only `lstat`, `realpath` and `statfs`; the sole `openSync`/`closeSync` runs only when the file is absent. Symlink, hard-link and bind-mount aliases are refused by inode before SQLite opens, in both guarded and legacy directions.
- **Legacy isolation.** Apart from F1 and F2, legacy `transaction`, `stateOf` and close paths are behaviourally unchanged.

## Test coverage gaps

The literal guarded test file covers the EXCLUSIVE contender, the close barrier, aliases, a stalled close, an injected close failure, transaction errors and a failed child. No literal assertion covers F1, F3, F4 or F5.
