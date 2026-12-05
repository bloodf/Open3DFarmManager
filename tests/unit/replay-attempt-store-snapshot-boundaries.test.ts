import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical'
import {
  createReplayAttemptStore,
  replaySha256,
  type ReplayAttempt,
} from '../../apps/farm/app/utils/replay-attempt-store'

// Controlled IDB transaction boundary. Writes become visible only at transaction commit.
function database() {
  let rows: unknown[] = []
  let deferred: (() => void) | undefined
  let paused = false
  const schedule = (run: () => void) => {
    if (paused) deferred = run
    else queueMicrotask(run)
  }
  let abortAfterRequest = false
  let unavailable = false
  const factory = {
    open() {
      if (unavailable) throw new Error('closed')
      const request = {} as IDBOpenDBRequest
      const db = {
        close() {},
        transaction() {
          let draft = structuredClone(rows)
          let aborted = false
          const tx = {
            abort() {
              aborted = true
            },
            objectStore() {
              const key = (value: unknown) =>
                (value as ReplayAttemptRow).prepared.attempt.cmd_id
              return {
                getAll() {
                  const read = {} as IDBRequest
                  schedule(() => {
                    Object.assign(read, { result: structuredClone(rows) })
                    read.onsuccess?.({} as Event)
                    if (aborted || abortAfterRequest) tx.onabort?.()
                    else {
                      rows = draft
                      tx.oncomplete?.()
                    }
                  })
                  return read
                },
                add(value: unknown) {
                  draft.push(structuredClone(value))
                },
                put(value: unknown) {
                  draft = draft.map((old) =>
                    key(old) === key(value) ? structuredClone(value) : old,
                  )
                },
                delete(id: string) {
                  draft = draft.filter((old) => key(old) !== id)
                },
              }
            },
            onabort: undefined as undefined | (() => void),
            oncomplete: undefined as undefined | (() => void),
          }
          return tx
        },
      }
      schedule(() => {
        Object.assign(request, { result: db })
        request.onsuccess?.({} as Event)
      })
      return request
    },
  } as unknown as IDBFactory
  return {
    factory,
    pause: () => {
      paused = true
    },
    release: () => {
      paused = false
      const run = deferred
      deferred = undefined
      run?.()
    },
    corrupt: () => {
      rows = [{}]
    },
    seed: (value: unknown[]) => {
      rows = structuredClone(value)
    },
    abort: () => {
      abortAfterRequest = true
    },
    resume: () => {
      abortAfterRequest = false
    },
    unavailable: () => {
      unavailable = true
    },
  }
}
type ReplayAttemptRow = { prepared: ReplayAttempt }
const id = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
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
const evidence = {
  outcome: 'outcome-unknown',
  claimed_at: 10,
  finished_at: 20,
} as const
const receipt = {
  inspection_id: id,
  attempt: prepared.attempt,
  inspected_at: 30,
  declaration: 'printer-checked',
  original_outcome: 'outcome-unknown',
  hold: 'released',
} as const

const foreign: ReplayAttempt = {
  ...structuredClone(prepared),
  context: { ...context, account_id: other, key_id: other, epoch: 'session-2' },
  attempt: {
    ...prepared.attempt,
    account_id: other,
    key_id: other,
    cmd_id: other,
  },
}
async function initialized() {
  const db = database()
  const store = createReplayAttemptStore(db.factory)
  await store.persistReplayAttempt(prepared, 10)
  await store.persistReplayAttempt(foreign, 10)
  return { db, store }
}
describe('replay store input snapshots at actual transaction boundaries', () => {
  for (const boundary of ['open', 'read'] as const) {
    async function hold(db: ReturnType<typeof database>) {
      if (boundary === 'read') await Promise.resolve()
      db.pause()
    }
    it(`refuses caller identity retargeting before ${boundary}`, async () => {
      const { db, store } = await initialized()
      const caller = structuredClone(context)
      if (boundary === 'open') db.pause()
      const pending = store.loadReplayAttempts(caller)
      await hold(db)
      Object.assign(caller, foreign.context)
      db.release()
      expect(await pending).toEqual({ status: 'unavailable' })
      expect(await store.loadReplayAttempts(foreign.context)).toEqual({
        status: 'available',
        records: [{ prepared: foreign, evidence: null, receipt: null }],
      })
    })
    it(`refuses inspection context retargeting before ${boundary}`, async () => {
      const { db, store } = await initialized()
      await store.recordReplayEvidence(context, prepared.attempt, evidence)
      await store.recordReplayEvidence(
        foreign.context,
        foreign.attempt,
        evidence,
      )
      const foreignReceipt = {
        ...structuredClone(receipt),
        attempt: structuredClone(foreign.attempt),
      }
      await expect(
        store.recordReplayInspection(context, foreignReceipt),
      ).rejects.toThrow()
      const caller = structuredClone(context)
      if (boundary === 'open') db.pause()
      const pending = store.recordReplayInspection(caller, foreignReceipt)
      const rejected = expect(pending).rejects.toThrow()
      await hold(db)
      Object.assign(caller, foreign.context)
      db.release()
      await rejected
      expect(await store.loadReplayAttempts(foreign.context)).toEqual({
        status: 'available',
        records: [{ prepared: foreign, evidence, receipt: null }],
      })
    })
    it(`cannot write foreign evidence before ${boundary}`, async () => {
      const { db, store } = await initialized()
      await expect(
        store.recordReplayEvidence(context, foreign.attempt, evidence),
      ).rejects.toThrow()
      const caller = structuredClone(context)
      const attempt = structuredClone(prepared.attempt)
      const input = structuredClone(evidence)
      if (boundary === 'open') db.pause()
      const pending = store.recordReplayEvidence(caller, attempt, input)
      const rejected = expect(pending).rejects.toThrow()
      await hold(db)
      Object.assign(caller, foreign.context)
      Object.assign(attempt, foreign.attempt)
      db.release()
      await rejected
      expect(await store.loadReplayAttempts(foreign.context)).toEqual({
        status: 'available',
        records: [{ prepared: foreign, evidence: null, receipt: null }],
      })
    })
  }
  it('captures attempt selectors and evidence before opening storage', async () => {
    const { db, store } = await initialized()
    const attempt = structuredClone(prepared.attempt)
    const input = { ...evidence, finished_at: Number(evidence.finished_at) }
    db.pause()
    const pending = store.recordReplayEvidence(context, attempt, input)
    Object.assign(attempt, foreign.attempt)
    input.finished_at = 99
    db.release()
    await pending
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'available',
      records: [{ prepared, evidence, receipt: null }],
    })
    expect(await store.loadReplayAttempts(foreign.context)).toEqual({
      status: 'available',
      records: [{ prepared: foreign, evidence: null, receipt: null }],
    })
  })
  it('captures nested prepared and receipt inputs before opening storage', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const input = structuredClone(prepared)
    db.pause()
    const pending = store.persistReplayAttempt(input, 10)
    Object.assign(input.context, foreign.context)
    Object.assign(input.attempt, foreign.attempt)
    db.release()
    await pending
    await store.persistReplayAttempt(foreign, 10)
    await store.recordReplayEvidence(context, prepared.attempt, evidence)
    const inspection = structuredClone(receipt)
    db.pause()
    const recorded = store.recordReplayInspection(context, inspection)
    Object.assign(inspection.attempt, foreign.attempt)
    db.release()
    await recorded
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'available',
      records: [{ prepared, evidence, receipt }],
    })
    expect(await store.loadReplayAttempts(foreign.context)).toEqual({
      status: 'available',
      records: [{ prepared: foreign, evidence: null, receipt: null }],
    })
  })
})

describe('handoff snapshots before hash and database awaits', () => {
  it('refuses preparation when the live context changes during hashing', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const next = {
      ...structuredClone(prepared),
      originalOutcome: 'pending' as const,
      contextCommitment: await replaySha256(canonicalize(context)),
    }
    const pending = store.prepareReplayHandoff(next, 10)
    next.context.assignment_id = other
    await expect(pending).rejects.toThrow()
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'available',
      records: [],
    })
  })
  it('captures result and attempt before hashing, but refuses live context mutation', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const next = {
      ...structuredClone(prepared),
      originalOutcome: 'pending' as const,
      contextCommitment: await replaySha256(canonicalize(context)),
    }
    const { handle } = await store.prepareReplayHandoff(next, 10)
    const caller = structuredClone(context)
    const attempt = structuredClone(next.attempt)
    const result = { outcome: 'applied' as const, recordedAt: 20 }
    const recorded = store.recordOriginalTransportResult({
      context: caller,
      attempt,
      handle,
      result,
    })
    attempt.cmd_id = other
    result.recordedAt = 99
    await recorded
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      records: [
        { originalTransportResult: { outcome: 'applied', recordedAt: 20 } },
      ],
    })
    const pending = store.recordOriginalTransportResult({
      context: caller,
      attempt: next.attempt,
      handle,
      result: { outcome: 'applied', recordedAt: 20 },
    })
    caller.account_id = other
    await expect(pending).rejects.toThrow()
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      records: [
        { originalTransportResult: { outcome: 'applied', recordedAt: 20 } },
      ],
    })
  })
})
