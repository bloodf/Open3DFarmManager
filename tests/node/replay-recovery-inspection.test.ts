import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import {
  claimCommand,
  finishCommand,
  hasUncertainHold,
  hasReadyReleasableHold,
  releaseHoldsOnReady,
  markWriteStarted,
  openCommandJournal,
  closeCommandJournal,
  openGuardedJournal,
  readCommandOutcome,
  readOriginalBrowserProvenance,
  readReplayInspection,
  type ReplayInspectionAuthority,
} from '../../packages/connector/src/control/command-journal.ts'
import type { QuiescentWriter } from '../../packages/connector/src/control/attempt-writer-registry.ts'
import { createAttemptWriterRegistry } from '../../packages/connector/src/control/attempt-writer-registry.ts'
import { inspectReplayRecovery } from '../../packages/connector/src/control/replay-recovery-inspection.ts'
import { readReplayRecovery } from '../../packages/connector/src/control/replay-recovery-reader.ts'
import { encodeCommandV2 } from '../../packages/farm-protocol/src/command-v2.ts'
import { encodeReplayRecoveryRequest } from '../../packages/farm-protocol/src/replay-recovery.ts'

function fixture(
  directory = mkdtempSync(join(tmpdir(), 'exact-inspection-')),
  failClose = false,
  authorityExpiresAt = 2000,
) {
  let now = 1000
  const guard = openGuardedJournal({ directory, clock: () => now })
  const command = {
    v: 2 as const,
    purpose: 'printer-control' as const,
    cmd_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    assignment_id: randomUUID(),
    account_id: 'original-account',
    key_id: randomUUID(),
    transport_id: randomUUID(),
    capability_id: randomUUID(),
    action: 'start_library_print' as const,
    args: { sha256: 'a'.repeat(64), plate: 1 },
    issued_at: 1000,
    expires_at: 5000,
    nonce: randomBytes(16).toString('base64url'),
    sig: 'A'.repeat(86),
  }
  const printerKey = 'printer-a'
  const wire = encodeCommandV2(command)
  let sends = 0
  let closes = 0
  const writer = guard.registerCommandAttempt(command.cmd_id, printerKey, {
    cancel() {},
    close: async () => {
      closes++
      if (failClose) throw new Error('original close failed')
    },
  })
  const claim = claimCommand(guard.journal, {
    command,
    printerKey,
    wireSha256: createHash('sha256').update(wire).digest('hex'),
    originalBrowser: {
      wire,
      origin: 'https://farm.example',
      browser_thumbprint: 'A'.repeat(43),
      control_binding_sha256: 'B'.repeat(43),
    },
  })
  assert.ok(claim.ok)
  const attempt = readOriginalBrowserProvenance(
    guard.journal,
    command.cmd_id,
  )!.attempt
  const authority: ReplayInspectionAuthority = {
    ...attempt,
    transport_id: randomUUID(),
    role: 'admin',
    clear_hold: true,
    issued_at: 900,
    expires_at: authorityExpiresAt,
  }
  const request = {
    v: 1 as const,
    t: 'control.recovery-inspect' as const,
    request_id: randomUUID(),
    inspection_id: randomUUID(),
    transport_id: authority.transport_id,
    seq: 1,
    attempt,
    declaration: 'printer-checked' as const,
  }
  const scope = {
    assignmentId: command.assignment_id,
    farmId: command.farm_id,
    printerKey,
  }
  const run = (
    proof?: QuiescentWriter,
    currentAuthority = () => authority as ReplayInspectionAuthority | null,
    currentRequest = request,
  ) =>
    inspectReplayRecovery({
      journal: guard.journal,
      wire: encodeReplayRecoveryRequest(currentRequest),
      proof,
      currentAuthority,
    })
  return {
    directory,
    guard,
    advance() {
      now += 5000
    },
    command,
    writer,
    claim: claim.receipt,
    attempt,
    authority,
    request,
    scope,
    run,
    counts: () => ({ sends, closes }),
    handoff() {
      const permit = guard.issuePermit(writer)
      // A simulator-only synchronous handoff. Inspection must never invoke it.
      guard.handoff(writer, permit, () => {
        sends++
        return undefined
      })
    },
    async terminalUnknown() {
      assert.ok(markWriteStarted(guard.journal, claim.receipt))
      this.handoff()
      assert.ok(
        finishCommand(
          guard.journal,
          claim.receipt,
          'outcome-unknown',
          'rpc-unknown',
        ),
      )
      return guard.completeAttempt(writer)
    },
    async cleanup() {
      await guard.revokeAndDrain()
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// Poisoned owners intentionally retain their connection until process exit.
// Parent cleanup happens only after that child exits, never on a guarded inode.
async function poisonCase(kind: string, directory: string) {
  const f = fixture(directory, kind === 'original-failed-close')
  if (kind === 'original-failed-close') {
    await assert.rejects(f.terminalUnknown(), /original close failed/)
    assert.equal(f.run()?.result.status, 'unavailable')
  } else if (kind === 'failed-close') {
    const writer = f.guard.registerCommandAttempt(randomUUID(), 'other', {
      cancel() {},
      close: async () => {
        throw new Error('failed close')
      },
    })
    const proof = await f.terminalUnknown()
    await assert.rejects(f.guard.completeAttempt(writer), /failed close/)
    assert.equal(f.run(proof)?.result.status, 'unavailable')
  } else {
    const proof = await f.terminalUnknown()
    if (kind === 'commit' || kind === 'insert') {
      const original = DatabaseSync.prototype.exec
      const prepare = DatabaseSync.prototype.prepare
      DatabaseSync.prototype.exec = function (sql) {
        if (kind === 'commit' && sql === 'COMMIT')
          throw new Error('commit failed')
        return original.call(this, sql)
      }
      DatabaseSync.prototype.prepare = function (sql) {
        if (
          kind === 'insert' &&
          sql.startsWith('INSERT INTO replay_inspections')
        )
          throw new Error('insert failed')
        return prepare.call(this, sql)
      }
      try {
        assert.equal(f.run(proof)?.result.status, 'unavailable')
      } finally {
        DatabaseSync.prototype.exec = original
        DatabaseSync.prototype.prepare = prepare
      }
    } else if (kind === 'replayed') {
      let calls = 0
      assert.equal(
        f.run(proof, () =>
          ++calls === 1 ? f.authority : { ...f.authority, expires_at: 999 },
        )?.result.status,
        'unavailable',
      )
      assert.ok(hasUncertainHold(f.guard.journal, f.scope))
      assert.equal(readReplayInspection(f.guard.journal, f.attempt), null)
      assert.equal(f.run(proof)?.result.status, 'unavailable')
    } else if (kind === 'poison') {
      f.guard.poison(new Error('poisoned after drain'))
      assert.equal(f.run(proof)?.result.status, 'unavailable')
    } else if (kind === 'callback') {
      const other = f.guard.registerCommandAttempt(randomUUID(), 'other', {
        cancel() {},
        close: async () => {},
      })
      f.guard.handoff(other, f.guard.issuePermit(other), () => {
        assert.equal(f.run(proof)?.result.status, 'unavailable')
        return undefined
      })
    } else {
      let candidate: QuiescentWriter
      if (kind === 'forged') {
        // @ts-expect-error An opaque proof cannot be constructed by a caller.
        candidate = Object.freeze({})
      } else if (kind === 'foreign') {
        const registry = createAttemptWriterRegistry()
        const writer = registry.register({
          journal: 'foreign',
          epoch: 'foreign',
          attempt: f.command.cmd_id,
          printer: 'printer-a',
        })
        registry.handoff(writer, registry.issuePermit(writer), () => undefined)
        await registry.revoke(writer, { cancel() {}, close: async () => {} })
        candidate = await registry.waitForDrain(writer)
      } else {
        const writer = f.guard.registerCommandAttempt(
          randomUUID(),
          'printer-a',
          { cancel() {}, close: async () => {} },
        )
        f.guard.handoff(writer, f.guard.issuePermit(writer), () => undefined)
        candidate = await f.guard.completeAttempt(writer)
      }
      assert.equal(f.run(candidate)?.result.status, 'unavailable')
    }
  }
  assert.equal(f.guard.inspect().state, 'poisoned')
  await assert.rejects(f.guard.revokeAndDrain())
  assert.throws(
    () => openCommandJournal({ directory, clock: () => 1000 }),
    /already owned/,
  )
}

if (process.argv[2]) {
  await poisonCase(process.argv[2], process.argv[3]!)
} else {
  test('fresh original admin/owner inspection consumes real proof, releases exact hold and preserves unknown', async () => {
    for (const role of ['admin', 'owner'] as const) {
      const f = fixture()
      try {
        const proof = await f.terminalUnknown()
        const before = readCommandOutcome(f.guard.journal, f.command.cmd_id)
        assert.ok(hasUncertainHold(f.guard.journal, f.scope))
        const counts = f.counts()
        const reply = f.run(proof, () => ({ ...f.authority, role }))
        assert.equal(reply?.result.status, 'recorded')
        assert.equal(hasUncertainHold(f.guard.journal, f.scope), false)
        assert.deepEqual(
          readCommandOutcome(f.guard.journal, f.command.cmd_id),
          before,
        )
        assert.deepEqual(f.counts(), counts)
        const next = claimCommand(f.guard.journal, {
          command: {
            ...f.command,
            cmd_id: randomUUID(),
            nonce: randomBytes(16).toString('base64url'),
          },
          printerKey: f.scope.printerKey,
          wireSha256: 'c'.repeat(64),
        })
        assert.ok(
          next.ok,
          'only the inspected row no longer excludes admission',
        )
        assert.deepEqual(f.run()?.result, reply?.result)
        assert.deepEqual(f.run(proof)?.result, reply?.result)
        assert.equal(
          f.run(undefined, () => f.authority, {
            ...f.request,
            inspection_id: randomUUID(),
          })?.result.status,
          'unavailable',
        )
        const { inspection_id, declaration, ...readRequest } = f.request
        const read = readReplayRecovery({
          journal: f.guard.journal,
          wire: encodeReplayRecoveryRequest({
            ...readRequest,
            t: 'control.recovery-read',
          }),
          currentAuthority: () => ({
            ...f.authority,
            start_library_print: true,
          }),
        })
        assert.equal(read?.result.status, 'evidence')
        if (
          read?.t === 'control.recovery-result' &&
          read.result.status === 'evidence'
        ) {
          assert.equal(read.result.evidence.outcome, 'outcome-unknown')
          assert.deepEqual(
            read.result.inspection,
            readReplayInspection(f.guard.journal, f.attempt),
          )
        }
      } finally {
        await f.cleanup()
      }
    }
  })

  test('fresh authority and exact principal/browser/context/digest are mandatory, including duplicate readback', async () => {
    const f = fixture()
    try {
      const proof = await f.terminalUnknown()
      for (const field of [
        'account_id',
        'key_id',
        'browser_thumbprint',
        'origin',
        'farm_id',
        'agent_id',
        'assignment_id',
        'printer_key',
        'transport_id',
      ] as const) {
        assert.equal(
          f.run(proof, () => ({ ...f.authority, [field]: 'foreign' }))?.result
            .status,
          'unavailable',
        )
      }
      for (const change of [
        { role: 'operator' as const },
        { clear_hold: false },
        { expires_at: 1000 },
        { issued_at: 1001 },
      ]) {
        assert.equal(
          f.run(proof, () => ({ ...f.authority, ...change }))?.result.status,
          'unavailable',
        )
      }
      assert.equal(f.run(proof, () => null)?.result.status, 'unavailable')
      assert.equal(
        f.run(proof, () => f.authority, {
          ...f.request,
          attempt: { ...f.attempt, command_wire_sha256: 'f'.repeat(64) },
        })?.result.status,
        'unavailable',
      )
      assert.ok(hasUncertainHold(f.guard.journal, f.scope))
      assert.equal(f.run(proof)?.result.status, 'recorded')
      assert.equal(
        f.run(undefined, () => ({ ...f.authority, expires_at: 999 }))?.result
          .status,
        'unavailable',
      )
      assert.equal(
        f.run(undefined, () => f.authority, {
          ...f.request,
          attempt: { ...f.attempt, account_id: 'foreign' },
        })?.result.status,
        'unavailable',
      )
    } finally {
      await f.cleanup()
    }
  })

  test('pending, not-sent, applied and active/retained writers cannot qualify', async () => {
    for (const status of [
      'claimed',
      'write-started',
      'not-sent',
      'applied',
      'retained',
    ] as const) {
      const f = fixture()
      const child = deferred()
      try {
        const retained =
          status === 'retained'
            ? f.guard.retain(f.writer, () => child.promise)
            : null
        if (status !== 'claimed')
          assert.ok(markWriteStarted(f.guard.journal, f.claim))
        f.handoff()
        if (status === 'not-sent' || status === 'applied')
          assert.ok(finishCommand(f.guard.journal, f.claim, status, status))
        if (status === 'retained') {
          assert.ok(
            finishCommand(
              f.guard.journal,
              f.claim,
              'outcome-unknown',
              'rpc-unknown',
            ),
          )
          const completion = f.guard.completeAttempt(f.writer)
          let completed = false
          void completion.then(() => {
            completed = true
          })
          await new Promise<void>((resolve) => setImmediate(resolve))
          assert.equal(completed, false)
          assert.equal(f.run()?.result.status, 'unavailable')
          assert.ok(hasUncertainHold(f.guard.journal, f.scope))
          child.resolve()
          await retained
          assert.equal(f.run(await completion)?.result.status, 'recorded')
        } else {
          const proof = await f.guard.completeAttempt(f.writer)
          assert.equal(f.run(proof)?.result.status, 'unavailable')
        }
      } finally {
        child.resolve()
        await f.cleanup()
      }
    }
  })

  test('ready hold availability preserves unrelated restart after inspection', async () => {
    const f = fixture(undefined, false, 20_000)
    try {
      const proof = await f.terminalUnknown()
      const before = readCommandOutcome(f.guard.journal, f.command.cmd_id)
      f.advance()
      assert.equal(hasReadyReleasableHold(f.guard.journal, f.scope), false)
      assert.equal(hasUncertainHold(f.guard.journal, f.scope), true)
      assert.equal(f.run(proof)?.result.status, 'recorded')
      assert.equal(hasReadyReleasableHold(f.guard.journal, f.scope), false)
      assert.equal(hasUncertainHold(f.guard.journal, f.scope), false)
      assert.deepEqual(
        readCommandOutcome(f.guard.journal, f.command.cmd_id),
        before,
      )

      const other = {
        ...f.command,
        cmd_id: randomUUID(),
        assignment_id: randomUUID(),
        action: 'firmware_restart' as const,
        args: {},
        issued_at: 6000,
        expires_at: 10_000,
        nonce: randomBytes(16).toString('base64url'),
      }
      const claim = claimCommand(f.guard.journal, {
        command: other,
        printerKey: f.scope.printerKey,
        wireSha256: 'd'.repeat(64),
      })
      assert.ok(claim.ok)
      assert.ok(markWriteStarted(f.guard.journal, claim.receipt))
      assert.ok(
        finishCommand(
          f.guard.journal,
          claim.receipt,
          'outcome-unknown',
          'rpc-unknown',
        ),
      )
      f.advance()
      assert.equal(hasReadyReleasableHold(f.guard.journal, f.scope), true)
      assert.equal(hasUncertainHold(f.guard.journal, f.scope), true)
      releaseHoldsOnReady(f.guard.journal, f.scope)
      assert.equal(hasReadyReleasableHold(f.guard.journal, f.scope), false)
      assert.equal(hasUncertainHold(f.guard.journal, f.scope), false)
      assert.deepEqual(
        readCommandOutcome(f.guard.journal, f.command.cmd_id),
        before,
      )
    } finally {
      await f.cleanup()
    }
  })

  test('other attempt and printer holds survive exact inspection', async () => {
    const f = fixture()
    try {
      const proof = await f.terminalUnknown()
      const others = ['printer-a', 'printer-b'].map((printerKey) => {
        const command = {
          ...f.command,
          cmd_id: randomUUID(),
          assignment_id: randomUUID(),
          action: 'emergency_stop' as const,
          args: {},
          nonce: randomBytes(16).toString('base64url'),
        }
        const claim = claimCommand(f.guard.journal, {
          command,
          printerKey,
          wireSha256: 'd'.repeat(64),
        })
        assert.ok(claim.ok)
        assert.ok(markWriteStarted(f.guard.journal, claim.receipt))
        assert.ok(
          finishCommand(
            f.guard.journal,
            claim.receipt,
            'outcome-unknown',
            'rpc-unknown',
          ),
        )
        return {
          command,
          scope: {
            assignmentId: command.assignment_id,
            farmId: command.farm_id,
            printerKey,
          },
        }
      })
      const before = others.map(({ command }) =>
        readCommandOutcome(f.guard.journal, command.cmd_id),
      )
      assert.equal(f.run(proof)?.result.status, 'recorded')
      for (const [index, other] of others.entries()) {
        assert.ok(hasUncertainHold(f.guard.journal, other.scope))
        assert.deepEqual(
          readCommandOutcome(f.guard.journal, other.command.cmd_id),
          before[index],
        )
      }
      assert.ok(
        hasUncertainHold(f.guard.journal, f.scope),
        'same-printer other attempt still holds',
      )
      const next = claimCommand(f.guard.journal, {
        command: {
          ...f.command,
          cmd_id: randomUUID(),
          nonce: randomBytes(16).toString('base64url'),
        },
        printerKey: 'printer-a',
        wireSha256: 'e'.repeat(64),
      })
      assert.deepEqual(next, { ok: false, reason: 'assignment-busy' })
    } finally {
      await f.cleanup()
    }
  })

  test('durable exact receipt readback survives guarded reopen; legacy behavior remains available', async () => {
    const f = fixture()
    const proof = await f.terminalUnknown()
    const result = f.run(proof)?.result
    assert.equal(result?.status, 'recorded')
    await f.guard.revokeAndDrain()
    const reopened = openGuardedJournal({
      directory: f.directory,
      clock: () => 1000,
    })
    try {
      const input = {
        journal: reopened.journal,
        wire: encodeReplayRecoveryRequest(f.request),
        currentAuthority: () => f.authority,
      }
      assert.deepEqual(inspectReplayRecovery(input)?.result, result)
      assert.equal(
        inspectReplayRecovery({ ...input, proof })?.result.status,
        'recorded',
      )
      assert.equal(
        readCommandOutcome(reopened.journal, f.command.cmd_id)?.status,
        'outcome-unknown',
      )
      assert.equal(hasUncertainHold(reopened.journal, f.scope), false)
    } finally {
      await reopened.revokeAndDrain()
    }
    const legacy = openCommandJournal({
      directory: f.directory,
      clock: () => 1000,
    })
    assert.equal(hasUncertainHold(legacy, f.scope), false)
    closeCommandJournal(legacy)
    rmSync(f.directory, { recursive: true, force: true })
  })

  test('v21 migration preserves provenance and unknown while an old drained proof remains unavailable', async () => {
    const f = fixture()
    const proof = await f.terminalUnknown()
    await f.guard.revokeAndDrain()
    // No guarded owner remains. Reconstruct the exact previous additive schema.
    const old = new DatabaseSync(join(f.directory, 'pause-commands.sqlite'))
    old.exec('DROP TABLE replay_inspections; PRAGMA user_version=21')
    old.close()
    const reopened = openGuardedJournal({
      directory: f.directory,
      clock: () => 1000,
    })
    try {
      const reply = inspectReplayRecovery({
        journal: reopened.journal,
        proof,
        wire: encodeReplayRecoveryRequest(f.request),
        currentAuthority: () => f.authority,
      })
      assert.equal(reply?.result.status, 'unavailable')
      assert.deepEqual(
        readOriginalBrowserProvenance(reopened.journal, f.command.cmd_id)
          ?.attempt,
        f.attempt,
      )
      assert.ok(hasUncertainHold(reopened.journal, f.scope))
      assert.equal(readReplayInspection(reopened.journal, f.attempt), null)
      assert.equal(
        readCommandOutcome(reopened.journal, f.command.cmd_id)?.status,
        'outcome-unknown',
      )
    } finally {
      await reopened.revokeAndDrain()
      rmSync(f.directory, { recursive: true, force: true })
    }
  })

  for (const kind of [
    'forged',
    'foreign',
    'wrong-attempt',
    'replayed',
    'poison',
    'callback',
    'failed-close',
    'original-failed-close',
    'insert',
    'commit',
  ]) {
    test(`${kind} refuses inspection and retains the original hold atomically`, () => {
      const directory = mkdtempSync(join(tmpdir(), 'inspection-failure-'))
      try {
        const child = spawnSync(
          process.execPath,
          [fileURLToPath(import.meta.url), kind, directory],
          { encoding: 'utf8', timeout: 30000 },
        )
        assert.equal(child.status, 0, child.stderr + child.stdout)
        // Child exited: its actual owner no longer holds this inode.
        const database = new DatabaseSync(
          join(directory, 'pause-commands.sqlite'),
        )
        try {
          assert.equal(
            database
              .prepare('SELECT count(*) AS n FROM replay_inspections')
              .get()?.n,
            0,
          )
          const row = database
            .prepare(
              'SELECT status,retain_until,finished_at FROM pause_commands',
            )
            .get()
          assert.equal(row?.status, 'outcome-unknown')
          assert.equal(row?.retain_until, null)
          assert.equal(row?.finished_at, 1000)
        } finally {
          database.close()
        }
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })
  }
}
