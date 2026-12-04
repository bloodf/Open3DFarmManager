// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { effectScope } from 'vue'
import { describe, expect, it } from 'vitest'
import { createPrinterSetupState } from '../../../apps/farm/app/utils/printer-setup-state.ts'
import {
  u1OnboardingReview,
  useU1OnboardingEvidence,
} from '../../../apps/farm/app/utils/u1-onboarding-evidence.ts'

const discovery = [
  {
    vendor: 'moonraker',
    host: '192.168.1.50',
    port: 7125,
    model: 'Snapmaker U1',
  },
] as const

describe('U1 onboarding evidence public boundary', () => {
  it('presents prerequisites as unknown and never qualifies discovered U1 support', () => {
    expect(u1OnboardingReview('192.168.1.50:7125', discovery)).toEqual({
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
    })
  })

  it.each([
    undefined,
    null,
    {},
    [],
    [null],
    [{ ...discovery[0], port: '7125' }],
    [{ ...discovery[0], host: 'fd00::5' }],
    [{ ...discovery[0], host: 'bad-host/path' }],
    [{ ...discovery[0], model: undefined }],
    [{ ...discovery[0], model: 'Generic Klipper' }],
    [{ ...discovery[0], model: 'U1 compatible' }],
    [{ ...discovery[0], vendor: 'bambu' }],
  ])(
    'does not apply U1 assumptions to missing or malformed evidence: %j',
    (value) => {
      expect(u1OnboardingReview('192.168.1.50:7125', value)).toBeNull()
    },
  )

  it.each([
    '192.168.1.51:7125',
    '192.168.1.50:7126',
    'https://192.168.1.50:7125',
    'http://user:secret@192.168.1.50:7125',
    'not a URL',
  ])(
    'does not transfer discovery evidence to another or invalid endpoint: %s',
    (origin) => {
      expect(u1OnboardingReview(origin, discovery)).toBeNull()
    },
  )

  it('accepts legacy discovery payloads without optional fields and normalized origins', () => {
    expect(
      u1OnboardingReview('http://192.168.1.50:80/', [
        { vendor: 'moonraker', host: '192.168.1.50', model: 'U1' },
      ])?.model,
    ).toBe('Snapmaker U1')
  })

  it.each(['farmId', 'kobraAgentId', 'printerKey'] as const)(
    'invalidates hints synchronously on %s switches, including switching back',
    (key) => {
      const scope = effectScope()
      const state = createPrinterSetupState()
      state.moonrakerOrigin.value = '192.168.1.50:7125'
      state.discoveryPrinters.value = discovery.map((item) => ({ ...item }))
      const review = scope.run(() => useU1OnboardingEvidence(state))
      expect(review?.value?.validation).toBe(
        'Formato da conexão válido. Isso não confirma acesso ao Moonraker nem executa uma verificação.',
      )
      state[key].value = 'other'
      expect(review?.value).toBeNull()
      state[key].value = ''
      expect(review?.value).toBeNull()
      state.discoveryPrinters.value = discovery.map((item) => ({ ...item }))
      expect(review?.value?.connection).toBe(
        'Conexão não confirmada. A descoberta informa o modelo, mas não comprova identidade, disponibilidade nem atualização dos dados.',
      )
      scope.stop()
    },
  )

  it('recomputes credential validation and hides help when the draft endpoint changes', () => {
    const scope = effectScope()
    const state = createPrinterSetupState()
    state.moonrakerOrigin.value = '192.168.1.50:7125'
    state.discoveryPrinters.value = discovery.map((item) => ({ ...item }))
    const review = scope.run(() => useU1OnboardingEvidence(state))
    state.moonrakerUsername.value = 'private-user'
    expect(review?.value?.validation).toBe(
      'Informe usuário e senha juntos ou use somente a chave de API.',
    )
    expect(JSON.stringify(review?.value)).not.toContain('private-user')
    state.moonrakerOrigin.value = '192.168.1.51:7125'
    expect(review?.value).toBeNull()
    state.moonrakerOrigin.value = '192.168.1.50:7125'
    expect(review?.value?.connection).toBe(
      'Conexão não confirmada. A descoberta informa o modelo, mas não comprova identidade, disponibilidade nem atualização dos dados.',
    )
    scope.stop()
  })

  it('does not let legacy supported-shaped inputs bypass the discovery boundary', () => {
    expect(
      u1OnboardingReview('192.168.1.50:7125', [
        {
          ...discovery[0],
          supported: true,
          firmware: 'stock',
          materialService: true,
        },
      ]),
    ).toBeNull()
    expect(
      u1OnboardingReview('192.168.1.50:7125', {
        supported: true,
        historical: true,
        printers: discovery,
      }),
    ).toBeNull()
    expect(u1OnboardingReview('192.168.1.50:7125', discovery)?.connection).toBe(
      'Conexão não confirmada. A descoberta informa o modelo, mas não comprova identidade, disponibilidade nem atualização dos dados.',
    )
  })
})
