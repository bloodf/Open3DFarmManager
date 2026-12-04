// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
// SetupApp.vue: switching/offline are inconclusive; only offered options are shown.
// Source licence and notice: third_party/orca-ports/orca-u1-setup/{LICENSE,NOTICE.md}.
import { computed, shallowRef, watch } from 'vue'
import { DiscoveryPrinter } from '../../../../packages/farm-protocol/src/configuration-discovery.ts'
import { validateMoonrakerTargetInput } from './moonraker-onboarding.ts'
import type { PrinterSetupRefs } from './printer-setup-state.ts'

type Setup = Pick<
  PrinterSetupRefs,
  | 'farmId'
  | 'kobraAgentId'
  | 'printerKey'
  | 'discoveryPrinters'
  | 'moonrakerOrigin'
  | 'moonrakerApiKey'
  | 'moonrakerUsername'
  | 'moonrakerPassword'
>

/** A discovery model is a help hint, never a connection or capability proof. */
export function u1OnboardingReview(origin: string, discovery: unknown) {
  const target = validateMoonrakerTargetInput({ origin })
  if (!target.ok || !Array.isArray(discovery)) return null
  const found = discovery.some((value: unknown) => {
    const parsed = DiscoveryPrinter.strict().safeParse(value)
    if (!parsed.success) return false
    const printer = parsed.data
    if (
      printer.vendor !== 'moonraker' ||
      !/^(?:snapmaker[ -])?u1$/i.test(printer.model ?? '')
    )
      return false
    const endpoint = new URL(
      `http://${printer.host}${printer.port ? `:${printer.port}` : ''}`,
    )
    return endpoint.origin === target.target.origin
  })
  if (!found) return null
  return {
    model: 'Snapmaker U1',
    connection:
      'Conexão não confirmada. A descoberta informa o modelo, mas não comprova identidade, disponibilidade nem atualização dos dados.',
    firmware:
      'Firmware não observado nesta configuração. A referência aceita o firmware original da Snapmaker e o U1 Extended Firmware; isso não qualifica o suporte no OpenFarm.',
    materials:
      'Serviço de materiais não observado. O Spoolman é opcional na referência; sua configuração e disponibilidade precisam de verificação própria.',
    capabilities:
      'Capacidades não confirmadas. Opções de firmware, RFID, tela remota e preparação de impressão da referência não são habilitadas por esta conexão.',
    refusal:
      'Sem observação atual, durante troca de impressora ou com conexão indisponível, nenhuma capacidade pode ser considerada pronta. Uma recusa do Connector deve ser resolvida pelo motivo informado, sem reenvio automático.',
  } as const
}

/** Discovery has no scope/timestamp metadata: discard even help hints on scope changes. */
export function useU1OnboardingEvidence(state: Setup) {
  const hints = shallowRef<unknown>(state.discoveryPrinters.value)
  watch(
    [state.farmId, state.kobraAgentId, state.printerKey],
    () => {
      hints.value = null
    },
    { flush: 'sync' },
  )
  watch(
    state.discoveryPrinters,
    (value) => {
      hints.value = value
    },
    { flush: 'sync' },
  )
  return computed(() => {
    const validation = validateMoonrakerTargetInput({
      origin: state.moonrakerOrigin.value,
      apiKey: state.moonrakerApiKey.value,
      username: state.moonrakerUsername.value,
      password: state.moonrakerPassword.value,
    })
    const review = u1OnboardingReview(state.moonrakerOrigin.value, hints.value)
    return (
      review && {
        ...review,
        validation: validation.ok
          ? 'Formato da conexão válido. Isso não confirma acesso ao Moonraker nem executa uma verificação.'
          : validation.error,
      }
    )
  })
}
