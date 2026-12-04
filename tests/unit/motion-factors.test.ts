import { describe, expect, it } from 'vitest'
import { syncMotionFactors } from '../../apps/farm/app/utils/motion-factors.ts'

describe('syncMotionFactors', () => {
  it('follows live factors until each field is edited', () => {
    const edited = { speed: false, flow: false }
    expect(syncMotionFactors(edited, 120, 90)).toEqual({
      speed: '120',
      flow: '90',
    })
    edited.speed = true
    expect(
      syncMotionFactors(edited, 130, 95, { speed: '120', flow: '90' }),
    ).toEqual({ speed: '120', flow: '95' })
  })

  it('leaves unreported, unedited factors blank', () => {
    const edited = { speed: false, flow: false }
    const blank = { speed: '', flow: '' }
    expect(syncMotionFactors(edited, undefined, undefined)).toEqual(blank)
    expect(syncMotionFactors(edited, 120, undefined)).toEqual({
      speed: '120',
      flow: '',
    })
    expect(syncMotionFactors(edited, undefined, 90)).toEqual({
      speed: '',
      flow: '90',
    })
    // A factor that stops being reported does not keep its old value.
    expect(
      syncMotionFactors(edited, undefined, undefined, {
        speed: '120',
        flow: '90',
      }),
    ).toEqual(blank)
  })

  it('passes reported factors through, including a reported 100', () => {
    const edited = { speed: false, flow: false }
    expect(syncMotionFactors(edited, 100, 100)).toEqual({
      speed: '100',
      flow: '100',
    })
    expect(syncMotionFactors(edited, 10, 150)).toEqual({
      speed: '10',
      flow: '150',
    })
  })

  it('retains edited fields while the printer reports nothing', () => {
    // A typed 100 is a deliberate reset and survives like any other edit.
    expect(
      syncMotionFactors({ speed: true, flow: true }, undefined, undefined, {
        speed: '120',
        flow: '100',
      }),
    ).toEqual({ speed: '120', flow: '100' })
    expect(
      syncMotionFactors({ speed: true, flow: false }, undefined, undefined, {
        speed: '100',
        flow: '90',
      }),
    ).toEqual({ speed: '100', flow: '' })
  })
})
