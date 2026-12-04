import { describe, expect, test, vi } from 'vitest'
import type { Sql } from 'postgres'
import {
  listObservedSpools,
  spoolCursor,
} from '../../apps/farm/server/utils/integration-inventory-spools.ts'

const farmId = '00000000-0000-4000-8000-000000000011'
const connectorId = '00000000-0000-4000-8000-000000000012'
const serviceId = '00000000-0000-4000-8000-0000000000AB'

function recordingSql(rows: unknown[]) {
  const calls: unknown[][] = []
  const sql = vi.fn((_strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push(values)
    return Promise.resolve(rows)
  })
  return { sql: sql as unknown as Sql, calls, fn: sql }
}

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

function row(snapshot: Record<string, unknown>, index = 0, observedAt = 50) {
  return { farmId, connectorId, observedAt, snapshot, index }
}

describe('readable projection keeps unknown evidence unknown', () => {
  test('null and negative weights are preserved, not clamped or filled', async () => {
    const spools = [
      {
        spoolId: 3,
        name: null,
        material: null,
        colorHex: null,
        remainingGrams: null,
        location: null,
        archived: false,
      },
      {
        spoolId: 4,
        name: 'PETG',
        material: 'PETG',
        colorHex: '00ff00',
        remainingGrams: -25,
        location: null,
        archived: true,
      },
    ]
    const snapshot = {
      observedAt: 50,
      stale: true,
      total: 2,
      serviceId,
      spools,
    }
    const { sql } = recordingSql([row(snapshot, 0), row(snapshot, 1)])
    const page = await listObservedSpools(sql, {
      farmIds: [farmId],
      limit: 5,
      cursor: null,
    })
    expect(page.nextCursor).toBeNull()
    expect(page.data.map((item) => item.spool)).toEqual(spools)
    expect(page.data[0]!.spool).not.toHaveProperty('remainingPercent')
    expect(page.data.map((item) => [item.stale, item.partial])).toEqual([
      [true, false],
      [true, false],
    ])
  })
})

describe('identity isolation', () => {
  test('identity is lowercased and withheld when source or spool ID is unknown', async () => {
    const spool = {
      name: 'PLA',
      material: 'PLA',
      colorHex: null,
      remainingGrams: 10,
      location: null,
      archived: false,
    }
    const withService = {
      observedAt: 50,
      stale: false,
      total: 2,
      serviceId,
      spools: [{ ...spool, spoolId: 7 }, spool],
    }
    const withoutService = {
      observedAt: 50,
      stale: false,
      total: 1,
      spools: [{ ...spool, spoolId: 7 }],
    }
    const { sql } = recordingSql([
      row(withService, 0),
      row(withService, 1),
      row(withoutService, 0),
    ])
    const page = await listObservedSpools(sql, {
      farmIds: [farmId],
      limit: 3,
      cursor: null,
    })
    const lower = serviceId.toLowerCase()
    expect(page.data[0]).toMatchObject({
      serviceId: lower,
      spoolKey: `${lower}:7`,
    })
    for (const item of page.data.slice(1)) {
      expect(item).not.toHaveProperty('serviceId')
      expect(item).not.toHaveProperty('spoolKey')
    }
  })
})

describe('corrupt observations fail closed', () => {
  const valid = {
    observedAt: 50,
    stale: false,
    total: 1,
    spools: [
      {
        spoolId: 1,
        name: 'PLA',
        material: 'PLA',
        colorHex: null,
        remainingGrams: 1,
        location: null,
        archived: false,
      },
    ],
  }
  test.each([
    ['observedAt column disagrees with snapshot', row(valid, 0, 51)],
    ['ordinality outside the stored spool list', row(valid, 1)],
    ['snapshot fails the inventory schema', row({ ...valid, extra: 1 })],
  ])('%s', async (_name, bad) => {
    const { sql } = recordingSql([bad])
    await expect(
      listObservedSpools(sql, { farmIds: [farmId], limit: 1, cursor: null }),
    ).rejects.toThrow('Invalid inventory snapshot')
  })
})

describe('cursor boundaries', () => {
  const position = { farmId, connectorId, index: 7 }
  test('accepts the last valid slot and rejects out-of-range or malformed positions', () => {
    expect(spoolCursor(encode(position))).toEqual(position)
    for (const bad of [
      { ...position, index: 8 },
      { ...position, index: -1 },
      { ...position, index: 1.5 },
      { ...position, index: '1' },
      { ...position, farmId: 'not-a-uuid' },
      { ...position, connectorId: undefined },
      [farmId, connectorId, 0],
      null,
    ])
      expect(spoolCursor(encode(bad))).toBeNull()
    // Non-canonical base64url (padding, trailing bits) and oversized input.
    expect(spoolCursor(encode(position) + '=')).toBeNull()
    expect(spoolCursor('A'.repeat(513))).toBeNull()
    expect(spoolCursor('')).toBeNull()
  })

  test('invalid cursor never reaches the database', async () => {
    const { sql, fn } = recordingSql([])
    await expect(
      listObservedSpools(sql, {
        farmIds: [farmId],
        limit: 1,
        cursor: encode({ ...position, index: 8 }),
      }),
    ).rejects.toThrow('Invalid cursor')
    expect(fn).not.toHaveBeenCalled()
  })

  test('query is scoped to granted farms and resumes after the decoded position', async () => {
    const { sql, calls } = recordingSql([])
    const page = await listObservedSpools(sql, {
      farmIds: [farmId],
      limit: 2,
      cursor: encode({ ...position, index: 3 }),
    })
    expect(page).toEqual({ data: [], nextCursor: null })
    expect(calls).toEqual([[[farmId], farmId, farmId, connectorId, 3, 3]])
  })
})
