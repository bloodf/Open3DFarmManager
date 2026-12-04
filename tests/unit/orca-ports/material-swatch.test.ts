import { describe, expect, it } from 'vitest'
import { swatchPaint } from '../../../apps/farm/app/utils/orca-material-swatch/paint.ts'
import { filamentColorLabel } from '../../../apps/farm/app/utils/spool-library-format.ts'

describe('material swatch source parity', () => {
  it('renders equal-width hard stops in source order', () => {
    expect(
      swatchPaint({
        multi_color_hexes: 'ff0000, #0000ff',
        multi_color_direction: 'coaxial',
      }),
    ).toBe('linear-gradient(90deg, #FF0000 0% 50%, #0000FF 50% 100%)')
    expect(swatchPaint({ multi_color_hexes: 'ff0000,00ff00,0000ff' })).toBe(
      'linear-gradient(180deg, #FF0000 0% 33.333333333333336%, #00FF00 33.333333333333336% 66.66666666666667%, #0000FF 66.66666666666667% 100%)',
    )
  })

  it('normalizes colors, rejects CSS injection, and labels unknown values', () => {
    expect(swatchPaint({ color_hex: ' #aabbcc ' })).toBe('#AABBCC')
    expect(
      swatchPaint({ color_hex: 'fff);url(https://example.com)' }),
    ).toBeNull()
    expect(
      swatchPaint({
        multi_color_hexes: 'ff0000, url(evil)',
        color_hex: '112233',
      }),
    ).toBe('#112233')
    expect(swatchPaint({})).toBeNull()
    expect(filamentColorLabel({})).toBe('Sem cor')
    expect(
      filamentColorLabel({
        multi_color_hexes: 'ff0000,0000ff',
        multi_color_direction: 'coaxial',
      }),
    ).toBe('#FF0000, #0000FF (coaxial)')
  })
})
