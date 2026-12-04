import { describe, expect, test } from 'vitest'
import {
  recordFromRow,
  type ResinLedgerRow,
} from '../../apps/farm/server/utils/resin-ledger/record.ts'

const row = (fields: Record<string, unknown>) =>
  ({
    id: 'r1',
    recordedAt: 1,
    target: null,
    name: null,
    volumeMl: null,
    layers: null,
    hours: null,
    source: 'manual',
    ...fields,
  }) as ResinLedgerRow

describe('resin ledger stored row boundaries', () => {
  test.each(['wash', 'LCD', '', null, undefined])(
    'an unrecognized kind (%j) is never read as an LCD reading',
    (kind) => {
      expect(recordFromRow(row({ kind, hours: 12 }))).toBeNull()
    },
  )

  // A bottle is the only kind whose amount may be unknown: a corrupt amount
  // must drop the row, not turn into an unknown that replaces a known volume.
  test.each([
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    '500',
    undefined,
  ])('a bottle amount of %s is refused, not unknown', (volumeMl) => {
    expect(
      recordFromRow(row({ kind: 'bottle', name: 'B1', volumeMl })),
    ).toBeNull()
  })

  test('a stored film count that is not a whole safe number is refused', () => {
    for (const layers of [1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(recordFromRow(row({ kind: 'film', layers }))).toBeNull()
  })
})
