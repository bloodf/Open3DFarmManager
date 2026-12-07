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
    snapshot: () => structuredClone(rows),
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

describe('monotonic replay evidence and context liveness', () => {
  it('finishes unknown evidence once and accepts only the exact inspection without rewriting the original', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    await store.persistReplayAttempt(prepared, 10)
    await store.recordReplayEvidence(context, prepared.attempt, {
      ...evidence,
      finished_at: null,
    })
    await store.recordReplayEvidence(context, prepared.attempt, evidence)
    await expect(
      store.recordReplayInspection(context, {
        ...receipt,
        attempt: { ...prepared.attempt, cmd_id: other },
      }),
    ).rejects.toThrow()
    await store.recordReplayInspection(context, receipt)
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'available',
      records: [{ prepared, evidence, receipt }],
    })
  })

  for (const outcome of ['applied', 'not-sent'] as const) {
    for (const originalOutcome of ['pending', 'outcome-unknown'] as const) {
      it(`stores ${outcome} history for ${originalOutcome} without releasing the local hold`, async () => {
        const db = database()
        const store = createReplayAttemptStore(db.factory)
        const original = { ...prepared, originalOutcome }
        const terminal = { ...evidence, outcome }
        await store.persistReplayAttempt(original, 10)
        await store.recordReplayEvidence(context, original.attempt, {
          ...evidence,
          finished_at: null,
        })
        await store.recordReplayEvidence(context, original.attempt, terminal)
        await expect(
          store.recordReplayInspection(context, {
            ...receipt,
            inspected_at: 19,
          }),
        ).rejects.toThrow()
        await store.persistReplayAttempt(
          { ...original, attempt: { ...original.attempt, cmd_id: other } },
          900_000,
        )
        expect(await store.loadReplayAttempts(context)).toEqual({
          status: 'available',
          records: [
            { prepared: original, evidence: terminal, receipt: null },
            {
              prepared: {
                ...original,
                attempt: { ...original.attempt, cmd_id: other },
              },
              evidence: null,
              receipt: null,
            },
          ],
        })
      })
    }
  }

  it('freezes every finished outcome, permits identical evidence, and rolls back all conflicts', async () => {
    for (const outcome of ['outcome-unknown', 'applied', 'not-sent'] as const) {
      const db = database()
      const store = createReplayAttemptStore(db.factory)
      await store.persistReplayAttempt(prepared, 10)
      const initial = { ...evidence, finished_at: null }
      await store.recordReplayEvidence(context, prepared.attempt, initial)
      await store.recordReplayEvidence(context, prepared.attempt, initial)
      const before = db.snapshot()
      for (const invalid of [
        { ...evidence, claimed_at: 11 },
        { ...evidence, finished_at: 9 },
        { ...initial, claimed_at: 11 },
      ]) {
        await expect(
          store.recordReplayEvidence(context, prepared.attempt, invalid),
        ).rejects.toThrow()
        expect(db.snapshot()).toEqual(before)
      }
      const terminal = { ...evidence, outcome }
      await store.recordReplayEvidence(context, prepared.attempt, terminal)
      await store.recordReplayEvidence(context, prepared.attempt, terminal)
      const committed = db.snapshot()
      for (const invalid of [
        initial,
        { ...terminal, claimed_at: 11 },
        { ...terminal, finished_at: 21 },
        {
          ...terminal,
          outcome:
            outcome === 'applied'
              ? ('not-sent' as const)
              : ('applied' as const),
        },
      ]) {
        await expect(
          store.recordReplayEvidence(context, prepared.attempt, invalid),
        ).rejects.toThrow()
        expect(db.snapshot()).toEqual(committed)
      }
    }
  })

  it('publishes evidence only after commit and retains the prior evidence on abort', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    await store.persistReplayAttempt(prepared, 10)
    const initial = { ...evidence, finished_at: null }
    await store.recordReplayEvidence(context, prepared.attempt, initial)
    db.abort()
    await expect(
      store.recordReplayEvidence(context, prepared.attempt, evidence),
    ).rejects.toThrow()
    expect(db.snapshot()).toEqual([
      { prepared, evidence: initial, receipt: null },
    ])
    db.resume()
    await store.recordReplayEvidence(context, prepared.attempt, evidence)
    expect(db.snapshot()).toEqual([{ prepared, evidence, receipt: null }])
  })

  it('isolates unresolved attempts across account, browser and origin partitions', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    await store.persistReplayAttempt(prepared, 10)
    for (const foreign of [
      { ...context, account_id: other },
      { ...context, browser_thumbprint: 'b'.repeat(42) + 'A' },
      { ...context, origin: 'https://other.example' },
    ]) {
      expect(await store.loadReplayAttempts(foreign)).toEqual({
        status: 'available',
        records: [],
      })
      await expect(
        store.recordReplayEvidence(foreign, prepared.attempt, evidence),
      ).rejects.toThrow()
      await expect(
        store.recordReplayInspection(foreign, receipt),
      ).rejects.toThrow()
    }
    expect(db.snapshot()).toEqual([{ prepared, evidence: null, receipt: null }])
  })

  it('keeps unresolved old contexts blocking while resolved history stays in its exact scope', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const selected = { ...context, assignment_id: other, epoch: 'session-2' }
    const next = {
      ...prepared,
      context: selected,
      attempt: { ...prepared.attempt, assignment_id: other, cmd_id: other },
    }
    await store.persistReplayAttempt(prepared, 10)
    await expect(store.persistReplayAttempt(next, 11)).rejects.toThrow()
    expect(await store.loadReplayAttempts(selected)).toEqual({
      status: 'unavailable',
    })
    await store.recordReplayEvidence(context, prepared.attempt, evidence)
    await store.recordReplayInspection(context, receipt)
    expect(await store.loadReplayAttempts(selected)).toEqual({
      status: 'available',
      records: [],
    })
    // Retained resolved history is readable only in its exact context.
    expect(await store.loadReplayAttempts(context)).toEqual({
      status: 'available',
      records: [{ prepared, evidence, receipt }],
    })
    await store.persistReplayAttempt(next, 600_029)
    expect(db.snapshot()).toEqual([
      { prepared, evidence, receipt },
      { prepared: next, evidence: null, receipt: null },
    ])
    await store.persistReplayAttempt(next, 600_030)
    expect(db.snapshot()).toEqual([
      { prepared: next, evidence: null, receipt: null },
    ])
  })

  it('prunes only resolved rows in the principal partition and preserves unresolved capacity on abort', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const foreign = {
      ...prepared,
      context: { ...context, account_id: other },
      attempt: { ...prepared.attempt, account_id: other, cmd_id: other },
    }
    const foreignReceipt = { ...receipt, attempt: foreign.attempt }
    db.seed([
      { prepared, evidence, receipt },
      { prepared: foreign, evidence, receipt: foreignReceipt },
    ])
    const next = {
      ...prepared,
      attempt: {
        ...prepared.attempt,
        cmd_id: '33333333-3333-4333-8333-333333333333',
      },
    }
    db.abort()
    const before = db.snapshot()
    await expect(store.persistReplayAttempt(next, 600_030)).rejects.toThrow()
    expect(db.snapshot()).toEqual(before)
    db.resume()
    await store.persistReplayAttempt(next, 600_030)
    expect(db.snapshot()).toEqual([
      { prepared: foreign, evidence, receipt: foreignReceipt },
      { prepared: next, evidence: null, receipt: null },
    ])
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
    expect(db.snapshot()).toEqual(rows)
  })
})

describe('original handoff result resolution', () => {
  for (const variant of ['v1', 'v2'] as const) {
    for (const outcome of ['applied', 'not-sent'] as const) {
      it(`accepts exact inspection after ${variant} unknown advances to ${outcome}`, async () => {
        const db = database()
        const store = createReplayAttemptStore(db.factory)
        const original =
          variant === 'v1'
            ? prepared
            : {
                ...prepared,
                originalOutcome: 'pending' as const,
                contextCommitment: await replaySha256(canonicalize(context)),
              }
        let handle: string | undefined
        if (variant === 'v1') await store.persistReplayAttempt(original, 10)
        else {
          handle = (await store.prepareReplayHandoff(original, 10)).handle
          await store.recordOriginalTransportResult({
            context,
            attempt: original.attempt,
            handle,
            result: { outcome: 'outcome-unknown', recordedAt: 20 },
          })
        }
        await store.recordReplayEvidence(context, original.attempt, {
          ...evidence,
          finished_at: null,
        })
        const terminal = { ...evidence, outcome }
        await expect(
          store.recordReplayEvidence(context, original.attempt, {
            ...terminal,
            claimed_at: 11,
          }),
        ).rejects.toThrow()
        await store.recordReplayEvidence(context, original.attempt, terminal)
        const held = db.snapshot()
        const next = {
          ...original,
          originalOutcome: 'pending' as const,
          contextCommitment: await replaySha256(canonicalize(context)),
          attempt: { ...original.attempt, cmd_id: other },
        }
        await expect(
          store.prepareReplayHandoff(next, 900_000),
        ).rejects.toThrow()
        for (const invalid of [
          { ...receipt, attempt: { ...receipt.attempt, account_id: other } },
          {
            ...receipt,
            attempt: {
              ...receipt.attempt,
              command_wire_sha256: 'e'.repeat(64),
            },
          },
          { ...receipt, attempt: { ...receipt.attempt, cmd_id: other } },
          { ...receipt, inspected_at: 19 },
          { ...receipt, original_outcome: 'applied' },
        ]) {
          await expect(
            store.recordReplayInspection(context, invalid as typeof receipt),
          ).rejects.toThrow()
          expect(db.snapshot()).toEqual(held)
        }
        await expect(
          store.recordReplayInspection({ ...context, key_id: other }, receipt),
        ).rejects.toThrow()
        expect(db.snapshot()).toEqual(held)
        await store.recordReplayInspection(context, receipt)
        const resolved = db.snapshot()
        await store.recordReplayInspection(context, receipt)
        expect(db.snapshot()).toEqual(resolved)
        await expect(
          store.recordReplayInspection(context, {
            ...receipt,
            inspection_id: other,
          }),
        ).rejects.toThrow()
        await expect(
          store.recordReplayEvidence(context, original.attempt, {
            ...terminal,
            finished_at: 21,
          }),
        ).rejects.toThrow()
        if (handle)
          await expect(
            store.recordOriginalTransportResult({
              context,
              attempt: original.attempt,
              handle,
              result: { outcome: 'applied', recordedAt: 20 },
            }),
          ).rejects.toThrow()
        expect(db.snapshot()).toEqual(resolved)
        expect(await store.loadReplayAttempts(context)).toMatchObject({
          status: 'available',
          records: [{ prepared: original, evidence: terminal, receipt }],
        })
        await store.prepareReplayHandoff(next, 31)
      })
    }
  }

  it('historical applied cannot release pending or a recorded unknown, even after retention', async () => {
    for (const settleUnknown of [false, true]) {
      const db = database()
      const store = createReplayAttemptStore(db.factory)
      const next = {
        ...prepared,
        originalOutcome: 'pending' as const,
        contextCommitment: await replaySha256(canonicalize(context)),
      }
      const { handle } = await store.prepareReplayHandoff(next, 10)
      if (settleUnknown)
        await store.recordOriginalTransportResult({
          context,
          attempt: next.attempt,
          handle,
          result: { outcome: 'outcome-unknown', recordedAt: 20 },
        })
      await store.recordReplayEvidence(context, next.attempt, {
        outcome: 'applied',
        claimed_at: 10,
        finished_at: 30,
      })
      await expect(
        store.prepareReplayHandoff(
          { ...next, attempt: { ...next.attempt, cmd_id: other } },
          900_000,
        ),
      ).rejects.toThrow()
      expect(await store.loadReplayAttempts(context)).toMatchObject({
        records: [
          {
            prepared: next,
            originalTransportResult: settleUnknown
              ? { outcome: 'outcome-unknown', recordedAt: 20 }
              : null,
            receipt: null,
          },
        ],
      })
    }
  })
  it('retains contradictory unknown evidence when history later says applied and the original result is definitive', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const next = {
      ...prepared,
      originalOutcome: 'pending' as const,
      contextCommitment: await replaySha256(canonicalize(context)),
    }
    const { handle } = await store.prepareReplayHandoff(next, 10)
    await store.recordReplayEvidence(context, next.attempt, {
      ...evidence,
      finished_at: null,
    })
    await store.recordReplayEvidence(context, next.attempt, {
      outcome: 'applied',
      claimed_at: 10,
      finished_at: 30,
    })
    await store.recordOriginalTransportResult({
      context,
      attempt: next.attempt,
      handle,
      result: { outcome: 'applied', recordedAt: 40 },
    })
    await expect(
      store.prepareReplayHandoff(
        { ...next, attempt: { ...next.attempt, cmd_id: other } },
        900_000,
      ),
    ).rejects.toThrow()
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      records: [
        {
          unknownEvidence: true,
          originalTransportResult: { outcome: 'applied', recordedAt: 40 },
        },
      ],
    })
  })
  it('still refuses key, epoch and same-printer agent/assignment divergence while allowing exact recovery', async () => {
    const db = database()
    const store = createReplayAttemptStore(db.factory)
    const next = {
      ...prepared,
      originalOutcome: 'pending' as const,
      contextCommitment: await replaySha256(canonicalize(context)),
    }
    await store.prepareReplayHandoff(next, 10)
    for (const changed of [
      { ...context, key_id: other },
      { ...context, epoch: 'stale' },
      { ...context, agent_id: other },
      { ...context, assignment_id: other },
    ]) {
      expect(await store.loadReplayAttempts(changed)).toEqual({
        status: 'unavailable',
      })
      const { epoch: _epoch, ...binding } = changed
      await expect(
        store.prepareReplayHandoff(
          {
            ...next,
            context: changed,
            contextCommitment: await replaySha256(canonicalize(changed)),
            attempt: { ...next.attempt, ...binding, cmd_id: other },
          },
          10,
        ),
      ).rejects.toThrow()
    }
    await store.recordReplayEvidence(context, next.attempt, evidence)
    await store.recordReplayInspection(context, receipt)
    expect(await store.loadReplayAttempts(context)).toMatchObject({
      status: 'available',
      records: [{ receipt }],
    })
  })
})
