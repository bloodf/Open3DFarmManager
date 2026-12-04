// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import type { SpoolmanConnectorResult } from '../spoolman-onboarding.ts'
import type { SpoolmanKeyState } from '../spoolman-setup-context.ts'
import { describeSpoolmanKeyState } from '../spoolman-setup-context.ts'

type Requirement = {
  name: string
  detail: string
  status: 'found' | 'missing' | 'checking' | 'unknown'
  label: string
}

export function spoolmanRequirements(input: {
  approvedCount: number
  canManage: boolean
  keyState: SpoolmanKeyState
  configuredCount: number
  results: readonly SpoolmanConnectorResult[]
  checking: boolean
}): Requirement[] {
  const hasConnector = input.approvedCount > 0
  const hasKey = input.keyState.kind === 'available'
  const latestVerified = input.results.some(
    (result) => result.status === 'reachable' && result.outcome !== 'unknown',
  )
  return [
    {
      name: 'Connector aprovado',
      detail: hasConnector
        ? `${input.approvedCount} ${input.approvedCount === 1 ? 'disponível' : 'disponíveis'} para configuração.`
        : 'Aprove um Connector para configurar o Spoolman.',
      status: hasConnector ? 'found' : 'missing',
      label: hasConnector ? 'Disponível' : 'Pendente',
    },
    ...(input.canManage
      ? [
          {
            name: 'Dispositivo deste navegador',
            detail:
              input.keyState.kind === 'available'
                ? 'Dispositivo aprovado para configuração.'
                : describeSpoolmanKeyState(input.keyState),
            status: hasKey ? ('found' as const) : ('missing' as const),
            label: hasKey ? 'Aprovado' : 'Pendente',
          },
        ]
      : []),
    {
      name: 'Configuração salva',
      detail: input.configuredCount
        ? `${input.configuredCount} ${input.configuredCount === 1 ? 'Connector' : 'Connectors'} com configuração aplicada.`
        : 'Nenhuma configuração aplicada foi registrada.',
      status: input.configuredCount ? 'found' : 'missing',
      label: input.configuredCount ? 'Configurado' : 'Pendente',
    },
    {
      name: 'Teste de conexão nesta sessão',
      detail: input.checking
        ? 'Configuração em andamento. Aguarde o resultado de cada Connector.'
        : latestVerified
          ? 'Ao menos um Connector alcançou o Spoolman no teste desta sessão.'
          : input.results.length
            ? 'Consulte os resultados abaixo. A configuração salva não confirma a conexão.'
            : 'Ainda não há teste nesta sessão. A configuração salva não confirma a conexão.',
      status: input.checking
        ? 'checking'
        : latestVerified
          ? 'found'
          : 'unknown',
      label: input.checking
        ? 'Verificando'
        : latestVerified
          ? 'Verificado'
          : 'Não verificado',
    },
  ]
}
