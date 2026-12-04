import { describe, expect, it } from 'vitest'
import {
  printStatusEta,
  printStatusProgress,
} from '../../../apps/farm/app/components/printer-detail/print-status-eta.ts'

describe('Orca job progress parity', () => {
  it('keeps unknown progress distinct from zero and clamps finite values', () => {
    expect(printStatusProgress()).toBeNull()
    expect(printStatusProgress(Number.NaN)).toBeNull()
    expect(printStatusProgress(0)).toBe(0)
    expect(printStatusProgress(-0.2)).toBe(0)
    expect(printStatusProgress(1.2)).toBe(100)
    expect(printStatusProgress(0.999)).toBe(99.9)
  })

  it('uses reported print progress when virtual file progress is absent', () => {
    expect(printStatusProgress(undefined, 0.25)).toBe(25)
    expect(printStatusProgress(0, 0.25)).toBe(0)
  })

  it('keeps ETA estimates independent and does not infer completion', () => {
    expect(printStatusEta({ elapsed: 100, progress: 0.999 })).toEqual({
      file: 1,
      slicer: null,
      filament: null,
    })
    expect(printStatusEta({ elapsed: 100, progress: 0 })).toEqual({
      file: null,
      slicer: null,
      filament: null,
    })
  })
})
