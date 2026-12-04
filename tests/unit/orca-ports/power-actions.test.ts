import { describe, expect, it } from 'vitest'
import {
  powerAvailabilityPresentation,
  powerPresentation,
} from '../../../apps/farm/app/utils/orca-power-actions/status'

describe('power state presentation', () => {
  it('distinguishes observed states and never offers an action for unknown', () => {
    expect(powerPresentation('on')).toEqual({
      label: 'Ligado',
      state: 'ok',
      action: 'Desligar',
    })
    expect(powerPresentation('off')).toEqual({
      label: 'Desligado',
      state: 'idle',
      action: 'Ligar',
    })
    expect(powerPresentation('unknown')).toEqual({
      label: 'Estado desconhecido',
      state: 'warn',
      action: null,
    })
  })
  it('presents pending separately from other unavailable reasons', () => {
    expect(
      powerAvailabilityPresentation(false, 'Um comando já está em andamento.'),
    ).toEqual({ label: 'Um comando já está em andamento.', state: 'pending' })
    expect(
      powerAvailabilityPresentation(false, 'Conexão indisponível.'),
    ).toEqual({ label: 'Conexão indisponível.', state: 'warn' })
    expect(
      powerAvailabilityPresentation(true, 'Um comando já está em andamento.'),
    ).toBeNull()
    expect(powerAvailabilityPresentation(false)).toBeNull()
  })
})
