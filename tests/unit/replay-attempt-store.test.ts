import { describe, expect, it } from 'vitest'
import {
  createReplayAttemptStore,
  type ReplayAttempt,
} from '../../apps/farm/app/utils/replay-attempt-store'

// Controlled IDB transaction boundary. Writes become visible only at transaction commit.
function database() {
  let rows: unknown[] = []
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
                  queueMicrotask(() => {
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
      queueMicrotask(() => {
        Object.assign(request, { result: db })
        request.onsuccess?.({} as Event)
      })
      return request
    },
  } as unknown as IDBFactory
  return {
    factory,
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

describe('inactive replay attempt persistence', () => {
  it('survives a store reload and preserves immutable unknown separately from evidence and receipt', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    await store.persistReplayAttempt(prepared, 10)
    await store.recordReplayEvidence(context, prepared.attempt, evidence)
    await store.recordReplayInspection(context, receipt)
    await expect(
      store.recordReplayInspection(context, {
        ...receipt,
        inspection_id: other,
      }),
    ).rejects.toThrow()
    const loaded = await createReplayAttemptStore(
      db.factory,
    ).loadReplayAttempts(context)
    expect(loaded).toMatchObject({
      status: 'available',
      records: [{ prepared, evidence, receipt }],
    })
    await expect(
      store.persistReplayAttempt(
        { ...prepared, contextCommitment: 'e'.repeat(64) },
        40,
      ),
    ).rejects.toThrow()
  })
  it('rejects abort after successful requests without committing', async () => {
    const db = database()
    db.abort()
    await expect(
      createReplayAttemptStore(db.factory).persistReplayAttempt(prepared, 10),
    ).rejects.toThrow()
    db.resume()
    expect(
      await createReplayAttemptStore(db.factory).loadReplayAttempts(context),
    ).toEqual({ status: 'available', records: [] })
  })
  it('fails closed for stale epochs, contexts, corrupt and unavailable storage; partitions foreign principals', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    await store.persistReplayAttempt(prepared, 10)
    expect(
      await store.loadReplayAttempts({ ...context, epoch: 'stale' }),
    ).toEqual({ status: 'unavailable' })
    expect(
      await store.loadReplayAttempts({ ...context, assignment_id: other }),
    ).toEqual({ status: 'unavailable' })
    expect(
      await store.loadReplayAttempts({ ...context, account_id: other }),
    ).toEqual({ status: 'available', records: [] })
    await expect(
      store.recordReplayInspection({ ...context, account_id: other }, receipt),
    ).rejects.toThrow()
    db.corrupt()
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'unavailable',
    })
    db.unavailable()
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'unavailable',
    })
  })
  it('refuses capacity without evicting unresolved unknown, and expires only resolved history', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      prepared: {
        ...prepared,
        attempt: {
          ...prepared.attempt,
          cmd_id: `${i.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`,
        },
      },
      evidence: null,
      receipt: null,
    }))
    db.seed(rows)
    await expect(
      store.persistReplayAttempt(prepared, 900_000),
    ).rejects.toThrow()
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      records: rows,
    })
    db.seed([{ prepared, evidence, receipt }])
    await store.persistReplayAttempt(
      { ...prepared, attempt: { ...prepared.attempt, cmd_id: other } },
      600_030,
    )
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      records: [{ prepared: { attempt: { cmd_id: other } } }],
    })
  })
  it('rejects extra secret fields and an inspection without committed unknown evidence', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    await expect(
      store.persistReplayAttempt(
        { ...prepared, wire: 'secret' } as ReplayAttempt,
        10,
      ),
    ).rejects.toThrow()
    await store.persistReplayAttempt(prepared, 10)
    await expect(
      store.recordReplayInspection(context, receipt),
    ).rejects.toThrow()
  })
})
