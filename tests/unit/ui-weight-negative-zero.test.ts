import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

// Node 22 loads this standalone module without generated Nuxt tsconfigs.
const { formatWeight } = createRequire(import.meta.url)(
  '../../apps/farm/app/utils/ui-format.ts',
) as typeof import('../../apps/farm/app/utils/ui-format')

describe('formatWeight negative-zero boundary', () => {
  it('shows negative zero as plain zero grams', () => {
    expect(formatWeight(0)).toBe('0 g')
    expect(formatWeight(-0)).toBe(formatWeight(0))
    expect(formatWeight(-0)).not.toContain('-')
  })

  it('keeps valid positive weights formatted in pt-BR', () => {
    expect(formatWeight(0.04)).toBe('0 g')
    expect(formatWeight(0.05)).toBe('0,1 g')
    expect(formatWeight(1250.25)).toBe('1.250,3 g')
  })

  it('keeps missing, nonfinite and negative weights unavailable', () => {
    for (const value of [
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -1,
      -0.01,
      -Number.MIN_VALUE,
    ])
      expect(formatWeight(value)).toBeUndefined()
  })
})
