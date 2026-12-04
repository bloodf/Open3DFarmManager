import { describe, expect, test } from 'vitest'
import {
  distinctMaterials,
  estimateAfterUse,
  extractApiError,
  filamentDisplayTitle,
  formatIsoDate,
  formatPrice,
  formatSpoolLength,
  formatSpoolWeight,
  spoolBaseWeight,
  spoolRemainingPercent,
  spoolTareWeight,
} from '../../apps/farm/app/utils/spool-library-format.ts'
import type {
  FilamentItem,
  SpoolItem,
} from '../../apps/farm/app/utils/spool-library-types.ts'

const filament: FilamentItem = {
  id: 3,
  registered: '2026-11-20T12:00:00Z',
  material: 'PLA',
  density: 1.24,
  diameter: 1.75,
  weight: 1000,
  spool_weight: 200,
  extra: {},
}

const spool: SpoolItem = {
  id: 9,
  registered: '2026-11-20T12:00:00Z',
  filament,
  used_weight: 250,
  remaining_weight: 750,
  used_length: 0,
  archived: false,
  extra: {},
}

/** Intl separates value and unit with a non-breaking space. */
const plain = (label: string) => label.replace(/\s/g, ' ')

const unknownNumbers = [
  null,
  undefined,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  '100' as unknown as number,
]

describe('numeric labels', () => {
  test('never turn a missing or non-finite value into an amount', () => {
    for (const value of unknownNumbers) {
      expect(formatSpoolWeight(value)).toBe('—')
      expect(formatSpoolLength(value)).toBe('—')
      expect(formatPrice(value)).toBe('—')
    }
  })

  test('keep zero distinct from missing, without a negative sign', () => {
    for (const zero of [0, -0]) {
      expect(plain(formatSpoolWeight(zero))).toBe('0 g')
      expect(formatSpoolLength(zero)).toBe('0 m')
      expect(formatPrice(zero)).toBe('0,00')
    }
  })

  test('drop the sign of values that round to zero', () => {
    expect(plain(formatSpoolWeight(-0.01))).toBe('0 g')
    expect(formatSpoolLength(-1)).toBe('0 m')
    expect(formatPrice(-0.001)).toBe('0,00')
  })

  test('keep the sign and pt-BR separators of real amounts', () => {
    expect(plain(formatSpoolWeight(-0.1))).toBe('-0,1 g')
    expect(formatSpoolLength(-100)).toBe('-0,1 m')
    expect(formatPrice(-0.01)).toBe('-0,01')
    expect(formatSpoolLength(1_234_500)).toBe('1.234,5 m')
    expect(formatPrice(1234.5)).toBe('1.234,50')
  })
})

describe('date labels', () => {
  test('show a dash for missing or unreadable dates', () => {
    for (const value of [null, undefined, '', 'ontem', 'constructor'])
      expect(formatIsoDate(value)).toBe('—')
  })

  test('format real dates, including the epoch, in pt-BR order', () => {
    expect(formatIsoDate('2026-11-20T12:00:00Z')).toMatch(
      /^20\/11\/(20)?26,? 09:00$/,
    )
    expect(formatIsoDate('1970-01-01T00:00:00Z')).toMatch(
      /^31\/12\/(19)?69,? 21:00$/,
    )
  })
})

describe('weight sources', () => {
  test('respect an explicit zero and fall back only when absent', () => {
    const zero = { ...spool, initial_weight: 0, spool_weight: 0 }
    expect(spoolBaseWeight(zero)).toBe(0)
    expect(spoolTareWeight(zero)).toBe(0)
    expect(spoolRemainingPercent(zero)).toBeNull()

    expect(spoolBaseWeight(spool)).toBe(1000)
    expect(spoolTareWeight(spool)).toBe(200)

    const { weight: _w, spool_weight: _s, ...bare } = filament
    expect(spoolBaseWeight({ ...spool, filament: bare })).toBeNull()
    expect(spoolTareWeight({ ...spool, filament: bare })).toBeNull()
    expect(spoolRemainingPercent({ ...spool, filament: bare })).toBeNull()
  })
})

describe('use preview', () => {
  test('gives no estimate for a zero or non-finite amount', () => {
    for (const amount of [0, -0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(estimateAfterUse(spool, 'weight', amount)).toBeNull()
      expect(estimateAfterUse(spool, 'length', amount)).toBeNull()
    }
  })

  test('leaves the remaining weight unknown without a base weight', () => {
    const { weight: _w, ...bare } = filament
    expect(
      estimateAfterUse({ ...spool, filament: bare }, 'weight', -50),
    ).toEqual({ deltaGrams: -50, nextRemaining: null })
  })

  test('stops a refund at zero used weight, as the server does', () => {
    expect(estimateAfterUse(spool, 'weight', -100)?.nextRemaining).toBe(850)
    expect(estimateAfterUse(spool, 'weight', -250)?.nextRemaining).toBe(1000)
    expect(estimateAfterUse(spool, 'weight', -300)).toEqual({
      deltaGrams: -300,
      nextRemaining: 1000,
    })
    expect(estimateAfterUse(spool, 'length', -1_000_000)?.nextRemaining).toBe(
      1000,
    )
  })
})

describe('names and fallback messages', () => {
  const names = ['__proto__', 'constructor', 'toString']

  test('treats prototype property names as ordinary text', () => {
    expect(
      distinctMaterials(
        [...names, ...names].map((material) => ({ material })),
      ).sort(),
    ).toEqual([...names].sort())
    for (const name of names)
      expect(filamentDisplayTitle({ ...filament, name })).toBe(name)
  })

  test('uses the pt-BR fallback when there is no usable server message', () => {
    const fallback = 'Não foi possível carregar as bobinas.'
    for (const cause of [
      null,
      undefined,
      'constructor',
      new Error('Failed to fetch'),
      { data: '<html>' },
      { data: { message: '   ' } },
      { data: { message: 0 } },
    ])
      expect(extractApiError(cause, fallback)).toEqual({
        message: fallback,
        problems: [],
      })
    expect(extractApiError({ statusCode: '500' }, fallback)).toEqual({
      message: fallback,
      problems: [],
    })
  })
})
