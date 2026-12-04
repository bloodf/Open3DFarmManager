// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
// Synthetic cases adapted from ui/tests/unit/spool-level.test.ts.
import { describe, expect, it } from 'vitest'
import { farmSlotViews } from '../../../apps/farm/app/utils/slot-spools.ts'

describe('U1 source spool level parity through the farm view', () => {
  it('shows a known zero, clamps an overfilled spool, and leaves missing weights unknown', () => {
    const materials = [{ slot: 'T1', materialType: 'PLA' }]
    const view = (remainingGrams: number | null, initialGrams: number | null) =>
      farmSlotViews(materials, { T1: { remainingGrams, initialGrams } })?.[0]
        ?.level

    expect(view(250, 1000)).toEqual({
      kind: 'known',
      fraction: 0.25,
      source: 'spoolman',
    })
    expect(view(1200, 1000)).toEqual({
      kind: 'known',
      fraction: 1,
      source: 'spoolman',
    })
    expect(view(0, 1000)).toEqual({
      kind: 'known',
      fraction: 0,
      source: 'spoolman',
    })
    expect(view(250, null)).toEqual({ kind: 'unknown' })
    expect(view(null, 1000)).toEqual({ kind: 'unknown' })
    expect(view(250, 0)).toEqual({ kind: 'unknown' })
  })
})
