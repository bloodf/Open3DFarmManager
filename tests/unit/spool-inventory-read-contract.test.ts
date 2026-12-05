import { describe, expect, it } from 'vitest'
import {
  SpoolInventoryReadRequest,
  SpoolInventoryReadReply,
  SpoolReadRow,
  parseSpoolInventoryReadRequest,
  parseSpoolInventoryReadReply,
  compareSpoolReadReview,
} from '../../packages/farm-protocol/src/spool-inventory-read.ts'
const id = '11111111-1111-4111-8111-111111111111'
const scope = {
  farmId: id,
  agentId: id,
  assignmentId: id,
  printerKey: 'printer',
  serviceId: id,
}
const request = {
  v: 1,
  t: 'spool.read',
  requestId: id,
  ...scope,
  kind: 'page',
  search: '',
  cursor: null,
  limit: 2,
}
const row = {
  spoolId: 9,
  name: null,
  material: null,
  colorHex: null,
  remainingGrams: -2,
  location: null,
  archived: false,
}
describe('inactive inventory DTOs', () => {
  it('accepts literal strict page, current row and interval replies', () => {
    expect(parseSpoolInventoryReadRequest(JSON.stringify(request))).toEqual(
      request,
    )
    const current = {
      v: 1,
      t: 'spool.read',
      requestId: id,
      ...scope,
      kind: 'row',
      spoolId: 9,
    }
    expect(parseSpoolInventoryReadRequest(JSON.stringify(current))).toEqual(
      current,
    )
    const reply = {
      v: 1,
      t: 'spool.read.result',
      requestId: id,
      ...scope,
      result: {
        kind: 'page',
        observedFrom: 1,
        observedTo: 2,
        rows: [row],
        nextCursor: null,
      },
    }
    expect(parseSpoolInventoryReadReply(JSON.stringify(reply))).toEqual(reply)
    expect(
      SpoolInventoryReadReply.safeParse({
        ...reply,
        result: { ...reply.result, observedTo: 0 },
      }).success,
    ).toBe(false)
    expect(
      SpoolInventoryReadReply.safeParse({
        ...reply,
        result: { ...reply.result, rows: [row, row, row] },
      }).success,
    ).toBe(false)
  })
  it('rejects unknown fields, malformed scopes, hidden row fields and invalid IDs', () => {
    for (const key of ['url', 'authorization', 'observedAt', 'authorized'])
      expect(
        SpoolInventoryReadRequest.safeParse({ ...request, [key]: true })
          .success,
      ).toBe(false)
    for (const key of [
      'farmId',
      'agentId',
      'assignmentId',
      'serviceId',
      'requestId',
    ])
      expect(
        SpoolInventoryReadRequest.safeParse({ ...request, [key]: 'bad' })
          .success,
      ).toBe(false)
    for (const spoolId of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(SpoolReadRow.safeParse({ ...row, spoolId }).success).toBe(false)
    expect(SpoolReadRow.safeParse({ ...row, vendor: {} }).success).toBe(false)
    expect(
      SpoolReadRow.safeParse({ ...row, remainingPercent: Infinity }).success,
    ).toBe(false)
    for (const limit of [0, 3, 1.5])
      expect(
        SpoolInventoryReadRequest.safeParse({ ...request, limit }).success,
      ).toBe(false)
  })
  it('requires canonical literal searches and bounded escaped wire', () => {
    for (const search of [' x', 'x ', 'e\u0301', '\n', 'a'.repeat(65)])
      expect(
        SpoolInventoryReadRequest.safeParse({ ...request, search }).success,
      ).toBe(false)
    expect(
      SpoolInventoryReadRequest.safeParse({ ...request, search: '.*' }).success,
    ).toBe(true)
    expect(() => parseSpoolInventoryReadRequest(' '.repeat(2049))).toThrow()
    expect(() =>
      parseSpoolInventoryReadRequest(
        JSON.stringify(request).replace('"limit":2', '"limit":2,"limit":1'),
      ),
    ).toThrow()
    expect(
      SpoolInventoryReadRequest.safeParse({
        ...request,
        printerKey: '\u0001'.repeat(128),
        search: '😀'.repeat(32),
      }).success,
    ).toBe(true)
    const reply = {
      v: 1,
      t: 'spool.read.result',
      requestId: id,
      ...scope,
      printerKey: '\u0001'.repeat(128),
      result: {
        kind: 'page',
        observedFrom: 1,
        observedTo: 2,
        rows: [
          {
            ...row,
            name: '\u0001'.repeat(32),
            location: '\u0001'.repeat(32),
            material: '\u0001'.repeat(16),
          },
          {
            ...row,
            spoolId: 10,
            name: '\u0001'.repeat(32),
            location: '\u0001'.repeat(32),
            material: '\u0001'.repeat(16),
          },
        ],
        nextCursor: 'a'.repeat(43),
      },
    }
    expect(SpoolInventoryReadReply.safeParse(reply).success).toBe(false)
  })
  it('compares every displayed field without granting authority', () => {
    expect(compareSpoolReadReview(row, row)).toBe('equal')
    expect(compareSpoolReadReview(row, null)).toBe('absent')
    expect(compareSpoolReadReview(row, { ...row, archived: true })).toBe(
      'archived',
    )
    for (const changed of [
      { name: 'changed' },
      { material: 'PLA' },
      { colorHex: 'abcdef' },
      { remainingGrams: 1 },
      { remainingPercent: 50 },
      { location: 'A' },
      { spoolId: 8 },
    ])
      expect(compareSpoolReadReview(row, { ...row, ...changed })).toBe(
        'changed',
      )
  })
})
