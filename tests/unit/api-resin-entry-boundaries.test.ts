// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from 'vitest'
import { resinLedgerEntry } from '../../apps/farm/server/utils/resin-ledger/entry.ts'

const accepts = (input: unknown) => resinLedgerEntry.safeParse(input).success
const manual = { source: 'manual' }
const vat = { ...manual, kind: 'vat', name: 'Cuba' }
const bottle = { ...manual, kind: 'bottle', name: 'A', volumeMl: 1 }
const volume = {
  ...manual,
  kind: 'volume',
  target: 'vat',
  name: 'A',
  volumeMl: 1,
}
const film = { ...manual, kind: 'film', layers: 1 }
const lcd = { ...manual, kind: 'lcd', hours: 1 }

const quantities = [
  ['bottle', bottle, 'volumeMl'],
  ['volume', volume, 'volumeMl'],
  ['film', film, 'layers'],
  ['lcd', lcd, 'hours'],
] as const

describe('resin ledger entry boundaries', () => {
  test.each([vat, bottle, volume])(
    '$kind identity is trimmed before its 1 to 128 length limit',
    (entry) => {
      const longest = 'x'.repeat(128)
      expect(
        resinLedgerEntry.parse({ ...entry, name: `  ${longest}\n` }),
      ).toEqual({ ...entry, name: longest })
      expect(accepts({ ...entry, name: `${longest}x` })).toBe(false)
      expect(accepts({ ...entry, name: ' \t\n ' })).toBe(false)
      expect(accepts({ ...entry, name: undefined })).toBe(false)
    },
  )

  // JSON.parse turns an oversized literal such as 1e400 into Infinity.
  test.each(quantities)(
    '%s refuses a %s that is not a finite non-negative number',
    (_, entry, field) => {
      for (const bad of [
        JSON.parse('1e400') as number,
        -Infinity,
        NaN,
        -1,
        '1',
        '',
        false,
      ])
        expect(accepts({ ...entry, [field]: bad }), String(bad)).toBe(false)
    },
  )

  test.each(quantities)('%s keeps a measured zero %s', (_, entry, field) => {
    expect(resinLedgerEntry.parse({ ...entry, [field]: 0 })).toEqual({
      ...entry,
      [field]: 0,
    })
  })

  test('never defaults an unsupplied reading', () => {
    // Only a bottle may state unknown, and it must do so with an explicit null.
    for (const [kind, entry, field] of quantities) {
      expect(accepts({ ...entry, [field]: undefined }), kind).toBe(false)
      expect(accepts({ ...entry, [field]: null }), kind).toBe(kind === 'bottle')
    }
  })

  test('film layers are whole and exactly representable', () => {
    const most = Number.MAX_SAFE_INTEGER
    expect(accepts({ ...film, layers: most })).toBe(true)
    expect(accepts({ ...film, layers: most + 1 })).toBe(false)
    expect(accepts({ ...film, layers: 0.5 })).toBe(false)
  })

  test('refuses an unidentified kind, target or provenance', () => {
    expect(accepts({ ...vat, kind: 'resin' })).toBe(false)
    expect(accepts({ ...volume, target: 'film' })).toBe(false)
    expect(accepts({ ...volume, target: undefined })).toBe(false)
    for (const entry of [vat, bottle, volume, film, lcd]) {
      expect(accepts({ ...entry, source: 'estimated' }), entry.kind).toBe(false)
      expect(accepts({ ...entry, source: undefined }), entry.kind).toBe(false)
    }
  })

  test("refuses another kind's reading instead of dropping it", () => {
    expect(accepts({ ...vat, volumeMl: 1 })).toBe(false)
    expect(accepts({ ...bottle, target: 'bottle' })).toBe(false)
    expect(accepts({ ...film, name: 'A' })).toBe(false)
    expect(accepts({ ...lcd, layers: 1 })).toBe(false)
  })
})
