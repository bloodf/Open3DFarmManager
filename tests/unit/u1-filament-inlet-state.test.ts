import { describe, expect, it } from 'vitest'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'

const state = (material: Record<string, unknown>) => ({
  printerKey: 'u1',
  state: 'idle',
  progress: 0,
  observedAt: 1,
  materials: [{ slot: 'T0', ...material }],
})

describe('material feeder inlet observation', () => {
  it('accepts a boolean and keeps it absent when unreported', () => {
    for (const filamentInlet of [true, false]) {
      const parsed = PrinterState.safeParse(state({ filamentInlet }))
      expect(parsed.success).toBe(true)
      expect(parsed.data?.materials?.[0]?.filamentInlet).toBe(filamentInlet)
    }
    const absent = PrinterState.parse(state({}))
    expect(absent.materials?.[0]).toEqual({ slot: 'T0' })
  })

  it('refuses a non-boolean value and keeps unknown keys refused', () => {
    for (const filamentInlet of ['yes', 'true', 1, null]) {
      expect(PrinterState.safeParse(state({ filamentInlet })).success).toBe(
        false,
      )
    }
    expect(
      PrinterState.safeParse(state({ filamentDetected: true })).success,
    ).toBe(false)
  })
})
