import { describe, expect, it } from 'vitest'
import {
  spoolmanFactValue,
  spoolmanResultStatus,
} from '../../../apps/farm/app/utils/orca-spoolman-results/presentation.ts'
import { describeSpoolmanResult } from '../../../apps/farm/app/utils/spoolman-onboarding.ts'

describe('Spoolman result presentation', () => {
  it('gives uncertainty precedence even over a reachable configured result', () => {
    const result = {
      agentId: 'synthetic',
      status: 'reachable',
      configured: true,
      outcome: 'unknown',
    } as const
    expect(spoolmanResultStatus(result)).toEqual({
      state: 'unknown',
      label: 'Resultado desconhecido',
    })
    expect(describeSpoolmanResult(result)).toBe(
      'O resultado da configuração é desconhecido. Verifique o Connector antes de tentar novamente.',
    )
  })

  it.each([
    [
      'reachable',
      true,
      'Conectado',
      'Spoolman acessível e configurado neste Connector.',
    ],
    ['reachable', false, 'Conectado', 'Spoolman acessível.'],
    [
      'unreachable',
      false,
      'Inacessível',
      'O Connector não alcançou o Spoolman. Confira a origem, a rede e se o serviço está no ar.',
    ],
    [
      'unauthorized',
      false,
      'Não autorizado',
      'O Spoolman recusou as credenciais. Confira o usuário, a senha ou o token.',
    ],
    [
      'failed',
      false,
      'Connector indisponível',
      'Não foi possível concluir a configuração neste Connector. Nada foi alterado; tente novamente.',
    ],
  ] as const)(
    'presents %s with configured=%s',
    (status, configured, label, message) => {
      const result = { agentId: 'synthetic', status, configured }
      expect(spoolmanResultStatus(result)).toEqual({ state: status, label })
      expect(describeSpoolmanResult(result)).toBe(message)
    },
  )

  it('uses the source missing-value rule without hiding zero', () => {
    expect([null, undefined, '', 0, 'abc'].map(spoolmanFactValue)).toEqual([
      '—',
      '—',
      '—',
      0,
      'abc',
    ])
  })
})
