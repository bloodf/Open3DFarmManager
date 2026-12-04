import { describe, expect, it } from 'vitest'
import { preparedFactValue } from '../../../apps/farm/app/utils/orca-prepared-review/fact-value.ts'

describe('prepared review fact values', () => {
  it('uses the source fallback only for missing or empty values', () => {
    expect(preparedFactValue(undefined)).toBe('—')
    expect(preparedFactValue(null)).toBe('—')
    expect(preparedFactValue('')).toBe('—')
    expect(preparedFactValue(0)).toBe(0)
    expect(preparedFactValue('0')).toBe('0')
    expect(preparedFactValue('  ')).toBe('  ')
    expect(preparedFactValue('synthetic-device')).toBe('synthetic-device')
  })
})
