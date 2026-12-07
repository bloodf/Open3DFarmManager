import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  claimCommand,
  finishCommand,
  hasUncertainHold,
  markWriteStarted,
  openGuardedJournal,
  readCommandOutcome,
  readOriginalBrowserProvenance,
  type ReplayInspectionAuthority,
} from '../../packages/connector/src/control/command-journal.ts'
import type { QuiescentWriter } from '../../packages/connector/src/control/attempt-writer-registry.ts'
import { inspectReplayRecovery } from '../../packages/connector/src/control/replay-recovery-inspection.ts'
import { encodeCommandV2 } from '../../packages/farm-protocol/src/command-v2.ts'
import { encodeReplayRecoveryRequest } from '../../packages/farm-protocol/src/replay-recovery.ts'

function fixture(
  directory = mkdtempSync(join(tmpdir(), 'normalized-inspection-')),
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

for (const reason of ['rpc-unknown', 'state-unconfirmed'] as const) {
  for (const restart of [false, true]) {
    test(`${reason}: exact terminal unknown inspection, restart=${restart}`, async () => {
      const f = fixture()
      let guard = f.guard
      try {
        assert.ok(markWriteStarted(guard.journal, f.claim))
        f.handoff()
        assert.ok(
          finishCommand(guard.journal, f.claim, 'outcome-unknown', reason),
        )
        const oldProof = await guard.completeAttempt(f.writer)
        const before = readCommandOutcome(guard.journal, f.command.cmd_id)
        assert.equal(before?.status, 'outcome-unknown')
        assert.ok(hasUncertainHold(guard.journal, f.scope))
        assert.equal(
          hasUncertainHold(guard.journal, {
            ...f.scope,
            assignmentId: randomUUID(),
            printerKey: 'other',
          }),
          false,
        )
        let proof = oldProof
        const run = (
          candidate?: QuiescentWriter,
          authority = f.authority,
          request = f.request,
        ) =>
          inspectReplayRecovery({
            journal: guard.journal,
            wire: encodeReplayRecoveryRequest(request),
            proof: candidate,
            currentAuthority: () => authority,
          })
        if (restart) {
          await guard.revokeAndDrain()
          guard = openGuardedJournal({
            directory: f.directory,
            clock: () => 1000,
          })
          assert.equal(run()?.result.status, 'unavailable')
          assert.equal(run(oldProof)?.result.status, 'unavailable')
          const writer = guard.registerCommandAttempt(
            f.command.cmd_id,
            f.scope.printerKey,
            { cancel() {}, close: async () => {} },
          )
          assert.equal(
            run()?.result.status,
            'unavailable',
            'active writer cannot certify',
          )
          // Controlled simulator handoff establishes real unknown writer evidence.
          guard.handoff(writer, guard.issuePermit(writer), () => undefined)
          proof = await guard.completeAttempt(writer)
        }
        assert.equal(
          run(proof, { ...f.authority, clear_hold: false })?.result.status,
          'unavailable',
        )
        assert.equal(
          run(proof, f.authority, {
            ...f.request,
            attempt: { ...f.attempt, command_wire_sha256: 'c'.repeat(64) },
          })?.result.status,
          'unavailable',
        )
        const counts = f.counts()
        const result = run(proof)?.result
        assert.equal(result?.status, 'recorded')
        assert.deepEqual(
          readCommandOutcome(guard.journal, f.command.cmd_id),
          before,
        )
        assert.deepEqual(f.counts(), counts)
        assert.equal(hasUncertainHold(guard.journal, f.scope), false)

        assert.deepEqual(run()?.result, result)
        assert.equal(
          run(undefined, f.authority, {
            ...f.request,
            inspection_id: randomUUID(),
          })?.result.status,
          'unavailable',
        )
        await guard.revokeAndDrain()
        const db = new DatabaseSync(
          join(f.directory, 'pause-commands.sqlite'),
          { readOnly: true },
        )
        try {
          const row = db
            .prepare('SELECT * FROM pause_commands WHERE cmd_id=?')
            .get(f.command.cmd_id)
          const inspection = db
            .prepare('SELECT * FROM replay_inspections WHERE cmd_id=?')
            .get(f.command.cmd_id)
          assert.equal(
            row?.status,
            reason === 'state-unconfirmed' ? 'applied' : 'outcome-unknown',
          )
          assert.equal(row?.reason, reason)
          assert.equal(row?.finished_at, before?.finishedAt)
          assert.equal(inspection?.writer_id, row?.writer_id)
          assert.equal(inspection?.finished_at, row?.finished_at)
        } finally {
          db.close()
        }
        guard = openGuardedJournal({
          directory: f.directory,
          clock: () => 1000,
        })
        assert.deepEqual(
          run()?.result,
          result,
          'receipt retains original writer identity across reopen',
        )
        assert.deepEqual(
          readCommandOutcome(guard.journal, f.command.cmd_id),
          before,
        )
      } finally {
        await guard.revokeAndDrain()
        rmSync(f.directory, { recursive: true, force: true })
      }
    })
  }
}

for (const started of [false, true]) {
  test(`startup synthesized unfinished unknown refuses current drained proof, started=${started}`, async () => {
    const f = fixture()
    if (started) {
      assert.ok(markWriteStarted(f.guard.journal, f.claim))
      f.handoff()
    }
    await f.guard.revokeAndDrain()
    const guard = openGuardedJournal({
      directory: f.directory,
      clock: () => 1000,
    })
    try {
      const before = readCommandOutcome(guard.journal, f.command.cmd_id)
      assert.equal(before?.reason, 'outcome-unknown')
      const writer = guard.registerCommandAttempt(
        f.command.cmd_id,
        f.scope.printerKey,
        { cancel() {}, close: async () => {} },
      )
      guard.handoff(writer, guard.issuePermit(writer), () => undefined)
      const proof = await guard.completeAttempt(writer)
      assert.equal(
        inspectReplayRecovery({
          journal: guard.journal,
          wire: encodeReplayRecoveryRequest(f.request),
          proof,
          currentAuthority: () => f.authority,
        })?.result.status,
        'unavailable',
      )
      assert.deepEqual(
        readCommandOutcome(guard.journal, f.command.cmd_id),
        before,
      )
      assert.ok(hasUncertainHold(guard.journal, f.scope))
    } finally {
      await guard.revokeAndDrain()
      rmSync(f.directory, { recursive: true, force: true })
    }
  })
}

test('inspection of a normalized library unknown preserves an unrelated printer hold', async () => {
  const f = fixture()
  try {
    assert.ok(markWriteStarted(f.guard.journal, f.claim))
    f.handoff()
    assert.ok(
      finishCommand(
        f.guard.journal,
        f.claim,
        'outcome-unknown',
        'state-unconfirmed',
      ),
    )
    const proof = await f.guard.completeAttempt(f.writer)
    const other = {
      ...f.command,
      cmd_id: randomUUID(),
      nonce: randomBytes(16).toString('base64url'),
    }
    const claim = claimCommand(f.guard.journal, {
      command: other,
      printerKey: f.scope.printerKey,
      wireSha256: 'd'.repeat(64),
    })
    assert.ok(
      claim.ok,
      'library unknown still does not exclude printer admission',
    )
    assert.ok(markWriteStarted(f.guard.journal, claim.receipt))
    assert.ok(
      finishCommand(
        f.guard.journal,
        claim.receipt,
        'outcome-unknown',
        'rpc-unknown',
      ),
    )
    const before = readCommandOutcome(f.guard.journal, other.cmd_id)
    assert.equal(f.run(proof)?.result.status, 'recorded')
    assert.deepEqual(readCommandOutcome(f.guard.journal, other.cmd_id), before)
    assert.ok(hasUncertainHold(f.guard.journal, f.scope))
    assert.deepEqual(
      claimCommand(f.guard.journal, {
        command: {
          ...other,
          cmd_id: randomUUID(),
          nonce: randomBytes(16).toString('base64url'),
        },
        printerKey: f.scope.printerKey,
        wireSha256: 'e'.repeat(64),
      }),
      { ok: false, reason: 'assignment-busy' },
    )
  } finally {
    await f.cleanup()
  }
})
