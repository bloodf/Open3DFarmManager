import { describe, expect, it } from 'vitest'
import {
  describeSpoolmanResult,
  describeSpoolmanStatus,
} from '../../../apps/farm/app/utils/spoolman-onboarding.ts'

describe('feedback de requisitos do Spoolman', () => {
  it('distingue os estados de verificação apresentados pela página', () => {
    expect(describeSpoolmanStatus('reachable')).toBe('Conectado')
    expect(describeSpoolmanStatus('unreachable')).toBe('Inacessível')
    expect(describeSpoolmanStatus('unauthorized')).toBe('Não autorizado')
    expect(describeSpoolmanStatus('failed')).toBe('Connector indisponível')
  })

  it('distingue acesso verificado de configuração salva', () => {
    expect(
      describeSpoolmanResult({
        agentId: 'synthetic',
        status: 'reachable',
        configured: false,
      }),
    ).toBe('Spoolman acessível.')
    expect(
      describeSpoolmanResult({
        agentId: 'synthetic',
        status: 'reachable',
        configured: true,
      }),
    ).toBe('Spoolman acessível e configurado neste Connector.')
  })

  it('prioriza resultado desconhecido mesmo quando há configuração anterior', () => {
    expect(
      describeSpoolmanResult({
        agentId: 'synthetic',
        status: 'reachable',
        configured: true,
        outcome: 'unknown',
      }),
    ).toBe(
      'O resultado da configuração é desconhecido. Verifique o Connector antes de tentar novamente.',
    )
  })
})
