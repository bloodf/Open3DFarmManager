import { describe, expect, it } from 'vitest'
import { filamentFormSwatch } from '../../../apps/farm/app/utils/orca-filament-form/swatch.ts'

describe('filament form swatch', () => {
  it('shows normalized single colors including alpha', () => {
    expect(filamentFormSwatch('single', ' #ff550080 ', '')).toBe('#FF550080')
    expect(filamentFormSwatch('single', 'invalid', '')).toBe('')
    expect(filamentFormSwatch('none', 'FFFFFF', '')).toBe('')
  })

  it('uses equal, hard-edged segments as the source swatch does', () => {
    expect(filamentFormSwatch('multi', '', 'ff0000, 0055ff')).toBe(
      'linear-gradient(90deg, #FF0000 0% 50%, #0055FF 50% 100%)',
    )
    expect(filamentFormSwatch('multi', '', 'FF0000, invalid')).toBe('')
    expect(filamentFormSwatch('multi', '', 'FF0000')).toBe('')
  })
})
