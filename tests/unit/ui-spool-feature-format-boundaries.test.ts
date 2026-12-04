import { describe, expect, test } from 'vitest'
import {
  formatGrams,
  formatMoney,
  formatStamp,
  localInputToMs,
  parseAmount,
  slotLabel,
  validateDrying,
} from '../../apps/farm/app/utils/spool-features-format.ts'

/** Largest instant a `Date` holds; the API and schema accept larger integers. */
const MAX_DATE_MS = 8_640_000_000_000_000

const drying = {
  spoolId: '3',
  startedAt: '2026-11-21T08:00',
  endedAt: '2026-11-21T12:00',
  temperature: '55',
  notes: '',
}

describe('stored drying, usage and slot timestamps', () => {
  test.each([
    null,
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    MAX_DATE_MS + 1,
    -MAX_DATE_MS - 1,
    Number.MAX_SAFE_INTEGER,
  ])('shows a dash instead of throwing for %s', (ms) => {
    expect(formatStamp(ms)).toBe('—')
  })

  test('keeps valid instants as pt-BR São Paulo stamps, including zero', () => {
    expect(formatStamp(Date.UTC(2026, 10, 21, 12, 30))).toBe(
      '21/11/2026, 09:30',
    )
    expect(formatStamp(0)).toBe('31/12/1969, 21:00')
    expect(formatStamp(MAX_DATE_MS)).not.toBe('—')
  })
})

describe('typed wall-clock timestamps', () => {
  test.each([
    '2026-02-29T08:00',
    '2026-04-31T08:00',
    '2026-13-01T08:00',
    '2026-00-10T08:00',
    '2026-11-00T08:00',
    '2026-11-21T24:00',
    '2026-11-21T08:60',
    '0026-11-21T08:00',
    '9999-99-99T99:99',
  ])('rejects %s instead of moving it to another date', (value) => {
    expect(localInputToMs(value)).toBeNull()
  })

  test('accepts calendar edges and carries UTC-3 into the next day', () => {
    expect(localInputToMs('2028-02-29T00:00')).toBe(Date.UTC(2028, 1, 29, 3))
    expect(localInputToMs('2026-12-31T23:59')).toBe(Date.UTC(2027, 0, 1, 2, 59))
  })

  test('reports an impossible start or end on its own field', () => {
    expect(
      validateDrying({ ...drying, startedAt: '2026-02-31T08:00' }),
    ).toEqual({
      ok: false,
      errors: { startedAt: 'Informe o início da secagem.' },
    })
    expect(validateDrying({ ...drying, endedAt: '2026-11-31T12:00' })).toEqual({
      ok: false,
      errors: { endedAt: 'Data de fim inválida.' },
    })
  })
})

describe('zero and nonfinite amounts', () => {
  test('shows zero as a value, never as missing', () => {
    expect(formatGrams(0)).toBe('0 g')
    expect(formatMoney(0, 'BRL')).toBe('R$ 0,00')
    expect(parseAmount('0,0', { max: 100 })).toEqual({ ok: true, value: 0 })
  })

  test.each([
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ])('shows a dash for %s', (value) => {
    expect(formatGrams(value)).toBe('—')
    expect(formatMoney(value, 'BRL')).toBe('—')
  })

  test('rejects an amount that overflows to infinity', () => {
    expect(parseAmount('9'.repeat(400), { max: 100 }).ok).toBe(false)
  })
})

describe('slot labels', () => {
  test('names AMS HT trays only inside their global index range', () => {
    expect(slotLabel('ams', 127)).toBe('AMS 128')
    expect(slotLabel('ams', 128)).toBe('AMS HT 1')
    expect(slotLabel('ams', 135)).toBe('AMS HT 8')
    expect(slotLabel('ams', 136)).toBe('AMS 137')
    expect(slotLabel('toolhead', 128)).toBe('Cabeçote 129')
  })
})
