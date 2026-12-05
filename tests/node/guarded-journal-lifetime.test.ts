import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { test } from 'node:test'
import { mkdtempSync, rmSync, linkSync, unlinkSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  openGuardedJournal,
  openCommandJournal,
  closeCommandJournal,
  claimCommand,
  readCommandOutcome,
} from '../../packages/connector/src/control/command-journal.ts'

function contender(directory: string): string {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1], { timeout: 30 });
    try { db.exec('BEGIN IMMEDIATE; ROLLBACK'); process.stdout.write('acquired'); }
    catch { process.stdout.write('blocked'); }
    finally { db.close(); }
  `,
      join(directory, 'pause-commands.sqlite'),
    ],
    { timeout: 3000, encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'guarded-journal-'))
  return { directory, clock: () => 1000 }
}
const identity = {
  journal: 'journal',
  epoch: 'epoch',
  attempt: 'attempt',
  printer: 'printer',
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('guard retains EXCLUSIVE through children, close barrier and synchronous send stack', async () => {
  const input = fixture()
  try {
    const guard = openGuardedJournal(input)
    assert.equal(contender(input.directory), 'blocked')
    assert.throws(() => openCommandJournal(input), /already owned/)
    assert.throws(() => openGuardedJournal(input), /already owned/)
    assert.throws(() => closeCommandJournal(guard.journal), /revoke and drain/)
    const child = deferred()
    const driver = deferred()
    const writer = guard.register(identity, {
      cancel() {},
      close: () => driver.promise,
    })
    const task = guard.retain(writer, () => child.promise)
    const permit = guard.issuePermit(writer)
    guard.handoff(writer, permit, () => {
      assert.throws(() => guard.revokeAndDrain(), /stack active/)
      assert.throws(() => guard.inspect(), /stack active/)
      return undefined
    })
    const drain = guard.revokeAndDrain()
    assert.equal(guard.revokeAndDrain(), drain)
    assert.throws(() => guard.retain(writer, async () => {}), /sealed/)
    driver.resolve()
    await Promise.resolve()
    assert.equal(contender(input.directory), 'blocked')
    child.resolve()
    await task
    await drain
    assert.equal(guard.inspect().state, 'closed')
    assert.equal(contender(input.directory), 'acquired')
    const legacy = openCommandJournal(input)
    closeCommandJournal(legacy)
  } finally {
    rmSync(input.directory, { recursive: true, force: true })
  }
})

test('legacy owner blocks guard before migration; aliases do not release protected locks', async () => {
  const input = fixture()
  try {
    const legacy = openCommandJournal(input)
    assert.throws(() => openGuardedJournal(input), /already owned/)
    closeCommandJournal(legacy)
    const guard = openGuardedJournal(input)
    const alias = input.directory + '-alias'
    symlinkSync(input.directory, alias)
    try {
      assert.throws(() => openCommandJournal({ ...input, directory: alias }))
    } finally {
      unlinkSync(alias)
    }
    const path = join(input.directory, 'pause-commands.sqlite')
    linkSync(path, path + '.alias')
    try {
      assert.throws(() => openCommandJournal(input), /already owned/)
    } finally {
      unlinkSync(path + '.alias')
    }
    assert.equal(contender(input.directory), 'blocked')
    await guard.revokeAndDrain()
  } finally {
    rmSync(input.directory, { recursive: true, force: true })
  }
})

test('stalled driver close retains ownership without a timeout unlock', async () => {
  const input = fixture()
  const guard = openGuardedJournal(input)
  const close = deferred()
  guard.register(identity, { cancel() {}, close: () => close.promise })
  const drain = guard.revokeAndDrain()
  assert.equal(guard.inspect().state, 'revoking')
  assert.equal(
    await Promise.race([
      drain.then(() => 'closed'),
      Promise.resolve('deadline'),
    ]),
    'deadline',
  )
  assert.equal(contender(input.directory), 'blocked')
  assert.throws(() => closeCommandJournal(guard.journal), /revoke and drain/)
  close.resolve()
  await drain
  rmSync(input.directory, { recursive: true, force: true })
})

test('SQLite close failure retains a poisoned tombstone and connection', async () => {
  const input = fixture()
  const guard = openGuardedJournal(input)
  const original = DatabaseSync.prototype.close
  DatabaseSync.prototype.close = function () {
    throw new Error('injected close failure')
  }
  try {
    await assert.rejects(guard.revokeAndDrain(), /injected close failure/)
  } finally {
    DatabaseSync.prototype.close = original
  }
  assert.equal(guard.inspect().state, 'poisoned')
  assert.equal(contender(input.directory), 'blocked')
  assert.throws(() => openCommandJournal(input), /already owned/)
  await assert.rejects(guard.revokeAndDrain(), /injected close failure/)
  // Deliberately retained until process exit; never unlink protected storage.
})

test('contended startup performs no journal reads, migrations or prior-writer updates', async () => {
  const input = fixture()
  const legacy = openCommandJournal(input)
  closeCommandJournal(legacy)
  const holder = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    process.send('locked');
    process.on('message', () => { db.exec('ROLLBACK'); db.close(); process.exit(0); });
  `,
      join(input.directory, 'pause-commands.sqlite'),
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
  )
  const timeout = setTimeout(() => holder.kill(), 5000)
  try {
    await once(holder, 'message')
    const original = DatabaseSync.prototype.prepare
    const statements: string[] = []
    DatabaseSync.prototype.prepare = function (sql) {
      statements.push(sql)
      return original.call(this, sql)
    }
    try {
      assert.throws(() => openGuardedJournal(input), /locked/)
    } finally {
      DatabaseSync.prototype.prepare = original
    }
    assert.deepEqual(statements, [
      'SELECT sqlite_version() AS version, sqlite_source_id() AS source',
    ])
  } finally {
    const exited = once(holder, 'exit')
    holder.send('close')
    await exited
    clearTimeout(timeout)
    rmSync(input.directory, { recursive: true, force: true })
  }
})

test('transaction error rolls back, seals admission and retains real SQLite exclusion', async () => {
  const input = fixture()
  const guard = openGuardedJournal(input)
  const original = DatabaseSync.prototype.exec
  DatabaseSync.prototype.exec = function (sql) {
    if (sql === 'COMMIT') throw new Error('injected commit failure')
    return original.call(this, sql)
  }
  try {
    const result = claimCommand(guard.journal, {
      command: {
        v: 2,
        purpose: 'printer-pause',
        cmd_id: randomUUID(),
        farm_id: randomUUID(),
        agent_id: randomUUID(),
        account_id: 'account',
        key_id: randomUUID(),
        transport_id: randomUUID(),
        capability_id: randomUUID(),
        assignment_id: randomUUID(),
        action: 'pause',
        args: {},
        issued_at: 1000,
        expires_at: 6000,
        nonce: randomBytes(16).toString('base64url'),
        sig: 'A'.repeat(86),
      },
      printerKey: 'printer',
      wireSha256: 'a'.repeat(64),
    })
    assert.deepEqual(result, { ok: false, reason: 'storage-unavailable' })
  } finally {
    DatabaseSync.prototype.exec = original
  }
  assert.equal(guard.inspect().state, 'poisoned')
  await assert.rejects(guard.revokeAndDrain())
  assert.equal(contender(input.directory), 'blocked')
  assert.throws(() => openCommandJournal(input), /already owned/)
})

test('failed driver close cannot create completion evidence or release ownership', async () => {
  const input = fixture()
  const guard = openGuardedJournal(input)
  const writer = guard.register(identity, {
    cancel() {},
    close: async () => {
      throw new Error('driver close failed')
    },
  })
  assert.equal(readCommandOutcome(guard.journal, randomUUID()), null)
  assert.throws(
    () =>
      guard.issuePermit(
        // @ts-expect-error Read evidence cannot supply an original writer handle.
        readCommandOutcome(guard.journal, randomUUID()),
      ),
    /original writer required/,
  )
  const permit = guard.issuePermit(writer)
  guard.handoff(writer, permit, () => undefined)
  await assert.rejects(guard.revokeAndDrain(), /driver close failed/)
  assert.equal(guard.inspect().state, 'poisoned')
  assert.equal(contender(input.directory), 'blocked')
})

test('protected validation only stats paths, rejecting hard links and replacements', async () => {
  const input = fixture()
  const other = fixture()
  const guard = openGuardedJournal(input)
  const path = join(input.directory, 'pause-commands.sqlite')
  const originalOpen = fs.openSync
  const originalRead = fs.readFileSync
  let opens = 0
  let reads = 0
  fs.openSync = function (...args) {
    opens++
    return originalOpen(...args)
  }
  Object.defineProperty(fs, 'readFileSync', {
    value: (...args: Parameters<typeof fs.readFileSync>) => {
      reads++
      return originalRead(...args)
    },
  })
  syncBuiltinESMExports()
  try {
    assert.equal(readCommandOutcome(guard.journal, randomUUID()), null)
    assert.throws(() => openCommandJournal(input), /already owned/)
    assert.equal(opens, 0)
    assert.equal(reads, 0)
  } finally {
    fs.openSync = originalOpen
    fs.readFileSync = originalRead
    syncBuiltinESMExports()
  }
  linkSync(path, join(other.directory, 'pause-commands.sqlite'))
  assert.throws(() => openCommandJournal(other), /private regular storage/)
  unlinkSync(join(other.directory, 'pause-commands.sqlite'))
  rmSync(other.directory, { recursive: true, force: true })
  // A cooperating application must never replace active storage. Detect a
  // violation without opening either inode or allowing ownership to be reused.
  fs.renameSync(path, path + '.old')
  assert.equal(readCommandOutcome(guard.journal, randomUUID()), null)
  assert.equal(guard.inspect().state, 'poisoned')
  assert.throws(() => openCommandJournal(input), /already owned/)
  fs.renameSync(path + '.old', path)
  await assert.rejects(guard.revokeAndDrain())
  assert.equal(contender(input.directory), 'blocked')
})

test('unsupported guarded runtime fails closed while legacy remains available', () => {
  const input = fixture()
  const descriptor = Object.getOwnPropertyDescriptor(process, 'version')!
  Object.defineProperty(process, 'version', { value: 'v0.0.0' })
  try {
    assert.throws(() => openGuardedJournal(input), /Unsupported guarded/)
    const journal = openCommandJournal(input)
    closeCommandJournal(journal)
  } finally {
    Object.defineProperty(process, 'version', descriptor)
    rmSync(input.directory, { recursive: true, force: true })
  }
})

test('failed retained child revokes admission and drains driver without unlocking', async () => {
  const input = fixture()
  const guard = openGuardedJournal(input)
  let closed = false
  const writer = guard.register(identity, {
    cancel() {},
    close: async () => {
      closed = true
    },
  })
  await assert.rejects(
    guard.retain(writer, async () => {
      throw new Error('child failed')
    }),
    /child failed/,
  )
  assert.equal(guard.inspect().state, 'poisoned')
  assert.throws(() => guard.issuePermit(writer), /sealed/)
  await assert.rejects(guard.revokeAndDrain())
  assert.equal(closed, true)
  assert.equal(contender(input.directory), 'blocked')
})
