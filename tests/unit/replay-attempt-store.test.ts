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
describe('atomic original handoff preparation', () => {
  it('returns an opaque handle only after commit, stores its hash and preserves prepared bytes', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const next = await pendingAttempt()
    const original = canonicalize(next)
    db.abort()
    let handoffs = 0
    await expect(
      store.prepareReplayHandoff(next, 10).then(() => {
        handoffs++
      }),
    ).rejects.toThrow()
    expect(handoffs).toBe(0)
    db.resume()
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'available',
      records: [],
    })
    const { handle } = await store.prepareReplayHandoff(next, 10)
    expect(handle).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const loaded = await store.loadReplayAttempts(context)
    expect(loaded).toEqual({
      status: 'available',
      records: [
        {
          version: 2,
          prepared: next,
          handoff_sha256: await replaySha256(handle),
          originalTransportResult: null,
          unknownEvidence: false,
          evidence: null,
          receipt: null,
        },
      ],
    })
    expect(canonicalize(loaded)).not.toContain(handle)
    expect(canonicalize(next)).toBe(original)
    await expect(store.prepareReplayHandoff(next, 10)).rejects.toThrow()
    await store.persistReplayAttempt(next, 11)
    expect(await store.loadReplayAttempts(context)).toEqual(loaded)
  })
  it('requires pending and a verified context commitment, and never upgrades correlation rows', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    for (const originalOutcome of [
      'applied',
      'not-sent',
      'outcome-unknown',
    ] as const)
      await expect(
        store.prepareReplayHandoff(
          await pendingAttempt({ originalOutcome }),
          10,
        ),
      ).rejects.toThrow()
    const next = await pendingAttempt()
    await expect(
      store.prepareReplayHandoff(
        { ...next, contextCommitment: 'e'.repeat(64) },
        10,
      ),
    ).rejects.toThrow()
    await store.persistReplayAttempt(next, 10)
    await store.persistReplayAttempt(next, 11)
    await expect(store.prepareReplayHandoff(next, 12)).rejects.toThrow()
    await expect(
      store.recordOriginalTransportResult({
        context,
        attempt: next.attempt,
        handle: 'a'.repeat(43),
        result: { outcome: 'applied', recordedAt: 12 },
      }),
    ).rejects.toThrow()
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'available',
      records: [{ prepared: next, evidence: null, receipt: null }],
    })
  })
  it('admits exactly one racing same-printer preparation and keeps two printers independent', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const first = await pendingAttempt()
    const second = await pendingAttempt({
      attempt: { ...first.attempt, cmd_id: other },
    })
    const raced = await Promise.allSettled([
      store.prepareReplayHandoff(first, 10),
      store.prepareReplayHandoff(second, 10),
    ])
    expect(raced.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
    const winner = raced[0]?.status === 'fulfilled' ? first : second
    const printer2 = await pendingAttempt({
      context: { ...context, printer_key: 'printer-2' },
      attempt: {
        ...first.attempt,
        printer_key: 'printer-2',
        cmd_id: '33333333-3333-4333-8333-333333333333',
      },
    })
    const otherHandle = await store.prepareReplayHandoff(printer2, 10)
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      status: 'available',
      records: [{ prepared: winner }],
    })
    expect(await store.loadReplayAttempts(printer2.context)).toMatchObject({
      status: 'available',
      records: [{ prepared: printer2 }],
    })
    await store.recordOriginalTransportResult({
      context: printer2.context,
      attempt: printer2.attempt,
      handle: otherHandle.handle,
      result: { outcome: 'outcome-unknown', recordedAt: 20 },
    })
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      status: 'available',
      records: [{ originalTransportResult: null }],
    })
    await store.recordReplayEvidence(context, winner.attempt, evidence)
    await store.recordReplayInspection(context, {
      ...receipt,
      attempt: winner.attempt,
    })
    expect(await store.loadReplayAttempts(printer2.context)).toMatchObject({
      records: [
        {
          originalTransportResult: { outcome: 'outcome-unknown' },
          receipt: null,
        },
      ],
    })
  })
  for (const outcome of ['applied', 'not-sent', 'outcome-unknown'] as const) {
    it(`records first ${outcome} once, rejects forged selectors and conflicting settlement`, async () => {
      const db = database()
      const store = createReplayAttemptStore(db.factory)
      const next = await pendingAttempt()
      const { handle } = await store.prepareReplayHandoff(next, 10)
      const input = {
        context,
        attempt: next.attempt,
        handle,
        result: { outcome, recordedAt: 20 },
      }
      for (const invalid of [
        { ...input, handle: 'x'.repeat(43) },
        {
          ...input,
          attempt: { ...input.attempt, command_wire_sha256: 'e'.repeat(64) },
        },
        { ...input, attempt: { ...input.attempt, cmd_id: other } },
        { ...input, context: { ...context, account_id: other } },
        { ...input, context: { ...context, key_id: other } },
        { ...input, context: { ...context, epoch: 'stale' } },
      ])
        await expect(
          store.recordOriginalTransportResult(invalid),
        ).rejects.toThrow()
      await store.recordOriginalTransportResult(input)
      await store.recordOriginalTransportResult(input)
      const before = await store.loadReplayAttempts(context)
      await expect(
        store.recordOriginalTransportResult({
          ...input,
          result: {
            outcome: outcome === 'applied' ? 'not-sent' : 'applied',
            recordedAt: 20,
          },
        }),
      ).rejects.toThrow()
      await expect(
        store.recordOriginalTransportResult({
          ...input,
          result: { outcome, recordedAt: 21 },
        }),
      ).rejects.toThrow()
      expect(await store.loadReplayAttempts(context)).toEqual(before)
      expect(before).toMatchObject({
        records: [
          {
            prepared: next,
            originalTransportResult: { outcome, recordedAt: 20 },
          },
        ],
      })
      const again = await pendingAttempt({
        attempt: { ...next.attempt, cmd_id: other },
      })
      if (outcome === 'outcome-unknown')
        await expect(
          store.prepareReplayHandoff(again, 900_000),
        ).rejects.toThrow()
      else {
        await store.prepareReplayHandoff(again, 600_020)
        expect(await store.loadReplayAttempts(context)).toMatchObject({
          records: [{ prepared: again }],
        })
      }
    })
  }
  it('lost result persistence leaves pending and refuses another handoff', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const next = await pendingAttempt()
    const { handle } = await store.prepareReplayHandoff(next, 10)
    db.abort()
    await expect(
      store.recordOriginalTransportResult({
        context,
        attempt: next.attempt,
        handle,
        result: { outcome: 'applied', recordedAt: 20 },
      }),
    ).rejects.toThrow()
    db.resume()
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      records: [{ originalTransportResult: null }],
    })
    await expect(
      store.prepareReplayHandoff(
        await pendingAttempt({ attempt: { ...next.attempt, cmd_id: other } }),
        900_000,
      ),
    ).rejects.toThrow()
  })
})
