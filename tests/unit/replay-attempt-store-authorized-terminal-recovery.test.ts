import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical'
import {
  createReplayAttemptStore,
  replaySha256,
  type AuthorizedTerminalRecovery,
  type ReplayAttempt,
} from '../../apps/farm/app/utils/replay-attempt-store'

import { replayAttemptDatabase as database } from '../helpers/replay-attempt-database'

const id = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const third = '33333333-3333-4333-8333-333333333333'
const fourth = '44444444-4444-4444-8444-444444444444'
const fifth = '55555555-5555-4555-8555-555555555555'
const context = {
  account_id: id,
  key_id: id,
  browser_thumbprint: 'a'.repeat(42) + 'A',
  origin: 'https://farm.example',
  farm_id: id,
  agent_id: id,
  assignment_id: id,
  printer_key: 'printer-1',
  epoch: 'session-1',
}
const prepared: ReplayAttempt = {
  version: 1,
  context,
  attempt: {
    ...context,
    command_origin: 'browser-v2',
    cmd_id: id,
    action: 'start_library_print',
    command_wire_sha256: 'b'.repeat(64),
  },
  itemId: id,
  versionId: id,
  sha256: 'c'.repeat(64),
  plate: null,
  contextCommitment: 'd'.repeat(64),
  createdAt: 10,
  originalOutcome: 'outcome-unknown',
}
delete (prepared.attempt as unknown as Record<string, unknown>).epoch

async function pendingAttempt(
  overrides: Partial<ReplayAttempt> = {},
): Promise<ReplayAttempt> {
  const next = {
    ...structuredClone(prepared),
    originalOutcome: 'pending' as const,
    ...overrides,
  }
  next.contextCommitment = await replaySha256(canonicalize(next.context))
  return next
}

function pendingOnPrinter(
  printerKey: string,
  cmdId: string,
): Promise<ReplayAttempt> {
  return pendingAttempt({
    context: { ...context, printer_key: printerKey },
    attempt: { ...prepared.attempt, cmd_id: cmdId, printer_key: printerKey },
  })
}

function recoveryRecord(
  attempt: ReplayAttempt,
  overrides: Partial<AuthorizedTerminalRecovery> = {},
): AuthorizedTerminalRecovery {
  return {
    outcome: 'applied',
    attempt: attempt.attempt,
    context: attempt.context,
    request_id: third,
    transport_id: other,
    seq: 7,
    recovered_at: 40,
    ...overrides,
  }
}

const terminalEvidence = {
  outcome: 'applied',
  claimed_at: 20,
  finished_at: 30,
} as const
const unknownEvidence = {
  outcome: 'outcome-unknown',
  claimed_at: 20,
  finished_at: 30,
} as const
const inspectionReceipt = (attempt: ReplayAttempt) => ({
  inspection_id: other,
  attempt: attempt.attempt,
  inspected_at: 40,
  declaration: 'printer-checked' as const,
  original_outcome: 'outcome-unknown' as const,
  hold: 'released' as const,
})

describe('authorized terminal recovery record', () => {
  it.each(['applied', 'not-sent'] as const)(
    'admits an exact %s read, resolves the pending handoff and keeps the first transport result absent',
    async (outcome) => {
      const db = database()
      const store = createReplayAttemptStore(db.factory)
      const first = await pendingAttempt()
      const { handle } = await store.prepareReplayHandoff(first, 10)
      const again = await pendingAttempt({
        attempt: { ...first.attempt, cmd_id: other },
      })
      await expect(store.prepareReplayHandoff(again, 900_000)).rejects.toThrow()
      const record = recoveryRecord(first, { outcome })
      await store.recordAuthorizedTerminalRecovery(record, 40)
      expect(
        await createReplayAttemptStore(db.factory).loadReplayAttempts(context),
      ).toEqual({
        status: 'available',
        records: [
          {
            version: 3,
            prepared: first,
            handoff_sha256: await replaySha256(handle),
            unknownEvidence: false,
            originalTransportResult: null,
            authorizedTerminalRecovery: record,
            evidence: null,
            receipt: null,
          },
        ],
      })
      // The first transport result stays absent forever, even with its handle.
      await expect(
        store.recordOriginalTransportResult({
          context,
          attempt: first.attempt,
          handle,
          result: { outcome: 'applied', recordedAt: 50 },
        }),
      ).rejects.toThrow()
      // The same printer admits a new original only after the resolution window.
      await store.prepareReplayHandoff(again, 600_040)
      expect(await store.loadReplayAttempts(context)).toMatchObject({
        status: 'available',
        records: [{ prepared: again }],
      })
    },
  )

  it('refuses every attempt, context and digest mismatch without changing the row', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const first = await pendingAttempt()
    await store.prepareReplayHandoff(first, 10)
    const before = await store.loadReplayAttempts(context)
    const attemptMismatch = {
      cmd_id: other,
      farm_id: other,
      agent_id: other,
      assignment_id: other,
      account_id: other,
      key_id: other,
      browser_thumbprint: 'b'.repeat(42) + 'A',
      origin: 'https://other.example',
      printer_key: 'printer-2',
      command_wire_sha256: 'e'.repeat(64),
    }
    for (const [field, value] of Object.entries(attemptMismatch))
      await expect(
        store.recordAuthorizedTerminalRecovery(
          recoveryRecord(first, {
            attempt: { ...first.attempt, [field]: value },
          }),
          40,
        ),
      ).rejects.toThrow()
    const contextMismatch = {
      account_id: other,
      key_id: other,
      browser_thumbprint: 'b'.repeat(42) + 'A',
      origin: 'https://other.example',
      farm_id: other,
      agent_id: other,
      assignment_id: other,
      printer_key: 'printer-2',
      epoch: 'session-2',
    }
    for (const [field, value] of Object.entries(contextMismatch))
      await expect(
        store.recordAuthorizedTerminalRecovery(
          recoveryRecord(first, {
            context: { ...first.context, [field]: value },
          }),
          40,
        ),
      ).rejects.toThrow()
    // A recovery response cannot predate the original attempt or the current time.
    await expect(
      store.recordAuthorizedTerminalRecovery(
        recoveryRecord(first, { recovered_at: 9 }),
        40,
      ),
    ).rejects.toThrow()
    await expect(
      store.recordAuthorizedTerminalRecovery(recoveryRecord(first), 39),
    ).rejects.toThrow()
    expect(await store.loadReplayAttempts(context)).toEqual(before)
  })

  it('admits only a pending handoff with an absent first result and holds every recorded unknown', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    // A correlation row without a first-result representation stays held.
    await store.persistReplayAttempt(prepared, 10)
    await expect(
      store.recordAuthorizedTerminalRecovery(recoveryRecord(prepared), 40),
    ).rejects.toThrow()
    const outcomes = ['applied', 'not-sent', 'outcome-unknown'] as const
    for (const [index, outcome] of outcomes.entries()) {
      const next = await pendingOnPrinter(
        `printer-${index + 2}`,
        [other, third, fourth][index] as string,
      )
      const { handle } = await store.prepareReplayHandoff(next, 10)
      await store.recordOriginalTransportResult({
        context: next.context,
        attempt: next.attempt,
        handle,
        result: { outcome, recordedAt: 20 },
      })
      await expect(
        store.recordAuthorizedTerminalRecovery(recoveryRecord(next), 40),
      ).rejects.toThrow()
      expect(await store.loadReplayAttempts(next.context)).toMatchObject({
        status: 'available',
        records: [{ originalTransportResult: { outcome }, receipt: null }],
      })
    }
    // Unknown evidence keeps its exact authorized inspection path.
    const held = await pendingOnPrinter('printer-5', fifth)
    await store.prepareReplayHandoff(held, 10)
    await store.recordReplayEvidence(
      held.context,
      held.attempt,
      unknownEvidence,
    )
    await expect(
      store.recordAuthorizedTerminalRecovery(recoveryRecord(held), 40),
    ).rejects.toThrow()
    await store.recordReplayInspection(held.context, inspectionReceipt(held))
    await expect(
      store.recordAuthorizedTerminalRecovery(recoveryRecord(held), 40),
    ).rejects.toThrow()
    expect(await store.loadReplayAttempts(held.context)).toMatchObject({
      status: 'available',
      records: [{ receipt: { original_outcome: 'outcome-unknown' } }],
    })
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      status: 'available',
      records: [{ prepared, evidence: null, receipt: null }],
    })
  })

  it('resolves the pending handoff that already holds terminal evidence', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const first = await pendingAttempt()
    await store.prepareReplayHandoff(first, 10)
    await store.recordReplayEvidence(context, first.attempt, terminalEvidence)
    const record = recoveryRecord(first, { outcome: 'not-sent' })
    await store.recordAuthorizedTerminalRecovery(record, 40)
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      records: [
        {
          version: 3,
          originalTransportResult: null,
          evidence: terminalEvidence,
          authorizedTerminalRecovery: record,
        },
      ],
    })
  })

  it('keeps one record for a repeated read and refuses a conflicting one', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const first = await pendingAttempt()
    await store.prepareReplayHandoff(first, 10)
    const record = recoveryRecord(first)
    await store.recordAuthorizedTerminalRecovery(record, 40)
    await store.recordAuthorizedTerminalRecovery(record, 40)
    const before = await store.loadReplayAttempts(context)
    expect(before).toMatchObject({
      records: [{ authorizedTerminalRecovery: record }],
    })
    for (const conflict of [
      { outcome: 'not-sent' as const },
      { request_id: other },
      { transport_id: third },
      { seq: 8 },
      { recovered_at: 41 },
    ])
      await expect(
        store.recordAuthorizedTerminalRecovery(
          recoveryRecord(first, conflict),
          60,
        ),
      ).rejects.toThrow()
    expect(await store.loadReplayAttempts(context)).toEqual(before)
  })

  it('rolls back a refused or aborted record and preserves the absent first result on reload', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const first = await pendingAttempt()
    await store.prepareReplayHandoff(first, 10)
    db.abort()
    await expect(
      store.recordAuthorizedTerminalRecovery(recoveryRecord(first), 40),
    ).rejects.toThrow()
    db.resume()
    expect(
      await createReplayAttemptStore(db.factory).loadReplayAttempts(context),
    ).toEqual({
      status: 'available',
      records: [
        {
          version: 2,
          prepared: first,
          handoff_sha256: expect.any(String),
          unknownEvidence: false,
          originalTransportResult: null,
          evidence: null,
          receipt: null,
        },
      ],
    })
    const record = recoveryRecord(first)
    await store.recordAuthorizedTerminalRecovery(record, 40)
    expect(
      await createReplayAttemptStore(db.factory).loadReplayAttempts(context),
    ).toMatchObject({
      records: [
        {
          version: 3,
          originalTransportResult: null,
          authorizedTerminalRecovery: record,
        },
      ],
    })
  })

  it('upgrades a stored handoff in place and preserves every older row unchanged', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const legacy = await pendingAttempt({
      attempt: { ...prepared.attempt, cmd_id: other },
    })
    const handoff = await pendingAttempt({
      attempt: { ...prepared.attempt, cmd_id: third },
    })
    db.seed([
      { prepared: legacy, evidence: null, receipt: null },
      {
        version: 2,
        prepared: handoff,
        handoff_sha256: 'f'.repeat(64),
        unknownEvidence: false,
        originalTransportResult: null,
        evidence: terminalEvidence,
        receipt: null,
      },
    ])
    const before = await store.loadReplayAttempts(context)
    const record = recoveryRecord(handoff)
    await store.recordAuthorizedTerminalRecovery(record, 40)
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'available',
      records: [
        { prepared: legacy, evidence: null, receipt: null },
        {
          version: 3,
          prepared: handoff,
          handoff_sha256: 'f'.repeat(64),
          unknownEvidence: false,
          originalTransportResult: null,
          evidence: terminalEvidence,
          receipt: null,
          authorizedTerminalRecovery: record,
        },
      ],
    })
    expect(before).toMatchObject({
      records: [{ prepared: legacy }, { version: 2, prepared: handoff }],
    })
  })
})
