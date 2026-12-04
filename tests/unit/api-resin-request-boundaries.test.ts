import { describe, expect, test } from 'vitest'
import {
  resinLedgerListQuery,
  resinLedgerRecordBody,
} from '../../apps/farm/server/utils/resin-ledger/request.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const film = { kind: 'film', layers: 3, source: 'manual' }
const listQuery = { farmId, printerKey: 'k1' }
const recordBody = { farmId, printerKey: 'k1', entry: film }

const lists = (input: unknown) => resinLedgerListQuery.safeParse(input).success
const records = (input: unknown) =>
  resinLedgerRecordBody.safeParse(input).success
const recordsEntry = (entry: unknown) => records({ ...recordBody, entry })

describe('resin ledger request identity', () => {
  test('a write needs one well-formed farm identity', () => {
    for (const bad of [undefined, null, '', 'nope', ` ${farmId}`, [farmId]])
      expect(records({ ...recordBody, farmId: bad })).toBe(false)
  })
  test('the printer key is required and bounded on reads and writes', () => {
    for (const key of ['k', 'k'.repeat(128)]) {
      expect(lists({ ...listQuery, printerKey: key })).toBe(true)
      expect(records({ ...recordBody, printerKey: key })).toBe(true)
    }
    for (const key of [undefined, null, '', 'k'.repeat(129), 1]) {
      expect(lists({ ...listQuery, printerKey: key })).toBe(false)
      expect(records({ ...recordBody, printerKey: key })).toBe(false)
    }
  })
  test('the printer key is matched exactly, never trimmed or case-folded', () => {
    const printerKey = ' Printer A '
    expect(resinLedgerListQuery.parse({ farmId, printerKey })).toEqual({
      farmId,
      printerKey,
    })
    expect(
      resinLedgerRecordBody.parse({ ...recordBody, printerKey }).printerKey,
    ).toBe(printerKey)
  })
  test('repeated or extra query parameters are refused, not picked from', () => {
    expect(lists({ ...listQuery, farmId: [farmId, farmId] })).toBe(false)
    expect(lists({ ...listQuery, printerKey: ['k1', 'k2'] })).toBe(false)
    expect(lists({ ...listQuery, accountId: 'a1' })).toBe(false)
  })
})

describe('resin ledger write entries', () => {
  test('no entry kind can claim reported provenance or omit it', () => {
    for (const entry of [
      { kind: 'vat', name: 'A' },
      { kind: 'bottle', name: 'A', volumeMl: null },
      { kind: 'volume', target: 'vat', name: 'A', volumeMl: 1 },
      { kind: 'film', layers: 1 },
      { kind: 'lcd', hours: 1 },
    ]) {
      expect(recordsEntry({ ...entry, source: 'manual' })).toBe(true)
      expect(recordsEntry({ ...entry, source: 'reported' })).toBe(false)
      expect(recordsEntry(entry)).toBe(false)
    }
  })
  test('the server owns record identity, time and author', () => {
    for (const extra of [{ id: 'e1' }, { recordedAt: 1 }, { recordedBy: 'a1' }])
      expect(recordsEntry({ ...film, ...extra })).toBe(false)
  })
  test('an explicitly unknown bottle volume survives; an omitted or textual one does not', () => {
    const bottle = { kind: 'bottle', name: 'A', source: 'manual' }
    expect(
      resinLedgerRecordBody.parse({
        ...recordBody,
        entry: { ...bottle, volumeMl: null },
      }).entry,
    ).toEqual({ ...bottle, volumeMl: null })
    expect(recordsEntry(bottle)).toBe(false)
    expect(recordsEntry({ ...bottle, volumeMl: '10' })).toBe(false)
  })
  test('a JSON number that overflows to Infinity is not a reading', () => {
    const entry: unknown = JSON.parse(
      '{"kind":"lcd","hours":1e999,"source":"manual"}',
    )
    expect(recordsEntry(entry)).toBe(false)
  })
})
