import { describe, expect, it } from 'vitest'
import {
  tuningFor,
  tunedParent,
  tuningNumber,
  useWith,
} from '../../../packages/shared/src/orca-spooler/spooler-tuning-selection'

describe('Spooler tuning selection', () => {
  it('uses the longest matching material before its alias and observes separators', () => {
    const opts = {
      tuning: true,
      materials: {
        PLA: { pressure_advance: 0 },
        'PLA-CF': { pressure_advance: 0.1 },
        PA: { parent: 'Nylon' },
        PC: { parent: 'PC' },
      },
    }
    expect(tuningFor({ material: 'pla_cf+' }, opts)).toEqual({
      pressure_advance: 0.1,
    })
    expect(tuningFor({ material: 'Nylon' }, opts)).toEqual({ parent: 'Nylon' })
    expect(tuningFor({ material: 'PCTG' }, opts)).toEqual({})
    expect(tuningFor({ material: 'PLA' }, { ...opts, tuning: false })).toEqual(
      {},
    )
    expect(tuningFor({}, opts)).toEqual({})
  })
  it('prefers printer-specific suitable parents, then shortest, preserving ties', () => {
    const parents = [
      { name: 'Generic PLA @System', printers: [] },
      { name: 'Generic PLA @Long', printers: ['P1'] },
      { name: 'Generic PLA @P', printers: ['P1'] },
      { name: 'Generic PLA @X', printers: ['P2'] },
    ]
    expect(tunedParent(' Generic   PLA ', 'P1', parents)).toBe('Generic PLA @P')
    expect(tunedParent('Generic PLA', 'P3', parents)).toBe(
      'Generic PLA @System',
    )
    expect(tunedParent('Other', 'P1', parents)).toBe('')
  })
  it('checks numeric ranges without accepting strings, booleans or non-finite values', () => {
    expect(tuningNumber('filament_flow_ratio', 0.01)).toBe(0.01)
    expect(tuningNumber('filament_flow_ratio', 2)).toBe(2)
    expect(tuningNumber('filament_flow_ratio', 0.0099)).toBeNull()
    expect(tuningNumber('filament_retraction_speed', 500.1)).toBeNull()
    expect(tuningNumber('fan_max_speed', false)).toBeNull()
    expect(tuningNumber('pressure_advance', '1')).toBeNull()
    expect(tuningNumber('pressure_advance', Infinity)).toBeNull()
    expect(tuningNumber('pressure_advance', 0.123456)).toBe(0.1235)
    expect(tuningNumber('pressure_advance', 0.03125)).toBe(0.0312)
    expect(tuningNumber('pressure_advance', 0.09375)).toBe(0.0938)
  })
  it('uses the existing printer selection behavior', () => {
    const printers = [
      { target: 'P1', label: 'First' },
      { target: 'P2', label: 'Second' },
    ]
    expect(useWith({ extra: { use_with: 'second; P1' } }, printers)).toEqual([
      'P1',
      'P2',
    ])
    expect(useWith({ extra: { use_with: '[invalid' } }, printers)).toBeNull()
  })
})
