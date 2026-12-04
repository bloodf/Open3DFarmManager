import { describe, expect, it } from 'vitest'
import { discoveryRequirements } from '../../../apps/farm/app/utils/orca-discovery-selection/requirements.ts'
import {
  discoveryLabel,
  discoveryPrefill,
} from '../../../apps/farm/app/utils/printer-discovery-view.ts'

describe('discovery selection presentation', () => {
  it('lists unmet requirements and omits them when ready', () => {
    expect(discoveryRequirements('unavailable', false, 'idle')).toEqual([
      'Selecione um dispositivo aprovado deste navegador.',
      'Selecione um Connector aprovado e verifique sua capacidade.',
    ])
    expect(discoveryRequirements('available', false, 'ready')).toEqual([
      'Selecione um dispositivo aprovado deste navegador.',
    ])
    expect(discoveryRequirements('available', true, 'ready')).toEqual([])
  })

  it('presents the discovered name and only prefills connection details', () => {
    const printer = {
      vendor: 'moonraker' as const,
      host: '192.0.2.1',
      name: 'Mesa',
      port: 7125,
    }
    expect(discoveryLabel(printer)).toBe('Mesa')
    expect(discoveryPrefill(printer)).toEqual({
      family: 'klipper-moonraker',
      origin: 'http://192.0.2.1:7125',
      label: 'Mesa',
    })
    expect(discoveryPrefill({ vendor: 'sdcp', host: '192.0.2.2' })).toBeNull()
  })
})
