import { describe, expect, it } from 'vitest'
import { extrusionValues } from '../../../apps/farm/app/utils/orca-extrusion-actions/validation.ts'

describe('extrusion setpoint validation', () => {
  it('accepts the actual typed boundary values without clamping', () => {
    expect(extrusionValues('0.1', '1', 1)).toEqual({ lengthMm: 0.1, feed: 1 })
    expect(extrusionValues('100', '6000', 1)).toEqual({
      lengthMm: 100,
      feed: 6000,
    })
    expect(extrusionValues('50', '300', -1)).toEqual({
      lengthMm: -50,
      feed: 300,
    })
  })

  it('refuses blank, nonfinite and out-of-range drafts with a reason', () => {
    expect(extrusionValues('', '300', 1)).toEqual({
      error: 'Informe um comprimento entre 0,1 e 100 mm.',
    })
    expect(extrusionValues('50.1', '300', -1)).toEqual({
      error: 'Informe um comprimento entre 0,1 e 50 mm.',
    })
    expect(extrusionValues('101', '300', 1)).toEqual({
      error: 'Informe um comprimento entre 0,1 e 100 mm.',
    })
    expect(extrusionValues('10', 'Infinity', 1)).toEqual({
      error: 'Informe uma velocidade entre 1 e 6000 mm/min.',
    })
    expect(extrusionValues('10', '0', 1)).toEqual({
      error: 'Informe uma velocidade entre 1 e 6000 mm/min.',
    })
  })
})
