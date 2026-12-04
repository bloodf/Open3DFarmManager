import { describe, expect, it } from 'vitest'
import { discoveryIdentity } from '../../../apps/farm/app/utils/orca-discovery-results/identity.ts'

describe('discovery result identity', () => {
  it('keeps name and address distinct and identifies the action', () => {
    expect(
      discoveryIdentity({
        vendor: 'moonraker',
        host: '192.0.2.1',
        port: 7125,
        name: 'Mesa',
      }),
    ).toEqual({
      name: 'Mesa',
      address: '192.0.2.1:7125',
      action: 'Selecionar Mesa (192.0.2.1:7125)',
      unavailable: false,
    })
  })
  it('uses the model and marks unsupported selection as unavailable', () => {
    expect(
      discoveryIdentity({ vendor: 'sdcp', host: '192.0.2.2', model: 'Saturn' }),
    ).toEqual({
      name: 'Saturn',
      address: '192.0.2.2',
      action: 'Selecionar Saturn (192.0.2.2)',
      unavailable: true,
    })
  })
  it('falls back to the vendor when identity is absent', () => {
    expect(discoveryIdentity({ vendor: 'bambu', host: '192.0.2.3' })).toEqual({
      name: 'Bambu Lab',
      address: '192.0.2.3',
      action: 'Selecionar Bambu Lab (192.0.2.3)',
      unavailable: false,
    })
  })
})
