import { describe, expect, it } from 'vitest'
import { connectorContextStatus } from '../../../apps/farm/app/utils/orca-connector-context/status.ts'

const selected = {
  connectorId: 'connector-a',
  keyId: 'device-a',
  keyState: 'available',
  bootstrap: 'ready',
  busy: false,
  farmId: 'farm-a',
  canManage: true,
} as const

describe('connector prerequisite presentation', () => {
  it('keeps selected prerequisites and observed capability distinct from control', () => {
    expect(connectorContextStatus(selected)).toEqual({
      selection: 'Connector selecionado',
      device: 'Dispositivo selecionado',
      capability: 'Capacidade de configuração consultada',
      disabled: false,
    })
  })

  it('does not represent missing or uncertain prerequisites as ready', () => {
    expect(
      connectorContextStatus({
        ...selected,
        connectorId: '',
        keyId: '',
        keyState: 'unavailable',
        bootstrap: 'idle',
      }),
    ).toEqual({
      selection: 'Nenhum Connector selecionado',
      device: 'Dispositivo não selecionado',
      capability: 'Capacidade de configuração não verificada',
      disabled: false,
    })
    expect(
      connectorContextStatus({ ...selected, bootstrap: 'unavailable' })
        .capability,
    ).toBe('Capacidade de configuração indisponível')
  })

  it('disables the single recheck during checking or without authority to manage', () => {
    for (const change of [
      { keyState: 'loading' },
      { bootstrap: 'loading' },
      { busy: true },
      { farmId: '' },
      { canManage: false },
    ] as const) {
      expect(connectorContextStatus({ ...selected, ...change }).disabled).toBe(
        true,
      )
    }
    expect(
      connectorContextStatus({ ...selected, bootstrap: 'loading' }).capability,
    ).toBe('Consultando capacidade de configuração')
  })
})
