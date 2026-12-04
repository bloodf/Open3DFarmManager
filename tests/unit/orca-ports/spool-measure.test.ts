import { describe, expect, test } from 'vitest'
import { parseSpoolAmount } from '../../../apps/farm/app/utils/orca-spool-measure/parse.ts'
import {
  estimateAfterMeasure,
  estimateAfterUse,
} from '../../../apps/farm/app/utils/spool-library-format.ts'
import type { SpoolItem } from '../../../apps/farm/app/utils/spool-library-types.ts'

const spool: SpoolItem = {
  id: 7,
  registered: '2026-11-20T13:00:00Z',
  filament: {
    id: 10,
    registered: '2026-11-20T12:00:00Z',
    name: 'PLA',
    material: 'PLA',
    density: 1.24,
    diameter: 1.75,
    weight: 1000,
    extra: {},
  },
  initial_weight: 1000,
  spool_weight: 210,
  used_weight: 250,
  remaining_weight: 750,
  used_length: 0,
  remaining_length: 0,
  location: '',
  lot_nr: '',
  archived: false,
  extra: {},
}

describe('spool measurement boundaries', () => {
  test('keeps grams, millimetres and reversals in the existing calculation', () => {
    expect(estimateAfterUse(spool, 'weight', 50)).toEqual({
      deltaGrams: 50,
      nextRemaining: 700,
    })
    expect(estimateAfterUse(spool, 'weight', -50)).toEqual({
      deltaGrams: -50,
      nextRemaining: 800,
    })
    expect(estimateAfterUse(spool, 'length', 1000)?.deltaGrams).toBeCloseTo(
      2.98255,
      4,
    )
    expect(estimateAfterMeasure(spool, 810)).toEqual({
      tare: 210,
      nextRemaining: 600,
    })
    expect(estimateAfterMeasure(spool, 100)).toEqual({
      tare: 210,
      nextRemaining: 0,
    })
  })
  test('parses numeric entry and rejects invalid text', () => {
    expect(parseSpoolAmount('')).toBeNull()
    expect(parseSpoolAmount(' -12,5 ')).toBe(-12.5)
    expect(parseSpoolAmount('1e2')).toBe(100)
    for (const value of ['Infinity', '1e999', '0x10', '1,2,3', 'abc'])
      expect(parseSpoolAmount(value)).toBeNaN()
  })
  test('rejects nonfinite and invalid measurements', () => {
    for (const value of [NaN, Infinity, -Infinity, -1]) {
      expect(estimateAfterMeasure(spool, value)).toEqual({
        error: 'Informe um peso válido em gramas.',
      })
    }
    for (const value of [NaN, Infinity, -Infinity, 0]) {
      expect(estimateAfterUse(spool, 'weight', value)).toBeNull()
    }
  })
})
