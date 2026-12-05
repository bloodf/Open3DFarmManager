# SQLite exclusion under errors and close

Status: qualification only, 2026-12-05. No implementation or recovery activation.

The existing no-new-package candidate in [Recovery journal writer ownership](recovery-journal-owner-exclusion.md) retained EXCLUSIVE exclusion across the errors measured below. Explicit close released it while the owner process remained alive. This qualifies specific error paths on one runtime, not a general storage-failure lifetime guarantee. Original unknown attempts remain unrecoverable without their own real completion evidence.

## Exact source paths inspected

`packages/connector/src/control/command-journal.ts` currently opens a NORMAL WAL connection, not the EXCLUSIVE candidate. `transaction` at line 522 calls `privateStorage`, starts `BEGIN IMMEDIATE` before its try, commits inside it, and attempts rollback in finally on failure. Rollback failure is swallowed without manufacturing a receipt. A begin failure bypasses that finally. None of these paths closes the connection. These transaction semantics alone do not establish lifetime exclusion in the current implementation.

`openCommandJournal` opens SQLite at line 576, validates identity, enables WAL/FULL, migrates and updates previous writers' rows inside a transaction. Its inner catch attempts rollback; its outer catch at line 817 calls `database.close()` then rethrows. A close exception can replace the startup error. No handle is published until validation completes, but that must remain a structural prerequisite for admitting any child work. This probe's startup case reproduces the catch/close shape with a synthetic validation rejection; it does not run product migration or its database.

`closeCommandJournal` at line 1330 marks state closed before calling SQLite close. It has no drain barrier and cannot revoke an already returned send permission. If close throws, the state has already been marked closed; this task did not reproduce a native close failure. `packages/connector/src/runtime/pause-control.ts` lines 769–790 closes the relay, awaits relay settlement and API work, then closes the journal. A stalled drain deliberately retains the journal. That caller ordering is useful but does not constrain every exported close caller.

Navigation attempted `~/.local/bin/gortex query symbol JournalHandle --index primary --limit 5 --format json`. The daemon reported the worktree was not bound to a view. No indexing or settings changed. Bounded `rg -n` and `sed -n` reads supplied the source evidence; graph freshness is unqualified.

## Observations

Each case created a distinct disposable WAL database, set EXCLUSIVE before first WAL access, and completed a real transaction. Each contender was a separate Node process with a 25 ms SQLite timeout and a 2 second process timeout. It attempted a write transaction and table read. The parent synchronously waited and stayed alive. Contenders closed their connections and exited; a process timeout or nonzero exit would fail the probe. The complete run was repeated after adding the drain case; the recorded output below is the final run.

| Failure or boundary                                | Transaction after error   | Contender before explicit close           | After close, owner alive |
| -------------------------------------------------- | ------------------------- | ----------------------------------------- | ------------------------ |
| `INSERT OR ROLLBACK` duplicate, extended code 2067 | Automatically rolled back | Locked, including failed cleanup rollback | Acquired                 |
| Deferred foreign-key COMMIT, 787                   | Still active              | Locked, also after explicit rollback      | Acquired                 |
| Invalid SELECT column, 1                           | Inactive                  | Locked                                    | Acquired                 |
| Duplicate autocommit INSERT, 2067                  | Inactive                  | Locked                                    | Acquired                 |
| `max_page_count` write limit, 13                   | Automatically rolled back | Locked, including failed cleanup rollback | Acquired                 |
| Statement use after close                          | Closed                    | Already acquired                          | Acquired                 |
| Startup-style validation catch/close               | Closed                    | Already acquired                          | Acquired                 |

No observed SQL error released the acquired lock before explicit close. An attempted rollback with no transaction also left it held. A failed COMMIT here was a deferred constraint failure, not fsync failure or lock-contention failure. The read error occurred during SQL preparation, not a failed page read. `SQLITE_FULL` was induced with `max_page_count`; disk exhaustion, `SQLITE_IOERR`, corruption, VFS faults, permission loss, native close failure and power-loss behavior were not injected or qualified. No fault-injection facility or new package was added.

The drain case retained a registered, unresolved child-work promise after automatic rollback. Another process remained blocked both while work was pending and after it settled, until close. This demonstrates the minimal ordering with real SQLite locks and a synthetic drain promise. It does not prove cancellation or quiescence of any physical adapter. Closed-handle read and write attempts returned `ERR_INVALID_STATE`; they did not restore exclusion.

## Minimal guarded lifetime contract proposed

Expose an opaque `openGuardedJournal` result only after identity validation and actual EXCLUSIVE acquisition on its sole private connection. Keep raw SQLite and close inaccessible to callers. Before any migration, previous-writer update or work admission, reject unsupported runtime/platform/storage configurations and contention. No NORMAL fallback, close/reopen workaround, lock deletion, inferred expiry or automatic retry is permitted. Current measured support is Node v24.22.2, Linux x64, SQLite 3.53.4 on this local filesystem only. Other platforms, Node versions and filesystems must fail closed until independently qualified. Even this measured combination remains blocked for recovery activation by the unqualified I/O and close paths.

The guard owns states `opening`, `active`, `revoking`, `poisoned`, `closed` and every admitted task. Registration must happen before the task can reach its send boundary, including reentrant callbacks and descendants. A task lease remains registered until its complete driver/child chain drains. Revoke admission synchronously before waiting. Provide one idempotent `revokeAndDrain` operation that awaits all leases before close; never expose a synchronous caller-controlled close. A timeout reports a stalled drain and retains the connection and registry entry. A SQLite error poisons admission and initiates revocation; keep the handle through drain and never treat a successful rollback, `isOpen`, lock pragma or elapsed time as proof of retained ownership. Close failure leaves a poisoned retained owner record, preserves both errors, and prevents reopen or recovery certification.

Startup failure may close only before work admission, or after the same drain barrier if any work escaped. Successful close after drain is a lifecycle boundary, not a completion record. Durable original-attempt completion must still be recorded by the original writer after all its work drains, with the provenance and exact row/epoch conditions of the parent candidate. Failure to persist completion leaves the attempt unknown.

Bind a process-local ownership registry to canonical directory/file identity, not a pathname string. Reject symlinks in the storage path, nonregular files, hard-linked files and duplicate opens of the same device/inode, even under aliases. Record and recheck identity around acquisition and before sensitive operations. Realpath and stat checks alone have replacement races; a private trusted directory and a qualified way to prevent or detect replacement are prerequisites. A renamed/unlinked open file can retain locks on its old inode while a replacement pathname admits another owner. Hard links can also break WAL sidecar identity. Never interpret acquiring a lock at a replaced pathname as excluding the original writer. Windows identity, network filesystems, mount aliases and hostile path mutation remain unsupported. Do not claim JavaScript path checks alone eliminate those races.

The measured retained-lock cases support evaluating this API, but do not prove it can retain exclusion under every storage error. If a fault can release SQLite's lock while child work survives, a guarded API around this connection cannot repair that cross-process gap. Keep recovery disabled unless that guarantee is established or a separately reviewed lifetime mechanism exists. No lock library is selected or installed here.

## Literal probe and output

The shell exported `T3CODE_HOME=~/.local/share/t3-cortexos` and assigned `ORQ_TMP` to the external task directory before setting `TMPDIR`, `TMP` and `TEMP` to it. The portable command below assumes that assigned directory; no private operational path is committed. This is a bounded disposable process probe, not the held database/security integration acceptance suite.

```sh
export T3CODE_HOME=~/.local/share/t3-cortexos
export TMPDIR="$ORQ_TMP" TMP="$ORQ_TMP" TEMP="$ORQ_TMP"
cat > "$ORQ_TMP/probe.cjs" <<'JS'
const {DatabaseSync}=require('node:sqlite');
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const root=process.env.ORQ_TMP;
if(process.argv[2]==='contend') {
 let d;
 try {d=new DatabaseSync(process.argv[3],{timeout:25});d.exec('BEGIN IMMEDIATE');d.prepare('SELECT * FROM t').all();d.exec('ROLLBACK');console.log('acquired')} catch(e){console.log(`${e.code}/${e.errcode}: ${e.message}`)} finally{d?.close()}
 process.exit(0);
}
console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,sqlite:new DatabaseSync(':memory:').prepare('select sqlite_version() v').get().v}));
function contend(p){const c=spawnSync(process.execPath,[__filename,'contend',p],{encoding:'utf8',timeout:2000});if(c.error||c.status!==0)throw c.error||Error(c.stderr);return c.stdout.trim()}
for(const name of ['auto-rollback','commit-fk','read','write','full','closed','startup']) {
 const p=path.join(root,`${name}.sqlite`);let d=new DatabaseSync(p,{timeout:25});
 try{
 d.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE; CREATE TABLE t(x INTEGER UNIQUE); INSERT INTO t VALUES(1); CREATE TABLE parent(x PRIMARY KEY); CREATE TABLE child(x REFERENCES parent(x) DEFERRABLE INITIALLY DEFERRED); COMMIT');
 const prepared=d.prepare('SELECT * FROM t');
 console.log(`${name} before=${contend(p)}`);
 try{
 if(name==='auto-rollback')d.exec('BEGIN; INSERT OR ROLLBACK INTO t VALUES(1)');
 if(name==='commit-fk')d.exec('BEGIN; INSERT INTO child VALUES(99); COMMIT');
 if(name==='read')d.prepare('SELECT absent FROM t').all();
 if(name==='write')d.exec('INSERT INTO t VALUES(1)');
 if(name==='full'){const n=d.prepare('PRAGMA page_count').get().page_count;d.exec(`PRAGMA max_page_count=${n}; BEGIN; INSERT INTO t VALUES(randomblob(1048576))`)}
 if(name==='closed'){d.close();prepared.all()}
 if(name==='startup'){try{throw Error('synthetic startup validation rejection')}catch(e){d.close();throw e}}
 }catch(e){console.log(`${name} error=${e.code||'Error'}/${e.errcode??'-'}: ${e.message}`)}
 console.log(`${name} open=${d.isOpen} transaction=${d.isOpen?d.isTransaction:'closed'} after=${contend(p)} ownerAlive=true`);
 if(d.isOpen){try{d.exec('ROLLBACK')}catch(e){console.log(`${name} cleanupRollback=${e.message}`)}console.log(`${name} afterRollback=${contend(p)}`);d.close()}
 console.log(`${name} afterClose=${contend(p)} ownerAlive=true`);
 }finally{if(d.isOpen)d.close();for(const suffix of ['', '-wal','-shm','-journal'])fs.rmSync(p+suffix,{force:true})}
}
(async()=>{
 const p=path.join(root,'drain.sqlite');const d=new DatabaseSync(p,{timeout:25});
 try{
 d.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; CREATE TABLE t(x UNIQUE); INSERT INTO t VALUES(1); COMMIT');
 let finish;let drained=false;const child=new Promise(r=>{finish=r}).then(()=>{drained=true});
 try{d.exec('BEGIN; INSERT OR ROLLBACK INTO t VALUES(1)')}catch(e){console.log(`drain error=${e.errcode}`)}
 console.log(`drain pending=${!drained} contender=${contend(p)}`);
 finish();await child;
 console.log(`drain settled=${drained} beforeClose=${contend(p)}`);
 d.close();console.log(`drain afterClose=${contend(p)} ownerAlive=true`);
 for(const sql of ['SELECT * FROM t','INSERT INTO t VALUES(2)'])try{d.exec(sql)}catch(e){console.log(`closed exec=${e.code}: ${e.message}`)}
 }finally{if(d.isOpen)d.close();for(const suffix of ['', '-wal','-shm','-journal'])fs.rmSync(p+suffix,{force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
JS
node "$ORQ_TMP/probe.cjs" > "$ORQ_TMP/results.txt" 2> "$ORQ_TMP/stderr.txt"
```

```text
{"node":"v24.22.2","platform":"linux","arch":"x64","sqlite":"3.53.4"}
auto-rollback before=ERR_SQLITE_ERROR/5: database is locked
auto-rollback error=ERR_SQLITE_ERROR/2067: UNIQUE constraint failed: t.x
auto-rollback open=true transaction=false after=ERR_SQLITE_ERROR/5: database is locked ownerAlive=true
auto-rollback cleanupRollback=cannot rollback - no transaction is active
auto-rollback afterRollback=ERR_SQLITE_ERROR/5: database is locked
auto-rollback afterClose=acquired ownerAlive=true
commit-fk before=ERR_SQLITE_ERROR/5: database is locked
commit-fk error=ERR_SQLITE_ERROR/787: FOREIGN KEY constraint failed
commit-fk open=true transaction=true after=ERR_SQLITE_ERROR/5: database is locked ownerAlive=true
commit-fk afterRollback=ERR_SQLITE_ERROR/5: database is locked
commit-fk afterClose=acquired ownerAlive=true
read before=ERR_SQLITE_ERROR/5: database is locked
read error=ERR_SQLITE_ERROR/1: no such column: absent
read open=true transaction=false after=ERR_SQLITE_ERROR/5: database is locked ownerAlive=true
read cleanupRollback=cannot rollback - no transaction is active
read afterRollback=ERR_SQLITE_ERROR/5: database is locked
read afterClose=acquired ownerAlive=true
write before=ERR_SQLITE_ERROR/5: database is locked
write error=ERR_SQLITE_ERROR/2067: UNIQUE constraint failed: t.x
write open=true transaction=false after=ERR_SQLITE_ERROR/5: database is locked ownerAlive=true
write cleanupRollback=cannot rollback - no transaction is active
write afterRollback=ERR_SQLITE_ERROR/5: database is locked
write afterClose=acquired ownerAlive=true
full before=ERR_SQLITE_ERROR/5: database is locked
full error=ERR_SQLITE_ERROR/13: database or disk is full
full open=true transaction=false after=ERR_SQLITE_ERROR/5: database is locked ownerAlive=true
full cleanupRollback=cannot rollback - no transaction is active
full afterRollback=ERR_SQLITE_ERROR/5: database is locked
full afterClose=acquired ownerAlive=true
closed before=ERR_SQLITE_ERROR/5: database is locked
closed error=ERR_INVALID_STATE/-: statement has been finalized
closed open=false transaction=closed after=acquired ownerAlive=true
closed afterClose=acquired ownerAlive=true
startup before=ERR_SQLITE_ERROR/5: database is locked
startup error=Error/-: synthetic startup validation rejection
startup open=false transaction=closed after=acquired ownerAlive=true
startup afterClose=acquired ownerAlive=true
drain error=2067
drain pending=true contender=ERR_SQLITE_ERROR/5: database is locked
drain settled=true beforeClose=ERR_SQLITE_ERROR/5: database is locked
drain afterClose=acquired ownerAlive=true
closed exec=ERR_INVALID_STATE: database is not open
closed exec=ERR_INVALID_STATE: database is not open
```

The captured owner stderr file was empty; successful contender stderr was not retained. No child timeout or process error occurred. The probe creates no socket, service, hardware command or product database.

## Verification and resource accounting

The external ledger records the initial Git status, existing worktrees and disk baseline. No worktree, dependency, container, image, volume, network or service was created. Only the assigned task directory, probe source/logs and eight temporary database families were task-owned. Every database and WAL/SHM/journal sidecar was removed by the probe's finally blocks. All contender children exited and the owner process exited normally. The unresolved fault coverage is retained as bounded source/output/ledger evidence outside Git, with no database payload retained.

Only this document changes. Exact-file formatting and `git diff --check` are the document checks; no applicable unit test file changed. Lint, typecheck and build belong to the native publication gate and were not run here. Integration, database, security, browser and e2e acceptance remain deferred under the project completion rule. No product behavior or authorization changed.
