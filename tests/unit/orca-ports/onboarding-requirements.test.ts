import { spoolmanRequirements } from '../../../apps/farm/app/utils/orca-onboarding-requirements/spoolman.ts'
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

describe('requisitos da configuração', () => {
  const base = {
    approvedCount: 0,
    canManage: false,
    keyState: { kind: 'unavailable', reason: 'missing' },
    configuredCount: 1,
    results: [],
    checking: false,
  } satisfies Parameters<typeof spoolmanRequirements>[0]

  it('não trata configuração salva como conexão verificada', () => {
    expect(spoolmanRequirements(base).map(({ label }) => label)).toEqual([
      'Pendente',
      'Configurado',
      'Não verificado',
    ])
  })

  it('mostra dispositivo pendente para quem pode configurar e progresso durante teste', () => {
    expect(
      spoolmanRequirements({
        ...base,
        approvedCount: 1,
        canManage: true,
        checking: true,
      }).map(({ label }) => label),
    ).toEqual(['Disponível', 'Pendente', 'Configurado', 'Verificando'])
  })

  it('exige resultado conhecido e alcançável para indicar verificação', () => {
    const result = {
      agentId: 'synthetic',
      status: 'reachable',
      configured: false,
    } as const
    expect(
      spoolmanRequirements({ ...base, results: [result] }).at(-1)?.label,
    ).toBe('Verificado')
    expect(
      spoolmanRequirements({
        ...base,
        results: [{ ...result, outcome: 'unknown' }],
      }).at(-1)?.label,
    ).toBe('Não verificado')
    expect(
      spoolmanRequirements({
        ...base,
        results: [{ ...result, status: 'unreachable' }],
      }).at(-1)?.label,
    ).toBe('Não verificado')
  })
})
